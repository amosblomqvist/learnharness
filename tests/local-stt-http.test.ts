import assert from "node:assert/strict";
import { test } from "node:test";
import { LOCAL_STT_MAX_BYTES } from "../src/core/dictation.ts";
import {
	localSttDownloadResponse,
	localSttRemoveResponse,
	localSttStatusResponse,
	localSttTranscribeResponse,
	type LocalSttDeps,
} from "../src/server/local-stt/http.ts";
import { PARAKEET_V3, type LocalSttModel } from "../src/server/local-stt/model.ts";
import type { LocalTranscriber } from "../src/server/local-stt/runtime.ts";
import type { AppleSpeech } from "../src/server/local-stt/apple.ts";
import type { AppleSpeechModelState, AppleSpeechStatus, LocalSttModelState } from "../src/core/dictation.ts";

/** Apple's recognizer: null = unavailable here (Parakeet), else the chosen language's model state. */
function fakeApple(state: AppleSpeechModelState["state"] | null, calls: string[], clips: Uint8Array[]) {
	let current = state;
	const requested: (string | undefined)[] = [];
	const apple = {
		status: async (locale?: string): Promise<AppleSpeechStatus | null> => {
			requested.push(locale);
			if (current === null) return null;
			const id = locale ?? "en_US";
			const model = current === "downloading" ? { state: "downloading" as const, fraction: 0.25 } : { state: current };
			return { ...model, locale: id, label: id === "de_DE" ? "German (Germany)" : "English (United States)", locales: [] };
		},
		supports: async () => current !== null,
		install: (locale: string) => { calls.push(`install ${locale}`); current = "downloading"; },
		cancel: (locale: string) => { calls.push(`cancel ${locale}`); },
		transcribe: async (locale: string, pcm: Uint8Array) => { clips.push(pcm); return `apple heard ${pcm.byteLength} bytes in ${locale}`; },
	} as unknown as AppleSpeech;
	return { apple, requested };
}

function deps(state: LocalSttModelState["state"] = "ready", options: {
	key?: boolean;
	transcribe?: (dir: string, pcm: Uint8Array) => Promise<string>;
	apple?: AppleSpeechModelState["state"];
	appleLocale?: string;
} = {}) {
	const calls: string[] = [];
	const clips: Uint8Array[] = [];
	let current = state;
	const model = {
		spec: PARAKEET_V3,
		status: () => current === "downloading"
			? { state: "downloading", receivedBytes: 5, totalBytes: 10 }
			: current === "ready" ? { state: "ready", totalBytes: 10 } : { state: "missing", totalBytes: 10 },
		directory: () => current === "ready" ? "/models/parakeet" : null,
		download: async () => { calls.push("download"); current = "downloading"; },
		cancel: () => { calls.push("cancel"); },
		remove: async () => { calls.push("remove"); current = "missing"; },
	} as unknown as LocalSttModel;
	const transcriber = {
		transcribe: async (dir: string, pcm: Uint8Array) => {
			clips.push(pcm);
			return options.transcribe ? options.transcribe(dir, pcm) : `heard ${pcm.byteLength} bytes in ${dir}`;
		},
		stop: async () => { calls.push("stop"); },
	} as unknown as LocalTranscriber;
	const { apple, requested } = fakeApple(options.apple ?? null, calls, clips);
	const d: LocalSttDeps = { model, transcriber, hasDeepgramKey: () => options.key ?? false, apple, appleLocale: () => options.appleLocale };
	return { d, calls, clips, requested };
}

const pcmRequest = (bytes: Uint8Array<ArrayBuffer> | null, type = "application/octet-stream") =>
	new Request("http://127.0.0.1/api/stt/local/transcribe", { method: "POST", headers: { "content-type": type }, body: bytes });

test("status reports the engine-deciding key and the model state, uncached", async () => {
	const { d } = deps("ready", { key: true });
	const res = await localSttStatusResponse(d);
	assert.equal(res.headers.get("cache-control"), "no-store");
	assert.deepEqual(await res.json(), {
		deepgramKey: true,
		engine: "parakeet",
		model: { state: "ready", totalBytes: 10, id: PARAKEET_V3.id, label: "Parakeet v3" },
	});
});

test("download starts in the background and answers with the downloading state", async () => {
	const { d, calls } = deps("missing");
	const body = await (await localSttDownloadResponse(d)).json();
	assert.deepEqual(calls, ["download"]);
	assert.equal(body.model.state, "downloading");
});

test("delete cancels a download, or stops the child before removing the model", async () => {
	const downloading = deps("downloading");
	await localSttRemoveResponse(downloading.d);
	assert.deepEqual(downloading.calls, ["cancel"]);
	const ready = deps("ready");
	const body = await (await localSttRemoveResponse(ready.d)).json();
	assert.deepEqual(ready.calls, ["stop", "remove"]);
	assert.equal(body.model.state, "missing");
});

