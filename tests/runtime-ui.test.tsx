import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { RuntimeSetupView, VideoSetupNote, retryRuntimeSetup, videosBlocked } from "../components/runtime-status.tsx";
import { dictationStatusLine } from "../components/settings/dictation-page.tsx";
import type { RuntimeStatus } from "../src/server/runtime/setup.ts";

(globalThis as Record<string, unknown>).React = React;

const IDS = ["tex", "uv", "python", "video-env", "kokoro", "ffmpeg", "whisper"] as const;
const status = (over: Partial<RuntimeStatus> & { state?: string; failedId?: string } = {}): RuntimeStatus => {
	const { state = "installing", failedId, ...rest } = over;
	return {
		supported: true, checked: true, doneBytes: 1.2e9, totalBytes: 3.5e9,
		pieces: IDS.map((id) => ({ id, label: id, state: (id === failedId ? "failed" : state) as never, doneBytes: 0, totalBytes: 1 })),
		ready: { practice: false, videos: false, dictation: false },
		percent: { practice: 10, videos: 40, dictation: 5 },
		...rest,
	};
};
const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const text = (el: React.ReactElement) => html(el).replace(/<[^>]*>/g, "");

test("the sidebar line shows gigabytes done of total, one decimal", () => {
	assert.match(text(<RuntimeSetupView status={status()} />), /Setting up · 1\.2 of 3\.5 GB/);
});

test("the sidebar line shows nothing when ready, unsupported, unchecked or unknown", () => {
	assert.equal(html(<RuntimeSetupView status={status({ state: "ready" })} />), "");
	assert.equal(html(<RuntimeSetupView status={status({ supported: false })} />), "");
	assert.equal(html(<RuntimeSetupView status={status({ checked: false })} />), "");
	assert.equal(html(<RuntimeSetupView status={null} />), "");
});

test("a failed piece shows Setup failed with a Retry button; retry POSTs", async () => {
	const out = html(<RuntimeSetupView status={status({ failedId: "uv" })} />);
	assert.match(out.replace(/<[^>]*>/g, ""), /Setup failed · Retry/);
	assert.match(out, /<button[^>]*>Retry<\/button>/);
	const calls: [string, RequestInit | undefined][] = [];
	const real = globalThis.fetch;
	globalThis.fetch = (async (url: string, init?: RequestInit) => { calls.push([url, init]); return new Response("{}"); }) as never;
	try { await retryRuntimeSetup(); } finally { globalThis.fetch = real; }
	assert.deepEqual(calls.map(([u, i]) => [u, i?.method]), [["/api/runtime/retry", "POST"]]);
});

test("the Videos form shows progress, failure, or the Apple silicon note", () => {
	assert.match(text(<VideoSetupNote status={status()} />), /Setting up… \(40%\)/);
	assert.match(text(<VideoSetupNote status={status({ failedId: "kokoro" })} />), /Setup failed · Retry/);
	assert.doesNotMatch(text(<VideoSetupNote status={status({ failedId: "whisper" })} />), /failed/, "a dictation-only failure is not Videos' problem");
	assert.match(text(<VideoSetupNote status={status({ supported: false })} />), /Videos need a Mac with Apple silicon\./);
	assert.equal(html(<VideoSetupNote status={status({ checked: false })} />), "");
	assert.equal(html(<VideoSetupNote status={status({ ready: { practice: true, videos: true, dictation: true } })} />), "");
});

test("Create waits until Videos is ready, even before the check finishes", () => {
	assert.equal(videosBlocked(status()), true);
	assert.equal(videosBlocked(null), true);
	assert.equal(videosBlocked(status({ supported: false })), true);
	assert.equal(videosBlocked(status({ checked: false })), true);
	assert.equal(videosBlocked(status({ checked: false, ready: { practice: true, videos: true, dictation: true } })), false);
	assert.equal(videosBlocked(status({ ready: { practice: true, videos: true, dictation: false } })), false);
});

test("Settings says dictation is setting up with its percent", () => {
	assert.equal(dictationStatusLine({ model: "m", state: "setting-up", percent: 12 }), "Setting up… (12%)");
});
