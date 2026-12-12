import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { useDictation, type Dictation } from "../components/dictation.tsx";
import { KeyboardShortcuts } from "../components/keyboard-shortcuts.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import type { DictationSettings, UserSettings } from "../src/core/index.ts";

/** The dictation-flow fake socket. */
class Socket extends EventTarget {
	static CONNECTING = 0;
	static OPEN = 1;
	static all: Socket[] = [];
	readyState = Socket.CONNECTING;
	sent: unknown[] = [];
	constructor(readonly url: string, readonly protocols: string[]) { super(); Socket.all.push(this); }
	get language() { return new URL(this.url).searchParams.get("language"); }
	send(data: unknown) { this.sent.push(data); }
	close() { this.readyState = 3; }
	open() { this.readyState = Socket.OPEN; this.dispatchEvent(new Event("open")); }
	end(code = 1000) { this.close(); this.dispatchEvent(Object.assign(new Event("close"), { code })); }
	get frames() { return this.sent.filter(item => item instanceof Int16Array).map(item => (item as Int16Array)[0]); }
	get controls() { return this.sent.filter(item => typeof item === "string").map(item => JSON.parse(item as string).type as string); }
}
class AudioGraph {
	state = "running";
	destination = {};
	audioWorklet = { addModule: async () => {} };
	createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
}
class Worklet {
	static last: Worklet | null = null;
	// A flush request is answered at once, as the capture worklet does.
	port = { onmessage: (_event: { data: unknown }) => {}, postMessage: () => { queueMicrotask(() => this.port.onmessage({ data: { type: "flushed" } })); } };
	constructor() { Worklet.last = this; }
	connect() {} disconnect() {}
}

const globals = globalThis as Record<string, unknown>;
let restore: (() => void) | undefined;
let dispose: (() => Promise<void>) | undefined;

async function fixture(dictation: DictationSettings = { engine: "deepgram", language: "en", secondLanguage: "zh", switchMode: "press" }, { micGate, keymap }: { micGate?: Promise<void>; keymap?: Record<string, string> } = {}) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const stored = new Map<string, string>(keymap ? [["lh:keymap", JSON.stringify(keymap)]] : []);
	Object.defineProperty(dom.window, "localStorage", { configurable: true, value: {
		getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); }, removeItem: (key: string) => { stored.delete(key); },
	} });
	// Live keyup and blur listeners on the window, to catch a hold that leaks.
	const holdListeners = new Set<unknown>();
	const add = dom.window.addEventListener.bind(dom.window);
	const remove = dom.window.removeEventListener.bind(dom.window);
	dom.window.addEventListener = ((type: string, listener: EventListener, options?: unknown) => {
		if (type === "keyup" || type === "blur") holdListeners.add(listener);
		add(type, listener, options as boolean);
	}) as typeof dom.window.addEventListener;
	dom.window.removeEventListener = ((type: string, listener: EventListener, options?: unknown) => {
		if (type === "keyup" || type === "blur") holdListeners.delete(listener);
		remove(type, listener, options as boolean);
	}) as typeof dom.window.removeEventListener;
	Worklet.last = null;
	const record = { version: 1, dictation } as UserSettings;
	Socket.all = [];
	// While set, the settings read at Start waits until the test lets it through.
	let settingsGate: Promise<void> | null = null;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({
		React, window: dom.window, document: dom.document, CustomEvent: dom.window.CustomEvent,
		HTMLElement: dom.window.HTMLElement,
		navigator: { userAgent: "", platform: "", mediaDevices: { getUserMedia: async () => { await micGate; return { getTracks: () => [{ stop() {} }] }; } } },
		WebSocket: Socket, AudioContext: AudioGraph, AudioWorkletNode: Worklet,
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string) => {
			if (url === "/api/stt/token") return Response.json({ token: "test-token" });
			assert.equal(url, "/api/settings");
			if (settingsGate) await settingsGate;
			return Response.json({ settings: record, dictationEngine: "deepgram" });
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
	const router = { bfcacheId: "switch-fixture", back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} };
	function Harness() {
		latest = useDictation({ append: () => {} });
		return <AppRouterContext.Provider value={router}><KeyboardShortcuts /></AppRouterContext.Provider>;
	}
	const root = createRoot(document.getElementById("root")!);
	await act(async () => { root.render(<Harness />); });
	await act(async () => { notifySettingsSaved("dictation"); });
	dispose = async () => { await act(async () => { root.unmount(); }); };
	// Outside the React root: linkedom cannot run React's input polyfill.
	const composer = document.createElement("textarea");
	document.body.appendChild(composer);
	const keyEvent = async (type: "keydown" | "keyup", init: Record<string, unknown>, target: EventTarget = composer) => {
		const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
		Object.assign(event, { key: "∂", code: "KeyD", altKey: true, metaKey: false, ctrlKey: false, shiftKey: false, repeat: false, ...init });
		await act(async () => { target.dispatchEvent(event); });
		return event;
	};
	return {
		get dictation() { return latest; },
		start: async () => { await act(async () => { latest.toggle(); }); },
		/** Start, with the settings read held open; returns its release. */
		startHeld: async () => {
			let release!: () => void;
			settingsGate = new Promise<void>(resolve => { release = resolve; });
			await act(async () => { latest.toggle(); });
			return async () => { await act(async () => { settingsGate = null; release(); }); };
		},
		press: (init: Record<string, unknown> = {}, target?: EventTarget) => keyEvent("keydown", init, target),
		release: (init: Record<string, unknown> = {}) => keyEvent("keyup", init, window),
		blur: async () => { await act(async () => { window.dispatchEvent(new dom.window.Event("blur")); }); },
		click: async () => { await act(async () => { latest.switchLanguage(); }); },
		languages: () => Socket.all.map(socket => socket.language),
		holdListeners: () => holdListeners.size,
		audio: async (n: number) => { await act(async () => { Worklet.last!.port.onmessage({ data: { type: "audio", buffer: new Int16Array([n]) } }); }); },
		unmount: async () => { await dispose?.(); dispose = undefined; },
	};
}

