import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { RuntimeSetupView, VideoSetupNote, retryRuntimeSetup, useRuntimeStatus, videosBlocked } from "../components/runtime-status.tsx";
import { VideoCreateAction } from "../components/videos/create-form.tsx";
import { PracticeGenerateAction } from "../components/practice/create-form.tsx";
import { DictationBar } from "../components/dictation.tsx";
import { DictationPage, dictationStatusLine } from "../components/settings/dictation-page.tsx";
import { ToolsPage } from "../components/settings/tools-page.tsx";
import { SettingsDialogContext } from "../components/settings/settings-dialog.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import type { ToolView } from "../src/core/settings.ts";
import type { FeatureStage, RuntimeStatus } from "../src/server/runtime/setup.ts";

(globalThis as Record<string, unknown>).React = React;
const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true,
	ResizeObserver: class { observe() {} disconnect() {} },
});

type Stages = Partial<Record<"practice" | "videos" | "dictation", FeatureStage>>;
const status = (stage: Stages = {}, over: Partial<RuntimeStatus> = {}): RuntimeStatus => ({
	supported: true, skipped: false, checked: true, doneBytes: 1.2e9, totalBytes: 3.5e9, pieces: [],
	wanted: { practice: true, videos: true, dictation: true, voice: false },
	ready: { practice: false, videos: false, dictation: false, voice: false },
	percent: { practice: 40, videos: 40, dictation: 5, voice: 0 },
	failure: { practice: null, videos: null, dictation: null, voice: null },
	stage: { practice: "ready", videos: "needs-choice", dictation: "needs-choice", voice: "needs-choice", ...stage },
	needBytes: { practice: 0, videos: 0, dictation: 0, voice: 0 },
	...over,
});
const failed = (feature: "practice" | "videos" | "dictation", reason: string) => status({ [feature]: "failed" }, { failure: { practice: null, videos: null, dictation: null, voice: null, [feature]: reason } });
const READY = status({ videos: "ready", dictation: "ready" });
const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const text = (el: React.ReactElement) => html(el).replace(/<[^>]*>/g, "");

const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };
const json = (v: unknown, init?: ResponseInit) => new Response(JSON.stringify(v), init);
async function mount(el: React.ReactElement) {
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(el));
	return { host, unmount: async () => { await act(async () => root.unmount()); host.remove(); } };
}
const click = (el: Element) => act(async () => { el.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });
const withFetch = async (fn: typeof fetch, body: () => Promise<void>) => { const real = globalThis.fetch; globalThis.fetch = fn; try { await body(); } finally { globalThis.fetch = real; } };
const button = (host: Element, name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === name)!;

// ── the sidebar line ──────────────────────────────────────────────────────────

test("the sidebar line shows gigabytes while something sets up, and nothing otherwise", () => {
	assert.match(text(<RuntimeSetupView status={status({ dictation: "setting-up" })} />), /Setting up · 1\.2 of 3\.5 GB/);
	for (const s of [status(), READY, status({ videos: "unavailable" }, { supported: false }), status({ practice: "setting-up" }, { checked: false }), null]) {
		assert.equal(html(<RuntimeSetupView status={s} />), "");
	}
});

test("skipped renders nothing anywhere", () => {
	const skipped = status({ practice: "unavailable", videos: "unavailable", dictation: "unavailable" }, { skipped: true });
	assert.equal(html(<RuntimeSetupView status={skipped} />), "");
	assert.equal(html(<VideoSetupNote status={skipped} />), "");
});

test("Setup failed · Retry has the reason under it (sidebar, Videos, practice); Retry posts", async () => {
	assert.match(text(<RuntimeSetupView status={failed("videos", "No internet connection.")} />), /Setup failed · Retry.*No internet connection\./);
	assert.match(text(<VideoSetupNote status={failed("videos", "Not enough disk space.")} />), /Setup failed · Retry.*Not enough disk space\./);
	assert.match(text(<PracticeGenerateAction runtime={failed("practice", "Not enough disk space.")} blocker={null} busy={false} exam={false} />), /Setup failed · Retry.*Not enough disk space\./);
	const calls: string[] = [];
	await withFetch((async (url: string) => { calls.push(url); return json({}); }) as never, () => retryRuntimeSetup());
	assert.deepEqual(calls, ["/api/runtime/retry"]);
});

