import "./helpers/early-document.ts";
import React, { act, useState, type ReactNode } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { DictationBar, useDictation, type Dictation } from "../components/dictation.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { InteractionLayersProvider, useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";
import { DictationNotice } from "../components/dictation-notice.tsx";
import { PluginDictation } from "../components/plugin-composer.tsx";
import { HostDialog } from "../components/host-dialog.tsx";
import { installModalDom } from "./modal-dom.ts";
import { SideThreadBody } from "../components/side-thread.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import type { UserSettings } from "../src/core/index.ts";

const router = { bfcacheId: "dictation-error-notice", back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} };

let dispose: (() => Promise<void>) | undefined;
let restore: (() => void) | undefined;
afterEach(async () => { await dispose?.(); restore?.(); dispose = undefined; restore = undefined; });

const notice = (root: ParentNode = document) => root.querySelector<HTMLElement>('[data-testid="dictation-error-notice"]');
const mic = () => document.querySelector<HTMLElement>('[data-testid="dictation-toggle"]')!;
const sideMic = () => document.querySelector<HTMLElement>('[data-testid="side-dictation-toggle"]')!;
const field = () => document.querySelector<HTMLElement>('#main textarea')!;
const setup = () => notice()?.querySelector<HTMLElement>('[data-testid="dictation-notice-settings"]');
const dismiss = () => notice()?.querySelector<HTMLElement>('[data-testid="dictation-notice-dismiss"]');