afterEach(async () => { await dispose?.(); restore?.(); dispose = undefined; restore = undefined; });

test("a dictation starts in the first language", async () => {
	const f = await fixture();
	assert.equal(f.dictation.languageSwitch, null, "no pair before Start");
	await f.start();
	assert.deepEqual(f.dictation.languageSwitch, { active: "en", first: "en", second: "zh" });
	assert.deepEqual(f.languages(), ["en"]);
});

test("the switch key does nothing when idle and is not claimed", async () => {
	const f = await fixture();
	const event = await f.press();
	assert.equal(event.defaultPrevented, false);
	assert.equal(f.dictation.phase, "idle");
	assert.deepEqual(f.languages(), []);
});

test("while dictating, the switch key is claimed in a text box so nothing is typed", async () => {
	const f = await fixture();
	await f.start();
	const event = await f.press();
	assert.equal(event.defaultPrevented, true);
	assert.equal(f.dictation.languageSwitch?.active, "zh");
	assert.deepEqual(f.languages(), ["en", "zh"]);
});

test("key repeats are ignored but still claimed", async () => {
	const f = await fixture();
	await f.start();
	await f.press();
	const repeat = await f.press({ repeat: true });
	assert.equal(repeat.defaultPrevented, true);
	assert.equal(f.dictation.languageSwitch?.active, "zh");
	assert.deepEqual(f.languages(), ["en", "zh"]);
});

test("press mode flips the language on each press", async () => {
	const f = await fixture();
	await f.start();
	await f.press();
	await f.release();
	assert.equal(f.dictation.languageSwitch?.active, "zh");
	await f.press();
	await f.release();
	assert.equal(f.dictation.languageSwitch?.active, "en");
	await f.press();
	assert.deepEqual(f.languages(), ["en", "zh", "en", "zh"]);
});

test("hold mode: key down switches to the second language, key-up returns to the first", async () => {
	const f = await fixture({ engine: "deepgram", language: "en", secondLanguage: "zh", switchMode: "hold" });
	await f.start();
	await f.press();
	assert.equal(f.dictation.languageSwitch?.active, "zh");
	await f.release();
	assert.equal(f.dictation.languageSwitch?.active, "en");
	await f.press();
	await f.release({ key: "Alt", code: "AltLeft", altKey: false });
	assert.equal(f.dictation.languageSwitch?.active, "en", "releasing the modifier first also ends the hold");
	await f.release();
	assert.deepEqual(f.languages(), ["en", "zh", "en", "zh", "en"], "a key-up after the hold ended does nothing");
});

test("hold mode: losing window focus while held returns to the first language", async () => {
	const f = await fixture({ engine: "deepgram", language: "en", secondLanguage: "zh", switchMode: "hold" });
	await f.start();
	await f.press();
	assert.equal(f.dictation.languageSwitch?.active, "zh");
	await f.blur();
	assert.equal(f.dictation.languageSwitch?.active, "en");
	assert.deepEqual(f.languages(), ["en", "zh", "en"]);
});

test("hold mode: other key-ups while held keep the second language", async () => {
	const f = await fixture({ engine: "deepgram", language: "en", secondLanguage: "zh", switchMode: "hold" });
	await f.start();
	await f.press();
	await f.release({ key: "f", code: "KeyF" });
	assert.equal(f.dictation.languageSwitch?.active, "zh");
});

