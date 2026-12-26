import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { JsonValue, PluginWriteScope } from "../src/core/plugins.ts";
import { captureRecordStorageAuthority, runRecordHook } from "../src/server/record-lock.ts";
import { createPluginStorage } from "../src/store/plugin-storage.ts";

function fixture(t: TestContext) {
	const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-plugin-storage-")));
	const root = path.join(parent, "data");
	fs.mkdirSync(root);
	t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
	const active = new AbortController();
	const owner = {};
	const create = (storageOwner = owner, resolveRoot = () => root) => createPluginStorage({
		resolveRoot, signal: active.signal, requireActive: () => active.signal.throwIfAborted(),
		captureAuthority: () => captureRecordStorageAuthority(storageOwner),
	});
	const file = (name: string) => path.join(root, name);
	return { parent, root, active, owner, create, file, storage: create() };
}

const io = () => Object.assign(new Error("injected file failure"), { code: "EIO" });

test("same owner wrappers serialize the whole read/check/write, not just append", async t => {
	const { storage, create, file } = fixture(t);
	const second = create();
	const order: number[] = [];
	const canceled = new AbortController();
	const write = (value: number) => (scope: PluginWriteScope) => {
		order.push(value);
		const last = scope.readJsonl("seen.jsonl").at(-1);
		scope.appendJsonl("seen.jsonl", [(typeof last === "number" ? last : 0) + 1]);
	};
	const first = storage.withWriteScope(write(1));
	const waiter = second.withWriteScope(write(2), { signal: canceled.signal });
	const third = second.withWriteScope(write(3));
	canceled.abort();
	await assert.rejects(waiter, { name: "AbortError" });
	await Promise.all([first, third]);
	assert.deepEqual(order, [1, 3]);
	assert.equal(fs.readFileSync(file("seen.jsonl"), "utf8"), "1\n2\n");
});

test("rejects nested scopes, await/thenable misuse and a retained scope", async t => {
	const { storage, parent, create } = fixture(t);
	const otherRoot = path.join(parent, "other");
	fs.mkdirSync(otherRoot);
	const other = create({}, () => otherRoot);
	const saved = await storage.withWriteScope(scope => {
		assert.throws(() => other.withWriteScope(() => {}), /cannot be nested/);
		return scope;
	});
	assert.throws(() => saved.replaceText("no", "no"), /scope has closed/);
	await assert.rejects(storage.withWriteScope(async scope => {
		await Promise.resolve();
		scope.replaceText("no", "no");
	}), /must be synchronous/);
	assert.equal(await storage.withWriteScope(scope => scope.readText("no")), undefined);
});

test("external abort or revoked activation before admission makes no writes; a late abort keeps the flushed prefix", async t => {
	const { storage, active, file } = fixture(t);
	const canceled = new AbortController();
	await assert.rejects(storage.withWriteScope(scope => {
		scope.appendJsonl("rows.jsonl", [1]);
		canceled.abort();
		assert.throws(() => scope.appendJsonl("rows.jsonl", [2]), { name: "AbortError" });
	}, { signal: canceled.signal }), { name: "AbortError" });
	assert.equal(fs.readFileSync(file("rows.jsonl"), "utf8"), "1\n");
	await assert.rejects(storage.withWriteScope(() => assert.fail("already cancelled"), { signal: canceled.signal }), { name: "AbortError" });
	const queued = storage.withWriteScope(() => assert.fail("stale activation entered"));
	active.abort();
	await assert.rejects(queued, { name: "AbortError" });
});

