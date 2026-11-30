import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { RuntimeSetupView, VideoSetupNote, dictationSetup, retryRuntimeSetup, useRuntimeStatus, videosBlocked, wantedReady } from "../components/runtime-status.tsx";
import { VideoCreateAction } from "../components/videos/create-form.tsx";
import { DictationBar } from "../components/dictation.tsx";
import { DictationPage } from "../components/settings/dictation-page.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { dictationStatusLine } from "../components/settings/dictation-page.tsx";
import type { RuntimeStatus } from "../src/server/runtime/setup.ts";

(globalThis as Record<string, unknown>).React = React;
const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true,
	ResizeObserver: class { observe() {} disconnect() {} },
});

const IDS = ["tex", "uv", "python", "video-env", "kokoro", "ffmpeg", "whisper-env", "whisper-model"] as const;
const status = (over: Partial<RuntimeStatus> & { state?: string; failedId?: string } = {}): RuntimeStatus => {
	const { state = "installing", failedId, ...rest } = over;
	return {
		supported: true, skipped: false, checked: true, doneBytes: 1.2e9, totalBytes: 3.5e9,
		wanted: { practice: true, videos: true, dictation: true },
		pieces: IDS.map((id) => ({ id, label: id, state: (id === failedId ? "failed" : state) as never, doneBytes: 0, totalBytes: 1 })),
		ready: { practice: false, videos: false, dictation: false },
		percent: { practice: 10, videos: 40, dictation: 5 },
		failure: { practice: null, videos: null, dictation: null },
		...rest,
	};
};
const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const text = (el: React.ReactElement) => html(el).replace(/<[^>]*>/g, "");

test("the sidebar line shows gigabytes done of total, one decimal", () => {
	assert.match(text(<RuntimeSetupView status={status()} />), /Setting up · 1\.2 of 3\.5 GB/);
});

test("the sidebar line shows nothing when ready, unsupported, unchecked or unknown", () => {
	assert.equal(html(<RuntimeSetupView status={status({ state: "ready", ready: { practice: true, videos: true, dictation: true } })} />), "");
	assert.equal(html(<RuntimeSetupView status={status({ supported: false })} />), "");
	assert.equal(html(<RuntimeSetupView status={status({ checked: false })} />), "");
	assert.equal(html(<RuntimeSetupView status={null} />), "");
});

