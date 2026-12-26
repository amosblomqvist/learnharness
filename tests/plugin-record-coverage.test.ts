import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { CoverageEntry } from "../src/core/contracts/graph.ts";
import { createPluginRecordCoverage } from "../src/store/plugin-record-coverage.ts";
import { createPluginStorage } from "../src/store/plugin-storage.ts";

const now = "2026-01-02T00:00:00.000Z";
const row = (chatId: string, fp: string): CoverageEntry => ({ chatId, fp, tokens: 10, foldedAt: now });
const wire = (entry: CoverageEntry) => `${JSON.stringify(entry)}\n`;
const allowed = () => {};
const eio = () => Object.assign(new Error("injected I/O failure"), { code: "EIO" });

function fixture(t: TestContext) {
	const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-record-coverage-"));
	t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
	const root = path.join(scratch, "owner");
	fs.mkdirSync(root);
	const records = path.join(root, "records"), directory = path.join(records, "notebook"), file = path.join(directory, "coverage.jsonl");
	const options = { resolveRoot: () => root, localRecordId: "notebook" };
	const ledger = createPluginRecordCoverage(options);
	return { scratch, root, records, directory, file, options, ledger };
}

test("missing bookkeeping is empty without touching disk; checkpoint publishes the whole batch and invalidation removes only the named chat", t => {
	const { records, directory, file, ledger } = fixture(t);
	assert.deepEqual(ledger.read(), []);
	assert.equal(ledger.invalidateChat("a", allowed), 0);
	ledger.checkpoint("a", [], allowed);
	assert.equal(fs.existsSync(records), false);
	fs.mkdirSync(directory, { recursive: true });
	// Keep the exact existing row bytes (extension field, spaces, CRLF).
	const other = `  ${JSON.stringify({ ...row("other", "old"), extra: [1, 2] })}  \r\n`;
	fs.writeFileSync(file, other);
	const a1 = row("a", "one"), a2 = row("a", "two");
	const rename = fs.renameSync;
	const replace = t.mock.method(fs, "renameSync", (from: string, to: string) => {
		assert.equal(to, fs.realpathSync.native(file));
		assert.equal(fs.readFileSync(file, "utf8"), other);
		assert.equal(fs.readFileSync(from, "utf8"), other + wire(a1) + wire(a2));
		rename(from, to);
	});
	ledger.checkpoint("a", [a1, a2], allowed);
	assert.equal(replace.mock.callCount(), 1);
	replace.mock.restore();
	assert.deepEqual(ledger.read().slice(1), [a1, a2]);
	assert.equal(ledger.invalidateChat("a", allowed), 2);
	assert.equal(fs.readFileSync(file, "utf8"), other);
	assert.equal(ledger.invalidateChat("a", allowed), 0);
	assert.throws(() => ledger.checkpoint("a", [row("other", "wrong chat")], allowed), /Invalid row/);
	assert.equal(fs.readFileSync(file, "utf8"), other);
});

test("both mutations fail at actual publication when authority is lost after temp fsync", t => {
	const { directory, file, ledger } = fixture(t);
	const a = row("a", "before");
	ledger.checkpoint("a", [a], allowed);
	const prior = fs.readFileSync(file);
	const existingTemp = "coverage.jsonl.tmp-00000000-0000-4000-8000-000000000001";
	fs.writeFileSync(path.join(directory, existingTemp), "not this attempt's temp");
	let active = true;
	const requireActive = () => { if (!active) throw new Error("lease expired"); };
	const sync = fs.fsyncSync;
	const synced = t.mock.method(fs, "fsyncSync", (fd: number) => { sync(fd); active = false; });
	const renamed = t.mock.method(fs, "renameSync");
	assert.throws(() => ledger.checkpoint("a", [row("a", "one"), row("a", "two")], requireActive), /lease expired/);
	assert.deepEqual(fs.readFileSync(file), prior);
	active = true;
	assert.throws(() => ledger.invalidateChat("a", requireActive), /lease expired/);
	assert.deepEqual(fs.readFileSync(file), prior);
	assert.equal(synced.mock.callCount(), 2);
	assert.equal(renamed.mock.callCount(), 0);
	assert.deepEqual(fs.readdirSync(directory).sort(), ["coverage.jsonl", existingTemp]);
});

