import React, { act, useState } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { SideThreadBody } from "../components/side-thread.tsx";
import { useEnterSubmits } from "../components/enter-submits.ts";
import type { SideThreadState } from "../components/use-side-thread.ts";
import type { DictationLanguageSwitch } from "../components/dictation.tsx";

let dispose: (() => Promise<void>) | undefined;
afterEach(async () => { await dispose?.(); dispose = undefined; });

async function fixture(recording: boolean, mode: "popover" | "panel" = "popover", restored = false, withPair = false) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	// Linkedom has no native oninput property; advertise modern input
	// support so React does not select its legacy IE value-change polyfill.
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({ React, window: dom.window, document: dom.document,
		navigator: { userAgent: "", platform: "" }, IS_REACT_ACT_ENVIRONMENT: true })) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const focusPrototype = dom.window.HTMLElement.prototype;
	const focusDescriptor = Object.getOwnPropertyDescriptor(focusPrototype, "focus");
	const originalFocus = focusPrototype.focus;
	const focused: HTMLElement[] = [];
	focusPrototype.focus = function () { focused.push(this); originalFocus.call(this); };
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	const sent: string[] = [];
	let saved = ""; let toggles = 0; let finishes = 0; let mainSubmits = 0;
	const levelRef = { current: 0 };
	let state: SideThreadState = { threadId: "side_lesson", segmentId: "lesson", messages: [], answering: false,
		streamText: "", mode, anchor: { kind: "composer" }, restored };
	function Harness() {
		useEnterSubmits(() => { mainSubmits++; });
		const [draft, setDraft] = useState(saved);
		const [active, setActive] = useState(recording);
		const [pair, setPair] = useState<DictationLanguageSwitch>({ active: "en", first: "en", second: "zh" });
		return <SideThreadBody key={state.threadId} state={state} draft={draft} readDraft={() => saved}
			onDraftChange={(text) => { saved = text; }}
			dictation={{ active, phase: active ? "recording" : "idle", blocked: false, error: null, levelRef,
				toggle: () => { toggles++; }, finish: async () => {
					finishes++; saved = "Dictated clarification"; setDraft(saved); setActive(false);
				},
				...withPair && { languageSwitch: pair, switchLanguage: () => setPair(current => ({ ...current, active: current.active === current.first ? current.second : current.first })) } }}
			onAsk={async (text) => { sent.push(text); return true; }} onStop={() => {}} onExpand={() => {}} onFloat={() => {}} onClose={() => {}} />;
	}
	dispose = async () => {
		await act(async () => root.unmount());
		if (focusDescriptor) Object.defineProperty(focusPrototype, "focus", focusDescriptor);
		else Reflect.deleteProperty(focusPrototype, "focus");
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	await act(async () => root.render(<Harness />));
	return { dom, sent, saved: () => saved, finishes: () => finishes, toggles: () => toggles, levelRef, mainSubmits: () => mainSubmits, focused,
		changeThread: async (change: Partial<SideThreadState>) => { state = { ...state, ...change }; await act(async () => root.render(<Harness />)); } };
}

test("side Send finishes speech before reading the authoritative draft, even before React commits", async () => {
	const f = await fixture(true);
	const send = document.querySelector<HTMLButtonElement>('[aria-label="Send side question"]')!;
	assert.equal(send.disabled, false, "a speech-only draft can be submitted");
	await act(async () => { send.click(); });
	assert.equal(f.finishes(), 1);
	assert.deepEqual(f.sent, ["Dictated clarification"]);
	assert.equal(f.saved(), "");
});

test("the dictate chord in the side composer is consumed locally, not also sent to the main recorder", async () => {
	const f = await fixture(false);
	let reachedWindow = 0;
	window.addEventListener("keydown", () => { reachedWindow++; });
	const chord = Object.assign(new f.dom.window.Event("keydown", { bubbles: true, cancelable: true }), {
		key: "d", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false,
	});
	await act(async () => { document.querySelector("textarea")!.dispatchEvent(chord); });
	assert.equal(f.toggles(), 1);
	assert.equal(chord.defaultPrevented, true);
	assert.equal(reachedWindow, 0);
});