test("hold mode: a click flip followed by a key release returns to the first language", async () => {
	const f = await fixture({ engine: "deepgram", language: "en", secondLanguage: "zh", switchMode: "hold" });
	await f.start();
	await f.click();
	assert.equal(f.dictation.languageSwitch?.active, "zh");
	await f.press();
	assert.equal(f.dictation.languageSwitch?.active, "zh", "key down stays on the second language");
	await f.release();
	assert.equal(f.dictation.languageSwitch?.active, "en");
	assert.deepEqual(f.languages(), ["en", "zh", "en"]);
});

test("no language pair means no switch", async () => {
	for (const dictation of [
		{ engine: "deepgram", language: "en" },
		{ engine: "deepgram", language: "multi", secondLanguage: "zh" },
	] as DictationSettings[]) {
		const f = await fixture(dictation);
		await f.start();
		assert.equal(f.dictation.languageSwitch, null);
		await f.press();
		await f.click();
		assert.equal(Socket.all.length, 1);
		await dispose?.(); restore?.(); dispose = undefined; restore = undefined;
	}
});

test("after the dictation ends the pair is cleared and the key is free again", async () => {
	const f = await fixture();
	await f.start();
	await f.press();
	await act(async () => { f.dictation.cancel(); });
	assert.equal(f.dictation.phase, "idle");
	assert.equal(f.dictation.languageSwitch, null);
	const event = await f.press();
	assert.equal(event.defaultPrevented, false);
});

test("a switch before the microphone is live starts the dictation in the other language with one socket", async () => {
	let allowMic!: () => void;
	const f = await fixture(undefined, { micGate: new Promise<void>(resolve => { allowMic = resolve; }) });
	await f.start();
	assert.equal(f.dictation.phase, "connecting");
	assert.deepEqual(f.languages(), [], "no socket while the mic is not live");
	await f.click();
	assert.equal(f.dictation.languageSwitch?.active, "zh", "the pill flips at once");
	assert.deepEqual(f.languages(), []);
	assert.equal(f.dictation.phase, "connecting");
	await act(async () => { allowMic(); });
	assert.deepEqual(f.languages(), ["zh"]);
	assert.equal(f.dictation.phase, "connecting", "recording waits for the socket to open");
	await act(async () => { Socket.all[0]!.open(); });
	assert.equal(f.dictation.phase, "recording");
});

const holdFixture = (keymap?: Record<string, string>) => fixture({ engine: "deepgram", language: "en", secondLanguage: "zh", switchMode: "hold" }, { keymap });

test("hold mode: the hold listeners are removed when the dictation ends by Stop", async () => {
	const f = await holdFixture();
	await f.start();
	await act(async () => { Socket.all[0]!.open(); });
	const before = f.holdListeners();
	await f.press();
	assert.equal(f.holdListeners(), before + 2, "a key-up and a blur listener while held");
	await act(async () => { f.dictation.stop(); });
	assert.equal(f.dictation.phase, "stopping");
	await act(async () => { for (const socket of Socket.all) socket.end(1000); });
	assert.equal(f.dictation.phase, "idle");
	assert.equal(f.holdListeners(), before);
});

test("hold mode: the hold listeners are removed on cancel", async () => {
	const f = await holdFixture();
	await f.start();
	const before = f.holdListeners();
	await f.press();
	assert.equal(f.holdListeners(), before + 2);
	await act(async () => { f.dictation.cancel(); });
	assert.equal(f.holdListeners(), before);
});

test("hold mode: the hold listeners are removed on unmount", async () => {
	const f = await holdFixture();
	await f.start();
	const before = f.holdListeners();
	await f.press();
	assert.equal(f.holdListeners(), before + 2);
	await f.unmount();
	assert.equal(f.holdListeners(), 0, "nothing is left on the window");
});

test("hold mode: a rebound key ends the hold when its modifier is released", async () => {
	const f = await holdFixture({ "switch-dictation-language": "mod+." });
	await f.start();
	const combo = { key: ".", code: "Period", altKey: false, ctrlKey: true };
	await f.press(combo);
	assert.equal(f.dictation.languageSwitch?.active, "zh");
	await f.release({ key: "Alt", code: "AltLeft", altKey: false, ctrlKey: true });
	assert.equal(f.dictation.languageSwitch?.active, "zh", "a modifier that is not part of the binding keeps the hold");
	await f.release({ key: "Control", code: "ControlLeft", altKey: false, ctrlKey: false });
	assert.equal(f.dictation.languageSwitch?.active, "en");
	assert.deepEqual(f.languages(), ["en", "zh", "en"]);
});

test("a switch through the hook closes the left socket and sends later audio only to the new one", async () => {
	const f = await fixture();
	await f.start();
	const first = Socket.all[0]!;
	await act(async () => { first.open(); });
	await f.audio(1);
	await f.press();
	assert.deepEqual(first.controls, ["Finalize", "CloseStream"]);
	const second = Socket.all[1]!;
	assert.equal(second.language, "zh");
	await f.audio(2);
	await act(async () => { second.open(); });
	await f.audio(3);
	assert.deepEqual(first.frames, [1]);
	assert.deepEqual(second.frames, [2, 3]);
	assert.deepEqual(second.controls, []);
});

