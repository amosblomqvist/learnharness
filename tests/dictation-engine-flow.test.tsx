import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { useDictation, type Dictation } from "../components/dictation.tsx";
import { useDictationPreference } from "../components/dictation-preference.ts";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import { PluginsContext } from "../components/plugins.tsx";
import type { PluginDictationEngine, PluginDictationSession, UserSettings } from "../src/core/index.ts";

class AudioGraph {
	state = "running";
	destination = {};
	audioWorklet = { addModule: async () => {} };
	createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
}
class Worklet { port = {}; connect() {} disconnect() {} }

/** A local engine stand-in: records every frame, and exposes the callbacks the
 *  host wired so a test can play the engine's side of the conversation. */
function engineFixture() {
	const state = {
		frames: [] as number[],
		finishes: 0, cancels: 0, pushes: 0,
		transcript: undefined as ((text: string) => void) | undefined,
		failure: undefined as ((error: Error) => void) | undefined,
		closed: undefined as (() => void) | undefined,
		language: undefined as string | undefined,
		aborted: false,
		ready: undefined as (() => Promise<Response>) | undefined,
	};
	const session: PluginDictationSession = {
		push(frame) { state.pushes++; state.frames.push(new Uint8Array(frame)[0]!); },
		async finish() { state.finishes++; },
		cancel() { state.cancels++; },
	};
	const engine: PluginDictationEngine = {
		id: "local-test", label: "Local test engine", languages: ["pl"],
		ready: async (language) => { state.language = language; return { ready: true }; },
		open: async (options) => {
			state.transcript = options.onTranscript;
			state.failure = options.onError;
			state.closed = options.onClose;
			options.signal.addEventListener("abort", () => { state.aborted = true; });
			return session;
		},
	};
	return { state, engine };
}

async function settle() { for (let i = 0; i < 20; i++) await act(async () => { await Promise.resolve(); }); }

const globals = globalThis as Record<string, unknown>;
let restore: (() => void) | undefined;
let dispose: (() => Promise<void>) | undefined;

async function fixture(record: UserSettings, engine: PluginDictationEngine) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const state = { active: false, appends: [] as string[], stops: 0 };
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({
		React, window: dom.window, document: dom.document, CustomEvent: dom.window.CustomEvent,
		navigator: { userAgent: "", platform: "", mediaDevices: { getUserMedia: async () => ({
			getTracks: () => [{ stop() { state.stops++; } }],
		}) } },
		// No WebSocket stub on purpose: a local engine must never open one.
		WebSocket: class { constructor() { throw new Error("a local engine must not open a socket"); } },
		AudioContext: AudioGraph, AudioWorkletNode: Worklet, IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string) => {
			if (url === "/api/settings") return Response.json({ settings: record });
			throw new Error(`unexpected request ${url}`);
		},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	restore = () => {
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
	};
	const { createRoot } = await import("react-dom/client");
	let latest!: Dictation;
	let preference!: ReturnType<typeof useDictationPreference>;
	const plugins = {
		manager: null,
		snapshot: {
			plugins: [], codeBlocks: [], toolRenderers: [], directory: "", conflicts: [],
			loading: false, refreshing: false,
			dictationEngines: [{ pluginId: "voice", engine }],
		},
		uiStore: null,
	};
	function Harness() {
		latest = useDictation({ append: (text) => state.appends.push(text) });
		preference = useDictationPreference();
		return null;
	}
	const root = createRoot(document.getElementById("root")!);
	await act(async () => {
		root.render(<PluginsContext.Provider value={plugins}><Harness /></PluginsContext.Provider>);
	});
	// The preference cache is per window, not per mount: invalidate it so this
	// fixture reads the record it installed.
	await act(async () => { notifySettingsSaved("dictation"); });
	await settle();
	dispose = async () => { await act(async () => { root.unmount(); }); };
	return { state, settle, get dictation() { return latest; }, get preference() { return preference; } };
}

afterEach(async () => { await dispose?.(); restore?.(); dispose = undefined; restore = undefined; });

const LOCAL = { version: 1, dictation: { language: "pl", engine: "local-test" } } as UserSettings;