test("docked side-control Enter stays native and cannot submit the main question", async () => {
	const f = await fixture(false, "panel");
	const button = document.querySelector<HTMLButtonElement>('[data-testid="side-dictation-toggle"]')!;
	const enter = Object.assign(new f.dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter" });
	await act(async () => { button.dispatchEvent(enter); });
	assert.equal(f.mainSubmits(), 0);
	assert.equal(enter.defaultPrevented, false, "the browser still owns native button activation");
	await act(async () => button.click());
	assert.equal(f.toggles(), 1);
});

test("restored side dock never autofocuses until an explicit open or presentation change", async () => {
	const f = await fixture(false, "panel", true);
	assert.deepEqual(f.focused, []);
	await f.changeThread({ answering: true, streamText: "Live answer" });
	assert.deepEqual(f.focused, [], "stream updates must not claim focus");
	await f.changeThread({ restored: undefined });
	assert.equal(f.focused.at(-1), document.querySelector("textarea"));
	await f.changeThread({ mode: "popover" });
	assert.equal(f.focused.length, 2, "explicit floating still requests focus");
	await f.changeThread({ mode: "panel" });
	assert.equal(f.focused.length, 3, "explicit docking still requests focus");
	await f.changeThread({ threadId: "side_next", segmentId: "next" });
	assert.equal(f.focused.length, 4, "explicit conversation switch still requests focus");
	assert.equal(f.focused.at(-1), document.querySelector("textarea"));
});

test("side input bars follow actual microphone level, not a decorative animation", async (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const f = await fixture(true);
	const meter = () => document.querySelector('[data-testid="side-input-meter"]')!;
	assert.equal(meter().getAttribute("aria-valuenow"), "0");
	f.levelRef.current = 0.5;
	await act(async () => t.mock.timers.tick(60));
	assert.equal(meter().getAttribute("aria-valuenow"), "100");
	const loud = meter().children[1]!.getAttribute("style");
	f.levelRef.current = 0;
	await act(async () => t.mock.timers.tick(60));
	assert.equal(meter().getAttribute("aria-valuenow"), "0");
	assert.notEqual(meter().children[1]!.getAttribute("style"), loud);
	assert.equal(f.mainSubmits(), 0); assert.deepEqual(f.sent, []);
});

test("a side dictation with a language pair shows the language pill, and a click flips and announces it", async () => {
	const f = await fixture(true, "popover", false, true);
	const pill = () => document.querySelector<HTMLButtonElement>('[data-testid="dictation-language"]')!;
	assert.ok(document.querySelector('[data-testid="side-composer-surface"]')!.contains(pill()));
	assert.equal(pill().textContent, "EN");
	assert.ok(document.querySelector('[data-testid="side-dictation-toggle"]')!.hasAttribute("data-dictation-recording"), "marks where the recording lives");
	assert.equal(pill().getAttribute("aria-label"), "Dictating in English. Switch language");
	const status = () => document.querySelector("[role='status']")!;
	assert.equal(status().textContent, "");
	await act(async () => pill().click());
	assert.equal(pill().textContent, "ZH");
	assert.equal(status().textContent, "Dictating in Chinese");
	assert.equal(f.toggles(), 0, "the pill does not stop the dictation");
});

test("a side dictation without a language pair, or not recording, shows no pill", async () => {
	await fixture(true);
	assert.equal(document.querySelector('[data-testid="dictation-language"]'), null);
	await dispose?.(); dispose = undefined;
	await fixture(false, "popover", false, true);
	assert.equal(document.querySelector('[data-testid="dictation-language"]'), null);
	assert.equal(document.querySelector("[data-dictation-recording]"), null);
});

test("the side input leaves room for the language pill only while the pill is shown", async () => {
	const input = () => document.querySelector<HTMLTextAreaElement>('[data-testid="side-thread-input"]')!.classList;
	await fixture(true, "popover", false, true);
	assert.ok(input().contains("pr-24"), "the pill, meter and microphone fit beside the text");
	assert.ok(!input().contains("pr-14"));
	await dispose?.(); dispose = undefined;
	await fixture(true);
	assert.ok(input().contains("pr-14"), "without the pill the padding is unchanged");
	assert.ok(!input().contains("pr-24"));
});

test("the side language pill flips only while the side composer may take input", async () => {
	await fixture(true, "popover", false, true);
	const pill = () => document.querySelector<HTMLButtonElement>('[data-testid="dictation-language"]')!;
	const menu = document.createElement("div");
	menu.setAttribute("data-lh-menu", "");
	document.body.appendChild(menu);
	await act(async () => pill().click());
	assert.equal(pill().textContent, "EN", "an open menu above the composer keeps the language");
	menu.remove();
	await act(async () => pill().click());
	assert.equal(pill().textContent, "ZH");
});