test("clicking Retry posts once, even on a double click, then re-enables", async () => {
	const posts: string[] = [];
	const gate = deferred<Response>();
	await withFetch((async (url: string) => { posts.push(url); return gate.promise; }) as never, async () => {
		const m = await mount(<RuntimeSetupView status={failed("practice", "x")} />);
		await click(button(m.host, "Retry"));
		await click(button(m.host, "Retry"));
		assert.deepEqual(posts, ["/api/runtime/retry"]);
		await act(async () => { gate.resolve(json({})); await gate.promise; });
		assert.equal(button(m.host, "Retry").hasAttribute("disabled"), false);
		await m.unmount();
	});
});

// ── Videos ────────────────────────────────────────────────────────────────────

test("the Videos page: setup card, progress or Apple silicon, Create enabled only when ready", () => {
	assert.equal(text(<VideoSetupNote status={status()} />), "Videos need about 2.1 GB of tools(Python, Manim, ffmpeg, a voice model).Download toolsAlready have them?Use my own tools…");
	assert.match(text(<VideoSetupNote status={status({ videos: "setting-up" })} />), /^Setting up… \(40%\)$/);
	assert.match(text(<VideoSetupNote status={status({ videos: "unavailable" }, { supported: false })} />), /^Videos need a Mac with Apple silicon\.$/);
	assert.equal(html(<VideoSetupNote status={READY} />), "");
	assert.equal(videosBlocked(status({ videos: "setting-up" })), true);
	assert.equal(videosBlocked(null), true);
	assert.equal(videosBlocked(READY), false);
});

test("Download tools posts the videos request once; Use my own tools… opens Settings → Tools", async () => {
	const posts: [string, string | undefined][] = [];
	const gate = deferred<Response>();
	const opened: (string | undefined)[] = [];
	await withFetch((async (url: string, init?: RequestInit) => { posts.push([url, init?.body as string]); return gate.promise; }) as never, async () => {
		const m = await mount(
			<SettingsDialogContext.Provider value={{ open: (section) => opened.push(section) }}>
				<VideoCreateAction runtime={status()} hasSources busy={false} label="Make video" hint="h" />
			</SettingsDialogContext.Provider>,
		);
		assert.equal(m.host.querySelector("[data-testid=video-go]")!.hasAttribute("disabled"), true);
		await click(button(m.host, "Download tools"));
		await click(button(m.host, "Download tools"));
		assert.deepEqual(posts, [["/api/runtime/request", JSON.stringify({ feature: "videos" })]]);
		await act(async () => { gate.resolve(json({})); await gate.promise; });
		await click(button(m.host, "Use my own tools…"));
		assert.deepEqual(opened, ["tools"]);
		await m.unmount();
	});
});

// ── Practice ──────────────────────────────────────────────────────────────────

test("practice Generate is disabled with the percent until TeX is ready", async () => {
	const go = (runtime: RuntimeStatus) => <PracticeGenerateAction runtime={runtime} blocker={null} busy={false} exam={false} />;
	const setting = await mount(go(status({ practice: "setting-up" })));
	assert.equal(setting.host.querySelector("[data-testid=practice-generate]")!.hasAttribute("disabled"), true);
	assert.match(setting.host.textContent!, /Setting up… \(40%\)/);
	await setting.unmount();
	const ready = await mount(go(READY));
	assert.equal(ready.host.querySelector("[data-testid=practice-generate]")!.hasAttribute("disabled"), false);
	assert.doesNotMatch(ready.host.textContent!, /Setting up/);
	await ready.unmount();
});

// ── Dictation ─────────────────────────────────────────────────────────────────

const dictationStub = { phase: "idle", error: null, levelRef: { current: 0 }, toggle: () => { throw new Error("must not start"); }, active: false, clearError: () => {}, blocked: false } as never;

