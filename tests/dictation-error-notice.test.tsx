import "./helpers/early-document.ts";
import React, { act, useState, type ReactNode } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { DictationBar, useDictation, type Dictation } from "../components/dictation.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { HostDialog } from "../components/host-dialog.tsx";
import { installModalDom } from "./modal-dom.ts";
import { SideThreadBody } from "../components/side-thread.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import type { UserSettings } from "../src/core/index.ts";

const router = { bfcacheId: "dictation-error-notice", back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} };

let dispose: (() => Promise<void>) | undefined;
let restore: (() => void) | undefined;
afterEach(async () => { await dispose?.(); restore?.(); dispose = undefined; restore = undefined; });

const notice = () => document.querySelector<HTMLElement>('[data-testid="dictation-error-notice"]');
const mic = () => document.querySelector<HTMLElement>('[data-testid="dictation-toggle"]')!;

async function fixture(options: { engine?: "custom" | null; denyMic?: boolean; side?: boolean;
	openMic?: () => Promise<unknown>; wrap?: (composer: ReactNode) => ReactNode } = {}) {
	const engine = options.engine === undefined ? "custom" : options.engine;
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const state = { scrolledToDictation: false, cleared: 0 };
	let setAway: ((next: boolean) => void) | undefined;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({
		React, window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
		navigator: { userAgent: "", platform: "", mediaDevices: { getUserMedia: async () => {
			if (options.openMic) return options.openMic();
			if (options.denyMic) throw new DOMException("denied", "NotAllowedError");
			return { getTracks: () => [{ stop() {} }] };
		} } },
		ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string) => {
			if (url === "/api/settings") return Response.json({ settings: { version: 1, dictation: { language: "en", customBaseUrl: "http://127.0.0.1:1/v1", customModel: "fixture" } } as UserSettings, dictationEngine: engine });
			if (url === "/api/keys") return Response.json({ keys: [], providers: [] });
			if (url === "/api/models") return Response.json({ models: [], slots: {}, providers: [] });
			return Response.json({});
		},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const restoreModal = installModalDom(dom);
	const prototype = dom.window.HTMLElement.prototype;
	const oldRect = prototype.getBoundingClientRect;
	const oldScroll = prototype.scrollIntoView;
	prototype.getBoundingClientRect = function () {
		// A plugin view starts at the top of the page, far above its mic.
		if (this.hasAttribute("data-plugin-mount")) {
			const rect = { x: 0, y: 10, left: 0, top: 10, right: 800, bottom: 700, width: 800, height: 690 };
			return { ...rect, toJSON: () => rect };
		}
		const rect = { x: 200, y: 500, left: 200, top: 500, right: 290, bottom: 528, width: 90, height: 28 };
		return { ...rect, toJSON: () => rect };
	};
	prototype.scrollIntoView = function () {
		if (this.getAttribute("data-testid") === "group-dictation") state.scrolledToDictation = true;
	};
	restore = () => {
		restoreModal();
		prototype.getBoundingClientRect = oldRect;
		prototype.scrollIntoView = oldScroll;
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	function Harness() {
		const [away, changeAway] = useState(false);
		setAway = changeAway;
		const core = useDictation({ append: () => {} });
		const main = core.destinationId === "main";
		const shown: Dictation = { ...core, phase: main ? core.phase : "idle", active: main && core.active,
			error: main ? core.error : null, setupRow: main ? core.setupRow : null };
		return <>
			<div hidden={away}><DictationBar dictation={shown} /></div>
			{options.side && <div id="side" hidden={away}><SideThreadBody
				state={{ threadId: "t", segmentId: "s", messages: [], answering: false, streamText: "", mode: "panel", anchor: { kind: "composer" }, restored: false }}
				draft="" onDraftChange={() => {}} onAsk={async () => true} onStop={() => {}} onExpand={() => {}} onFloat={() => {}} onClose={() => {}}
				dictation={{ phase: "idle", active: false, blocked: false, error: main ? null : core.error, setupRow: main ? null : core.setupRow,
					levelRef: core.levelRef, toggle: () => core.toggleFor({ id: "side:t", append: () => {} }),
					clearError: () => { state.cleared++; core.clearError(); }, finish: async () => {} }} /></div>}
		</>;
	}
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); }); };
	dispose = async () => { await act(async () => { root.unmount(); }); };
	await act(async () => { root.render(<AppRouterContext.Provider value={router}><InteractionLayersProvider><SettingsDialogProvider>{options.wrap ? options.wrap(<Harness />) : <Harness />}</SettingsDialogProvider></InteractionLayersProvider></AppRouterContext.Provider>); });
	// The settings store is module-global; refetch with this fixture's engine.
	await act(async () => { notifySettingsSaved("dictation"); });
	await settle();
	return { state, setAway: async (next: boolean) => { await act(async () => { setAway?.(next); }); },
		settle };
}

async function click(element: HTMLElement) {
	await act(async () => { element.click(); });
}

test("a setup failure shows the full text plus a button that opens Settings on the dictation row", async () => {
	const f = await fixture({ engine: null });
	await click(mic());
	await f.settle();
	const element = notice();
	assert.ok(element, "the notice appears for a missing setup");
	assert.equal(element.textContent?.includes("Choose a dictation engine in Settings."), true);
	assert.equal(element.parentElement, document.body, "the notice portals outside the clipped toolbar lane");
	assert.equal(element.getAttribute("role"), "alert");
	const setup = element.querySelector<HTMLElement>('[data-testid="dictation-setup-button"]');
	assert.ok(setup, "the setup button is offered");
	assert.equal(setup.textContent, "Set up dictation");
	// The hover tooltip must not duplicate the notice.
	assert.equal(mic().getAttribute("data-slot"), null);
	await click(setup);
	await f.settle();
	assert.equal(f.state.scrolledToDictation, true);
	assert.ok(document.querySelector('[data-testid="settings-dialog"] [data-testid="dictation-engine"]'));
	assert.equal(notice(), null, "the error is cleared");
	assert.equal(mic().getAttribute("aria-label"), "Dictate");
	assert.equal(mic().hasAttribute("data-dictation-error"), false);
});

