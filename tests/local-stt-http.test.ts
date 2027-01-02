import assert from "node:assert/strict";
import { test } from "node:test";
import { localSttDownloadResponse, localSttRemoveResponse, localSttStatusResponse, transcribeParakeet, type LocalSttDeps } from "../src/server/local-stt/http.ts";
import { PARAKEET_V3 } from "../src/server/local-stt/model.ts";

function fixture() {
	let ready = true;
	let downloads = 0;
	let transcriptions = 0;
	let removed = false;
	let close!: () => void;
	const stopped = new Promise<void>((resolve) => { close = resolve; });
	const deps: LocalSttDeps = {
		model: {
			spec: PARAKEET_V3,
			status: () => ({ state: ready ? "ready" : "missing", totalBytes: 10 }),
			directory: () => ready ? "model" : null,
			async download() { downloads++; },
			async remove() { removed = true; ready = false; },
		},
		transcriber: {
			async transcribe() { transcriptions++; return "hello"; },
			async live() { return { text: "hello", settled: 5, until: 0 }; },
			stop: () => stopped,
		},
	};
	return { deps, close, counts: () => ({ downloads, transcriptions, removed }) };
}

test("managed model API status and transcription are independent of cloud keys; explicit POST is the only download trigger", async () => {
	const { deps, counts } = fixture();
	const status = localSttStatusResponse(deps);
	assert.equal(status.headers.get("cache-control"), "no-store");
	assert.deepEqual(await status.json(), { model: { state: "ready", totalBytes: 10, id: PARAKEET_V3.id, label: PARAKEET_V3.label } });
	assert.equal(await transcribeParakeet(new Uint8Array([0, 1]), new AbortController().signal, deps), "hello");
	assert.deepEqual(counts(), { downloads: 0, transcriptions: 1, removed: false });
	localSttDownloadResponse(deps);
	assert.equal(counts().downloads, 1);
});

test("removal fences inference and download until worker closes, including concurrent deletes", async () => {
	const { deps, counts, close } = fixture();
	const first = localSttRemoveResponse(deps);
	const second = localSttRemoveResponse(deps);
	assert.equal(localSttDownloadResponse(deps).status, 409);
	await assert.rejects(transcribeParakeet(new Uint8Array([0, 1]), new AbortController().signal, deps), /removal/);
	assert.deepEqual(counts(), { downloads: 0, transcriptions: 0, removed: false });
	close();
	assert.equal((await first).status, 200);
	assert.equal((await second).status, 200);
	assert.equal(counts().removed, true);
	await assert.rejects(transcribeParakeet(new Uint8Array([0, 1]), new AbortController().signal, deps), /not downloaded/);
	localSttDownloadResponse(deps);
	assert.equal(counts().downloads, 1);
});