test("dictation's first click requests its setup, then the label and aria-label read Setting up… (n%)", async () => {
	let rt = status();
	const posts: string[] = [];
	const events: Record<string, (raw: string) => void> = {};
	const source: NotifySource = { close() {}, onOpen() {}, onEvent: (name, cb) => { events[name] = cb; } };
	await withFetch((async (url: string, init?: RequestInit) => {
		if (init?.method === "POST") { posts.push(`${url} ${init.body as string}`); rt = status({ dictation: "setting-up" }, { percent: { practice: 100, videos: 0, dictation: 7, voice: 0 } }); return json(rt); }
		return json(String(url).startsWith("/api/runtime") ? rt : { model: "m", state: "setting-up", percent: 0 });
	}) as never, async () => {
		const m = await mount(<ServerEventsProvider connect={() => source}><InteractionLayersProvider><DictationBar dictation={dictationStub} /></InteractionLayersProvider></ServerEventsProvider>);
		await settle();
		const btn = () => m.host.querySelector("[data-testid=dictation-toggle]")!;
		assert.equal(btn().textContent, "Dictate");
		await click(btn());
		assert.deepEqual(posts, [`/api/runtime/request ${JSON.stringify({ feature: "dictation" })}`]);
		await act(async () => { events["runtime-changed"]!("{}"); });
		await settle();
		assert.equal(btn().textContent, "Setting up… (7%)");
		assert.equal(btn().getAttribute("aria-label"), "Setting up… (7%)");
		assert.equal(btn().hasAttribute("disabled"), true);
		await m.unmount();
	});
});

test("failed dictation: the button and Settings say Setup failed · Retry with the reason; the button retries", async () => {
	const rt = failed("dictation", "No internet connection.");
	const posts: string[] = [];
	await withFetch((async (url: string, init?: RequestInit) => {
		if (init?.method === "POST") { posts.push(url); return json({}); }
		return json(String(url).startsWith("/api/runtime") ? rt : { model: "Whisper Large v3 Turbo", state: "setting-up", percent: 0 });
	}) as never, async () => {
		const bar = await mount(<InteractionLayersProvider><DictationBar dictation={dictationStub} /></InteractionLayersProvider>);
		await settle();
		await click(bar.host.querySelector("[data-testid=dictation-toggle]")!);
		assert.deepEqual(posts, ["/api/runtime/retry"]);
		await bar.unmount();
		const page = await mount(<InteractionLayersProvider><DictationPage /></InteractionLayersProvider>);
		await settle();
		assert.match(page.host.querySelector("[data-testid=row-dictation-model]")!.textContent!, /Setup failed · Retry.*No internet connection\./);
		await page.unmount();
	});
});

test("Settings → Dictation says the idle line while dictation waits to be asked for", async () => {
	assert.equal(dictationStatusLine({ model: "m", state: "setting-up", percent: 12 }), "Setting up… (12%)");
	await withFetch((async (url: string) => json(String(url).startsWith("/api/runtime") ? status() : { model: "m", state: "setting-up", percent: 0 })) as never, async () => {
		const page = await mount(<InteractionLayersProvider><DictationPage /></InteractionLayersProvider>);
		await settle();
		assert.match(page.host.querySelector("[data-testid=row-dictation-model]")!.textContent!, /Runs on this Mac; loads when you first dictate/);
		await page.unmount();
	});
});

// ── Settings → Tools ──────────────────────────────────────────────────────────

const ROWS: ToolView[] = [
	{ item: "latex", label: "LaTeX", feature: "practice", state: "downloaded", failure: null },
	{ item: "videoPython", label: "Video Python", feature: "videos", state: "yours", path: "/Users/me/tools/.venv/bin/python", ok: true, failure: null },
	{ item: "ffmpeg", label: "ffmpeg", feature: "videos", state: "not-set-up", failure: "No internet connection." },
	{ item: "voiceModel", label: "Voice model", feature: "videos", state: "not-set-up", failure: null },
	{ item: "dictationPython", label: "Dictation Python", feature: "dictation", state: "yours", path: "/opt/py", ok: false, problem: "can't import mlx_whisper", failure: null },
	{ item: "dictationModel", label: "Dictation model", feature: "dictation", state: "not-set-up", failure: null },
];

