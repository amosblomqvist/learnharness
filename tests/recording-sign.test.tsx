import React, { act, useRef, type ReactNode } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { DictationBar, useDictation, type Dictation } from "../components/dictation.tsx";
import { InteractionLayersProvider, useInteractionLayer } from "../components/interaction-layers.tsx";
import { PageSurfaceFrame, usePageSurfaceLayer } from "../components/page-surface-frame.tsx";
import { usePluginDictation } from "../components/plugin-dictation.tsx";
import { TopBarRecordingSign } from "../components/recording-sign.tsx";
import { SideThreadBody } from "../components/side-thread.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";

class Socket extends EventTarget {
	static CONNECTING = 0;
	static OPEN = 1;
	static all: Socket[] = [];
	readyState = Socket.CONNECTING;
	constructor() { super(); Socket.all.push(this); }
	send() {}
	close() { this.readyState = 3; }
	open() { this.readyState = Socket.OPEN; this.dispatchEvent(new Event("open")); }
	end() { this.close(); this.dispatchEvent(Object.assign(new Event("close"), { code: 1000 })); }
	final(text: string) { this.dispatchEvent(Object.assign(new Event("message"), {
		data: JSON.stringify({ type: "Results", is_final: true, channel: { alternatives: [{ transcript: text }] } }),
	})); }
}
class AudioGraph {
	state = "running";
	destination = {};
	audioWorklet = { addModule: async () => {} };
	createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
}
class Worklet { port = {}; connect() {} disconnect() {} }

let dispose: (() => Promise<void>) | undefined;
let restore: (() => void) | undefined;
afterEach(async () => { await dispose?.(); restore?.(); dispose = undefined; restore = undefined; });

interface Scene { view?: boolean; barView?: boolean; modal?: boolean; popup?: boolean; floating?: boolean; away?: boolean; side?: boolean; barMic?: boolean }

function Layer({ kind, id }: { kind: "modal" | "popup" | "view"; id: string }) {
	const root = useRef<HTMLDivElement>(null);
	useInteractionLayer({ kind, enabled: true, rootRef: root });
	return <div id={id} ref={root} />;
}
function View({ children }: { children?: ReactNode }) {
	const root = useRef<HTMLDivElement>(null);
	const layer = usePageSurfaceLayer({ enabled: true, rootRef: root });
	return <PageSurfaceFrame ref={root} zIndex={layer.zIndex}>{children}</PageSurfaceFrame>;
}

async function fixture() {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	Socket.all = [];
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({
		React, window: dom.window, document: dom.document, CustomEvent: dom.window.CustomEvent,
		navigator: { userAgent: "", platform: "", mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } },
		WebSocket: Socket, AudioContext: AudioGraph, AudioWorkletNode: Worklet, ResizeObserver: class { observe() {} disconnect() {} },
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string) => url === "/api/stt/token" ? Response.json({ token: "test-token" })
			: Response.json({ settings: { version: 1, dictation: { language: "en" } }, dictationEngine: "deepgram" }),
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	restore = () => {
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	const main: string[] = [], side: string[] = [], plugin: string[] = [];
	let core!: Dictation, mic!: Dictation;
	let scene: Scene = {};
	function Harness() {
		core = useDictation({ append: (text) => { main.push(text); } });
		mic = usePluginDictation({ append: (text) => { plugin.push(text); } });
		const shown: Dictation = { ...core, active: core.destinationId === "main" && core.active };
		const barMic: Dictation = { ...mic };
		return <div data-page-frame="">
			<div>
				<header>
					<TopBarRecordingSign />
					{scene.barMic && <DictationBar dictation={barMic} />}
					{scene.barView && <View />}
				</header>
				<div data-page-main-body="">
					<div id="composer" hidden={scene.away}><DictationBar dictation={shown} /></div>
					{!scene.barMic && <div id="plugin"><DictationBar dictation={mic} /></div>}
					{scene.side && <div id="side" hidden={scene.away}><SideThreadBody
						state={{ threadId: "t", segmentId: "s", messages: [], answering: false, streamText: "", mode: "panel", anchor: { kind: "composer" }, restored: false }}
						draft="" onDraftChange={() => {}} onAsk={async () => true} onStop={() => {}} onExpand={() => {}} onFloat={() => {}} onClose={() => {}}
						dictation={{ phase: core.destinationId === "side:t" ? core.phase : "idle", active: core.destinationId === "side:t" && core.active, blocked: false, error: null,
							levelRef: core.levelRef, toggle: () => core.toggleFor({ id: "side:t", append: (text) => { side.push(text); } }), finish: async () => {},
							controlRef: core.destinationId === "side:t" ? core.controlRef : undefined }} /></div>}
					{scene.view && <View />}
				</div>
			</div>
			{scene.floating && <Layer kind="view" id="floating" />}
			{scene.popup && <Layer kind="popup" id="popup" />}
			{scene.modal && <Layer kind="modal" id="modal" />}
		</div>;
	}
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 260)); }); };
	const render = async (next: Scene = scene) => {
		scene = next;
		await act(async () => { root.render(<InteractionLayersProvider><Harness /></InteractionLayersProvider>); });
		await settle();
	};
	dispose = async () => { await act(async () => { root.unmount(); }); };
	await render();
	await act(async () => { notifySettingsSaved("dictation"); });
	return {
		main, side, plugin, render, settle,
		get core() { return core; },
		get mic() { return mic; },
		sign: () => document.querySelector<HTMLButtonElement>('[data-testid="recording-sign"]'),
		signs: () => document.querySelectorAll('[data-testid="recording-sign"]').length,
		said: () => document.querySelector('[role="status"].sr-only')!.textContent,
		async start(toggle: () => void) {
			await act(async () => { toggle(); });
			await settle();
		},
		async speak(text: string) {
			const socket = Socket.all.at(-1)!;
			await act(async () => { socket.open(); socket.final(text); });
		},
		/** The service closes the stream once it has sent the last words. */
		async finish() { await act(async () => { Socket.all.at(-1)!.end(); }); await settle(); },
	};
}

