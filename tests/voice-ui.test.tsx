import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { VoicePage } from "../components/settings/voice-page.tsx";
import { VoicePicker } from "../components/videos/create-form.tsx";
import { RuntimeSetupView } from "../components/runtime-status.tsx";
import { SettingsDialogContext } from "../components/settings/settings-dialog.tsx";
import { voiceLabel } from "../src/core/videos.ts";
import type { FeatureStage, RuntimeStatus } from "../src/server/runtime/setup.ts";
import type { PieceStatus } from "../src/server/runtime/manifest.ts";

(globalThis as Record<string, unknown>).React = React;
const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true,
	ResizeObserver: class { observe() {} disconnect() {} },
});

const status = (voice: FeatureStage, over: Partial<RuntimeStatus> = {}): RuntimeStatus => ({
	supported: true, skipped: false, checked: true, doneBytes: 0, totalBytes: 2e9, pieces: [],
	wanted: { practice: true, videos: true, dictation: false, voice: voice !== "needs-choice" },
	ready: { practice: true, videos: true, dictation: false, voice: voice === "ready" },
	percent: { practice: 100, videos: 100, dictation: 0, voice: 30 },
	failure: { practice: null, videos: null, dictation: null, voice: null },
	stage: { practice: "ready", videos: "ready", dictation: "needs-choice", voice },
	needBytes: { practice: 0, videos: 0, dictation: 0, voice: 0 },
	...over,
});
const VOICES = [{ id: "ada-1a2b", name: "Ada", createdAt: "2026-11-30T00:00:00Z" }, { id: "noah-3c4d", name: "Noah", createdAt: "2026-11-30T00:00:00Z" }];
const json = (v: unknown, init?: ResponseInit) => new Response(JSON.stringify(v), init);