async function toolsPage(rt: RuntimeStatus, onCall: (method: string, url: string, body: unknown) => Response | undefined) {
	return withFetch.bind(null, (async (url: string, init?: RequestInit) => {
		const method = init?.method ?? "GET";
		const reply = onCall(method, String(url), init?.body ? JSON.parse(init.body as string) : undefined);
		if (reply) return reply;
		return json(String(url).startsWith("/api/runtime") ? rt : { items: ROWS });
	}) as never);
}
const row = (host: Element, item: string) => host.querySelector(`[data-testid=tool-${item}]`)!;

test("Settings → Tools lists the six items with their states and buttons", async () => {
	const run = await toolsPage(status({ dictation: "setting-up" }), () => undefined);
	await run(async () => {
		const m = await mount(<ToolsPage />);
		await settle();
		const lines = ROWS.map((r) => [row(m.host, r.item).textContent, [...row(m.host, r.item).querySelectorAll("button")].map((b) => b.textContent).join(",")]);
		assert.deepEqual(lines, [
			["LaTeXDownloaded ✓Use mine…", "Use mine…"],
			["Video PythonYours: /Users/me/tools/.venv/bin/python ✓Use download", "Use download"],
			["ffmpegNot set upSetup failed · RetryNo internet connection.DownloadUse mine…", "Retry,Download,Use mine…"],
			["Voice modelNot set upDownloadUse mine…", "Download,Use mine…"],
			["Dictation PythonYours: /opt/pyDictation Python: can't import mlx_whisperUse download", "Use download"],
			["Dictation modelSetting up… (5%)Use mine…", "Use mine…"],
		]);
		assert.match(m.host.textContent!, /\(uv and Python are only fetched when a Python env has to be built for you\.\)/);
		await m.unmount();
	});
});

test("Use mine… checks the path with PUT and shows the problem; Use download DELETEs; Download requests the item's feature", async () => {
	const calls: [string, string, unknown][] = [];
	const run = await toolsPage(status(), (method, url, body) => {
		if (method === "GET") return undefined;
		calls.push([method, url, body]);
		return method === "PUT" ? json({ ok: false, problem: "missing dvisvgm" }, { status: 422 }) : json({ items: ROWS });
	});
	await run(async () => {
		const m = await mount(<ToolsPage />);
		await settle();
		await click(button(row(m.host, "latex"), "Use mine…"));
		const input = m.host.querySelector<HTMLInputElement>("input[aria-label='LaTeX path']")!;
		await act(async () => {
			input.value = "/Library/TeX/texbin";
			input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		});
		await click(button(m.host, "Check & use"));
		await settle();
		assert.match(m.host.textContent!, /LaTeX: missing dvisvgm/);
		await click(button(row(m.host, "videoPython"), "Use download"));
		await click(button(row(m.host, "voiceModel"), "Download"));
		await settle();
		assert.deepEqual(calls, [
			["PUT", "/api/tools", { item: "latex", path: "/Library/TeX/texbin" }],
			["DELETE", "/api/tools", { item: "videoPython" }],
			["POST", "/api/runtime/request", { feature: "videos" }],
		]);
		await m.unmount();
	});
});

// ── the status hook ───────────────────────────────────────────────────────────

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
		await act(async () => { gates[1]!.resolve(json(status({}, { percent: { practice: 0, videos: 80, dictation: 0, voice: 0 } }))); await gates[1]!.promise; await new Promise((r) => setTimeout(r, 0)); });
		await act(async () => { gates[0]!.resolve(json(status({}, { percent: { practice: 0, videos: 10, dictation: 0, voice: 0 } }))); await gates[0]!.promise; await new Promise((r) => setTimeout(r, 0)); });
		assert.equal(m.host.querySelector("[data-testid=p]")!.textContent, "80");
		await m.unmount();
	});
});