test("no sign while the recording's own Stop can be seen", async () => {
	const f = await fixture();
	await f.start(() => f.core.toggle());
	await f.speak("words");
	assert.equal(f.signs(), 0);
	// Its Stop is disabled while the words arrive, and is still in sight.
	await f.start(() => f.core.toggle());
	assert.equal(f.core.phase, "stopping");
	assert.equal(f.signs(), 0);
	assert.equal(f.said(), "");
});

test("a hidden message box brings the sign, and its Stop keeps the words", async () => {
	const f = await fixture();
	await f.start(() => f.core.toggle());
	await f.speak("kept words");
	await f.render({ away: true });
	assert.equal(f.signs(), 1);
	assert.equal(f.sign()!.getAttribute("aria-label"), "Stop dictation");
	assert.equal(f.sign()!.textContent, "Stop");
	assert.equal(f.said(), "Dictation is on");
	await act(async () => { f.sign()!.click(); });
	assert.equal(f.core.phase, "stopping");
	assert.equal(f.sign()!.disabled, true, "shown until the words have arrived");
	await f.finish();
	assert.deepEqual(f.main, ["kept words"]);
	assert.equal(f.signs(), 0);
	assert.equal(f.said(), "");
});

test("it shows while connecting and leaves when the box is seen again, saying so once", async () => {
	const f = await fixture();
	await f.render({ away: true });
	await f.start(() => f.core.toggle());
	assert.equal(f.core.phase, "connecting");
	assert.ok(f.sign());
	await f.render({});
	assert.equal(f.signs(), 0);
	assert.equal(f.said(), "Dictation is on", "unchanged text is not announced again");
});

test("a full-page view and a dialog hide the box; a menu and a floating window do not", async () => {
	const f = await fixture();
	await f.start(() => f.core.toggle());
	for (const scene of [{ view: true }, { modal: true }]) {
		await f.render(scene);
		assert.equal(f.signs(), 1, JSON.stringify(scene));
		await f.render({});
		assert.equal(f.signs(), 0);
	}
	for (const scene of [{ popup: true }, { floating: true }]) {
		await f.render(scene);
		assert.equal(f.signs(), 0, JSON.stringify(scene));
	}
});

test("a view in the page body leaves a Stop in the top bar in sight", async () => {
	const f = await fixture();
	await f.render({ barMic: true });
	await f.start(() => f.mic.toggle());
	await f.render({ barMic: true, view: true });
	assert.equal(f.signs(), 0);
});

test("a plugin's mic is named", async () => {
	const f = await fixture();
	await f.start(() => f.mic.toggle());
	await f.speak("plugin words");
	await f.render({ view: true });
	assert.equal(f.sign()!.textContent, "Stop plugin mic");
	assert.equal(f.sign()!.getAttribute("aria-label"), "Stop plugin mic dictation");
	assert.equal(f.said(), "Plugin mic dictation is on");
	await act(async () => { f.sign()!.click(); });
	await f.finish();
	assert.deepEqual(f.plugin, ["plugin words"]);
	assert.deepEqual(f.main, []);
});

test("a side question is named, and its own button in sight keeps the sign away", async () => {
	const f = await fixture();
	await f.render({ side: true });
	await f.start(() => document.querySelector<HTMLButtonElement>('[data-testid="side-dictation-toggle"]')!.click());
	await f.speak("side words");
	assert.equal(f.signs(), 0);
	await f.render({ side: true, away: true });
	assert.equal(f.sign()!.textContent, "Stop side question");
	assert.equal(f.said(), "Side question dictation is on");
	await act(async () => { f.sign()!.click(); });
	await f.finish();
	assert.deepEqual(f.side, ["side words"]);
});

test("a side question whose panel is gone shows the sign", async () => {
	const f = await fixture();
	await f.render({ side: true });
	await f.start(() => document.querySelector<HTMLButtonElement>('[data-testid="side-dictation-toggle"]')!.click());
	await f.render({});
	assert.equal(f.sign()!.textContent, "Stop side question");
});