test("ambient hook authority cannot be widened, retained, or used by another owner", async t => {
	const { storage, create, owner, file } = fixture(t);
	const signal = new AbortController();
	const other = create({});
	let leaseLive = true;
	const check = { storageOwner: owner, signal: signal.signal, requireActive() { if (!leaseLive) throw new Error("revoked source authority"); } };
	const go = Promise.withResolvers<void>();
	let detached: Promise<void> | undefined;
	await runRecordHook(check, async () => {
		await assert.rejects(other.withWriteScope(() => assert.fail("foreign owner")), /authorized/);
		const stale = storage.withWriteScope(() => assert.fail("revoked source entered"));
		leaseLive = false;
		await assert.rejects(stale, /revoked source authority/);
		leaseLive = true;
		await storage.withWriteScope(scope => {
			scope.appendJsonl("rows.jsonl", [1]);
			detached = go.promise.then(async () => { await storage.withWriteScope(() => assert.fail("detached hook entered")); });
		});
	});
	go.resolve();
	await assert.rejects(detached!, /no longer authorized/);
	await runRecordHook(check, async () => {
		const freshCaller = new AbortController();
		signal.abort();
		await assert.rejects(storage.withWriteScope(() => assert.fail("abort override"), { signal: freshCaller.signal }), { name: "AbortError" });
	});
	await storage.withWriteScope(scope => scope.appendJsonl("rows.jsonl", [2]));
	assert.equal(fs.readFileSync(file("rows.jsonl"), "utf8"), "1\n2\n");
});

test("ordinary strict read does not flush; confirmation flushes exactly the chosen file on a write-capable fd", async t => {
	const { storage, file } = fixture(t);
	const rows = file("rows.jsonl");
	fs.writeFileSync(rows, "1\n2");
	const flushed = t.mock.method(fs, "fsyncSync");
	const opened = t.mock.method(fs, "openSync");
	await storage.withWriteScope(scope => {
		assert.deepEqual(scope.readJsonl("missing.jsonl", { confirmDurable: true }), []);
		assert.deepEqual(scope.readJsonl("rows.jsonl"), [1]);
		assert.equal(flushed.mock.callCount(), 0);
		assert.deepEqual(scope.readJsonl("rows.jsonl", { confirmDurable: true }), [1]);
		assert.equal(flushed.mock.callCount(), 1);
	});
	assert.deepEqual(opened.mock.calls.map(({ arguments: args }) => [args[0], Number(args[1]) & 3]), [[rows, fs.constants.O_RDONLY], [rows, fs.constants.O_RDWR]]);
	assert.equal(fs.readFileSync(rows, "utf8"), "1\n2");
});

test("a read-only ledger can be inspected but cannot serve as confirmed durability evidence", async t => {
	if (process.getuid?.() === 0) return t.skip("root can open read-only files for writing");
	const { storage, file } = fixture(t);
	const ledger = file("readonly.jsonl");
	fs.writeFileSync(ledger, "1\n");
	fs.chmodSync(ledger, 0o400);
	try {
		assert.deepEqual(await storage.withWriteScope(scope => scope.readJsonl("readonly.jsonl")), [1]);
		await assert.rejects(storage.withWriteScope(scope => scope.readJsonl("readonly.jsonl", { confirmDurable: true })), /EACCES|EPERM/);
	} finally { fs.chmodSync(ledger, 0o600); }
});

test("torn UTF-8/JSON or a parseable but unterminated tail is invisible until an append replaces only that suffix", async t => {
	const { storage, file } = fixture(t);
	const ledger = file("rows.jsonl");
	const complete = Buffer.from('{"nullable":null}\n');
	const interrupted = Buffer.from('{"evidence":"晚📖"}\n');
	for (let n = 0; n < interrupted.length; n++) {
		const bytes = Buffer.concat([complete, interrupted.subarray(0, n)]);
		fs.writeFileSync(ledger, bytes);
		await storage.withWriteScope(scope => {
			assert.deepEqual(scope.readJsonl("rows.jsonl"), [{ nullable: null }]);
			scope.appendJsonl("rows.jsonl", []);
			assert.deepEqual(fs.readFileSync(ledger), bytes);
			scope.appendJsonl("rows.jsonl", [{ evidence: "序" }]);
		});
		assert.equal(fs.readFileSync(ledger, "utf8"), complete.toString() + '{"evidence":"序"}\n');
	}
	const long = "漢".repeat(60_000); // A physical line spanning read chunks.
	await storage.withWriteScope(scope => scope.replaceJsonl("rows.jsonl", [long, 2]));
	assert.deepEqual(await storage.withWriteScope(scope => scope.readJsonl("rows.jsonl")), [long, 2]);
});