test("a mic denial shows the text without the setup button", async () => {
	const f = await fixture({ denyMic: true });
	await click(mic());
	await f.settle();
	const element = notice();
	assert.ok(element, "the notice appears for a transport failure");
	assert.equal(element.textContent?.includes("Microphone permission denied"), true);
	assert.equal(element.querySelector('[data-testid="dictation-setup-button"]'), null);
	assert.ok(mic().getAttribute("aria-label")?.startsWith("Dictation failed: "));
});

test("the shortcut path shows the same notice and Dismiss clears it", async () => {
	const f = await fixture({ denyMic: true });
	// KeyboardShortcuts dispatches this exact event for Mod+D.
	await act(async () => { window.dispatchEvent(new window.CustomEvent("lh:kbd-toggle-dictation")); });
	await f.settle();
	assert.ok(notice(), "the shortcut path reaches the same error state");
	const dismiss = notice()!.querySelector<HTMLElement>('[data-testid="dictation-notice-dismiss"]')!;
	assert.equal(dismiss.getAttribute("aria-label"), "Dismiss");
	await click(dismiss);
	await f.settle();
	assert.equal(notice(), null);
	assert.equal(mic().getAttribute("aria-label"), "Dictate");
	assert.equal(mic().getAttribute("data-slot"), "tooltip-trigger", "the hover tooltip returns with the notice");
});

test("the notice hides while its mic is hidden and returns when it is shown again", async () => {
	const f = await fixture({ denyMic: true });
	await click(mic());
	await f.settle();
	assert.equal(notice()!.getAttribute("aria-hidden"), null);
	await f.setAway(true);
	await f.settle();
	assert.equal(notice()!.getAttribute("aria-hidden"), "true");
	assert.equal(notice()!.style.visibility, "hidden");
	await f.setAway(false);
	await f.settle();
	assert.equal(notice()!.getAttribute("aria-hidden"), null);
	assert.equal(notice()!.style.visibility, "");
});

test("the side thread offers the same setup button beside its error", async () => {
	const f = await fixture({ engine: null, side: true });
	await click(document.querySelector<HTMLElement>('[data-testid="side-dictation-toggle"]')!);
	await f.settle();
	const alert = document.querySelector('[data-testid="side-thread"] [role="alert"]');
	assert.ok(alert, "the side thread shows the inline error");
	assert.equal(notice(), null, "a side failure stays in the side thread");
	assert.equal(alert.textContent?.includes("Choose a dictation engine in Settings."), true);
	const setup = alert.querySelector<HTMLElement>('[data-testid="side-dictation-setup"]');
	assert.ok(setup, "the side thread offers the setup button");
	await click(setup);
	await f.settle();
	assert.equal(f.state.scrolledToDictation, true);
	assert.ok(document.querySelector('[data-testid="settings-dialog"] [data-testid="dictation-engine"]'));
	assert.equal(f.state.cleared, 1);
	assert.equal(notice(), null);
});

test("the side thread shows no setup button without a setup failure", async () => {
	const f = await fixture({ denyMic: true, side: true });
	await click(document.querySelector<HTMLElement>('[data-testid="side-dictation-toggle"]')!);
	await f.settle();
	const alert = document.querySelector('[data-testid="side-thread"] [role="alert"]');
	assert.ok(alert);
	assert.equal(alert.textContent?.includes("Microphone permission denied"), true);
	assert.equal(alert.querySelector('[data-testid="side-dictation-setup"]'), null);
});

test("a standalone mic in a plugin view anchors the notice to itself", async () => {
	const f = await fixture({ denyMic: true, wrap: composer => <div data-plugin-mount="">{composer}</div> });
	await click(mic());
	await f.settle();
	assert.equal(notice()!.getAttribute("aria-hidden"), null, "the view's own top edge leaves no room above it");
});

test("a mic inside a dialog shows its notice in that dialog", async () => {
	const f = await fixture({ denyMic: true, wrap: composer => <HostDialog open onClose={() => {}}>{composer}</HostDialog> });
	await click(mic());
	await f.settle();
	assert.ok(notice()!.closest("[data-interaction-popup-host]"), "the notice paints above the dialog's backdrop");
	assert.equal(notice()!.getAttribute("aria-hidden"), null);
});

test("a recording elsewhere reports on the mic that was pressed, not the last one used", async () => {
	let hold = false;
	function OtherMic() {
		const other = useDictation({ append: () => {}, destination: "explicit" });
		return <button type="button" id="other" onClick={other.toggle}>Other</button>;
	}
	const f = await fixture({ side: true, wrap: composer => <>{composer}<OtherMic /></>,
		openMic: () => hold ? new Promise(() => {}) : Promise.reject(new DOMException("denied", "NotAllowedError")) });
	await click(document.querySelector<HTMLElement>('[data-testid="side-dictation-toggle"]')!);
	await f.settle();
	assert.equal(notice(), null, "the first failure belongs to the side thread");
	hold = true;
	await click(document.querySelector<HTMLElement>("#other")!);
	await f.settle();
	await click(mic());
	await f.settle();
	assert.match(notice()?.textContent ?? "", /Dictation is active elsewhere/);
	assert.equal(document.querySelector('[data-testid="side-thread"] [role="alert"]'), null);
});
