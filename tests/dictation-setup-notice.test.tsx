import "./helpers/early-document.ts";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot, type Root } from "react-dom/client";
import { DictationBar, type Dictation } from "../components/dictation.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";

let dispose: (() => Promise<void>) | undefined;
let restore: (() => void) | undefined;
afterEach(async () => {
	await dispose?.();
	restore?.();
	dispose = undefined;
	restore = undefined;
});

function setupDom() {
	const { window: win, document: doc } = parseHTML("<html><body><div id='root'></div></body></html>");
	Object.assign(win, { innerWidth: 1280, innerHeight: 900 });
	win.HTMLElement.prototype.getBoundingClientRect = () => ({
		top: 820,
		bottom: 848,
		left: 400,
		right: 520,
		width: 120,
		height: 28,
		x: 400,
		y: 820,
		toJSON() {},
	});
	const previous = new Map<string, PropertyDescriptor | undefined>();
	const globals: Record<string, unknown> = {
		React,
		window: win,
		document: doc,
		Node: win.Node,
		Element: win.Element,
		HTMLElement: win.HTMLElement,
		Event: win.Event,
		KeyboardEvent: win.KeyboardEvent ?? win.Event,
		IS_REACT_ACT_ENVIRONMENT: true,
		ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
	};
	for (const [k, v] of Object.entries(globals)) {
		previous.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
		Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
	}
	restore = () => {
		for (const [k, desc] of previous) {
			if (desc) Object.defineProperty(globalThis, k, desc);
			else delete (globalThis as Record<string, unknown>)[k];
		}
	};
	const host = doc.getElementById("root")!;
	const root: Root = createRoot(host);
	dispose = async () => { await act(async () => { root.unmount(); }); };
	return { win, doc, root };
}

function makeDictation(overrides: Partial<Dictation> = {}): Dictation {
	return {
		phase: "idle",
		destinationId: "main",
		toggleFor: () => {},
		finishFor: async () => {},
		error: null,
		setupRow: null,
		levelRef: { current: 0 },
		active: false,
		toggle: () => {},
		stop: () => {},
		finish: async () => {},
		cancel: () => {},
		clearError: () => {},
		controlRef: () => {},
		...overrides,
	};
}

test("setup error renders a portaled alert notice with Open Settings action and dismisses on Escape", async () => {
	const { win, doc, root } = setupDom();
	let cleared = 0;
	const dictation = makeDictation({
		error: "Choose a dictation engine in Settings.",
		setupRow: "dictation",
		clearError: () => { cleared += 1; },
	});

	await act(async () => {
		root.render(
			<InteractionLayersProvider>
				<SettingsDialogProvider>
					<DictationBar dictation={dictation} />
				</SettingsDialogProvider>
			</InteractionLayersProvider>,
		);
	});

	const notice = doc.querySelector<HTMLElement>('[data-testid="dictation-setup-notice"]');
	assert(notice, "expected portaled setup notice to appear");
	assert.equal(notice.getAttribute("role"), "alert");
	assert.match(notice.textContent ?? "", /Choose a dictation engine in Settings/);

	const openBtn = doc.querySelector<HTMLButtonElement>('[data-testid="dictation-setup-open"]');
	assert(openBtn, "expected Open Settings button inside notice");

	// Escape dismisses the notice via clearError
	await act(async () => {
		const ev = new win.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(ev, { key: "Escape" });
		win.dispatchEvent(ev);
	});
	assert.equal(cleared, 1);

	// Clicking Open Settings clears error before opening Settings
	await act(async () => { openBtn.click(); });
	assert.equal(cleared, 2);
});

test("non-setup dictation errors do not render the setup notice", async () => {
	const { doc, root } = setupDom();
	const dictation = makeDictation({
		error: "Microphone permission denied",
		setupRow: null,
	});

	await act(async () => {
		root.render(
			<InteractionLayersProvider>
				<SettingsDialogProvider>
					<DictationBar dictation={dictation} />
				</SettingsDialogProvider>
			</InteractionLayersProvider>,
		);
	});

	assert.equal(doc.querySelector('[data-testid="dictation-setup-notice"]'), null);
});