async function mount(el: React.ReactElement) {
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(el));
	return { host, unmount: async () => { await act(async () => root.unmount()); host.remove(); } };
}
const click = (el: Element) => act(async () => { el.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });
const button = (host: Element, name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === name)!;
const disabled = (el: Element) => el.hasAttribute("disabled");
type Call = [string, string];
/** fetch stand-in: GET /api/runtime → rt, GET /api/voices → voices; anything else goes to `other`. */
async function withServer(rt: RuntimeStatus, voices: unknown[], other: (method: string, url: string, init?: RequestInit) => Response | Promise<Response>, body: (calls: Call[]) => Promise<void>) {
	const calls: Call[] = [];
	const real = globalThis.fetch;
	globalThis.fetch = (async (url: string, init?: RequestInit) => {
		const method = init?.method ?? "GET";
		calls.push([method, String(url)]);
		if (method === "GET" && String(url).startsWith("/api/runtime")) return json(rt);
		if (method === "GET" && url === "/api/voices") return json({ voices });
		return other(method, String(url), init);
	}) as never;
	try { await body(calls); } finally { globalThis.fetch = real; }
}
const posts = (calls: Call[]) => calls.filter(([m]) => m !== "GET");
async function pickName(host: Element, name: string) {
	const input = host.querySelector<HTMLInputElement>("input[aria-label='Name']")!;
	await act(async () => { input.value = name; input.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
}
async function pickFile(host: Element, file: File) {
	const input = host.querySelector<HTMLInputElement>("input[type=file]")!;
	Object.defineProperty(input, "files", { value: [file], configurable: true });
	await act(async () => { input.dispatchEvent(new dom.window.Event("change", { bubbles: true })); });
}

// ── Settings → Voice ──────────────────────────────────────────────────────────

test("Settings → Voice lists saved voices with Delete, which deletes", async () => {
	await withServer(status("ready"), VOICES, () => new Response(null, { status: 204 }), async (calls) => {
		const m = await mount(<VoicePage />);
		await settle();
		assert.equal(m.host.querySelector("[data-testid=voice-ada-1a2b]")!.textContent, "AdaReadyDelete");
		assert.equal(m.host.querySelector("[data-testid=voice-noah-3c4d]")!.textContent, "NoahReadyDelete");
		await click(button(m.host.querySelector("[data-testid=voice-ada-1a2b]")!, "Delete"));
		await settle();
		assert.deepEqual(posts(calls), [["DELETE", "/api/voices/ada-1a2b"]]);
		await m.unmount();
	});
});

test("Save voice needs a name and a clip; the server's error shows under it", async () => {
	await withServer(status("ready"), [], () => json({ error: "Use a clip between 10 and 60 seconds." }, { status: 400 }), async (calls) => {
		const m = await mount(<VoicePage />);
		await settle();
		assert.doesNotMatch(m.host.textContent!, /permission/);
		assert.equal(disabled(button(m.host, "Save voice")), true);
		await pickName(m.host, "Ada");
		assert.equal(disabled(button(m.host, "Save voice")), true);
		await pickFile(m.host, new File([new Uint8Array(10)], "ada.mp3", { type: "audio/mpeg" }));
		assert.equal(disabled(button(m.host, "Save voice")), false);
		await click(button(m.host, "Save voice"));
		await settle();
		assert.deepEqual(posts(calls), [["POST", "/api/voices"]]);
		assert.match(m.host.querySelector("[role=alert]")!.textContent!, /^Use a clip between 10 and 60 seconds\.$/);
		await m.unmount();
	});
});

test("a clip over 25 MB is refused before it is sent", async () => {
	await withServer(status("ready"), [], () => { throw new Error("must not send"); }, async (calls) => {
		const m = await mount(<VoicePage />);
		await settle();
		await pickName(m.host, "Ada");
		await pickFile(m.host, new File([new Uint8Array(25 * 1024 * 1024 + 1)], "long.wav", { type: "audio/wav" }));
		await click(button(m.host, "Save voice"));
		await settle();
		assert.deepEqual(posts(calls), []);
		assert.equal(m.host.querySelector("[role=alert]")!.textContent, "That file is over 25 MB.");
		await m.unmount();
	});
});

test("with 4 voices, Save voice is disabled with the limit copy", async () => {
	const four = [1, 2, 3, 4].map((i) => ({ id: `v-${i}`, name: `V${i}`, createdAt: "2026-11-30T00:00:00Z" }));
	await withServer(status("ready"), four, () => json({}), async () => {
		const m = await mount(<VoicePage />);
		await settle();
		await pickName(m.host, "Ada");
		await pickFile(m.host, new File([new Uint8Array(10)], "ada.mp3"));
		assert.equal(disabled(button(m.host, "Save voice")), true);
		assert.match(m.host.textContent!, /You can keep up to 4 voices\. Delete one first\./);
		await m.unmount();
	});
});

test("before the voice tools: the size (once checked), the dictation-model note, and Download voice tools posts once", async () => {
	const whisper: PieceStatus = { id: "whisper-model", label: "Dictation model", state: "missing", doneBytes: 0, totalBytes: 1.6e9 };
	const rt = status("needs-choice", { needBytes: { practice: 0, videos: 0, dictation: 0, voice: 3.94e9 }, pieces: [whisper] });
	await withServer({ ...rt, checked: false }, [], () => json({}), async () => {
		const m = await mount(<VoicePage />);
		await settle();
		assert.doesNotMatch(m.host.textContent!, /GB/);
		await m.unmount();
	});
	let release = () => {};
	const gate = new Promise<Response>((r) => { release = () => r(json({})); });
	await withServer(rt, [], () => gate, async (calls) => {
		const m = await mount(<VoicePage />);
		await settle();
		assert.match(m.host.textContent!, /Cloned voices need about 2\.3 GB of tools\.\(plus the 1\.6 GB dictation model, used to time the words\)/);
		assert.equal(m.host.querySelector("input[aria-label='Name']"), null);
		await click(button(m.host, "Download voice tools"));
		await click(button(m.host, "Download voice tools"));
		assert.deepEqual(posts(calls), [["POST", "/api/runtime/request"]]);
		await act(async () => { release(); await gate; });
		await m.unmount();
	});
	await withServer(status("needs-choice", { needBytes: { practice: 0, videos: 0, dictation: 0, voice: 1.5e9 }, pieces: [{ ...whisper, state: "ready" }] }), [], () => json({}), async () => {
		const m = await mount(<VoicePage />);
		await settle();
		assert.match(m.host.textContent!, /^Cloned voices need about 1\.5 GB of tools\.Download voice tools$/);
		await m.unmount();
	});
});

test("on a Mac without Apple silicon, Settings → Voice says so", async () => {
	await withServer(status("unavailable", { supported: false }), [], () => json({}), async () => {
		const m = await mount(<VoicePage />);
		await settle();
		assert.equal(m.host.textContent, "Cloned voices need a Mac with Apple silicon.");
		await m.unmount();
	});
});

test("the sidebar line covers the voice tools' setup", () => {
	const text = (rt: RuntimeStatus) => renderToStaticMarkup(<RuntimeSetupView status={rt} />).replace(/<[^>]*>/g, "");
	assert.match(text(status("setting-up")), /Setting up · 0\.0 of 2\.0 GB/);
	assert.match(text(status("failed", { failure: { practice: null, videos: null, dictation: null, voice: "No internet connection." } })), /Setup failed · Retry.*No internet connection\./);
});

// ── the video form ────────────────────────────────────────────────────────────

test("the video form's Voice row: Kokoro, then saved voices by name; Your voice when none; Set up… until ready; none when unsupported", async () => {
	const opened: (string | undefined)[] = [];
	const picked: string[] = [];
	const row = (rt: RuntimeStatus, voices: typeof VOICES) => (
		<SettingsDialogContext.Provider value={{ open: (section) => opened.push(section) }}>
			<VoicePicker value="am_puck" onChange={(v) => picked.push(v)} voices={voices} runtime={rt} />
		</SettingsDialogContext.Provider>
	);
	const ready = await mount(row(status("ready"), VOICES));
	assert.deepEqual([...ready.host.querySelectorAll("button")].map((b) => b.textContent), ["Kokoro, female", "Kokoro, male", "Ada", "Noah"], "the default voice first");
	await click(button(ready.host, "Noah"));
	assert.deepEqual(picked, ["clone:noah-3c4d"]);
	await ready.unmount();

	const none = await mount(row(status("ready"), []));
	await click(button(none.host, "Your voice"));
	assert.deepEqual(opened, ["voice"]);
	await none.unmount();

	const notReady = await mount(row(status("needs-choice"), VOICES));
	assert.equal(disabled(button(notReady.host, "Ada")), true);
	await click(button(notReady.host, "Set up…"));
	assert.deepEqual(opened, ["voice", "voice"]);
	await notReady.unmount();

	const mac = await mount(row(status("unavailable", { supported: false }), VOICES));
	assert.deepEqual([...mac.host.querySelectorAll("button")].map((b) => b.textContent), ["Kokoro, female", "Kokoro, male"]);
	await mac.unmount();
});

test("the video page names a cloned voice by its name", () => {
	assert.equal(voiceLabel({ voice: "clone:ada-1a2b", voiceName: "Ada" }), "Ada");
	assert.equal(voiceLabel({ voice: "af_heart" }), "Kokoro, female");
});