test("press mode: a press while Start confirms settings is applied once the session exists", async () => {
	const f = await fixture();
	const confirm = await f.startHeld();
	assert.equal(f.dictation.phase, "connecting");
	const event = await f.press();
	assert.equal(event.defaultPrevented, true);
	await f.release();
	await confirm();
	assert.equal(f.dictation.languageSwitch?.active, "zh");
	assert.deepEqual(f.languages(), ["zh"]);
	assert.equal(f.holdListeners(), 0, "no release listener in press mode");
});

test("press mode: an even number of presses while Start confirms settings ends in the first language", async () => {
	const f = await fixture();
	const confirm = await f.startHeld();
	await f.press();
	await f.release();
	await f.press();
	await f.release();
	await confirm();
	assert.equal(f.dictation.languageSwitch?.active, "en");
	assert.deepEqual(f.languages(), ["en"]);
});

test("hold mode: a key held while Start confirms settings starts in the second language and its release returns", async () => {
	const f = await holdFixture();
	const confirm = await f.startHeld();
	await f.press();
	await confirm();
	assert.equal(f.dictation.languageSwitch?.active, "zh");
	assert.deepEqual(f.languages(), ["zh"]);
	assert.equal(f.holdListeners(), 2, "a key-up and a blur listener while held");
	await f.release();
	assert.equal(f.dictation.languageSwitch?.active, "en");
	assert.equal(f.holdListeners(), 0);
	assert.deepEqual(f.languages(), ["zh", "en"]);
});

test("hold mode: a key pressed and released while Start confirms settings starts in the first language", async () => {
	for (const release of [
		(f: Awaited<ReturnType<typeof holdFixture>>) => f.release(),
		(f: Awaited<ReturnType<typeof holdFixture>>) => f.release({ key: "Alt", code: "AltLeft", altKey: false }),
		(f: Awaited<ReturnType<typeof holdFixture>>) => f.blur(),
	]) {
		const f = await holdFixture();
		const confirm = await f.startHeld();
		await f.press();
		await release(f);
		assert.equal(f.holdListeners(), 0);
		await confirm();
		assert.equal(f.dictation.languageSwitch?.active, "en");
		assert.deepEqual(f.languages(), ["en"]);
		assert.equal(f.holdListeners(), 0);
		await dispose?.(); restore?.(); dispose = undefined; restore = undefined;
	}
});

test("a press while Start confirms settings is dropped when the run has no language pair", async () => {
	const f = await fixture({ engine: "deepgram", language: "en" });
	const confirm = await f.startHeld();
	await f.press();
	await confirm();
	assert.equal(f.dictation.languageSwitch, null);
	assert.deepEqual(f.languages(), ["en"]);
	assert.equal(f.holdListeners(), 0);
});

test("hold mode: cancel or unmount while Start confirms settings leaves no listener and no remembered press", async () => {
	const f = await holdFixture();
	const confirm = await f.startHeld();
	await f.press();
	await act(async () => { f.dictation.cancel(); });
	assert.equal(f.dictation.phase, "idle");
	assert.equal(f.holdListeners(), 0);
	await confirm();
	await f.start();
	assert.equal(f.dictation.languageSwitch?.active, "en", "the next dictation starts in the first language");
	assert.deepEqual(f.languages(), ["en"]);
	await act(async () => { f.dictation.cancel(); });
	const again = await f.startHeld();
	await f.press();
	await f.unmount();
	assert.equal(f.holdListeners(), 0, "nothing is left on the window");
	await again();
});

test("with focus in the right panel, the switch key acts only on a recording that lives in that panel", async () => {
	const f = await fixture();
	await f.start();
	const panel = document.createElement("div");
	panel.setAttribute("data-right-panel", "");
	const field = document.createElement("textarea");
	panel.appendChild(field);
	document.body.appendChild(panel);
	const outside = await f.press({}, field);
	assert.equal(outside.defaultPrevented, false, "the key types its character");
	assert.equal(f.dictation.languageSwitch?.active, "en");
	assert.deepEqual(f.languages(), ["en"]);
	const bar = document.createElement("div");
	bar.setAttribute("data-dictation-recording", "");
	panel.appendChild(bar);
	const inside = await f.press({}, field);
	assert.equal(inside.defaultPrevented, true);
	assert.equal(f.dictation.languageSwitch?.active, "zh");
	panel.remove();
	await f.press();
	assert.equal(f.dictation.languageSwitch?.active, "en", "outside the panel nothing changes");
});
