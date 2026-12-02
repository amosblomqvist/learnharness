import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { useDictation, type Dictation } from "../components/dictation.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import { useDictationLanguage } from "../components/dictation-preference.ts";
import { isDictationActive } from "../components/dictation-state.ts";
import { createPluginWindowOwner, PluginsProvider } from "../components/plugins.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import type { PluginDictationSession, PluginFrontendModule, PluginInfo, UserSettings } from "../src/core/index.ts";

// The real path: a plugin activates through PluginsProvider, registers an
// engine with ctx.registerDictationEngine, and the host recorder drives it.

function deferred<T>() {
	let resolve!: (value: T) => void, reject!: (error: unknown) => void;
	const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
	return { promise, resolve, reject };
}
class AudioGraph {
	state = "running"; destination = {};
	audioWorklet = { addModule: async () => {} };
	createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
}
class Worklet {
	static all: Worklet[] = [];
	port: { onmessage?: (event: { data: unknown }) => void } = {};
	constructor() { Worklet.all.push(this); }
	connect() {} disconnect() {}
	/** Exactly as public/worklets/pcm-capture.js posts it: the Int16Array itself. */
	audio(samples: number[]) { this.port.onmessage?.({ data: { type: "audio", buffer: new Int16Array(samples) } }); }
}
class NoSocket { constructor() { throw new Error("a plugin engine must not open the Deepgram socket"); } }

type Run = { session: PluginDictationSession; frames: number[][]; finish: ReturnType<typeof deferred<string>> };
const ENGINE_KEY = "plugin:fake-stt/fake";
const PLUGIN: PluginInfo = { id: "fake-stt", origin: "community", enabled: true, status: "active", revision: "1",
	manifest: { apiVersion: 1, id: "fake-stt", name: "Fake STT plugin", version: "1.0.0", minAppVersion: "0.7.0", main: "main.js" } };

let dispose: (() => Promise<void>) | undefined;
let restore: (() => void) | undefined;
afterEach(async () => { await dispose?.(); restore?.(); dispose = undefined; restore = undefined; });

async function fixture(engine: string = ENGINE_KEY, keyless = false) {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	const state = {
		record: { version: 1, dictation: { language: "vi", engine } } as UserSettings,
		runs: [] as Run[], startGate: undefined as Promise<void> | undefined, startError: undefined as Error | undefined, keyless,
		captures: 0, stops: 0, tokens: 0, appends: [] as string[], unregister: undefined as (() => void) | undefined,
	};
	Worklet.all = [];
	const modules: Record<string, PluginFrontendModule> = {
		"fake-stt": { activate(ctx) {
			state.unregister = ctx.registerDictationEngine({ id: "fake", label: "Fake STT", async start(session) {
				await state.startGate;
				if (state.startError) throw state.startError;
				const run: Run = { session, frames: [], finish: deferred<string>() };
				state.runs.push(run);
				return { push(frame) { run.frames.push([...frame]); }, finish: () => run.finish.promise };
			} });
		} },
	};
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({
		window: dom.window, self: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element,
		CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
		navigator: { userAgent: "", platform: "", mediaDevices: { getUserMedia: async () => {
			state.captures++;
			return { getTracks: () => [{ stop() { state.stops++; } }] };
		} } },
		WebSocket: NoSocket, AudioContext: AudioGraph, AudioWorkletNode: Worklet,
		fetch: async (url: string) => {
			if (url === "/api/stt/token") {
				state.tokens++;
				return state.keyless ? Response.json({ message: "No DEEPGRAM_API_KEY" }, { status: 503 }) : Response.json({ token: "t" });
			}
			if (url === "/api/settings") return Response.json({ settings: state.record });
			throw new Error(`unexpected request ${url}`);
		},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	window.__lhPluginWindow = createPluginWindowOwner({
		fetch: async () => Response.json({ plugins: [PLUGIN], directory: "/fixtures/plugins", conflicts: [] }),
		importModule: async (url) => modules[decodeURIComponent(url.split("/")[3]!)]!,
		pathname: () => "/", navigate() {},
	});
	restore = () => {
		// The window owner disposes itself when the provider unmounts (last lease).
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete (globalThis as Record<string, unknown>)[key];
		}
	};
	const { createRoot } = await import("react-dom/client");
	let latest!: Dictation;
	let setting!: ReturnType<typeof useDictationLanguage>;
	function Harness() {
		latest = useDictation({ append: (text) => state.appends.push(text) });
		setting = useDictationLanguage();
		return null;
	}
	const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	const connect = () => ({ close() {}, onOpen() {}, onEvent() {} });
	const root = createRoot(document.getElementById("root")!);
	await act(async () => {
		root.render(<AppRouterContext.Provider value={router}><ServerEventsProvider connect={connect}><PluginsProvider><Harness /></PluginsProvider></ServerEventsProvider></AppRouterContext.Provider>);
	});
	for (let i = 0; i < 5; i++) await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
	// The preference cache lives for the window; each fixture is a new record.
	if (setting.language !== undefined) await act(async () => { notifySettingsSaved("dictation"); });
	dispose = async () => { await act(async () => { root.unmount(); }); };
	return { state, get dictation() { return latest; } };
}
const settle = () => act(async () => { for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve)); });