test("a complete bad line, invalid UTF-8, or an I/O failure is never absence and poisons a caught scope", async t => {
	const { storage, file } = fixture(t);
	const ledger = file("rows.jsonl");
	for (const bytes of [Buffer.from('1\nnot-json\n2\n'), Buffer.from('1\n\n'), Buffer.from([0x31, 0x0a, 0xff, 0x0a])]) {
		fs.writeFileSync(ledger, bytes);
		await assert.rejects(storage.withWriteScope(scope => {
			assert.throws(() => scope.readJsonl("rows.jsonl"), /Invalid complete/);
			assert.throws(() => scope.replaceText("not-written", "oops"), /Invalid complete/);
		}), /Invalid complete/);
		await assert.rejects(storage.withWriteScope(scope => scope.appendJsonl("rows.jsonl", [3])), /Invalid complete/);
		assert.deepEqual(fs.readFileSync(ledger), bytes);
	}
	fs.writeFileSync(ledger, "1\n");
	const open = fs.openSync;
	const injected = t.mock.method(fs, "openSync", (...args: Parameters<typeof open>) => {
		if (args[0] === ledger) throw io();
		return open(...args);
	});
	await assert.rejects(storage.withWriteScope(scope => scope.readJsonl("rows.jsonl")), { code: "EIO" });
	injected.mock.restore();
	assert.equal(fs.existsSync(file("not-written")), false);
});

test("rejecting fsync or close may leave complete rows; a fresh confirmation reads without duplicating them", async t => {
	const { storage } = fixture(t);
	const synced = t.mock.method(fs, "fsyncSync", () => { throw io(); });
	await assert.rejects(storage.withWriteScope(scope => scope.appendJsonl("rows.jsonl", [1])), { code: "EIO" });
	synced.mock.restore();
	const close = fs.closeSync;
	const closed = t.mock.method(fs, "closeSync", (fd: number) => { close(fd); throw io(); });
	await assert.rejects(storage.withWriteScope(scope => scope.appendJsonl("rows.jsonl", [2])), { code: "EIO" });
	assert.equal(closed.mock.callCount(), 1);
	closed.mock.restore();
	const rows = await storage.withWriteScope(scope => {
		const previous = scope.readJsonl("rows.jsonl", { confirmDurable: true });
		if (!previous.includes(2)) scope.appendJsonl("rows.jsonl", [2]);
		return scope.readJsonl("rows.jsonl");
	});
	assert.deepEqual(rows, [1, 2]);
});

test("append continues from the exact position after short writes, then flushes once", async t => {
	const { storage, file } = fixture(t);
	const write = fs.writeSync;
	const written = t.mock.method(fs, "writeSync", (fd: number, bytes: Uint8Array, offset: number, length: number, position: number) => {
		return write(fd, bytes, offset, Math.min(3, length), position);
	});
	const synced = t.mock.method(fs, "fsyncSync");
	await storage.withWriteScope(scope => scope.appendJsonl("rows.jsonl", ["longer", "漢"]));
	assert.ok(written.mock.callCount() > 2);
	assert.equal(synced.mock.callCount(), 1);
	assert.equal(fs.readFileSync(file("rows.jsonl"), "utf8"), '"longer"\n"漢"\n');
});

test("zero-progress append rejects without spinning or reporting success", async t => {
	const { storage, file } = fixture(t);
	await storage.withWriteScope(s => s.appendJsonl("rows.jsonl", [0]));
	const written = t.mock.method(fs, "writeSync", () => 0);
	await assert.rejects(storage.withWriteScope(s => s.appendJsonl("rows.jsonl", [1])), /made no progress/);
	assert.equal(written.mock.callCount(), 1);
	written.mock.restore();
	assert.equal(fs.readFileSync(file("rows.jsonl"), "utf8"), "0\n");
});