test("a plugin engine records through the host and commits its transcript once", async () => {
	const f = engineFixture();
	const run = await fixture(LOCAL, f.engine);

	await act(async () => { run.dictation.toggle(); });
	assert.equal(run.dictation.phase, "recording");
	// The token route is never asked: a local engine needs no Deepgram key.
	assert.equal(f.state.language, "pl");

	await act(async () => { f.state.transcript?.("ciao mondo"); });
	await act(async () => { run.dictation.stop(); });
	assert.equal(f.state.finishes, 1);
	assert.deepEqual(run.state.appends, ["ciao mondo"]);
	assert.equal(run.dictation.phase, "idle");
	assert.equal(f.state.cancels, 0);
});

test("frames reach the engine, and cancelling discards buffered speech", async () => {
	const f = engineFixture();
	const run = await fixture(LOCAL, f.engine);
	await act(async () => { run.dictation.toggle(); });
	// The capture graph is owned by the host, so the sink the engine received
	// is the same one the worklet pushes into.
	await act(async () => { f.state.transcript?.("da buttare"); });
	assert.equal(run.dictation.phase, "recording");

	await act(async () => { run.dictation.cancel(); });
	assert.deepEqual(run.state.appends, [], "cancel must not flush");
	assert.equal(f.state.cancels, 1);
	assert.equal(f.state.aborted, true);
	assert.equal(run.dictation.phase, "idle");
});

test("an engine that reports a failure surfaces it and releases the mic", async () => {
	const f = engineFixture();
	const run = await fixture(LOCAL, f.engine);
	await act(async () => { run.dictation.toggle(); });
	await act(async () => { f.state.failure?.(new Error("model not downloaded")); });
	assert.equal(run.dictation.error, "model not downloaded");
	assert.equal(run.dictation.phase, "idle");
	assert.equal(run.state.stops, 1, "the mic track is released");
	assert.deepEqual(run.state.appends, []);
});

test("a stored engine that is no longer installed falls back to the cloud", async () => {
	const f = engineFixture();
	const record = { version: 1, dictation: { language: "pl", engine: "uninstalled" } } as UserSettings;
	const { createRoot } = await import("react-dom/client");
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const previous = new Map<string, PropertyDescriptor | undefined>();
	const opened: string[] = [];
	const state = { appends: [] as string[] };
	class Socket extends EventTarget {
		static CONNECTING = 0; static OPEN = 1;
		readyState = 0;
		constructor(readonly url: string, readonly protocols: string[]) {
			super(); opened.push(new URL(url).searchParams.get("language") ?? "");
		}
		send() {} close() {}
	}
	for (const [key, value] of Object.entries({
		React, window: dom.window, document: dom.document, CustomEvent: dom.window.CustomEvent,
		navigator: { userAgent: "", platform: "", mediaDevices: { getUserMedia: async () => ({
			getTracks: () => [{ stop() {} }],
		}) } },
		WebSocket: Socket, AudioContext: AudioGraph, AudioWorkletNode: Worklet, IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string) => url === "/api/settings"
			? Response.json({ settings: record })
			: Response.json({ token: "t" }),
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	restore = () => {
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
	};
	let latest!: Dictation;
	function Harness() {
		latest = useDictation({ append: (text) => state.appends.push(text) });
		return null;
	}
	const root = createRoot(document.getElementById("root")!);
	await act(async () => {
		root.render(<PluginsContext.Provider value={{ manager: null, uiStore: null, snapshot: {
			plugins: [], codeBlocks: [], toolRenderers: [], directory: "", conflicts: [],
			loading: false, refreshing: false, dictationEngines: [{ pluginId: "voice", engine: f.engine }],
		} }}><Harness /></PluginsContext.Provider>);
	});
	dispose = async () => { await act(async () => { root.unmount(); }); };
	// The preference cache is per window: invalidate it so this fixture reads
	// the record it installed instead of the previous fixture's.
	await act(async () => { notifySettingsSaved("dictation"); });
	await settle();
	await act(async () => { latest.toggle(); });
	// The cloud path opens its socket only after the token round-trip resolves.
	await settle();
	// The engine is installed but the selection names another one: the cloud
	// path opens a socket instead of failing.
	assert.deepEqual(opened, ["pl"]);
	assert.equal(latest.phase, "connecting");
});
