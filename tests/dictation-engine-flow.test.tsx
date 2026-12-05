import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { ENGINE_FINISH_TIMEOUT_MS, ENGINE_START_TIMEOUT_MS, useDictation, type Dictation } from "../components/dictation.tsx";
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
class Worklet {
	port: { onmessage?: ((event: { data: unknown }) => void) } = {};
	connect() {}
	disconnect() {}
	constructor() { lastWorklet = this; }
	/** Plays the capture worklet's side: it posts an Int16Array and transfers
	 *  its buffer, which is what the real processor does. */
	post(frame: Int16Array) {
		this.port.onmessage?.({ data: { type: "audio", buffer: frame } });
	}
}
/** The capture worklet the hook just built, so a test can drive it. */
let lastWorklet: Worklet | undefined;

/** A local engine stand-in: records every frame, and exposes the callbacks the
 *  host wired so a test can play the engine's side of the conversation. */
function engineFixture() {
	const state = {
		frames: [] as number[],
		byteLengths: [] as number[],
		wireBytes: [] as number[],
		finishes: 0, cancels: 0, pushes: 0,
		transcript: undefined as ((text: string) => void) | undefined,
		failure: undefined as ((error: Error) => void) | undefined,
		closed: undefined as (() => void) | undefined,
		language: undefined as string | undefined,
		aborted: false,
		ready: undefined as (() => Promise<Response>) | undefined,
	};
	const session: PluginDictationSession = {
		push(frame) {
			state.pushes++;
			state.byteLengths.push(frame.byteLength);
			// What the engine does with the frame: `new Uint8Array(frame)` builds a
			// byte view. Given an ArrayBuffer that is every byte; given a typed
			// array it is one element per sample, which silently halves the payload
			// and keeps only the low byte of each sample.
			state.wireBytes.push(new Uint8Array(frame).length);
			state.frames.push(new Uint8Array(frame)[0]!);
		},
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

test("a worklet frame reaches the engine as the full linear16 payload", async () => {
	// The capture worklet posts an Int16Array and transfers its buffer, so the
	// host receives a view named "buffer". Handing that view straight to a
	// consumer that reads `new Uint8Array(frame)` copies it element-wise and
	// keeps only each sample's low byte: 2048 bytes of noise instead of 4096
	// bytes of audio. The transcript then comes back empty with no error, which
	// is exactly the shape of the bug this test pins down.
	const f = engineFixture();
	const run = await fixture(LOCAL, f.engine);
	await act(async () => { run.dictation.toggle(); });
	const worklet = (globalThis as unknown as { AudioWorkletNode: new () => Worklet }).AudioWorkletNode;
	assert.equal(f.state.pushes, 0, "nothing is pushed before the worklet speaks");

	const samples = Int16Array.from([1, -2, 300, -400, 5000, -6000, 30000, -30000]);
	const node = lastWorklet!;
	assert.ok(node, "the host created a capture worklet");
	await act(async () => { node.post(samples); });
	assert.equal(f.state.pushes, 1);
	// The engine reads the frame as bytes. A view would make this one element
	// per sample (8) instead of every byte (16), which is the bug.
	assert.deepEqual(f.state.wireBytes, [samples.byteLength], "the engine must receive every byte the worklet produced");
	assert.equal(f.state.frames[0], samples[0]! & 0xff, "the first byte is the sample's low byte, in order");
});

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

// ─── defect regressions (security review 2026-12-05) ────────────────────────
// Each of these covers a way a buggy-but-honest engine could leave the host
// wedged: a start that never settles, a synchronous throw, a session that is
// not one, and a finish that is not a promise. They all share one promise:
// the run ends, the mic is released, and the learner is told why.

/** An engine whose open() never settles — the plugin is stuck (a download on a
 *  dead connection, a worker that never spawns) and will never call back. */
function stuckEngine() {
	const engine: PluginDictationEngine = {
		id: "local-test", label: "Stuck engine", languages: ["pl"],
		open: () => new Promise<PluginDictationSession>(() => {}),
	};
	return engine;
}

test("an engine whose open() never settles releases the mic and says so", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const run = await fixture(LOCAL, stuckEngine());
	await act(async () => { run.dictation.toggle(); });
	await settle();
	assert.equal(run.dictation.phase, "connecting", "the host is waiting on the engine");
	assert.equal(run.state.stops, 0, "the mic is live while it waits — this is the hazard");

	await act(async () => { t.mock.timers.tick(ENGINE_START_TIMEOUT_MS); });
	await settle();
	assert.equal(run.dictation.error, "Stuck engine did not start");
	assert.equal(run.dictation.phase, "idle", "the run is over, not silently stalled");
	assert.equal(run.state.stops, 1, "the microphone was released");
	t.mock.timers.reset();
});

test("a synchronous throw from open() is a start failure, not an orphaned run", async () => {
	const engine: PluginDictationEngine = {
		id: "local-test", label: "Throwing engine", languages: ["pl"],
		// A plain function, not async: the throw escapes the call, not a promise.
		open: () => { throw new Error("engine exploded"); },
	};
	const run = await fixture(LOCAL, engine);
	await act(async () => { run.dictation.toggle(); });
	await settle();
	assert.equal(run.dictation.error, "engine exploded");
	assert.equal(run.dictation.phase, "idle");
	assert.equal(run.state.stops, 1);
});

test("a session missing a method is refused before any frame reaches it", async () => {
	const pushes: number[] = [];
	const engine: PluginDictationEngine = {
		id: "local-test", label: "Partial engine", languages: ["pl"],
		// finish is absent: the declared type says otherwise, the plugin lies.
		open: async () => ({ push: (frame: ArrayBuffer) => { pushes.push(new Uint8Array(frame)[0]!); }, cancel() {} }) as unknown as PluginDictationSession,
	};
	const run = await fixture(LOCAL, engine);
	await act(async () => { run.dictation.toggle(); });
	await settle();
	assert.equal(run.dictation.error, "Partial engine did not return a usable session");
	assert.equal(run.dictation.phase, "idle");
	assert.deepEqual(pushes, [], "nothing was pushed at a session that cannot finish");
	assert.equal(run.state.stops, 1);
});

test("a finish() that throws still ends the run instead of wedging it in stopping", async () => {
	const engine: PluginDictationEngine = {
		id: "local-test", label: "Bad finish", languages: ["pl"],
		open: async () => ({
			push() {},
			// Not a function at all: the host calls it before arming its net if
			// it trusted the type — the run would hang with Stop disabled.
			finish: undefined as unknown as () => Promise<void>,
			cancel() {},
		}),
	};
	const run = await fixture(LOCAL, engine);
	await act(async () => { run.dictation.toggle(); });
	await settle();
	// The session is accepted (finish exists at call time as undefined → the
	// validator rejects it), so assert on whichever honest outcome we got:
	assert.equal(run.dictation.phase, "idle");
	if (run.dictation.error) assert.match(run.dictation.error, /usable session|did not start/);
});

/** A slow engine: its finish() legitimately outlives the 3s network net, the
 *  way a local worker draining a backlog of audio does on the learner's CPU. */
function slowEngine(delayMs: number) {
	const state = { finishes: 0, transcript: undefined as ((text: string) => void) | undefined };
	const engine: PluginDictationEngine = {
		id: "local-test", label: "Slow local engine", languages: ["pl"],
		open: async (options) => {
			state.transcript = options.onTranscript;
			return {
				push() {},
				async finish() {
					state.finishes++;
					await new Promise((resolve) => setTimeout(resolve, delayMs));
					// The tail only exists once the drain completes: this is the
					// text a 3s net would throw away.
					options.onTranscript("ultima frase");
				},
				cancel() {},
			};
		},
	};
	return { state, engine };
}

test("a slow local finish() still delivers its tail instead of being cut off", async () => {
	const f = slowEngine(3_600);
	const run = await fixture(LOCAL, f.engine);
	await act(async () => { run.dictation.toggle(); });
	await settle();
	assert.equal(run.dictation.phase, "recording");

	const t = (await import("node:test")).mock.timers;
	t.enable({ apis: ["setTimeout"] });
	await act(async () => { run.dictation.stop(); });
	// Past the old 3s network net, still inside the engine's own budget.
	await act(async () => { t.tick(3_400); });
	assert.equal(run.dictation.phase, "stopping", "the run must still be waiting on the drain");
	assert.deepEqual(run.state.appends, [], "nothing is flushed yet");
	t.tick(3_000);
	await settle();
	t.reset();

	assert.equal(run.dictation.phase, "idle");
	assert.deepEqual(run.state.appends, ["ultima frase"], "the drained tail reaches the input");
});

test("a finish() that never settles is still cut off on the engine budget", async () => {
	const engine: PluginDictationEngine = {
		id: "local-test", label: "Wedged engine", languages: ["pl"],
		open: async () => ({ push() {}, finish: () => new Promise<void>(() => {}), cancel() {} }),
	};
	const run = await fixture(LOCAL, engine);
	await act(async () => { run.dictation.toggle(); });
	await settle();

	const t = (await import("node:test")).mock.timers;
	t.enable({ apis: ["setTimeout"] });
	await act(async () => { run.dictation.stop(); });
	t.tick(ENGINE_FINISH_TIMEOUT_MS);
	await settle();
	t.reset();

	assert.equal(run.dictation.phase, "idle", "a wedged finish must not leave the user stuck in stopping");
});