for (const fault of ["error", "abort"] as const) test(`partial append then ${fault} refuses and preserves a recoverable prefix`, async t => {
	const { storage, file } = fixture(t);
	const cancel = new AbortController();
	await storage.withWriteScope(s => s.appendJsonl("rows.jsonl", [0]));
	const write = fs.writeSync;
	let calls = 0;
	const broken = t.mock.method(fs, "writeSync", (fd: number, bytes: Uint8Array, offset: number, _length: number, position: number) => {
		if (calls++ > 0) throw io();
		const size = write(fd, bytes, offset, 4, position); // "1\\n" plus a fragment of the next row.
		if (fault === "abort") cancel.abort();
		return size;
	});
	await assert.rejects(storage.withWriteScope(s => s.appendJsonl("rows.jsonl", [1, "two"]), { signal: cancel.signal }),
		fault === "abort" ? { name: "AbortError" } : { code: "EIO" });
	assert.equal(calls, fault === "abort" ? 1 : 2);
	broken.mock.restore();
	assert.equal(fs.readFileSync(file("rows.jsonl"), "utf8"), '0\n1\n"t');
	await storage.withWriteScope(s => {
		assert.deepEqual(s.readJsonl("rows.jsonl", { confirmDurable: true }), [0, 1]);
		s.appendJsonl("rows.jsonl", ["two"]);
	});
	assert.equal(fs.readFileSync(file("rows.jsonl"), "utf8"), '0\n1\n"two"\n');
});

test("file replacement preserves unrelated temps, cleans its own aborted temp, and fences just before rename", async t => {
	const { storage, file, root } = fixture(t);
	const cancel = new AbortController();
	await storage.withWriteScope(scope => scope.replaceText("pending.json", '"old"\n'));
	const priorTemp = file(`pending.json.tmp-${randomUUID()}`);
	const unrelated = file("pending.json.tmp-not-generated");
	fs.writeFileSync(priorTemp, "old traces");
	fs.writeFileSync(unrelated, "owner file");
	const realSync = fs.fsyncSync;
	const synced = t.mock.method(fs, "fsyncSync", (fd: number) => { realSync(fd); cancel.abort(); });
	await assert.rejects(storage.withWriteScope(scope => scope.replaceText("pending.json", "null\n"), { signal: cancel.signal }), { name: "AbortError" });
	synced.mock.restore();
	assert.equal(fs.readFileSync(file("pending.json"), "utf8"), '"old"\n');
	assert.equal(fs.readFileSync(priorTemp, "utf8"), "old traces");
	assert.deepEqual(fs.readdirSync(root).sort(), ["pending.json", path.basename(priorTemp), path.basename(unrelated)].sort());
	assert.equal(fs.readFileSync(unrelated, "utf8"), "owner file");
	await storage.withWriteScope(scope => scope.replaceText("pending.json", "null\n"));
	assert.equal(fs.readFileSync(file("pending.json"), "utf8"), "null\n");
});

test("replacement in a directory with more than 4,096 siblings leaves unowned temps untouched", async t => {
	const { storage, file } = fixture(t);
	const name = "pending.json";
	const leftover = file(`${name}.tmp-${randomUUID()}`);
	await storage.withWriteScope(s => s.replaceText(name, "original"));
	fs.writeFileSync(leftover, "older interrupted replacement");
	for (let i = 0; i < 4097; i++) fs.writeFileSync(file(`unrelated-${i}`), "");
	const scan = t.mock.method(fs, "opendirSync", () => assert.fail("replacement must not scan siblings"));
	await storage.withWriteScope(s => s.replaceText(name, "committed"));
	scan.mock.restore();
	assert.equal(fs.readFileSync(leftover, "utf8"), "older interrupted replacement");
	assert.equal(fs.readFileSync(file(name), "utf8"), "committed");
});

test("an exclusive-create collision refuses without unlinking or replacing either file", async t => {
	const { storage, file } = fixture(t);
	const target = file("pending.json");
	fs.writeFileSync(target, "original");
	let collision: string | undefined;
	const open = fs.openSync;
	const mocked = t.mock.method(fs, "openSync", (name: string, flags: string | number, mode?: number) => {
		if (name.startsWith(`${target}.tmp-`)) {
			assert.equal(flags, "wx");
			const fd = open(name, "wx", 0o600);
			try { fs.writeFileSync(fd, "not owned by this attempt"); }
			finally { fs.closeSync(fd); }
			collision = name;
		}
		return open(name, flags, mode);
	});
	await assert.rejects(storage.withWriteScope(s => s.replaceText("pending.json", "not committed")), { code: "EEXIST" });
	mocked.mock.restore();
	assert.ok(collision);
	assert.equal(fs.readFileSync(collision, "utf8"), "not owned by this attempt");
	assert.equal(fs.readFileSync(target, "utf8"), "original");
});