test("a plugin engine gets the language and every frame in order, then its text lands once", async () => {
	const f = await fixture();
	const gate = deferred<void>(); f.state.startGate = gate.promise;
	const tokensBefore = f.state.tokens; // the recorder's existing page-load pre-warm is not part of a run
	await act(async () => { f.dictation.toggle(); });
	assert.equal(f.dictation.phase, "recording");
	assert.equal(f.state.tokens, tokensBefore, "no Deepgram token for a plugin engine");
	const worklet = Worklet.all[0]!;
	await act(async () => { worklet.audio([1, 2]); worklet.audio([3]); }); // before the engine's start resolves: queued
	await act(async () => { gate.resolve(); });
	await settle();
	const run = f.state.runs[0]!;
	assert.equal(run.session.language, "vi");
	assert.equal(run.session.sampleRate, 16000);
	await act(async () => { worklet.audio([4]); });
	assert.deepEqual(run.frames, [[1, 2], [3], [4]], "queued frames first, then live frames");
	await act(async () => { f.dictation.stop(); });
	assert.equal(f.dictation.phase, "stopping", "waiting for the engine's text shows as stopping");
	assert.equal(f.state.stops, 1, "the microphone stops before finish");
	assert.deepEqual(f.state.appends, []);
	await act(async () => { run.finish.resolve("  xin chào  "); });
	await settle();
	assert.deepEqual(f.state.appends, ["xin chào"]);
	assert.equal(f.dictation.phase, "idle");
	assert.equal(run.session.signal.aborted, false, "a delivered run is not aborted");
	assert.equal(isDictationActive(), false);
	assert.equal(f.state.tokens, tokensBefore, "no Deepgram token refresh after a plugin run");
});

test("Esc while the engine is finishing aborts its signal and ignores late text", async () => {
	const f = await fixture();
	await act(async () => { f.dictation.toggle(); });
	await settle();
	await act(async () => { Worklet.all[0]!.audio([9]); f.dictation.stop(); });
	const run = f.state.runs[0]!;
	await act(async () => { f.dictation.cancel(); });
	assert.equal(run.session.signal.aborted, true);
	assert.equal(f.dictation.phase, "idle");
	await act(async () => { run.finish.resolve("late words"); });
	await settle();
	assert.deepEqual(f.state.appends, []);
	assert.equal(f.dictation.error, null, "cancel is not an error");
});

test("an unregistered selected engine refuses before the microphone, without falling back", async () => {
	const f = await fixture("plugin:fake-stt/missing");
	const tokensBefore = f.state.tokens;
	await act(async () => { f.dictation.toggle(); });
	await settle();
	assert.equal(f.dictation.error, "Dictation engine unavailable: missing");
	assert.equal(f.state.captures, 0);
	assert.equal(f.state.tokens, tokensBefore, "no silent Deepgram fallback, no token warmed");
	assert.equal(f.dictation.phase, "idle");
});

test("engine failures show the plugin's message and insert nothing", async () => {
	const f = await fixture();
	f.state.startError = new Error("server at 127.0.0.1:8178 refused the connection");
	await act(async () => { f.dictation.toggle(); });
	await settle();
	assert.equal(f.dictation.error, "Fake STT: server at 127.0.0.1:8178 refused the connection");
	assert.equal(f.state.stops, 1, "the microphone is released");
	assert.equal(f.dictation.phase, "idle");
	f.state.startError = undefined;
	await act(async () => { f.dictation.toggle(); });
	await settle();
	assert.equal(f.dictation.error, null, "a new attempt clears the old error");
	await act(async () => { f.dictation.stop(); });
	await act(async () => { f.state.runs[0]!.finish.reject(new Error("model not loaded")); });
	await settle();
	assert.equal(f.dictation.error, "Fake STT: model not loaded");
	assert.deepEqual(f.state.appends, []);
});

test("disabling the plugin mid-recording ends the run and discards the speech", async () => {
	const f = await fixture();
	await act(async () => { f.dictation.toggle(); });
	await settle();
	const run = f.state.runs[0]!;
	await act(async () => { f.state.unregister!(); });
	assert.equal(run.session.signal.aborted, true);
	assert.equal(f.dictation.error, "Dictation engine unavailable: Fake STT");
	assert.equal(f.dictation.phase, "idle");
	assert.deepEqual(f.state.appends, []);
});

test("setup errors clear once they no longer apply to the selected engine", async () => {
	// Keyless from mount: the page-load token pre-warm fails, so nothing is cached.
	const f = await fixture("plugin:fake-stt/missing", true);
	await act(async () => { f.dictation.toggle(); });
	await settle();
	assert.equal(f.dictation.error, "Dictation engine unavailable: missing");
	f.state.record = { version: 1, dictation: { language: "vi", engine: ENGINE_KEY } };
	await act(async () => { notifySettingsSaved("dictation"); });
	await settle();
	assert.equal(f.dictation.error, null, "choosing an available engine clears the unavailable line");

	f.state.record = { version: 1, dictation: { language: "vi", engine: "deepgram" } };
	await act(async () => { notifySettingsSaved("dictation"); });
	await settle();
	await act(async () => { f.dictation.toggle(); });
	await settle();
	assert.equal(f.dictation.error, "Dictation needs a Deepgram key");
	f.state.record = { version: 1, dictation: { language: "vi", engine: ENGINE_KEY } };
	await act(async () => { notifySettingsSaved("dictation"); });
	await settle();
	assert.equal(f.dictation.error, null, "switching away from Deepgram clears the stale key line");
});
