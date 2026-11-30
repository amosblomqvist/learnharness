import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { runPieces } from "../src/server/runtime/engine.ts";
import type { InstallCtx, Piece, PieceId, PieceStatus } from "../src/server/runtime/manifest.ts";
import { runtimePaths, type RuntimePaths } from "../src/server/runtime/paths.ts";

const BLOB = randomBytes(256 * 1024);
const BLOB_SHA = createHash("sha256").update(BLOB).digest("hex");

/** A local download server: `/blob` honours `Range`, `/fail` answers 500, and
 *  `/half` sends half of the blob and then hangs. */
type Fixture = { url(name: string): string; requests: { path: string; range?: string }[] };
const requests: Fixture["requests"] = [];
const server = http.createServer((req, res) => {
	const name = req.url ?? "";
	requests.push({ path: name, range: req.headers.range });
	if (name.startsWith("/fail")) return res.writeHead(500).end("nope");
	if (name.startsWith("/half")) {
		res.writeHead(200, { "Content-Length": BLOB.length });
		res.write(BLOB.subarray(0, BLOB.length / 2));
		return; // never ends: the client aborts
	}
	const range = /^bytes=(\d+)-$/.exec(req.headers.range ?? "");
	if (range) {
		const from = Number(range[1]);
		res.writeHead(206, { "Content-Length": BLOB.length - from, "Content-Range": `bytes ${from}-${BLOB.length - 1}/${BLOB.length}` });
		return res.end(BLOB.subarray(from));
	}
	res.writeHead(200, { "Content-Length": BLOB.length }).end(BLOB);
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const url = (name: string) => `${base}/${name}`;
after(() => {
	server.closeAllConnections();
	server.close();
});

function tempPaths(): RuntimePaths {
	return runtimePaths(fs.mkdtempSync(path.join(os.tmpdir(), "lh-runtime-")));
}

const readState = (p: RuntimePaths): Record<string, string> => (fs.existsSync(p.state) ? JSON.parse(fs.readFileSync(p.state, "utf8")) : {});

/** A piece that downloads one file and moves it to `bin/<id>`. */
function filePiece(id: PieceId, o: { from: string; sha?: string; needs?: PieceId[]; calls?: { install: number }; before?(ctx: InstallCtx): Promise<void> }): Piece {
	const target = (p: RuntimePaths) => path.join(p.bin, id);
	return {
		id,
		label: `Piece ${id}`,
		version: "1",
		bytes: BLOB.length,
		needs: o.needs ?? [],
		async install(ctx) {
			if (o.calls) o.calls.install++;
			await o.before?.(ctx);
			const file = await ctx.download(o.from, o.sha ?? BLOB_SHA, BLOB.length);
			fs.mkdirSync(ctx.paths.bin, { recursive: true });
			fs.renameSync(file, target(ctx.paths));
		},
		async verify(p) {
			return fs.existsSync(target(p)) && createHash("sha256").update(fs.readFileSync(target(p))).digest("hex") === BLOB_SHA;
		},
	};
}

const states = (s: PieceStatus[]) => Object.fromEntries(s.map((x) => [x.id, x.state]));

test("a ready piece is not reinstalled", async () => {
	const paths = tempPaths();
	fs.mkdirSync(paths.root, { recursive: true });
	fs.writeFileSync(paths.state, JSON.stringify({ tex: "1" }));
	let installs = 0;
	const piece: Piece = {
		id: "tex", label: "LaTeX", version: "1", bytes: 10, needs: [],
		async install() { installs++; },
		async verify() { return true; },
	};
	const result = await runPieces([piece], { paths, signal: new AbortController().signal, onStatus() {} });
	assert.equal(installs, 0);
	assert.deepEqual(result, [{ id: "tex", label: "LaTeX", state: "ready", doneBytes: 10, totalBytes: 10 }]);
	assert.equal(fs.existsSync(paths.lock), false, "the lock is released");
});

test("a checksum mismatch never installs", async () => {
	const paths = tempPaths();
	const result = await runPieces([filePiece("uv", { from: url("blob"), sha: "0".repeat(64) })], {
		paths, signal: new AbortController().signal, onStatus() {}, retryDelaysMs: [0, 0],
	});
	assert.equal(result[0]?.state, "failed");
	assert.match(result[0]?.error ?? "", /checksum mismatch for blob/);
	assert.equal(fs.existsSync(path.join(paths.bin, "uv")), false);
	assert.equal(readState(paths).uv, undefined);
});

test("an interrupted install leaves the piece missing and the next run finishes it", async () => {
	const paths = tempPaths();
	const abort = new AbortController();
	let piece = filePiece("ffmpeg", { from: url("half/blob") });
	const first = await runPieces([piece], {
		paths, signal: abort.signal,
		onStatus(s) { if ((s[0]?.doneBytes ?? 0) > 0) abort.abort(); },
	});
	assert.equal(first[0]?.state, "missing");
	assert.equal(fs.existsSync(path.join(paths.bin, "ffmpeg")), false);
	assert.equal(readState(paths).ffmpeg, undefined);

	requests.length = 0;
	piece = filePiece("ffmpeg", { from: url("blob") });
	const second = await runPieces([piece], { paths, signal: new AbortController().signal, onStatus() {} });
	assert.equal(second[0]?.state, "ready");
	assert.match(requests[0]?.range ?? "", /^bytes=[1-9]\d*-$/, "the second run resumes the partial file");
	assert.equal(await piece.verify(paths), true);
	assert.equal(readState(paths).ffmpeg, "1");
});

test("three failed tries mark the piece failed and later pieces that need it are skipped", async () => {
	const paths = tempPaths();
	requests.length = 0;
	const dependent = { install: 0 };
	const result = await runPieces([
		filePiece("uv", { from: url("fail/uv") }),
		filePiece("python", { from: url("blob"), needs: ["uv"], calls: dependent }),
		filePiece("ffmpeg", { from: url("blob") }),
	], { paths, signal: new AbortController().signal, onStatus() {}, retryDelaysMs: [0, 0] });
	assert.deepEqual(states(result), { uv: "failed", python: "skipped", ffmpeg: "ready" });
	assert.match(result[0]?.error ?? "", /HTTP 500/);
	assert.equal(requests.filter((r) => r.path === "/fail/uv").length, 3);
	assert.equal(dependent.install, 0);
	assert.deepEqual(readState(paths), { ffmpeg: "1" });
});

test("a second runner waits on the lock instead of installing", async () => {
	const paths = tempPaths();
	const calls = { install: 0 };
	let release!: () => void;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	let installing!: () => void;
	const started = new Promise<void>((resolve) => { installing = resolve; });
	const piece = filePiece("tex", { from: url("blob"), calls, before: async () => { installing(); await gate; } });

	const first = runPieces([piece], { paths, signal: new AbortController().signal, onStatus() {} });
	await started;
	assert.equal(fs.readFileSync(paths.lock, "utf8").trim(), String(process.pid));

	let sawWaiting!: () => void;
	const waiting = new Promise<void>((resolve) => { sawWaiting = resolve; });
	const seen: string[] = [];
	const second = runPieces([piece], {
		paths, signal: new AbortController().signal, lockPollMs: 10,
		onStatus(s) { seen.push(s.map((x) => x.state).join()); if (s.every((x) => x.state === "waiting")) sawWaiting(); },
	});
	await waiting;
	release();

	assert.equal((await first)[0]?.state, "ready");
	assert.equal((await second)[0]?.state, "ready");
	assert.equal(calls.install, 1);
	assert.ok(!seen.includes("installing"), "the second runner never installs");
	assert.equal(fs.existsSync(paths.lock), false);
});

test("while waiting on another process's lock, installed pieces report ready", async () => {
	const paths = tempPaths();
	fs.mkdirSync(paths.root, { recursive: true });
	fs.mkdirSync(paths.bin, { recursive: true });
	fs.writeFileSync(path.join(paths.bin, "tex"), BLOB);
	fs.writeFileSync(paths.state, JSON.stringify({ tex: "1" }));
	fs.writeFileSync(paths.lock, String(process.ppid)); // another live process
	const calls = { install: 0 };
	const pieces = [filePiece("tex", { from: url("blob"), calls }), filePiece("uv", { from: url("blob"), calls })];
	const abort = new AbortController();
	let seen!: (s: PieceStatus[]) => void;
	const waiting = new Promise<PieceStatus[]>((resolve) => { seen = resolve; });
	const run = runPieces(pieces, {
		paths, signal: abort.signal, lockPollMs: 10,
		onStatus(s, checked) { if (checked && s.some((x) => x.state === "waiting")) seen(s); },
	});
	const s = await waiting;
	abort.abort();
	await run;
	fs.rmSync(paths.lock);
	assert.deepEqual(states(s), { tex: "ready", uv: "waiting" });
	assert.equal(calls.install, 0);
});

test("a stale lock from a dead process is removed", async () => {
	const paths = tempPaths();
	const dead = spawnSync(process.execPath, ["-e", ""]).pid;
	fs.mkdirSync(paths.root, { recursive: true });
	fs.writeFileSync(paths.lock, String(dead));
	const seen: string[] = [];
	const result = await runPieces([filePiece("kokoro", { from: url("blob") })], {
		paths, signal: new AbortController().signal, lockPollMs: 10,
		onStatus(s) { seen.push(...s.map((x) => x.state)); },
	});
	assert.equal(result[0]?.state, "ready");
	assert.ok(!seen.includes("waiting"));
	assert.equal(fs.existsSync(paths.lock), false);
});

test("run uses the runtime env and fails with stderr's last line", async () => {
	const paths = tempPaths();
	const piece: Piece = {
		id: "whisper", label: "Whisper", version: "1", bytes: 1, needs: [],
		async install(ctx) {
			const out = path.join(ctx.stage, "env.txt");
			await ctx.run(process.execPath, ["-e", `require("fs").writeFileSync(${JSON.stringify(out)}, process.env.HF_HOME)`]);
			assert.equal(fs.readFileSync(out, "utf8"), paths.hfHome);
			await ctx.run(process.execPath, ["-e", `console.error("first\\nlast words"); process.exit(3)`]);
		},
		async verify() { return false; },
	};
	const result = await runPieces([piece], { paths, signal: new AbortController().signal, onStatus() {}, retryDelaysMs: [0, 0] });
	assert.equal(result[0]?.state, "failed");
	assert.equal(result[0]?.error, "last words");
});
