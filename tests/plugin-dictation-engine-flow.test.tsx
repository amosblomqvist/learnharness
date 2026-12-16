import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { ENGINE_FINISH_TIMEOUT_MS, ENGINE_START_TIMEOUT_MS, useDictation, type Dictation } from "../components/dictation.tsx";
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
	/** Plays the capture worklet's side: it posts an Int16Array (possibly a view
	 *  at a non-zero byteOffset) and transfers its buffer. */
	post(frame: Int16Array) {
		this.port.onmessage?.({ data: { type: "audio", buffer: frame } });
	}
	postMessage(message: { type: string }) {
		if (message.type === "flush") this.port.onmessage?.({ data: { type: "flushed" } });
	}
	audio(buffer: Int16Array) { this.post(buffer); }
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
	};
	const session: PluginDictationSession = {
		push(frame) {
			state.pushes++;
			state.byteLengths.push(frame.byteLength);
			// Wire shape: `new Uint8Array(frame)` is a byte view over the ArrayBuffer,
			// so a whole frame must be one byte per sample, not one per element.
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
	const state = { appends: [] as string[], stops: 0, reads: 0, mediaCalls: 0, put: [] as unknown[] };
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({
		React, window: dom.window, document: dom.document, CustomEvent: dom.window.CustomEvent,
		navigator: { userAgent: "", platform: "", mediaDevices: { getUserMedia: async () => {
			state.mediaCalls++;
			return { getTracks: () => [{ stop() { state.stops++; } }] };
		} } },
		// No WebSocket stub on purpose: a local engine must never open one.
		WebSocket: class { constructor() { throw new Error("a local engine must not open a socket"); } },
		AudioContext: AudioGraph, AudioWorkletNode: Worklet, IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string, init?: RequestInit) => {
			if (url === "/api/settings") {
				state.reads++;
				return Response.json({ settings: record, dictationEngine: record.dictation?.engine ?? null });
			}
			if (url === "/api/settings/dictation") {
				const body = JSON.parse(init!.body as string);
				state.put.push(body);
				return Response.json({ settings: { ...record, dictation: body } });
			}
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
	return { state, settle, get dictation() { return latest; } };
}

afterEach(async () => { await dispose?.(); restore?.(); dispose = undefined; restore = undefined; });

const LOCAL = { version: 1, dictation: { language: "pl", engine: "local-test" } } as UserSettings;

test("a worklet frame reaches the engine as the full linear16 payload", async () => {
	const f = engineFixture();
	const run = await fixture(LOCAL, f.engine);
	await act(async () => { run.dictation.toggle(); });
	await settle();
	assert.equal(run.dictation.phase, "recording");
	assert.equal(f.state.language, "pl");
	assert.equal(f.state.pushes, 0, "nothing is pushed before the worklet speaks");

	const samples = Int16Array.from([1, -2, 300, -400, 5000, -6000, 30000, -30000]);
	const node = lastWorklet!;
	assert.ok(node, "the host created a capture worklet");
	await act(async () => { node.post(samples); });
	assert.equal(f.state.pushes, 1);
	assert.deepEqual(f.state.wireBytes, [samples.byteLength], "the engine must receive every byte the worklet produced");
	assert.equal(f.state.frames[0], samples[0]! & 0xff, "the first byte is the sample's low byte, in order");
});

test("a frame view with a non-zero byteOffset is sliced, not sent whole", async () => {
	const f = engineFixture();
	const run = await fixture(LOCAL, f.engine);
	await act(async () => { run.dictation.toggle(); });
	await settle();
	const backing = Int16Array.from([9, 9, 1, -2, 300, -400, 9, 9]);
	// A sub-view: byteOffset 4, length 4 samples => 8 bytes only.
	const view = new Int16Array(backing.buffer, 4, 4);
	await act(async () => { lastWorklet!.post(view); });
	assert.deepEqual(f.state.byteLengths, [8], "only the view's own bytes are sent");
	assert.deepEqual(f.state.frames.length, 1);
});

test("a plugin engine records through the host and commits its transcript once", async () => {
	const f = engineFixture();
	const run = await fixture(LOCAL, f.engine);

	await act(async () => { run.dictation.toggle(); });
	await settle();
	assert.equal(run.dictation.phase, "recording");
	assert.equal(f.state.language, "pl");

	await act(async () => { f.state.transcript?.("ciao mondo"); });
	await act(async () => { run.dictation.stop(); });
	await settle();
	assert.equal(f.state.finishes, 1);
	assert.deepEqual(run.state.appends, ["ciao mondo"]);
	assert.equal(run.dictation.phase, "idle");
	assert.equal(f.state.cancels, 0, "cancelling after the result resolved must not discard the tail");
	await act(async () => { run.dictation.cancel(); });
	assert.equal(f.state.cancels, 0, "cancel on an ended session is a no-op");
});

test("cancelling discards buffered speech", async () => {
	const f = engineFixture();
	const run = await fixture(LOCAL, f.engine);
	await act(async () => { run.dictation.toggle(); });
	await settle();
	await act(async () => { f.state.transcript?.("da buttare"); });
	assert.equal(run.dictation.phase, "recording");

	await act(async () => { run.dictation.cancel(); });
	await settle();
	assert.deepEqual(run.state.appends, [], "cancel must not flush");
	assert.equal(f.state.cancels, 1);
	assert.equal(f.state.aborted, true);
	assert.equal(run.dictation.phase, "idle");
});

test("an engine that reports a failure surfaces it and releases the mic", async () => {
	const f = engineFixture();
	const run = await fixture(LOCAL, f.engine);
	await act(async () => { run.dictation.toggle(); });
	await settle();
	await act(async () => { f.state.failure?.(new Error("model not downloaded")); });
	await settle();
	assert.equal(run.dictation.error, "model not downloaded");
	assert.equal(run.dictation.phase, "idle");
	assert.equal(run.state.stops, 1, "the mic track is released");
	assert.deepEqual(run.state.appends, []);
});

test("a failure after finalized speech still delivers those words", async () => {
	const f = engineFixture();
	const run = await fixture(LOCAL, f.engine);
	await act(async () => { run.dictation.toggle(); });
	await settle();
	await act(async () => { f.state.transcript?.("parole finalizzate"); });
	await act(async () => { f.state.failure?.(new Error("connection lost")); });
	await settle();
	assert.deepEqual(run.state.appends, ["parole finalizzate"], "finalized words survive a terminal failure");
	assert.match(run.dictation.error!, /connection lost/);
	assert.equal(run.dictation.phase, "idle");
});

test("a stored plugin engine that is no longer installed fails closed before opening the mic", async () => {
	const f = engineFixture();
	const record = { version: 1, dictation: { language: "pl", engine: "uninstalled" } } as UserSettings;
	const run = await fixture(record, f.engine);
	await act(async () => { run.dictation.toggle(); });
	await settle();
	assert.equal(run.state.stops, 0, "the microphone was never opened");
	assert.equal(run.dictation.setupRow, "dictation");
	assert.match(run.dictation.error!, /Choose a dictation engine/);
	assert.equal(run.dictation.phase, "idle");
});

test("a plugin engine is refused before capture when it cannot transcribe the selected language", async () => {
	const f = engineFixture();
	const record = { version: 1, dictation: { language: "en", engine: "local-test" } } as UserSettings;
	const run = await fixture(record, f.engine);
	await act(async () => { run.dictation.toggle(); });
	await settle();
	assert.equal(run.state.stops, 0, "the microphone was never opened");
	assert.equal(run.dictation.setupRow, "dictation");
	assert.match(run.dictation.error!, /Local test engine cannot transcribe English/);
	assert.equal(run.dictation.phase, "idle");
});

function stuckEngine() {
	const engine: PluginDictationEngine = {
		id: "local-test", label: "Stuck engine", languages: ["pl"],
		open: () => new Promise<PluginDictationSession>(() => {}),
	};
	return engine;
}

test("an engine's ready() preflight completes before the microphone is requested", async () => {
	let release!: () => void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	let readyCalled = false;
	const engine: PluginDictationEngine = {
		id: "local-test", label: "Preparing engine", languages: ["pl"],
		ready: async () => { readyCalled = true; await gate; return { ready: true }; },
		open: async () => ({ push() {}, finish: async () => {}, cancel() {} }),
	};
	const run = await fixture(LOCAL, engine);
	await act(async () => { run.dictation.toggle(); });
	await settle();
	assert.equal(readyCalled, true, "the preflight ran");
	assert.equal(run.state.mediaCalls, 0, "the microphone is not requested while preparation is pending");
	// And the start watchdog must not fire during preparation either: acceding
	// a 20s budget here would cut a first-use model download off.
	const t = (await import("node:test")).mock.timers;
	t.enable({ apis: ["setTimeout"] });
	await act(async () => { t.tick(ENGINE_START_TIMEOUT_MS * 3); });
	await settle();
	t.reset();
	assert.equal(run.dictation.phase, "connecting", "preparation is still allowed to run");
	assert.equal(run.dictation.error, null);
	assert.equal(run.state.mediaCalls, 0);

	await act(async () => { release(); });
	await settle();
	assert.equal(run.state.mediaCalls, 1, "capture starts once preparation is done");
	assert.equal(run.dictation.phase, "recording");
	await act(async () => { run.dictation.cancel(); });
});

test("an engine whose open() never settles releases the mic and says so", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const run = await fixture(LOCAL, stuckEngine());
	await act(async () => { run.dictation.toggle(); });
	await settle();
	assert.equal(run.dictation.phase, "connecting", "the host is waiting on the engine");
	assert.equal(run.state.stops, 0, "the mic is live while it waits — this is the hazard");

	await act(async () => { t.mock.timers.tick(ENGINE_START_TIMEOUT_MS); });
	await settle();
	t.mock.timers.reset();
	assert.equal(run.dictation.error, "Stuck engine did not start");
	assert.equal(run.dictation.phase, "idle", "the run is over, not silently stalled");
	assert.equal(run.state.stops, 1, "the microphone was released");
});

test("a synchronous throw from open() is a start failure, not an orphaned run", async () => {
	const engine: PluginDictationEngine = {
		id: "local-test", label: "Throwing engine", languages: ["pl"],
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

test("a slow local finish() still delivers its tail instead of being cut off", async () => {
	const state = { transcript: undefined as ((text: string) => void) | undefined };
	const engine: PluginDictationEngine = {
		id: "local-test", label: "Slow local engine", languages: ["pl"],
		open: async (options) => {
			state.transcript = options.onTranscript;
			return {
				push() {},
				async finish() {
					await new Promise((resolve) => setTimeout(resolve, 3_600));
					options.onTranscript("ultima frase");
				},
				cancel() {},
			};
		},
	};
	const run = await fixture(LOCAL, engine);
	await act(async () => { run.dictation.toggle(); });
	await settle();
	assert.equal(run.dictation.phase, "recording");

	const t = (await import("node:test")).mock.timers;
	t.enable({ apis: ["setTimeout"] });
	await act(async () => { run.dictation.stop(); });
	await settle();
	// Past the old 3s network net, still inside the engine's own budget.
	await act(async () => { t.tick(3_400); });
	await settle();
	assert.equal(run.dictation.phase, "stopping", "the run must still be waiting on the drain");
	assert.deepEqual(run.state.appends, [], "nothing is flushed yet");
	await act(async () => { t.tick(3_000); });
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
	assert.equal(run.dictation.phase, "recording");

	const t = (await import("node:test")).mock.timers;
	t.enable({ apis: ["setTimeout"] });
	await act(async () => { run.dictation.stop(); });
	await settle();
	await act(async () => { t.tick(ENGINE_FINISH_TIMEOUT_MS); });
	await settle();
	t.reset();
	assert.equal(run.dictation.phase, "idle", "a wedged finish must not leave the user stuck in stopping");
});