test("transcribe passes raw PCM to the model directory and returns the text", async () => {
	const { d, clips } = deps();
	const res = await localSttTranscribeResponse(pcmRequest(new Uint8Array([1, 0, 2, 0])), d);
	assert.equal(res.status, 200);
	assert.deepEqual(await res.json(), { text: "heard 4 bytes in /models/parakeet" });
	assert.deepEqual([...clips[0]!], [1, 0, 2, 0]);
});

test("transcribe refuses the wrong type, a missing model, odd bytes, and oversize clips", async () => {
	const ready = deps();
	assert.equal((await localSttTranscribeResponse(pcmRequest(new Uint8Array(2), "text/plain"), ready.d)).status, 415);
	assert.equal((await localSttTranscribeResponse(pcmRequest(new Uint8Array(3)), ready.d)).status, 400);
	const tooBig = await localSttTranscribeResponse(pcmRequest(new Uint8Array(LOCAL_STT_MAX_BYTES + 2)), ready.d);
	assert.equal(tooBig.status, 413);
	assert.match((await tooBig.json()).error, /10 minutes/);
	assert.equal((await localSttTranscribeResponse(pcmRequest(new Uint8Array(LOCAL_STT_MAX_BYTES)), ready.d)).status, 200);
	assert.equal(ready.clips.length, 1);
	const missing = deps("missing");
	assert.equal((await localSttTranscribeResponse(pcmRequest(new Uint8Array(2)), missing.d)).status, 409);
	assert.equal(missing.clips.length, 0);
});

test("an empty clip is an empty transcript; an engine failure is a 500 with its message", async () => {
	const empty = deps();
	assert.deepEqual(await (await localSttTranscribeResponse(pcmRequest(null), empty.d)).json(), { text: "" });
	assert.equal(empty.clips.length, 0);
	const failing = deps("ready", { transcribe: async () => { throw new Error("On-device dictation stopped unexpectedly (signal SIGSEGV)"); } });
	const res = await localSttTranscribeResponse(pcmRequest(new Uint8Array(2)), failing.d);
	assert.equal(res.status, 500);
	assert.deepEqual(await res.json(), { error: "On-device dictation stopped unexpectedly (signal SIGSEGV)" });
});

test("where Apple's recognizer runs, status names it with the saved language's model", async () => {
	const { d, requested } = deps("missing", { apple: "ready", appleLocale: "de_DE" });
	const body = await (await localSttStatusResponse(d)).json();
	assert.equal(body.engine, "apple");
	assert.deepEqual(body.apple, { state: "ready", locale: "de_DE", label: "German (Germany)", locales: [] });
	assert.equal(body.model.state, "missing", "the Parakeet model is still reported, unused");
	assert.deepEqual(requested, ["de_DE"]);
});

test("Apple: download asks macOS for the language's model, never the Parakeet one", async () => {
	const { d, calls } = deps("missing", { apple: "missing" });
	const body = await (await localSttDownloadResponse(d)).json();
	assert.deepEqual(calls, ["install en_US"]);
	assert.equal(body.apple.state, "downloading");
	const ready = deps("missing", { apple: "ready" });
	await localSttDownloadResponse(ready.d);
	assert.deepEqual(ready.calls, [], "an installed language downloads nothing");
});

test("Apple: delete only stops a download; macOS owns the models", async () => {
	const downloading = deps("ready", { apple: "downloading" });
	await localSttRemoveResponse(downloading.d);
	assert.deepEqual(downloading.calls, ["cancel en_US"]);
	const ready = deps("ready", { apple: "ready" });
	await localSttRemoveResponse(ready.d);
	assert.deepEqual(ready.calls, [], "neither the Apple model nor the Parakeet one is removed");
});

test("Apple: transcribe sends the clip to the recognizer in the saved language", async () => {
	const { d, clips } = deps("missing", { apple: "ready", appleLocale: "de_DE" });
	const res = await localSttTranscribeResponse(pcmRequest(new Uint8Array([1, 0, 2, 0])), d);
	assert.equal(res.status, 200);
	assert.deepEqual(await res.json(), { text: "apple heard 4 bytes in de_DE" });
	assert.equal(clips.length, 1);
	const missing = deps("ready", { apple: "missing", appleLocale: "de_DE" });
	const refused = await localSttTranscribeResponse(pcmRequest(new Uint8Array(2)), missing.d);
	assert.equal(refused.status, 409);
	assert.match((await refused.json()).error, /German \(Germany\) speech model/);
	assert.equal(missing.clips.length, 0, "no fallback to Parakeet mid-use");
});