test("I/O failures are not empty coverage or permission to replace it; failed rename does not fall back", t => {
	const { file, directory, ledger } = fixture(t);
	const prior = wire(row("a", "before"));
	fs.mkdirSync(directory, { recursive: true });
	fs.writeFileSync(file, prior);
	const read = fs.readFileSync;
	const reading = t.mock.method(fs, "readFileSync", (...args: Parameters<typeof read>) => {
		if (typeof args[0] === "number") throw eio();
		return read(...args);
	});
	assert.throws(() => ledger.read(), { code: "EIO" });
	assert.throws(() => ledger.checkpoint("a", [row("a", "later")], allowed), { code: "EIO" });
	assert.throws(() => ledger.invalidateChat("a", allowed), { code: "EIO" });
	assert.deepEqual(fs.readdirSync(directory), ["coverage.jsonl"]);
	reading.mock.restore();
	assert.equal(fs.readFileSync(file, "utf8"), prior);
	const rewrite = t.mock.method(fs, "renameSync", () => { throw eio(); });
	assert.throws(() => ledger.checkpoint("a", [row("a", "later"), row("a", "last")], allowed), { code: "EIO" });
	assert.throws(() => ledger.invalidateChat("a", allowed), { code: "EIO" });
	assert.equal(rewrite.mock.callCount(), 2);
	assert.equal(fs.readFileSync(file, "utf8"), prior);
	assert.deepEqual(fs.readdirSync(directory), ["coverage.jsonl"]);
});

test("a torn, malformed, wrongly shaped or invalid UTF-8 ledger is never repaired or overwritten", t => {
	const { file, directory, ledger } = fixture(t);
	fs.mkdirSync(directory, { recursive: true });
	const otherwiseValid = wire(row("a", "before"));
	for (const bad of [Buffer.from(`${otherwiseValid}{"chatId":`), Buffer.from(`${otherwiseValid}null\n`),
		Buffer.from(`${otherwiseValid}{"chatId":"a","fp":"old","tokens":1e999,"foldedAt":"${now}"}\n`),
		Buffer.concat([Buffer.from(otherwiseValid), Buffer.from([0xff])])]) {
		fs.writeFileSync(file, bad);
		assert.throws(() => ledger.read(), /Invalid (record coverage row|UTF-8)/);
		assert.throws(() => ledger.checkpoint("a", [row("a", "after")], allowed), /Invalid (record coverage row|UTF-8)/);
		assert.throws(() => ledger.invalidateChat("a", allowed), /Invalid (record coverage row|UTF-8)/);
		assert.deepEqual(fs.readFileSync(file), bad);
		assert.deepEqual(fs.readdirSync(directory), ["coverage.jsonl"]);
	}
	const unterminatedButValid = otherwiseValid.trimEnd();
	fs.writeFileSync(file, unterminatedButValid);
	assert.deepEqual(ledger.read(), [row("a", "before")]);
	ledger.checkpoint("a", [row("a", "after")], allowed);
	assert.equal(fs.readFileSync(file, "utf8"), otherwiseValid + wire(row("a", "after")));
});

test("unsafe local ids, missing or replaced roots, links and nonfile leaves all fail closed", t => {
	const { scratch, root, records, directory, file, ledger, options } = fixture(t);
	for (const localRecordId of ["", ".", "../escape", "owner:notebook", "other/notebook", "Notebook"]) {
		assert.throws(() => createPluginRecordCoverage({ ...options, localRecordId }), /Invalid local record kind id/);
	}
	assert.throws(() => createPluginRecordCoverage({ ...options, resolveRoot: () => null }), /root no longer exists/);
	const elsewhere = path.join(scratch, "other"), outsideFile = path.join(elsewhere, "other.jsonl");
	fs.mkdirSync(elsewhere);
	fs.writeFileSync(outsideFile, wire(row("a", "outside")));
	fs.symlinkSync(elsewhere, records, "junction");
	assert.throws(() => ledger.read(), /Unsafe record coverage directory/);
	assert.throws(() => ledger.checkpoint("a", [row("a", "forbidden")], allowed), /Unsafe record coverage directory/);
	fs.unlinkSync(records);
	fs.mkdirSync(records);
	fs.symlinkSync(elsewhere, directory, "junction");
	assert.throws(() => ledger.invalidateChat("a", allowed), /Unsafe record coverage directory/);
	fs.unlinkSync(directory);
	fs.mkdirSync(directory);
	fs.linkSync(outsideFile, file);
	assert.throws(() => ledger.read(), /Unsafe record coverage file/);
	assert.throws(() => ledger.checkpoint("a", [row("a", "forbidden")], allowed), /Unsafe record coverage file/);
	fs.unlinkSync(file);
	fs.mkdirSync(file);
	assert.throws(() => ledger.read(), /Unsafe record coverage file/);
	assert.equal(fs.readFileSync(outsideFile, "utf8"), wire(row("a", "outside")));
	fs.renameSync(root, path.join(scratch, "retired"));
	fs.mkdirSync(root);
	assert.throws(() => ledger.read(), /root changed/);
	assert.throws(() => ledger.checkpoint("a", [row("a", "forbidden")], allowed), /root changed/);
	assert.equal(fs.existsSync(records), false);
});

