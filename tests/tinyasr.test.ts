import assert from "node:assert/strict";
import fs, { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { DICTATION_LANGUAGES } from "../src/core/dictation.ts";
import { TINYASR_LANGUAGES, TINYASR_PACKS, tinyAsrModelId, tinyAsrPack } from "../src/core/tinyasr.ts";
import { localSttRequest, type LocalSttDeps } from "../src/server/local-stt/http.ts";
import { modelFileUrl, tinyAsrSpec } from "../src/server/local-stt/model.ts";
import { createLocalTranscriber } from "../src/server/local-stt/runtime.ts";

test("each listed language belongs to one pack and to the dictation catalog", () => {
	const codes = TINYASR_PACKS.flatMap((pack) => pack.languages);
	assert.equal(new Set(codes).size, codes.length);
	for (const code of codes) assert.ok(DICTATION_LANGUAGES.some((item) => item.code === code), code);
	assert.deepEqual(TINYASR_LANGUAGES.map(({ code }) => code).sort(), [...codes].sort());
	assert.equal(tinyAsrPack("en-GB")?.name, "en-ru-uk", "a saved regional choice uses its base language");
	assert.equal(tinyAsrPack("multi"), undefined, "TinyASR cannot detect the language");
	assert.equal(tinyAsrPack("ca"), undefined);
});

test("model ids come only from the catalog, never from the request", async () => {
	const spec = tinyAsrSpec(tinyAsrModelId(tinyAsrPack("fa")!))!;
	assert.equal(modelFileUrl(spec, spec.files[0]!.name), `https://huggingface.co/TelegramMessenger/TinyASR/resolve/${spec.revision}/models/fa.tzf.gz`);
	for (const id of ["", "fa", "tinyasr-", "tinyasr-../../x"]) {
		assert.equal(tinyAsrSpec(id), undefined);
		const response = localSttRequest(new Request(`http://localhost/api/stt/local?model=${encodeURIComponent(id)}`), () => assert.fail("no model"));
		assert.equal((response as Response).status, 404);
	}
	assert.equal(localSttRequest(new Request("http://localhost/api/stt/local"), (deps) => deps.model.spec.label), "Parakeet v3");
});

test("every on-device model uses one child process, so one recording is transcribed at a time", () => {
	const deps = (query: string) => localSttRequest(new Request(`http://localhost/api/stt/local${query}`), (found) => found) as LocalSttDeps;
	const parakeet = deps("");
	const persian = deps("?model=tinyasr-fa");
	assert.notEqual(persian.model, parakeet.model);
	assert.equal(persian.transcriber, parakeet.transcriber);
	assert.equal(deps("?model=tinyasr-zh").transcriber, parakeet.transcriber);
});

// The real engine in the real child process. Recognition needs a downloaded
// model, so this covers loading it and reporting its own refusal.
test("the worker runs the WebAssembly engine and passes on why a model was refused", async () => {
	const dir = mkdtempSync(path.join(tmpdir(), "lh-tinyasr-"));
	const transcriber = createLocalTranscriber();
	try {
		writeFileSync(path.join(dir, "fa.tzf.gz"), gzipSync("not a model"));
		writeFileSync(path.join(dir, "silero_vad.onnx.gz"), gzipSync("not a model"));
		await assert.rejects(transcriber.transcribe(dir, new Uint8Array(32_000), new AbortController().signal, "fa"), /Could not load the speech model: not a tinyasr model file/);
	} finally {
		await transcriber.stop();
		rmSync(dir, { recursive: true, force: true });
	}
});

// The engine is replaced here: only its sessions and errors matter.
test("a refused or abandoned recording is freed and keeps the loaded model; a trap does not", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const memory = new WebAssembly.Memory({ initial: 1 });
	let loads = 0, freed = 0, at = 1024, trap = false;
	const allocate = (size: number) => { const start = at; at += size + 16; return start; };
	const answer = (events: unknown) => {
		const bytes = new TextEncoder().encode(JSON.stringify(events) + "\0");
		const start = allocate(bytes.length);
		new Uint8Array(memory.buffer).set(bytes, start);
		return start;
	};
	t.mock.method(WebAssembly, "Module", function () { return {}; } as never);
	t.mock.method(WebAssembly, "Instance", function () {
		loads++;
		return { exports: {
			memory, tinyasr_alloc: allocate, tinyasr_dealloc() {}, tinyasr_load: () => 1, tinyasr_clock: () => 0, tinyasr_session_new: () => 1,
			tinyasr_session_push() {
				if (trap) throw new WebAssembly.RuntimeError("unreachable");
				return answer([{ type: "commit", words: [{ text: "One.", start: 0, end: 0.25 }] }, { type: "partial", open: [{ text: "two" }], tail: [] }]);
			},
			tinyasr_session_finish: () => answer([]), tinyasr_session_free() { freed++; },
		} };
	} as never);
	const dir = mkdtempSync(path.join(tmpdir(), "lh-tinyasr-"));
	const require = createRequire(import.meta.url);
	const file = require.resolve("../src/server/local-stt/tinyasr.cjs");
	delete require.cache[file];
	const { transcribeTinyAsr } = require(file) as { transcribeTinyAsr(dir: string, pcm: Uint8Array, language: string, live: object): unknown };
	const piece = (id: string, offset: number, last = false) => transcribeTinyAsr(dir, new Uint8Array(200), "fa", { id, offset, last });
	try {
		for (const name of ["fa.tzf.gz", "silero_vad.onnx.gz"]) fs.writeFileSync(path.join(dir, name), gzipSync("x"));
		assert.deepEqual(piece("a", 0), { text: "One. two", settled: 4, until: 4000 });
		assert.throws(() => piece("a", 999), /interrupted/);
		assert.equal(freed, 1, "a missing piece ends its recording");
		piece("b", 0);
		assert.throws(() => piece("a", 100), /interrupted/);
		assert.equal(freed, 1, "a stale piece leaves the newer recording alone");
		t.mock.timers.tick(20_000);
		piece("b", 100);
		t.mock.timers.tick(20_000);
		assert.equal(freed, 1, "each piece restarts the wait");
		t.mock.timers.tick(10_000);
		assert.equal(freed, 2, "cancelled or closed: nothing more came");
		piece("c", 0);
		piece("c", 100, true);
		t.mock.timers.tick(60_000);
		assert.equal(freed, 3, "a finished recording is freed once");
		assert.equal(loads, 1);
		trap = true;
		assert.throws(() => piece("d", 0), /unreachable/);
		trap = false;
		piece("e", 0);
		assert.equal(loads, 2);
	} finally {
		delete require.cache[file];
		rmSync(dir, { recursive: true, force: true });
	}
});