test("replacement refuses to rename or unlink a temp whose identity changed after close", async t => {
	const { storage, file } = fixture(t);
	const target = file("pending.json");
	const moved = file("owner-temp-moved-aside");
	fs.writeFileSync(target, "original");
	const open = fs.openSync;
	const close = fs.closeSync;
	let temp: { name: string; fd: number } | undefined;
	const opened = t.mock.method(fs, "openSync", (name: string, flags: string | number, mode?: number) => {
		const fd = open(name, flags, mode);
		if (name.startsWith(`${target}.tmp-`)) temp = { name, fd };
		return fd;
	});
	const closed = t.mock.method(fs, "closeSync", (fd: number) => {
		close(fd);
		if (temp?.fd === fd && !fs.existsSync(moved)) {
			fs.renameSync(temp.name, moved);
			const standIn = open(temp.name, "wx", 0o600);
			try { fs.writeFileSync(standIn, "not owned by this attempt"); }
			finally { close(standIn); }
		}
	});
	await assert.rejects(storage.withWriteScope(s => s.replaceText("pending.json", "not committed")), /ownership changed/);
	closed.mock.restore();
	opened.mock.restore();
	assert.ok(temp);
	assert.equal(fs.readFileSync(temp.name, "utf8"), "not owned by this attempt");
	assert.equal(fs.readFileSync(target, "utf8"), "original");
});

test("scoped paths reject host namespaces, traversal, junctions/symlinks, hard links and replaced roots", async t => {
	const { storage, file, parent, root } = fixture(t);
	const external = path.join(parent, "outside");
	fs.mkdirSync(external);
	const outsideFile = path.join(external, "kept.txt");
	fs.writeFileSync(outsideFile, "keep");
	fs.symlinkSync(external, file("linked"), "junction");
	fs.linkSync(outsideFile, file("hard"));
	const blocked = ["../outside/kept.txt", "/etc/passwd", "C:creds", "CON.txt", "foo\\bar", "bad.", "./a", "a//b", "tasks/t.json", "Agents/a", "usage.jsonl", "credentials.json", ".credentials.json-12ea1aad-6218-4833-b1d2-d39a784afa5c.tmp", "records/foo/Coverage.jsonl", "records/foo/coverage.jsonl/child", `book.tmp-${randomUUID()}`, "linked/kept.txt", "hard"];
	for (const name of blocked) await assert.rejects(storage.withWriteScope(scope => scope.replaceText(name, "wrong")), /portable|reserved|Unsafe/);
	assert.equal(fs.readFileSync(outsideFile, "utf8"), "keep");
	await storage.withWriteScope(scope => scope.replaceText("records/foo/derived.txt", "ok"));
	assert.equal(fs.readFileSync(file("records/foo/derived.txt"), "utf8"), "ok");
	const queued = storage.withWriteScope(() => assert.fail("root replacement entered"));
	fs.renameSync(root, path.join(parent, "retired"));
	fs.mkdirSync(root);
	await assert.rejects(queued, /was replaced/);
});

test("coverage namespace directory positions cannot become files, but plugin-owned descendants can", async t => {
	const { storage, file } = fixture(t);
	await assert.rejects(storage.withWriteScope(s => s.replaceText("records", "not a file")), /reserved/);
	assert.equal(fs.existsSync(file("records")), false);
	await assert.rejects(storage.withWriteScope(s => s.appendJsonl("records/example", ["not a file"])), /reserved/);
	assert.equal(fs.existsSync(file("records/example")), false);
	await storage.withWriteScope(s => s.replaceText("records/example/notes.txt", "plugin-owned"));
	assert.equal(fs.readFileSync(file("records/example/notes.txt"), "utf8"), "plugin-owned");
});