test("final fence refuses a different destination, including inode changes within the same directory", t => {
	const { file, directory, ledger } = fixture(t);
	const a = row("a", "before"), other = row("b", "external-replacement");
	ledger.checkpoint("a", [a], allowed);
	const sync = fs.fsyncSync;
	const rename = fs.renameSync;
	const previous = path.join(directory, "original");
	const renamed = t.mock.method(fs, "renameSync");
	t.mock.method(fs, "fsyncSync", (fd: number) => {
		sync(fd);
		rename(file, previous);
		fs.writeFileSync(file, wire(other));
	});
	assert.throws(() => ledger.checkpoint("a", [row("a", "after")], allowed), /destination changed/);
	assert.equal(renamed.mock.callCount(), 0);
	assert.equal(fs.readFileSync(file, "utf8"), wire(other));
	assert.equal(fs.readFileSync(previous, "utf8"), wire(a));
	assert.deepEqual(fs.readdirSync(directory).sort(), ["coverage.jsonl", "original"]);
});

test("final fence refuses a same-inode, same-size ledger edit after temp fsync", t => {
	const { file, directory, ledger } = fixture(t);
	ledger.checkpoint("a", [row("a", "before")], allowed);
	fs.utimesSync(file, 1_000_000_000, 1_000_000_000);
	const before = fs.statSync(file, { bigint: true });
	const external = wire(row("a", "edited"));
	const sync = fs.fsyncSync;
	const renamed = t.mock.method(fs, "renameSync");
	const synced = t.mock.method(fs, "fsyncSync", (fd: number) => {
		sync(fd);
		assert.ok(fs.readdirSync(directory).some(name => name.startsWith("coverage.jsonl.tmp-")));
		fs.writeFileSync(file, external);
		fs.utimesSync(file, 1_000_000_001, 1_000_000_001);
		const edited = fs.statSync(file, { bigint: true });
		assert.equal(edited.dev, before.dev);
		assert.equal(edited.ino, before.ino);
		assert.equal(edited.size, before.size);
		assert.notEqual(edited.mtimeNs, before.mtimeNs);
	});
	assert.throws(() => ledger.checkpoint("a", [row("a", "after")], allowed), /destination changed/);
	assert.equal(synced.mock.callCount(), 1);
	assert.equal(renamed.mock.callCount(), 0);
	assert.equal(fs.readFileSync(file, "utf8"), external);
	assert.deepEqual(fs.readdirSync(directory), ["coverage.jsonl"]);
});

test("a matching absent leaf is insufficient if its parent is replaced before publication", t => {
	const { file, directory, ledger } = fixture(t);
	const sync = fs.fsyncSync;
	const moved = `${directory}-retired`;
	t.mock.method(fs, "fsyncSync", (fd: number) => {
		sync(fd);
		fs.renameSync(directory, moved);
		fs.mkdirSync(directory);
	});
	assert.throws(() => ledger.checkpoint("a", [row("a", "one")], allowed), /destination changed/);
	assert.equal(fs.existsSync(file), false);
	assert.deepEqual(fs.readdirSync(directory), []);
	// The moved temp is no longer provably at this operation's owned name.
	assert.match(fs.readdirSync(moved)[0]!, /^coverage\.jsonl\.tmp-/);
});

test("configured credentials at the host ledger path are protected without opening plugin access", async t => {
	const { file, directory, root, scratch, options, ledger } = fixture(t);
	const protectedLedger = createPluginRecordCoverage({ ...options, authFile: file });
	assert.throws(() => protectedLedger.checkpoint("a", [row("a", "forbidden")], allowed), /reserved/);
	assert.equal(fs.existsSync(directory), false);
	ledger.checkpoint("a", [row("a", "ordinary-host-checkpoint")], allowed);
	const prior = fs.readFileSync(file);
	assert.throws(() => protectedLedger.read(), /reserved/);
	assert.throws(() => protectedLedger.invalidateChat("a", allowed), /reserved/);
	const alias = path.join(scratch, "credential-directory-alias");
	fs.symlinkSync(directory, alias, "junction");
	const viaAlias = createPluginRecordCoverage({ ...options, authFile: path.join(alias, "coverage.jsonl") });
	assert.throws(() => viaAlias.checkpoint("a", [row("a", "via alias")], allowed), /reserved/);
	const storage = createPluginStorage({ resolveRoot: () => root, signal: new AbortController().signal, requireActive: allowed });
	await assert.rejects(storage.withWriteScope(scope => scope.readJsonl("records/notebook/coverage.jsonl")), /reserved/);
	await assert.rejects(storage.withWriteScope(scope => scope.replaceText("records/notebook/coverage.jsonl", "forbidden")), /reserved/);
	assert.deepEqual(fs.readFileSync(file), prior);
});
