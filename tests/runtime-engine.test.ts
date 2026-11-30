import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { classifyFailure, runPieces } from "../src/server/runtime/engine.ts";
import type { InstallCtx, Piece, PieceId, PieceStatus } from "../src/server/runtime/manifest.ts";
import { runtimePaths, type RuntimePaths } from "../src/server/runtime/paths.ts";
import { output } from "../src/server/runtime/pieces/common.ts";

const BLOB = randomBytes(256 * 1024);
const BLOB_SHA = createHash("sha256").update(BLOB).digest("hex");

/** A local download server: `/blob` honours `Range`, `/fail` answers 500,
 *  `/half` sends half of the blob and then hangs, and `/reset` sends half and
 *  then drops the connection. */
type Fixture = { url(name: string): string; requests: { path: string; range?: string }[] };
const requests: Fixture["requests"] = [];
const server = http.createServer((req, res) => {
	const name = req.url ?? "";
	requests.push({ path: name, range: req.headers.range });
	if (name.startsWith("/fail")) return res.writeHead(500).end("nope");
	if (name.startsWith("/reset")) {
		res.writeHead(200, { "Content-Length": BLOB.length });
		res.write(BLOB.subarray(0, BLOB.length / 2));
		setTimeout(() => res.socket?.destroy(), 20);
		return;
	}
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
	assert.equal(JSON.parse(fs.readFileSync(paths.lock, "utf8")).pid, process.pid);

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
		id: "whisper-env", label: "Dictation Python", version: "1", bytes: 1, needs: [],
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

/** A piece that throws `error` on every try. */
function throwing(id: PieceId, error: unknown): Piece {
	return {
		id, label: `Piece ${id}`, version: "1", bytes: 1, needs: [],
		async install() { throw error; },
		async verify() { return false; },
	};
}

test("each failure gets its reason copy", async () => {
	const paths = tempPaths();
	const coded = (message: string, code: string) => Object.assign(new Error(message), { code });
	const result = await runPieces([
		throwing("uv", coded("getaddrinfo ENOTFOUND github.com", "ENOTFOUND")),
		throwing("python", new TypeError("fetch failed", { cause: coded("connect ECONNREFUSED", "ECONNREFUSED") })),
		throwing("tex", coded("ENOSPC: no space left on device, write", "ENOSPC")),
		throwing("video-env", new Error("Videos need macOS 14 or later.")),
		throwing("kokoro", new Error("huggingface_hub exploded")),
		throwing("whisper-model", new Error("error: No space left on device (os error 28)")),
		throwing("ffmpeg", new Error("download failed for ffmpeg.zip: getaddrinfo EAI_AGAIN ffmpeg.martin-riedl.de")),
	], { paths, signal: new AbortController().signal, onStatus() {}, retryDelaysMs: [0, 0] });
	assert.deepEqual(Object.fromEntries(result.map((s) => [s.id, s.reason])), {
		uv: "No internet connection.",
		python: "No internet connection.",
		tex: "Not enough disk space.",
		"video-env": "Videos need macOS 14 or later.",
		kokoro: "Couldn't install Voice model.",
		"whisper-model": "Not enough disk space.",
		ffmpeg: "No internet connection.",
	});
	assert.ok(result.every((s) => s.state === "failed" && s.error));
});

test("classifyFailure names each piece by its label", () => {
	const labels = Object.fromEntries((["tex", "uv", "python", "video-env", "kokoro", "ffmpeg", "whisper-env", "whisper-model"] as PieceId[]).map((id) => [id, classifyFailure(new Error("x"), throwing(id, null))]));
	assert.deepEqual(labels, {
		tex: "Couldn't install LaTeX.",
		uv: "Couldn't install uv.",
		python: "Couldn't install Python.",
		"video-env": "Couldn't install Video tools.",
		kokoro: "Couldn't install Voice model.",
		ffmpeg: "Couldn't install ffmpeg.",
		"whisper-env": "Couldn't install Dictation Python.",
		"whisper-model": "Couldn't install Dictation model.",
	});
	for (const code of ["ENOTFOUND", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EAI_AGAIN"]) {
		assert.equal(classifyFailure(Object.assign(new Error("x"), { code }), throwing("uv", null)), "No internet connection.", code);
	}
});

test("a piece fails with Not enough disk space. before downloading when free space is short", async () => {
	const paths = tempPaths();
	let fetches = 0;
	const calls = { install: 0 };
	const asked: string[] = [];
	const piece = filePiece("tex", { from: url("blob"), calls });
	const result = await runPieces([piece], {
		paths, signal: new AbortController().signal, onStatus() {}, retryDelaysMs: [0, 0],
		fetch: (async () => { fetches++; throw new Error("no"); }) as typeof fetch,
		// One byte short of size × 2 + 2 GB.
		freeBytes: (dir) => { asked.push(dir); return BLOB.length * 2 + 2e9 - 1; },
	});
	assert.equal(result[0]?.state, "failed");
	assert.equal(result[0]?.reason, "Not enough disk space.");
	assert.equal(fetches, 0);
	assert.equal(calls.install, 0);
	assert.deepEqual(asked, [paths.root]);
	const enough = await runPieces([piece], { paths, signal: new AbortController().signal, onStatus() {}, freeBytes: () => BLOB.length * 2 + 2e9 });
	assert.equal(enough[0]?.state, "ready");
});

test("a lock older than boot time is stale even if its PID is alive", async () => {
	const paths = tempPaths();
	fs.mkdirSync(paths.root, { recursive: true });
	const beforeBoot = Date.now() - os.uptime() * 1000 - 60_000;
	fs.writeFileSync(paths.lock, JSON.stringify({ pid: process.ppid, startedAt: beforeBoot }));
	const seen: string[] = [];
	const result = await runPieces([filePiece("kokoro", { from: url("blob") })], {
		paths, signal: AbortSignal.timeout(5000), lockPollMs: 10, // fails instead of waiting forever
		onStatus(s) { seen.push(...s.map((x) => x.state)); },
	});
	assert.equal(result[0]?.state, "ready");
	assert.ok(!seen.includes("waiting"));
	assert.equal(fs.existsSync(paths.lock), false);
});

test("a lock taken since boot by a live process is respected", async () => {
	const paths = tempPaths();
	fs.mkdirSync(paths.root, { recursive: true });
	fs.writeFileSync(paths.lock, JSON.stringify({ pid: process.ppid, startedAt: Date.now() }));
	const abort = new AbortController();
	const seen: string[] = [];
	await runPieces([filePiece("kokoro", { from: url("blob") })], {
		paths, signal: abort.signal, lockPollMs: 10,
		onStatus(s) { seen.push(...s.map((x) => x.state)); if (s.some((x) => x.state === "waiting")) abort.abort(); },
	});
	assert.ok(seen.includes("waiting"));
	assert.equal(fs.existsSync(path.join(paths.bin, "kokoro")), false);
	fs.rmSync(paths.lock);
});

test("installer children get no API keys and no UV_/PIP_/PYTHON* overrides, and UV_LINK_MODE=clone", async () => {
	const paths = tempPaths();
	fs.mkdirSync(paths.root, { recursive: true });
	const set = { ANTHROPIC_API_KEY: "sk-secret", GITHUB_TOKEN: "t", UV_INDEX_URL: "http://evil", UV_LINK_MODE: "hardlink", PIP_INDEX_URL: "http://evil", PYTHONPATH: "/evil", PYTHONHOME: "/evil", LH_DATA_DIR_X: "x" };
	const saved = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
	Object.assign(process.env, set);
	const dump = `process.stdout.write(JSON.stringify(process.env)); require("fs").writeFileSync(process.argv[1], JSON.stringify(process.env))`;
	try {
		const out = path.join(paths.root, "env.json");
		const piece: Piece = {
			id: "uv", label: "uv", version: "1", bytes: 1, needs: [],
			async install(ctx) { await ctx.run(process.execPath, ["-e", dump, out]); },
			async verify() { return fs.existsSync(out); },
		};
		const result = await runPieces([piece], { paths, signal: new AbortController().signal, onStatus() {} });
		assert.equal(result[0]?.state, "ready");
		const viaRun = JSON.parse(fs.readFileSync(out, "utf8")) as Record<string, string>;
		const viaOutput = JSON.parse((await output(process.execPath, ["-e", dump, path.join(paths.root, "env2.json")], paths)) ?? "{}") as Record<string, string>;
		for (const env of [viaRun, viaOutput]) {
			const leaked = Object.keys(env).filter((k) => /KEY|TOKEN/.test(k) || k.startsWith("LH_") || k.startsWith("PIP_") || k.startsWith("PYTHON"));
			assert.deepEqual(leaked, []);
			assert.deepEqual(Object.keys(env).filter((k) => k.startsWith("UV_")).sort(), ["UV_CACHE_DIR", "UV_LINK_MODE", "UV_PYTHON_INSTALL_DIR"]);
			assert.equal(env.UV_LINK_MODE, "clone");
			assert.equal(env.UV_CACHE_DIR, paths.uvCache);
			assert.equal(env.HF_HOME, paths.hfHome);
		}
	} finally {
		for (const [k, v] of Object.entries(saved)) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
	}
});

test("a refused connection through ctx.download says No internet connection.", async () => {
	const closed = http.createServer();
	await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
	const port = (closed.address() as AddressInfo).port;
	await new Promise<void>((resolve) => closed.close(() => resolve()));
	const paths = tempPaths();
	const result = await runPieces([filePiece("tex", { from: `http://127.0.0.1:${port}/TinyTeX.tar.xz` })], {
		paths, signal: new AbortController().signal, onStatus() {}, retryDelaysMs: [0, 0],
	});
	assert.equal(result[0]?.state, "failed");
	assert.match(result[0]?.error ?? "", /^download failed for TinyTeX\.tar\.xz: fetch failed/);
	assert.equal(result[0]?.reason, "No internet connection.");
});

test("a download cut off mid-stream says No internet connection.", async () => {
	const paths = tempPaths();
	const result = await runPieces([filePiece("ffmpeg", { from: url("reset/blob") })], {
		paths, signal: new AbortController().signal, onStatus() {}, retryDelaysMs: [0, 0],
	});
	assert.equal(result[0]?.state, "failed");
	assert.equal(result[0]?.reason, "No internet connection.");
});

test("a child's network error anywhere in its stderr says No internet connection.", async () => {
	const child = (lines: string[]): Piece => ({
		id: "video-env", label: "Video tools", version: "1", bytes: 1, needs: [],
		async install(ctx) {
			await ctx.run(process.execPath, ["-e", `${lines.map((l) => `console.error(${JSON.stringify(l)})`).join(";")}; process.exit(1)`]);
		},
		async verify() { return false; },
	});
	const reason = async (lines: string[]) => (await runPieces([child(lines)], { paths: tempPaths(), signal: new AbortController().signal, onStatus() {}, retryDelaysMs: [0, 0] }))[0]?.reason;
	// uv: the phrase is not on the last line.
	assert.equal(await reason(["  × Failed to fetch: `https://pypi.org/simple/torch/`", "  ╰─▶ error sending request for url"]), "No internet connection.");
	assert.equal(await reason(["requests.exceptions.ConnectionError: HTTPSConnectionPool(host='huggingface.co', port=443)"]), "No internet connection.");
	assert.equal(await reason(["curl: (6) Could not resolve host: mirror.ctan.org"]), "No internet connection.");
	assert.equal(await reason(["Traceback (most recent call last):", "ValueError: bad wheel"]), "Couldn't install Video tools.");
});

test("classifyFailure finds network codes deep in causes, including AggregateError", () => {
	const piece = throwing("tex", null);
	const agg = Object.assign(new AggregateError([Object.assign(new Error("connect ECONNREFUSED ::1:80"), { code: "ECONNREFUSED" })], ""), { code: "ECONNREFUSED" });
	assert.equal(classifyFailure(new Error("download failed for x: fetch failed", { cause: new TypeError("fetch failed", { cause: agg }) }), piece), "No internet connection.");
	const inner = new AggregateError([Object.assign(new Error(""), { code: "ETIMEDOUT" })], "");
	assert.equal(classifyFailure(new Error("download failed for x", { cause: inner }), piece), "No internet connection.");
	for (const code of ["UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]) {
		assert.equal(classifyFailure(new Error("x", { cause: Object.assign(new Error("y"), { code }) }), piece), "No internet connection.", code);
	}
	assert.equal(classifyFailure(new TypeError("terminated"), piece), "No internet connection.");
});