async function fixture(options: { engine?: "custom" | null; denyMic?: boolean; side?: "panel" | "popover";
	openMic?: () => Promise<unknown>; wrap?: (composer: ReactNode) => ReactNode } = {}) {
	const engine = options.engine === undefined ? "custom" : options.engine;
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const state = { scrolledToDictation: false };
	let controller!: InteractionLayersController;
	let setAway: ((next: boolean) => void) | undefined;
	let setCovered: ((next: boolean) => void) | undefined;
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
	const oldScroll = prototype.scrollIntoView;
	prototype.scrollIntoView = function () {
		if (this.getAttribute("data-testid") === "group-dictation") state.scrolledToDictation = true;
	};
	restore = () => {
		restoreModal();
		prototype.scrollIntoView = oldScroll;
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	function Harness() {
		controller = useInteractionLayers();
		const [away, changeAway] = useState(false);
		const [covered, cover] = useState(false);
		setAway = changeAway;
		setCovered = cover;
		const core = useDictation({ append: () => {} });
		const main = core.destinationId === "main";
		const shown: Dictation = { ...core, phase: main ? core.phase : "idle", active: main && core.active,
			error: main ? core.error : null, setupRow: main ? core.setupRow : null };
		return <>
			<div id="main" data-dictation-scope="" hidden={away}>
				<DictationNotice {...shown} /><textarea aria-label="Draft" /><DictationBar dictation={shown} />
			</div>
			{options.side && <div id="side" hidden={away}><SideThreadBody
				state={{ threadId: "t", segmentId: "s", messages: [], answering: false, streamText: "", mode: options.side, anchor: { kind: "composer" }, restored: false }}
				draft="" onDraftChange={() => {}} onAsk={async () => true} onStop={() => {}} onExpand={() => {}} onFloat={() => {}} onClose={() => {}}
				dictation={{ phase: "idle", active: false, blocked: false, error: main ? null : core.error, setupRow: main ? null : core.setupRow,
					levelRef: core.levelRef, clearError: core.clearError, toggle: () => core.toggleFor({ id: "side:t", append: () => {} }),
					finish: async () => {} }} /></div>}
			{covered && <HostDialog open aria-label="Foreground dialog" onClose={() => {}}><input aria-label="Foreground field" /></HostDialog>}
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
		cover: async (next: boolean) => { await act(async () => { setCovered?.(next); }); },
		async tab(target: HTMLElement) {
			let claimed = false;
			await act(async () => controller.captureKeyDown({ key: "Tab", target, preventDefault() {},
				stopImmediatePropagation() { claimed = true; } } as unknown as KeyboardEvent));
			return claimed;
		},
		settle };
}

async function click(element: HTMLElement) {
	await act(async () => { element.click(); });
}

// KeyboardShortcuts dispatches this event for Mod+D. Browser coverage sends
// the physical key and activates the focused buttons with native Enter.
async function shortcut() {
	await act(async () => { window.dispatchEvent(new window.CustomEvent("lh:kbd-toggle-dictation")); });
}

test("a mic denial reports inside the initiating composer with no settings action", async () => {
	const f = await fixture({ denyMic: true });
	await click(mic());
	await f.settle();
	assert.match(notice(document.querySelector('#main')!)?.textContent ?? "", /Microphone permission denied/);
	assert.equal(setup(), null);
	assert.equal(document.querySelector('[role="dialog"]'), null);
	assert.ok(mic().getAttribute("aria-label")?.startsWith("Dictation failed: "));
});

test("a shortcut failure does not move focus; Tab reaches Dismiss and dismissal returns to the draft", async () => {
	const f = await fixture({ denyMic: true });
	field().focus();
	await shortcut();
	await f.settle();
	assert.ok(notice(), "the shortcut reaches the same error state");
	assert.equal(document.activeElement, field());
	assert.equal(await f.tab(field()), true);
	assert.equal(document.activeElement, dismiss());
	await click(dismiss()!);
	assert.equal(notice(), null);
	assert.equal(document.activeElement, field());
	assert.equal(await f.tab(field()), false, "ordinary field cycling resumes");
	assert.equal(mic().getAttribute("aria-label"), "Dictate");
});

test("missing setup offers a single keyboard-reachable deep link without opening a modal itself", async () => {
	const f = await fixture({ engine: null });
	field().focus();
	await shortcut();
	await f.settle();
	assert.match(notice()?.textContent ?? "", /Choose a dictation engine/);
	assert.equal(document.querySelectorAll('[role="alert"]').length, 1);
	assert.equal(document.querySelector('[role="dialog"]'), null);
	assert.equal(await f.tab(field()), true);
	assert.equal(document.activeElement, setup());
	assert.equal(await f.tab(setup()!), true);
	assert.equal(document.activeElement, dismiss());
	assert.equal(await f.tab(dismiss()!), true);
	assert.equal(document.activeElement, field());
	assert.equal(await f.tab(field()), false);
	assert.equal(await f.tab(field()), true);
	await click(setup()!);
	await f.settle();
	assert.ok(document.querySelector('[data-testid="settings-dialog"]'));
	assert.equal(f.state.scrolledToDictation, true);
	assert.equal(notice(), null);
});

test("after a setup failure Mod+D still retries and clicking the mic still opens settings", async () => {
	const f = await fixture({ engine: null });
	await click(mic());
	await f.settle();
	await shortcut();
	await f.settle();
	assert.ok(setup());
	assert.equal(document.querySelector('[role="dialog"]'), null);
	await click(mic());
	await f.settle();
	assert.equal(f.state.scrolledToDictation, true);
	assert.equal(notice(), null);
});

test("a hidden or covered composer cannot claim Tab for its retained notice", async () => {
	const f = await fixture({ denyMic: true });
	await click(mic());
	await f.settle();
	await f.setAway(true);
	assert.ok(notice()?.closest('[hidden]'));
	assert.equal(await f.tab(field()), false);
	await f.setAway(false);
	await f.cover(true);
	assert.equal(await f.tab(field()), false);
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Foreground field");
	await f.cover(false);
	field().focus();
	assert.equal(await f.tab(field()), true);
	assert.equal(document.activeElement, dismiss());
});

for (const mode of ["panel", "popover"] as const) test(`a ${mode} side thread owns its setup notice and its keyboard actions`, async () => {
	const f = await fixture({ engine: null, side: mode });
	await click(sideMic());
	await f.settle();
	assert.equal(document.querySelectorAll('[data-testid="dictation-error-notice"]').length, 1);
	assert.match(notice(document.querySelector('#side')!)?.textContent ?? "", /Choose a dictation engine/);
	assert.equal(document.querySelector('[role="dialog"]'), null);
	field().focus();
	assert.equal(await f.tab(field()), false, "main cannot enter a side notice");
	sideMic().focus();
	assert.equal(await f.tab(sideMic()), true);
	assert.equal(document.activeElement, setup());
	await click(setup()!);
	await f.settle();
	assert.equal(f.state.scrolledToDictation, true);
	assert.equal(notice(), null);
});

test("standalone plugin dictation keeps its notice inside the invoking dialog", async () => {
	const f = await fixture({ denyMic: true, wrap: composer => <>{composer}<HostDialog open onClose={() => {}}>
		<div id="plugin"><PluginDictation onTranscript={() => {}} /></div>
	</HostDialog></> });
	const plugin = document.querySelector('#plugin')!;
	await click(plugin.querySelector<HTMLElement>('[data-testid="dictation-toggle"]')!);
	await f.settle();
	assert.match(notice(plugin)?.textContent ?? "", /Microphone permission denied/);
	assert.ok(notice(plugin)?.closest('[role="dialog"]'));
	assert.equal(notice(plugin)?.closest('[data-interaction-popup-host]'), null);
});

test("a recording elsewhere reports on the mic that was pressed, not the last one used", async () => {
	let hold = false;
	function OtherMic() {
		const other = useDictation({ append: () => {}, destination: "explicit" });
		return <button type="button" id="other" onClick={other.toggle}>Other</button>;
	}
	const f = await fixture({ side: "panel", wrap: composer => <>{composer}<OtherMic /></>,
		openMic: () => hold ? new Promise(() => {}) : Promise.reject(new DOMException("denied", "NotAllowedError")) });
	await click(sideMic());
	await f.settle();
	assert.match(notice(document.querySelector('#side')!)?.textContent ?? "", /Microphone permission denied/);
	assert.equal(notice(document.querySelector('#main')!), null, "the first failure belongs to the side thread");
	hold = true;
	await click(document.querySelector<HTMLElement>("#other")!);
	await f.settle();
	await click(mic());
	await f.settle();
	assert.match(notice()?.textContent ?? "", /Dictation is active elsewhere/);
	assert.equal(document.querySelector('[data-testid="side-thread"] [role="alert"]'), null);
});
