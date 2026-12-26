import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { DictationBar, useDictation, type Dictation } from "../components/dictation.tsx";
import { InteractionLayersProvider, useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { installModalDom } from "./modal-dom.ts";

/** Focused pins for the centered missing-setup dialog: it opens by itself
 *  for a click and the Mod+D shortcut, every closure clears the error, and
 *  non-setup failures never raise it. */

const SETUP_ERROR = "Choose a dictation engine in Settings.";
const DENIED = "Microphone permission denied";

let root: Root | undefined;
let restore: (() => void) | undefined;

async function fixture(record: Record<string, unknown>, mic?: () => Promise<unknown>) {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	const state = { appends: [] as string[] };
	let latest!: Dictation;
	let controller!: InteractionLayersController;
	function Harness() {
		controller = useInteractionLayers();
		const dictation = useDictation({ append: (text: string) => { state.appends.push(text); } });
		latest = dictation;
		// A persistent field stands in for the composer: it survives the
		// mic's idle/recording swap, like a real opener.
		return <><input data-testid="field" /><DictationBar dictation={dictation} /></>;
	}
	const globals: Record<string, unknown> = {
		React, window: dom.window, document: dom.document, Element: dom.window.Element,
		HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true,
		ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
		navigator: { userAgent: "", platform: "", mediaDevices: { getUserMedia: mic ?? (async () => ({ getTracks: () => [{ stop() {} }] })) } },
		fetch: async (input: unknown) => {
			const url = String(input);
			if (url === "/api/settings") return Response.json({ settings: record, dictationEngine: (record.dictation as { engine?: string } | undefined)?.engine ?? null });
			if (url === "/api/stt/local") return Response.json({ model: { state: "ready" } });
			if (url === "/api/keys") return Response.json({ keys: [], providers: [] });
			if (url.startsWith("/api/custom-provider")) return Response.json({});
			return Response.json({});
		},
	};
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries(globals)) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const restoreModalDom = installModalDom(dom);
	Object.defineProperty(dom.window.HTMLElement.prototype, "clientWidth", { configurable: true, get() { return 900; } });
	restore = () => {
		restoreModalDom();
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	root = createRoot(document.getElementById("root")!);
	await act(async () => { root!.render(<InteractionLayersProvider><SettingsDialogProvider><Harness /></SettingsDialogProvider></InteractionLayersProvider>); });
	const element = (testid: string) => document.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
	return {
		get dictation() { return latest; },
		mic: () => element("dictation-toggle")!,
		field: () => element("field")!,
		dialog: () => element("dictation-setup-dialog"),
		click: async (target: HTMLElement) => { await act(async () => { target.dispatchEvent(new dom.window.Event("click", { bubbles: true })); }); },
		shortcut: async () => { await act(async () => { window.dispatchEvent(new dom.window.CustomEvent("lh:kbd-toggle-dictation")); }); },
		async escape() {
			const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.assign(event, { key: "Escape" });
			await act(async () => {
				controller.captureKeyDown(event as unknown as KeyboardEvent);
				document.dispatchEvent(event);
			});
		},
		async flush() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); }); },
		async dispose() { await act(async () => { root!.unmount(); }); await this.flush(); },
	};
}

afterEach(async () => { await root?.unmount(); root = undefined; restore?.(); restore = undefined; });

const noEngine = { version: 1, dictation: { language: "en" } };
const parakeetReady = { version: 1, dictation: { engine: "parakeet", language: "en" } };

test("a click on a missing-setup dictation opens the centered dialog with the error line", async () => {
	const f = await fixture(noEngine);
	try {
		await f.click(f.mic());
		assert.equal(f.dictation.error, SETUP_ERROR);
		const dialog = f.dialog();
		assert.ok(dialog, "the dialog opens by itself");
		assert.equal(document.querySelector('[data-testid="dictation-error-notice"]'), null);
		assert.match(dialog!.textContent!, new RegExp(SETUP_ERROR.replace(".", "\\.")));
		assert.equal(dialog!.querySelector('[data-testid="dictation-setup-heading"]')!.textContent, "Set up dictation");
		assert.equal(dialog!.querySelector('[data-testid="dictation-setup-dismiss"]')!.textContent, "Not now");
		assert.equal(dialog!.querySelector('[data-testid="dictation-setup-open"]')!.textContent, "Open settings");
		const boundary = dialog!.closest("[aria-describedby]");
		assert.equal(document.getElementById(boundary!.getAttribute("aria-describedby")!)?.textContent, SETUP_ERROR);
		// Focus lands inside the dialog while it is open.
		assert.ok(dialog!.contains(document.activeElement), "the dialog takes focus");
	} finally { await f.dispose(); }
});

test("the Mod+D shortcut raises the same dialog, and Not now clears the error", async () => {
	const f = await fixture(noEngine);
	try {
		await f.shortcut();
		assert.ok(f.dialog(), "the shortcut failure opens the dialog too");
		await f.click(f.dialog()!.querySelector('[data-testid="dictation-setup-dismiss"]')!);
		assert.equal(f.dialog(), null, "Not now closes it");
		assert.equal(f.dictation.error, null, "the error clears so the mic returns to normal");
		await f.flush();
		assert.equal(f.mic().getAttribute("data-dictation-error"), null);
	} finally { await f.dispose(); }
});

test("Escape closes the dialog and clears the error", async () => {
	const f = await fixture(noEngine);
	try {
		await f.click(f.mic());
		assert.ok(f.dialog());
		await f.escape();
		assert.equal(f.dialog(), null);
		assert.equal(f.dictation.error, null);
	} finally { await f.dispose(); }
});

test("Open settings clears the error and opens the Keys dictation row without a stuck dialog", async () => {
	const f = await fixture(noEngine);
	try {
		await f.click(f.mic());
		assert.ok(f.dialog());
		await f.click(f.dialog()!.querySelector('[data-testid="dictation-setup-open"]')!);
		assert.equal(f.dialog(), null, "the prompt closes in the same commit");
		assert.equal(f.dictation.error, null);
		await f.flush();
		const settings = document.querySelector<HTMLElement>('[data-testid="settings-dialog"]');
		assert.ok(settings, "Settings opens after the prompt closes");
		assert.equal(document.querySelectorAll('[data-interaction-layer]').length, 1, "only the Settings layer remains — nothing stacked");
		assert.ok(settings!.querySelector('[data-testid="group-dictation"]'), "the dictation row is unfolded");
	} finally { await f.dispose(); }
});

test("focus returns to the opener when the dialog closes", async () => {
	const f = await fixture(noEngine);
	try {
		// The composer field keeps focus through the failure; the dialog
		// must hand it back on close, like HostDialog promises.
		const field = f.field();
		field.focus();
		await f.shortcut();
		assert.ok(f.dialog());
		await f.click(f.dialog()!.querySelector('[data-testid="dictation-setup-dismiss"]')!);
		await f.flush();
		assert.equal(document.activeElement, field, "focus goes back to where it was");
	} finally { await f.dispose(); }
});

test("a denied microphone shows the notice and opens no dialog", async () => {
	const f = await fixture(parakeetReady, async () => { throw new DOMException("denied", "NotAllowedError"); });
	try {
		await f.click(f.mic());
		assert.equal(f.dictation.error, DENIED);
		assert.equal(f.dictation.setupRow, null);
		assert.equal(f.dialog(), null, "a transport/permission failure never raises the setup dialog");
		assert.match(document.querySelector('[data-testid="dictation-error-notice"]')?.textContent ?? "", /Microphone permission denied/);
	} finally { await f.dispose(); }
});
