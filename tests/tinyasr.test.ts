import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
