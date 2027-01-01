import "./helpers/early-document.ts";
import React, { act, useRef, type ReactNode } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { DictationBar, joinDictation, useDictation, type Dictation } from "../components/dictation.tsx";
import { InteractionLayersProvider, useInteractionLayer } from "../components/interaction-layers.tsx";
import { KeyboardShortcuts } from "../components/keyboard-shortcuts.tsx";
import { ChainTableOverlay } from "../components/chain-table.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { PageSurfaceFrame, usePageSurfaceLayer } from "../components/page-surface-frame.tsx";
import { usePluginDictation } from "../components/plugin-dictation.tsx";
import { dialogSignStop, RecordingSign, TopBarRecordingSign } from "../components/recording-sign.tsx";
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

interface Scene { view?: boolean; barView?: boolean; modal?: boolean; popup?: boolean; floating?: boolean; away?: boolean; side?: boolean; barMic?: boolean; noBar?: boolean; paneView?: boolean; table?: "page" | "dialog" }

function Layer({ kind, id, children }: { kind: "modal" | "popup" | "view"; id: string; children?: ReactNode }) {
	const root = useRef<HTMLDivElement>(null);
	const host = useRef<HTMLDivElement>(null);
	useInteractionLayer({ kind, enabled: true, rootRef: root, portalRef: host });
	return <div id={id} ref={root}><textarea id={`${id}-field`} /><div id={`${id}-host`} ref={host} />{children}</div>;
}
const events = () => ({ close() {}, onOpen() {}, onEvent() {} });
const table = (inDialog?: boolean) => <ServerEventsProvider connect={events}>
	<ChainTableOverlay open registerInteraction={!inDialog} pickerChrome={inDialog} nodes={[]} chains={[]} sessions={{}} fileSources={{}} onClose={() => {}} />
</ServerEventsProvider>;
const router = { bfcacheId: "recording-sign", back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} };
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
		React, window: dom.window, document: dom.document, CustomEvent: dom.window.CustomEvent, innerWidth: 1280,
		navigator: { userAgent: "", platform: "", mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } },
		WebSocket: Socket, AudioContext: AudioGraph, AudioWorkletNode: Worklet, ResizeObserver: class { observe() {} disconnect() {} },
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string) => url === "/api/stt/token" ? Response.json({ token: "test-token" })
			: url === "/api/graph/sources" ? Response.json({ sources: [], organization: { version: 1, folders: [], placements: {} } })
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
		core = useDictation({ append: (text) => { main.push(joinDictation("", text)); } });
		mic = usePluginDictation({ append: (text) => { plugin.push(text); } });
		const shown: Dictation = { ...core, active: core.destinationId === "main" && core.active };
		const barMic: Dictation = { ...mic };
		return <><AppRouterContext.Provider value={router}><KeyboardShortcuts /></AppRouterContext.Provider><RecordingSign /><div data-page-frame="">
			<div>
				<header>
					{!scene.noBar && <TopBarRecordingSign />}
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
							clearError: core.clearError, controlRef: core.destinationId === "side:t" ? core.controlRef : undefined }} /></div>}
					{scene.view && <View />}
				</div>
			</div>
			{scene.floating && <Layer kind="view" id="floating" />}
			{scene.popup && <Layer kind="popup" id="popup" />}
			{scene.modal && <Layer kind="modal" id="modal" />}
			{scene.paneView && <View />}
			{scene.table === "page" && table()}
			{scene.table === "dialog" && <Layer kind="modal" id="picker">{table(true)}</Layer>}
		</div></>;
	}
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 360)); }); };
	const render = async (next: Scene = scene) => {
		scene = next;
		await act(async () => { root.render(<InteractionLayersProvider><Harness /></InteractionLayersProvider>); });
		await settle();
	};
	dispose = async () => { await act(async () => { root.unmount(); }); };
	await render();
	await act(async () => { notifySettingsSaved("dictation"); });
	return {
		main, side, plugin, render, settle, window: dom.window,
		get core() { return core; },
		get mic() { return mic; },
		sign: () => document.querySelector<HTMLButtonElement>('[data-testid="recording-sign"]'),
		signs: () => document.querySelectorAll('[data-testid="recording-sign"]').length,
		said: () => document.querySelector('[role="status"].sr-only')!.textContent,
		/** Where the sign is drawn. */
		place: () => document.querySelector('header [data-testid="recording-sign"]') ? "bar"
			: document.querySelector('#modal-host [data-testid="recording-sign"]') ? "dialog"
				: document.querySelector('[data-testid="recording-sign-floating"]') ? "float" : "none",
		async press(extra: Record<string, unknown> = {}, target: Element = document.body) {
			const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.assign(event, { key: "d", code: "KeyD", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, repeat: false }, extra);
			await act(async () => { target.dispatchEvent(event); });
			return event;
		},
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

test("a Stop pushed under the next panel or off the window counts as out of sight", async () => {
	const f = await fixture();
	await f.start(() => f.core.toggle());
	const column = document.getElementById("composer")!;
	column.setAttribute("data-lh-panel", "main");
	column.getBoundingClientRect = () => ({ left: 0, right: 128, top: 0, bottom: 600 } as DOMRect);
	const stop = column.querySelector<HTMLButtonElement>("button")!;
	const elsewhere = document.body.appendChild(document.createElement("div"));
	let left = 10, top = 10, hit: Element | null = stop;
	stop.getBoundingClientRect = () => ({ left, top, width: 28, height: 28 } as DOMRect);
	Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => hit });
	for (const [x, over, signs, why, y = 10] of [
		[10, stop, 0, "in its column"],
		[10, elsewhere, 0, "under a popover or floating window"],
		[200, elsewhere, 1, "under the next panel"],
		[200, null, 1, "off the window"],
		[200, stop, 0, "in a window dragged out of the column"],
		[10, null, 1, "below the window", 700],
	] as const) {
		left = x;
		top = y;
		hit = over;
		await f.settle();
		assert.equal(f.signs(), signs, why);
	}
});