test("portable paths accept ASCII components and reject invalid components", async t => {
	const { storage, file } = fixture(t);
	const allowed = ".local/A-z_09/v1..draft.txt";
	await storage.withWriteScope(s => {
		s.replaceText(allowed, "kept");
		assert.equal(s.readText(allowed), "kept");
	});
	for (const name of ["", "/leaf", "dir/", "dir//leaf", "dir/./leaf", "dir/../leaf", "dir\\leaf", "dir/space here", "dir/café", "bad.", "dir/NuL.txt", "com0/leaf", "dir/lpt9"]) {
		await assert.rejects(storage.withWriteScope(s => s.replaceText(name, "wrong")), /portable relative plugin storage path/);
	}
	assert.equal(fs.readFileSync(file(allowed), "utf8"), "kept");
});

function wrappedRow(arrayEdges: number): JsonValue {
	let evidence: JsonValue = null;
	for (let i = 0; i < arrayEdges; i++) evidence = [evidence];
	return { payload: { evidence } }; // Two wrapper edges in the complete row.
}

test("whole JSONL rows allow 64 edges, but a caught 65-edge write still poisons the scope", async t => {
	const { storage, file } = fixture(t);
	const row64 = wrappedRow(62), row65 = wrappedRow(63);
	const depthError = /exceeds maximum nesting depth/;
	await storage.withWriteScope(s => s.replaceJsonl("valid.jsonl", [row64]));
	await assert.rejects(storage.withWriteScope(s => {
		s.replaceText("before.txt", "already committed");
		assert.throws(() => s.appendJsonl("valid.jsonl", [row65]), depthError);
		assert.throws(() => s.replaceText("after.txt", "not committed"), depthError);
	}), depthError);
	assert.equal(fs.readFileSync(file("before.txt"), "utf8"), "already committed");
	assert.equal(fs.existsSync(file("after.txt")), false);
	await assert.rejects(storage.withWriteScope(s => s.replaceJsonl("valid.jsonl", [row65])), depthError);
	await storage.withWriteScope(s => {
		assert.deepEqual(s.readJsonl("valid.jsonl", { confirmDurable: true }), [row64]);
		s.appendJsonl("valid.jsonl", [row64]);
	});
	assert.deepEqual(await storage.withWriteScope(s => s.readJsonl("valid.jsonl")), [row64, row64]);
});

test("a complete 65-edge row refuses ordinary reads, confirmed reads and append without changing bytes", async t => {
	const { storage, file } = fixture(t);
	const name = "overdeep.jsonl";
	const bytes = JSON.stringify(wrappedRow(63)) + "\n";
	fs.writeFileSync(file(name), bytes);
	const invalidRow = (error: unknown) => error instanceof Error && /Invalid complete plugin JSONL row 1/.test(error.message) &&
		error.cause instanceof Error && /maximum nesting depth/.test(error.cause.message);
	await assert.rejects(storage.withWriteScope(s => s.readJsonl(name)), invalidRow);
	await assert.rejects(storage.withWriteScope(s => s.readJsonl(name, { confirmDurable: true })), invalidRow);
	await assert.rejects(storage.withWriteScope(s => s.appendJsonl(name, [null])), invalidRow);
	assert.equal(fs.readFileSync(file(name), "utf8"), bytes);
});

test("bounded invalid input fails before crossing the durability boundary", async t => {
	const { storage, file } = fixture(t);
	const circular: { self?: unknown } = {};
	circular.self = circular;
	const exotic = { get row(): never { throw new Error("must not invoke getters"); } };
	const tooLong = "x".repeat(1024 * 1024);
	for (const value of [exotic, circular, undefined, { x: Infinity }, tooLong]) {
		await assert.rejects(storage.withWriteScope(scope => scope.appendJsonl("rows.jsonl", [1, value as JsonValue])), /plain|1 MiB/);
		assert.equal(fs.existsSync(file("rows.jsonl")), false);
	}
	await assert.rejects(storage.withWriteScope(scope => scope.appendJsonl("rows.jsonl", Array(32).fill(tooLong.slice(4)))), /16 MiB/);
	await assert.rejects(storage.withWriteScope(scope => scope.replaceJsonl("rows.jsonl", Array(100_001).fill(1))), /100,000/);
	await assert.rejects(storage.withWriteScope(scope => scope.replaceText("text", "x".repeat(16 * 1024 * 1024 + 1))), /16 MiB/);
	assert.equal(fs.existsSync(file("text")), false);
	// Reject oversized physical input without allocating or discarding its suffix.
	fs.writeFileSync(file("large"), "");
	fs.truncateSync(file("large"), 64 * 1024 * 1024 + 1);
	await assert.rejects(storage.withWriteScope(scope => scope.appendJsonl("large", [1])), /64 MiB/);
	assert.equal(fs.statSync(file("large")).size, 64 * 1024 * 1024 + 1);
});