test("the sidebar line clears once every wanted feature is ready, while unwanted pieces stay missing", () => {
	const firstOpen = status({ state: "missing", wanted: { practice: true, videos: false, dictation: false }, ready: { practice: true, videos: false, dictation: false } });
	assert.equal(wantedReady(firstOpen), true);
	assert.equal(html(<RuntimeSetupView status={firstOpen} />), "");
	const dictating = status({ state: "missing", wanted: { practice: true, videos: false, dictation: true }, ready: { practice: true, videos: false, dictation: false } });
	assert.equal(wantedReady(dictating), false);
	assert.match(text(<RuntimeSetupView status={dictating} />), /Setting up/, "dictation is wanted and not ready");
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
	assert.doesNotMatch(text(<VideoSetupNote status={status({ failedId: "whisper-model" })} />), /failed/, "a dictation-only failure is not Videos' problem");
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

// ── rendered behavior ───────────────────────────────────────────────────────

const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };
const json = (v: unknown) => new Response(JSON.stringify(v));
async function mount(el: React.ReactElement) {
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(el));
	return { host, unmount: async () => { await act(async () => root.unmount()); host.remove(); } };
}
const click = (el: Element) => act(async () => { el.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
const withFetch = async (fn: typeof fetch, body: () => Promise<void>) => { const real = globalThis.fetch; globalThis.fetch = fn; try { await body(); } finally { globalThis.fetch = real; } };

test("clicking Retry in the rendered line posts once, even on a double click, then re-enables", async () => {
	const posts: string[] = [];
	const gate = deferred<Response>();
	await withFetch((async (url: string) => { posts.push(url); return gate.promise; }) as never, async () => {
		const m = await mount(<RuntimeSetupView status={status({ failedId: "uv" })} />);
		const btn = m.host.querySelector("button")!;
		await click(btn);
		await click(btn);
		assert.deepEqual(posts, ["/api/runtime/retry"]);
		assert.equal(m.host.querySelector("button")!.hasAttribute("disabled"), true, "disabled while pending");
		await act(async () => { gate.resolve(json({})); await gate.promise; });
		assert.equal(m.host.querySelector("button")!.hasAttribute("disabled"), false, "enabled again once settled");
		await click(m.host.querySelector("button")!);
		assert.equal(posts.length, 2);
		await m.unmount();
	});
});

test("the rendered Create button is disabled with the percent while Videos sets up, enabled once ready", async () => {
	const go = (runtime: RuntimeStatus | null, hasSources = true) => <VideoCreateAction runtime={runtime} hasSources={hasSources} busy={false} label="Make video" hint="h" />;
	const set = await mount(go(status()));
	assert.equal(set.host.querySelector("[data-testid=video-go]")!.hasAttribute("disabled"), true);
	assert.match(set.host.textContent!, /Setting up… \(40%\)/);
	await set.unmount();
	const unchecked = await mount(go(status({ checked: false })));
	assert.equal(unchecked.host.querySelector("[data-testid=video-go]")!.hasAttribute("disabled"), true);
	assert.doesNotMatch(unchecked.host.textContent!, /Setting up/);
	await unchecked.unmount();
	const ready = await mount(go(status({ state: "ready", ready: { practice: true, videos: true, dictation: true } })));
	assert.equal(ready.host.querySelector("[data-testid=video-go]")!.hasAttribute("disabled"), false);
	assert.doesNotMatch(ready.host.textContent!, /Setting up/);
	await ready.unmount();
	const noSources = await mount(go(status({ state: "ready", ready: { practice: true, videos: true, dictation: true } }), false));
	assert.equal(noSources.host.querySelector("[data-testid=video-go]")!.hasAttribute("disabled"), true);
	await noSources.unmount();
});

test("dictation: progress, failure and ready read differently", () => {
	assert.deepEqual(dictationSetup(status()), { kind: "progress", percent: 5 });
	assert.deepEqual(dictationSetup(status({ failedId: "whisper-model" })), { kind: "failed" });
	assert.deepEqual(dictationSetup(status({ failedId: "uv" })), { kind: "failed" });
	assert.equal(dictationSetup(status({ failedId: "kokoro" }))?.kind, "progress", "a Videos-only failure is not dictation's");
	assert.equal(dictationSetup(status({ ready: { practice: true, videos: true, dictation: true } })), null);
	assert.equal(dictationSetup(status({ checked: false })), null);
});

const dictationStub = { phase: "idle", error: null, levelRef: { current: 0 }, toggle: () => {}, active: false, clearError: () => {}, blocked: false } as never;
async function withRuntime(rt: RuntimeStatus, body: () => Promise<void>) {
	await withFetch((async (url: string) => (String(url).startsWith("/api/runtime") ? json(rt) : json({ model: "Whisper Large v3 Turbo", state: "setting-up", percent: 5 }))) as never, body);
}

test("a failed dictation piece shows Setup failed · Retry on the button and in Settings, and Retry posts once", async () => {
	await withRuntime(status({ failedId: "whisper-model" }), async () => {
		const bar = await mount(<InteractionLayersProvider><DictationBar dictation={dictationStub} /></InteractionLayersProvider>);
		await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
		const btn = bar.host.querySelector("[data-testid=dictation-toggle]")!;
		assert.match(btn.textContent!, /Setup failed · Retry/);
		assert.equal(btn.hasAttribute("disabled"), false);
		const posts: string[] = [];
		const real = globalThis.fetch;
		const gate = deferred<Response>();
		globalThis.fetch = (async (url: string) => { posts.push(url); return gate.promise; }) as never;
		try {
			await click(btn); await click(btn);
			assert.deepEqual(posts, ["/api/runtime/retry"]);
			gate.resolve(json({})); await act(async () => { await gate.promise; });
		} finally { globalThis.fetch = real; }
		await bar.unmount();
		const page = await mount(<InteractionLayersProvider><DictationPage /></InteractionLayersProvider>);
		await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
		const row = page.host.querySelector("[data-testid=row-dictation-model]")!;
		assert.match(row.textContent!, /Setup failed · Retry/);
		assert.doesNotMatch(row.textContent!, /Setting up/);
		await page.unmount();
	});
});

test("an in-progress dictation piece disables the button with the percent in its label", async () => {
	await withRuntime(status(), async () => {
		const bar = await mount(<InteractionLayersProvider><DictationBar dictation={dictationStub} /></InteractionLayersProvider>);
		await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
		const btn = bar.host.querySelector("[data-testid=dictation-toggle]")!;
		assert.equal(btn.hasAttribute("disabled"), true);
		await bar.unmount();
	});
});

test("an older status response never replaces a newer one", async () => {
	const gates = [deferred<Response>(), deferred<Response>()];
	let n = 0;
	let open: () => void = () => {};
	const source: NotifySource = { close() {}, onOpen: (cb) => { open = cb; }, onEvent() {} };
	function Probe() { const s = useRuntimeStatus(); return <p data-testid="p">{s ? String(s.percent.videos) : "none"}</p>; }
	await withFetch((async () => gates[n++]!.promise) as never, async () => {
		const m = await mount(<ServerEventsProvider connect={() => source}><Probe /></ServerEventsProvider>);
		await act(async () => { open(); }); // a reconnect refetches while the first is in flight
		assert.equal(n, 2);
		await act(async () => { gates[1]!.resolve(json(status({ percent: { practice: 0, videos: 80, dictation: 0 } }))); await gates[1]!.promise; await new Promise((r) => setTimeout(r, 0)); });
		await act(async () => { gates[0]!.resolve(json(status({ percent: { practice: 0, videos: 10, dictation: 0 } }))); await gates[0]!.promise; await new Promise((r) => setTimeout(r, 0)); });
		assert.equal(m.host.querySelector("[data-testid=p]")!.textContent, "80");
		await m.unmount();
	});
});
