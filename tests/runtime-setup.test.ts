import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { beforeEach, test } from "node:test";
import { subscribe } from "../src/core/events.ts";
import type { Piece, PieceId } from "../src/server/runtime/manifest.ts";
import { refreshRuntimeStatus, retryRuntimeSetup, runtimeSetupIdle, runtimeStatus, startRuntimeSetup } from "../src/server/runtime/setup.ts";

const IDS: PieceId[] = ["tex", "uv", "python", "video-env", "kokoro", "ffmpeg", "whisper"];

beforeEach(() => {
	delete (globalThis as { __jltRuntime?: unknown }).__jltRuntime;
});

function tempEnv(): NodeJS.ProcessEnv {
	return { LH_RUNTIME_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "lh-setup-")) } as unknown as NodeJS.ProcessEnv;
}

/** Fake pieces: installing writes a marker file; `fail` ids throw until cleared. */
function fakePieces(calls: Record<string, number>, fail = new Set<string>()): Piece[] {
	return IDS.map((id) => ({
		id,
		label: id,
		version: "1",
		bytes: 100,
		needs: [],
		async install(ctx) {
			calls[id] = (calls[id] ?? 0) + 1;
			if (fail.has(id)) throw new Error("no network");
			fs.mkdirSync(ctx.paths.bin, { recursive: true });
			fs.writeFileSync(path.join(ctx.paths.bin, id), "x");
		},
		async verify(p) {
			return fs.existsSync(path.join(p.bin, id));
		},
	}));
}

const opts = (env: NodeJS.ProcessEnv, pieces: Piece[]) => ({ env, pieces, supported: true, retryDelaysMs: [0, 0] });

test("starting twice runs one job", async () => {
	const calls: Record<string, number> = {};
	const o = opts(tempEnv(), fakePieces(calls));
	startRuntimeSetup(o);
	startRuntimeSetup(o);
	await runtimeSetupIdle();
	assert.deepEqual(Object.values(calls), [1, 1, 1, 1, 1, 1, 1]);
	assert.equal(runtimeStatus().ready.videos, true);
});

test("skipped in tests and CI", async () => {
	const calls: Record<string, number> = {};
	startRuntimeSetup({ ...opts({ ...tempEnv(), CI: "1" }, fakePieces(calls)) });
	await runtimeSetupIdle();
	assert.deepEqual(calls, {});
	await refreshRuntimeStatus();
	assert.ok(runtimeStatus().pieces.every((p) => p.state === "missing"));
});

test("unsupported machines report supported: false and never install", async () => {
	const calls: Record<string, number> = {};
	startRuntimeSetup({ ...opts(tempEnv(), fakePieces(calls)), supported: false });
	retryRuntimeSetup();
	await runtimeSetupIdle();
	assert.deepEqual(calls, {});
	const s = runtimeStatus();
	assert.equal(s.supported, false);
	assert.equal(s.ready.practice, false);
});

test("status groups pieces per feature", async () => {
	const env = tempEnv();
	const root = env.LH_RUNTIME_DIR!;
	fs.mkdirSync(path.join(root, "bin"), { recursive: true });
	fs.writeFileSync(path.join(root, "bin", "tex"), "x");
	fs.writeFileSync(path.join(root, "state.json"), JSON.stringify({ tex: "1" }));
	// No job running (CI): status comes from state.json + verify.
	{
		startRuntimeSetup({ ...opts({ ...env, CI: "1" }, fakePieces({})) });
		const s = await refreshRuntimeStatus();
		assert.equal(s.ready.practice, true);
		assert.equal(s.ready.videos, false);
		assert.equal(s.ready.dictation, false);
		assert.equal(s.percent.practice, 100);
		assert.equal(s.percent.videos, Math.round(100 / 6));
		assert.equal(s.percent.dictation, 0);
		assert.equal(s.doneBytes, 100);
		assert.equal(s.totalBytes, 700);
	}
});

test("retry restarts only pieces that are not ready", async () => {
	const calls: Record<string, number> = {};
	const fail = new Set(["kokoro"]);
	startRuntimeSetup(opts(tempEnv(), fakePieces(calls, fail)));
	await runtimeSetupIdle();
	assert.equal(runtimeStatus().pieces.find((p) => p.id === "kokoro")?.state, "failed");
	fail.clear();
	for (const k of Object.keys(calls)) calls[k] = 0;
	retryRuntimeSetup();
	await runtimeSetupIdle();
	assert.deepEqual(Object.fromEntries(Object.entries(calls).filter(([, n]) => n > 0)), { kokoro: 1 });
	assert.equal(runtimeStatus().ready.videos, true);
});

test("every status change emits runtime-changed", async () => {
	let n = 0;
	const off = subscribe((e) => {
		if (e.type === "runtime-changed") n++;
	});
	startRuntimeSetup(opts(tempEnv(), fakePieces({})));
	await runtimeSetupIdle();
	off();
	assert.ok(n >= 8, `expected many emits, got ${n}`);
});

test("status is known piece by piece on a machine that is already set up", async () => {
	const env = tempEnv();
	const root = env.LH_RUNTIME_DIR!;
	const calls: Record<string, number> = {};
	const pieces = fakePieces(calls);
	fs.mkdirSync(path.join(root, "bin"), { recursive: true });
	for (const id of IDS) fs.writeFileSync(path.join(root, "bin", id), "x");
	fs.writeFileSync(path.join(root, "state.json"), JSON.stringify(Object.fromEntries(IDS.map((id) => [id, "1"]))));
	let release!: () => void;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	let reached!: () => void;
	const atUv = new Promise<void>((resolve) => { reached = resolve; });
	const uv = pieces.find((p) => p.id === "uv")!;
	const verify = uv.verify.bind(uv);
	uv.verify = async (p) => { reached(); await gate; return verify(p); };

	startRuntimeSetup(opts(env, pieces));
	assert.equal(runtimeStatus().checked, false, "nothing is known before the first check");
	await atUv;
	const mid = runtimeStatus();
	assert.equal(mid.checked, false);
	assert.equal(mid.ready.practice, true, "tex is known as soon as its own check passes");
	assert.equal(mid.ready.videos, false);
	release();
	await runtimeSetupIdle();
	const done = runtimeStatus();
	assert.equal(done.checked, true);
	assert.equal(done.ready.videos, true);
	assert.deepEqual(calls, {}, "nothing is reinstalled");
});

test("a setup that cannot start marks every piece failed", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-setup-"));
	const file = path.join(dir, "not-a-folder");
	fs.writeFileSync(file, "x");
	const calls: Record<string, number> = {};
	startRuntimeSetup(opts({ LH_RUNTIME_DIR: path.join(file, "runtime") } as unknown as NodeJS.ProcessEnv, fakePieces(calls)));
	await runtimeSetupIdle();
	const s = runtimeStatus();
	assert.equal(s.checked, true);
	assert.ok(s.pieces.every((p) => p.state === "failed" && p.error));
	assert.deepEqual(calls, {});
});