test("actual process exit immediately before and after the atomic rename leaves old or new bytes", async t => {
	const { root, storage, file } = fixture(t);
	const impl = new URL("../src/store/plugin-storage.ts", import.meta.url).href;
	await storage.withWriteScope(s => s.replaceText("pending.json", "original\n"));
	for (const when of ["before", "after"]) {
		const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
			import fs from 'node:fs';
			import { createPluginStorage } from ${JSON.stringify(impl)};
			const storage = createPluginStorage({ resolveRoot: () => process.argv[1], signal: new AbortController().signal, requireActive() {} });
			const rename = fs.renameSync;
			fs.renameSync = (src, dst) => {
				if (process.argv[2] === 'after') rename(src, dst);
				process.exit(41);
			};
			await storage.withWriteScope(scope => scope.replaceText('pending.json', 'complete replacement\\n'));
		`, root, when], { encoding: "utf8" });
		assert.equal(child.status, 41, child.stderr);
		assert.equal(fs.readFileSync(file("pending.json"), "utf8"), when === "before" ? "original\n" : "complete replacement\n");
		const leftovers = fs.readdirSync(root).filter(name => name.startsWith("pending.json.tmp-"));
		assert.equal(leftovers.length, 1, "the first interrupted writer's temp survives the second replacement");
		assert.equal(fs.readFileSync(file(leftovers[0]!), "utf8"), "complete replacement\n");
	}
});

test("process exit after a flushed parent and observation, then a short append, recovers without duplicates", async t => {
	const { root, storage, file } = fixture(t);
	const impl = new URL("../src/store/plugin-storage.ts", import.meta.url).href;
	const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
		import fs from 'node:fs';
		import { createPluginStorage } from ${JSON.stringify(impl)};
		const storage = createPluginStorage({ resolveRoot: () => process.argv[1], signal: new AbortController().signal, requireActive() {} });
		await storage.withWriteScope(scope => {
			scope.appendJsonl('words.jsonl', [{id: 'w1'}]);
			scope.appendJsonl('observations.jsonl', [{id: 'o1', word: 'w1'}]);
			const write = fs.writeSync;
			fs.writeSync = (fd, bytes, offset, _length, position) => {
				write(fd, bytes, offset, 4, position);
				process.exit(42);
			};
			scope.appendJsonl('observations.jsonl', [{id: 'o2', word: 'w1'}]);
		});`, root], { encoding: "utf8" });
	assert.equal(child.status, 42, child.stderr);
	assert.match(fs.readFileSync(file("observations.jsonl"), "utf8"), /\n\{"id$/);
	await storage.withWriteScope(scope => {
		assert.deepEqual(scope.readJsonl("words.jsonl", { confirmDurable: true }), [{ id: "w1" }]);
		assert.deepEqual(scope.readJsonl("observations.jsonl", { confirmDurable: true }), [{ id: "o1", word: "w1" }]);
		assert.deepEqual(scope.readJsonl("receipts.jsonl"), []);
		scope.appendJsonl("observations.jsonl", [{ id: "o2", word: "w1" }]);
		scope.appendJsonl("receipts.jsonl", [{ id: "receipt" }]);
	});
	assert.equal(fs.readFileSync(file("words.jsonl"), "utf8"), '{"id":"w1"}\n');
	assert.equal(fs.readFileSync(file("observations.jsonl"), "utf8"), '{"id":"o1","word":"w1"}\n{"id":"o2","word":"w1"}\n');
});