test("clicking the sign leaves focus where it was", async () => {
	const f = await fixture();
	await f.start(() => f.core.toggle());
	await f.render({ away: true });
	// A browser moves focus on mousedown unless it is prevented.
	const down = new f.window.Event("mousedown", { bubbles: true, cancelable: true });
	await act(async () => { f.sign()!.dispatchEvent(down); });
	assert.equal(down.defaultPrevented, true);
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

test("the top bar holds the sign; without one in sight it floats, and there is only one", async () => {
	const f = await fixture();
	await f.start(() => f.core.toggle());
	await f.render({ away: true });
	assert.deepEqual([f.place(), f.signs()], ["bar", 1]);
	await f.render({ away: true, noBar: true });
	assert.deepEqual([f.place(), f.signs()], ["float", 1]);
	assert.equal(f.said(), "Dictation is on");
	// A view over the whole pane covers the bar as well.
	await f.render({ paneView: true });
	assert.deepEqual([f.place(), f.signs()], ["float", 1]);
});

test("over a dialog the sign is inside it, and clicking it keeps the words", async () => {
	const f = await fixture();
	await f.start(() => f.core.toggle());
	await f.speak("said before the dialog");
	assert.equal(dialogSignStop(), null);
	await f.render({ modal: true });
	assert.deepEqual([f.place(), f.signs()], ["dialog", 1]);
	assert.equal(f.said(), "Dictation is on");
	await act(async () => { f.sign()!.click(); });
	await f.finish();
	assert.deepEqual(f.main, ["said before the dialog"]);
	assert.equal(dialogSignStop(), null);
	assert.equal(f.signs(), 0);
});

test("over a dialog the dictation shortcut stops the running recording once, and never starts one", async () => {
	const f = await fixture();
	await f.render({ modal: true });
	assert.equal((await f.press()).defaultPrevented, false);
	assert.equal(f.core.phase, "idle");
	await f.render({});
	await f.start(() => f.mic.toggle());
	await f.speak("plugin words");
	await f.render({ modal: true });
	assert.equal(f.place(), "dialog");
	assert.equal((await f.press({ repeat: true })).defaultPrevented, true);
	assert.equal(f.mic.phase, "recording", "a held key does nothing");
	await f.press();
	assert.equal(f.mic.phase, "stopping");
	await f.press();
	await f.finish();
	assert.deepEqual(f.plugin, ["plugin words"]);
	assert.equal(f.core.phase, "idle");
	await f.press();
	assert.equal(f.core.phase, "idle", "with nothing to stop the dialog blocks it again");
});

test("over a dialog a one-key binding stops too, except while typing", async t => {
	const f = await fixture();
	Object.defineProperty(f.window, "localStorage", { configurable: true, value: { getItem: () => JSON.stringify({ "toggle-dictation": "m" }) } });
	// The linkedom window writes through to globals: don't leave the keymap behind.
	t.after(() => { Reflect.deleteProperty(f.window, "localStorage"); });
	await f.start(() => f.core.toggle());
	await f.render({ modal: true });
	const m = { key: "m", code: "KeyM", ctrlKey: false };
	assert.equal((await f.press(m, document.getElementById("modal-field")!)).defaultPrevented, false);
	assert.equal(f.core.phase, "connecting");
	await f.press(m);
	assert.notEqual(f.core.phase, "connecting");
});

test("a claimed key keeps the shortcut, and Escape leaves the recording running", async () => {
	const f = await fixture();
	await f.start(() => f.core.toggle());
	await f.render({ modal: true });
	const field = document.getElementById("modal-field")!;
	field.addEventListener("keydown", event => event.preventDefault());
	await f.press({}, field);
	await f.press({ key: "Escape", code: "Escape", ctrlKey: false });
	assert.equal(f.core.phase, "connecting");
});

test("the chain table's own bar holds the sign", async () => {
	const f = await fixture();
	await f.start(() => f.core.toggle());
	await f.render({ noBar: true, table: "page" });
	assert.deepEqual([f.place(), f.signs()], ["bar", 1]);
	assert.ok(f.sign()!.closest('[data-testid="chain-table"] header'));
});

test("in the bar of a view a dialog holds, the shortcut stops as the button does", async () => {
	const f = await fixture();
	await f.start(() => f.core.toggle());
	await f.render({ table: "dialog" });
	assert.ok(f.sign()!.closest("#picker header"));
	assert.equal(f.signs(), 1);
	assert.equal((await f.press()).defaultPrevented, true);
	assert.equal(f.core.phase, "idle");
});

test("a top bar too thin to hold the button leaves it to the floating sign", async () => {
	const f = await fixture();
	await f.start(() => f.core.toggle());
	const header = document.querySelector("header")!;
	let width = 128;
	header.getBoundingClientRect = () => ({ width } as DOMRect);
	await f.render({ away: true });
	assert.equal(f.place(), "bar");
	width = 1;
	await f.settle();
	assert.deepEqual([f.place(), f.signs()], ["float", 1]);
});

test("the floating sign moves into the sidebar's gap only if it would block a control", async () => {
	const f = await fixture();
	await f.start(() => f.core.toggle());
	await f.render({ away: true, noBar: true });
	const holder = f.sign()!.parentElement!;
	const sidebar = document.createElement("aside");
	sidebar.innerHTML = '<div data-lh-sidebar-top><a href="/">Home</a><button type="button">Close sidebar</button></div>';
	document.body.append(sidebar);
	const rect = (left: number, right: number) => ({ left, right, width: right - left, top: 8, bottom: 42 } as DOMRect);
	sidebar.querySelector("a")!.getBoundingClientRect = () => rect(16, 52);
	sidebar.querySelector("button")!.getBoundingClientRect = () => rect(236, 272);
	let width = 137;
	holder.getBoundingClientRect = () => rect(0, width);

	f.window.innerWidth = 500;
	await f.settle();
	assert.equal(holder.style.left, "163.5px", "next to Close sidebar, with room for the whole sign");
	f.window.innerWidth = 390;
	width = 55;
	await f.settle();
	assert.equal(holder.style.left || "", "", "back to centre once clear");
	f.window.innerWidth = 500;
	width = 137;
	sidebar.setAttribute("aria-hidden", "true");
	await f.settle();
	assert.equal(holder.style.left || "", "", "a closed sidebar doesn't move the sign");
});

test("under a menu the dictation shortcut is not the sign's Stop", async () => {
	const f = await fixture();
	await f.start(() => f.core.toggle());
	await f.render({ away: true, popup: true });
	assert.equal(f.place(), "bar");
	await f.press();
	assert.equal(f.core.phase, "connecting");
});

test("a key still held after it stopped the recording does not start another", async () => {
	const f = await fixture();
	await f.start(() => f.core.toggle());
	await f.render({ modal: true });
	await f.press();
	await f.finish();
	await f.render({});
	assert.equal(f.core.phase, "idle");
	await f.press({ repeat: true });
	assert.equal(f.core.phase, "idle");
});

test("the sign's tooltip names the shortcut only where it stops that recording", async t => {
	const f = await fixture();
	// What the tooltip's positioning asks of a browser.
	const style = () => ({ getPropertyValue: () => "", animationName: "none", display: "block", direction: "ltr" });
	const extra = { getComputedStyle: style, HTMLElement: f.window.HTMLElement, Element: f.window.Element, Node: f.window.Node,
		DocumentFragment: f.window.DocumentFragment, requestAnimationFrame: () => 0, cancelAnimationFrame: () => {} };
	const saved = Object.keys(extra).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
	Object.assign(globalThis, extra);
	Object.assign(f.window, { getComputedStyle: style });
	t.after(() => { for (const [key, descriptor] of saved) {
		if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
	} });
	const tooltip = async () => {
		await act(async () => { f.sign()!.dispatchEvent(new f.window.Event("focusin", { bubbles: true })); });
		const text = document.querySelector('[data-slot="tooltip-content"]')!.textContent!;
		await act(async () => { f.sign()!.dispatchEvent(new f.window.Event("focusout", { bubbles: true })); });
		return text;
	};
	await f.start(() => f.core.toggle());
	await f.render({ away: true });
	assert.match(await tooltip(), /^Stop dictation \(.+\)$/);
	await f.speak("words");
	await act(async () => { f.sign()!.click(); });
	await f.finish();
	await f.render({});
	await f.start(() => f.mic.toggle());
	// Toggle dictation does not reach a plugin's own recorder, except over a dialog.
	for (const [scene, named] of [[{ view: true }, false], [{ view: true, noBar: true }, false], [{ modal: true }, true], [{ table: "dialog" }, true]] as const) {
		await f.render(scene);
		assert.equal((await tooltip()).includes("("), named, `${f.place()} ${JSON.stringify(scene)}`);
	}
});
