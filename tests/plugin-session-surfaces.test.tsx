import React, { act, useEffect, useRef, useState } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot } from "react-dom/client";
import { createPortal } from "react-dom";
import { InteractionLayersProvider, useInteractionLayer, useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";
import { SurfaceRegion, usePageSurfaceBoundary, useSurfaceChromeStyle } from "../components/plugin-surfaces.tsx";
import { findCurrentSurfaceBoundary, findSurfaceBoundary } from "../components/plugin-surface-targets.ts";
import { isInteractionScopeEligible } from "../components/plugin-input-focus.ts";
import { HostDialog } from "../components/host-dialog.tsx";
import { SideThreadBody, SideThreadPanel, SideThreadPopover, type SideThreadHandlers } from "../components/side-thread.tsx";
import { RightPanelRegion, RightPanelRevealButton } from "../components/right-panel.tsx";
import { panelChromeMinimum, panelMinimumFrame, panelWidth, fitRightPanelTabs } from "../components/right-panel-state.ts";
import { capturePluginQuestionKey, ownPluginQuestionKeys } from "../components/plugin-question-keys.ts";
import { installModalDom } from "./modal-dom.ts";
import type { PluginSidePanelProps, PluginSurfaceProps, PluginSurfaceTarget, PluginUi, PluginUiContent, PluginWidgetHandle } from "../src/core/plugin-ui.ts";

// Popper/Presence choose their browser layout effect at import time.
const bootstrap = parseHTML("<!doctype html><html><body></body></html>");
Object.defineProperty(bootstrap.document, "compatMode", { value: "CSS1Compat" });
const bootstrapGlobals = new Map(["window", "document"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
Object.assign(globalThis, { window: bootstrap.window, document: bootstrap.document });
const { createPluginUiStore, PluginUiHost } = await import("../components/plugin-ui-host.tsx");
const { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } = await import("../components/ui/tooltip.tsx");
const { PlanPopup } = await import("../components/plan-block.tsx");
for (const [key, descriptor] of bootstrapGlobals) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }

type Handle = PluginWidgetHandle<PluginSurfaceProps>;
interface ViewOptions { active?: boolean; viewKey?: string; nativeView?: boolean; nativePlan?: boolean; settings?: boolean; retainedHidden?: boolean; helper?: string; dockedHelper?: boolean; tooltipContainer?: HTMLElement; dictation?: SideThreadHandlers["dictation"] }
interface Fixture {
	ui: PluginUi;
	store: ReturnType<typeof createPluginUiStore>;
	lifetime: AbortController;
	controller: InteractionLayersController;
	target(): PluginSurfaceTarget;
	render(options: ViewOptions): Promise<void>;
	open(title: string, content?: PluginUiContent, ui?: PluginUi): Promise<Handle>;
	openCurrent(title: string, content?: PluginUiContent, ui?: PluginUi): Promise<Handle>;
	escape(target?: HTMLElement): Promise<void>;
	readonly helperCloses: number;
}
function NativeFocus() {
	const root = useRef<HTMLDivElement>(null);
	const layer = useInteractionLayer({ kind: "view", enabled: true, rootRef: root, onClose: () => "blocked" });
	return <div ref={root} data-native-view="" className="pointer-events-auto absolute inset-0" style={{ zIndex: 100 + layer.order }}><h2 tabIndex={-1}>Native focus</h2><input aria-label="Native focus field" /></div>;
}
function DirectViewMount({ ui, mount }: { ui: PluginUi; mount(ui: PluginUi): void }) {
	useEffect(() => { mount(ui); }, [ui, mount]);
	return <div data-direct-view-mount="" />;
}
async function withFixture(run: (fixture: Fixture) => Promise<void>, onMount?: (ui: PluginUi) => void, strict = false) {
	const dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
	const globals = { window: dom.window, self: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element, Node: dom.window.Node, HTMLInputElement: dom.window.HTMLInputElement,
		HTMLTextAreaElement: dom.window.HTMLTextAreaElement, SVGElement: dom.window.SVGElement, ShadowRoot: dom.window.ShadowRoot,
		ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, IS_REACT_ACT_ENVIRONMENT: true,
		// React reads it for a key pressed in a focused text field.
		getSelection: () => ({ anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0 }) };
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	const restoreModalDom = installModalDom(dom);
	const store = createPluginUiStore(), lifetime = new AbortController();
	const ui = store.createUi({ signal: lifetime.signal });
	const root = createRoot(document.querySelector("#root")!);
	let token: PluginSurfaceTarget | undefined;
	let controller!: InteractionLayersController;
	let helperCloses = 0;
	let state: Required<Omit<ViewOptions, "tooltipContainer" | "dictation">> & Pick<ViewOptions, "tooltipContainer" | "dictation"> = { active: true, viewKey: "session-a", nativeView: false, nativePlan: false, settings: false, retainedHidden: false, helper: "", dockedHelper: false };
	function Boundary() {
		controller = useInteractionLayers();
		const body = useRef<HTMLDivElement>(null);
		const frame = useRef<HTMLElement>(null);
		const panel = useRef<HTMLElement>(null);
		const [planClosed, setPlanClosed] = useState(false);
		token = usePageSurfaceBoundary({ active: state.active, viewKey: state.viewKey, bodyRef: body, frameRef: frame, panelRef: panel });
		const chromeStyle = useSurfaceChromeStyle(token);
		return <><button data-chrome="">Top bar</button><aside>Sidebar</aside>
			<main ref={frame} data-page-frame="" data-host-main="" style={{ isolation: "isolate" }}><div><RightPanelRevealButton target={token} /><div ref={body} data-page-main-body="" data-session-body="" className="relative flex min-h-0 flex-1">
				<div data-native-body=""><h2 tabIndex={-1}>Session</h2><input data-native-input="" /><button>Native Submit</button></div>
				{onMount && <DirectViewMount ui={ui} mount={onMount} />}
				{state.helper && <SideThreadPopover state={{ threadId: state.helper, segmentId: "segment", messages: [], answering: false, streamText: "", mode: "popover", anchor: { kind: "element", element: document.body } }} chatId="fixture"
					draft="Retained helper draft"
					onAsk={async () => true} onStop={() => {}} onExpand={() => {}} onFloat={() => {}} onClose={() => { helperCloses++; }} />}
				<SurfaceRegion target={token}>{state.nativeView && <NativeFocus />}{state.nativePlan && !planClosed && <PlanPopup messages={[]} onClose={() => setPlanClosed(true)} />}</SurfaceRegion>
			</div><div data-floating-chrome="" style={chromeStyle}>Floating page chrome</div></div>
				<RightPanelRegion regionRef={panel} onNativeClose={() => { helperCloses++; }} onNativeFloat={() => {}} native={state.dockedHelper && <SideThreadPanel><SideThreadBody
					state={{ threadId: "helper", segmentId: "segment", messages: [], answering: false, streamText: "", mode: "panel", anchor: { kind: "element", element: document.body } }}
					draft="Docked draft" dictation={state.dictation} onAsk={async () => true} onStop={() => {}} onExpand={() => {}} onFloat={() => {}} onClose={() => { helperCloses++; }} /></SideThreadPanel>} />
			</main>
			{state.tooltipContainer && createPortal(<TooltipProvider><Tooltip open><TooltipTrigger>Owned hint trigger</TooltipTrigger><TooltipContent>Owned passive hint</TooltipContent></Tooltip></TooltipProvider>, state.tooltipContainer)}
			<HostDialog open={state.settings} onClose={() => "blocked"} aria-label="Global Settings"><h2>Settings</h2><input data-settings-input="" /></HostDialog>
		</>;
	}
	const fixture: Fixture = {
		ui, store, lifetime, get controller() { return controller; }, get helperCloses() { return helperCloses; },
		target() { assert.ok(token); return token; },
		async render(options) {
			state = { ...state, ...options };
			const Mode = strict ? React.StrictMode : React.Fragment;
			await act(async () => root.render(<Mode><InteractionLayersProvider><React.Activity mode={state.retainedHidden ? "hidden" : "visible"}><Boundary /></React.Activity><PluginUiHost store={store} /></InteractionLayersProvider></Mode>));
		},
		async open(title, content = document.createElement("div"), owner = ui) {
			let handle!: Handle;
			await act(async () => { handle = owner.openSurface(fixture.target(), { title, content }, { signal: new AbortController().signal }); });
			return handle;
		},
		async openCurrent(title, content = document.createElement("div"), owner = ui) {
			let handle!: Handle;
			await act(async () => { handle = owner.openSurface({ title, content }, { signal: new AbortController().signal }); });
			return handle;
		},
		async escape(target) {
			const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.assign(event, { key: "Escape" });
			await act(async () => { controller.captureKeyDown(event as KeyboardEvent); (target ?? document).dispatchEvent(event); });
		},
	};
	try { await fixture.render({}); await run(fixture); }
	finally {
		await act(async () => { lifetime.abort(); root.unmount(); });
		await new Promise(resolve => setTimeout(resolve, 5));
		restoreModalDom();
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	}
}
it("the floating helper follows the session body below the controls and beside the right panel", async () => withFixture(async f => {
	const body = document.querySelector<HTMLElement>("[data-page-main-body]")!;
	body.getBoundingClientRect = () => ({ top: 60, right: 928, width: 640 }) as DOMRect;
	await f.render({ helper: "helper" });
	const helper = body.querySelector<HTMLElement>("[data-testid='side-thread-popover']")!;
	assert.equal(helper.style.top, "68px");
	assert.equal(helper.style.left, "504px", "clears a 352px split panel in a 1280px window");
	body.getBoundingClientRect = () => ({ top: 100, right: 1280, width: 992 }) as DOMRect;
	await act(async () => {
		window.dispatchEvent(new window.Event("resize"));
		await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()));
	});
	assert.equal(helper.style.top, "108px", "clears the Find row");
	assert.equal(helper.style.left, "856px");
}));

it("retains a manually resized window when switching side conversations", async () => withFixture(async f => {
	await f.render({ helper: "first" });
	const helper = document.querySelector<HTMLElement>("[data-testid='side-thread-popover']")!;
	helper.getBoundingClientRect = () => ({ top: 68, left: 856, width: 416, height: 180 }) as DOMRect;
	const handle = helper.querySelector<HTMLElement>("[data-testid='side-thread-resize-sw']")!;
	handle.setPointerCapture = () => {};
	const pointer = (type: string, clientX: number, clientY: number) => handle.dispatchEvent(
		Object.assign(new window.Event(type, { bubbles: true }), { button: 0, pointerId: 1, clientX, clientY }));
	await act(async () => { pointer("pointerdown", 856, 248); pointer("pointermove", 800, 308); pointer("pointerup", 800, 308); });
	await f.render({ helper: "second" });
	await act(async () => {
		window.dispatchEvent(new window.Event("resize"));
		await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()));
	});
	assert.equal(helper.isConnected, true);
	assert.equal(helper.style.left, "800px");
	assert.equal(helper.style.width, "472px");
	assert.equal(helper.style.height, "240px");
}));

it("an already-open floating helper is native session content: covered and inactive, then restored without losing its draft", async () => withFixture(async f => {
	await f.render({ helper: "helper" });
	const boundary = findSurfaceBoundary(f.target())!;
	const helper = document.querySelector<HTMLElement>("[data-testid='side-thread-popover']")!;
	const input = helper.querySelector<HTMLTextAreaElement>("textarea")!;
	assert.equal(helper.parentElement === boundary.body, true, "fixed geometry does not escape native-body coverage via a body portal");
	assert.equal(f.controller.getSnapshot().length, 0, "the companion is not a popup that blocks its main composer");
	assert.equal(isInteractionScopeEligible(input, f.controller), true);
	assert.equal(isInteractionScopeEligible(document.querySelector("[data-native-input]"), f.controller), true);
	const handle = await f.open("Cover the native session", inputContent("Plugin input"));
	assert.equal(helper.hasAttribute("inert"), true);
	assert.equal(helper.getAttribute("aria-hidden"), "true");
	assert.equal(isInteractionScopeEligible(input, f.controller), false);
	assert.equal(input.value, "Retained helper draft");
	await f.escape(input);
	assert.equal(f.helperCloses, 0, "even a queued key targeting the covered field cannot close the helper");
	assert.equal(helper.hasAttribute("inert"), false);
	assert.equal(helper.hasAttribute("aria-hidden"), false);
	assert.equal(isInteractionScopeEligible(input, f.controller), true);
	assert.equal(document.querySelector("[data-testid='side-thread-popover']") === helper, true);
	assert.equal(input.value, "Retained helper draft");
	handle.dispose();
}));

const inputContent = (label: string): PluginUiContent => container => {
	const input = document.createElement("input"); input.setAttribute("aria-label", label); container.append(input);
};
it("a floating plugin window uses the exact page and latest close callback without covering the page", async () => withFixture(async f => {
	const opener = document.querySelector<HTMLElement>("[data-chrome]")!;
	opener.focus();
	let mounts = 0, cleanups = 0, notices = 0, mountSignal: AbortSignal | undefined;
	const content: PluginUiContent = (container, signal) => {
		mounts++; mountSignal = signal;
		const field = document.createElement("textarea"); field.setAttribute("aria-label", "Float draft"); container.append(field);
		return () => { cleanups++; };
	};
	const caller = new AbortController();
	let widget!: ReturnType<PluginUi["openFloatingWindow"]>;
	await act(async () => { widget = f.ui.openFloatingWindow({ title: "Floating note", content, onClose: () => { throw Error("Stale onClose"); } }, { signal: caller.signal }); });
	const floating = document.querySelector<HTMLElement>("[data-testid='plugin-floating-window']")!;
	const field = floating.querySelector("textarea")!;
	assert.equal(floating.getAttribute("aria-label"), "Floating note");
	assert.match(floating.textContent ?? "", /Floating note/);
	assert.equal(mounts, 1);
	assert.equal(document.activeElement, field);
	assert.equal(document.querySelector("[data-native-body]")!.hasAttribute("inert"), false);
	assert.equal(floating.querySelectorAll("[data-floating-resize]").length, 8);
	await act(async () => widget.update({ title: "Edited caption", onClose: () => { notices++; } }));
	assert.equal(floating.getAttribute("aria-label"), "Edited caption");
	assert.equal(floating.querySelector("textarea"), field);
	await f.escape(field);
	assert.equal(floating.isConnected, false);
	assert.equal(notices, 1); assert.equal(cleanups, 1); assert.equal(mountSignal?.aborted, true);
	assert.equal(document.activeElement, opener);
	const expired = f.target();
	await f.render({ viewKey: "next-page" });
	assert.throws(() => f.ui.openFloatingWindow(expired, { title: "Stale", content }, { signal: caller.signal }), /Surface target is no longer active/);
	caller.abort();
	assert.doesNotThrow(() => f.ui.openFloatingWindow(expired, { title: "", content }, { signal: caller.signal }));
	assert.equal(mounts, 1);
}));

it("a floating window's content replacement and plugin/page expiry clean up without dismissal", async () => withFixture(async f => {
	const activation = new AbortController();
	const owner = f.store.createUi({ signal: activation.signal });
	const caller = new AbortController();
	const signalByContent: AbortSignal[] = [];
	let cleanups = 0, closed = 0;
	const content = (): PluginUiContent => (root, signal) => {
		signalByContent.push(signal); root.append(document.createElement("textarea"));
		return () => { cleanups++; };
	};
	let handle!: ReturnType<PluginUi["openFloatingWindow"]>;
	await act(async () => { handle = owner.openFloatingWindow(f.target(), { title: "First", content: content(), onClose() { closed++; } }, { signal: caller.signal }); });
	await act(async () => handle.update({ content: content() }));
	assert.equal(signalByContent[0]?.aborted, true);
	assert.equal(signalByContent[1]?.aborted, false);
	assert.equal(cleanups, 1);
	await act(async () => activation.abort());
	assert.equal(signalByContent[1]?.aborted, true);
	assert.equal(cleanups, 2);
	assert.equal(document.querySelector("[data-plugin-floating-window]"), null);
	await act(async () => { f.ui.openFloatingWindow({ title: "Second", content: content(), onClose() { closed++; } }, { signal: caller.signal }); });
	await f.render({ retainedHidden: true });
	await f.render({ retainedHidden: false });
	assert.equal(signalByContent[2]?.aborted, true);
	assert.equal(cleanups, 3);
	assert.equal(closed, 0);
	assert.equal(document.querySelector("[data-plugin-floating-window]"), null);
}));

it("a side question opened from a surface stays in front of it, keeps it active and leaves with its content", async () => withFixture(async f => {
	let anchor!: HTMLElement;
	let icon!: HTMLButtonElement;
	const review = await f.open("Review", container => { anchor = document.createElement("div"); icon = document.createElement("button"); anchor.append(icon); container.append(anchor); });
	const asked: string[] = [], drafts: string[] = [];
	let closed = 0, actions = 0, retried = 0;
	const props = { messages: [] as { role: "user" | "assistant"; text: string }[], draft: "Why?", onDraftChange: (text: string) => { drafts.push(text); }, onAsk: (question: string) => { asked.push(question); return true; },
		onRetry: () => { retried++; }, onStop() {}, actions: [{ key: "save", label: "Save it", onSelect: () => { actions++; } }], onClose: () => { closed++; } };
	const caller = new AbortController();
	let handle!: ReturnType<PluginUi["openSideQuestion"]>;
	const open = () => act(async () => { icon.focus(); handle = f.ui.openSideQuestion(anchor, props, { signal: caller.signal }); });
	const box = () => document.querySelector<HTMLElement>("[data-testid='plugin-floating-window']");
	document.querySelector<HTMLElement>("[data-page-main-body]")!.getBoundingClientRect = () => ({ top: 60, right: 928, width: 640 }) as DOMRect;
	surface("Review").querySelector<HTMLElement>("[data-page-surface-corner-close]")!.getBoundingClientRect = () => ({ bottom: 92 }) as DOMRect;
	await open();
	assert.deepEqual([box()!.style.left, box()!.style.top], ["504px", "100px"], "top right, below the surface's close button and beside the right panel");
	assert.ok(box()!.closest("[data-session-surface-mounts]"), "it shares the surface's stack, not the covered body");
	assert.equal(box()!.closest("[inert]"), null);
	assert.equal(surface("Review").hasAttribute("inert"), false, "the surface below stays usable");
	assert.equal(document.querySelector("[data-native-body]")!.hasAttribute("inert"), true);
	const field = box()!.querySelector<HTMLTextAreaElement>("[data-testid='side-thread-input']")!;
	assert.equal(document.activeElement, field);
	await act(async () => { box()!.querySelector<HTMLElement>("[aria-label='Send side question']")!.click(); });
	assert.deepEqual(asked, ["Why?"]); assert.deepEqual(drafts, [""]);
	await act(async () => handle.update({ messages: [{ role: "user", text: "Why?" }], error: "Provider down" }));
	const buttons = [...box()!.querySelectorAll<HTMLElement>("button")];
	await act(async () => { buttons.find(button => button.textContent === "Retry answer")!.click(); });
	await act(async () => { buttons.find(button => button.textContent === "Save it")!.click(); });
	assert.equal(retried, 1); assert.deepEqual(asked, ["Why?"], "Retry is its own callback"); assert.equal(actions, 1);
	await act(async () => handle.update({ actions: [{ key: "save", label: "Saving…", disabled: true, onSelect: () => { actions++; } }, { key: "discard", label: "Discard", onSelect() {} }] }));
	const saving = [...box()!.querySelectorAll("button")].find(button => button.textContent === "Saving…")!;
	await act(async () => { saving.click(); });
	assert.equal(saving.getAttribute("aria-disabled"), "true"); assert.equal(saving.disabled, false, "a disabled native button would lose focus"); assert.equal(actions, 1);
	assert.deepEqual([...box()!.querySelectorAll("button")].map(button => button.textContent).filter(label => label === "Saving…" || label === "Discard"), ["Saving…", "Discard"]);
	assert.throws(() => handle.update({ actions: [{ key: "save", label: " ", onSelect() {} }] }), /nonblank label/);
	assert.throws(() => handle.update({ actions: ["a", "a"].map(key => ({ key, label: key, onSelect() {} })) }), /keys must be unique/);

	field.focus();
	let dialog!: { dispose(): void };
	await act(async () => { dialog = f.ui.openDialog({ title: "Compare", content(root) { root.append(document.createElement("input")); } }, { signal: caller.signal }); });
	assert.notEqual(document.activeElement, field);
	await act(async () => { dialog.dispose(); await new Promise(resolve => setTimeout(resolve, 10)); });
	assert.equal(document.activeElement, field, "a dialog returns focus to the window that opened it");

	const newer = await f.open("Newer cover");
	assert.ok(box()!.closest("[inert]"), "a later cover still wins");
	await act(async () => newer.dispose());
	assert.equal(box()!.closest("[inert]"), null);
	box()!.querySelector<HTMLElement>("[data-testid='side-thread-input']")!.focus();
	await act(async () => { box()!.querySelector<HTMLElement>("[aria-label='Close side conversation']")!.click(); });
	assert.equal(box(), null); assert.equal(closed, 1); assert.ok(surface("Review"));
	assert.equal(document.activeElement, icon, "focus returns to the control inside the anchor");
	await open();
	await act(async () => review.dispose());
	assert.equal(box(), null); assert.equal(closed, 1, "losing its owner is not a user close");
}));

const sideBox = () => document.querySelector<HTMLElement>("[data-testid='plugin-floating-window']");
const sideField = () => sideBox()!.querySelector<HTMLTextAreaElement>("[data-testid='side-thread-input']");
const sideButton = (label: string) => [...sideBox()!.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === label || button.getAttribute("aria-label") === label);
const sideProps = { messages: [] as { role: "user" | "assistant"; text: string }[], draft: "", onDraftChange() {}, onAsk: () => true, onStop() {} };
const pressTab = (target: Element) => act(async () => {
	const event = new window.Event("keydown", { bubbles: true, cancelable: true });
	target.dispatchEvent(Object.assign(event, { key: "Tab" }));
});
/** A surface holding a wrapper with one button, as a plugin's mountButton slot. */
async function sideSource(f: Fixture, dockable = false) {
	const slot = document.createElement("div"), button = document.createElement("button"), caller = new AbortController();
	slot.append(button);
	await act(async () => { f.ui.openSurface({ title: "Review", content(root) { root.append(document.createElement("input"), slot); } }, { signal: caller.signal, dockable }); });
	return { slot, button, caller };
}

it("a side question's title, Retry answer and read-only view follow its props", async () => withFixture(async f => {
	const { slot, caller } = await sideSource(f);
	let handle!: ReturnType<PluginUi["openSideQuestion"]>;
	await act(async () => { handle = f.ui.openSideQuestion(slot, { ...sideProps, messages: [{ role: "user", text: "Why?" }] }, { signal: caller.signal }); });
	const name = () => sideBox()!.getAttribute("aria-label");
	const caption = () => sideBox()!.querySelector("[data-testid='side-thread-header']")!.textContent;
	assert.equal(name(), "Side question"); assert.equal(caption(), "Side question");
	assert.equal(sideButton("Retry answer"), undefined, "no Retry without onRetry");
	await act(async () => handle.update({ title: "Ser and estar", onRetry() {} }));
	assert.equal(name(), "Ser and estar");
	assert.equal(caption(), "Ser and estar");
	assert.ok(sideButton("Retry answer"));
	await act(async () => handle.update({ title: undefined, readOnlyReason: "This card was deleted.", actions: [{ key: "open", label: "Open card", onSelect() {} }] }));
	assert.equal(name(), "Side question");
	assert.ok(sideBox()!.textContent!.includes("This card was deleted."));
	assert.ok(sideBox()!.textContent!.includes("Why?"));
	for (const label of ["Retry answer", "Send side question", "Start side dictation"]) assert.equal(sideButton(label), undefined, label);
	assert.equal(sideField(), null); assert.ok(sideButton("Open card"));
	assert.throws(() => handle.update({ title: " " }), /title must be nonblank/);
	assert.throws(() => handle.update({ readOnlyReason: " " }), /readOnlyReason must be nonblank/);
	await act(async () => handle.dispose());
	await act(async () => { handle = f.ui.openSideQuestion(slot, { ...sideProps, readOnlyReason: "This card was deleted." }, { signal: caller.signal }); });
	assert.equal(document.activeElement, sideBox()!.querySelector("[data-side-scroll]"), "a read-only window takes focus on its messages");
	await f.escape(document.activeElement as HTMLElement);
	assert.equal(sideBox(), null); assert.ok(surface("Review"), "one Escape closes only the question");
}));

it("an update that removes the focused control keeps focus in the side question", async () => withFixture(async f => {
	const { slot, caller } = await sideSource(f);
	let handle!: ReturnType<PluginUi["openSideQuestion"]>;
	await act(async () => { handle = f.ui.openSideQuestion(slot, { ...sideProps, messages: [{ role: "user", text: "Why?" }], onRetry() {},
		actions: [{ key: "a", label: "Save", onSelect() {} }] }, { signal: caller.signal }); });
	const messages = () => sideBox()!.querySelector("[data-side-scroll]");
	sideButton("Retry answer")!.focus();
	await act(async () => handle.update({ answering: true }));
	assert.equal(document.activeElement, sideField(), "Retry leaves while answering");
	await act(async () => handle.update({ readOnlyReason: "Deleted." }));
	assert.equal(document.activeElement, messages());
	await act(async () => handle.update({ answering: false, readOnlyReason: undefined }));
	const save = sideButton("Save")!, page = surface("Review").querySelector("input")!;
	for (const control of [save, page]) {
		control.focus();
		await act(async () => handle.update({ readOnlyReason: "Deleted." }));
		assert.equal(document.activeElement, control, "a surviving or outside control keeps focus");
		await act(async () => handle.update({ readOnlyReason: undefined }));
	}
}));

it("closing a side question returns focus to the button in its slot, or else to the surface", async () => withFixture(async f => {
	const { slot, button, caller } = await sideSource(f);
	const open = () => act(async () => { f.ui.openSideQuestion(slot, sideProps, { signal: caller.signal }); });
	await open();
	assert.equal(document.activeElement, sideField());
	await act(async () => { sideButton("Close side conversation")!.click(); });
	assert.equal(document.activeElement, button, "Safari doesn't focus a clicked button");
	await open();
	button.disabled = true;
	await f.escape(sideField()!);
	assert.equal(sideBox(), null);
	assert.ok(surface("Review").contains(document.activeElement), "the surface keeps its keys");
	button.disabled = false;
	await open();
	document.body.focus();
	await f.escape();
	assert.equal(sideBox(), null); assert.ok(surface("Review"));
	assert.equal(document.activeElement, button, "also when nothing had focus");
}));

it("a side question opened from a floating window stays in front and returns focus to it", async () => withFixture(async f => {
	const caller = new AbortController(), button = document.createElement("button"), input = document.createElement("input");
	await act(async () => { f.ui.openFloatingWindow({ title: "Cards", content(root) { root.append(input, button); } }, { signal: caller.signal }); });
	const close = () => act(async () => { document.querySelector<HTMLElement>("[aria-label='Close side conversation']")!.click(); });
	const open = () => act(async () => { f.ui.openSideQuestion(button, sideProps, { signal: caller.signal }); });
	await open();
	const field = document.querySelector<HTMLElement>("[data-testid='side-thread-input']")!;
	assert.equal(document.activeElement, field);
	const layer = f.controller.getSnapshot().find(layer => layer.rootRef.current?.contains(field))!;
	assert.equal(layer.rootRef.current!.style.zIndex, String(100 + layer.order), "windows at one rank paint in page order");
	await close();
	assert.equal(document.activeElement, button);
	await open();
	document.body.focus();
	await close();
	assert.equal(document.activeElement, button, "also when clicking Close dropped focus");
	await open();
	const native = document.querySelector<HTMLElement>("[data-native-input]")!;
	native.focus();
	await close();
	assert.equal(document.activeElement, native, "focus elsewhere stays there");
	await open();
	await act(async () => { f.ui.openFloatingWindow({ title: "Later", content: inputContent("Later field") }, { signal: caller.signal }); });
	const later = f.controller.getSnapshot().at(-1)!;
	assert.equal(later.rootRef.current!.style.zIndex, String(100 + later.order), "a window opened later is in front of the question");
	button.disabled = true;
	document.querySelector<HTMLElement>("[data-testid='side-thread-input']")!.focus();
	await close();
	assert.equal(document.activeElement, input, "the window that held the control keeps the keys");
}));

it("a side question closes with its control, and only opens from the current page", async () => withFixture(async f => {
	const { slot, caller } = await sideSource(f);
	let closed = 0;
	await act(async () => { f.ui.openSideQuestion(slot, { ...sideProps, onClose: () => { closed++; } }, { signal: caller.signal }); });
	await act(async () => { slot.remove(); await new Promise(resolve => setTimeout(resolve, 5)); });
	assert.equal(sideBox(), null); assert.equal(closed, 0);
	assert.ok(surface("Review").contains(document.activeElement));
	assert.throws(() => f.ui.openSideQuestion(document.querySelector<HTMLElement>("[data-chrome]")!, sideProps, { signal: caller.signal }), /on the current page/);
}));

it("a side question closes when its control moves off the page or leaves its slot", async () => withFixture(async f => {
	const { slot, button, caller } = await sideSource(f);
	const open = () => act(async () => { f.ui.openSideQuestion(slot, sideProps, { signal: caller.signal }); });
	const settle = (change: () => void) => act(async () => { change(); await new Promise(resolve => setTimeout(resolve, 5)); });
	await open();
	await settle(() => surface("Review").querySelector("input")!.before(slot));
	assert.ok(sideBox(), "moving within the page is fine");
	await settle(() => button.remove());
	assert.equal(sideBox(), null, "an empty slot has no control");
	slot.append(button);
	button.focus();
	await open();
	await settle(() => document.querySelector("aside")!.append(slot));
	assert.equal(sideBox(), null);
	assert.ok(surface("Review").contains(document.activeElement), "focus doesn't follow the button off the page");
}));

it("a side question opens nothing from a slot whose control is missing, hidden or disabled", async () => withFixture(async f => {
	const { slot, button, caller } = await sideSource(f);
	const open = () => act(async () => { f.ui.openSideQuestion(slot, sideProps, { signal: caller.signal }); });
	for (const [name, block, unblock] of [
		["disabled", () => { button.disabled = true; }, () => { button.disabled = false; }],
		["aria-disabled", () => button.setAttribute("aria-disabled", "true"), () => button.removeAttribute("aria-disabled")],
		["hidden", () => { button.hidden = true; }, () => { button.hidden = false; }],
		["missing", () => button.remove(), () => slot.append(button)],
	] as [string, () => void, () => void][]) {
		block(); await open();
		assert.equal(sideBox(), null, name);
		unblock();
	}
	await open();
	assert.ok(sideBox());
	await act(async () => { button.disabled = true; await new Promise(resolve => setTimeout(resolve, 5)); });
	assert.ok(sideBox(), "disabling it later keeps the window");
}));

for (const from of ["the page", "a floating window"]) it(`a side question opened from ${from} keeps its keys after its own dialog, until the learner goes elsewhere`, async () => withFixture(async f => {
	const caller = new AbortController(), native = document.querySelector<HTMLElement>("[data-native-body]")!;
	let anchor = native.querySelector<HTMLElement>("button")!;
	if (from !== "the page") {
		anchor = document.createElement("button");
		await act(async () => { f.ui.openFloatingWindow({ title: "Cards", content(root) { root.append(anchor); } }, { signal: caller.signal }); });
	}
	const field = () => document.querySelector<HTMLElement>("[data-testid='side-thread-input']");
	let handle!: ReturnType<PluginUi["openSideQuestion"]>, dialog!: { dispose(): void };
	const actions = [{ key: "a", label: "Save", onSelect() {} }];
	const open = () => act(async () => { handle = f.ui.openSideQuestion(anchor, { ...sideProps, actions }, { signal: caller.signal }); });
	const openDialog = () => act(async () => { dialog = f.ui.openDialog({ title: "Compare", content: inputContent("Compare field") }, { signal: caller.signal }); });
	const closeDialog = () => act(async () => { dialog.dispose(); await new Promise(resolve => setTimeout(resolve, 10)); });
	const press = (target: Element) => act(async () => { target.dispatchEvent(new window.Event("pointerdown", { bubbles: true })); });
	// The dialog's opener leaves while it is open, so closing it leaves nothing focused.
	const loseFocus = async () => {
		await act(async () => handle.update({ actions }));
		[...document.querySelectorAll<HTMLElement>("[data-side-action]")][0]!.focus();
		await openDialog();
		await act(async () => handle.update({ actions: [] }));
		await closeDialog();
		assert.equal(document.activeElement!.isConnected, false);
	};
	await open();
	assert.equal(document.activeElement, field());
	await openDialog();
	assert.notEqual(document.activeElement, field());
	await closeDialog();
	assert.equal(document.activeElement, field(), "focus returns to the question");
	await loseFocus();
	await press(native);
	await f.escape();
	assert.ok(field(), "after a click on the page, Escape is the page's");
	await press(document.querySelector("[data-testid='side-thread']")!);
	await f.escape();
	assert.equal(field(), null, "after a click in the question, Escape closes it");
	await open();
	await loseFocus();
	await f.escape();
	assert.equal(field(), null, "after its dialog, Escape closes it");
	assert.equal(document.activeElement, anchor);
}));

/** A click that focuses nothing, as on plain text. */
const clickText = (target: Element) => act(async () => { target.dispatchEvent(new window.Event("pointerdown", { bubbles: true })); document.body.focus(); });

it("with nothing focused, Escape goes to the surface or side question the learner last used", async () => withFixture(async f => {
	const buttons = [0, 1].map(() => document.createElement("button")), text = document.createElement("p"), caller = new AbortController(), closed: string[] = [];
	await act(async () => { f.ui.openSurface({ title: "Review", content(root) { root.append(text, ...buttons); } }, { signal: caller.signal }); });
	const open = (index: number, title: string) => act(async () => { f.ui.openSideQuestion(buttons[index]!, { ...sideProps, title, onClose: () => { closed.push(title); } }, { signal: caller.signal }); });
	const reply = (title: string) => document.querySelector(`[aria-label='${title}'] [data-testid='side-thread']`);
	await open(0, "First"); await open(1, "Second");
	await clickText(reply("First")!);
	await f.escape();
	assert.deepEqual(closed, ["First"], "not the window opened last");
	assert.equal(document.activeElement, buttons[0]);
	// A scrollbar takes the click but not the focus.
	const field = reply("Second")!.querySelector<HTMLElement>("[data-testid='side-thread-input']")!;
	field.focus();
	const scroller = surface("Review").querySelector<HTMLElement>("[data-plugin-surface-scroll]")!;
	for (const element of [scroller, text]) for (const [name, value] of Object.entries({ offsetWidth: 110, clientWidth: 100, offsetHeight: 100, clientHeight: 100 })) Object.defineProperty(element, name, { configurable: true, value });
	const takesFocus = (target: Element, offsetX: number) => target.dispatchEvent(Object.assign(new window.Event("mousedown", { bubbles: true, cancelable: true }), { button: 0, offsetX, offsetY: 50 }));
	assert.equal(takesFocus(scroller, 105), false, "pressing the surface's scrollbar keeps focus in the question");
	assert.equal(takesFocus(scroller, 50), true, "pressing the surface doesn't");
	assert.equal(takesFocus(text, 105), true, "nor does pressing the border of something in it");
	await act(async () => { text.dispatchEvent(new window.Event("pointerdown", { bubbles: true })); });
	await act(async () => { field.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true }), { key: "a" })); });
	document.body.focus();
	await f.escape();
	assert.deepEqual(closed, ["First", "Second"], "typing in it after scrolling the page counts");
	assert.ok(surface("Review"));
	await open(0, "Third");
	await clickText(text);
	await f.escape();
	assert.equal(surface("Review"), undefined, "after a click on the surface, Escape is the surface's");
	assert.deepEqual(closed, ["First", "Second"], "the question leaves with its surface, not as a user close");
}));

it("closing a surface opened from a side question returns to the question", async () => withFixture(async f => {
	const { slot, caller } = await sideSource(f);
	await act(async () => { f.ui.openSideQuestion(slot, { ...sideProps, actions: [{ key: "a", label: "Open card", onSelect() {} }] }, { signal: caller.signal }); });
	const action = sideButton("Open card")!;
	action.focus();
	const card = await f.open("Card", inputContent("Card field"));
	assert.equal(document.activeElement, surface("Card").querySelector("input"));
	await act(async () => card.dispose());
	assert.equal(document.activeElement, action);
	// Safari doesn't focus the clicked action.
	await clickText(action);
	await f.open("Card", inputContent("Card field"));
	await f.escape(document.activeElement as HTMLElement);
	assert.equal(surface("Card"), undefined); assert.ok(sideBox());
	await f.escape();
	assert.equal(sideBox(), null); assert.ok(surface("Review"), "the next Escape closes only the question");
	await act(async () => { f.ui.openSideQuestion(slot, sideProps, { signal: caller.signal }); });
	const review = surface("Review").querySelector("input")!;
	const gone = document.createElement("button"); review.after(gone); gone.focus();
	const other = await f.open("Other");
	gone.remove();
	await act(async () => other.dispose());
	assert.ok(surface("Review").contains(document.activeElement), "a learner who came from the surface returns there");
}));

it("a popover beside or inside a side question stays usable, and a later surface still covers it", async () => withFixture(async f => {
	const caller = new AbortController(), native = document.querySelector<HTMLElement>("[data-native-body] button")!;
	const popup = () => document.querySelector<HTMLElement>("[data-testid='plugin-popover']");
	const openPopover = (anchor: HTMLElement) => act(async () => { f.ui.openPopover(anchor, { title: "Tool", content: inputContent("Tool field") }, { signal: caller.signal }); });
	const usable = async (anchor: HTMLElement, name: string) => {
		anchor.focus();
		await openPopover(anchor);
		assert.ok(popup(), name); assert.equal(popup()!.closest("[inert]"), null, name);
		assert.equal(document.activeElement, popup()!.querySelector("input"), name);
		await openPopover(anchor);
		assert.equal(popup(), null);
	};
	await act(async () => { f.ui.openSideQuestion(native, sideProps, { signal: caller.signal }); });
	await usable(native, "on the page");
	await act(async () => { sideButton("Close side conversation")!.click(); });
	const { slot, button } = await sideSource(f);
	await act(async () => { f.ui.openSideQuestion(slot, { ...sideProps, actions: [{ key: "a", label: "Save", onSelect() {} }] }, { signal: caller.signal }); });
	await usable(sideButton("Save")!, "in the question");
	await usable(button, "on the surface below it");
	button.focus();
	await openPopover(button);
	const cover = await f.open("Cover");
	assert.equal(popup()!.hasAttribute("inert"), true);
	await act(async () => cover.dispose());
	assert.equal(popup()!.hasAttribute("inert"), false);
}));

it("closing a side question returns focus to a button in a shadow root of a floating window", async () => withFixture(async f => {
	const caller = new AbortController(), input = document.createElement("input"), host = document.createElement("div"), button = document.createElement("button");
	host.attachShadow({ mode: "open" }).append(button);
	await act(async () => { f.ui.openFloatingWindow({ title: "Cards", content(root) { root.append(input, host); } }, { signal: caller.signal }); });
	await act(async () => { f.ui.openSideQuestion(button, sideProps, { signal: caller.signal }); });
	await act(async () => { document.querySelector<HTMLElement>("[aria-label='Close side conversation']")!.click(); });
	assert.notEqual(document.activeElement, input);
	assert.ok([button, host].some(element => element === document.activeElement));
}));

it("a side question opened from the right panel takes focus above an unrelated surface", async () => withFixture(async f => {
	const { slot, button, caller } = await sideSource(f, true);
	await act(async () => { document.querySelector<HTMLElement>("[aria-label='Pin Review to right panel']")!.click(); });
	await f.open("Cover", inputContent("Cover field"));
	button.focus();
	await act(async () => { f.ui.openSideQuestion(slot, sideProps, { signal: caller.signal }); });
	assert.equal(sideField()!.closest("[inert]"), null);
	assert.equal(document.activeElement, sideField());
	await f.escape(sideField()!);
	assert.equal(sideBox(), null); assert.ok(surface("Cover"), "one Escape closes only the question");
	assert.equal(document.activeElement, button);
}));

it("a surface still covers an ordinary window opened from a side question above it", async () => withFixture(async f => {
	const { slot, caller } = await sideSource(f);
	await act(async () => { f.ui.openSideQuestion(slot, sideProps, { signal: caller.signal }); });
	const field = sideField()!;
	await act(async () => { f.ui.openFloatingWindow({ title: "Later", content: inputContent("Later field") }, { signal: caller.signal }); });
	const later = document.querySelector<HTMLElement>("[aria-label='Later field']")!;
	assert.ok(later.closest("[inert]"));
	assert.equal(field.closest("[inert]"), null);
	assert.equal(document.activeElement, field, "the covered window doesn't take focus");
}));

it("a read-only side question can still stop the answer it is showing", async () => withFixture(async f => {
	const { slot, caller } = await sideSource(f);
	let stopped = 0;
	let handle!: ReturnType<PluginUi["openSideQuestion"]>;
	await act(async () => { handle = f.ui.openSideQuestion(slot, { ...sideProps, onStop: () => { stopped++; }, onRetry() {}, messages: [{ role: "user", text: "Why?" }], answering: true }, { signal: caller.signal }); });
	sideButton("Stop side answer")!.focus();
	await act(async () => handle.update({ readOnlyReason: "Deleted." }));
	assert.equal(document.activeElement, sideButton("Stop side answer"), "Stop keeps focus");
	assert.equal(sideField(), null);
	for (const label of ["Send side question", "Start side dictation", "Retry answer"]) assert.equal(sideButton(label), undefined, label);
	await act(async () => { sideButton("Stop side answer")!.click(); });
	assert.equal(stopped, 1);
	await act(async () => handle.update({ answering: false }));
	assert.equal(sideButton("Stop side answer"), undefined); assert.equal(sideButton("Send side question"), undefined);
	assert.equal(document.activeElement, sideBox()!.querySelector("[data-side-scroll]"));
}));

it("plain Tab walks a side question's buttons and returns to the input", async () => withFixture(async f => {
	const { slot, caller } = await sideSource(f);
	let handle!: ReturnType<PluginUi["openSideQuestion"]>;
	await act(async () => { handle = f.ui.openSideQuestion(slot, { ...sideProps, messages: [{ role: "user", text: "Why?" }], onRetry() {},
		actions: [{ key: "a", label: "Save", onSelect() {} }, { key: "b", label: "Busy", disabled: true, onSelect() {} }, { key: "c", label: "Discard", onSelect() {} }] }, { signal: caller.signal }); });
	for (const label of ["Retry answer", "Save", "Discard"]) {
		await pressTab(document.activeElement!);
		assert.equal(document.activeElement, sideButton(label), label);
	}
	await pressTab(document.activeElement!);
	assert.equal(document.activeElement, sideField());
	sideButton("Close side conversation")!.focus();
	await pressTab(document.activeElement!);
	assert.equal(document.activeElement, sideField(), "from elsewhere it enters the input");
	await act(async () => handle.update({ answering: true }));
	await pressTab(document.activeElement!);
	assert.equal(document.activeElement, sideButton("Stop side answer"), "Stop follows the input");
	await pressTab(document.activeElement!);
	assert.equal(document.activeElement, sideButton("Save"));
}));

it("pinning a side question keeps the focused button, draft and conversation", async () => withFixture(async f => {
	const { slot, caller } = await sideSource(f);
	let closed = 0;
	let handle!: ReturnType<PluginUi["openSideQuestion"]>;
	await act(async () => { handle = f.ui.openSideQuestion(slot, { ...sideProps, title: "Ser", draft: "Draft", actions: [{ key: "a", label: "Save", onSelect() {} }], onClose: () => { closed++; } }, { signal: caller.signal, dockable: true }); });
	const field = sideField(), save = sideButton("Save")!;
	save.focus();
	await act(async () => { document.querySelector<HTMLElement>("[aria-label='Pin Ser to right panel']")!.click(); });
	assert.ok(save.closest("[data-right-panel-entry]")); assert.equal(document.activeElement, save, "Pin doesn't move focus to the input");
	assert.equal(document.querySelector("[data-testid='side-thread-header']"), null, "the tab is the caption");
	await act(async () => handle.update({ title: undefined }));
	assert.equal(document.querySelector("[role='tab'][aria-selected='true']")?.textContent, "Side question");
	await act(async () => { document.querySelector<HTMLElement>("[aria-label='Unpin Side question']")!.click(); });
	assert.equal(document.activeElement, save); assert.equal(sideField(), field); assert.equal(field!.value, "Draft");
	assert.equal(closed, 0);
}));

it("a side question stays usable in front when its surface is pinned and unpinned", async () => withFixture(async f => {
	const { slot, caller } = await sideSource(f, true);
	const open = () => act(async () => { f.ui.openSideQuestion(slot, sideProps, { signal: caller.signal }); });
	const click = (label: string) => act(async () => { document.querySelector<HTMLElement>(`[aria-label='${label}']`)!.click(); });
	const inFront = () => {
		const layers = f.controller.getSnapshot(), question = layers.find(layer => layer.rootRef.current?.hasAttribute("data-plugin-floating-window"))!;
		assert.ok(question); assert.ok(question.order > layers.find(layer => layer.rootRef.current === surface("Review"))!.order);
		assert.equal(sideField()!.closest("[inert]"), null);
		assert.equal(question.rootRef.current!.style.zIndex, String(100 + question.order));
	};
	await open(); inFront();
	await click("Pin Review to right panel");
	assert.equal(sideField()!.closest("[inert]"), null);
	await click("Unpin Review"); inFront();
	await click("Close side conversation");
	await click("Pin Review to right panel");
	await open();
	assert.ok(sideField(), "opens from a control in the panel");
	await click("Unpin Review"); inFront();
}));

it("unpinning a side question brings it in front of a later surface, as unpinning a surface does", async () => withFixture(async f => {
	const { slot, caller } = await sideSource(f);
	const click = (label: string) => act(async () => { document.querySelector<HTMLElement>(`[aria-label='${label}']`)!.click(); });
	await act(async () => { f.ui.openSideQuestion(slot, sideProps, { signal: caller.signal, dockable: true }); });
	await click("Pin Side question to right panel");
	await f.open("Newer", inputContent("Newer field"));
	await click("Unpin Side question");
	const question = f.controller.ownerOf(sideField())!, newer = f.controller.ownerOf(surface("Newer"))!;
	assert.ok(question.order > newer.order); assert.equal(question.rootRef.current!.style.zIndex, String(100 + question.order));
	assert.equal(sideField()!.closest("[inert]"), null);
	assert.ok(surface("Review").closest("[inert]"));
	sideField()!.focus();
	await f.escape(sideField()!);
	assert.equal(sideBox(), null); assert.ok(surface("Newer"), "one Escape closes only the question");
	assert.equal(document.activeElement, surface("Newer").querySelector("input"), "its own surface is covered, so the one in front gets focus");
}));

it("only the lesson's own side question carries the native marker", async () => withFixture(async f => {
	await f.render({ dockedHelper: true });
	await act(async () => { f.ui.openSideQuestion(document.querySelector<HTMLElement>("[data-native-body] button")!, sideProps, { signal: f.lifetime.signal }); });
	const native = [...document.querySelectorAll("[data-native-side-thread]")];
	assert.equal(native.length, 1); assert.ok(native[0]!.closest("[data-right-panel]")); assert.ok(sideField());
}));

it("a later surface covers a side question opened from the page itself", async () => withFixture(async f => {
	const anchor = document.querySelector<HTMLElement>("[data-native-body] button")!;
	await act(async () => { f.ui.openSideQuestion(anchor, sideProps, { signal: f.lifetime.signal }); });
	assert.equal(document.querySelector("[data-native-body]")!.hasAttribute("inert"), false);
	const cover = await f.open("Cover");
	assert.ok(sideField()!.closest("[inert]"));
	await act(async () => cover.dispose());
	assert.equal(sideField()!.closest("[inert]"), null);
}));

it("a pinned cover follows title and latest dismissal updates without replacing its content", async () => withFixture(async f => {
	const caller = new AbortController();
	const input = document.createElement("input");
	const closed: string[] = [];
	let signal!: AbortSignal;
	let cleanups = 0;
	let handle!: Handle;
	await act(async () => { handle = f.ui.openSurface(f.target(), { title: "Original", onClose: () => { closed.push("stale"); }, content(root, mounted) {
		signal = mounted;
		root.append(input);
		return () => { cleanups++; };
	} }, { signal: caller.signal, dockable: true }); });
	const pin = (title: string) => document.querySelector<HTMLElement>(`[aria-label='Pin ${title} to right panel']`)!;
	const unpin = (title: string) => document.querySelector<HTMLElement>(`[aria-label='Unpin ${title}']`)!;
	await act(async () => { pin("Original").click(); });
	assert.ok(input.closest("[data-right-panel-entry]"));
	assert.equal(document.querySelector("[data-native-body]")?.hasAttribute("inert"), false);
	await act(async () => { handle.update({ title: "Renamed", onClose: () => { closed.push("latest"); } }); });
	assert.equal(document.querySelector("[role='tab'][aria-selected='true']")?.textContent, "Renamed");
	assert.equal(signal.aborted, false);
	await act(async () => { unpin("Renamed").click(); });
	assert.ok(input.closest("[data-session-surface-mounts]"));
	assert.equal(document.querySelector("[data-native-body]")?.hasAttribute("inert"), true);
	assert.equal(cleanups, 0);
	assert.deepEqual(closed, []);
	await act(async () => { pin("Renamed").click(); });
	await act(async () => { document.querySelector<HTMLElement>("[aria-label='Close Renamed']")!.click(); });
	assert.equal(signal.aborted, true);
	assert.equal(cleanups, 1);
	assert.equal(input.isConnected, false);
	assert.deepEqual(closed, ["latest"]);
}));

const surface = (title: string) => [...document.querySelectorAll<HTMLElement>("[data-plugin-session-surface]")].find(root => root.getAttribute("aria-label") === title)!;
const frame = (root: HTMLElement) => root.querySelector<HTMLElement>("[data-plugin-session-surface-frame]")!;

it("a plugin view's immediate mount callback can capture its current page synchronously", async () => {
	let failure: unknown, calls = 0;
	await withFixture(async f => {
		assert.equal(calls, 1, "mount is not deferred or implicitly retried");
		assert.equal(failure, undefined);
		assert.ok(surface("Immediate page surface"));
		assert.equal(findCurrentSurfaceBoundary(document)?.target, f.target());
	}, ui => {
		calls++;
		try { ui.openSurface({ title: "Immediate page surface", content: document.createElement("div") }, { signal: new AbortController().signal }); }
		catch (error) { failure = error; }
	});
});

it("targetless calls capture the page rather than a surface opener, and coexist with the legacy explicit overload", async () => withFixture(async f => {
	const boundary = findCurrentSurfaceBoundary(document)!;
	assert.equal(boundary.target, f.target());
	const lower = await f.openCurrent("Direct lower", inputContent("Lower draft"));
	const first = surface("Direct lower"), firstLayer = f.controller.getTopLayer()!;
	assert.ok(boundary.stack!.contains(first));
	first.querySelector<HTMLElement>("input")!.focus();
	await f.openCurrent("Direct sibling", inputContent("Sibling draft"));
	assert.equal(f.controller.getTopLayer()!.ownerId, f.controller.ownerOf(boundary.body)?.id ?? null, "a surface is owned by its page, not the currently focused surface");
	assert.notEqual(f.controller.getTopLayer()!.ownerId, firstLayer.id);
	assert.equal(findCurrentSurfaceBoundary(document), boundary);
	const explicit = await f.open("Legacy explicit"); assert.ok(boundary.stack!.contains(surface("Legacy explicit")));
	await act(async () => { lower.dispose(); explicit.dispose(); });
	assert.ok(surface("Direct sibling"), "disposing siblings does not close an independent targetless surface");
}));

it("targetless calls fail synchronously without a current page and abort takes precedence over capture and background validation", async () => withFixture(async f => {
	await f.render({ active: false });
	assert.equal(findCurrentSurfaceBoundary(document), undefined);
	const props = { title: "No page", content: document.createElement("div"), background: "invalid" } as unknown as PluginSurfaceProps;
	const live = new AbortController(), aborted = new AbortController(); aborted.abort();
	assert.throws(() => f.ui.openSurface(props, { signal: live.signal }), /^Error: Surface target is no longer active$/);
	const inert = f.ui.openSurface(props, { signal: aborted.signal }); inert.update({ background: "still invalid" } as unknown as Partial<PluginSurfaceProps>); inert.dispose();
	assert.equal(f.store.getSnapshot().length, 0);
	await act(async () => f.lifetime.abort());
	f.ui.openSurface(props, { signal: live.signal }).dispose();
	assert.equal(f.store.getSnapshot().length, 0);
}));

it("targetless capture cannot move to a replacement page before its portal commits", async () => withFixture(async f => {
	const captured = findCurrentSurfaceBoundary(document)!;
	let mounts = 0, handle!: Handle;
	await act(async () => {
		handle = f.ui.openSurface({ title: "Captured only once", content() { mounts++; } }, { signal: new AbortController().signal });
		assert.ok(captured.stack!.contains(f.store.getSnapshot()[0]!.target), "destination is chosen synchronously");
		await f.render({ viewKey: "replacement-page" });
	});
	assert.equal(captured.signal.aborted, true); assert.equal(findSurfaceBoundary(captured.target), undefined);
	assert.notEqual(findCurrentSurfaceBoundary(document)?.target, captured.target);
	assert.equal(mounts, 0); assert.equal(f.store.getSnapshot().length, 0);
	await act(async () => handle.update({ title: "Must not revive", content() { mounts++; } }));
	assert.equal(mounts, 0); assert.equal(f.store.getSnapshot().length, 0);
	await f.openCurrent("New call on new page"); assert.ok(surface("New call on new page"));
}));

it("late targetless content completion is cleaned once without remapping to or taking focus from the new page", async () => withFixture(async f => {
	let complete!: () => void, cleaned = 0, signal!: AbortSignal;
	const handle = await f.openCurrent("Old asynchronous content", async (_container, mountedSignal) => {
		signal = mountedSignal; await new Promise<void>(resolve => { complete = resolve; }); return () => { cleaned++; };
	});
	await f.render({ viewKey: "different-page" });
	assert.equal(signal.aborted, true); assert.equal(f.store.getSnapshot().length, 0);
	await f.openCurrent("Fresh page content", inputContent("Fresh input"));
	const focus = document.activeElement;
	await act(async () => { complete(); handle.update({ title: "Late stale update" }); });
	assert.equal(cleaned, 1); assert.equal(document.activeElement, focus);
	assert.equal(surface("Late stale update"), undefined); assert.ok(surface("Fresh page content"));
	await act(async () => handle.dispose()); assert.equal(cleaned, 1);
}));

for (const timing of ["before", "after"] as const) {
	it(`a global modal opened ${timing} a targetless surface stays authoritative, then closing reveals the still-live page-owned surface`, async () => withFixture(async f => {
		if (timing === "before") await f.render({ settings: true });
		let signal!: AbortSignal;
		const before = document.activeElement;
		await f.openCurrent("Page-owned beneath Settings", (container, mountedSignal) => {
			signal = mountedSignal; const input = document.createElement("input"); input.dataset.behindModal = ""; container.append(input);
		});
		if (timing === "after") await f.render({ settings: true });
		else assert.equal(document.activeElement, before, "opening a late page surface cannot steal modal focus");
		const modal = f.controller.getActiveModal()!;
		const root = surface("Page-owned beneath Settings"), input = root.querySelector<HTMLElement>("input")!;
		const layer = f.controller.getSnapshot().find(candidate => candidate.rootRef.current === root)!;
		assert.equal(f.controller.getTopLayer(), modal); assert.equal(f.controller.isElementEligible(input), false);
		assert.notEqual(layer.ownerId, modal.id, "a modal opener does not confer modal ownership on the page surface");
		assert.equal(signal.aborted, false);
		await f.render({ settings: false });
		assert.equal(f.controller.getActiveModal(), null); assert.equal(f.controller.getTopLayer()?.id, layer.id);
		assert.equal(f.controller.isElementEligible(input), true); assert.equal(signal.aborted, false); assert.equal(root.isConnected, true);
	}));
}

it("targetless caller abort disposes content once without onClose and Activity hide expires the captured page", async () => withFixture(async f => {
	const caller = new AbortController(); let handle!: Handle, cleaned = 0, closed = 0, signal!: AbortSignal;
	await act(async () => { handle = f.ui.openSurface({ title: "Direct caller", onClose() { closed++; }, content(_container, mountedSignal) {
		signal = mountedSignal; return () => { cleaned++; };
	} }, { signal: caller.signal }); });
	await act(async () => { caller.abort(); handle.dispose(); handle.update({ title: "Ignored" }); });
	assert.equal(signal.aborted, true); assert.equal(cleaned, 1); assert.equal(closed, 0);
	const old = f.target(), native = document.querySelector("[data-native-body]");
	await f.openCurrent("Direct Activity");
	await f.render({ retainedHidden: true });
	assert.equal(document.querySelector("[data-native-body]"), native);
	assert.equal(findCurrentSurfaceBoundary(document), undefined); assert.equal(findSurfaceBoundary(old), undefined);
	assert.equal(f.store.getSnapshot().length, 0);
	assert.throws(() => f.ui.openSurface({ title: "Hidden page", content: document.createElement("div") }, { signal: new AbortController().signal }), /Surface target is no longer active/);
	await f.render({ retainedHidden: false }); assert.notEqual(f.target(), old);
	assert.throws(() => f.ui.openSurface(old, { title: "Explicit old page", content: document.createElement("div") }, { signal: new AbortController().signal }), /Surface target is no longer active/);
	await f.openCurrent("Direct re-entry"); assert.ok(surface("Direct re-entry"));
}));

it("floating chrome uses only the maximum own-plugin-surface rank, not native views, newer pane pickers or other regions", async () => withFixture(async f => {
	const chrome = document.querySelector<HTMLElement>("[data-floating-chrome]")!;
	assert.equal(chrome.style.zIndex || "", "");
	await f.render({ nativeView: true }); assert.equal(chrome.style.zIndex || "", "", "a native view alone adds no chrome override");
	const first = await f.openCurrent("Own lower");
	assert.equal(Number(chrome.style.zIndex), Number(frame(surface("Own lower")).style.zIndex));
	const pane = document.createElement("div"), foreign = document.createElement("div"); foreign.dataset.pluginSessionSurface = "";
	document.querySelector("[data-host-main]")!.append(pane, foreign);
	let removePane!: () => void, removeForeign!: () => void;
	try {
		await act(async () => {
			removePane = f.controller.register({ id: "later-pane-picker", kind: "view", rootRef: { current: pane } });
			removeForeign = f.controller.register({ id: "another-page-plugin", kind: "view", rootRef: { current: foreign } });
		});
		assert.ok(100 + f.controller.getLayer("later-pane-picker")!.order > Number(chrome.style.zIndex));
		assert.equal(Number(chrome.style.zIndex), Number(frame(surface("Own lower")).style.zIndex));
		const upper = await f.openCurrent("Own upper");
		assert.equal(Number(chrome.style.zIndex), Number(frame(surface("Own upper")).style.zIndex));
		await act(async () => upper.dispose());
		assert.equal(Number(chrome.style.zIndex), Number(frame(surface("Own lower")).style.zIndex));
		await act(async () => first.dispose()); assert.equal(chrome.style.zIndex || "", "");
	} finally { await act(async () => { removePane?.(); removeForeign?.(); pane.remove(); foreign.remove(); }); }
}));

it("surfaces share the exact session body/local paint stratum, leaving chrome and empty native input eligible", async () => withFixture(async f => {
	const native = document.querySelector<HTMLElement>("[data-native-input]")!;
	const region = document.querySelector<HTMLElement>("[data-session-surface-region]")!;
	assert.equal(region.parentElement?.hasAttribute("data-session-body"), true);
	assert.match(region.className, /absolute inset-0/);
	assert.doesNotMatch(region.className, /\bz-40\b/, "session geometry must not isolate its ranks from main-pane picker siblings");
	assert.match(region.className, /pointer-events-none/);
	assert.equal(f.controller.isElementEligible(native), true);
	await f.open("Drawing", inputContent("Canvas note"));
	const root = surface("Drawing");
	assert.ok(region.contains(root));
	assert.equal(document.querySelector('[aria-modal="true"]'), null);
	assert.equal(f.controller.getTopLayer()?.kind, "view");
	assert.equal(Number(frame(root).style.zIndex), 100 + f.controller.getTopLayer()!.order);
	assert.equal(f.controller.isElementEligible(native), false);
	assert.equal(isInteractionScopeEligible(native, f.controller), false, "covered Enter/Tab/dictation scope is ineligible");
	assert.equal(f.controller.isElementEligible(document.querySelector("[data-chrome]")), true);
	assert.equal(document.querySelector("aside")?.closest("[inert]"), null);
	assert.equal(root.getAttribute("aria-label"), "Drawing");
	assert.equal(root.querySelector("h2"), null, "the accessible title creates no host heading or row");
	assert.doesNotMatch(frame(root).className, /\bp-4\b/);
	const scroller = root.querySelector("input")!.parentElement!.parentElement!;
	assert.match(scroller.className, /overflow-y-auto/);
	const close = root.querySelector('button[aria-label="Close"]')!;
	assert.equal(close.parentElement, frame(root), "floating X is outside the content scroller");
	assert.equal(frame(root).hasAttribute("data-page-surface-frame"), true);
	assert.equal(close.getAttribute("data-variant"), "ghost");
	assert.equal(close.getAttribute("data-size"), "icon-xs");
	assert.ok(close.querySelector('svg.lucide-x[aria-hidden="true"]'));
	assert.match(close.className, /absolute right-2 top-2/);
	assert.equal(root.querySelector("[data-plugin-ui-widget]"), null);
	assert.match(root.querySelector("input")!.parentElement!.className, /h-full w-full/);
}));

it("surface background defaults to dimmed and controlled presets preserve content, focus, and lifetime", async () => withFixture(async f => {
	let mounts = 0;
	let signal!: AbortSignal;
	const handle = await f.open("Background", (container, mountedSignal) => {
		mounts++; signal = mountedSignal;
		container.append(document.createElement("input"));
	});
	const root = surface("Background"), painted = frame(root), focus = document.activeElement;
	assert.match(painted.className, /bg-background\/80 backdrop-blur-sm/);
	await act(async () => handle.update({ background: "opaque" }));
	assert.equal(frame(surface("Background")), painted);
	assert.match(painted.className, /\bbg-background\b/);
	assert.doesNotMatch(painted.className, /bg-background\/80|backdrop-blur/);
	assert.equal(document.activeElement, focus); assert.equal(mounts, 1); assert.equal(signal.aborted, false);
	await act(async () => handle.update({ background: "dimmed" }));
	assert.match(painted.className, /bg-background\/80 backdrop-blur-sm/);
	await act(async () => handle.update({ background: undefined }));
	assert.match(painted.className, /bg-background\/80 backdrop-blur-sm/);
	assert.equal(mounts, 1); assert.equal(signal.aborted, false);
}));

it("surface background rejects unsupported open/update values without publishing or mutating accepted props", async () => withFixture(async f => {
	const options = { signal: new AbortController().signal };
	for (const background of ["transparent", "", null, 0]) {
		assert.throws(() => f.ui.openSurface(f.target(), { title: "Invalid", content: document.createElement("div"), background } as unknown as PluginSurfaceProps, options), /Surface background must be/);
		assert.equal(f.store.getSnapshot().length, 0);
	}
	let handle!: Handle;
	await act(async () => { handle = f.ui.openSurface(f.target(), { title: "Opaque", content: document.createElement("div"), background: "opaque" }, options); });
	const snapshot = f.store.getSnapshot();
	assert.doesNotMatch(frame(surface("Opaque")).className, /backdrop-blur/);
	assert.throws(() => handle.update({ background: "invalid" } as unknown as Partial<PluginSurfaceProps>), /Surface background must be/);
	assert.equal(f.store.getSnapshot(), snapshot);
	await act(async () => handle.update({ title: "Still opaque" }));
	assert.doesNotMatch(frame(surface("Still opaque")).className, /backdrop-blur/);
	await act(async () => handle.dispose());
	handle.update({ background: "ignored" } as unknown as Partial<PluginSurfaceProps>);
	const aborted = new AbortController(); aborted.abort();
	f.ui.openSurface(f.target(), { title: "Ignored", content: document.createElement("div"), background: "ignored" } as unknown as PluginSurfaceProps, { signal: aborted.signal }).dispose();
}));

it("visual siblings stay mounted and painted; unloading a lower owner cannot close another owner's foreground", async () => withFixture(async f => {
	const ownerB = new AbortController();
	const uiB = f.store.createUi({ signal: ownerB.signal });
	let cleanedA = 0, cleanedB = 0;
	await f.open("A", container => { container.textContent = "A stays painted"; return () => { cleanedA++; }; });
	await f.open("B", container => { container.textContent = "B stays painted"; return () => { cleanedB++; }; }, uiB);
	const a = surface("A"), b = surface("B");
	assert.equal(a.isConnected, true); assert.equal(a.style.display, "contents");
	assert.equal(a.hasAttribute("inert"), true); assert.equal(b.hasAttribute("inert"), false);
	assert.equal(cleanedA, 0); assert.equal(cleanedB, 0);
	assert.ok(Number(frame(a).style.zIndex) < Number(frame(b).style.zIndex));
	const focus = document.activeElement;
	await act(async () => f.lifetime.abort());
	assert.equal(surface("A"), undefined); assert.equal(surface("B"), b);
	assert.equal(cleanedA, 1); assert.equal(cleanedB, 0);
	assert.equal(document.activeElement, focus, "covered owner unload never steals foreground focus");
	await act(async () => ownerB.abort());
	assert.equal(cleanedB, 1);
}));

it("one Escape closes only the foreground surface; close notifications use latest controlled props", async () => withFixture(async f => {
	let closes = 0;
	await f.open("Lower");
	const top = await f.open("Upper");
	await act(async () => top.update({ title: "Upper updated", onClose: () => { closes++; } }));
	await f.escape();
	assert.equal(closes, 1); assert.equal(surface("Upper updated"), undefined);
	assert.ok(surface("Lower")); assert.equal(f.store.getSnapshot().length, 1);
	await f.escape();
	assert.equal(document.querySelector("[data-plugin-session-surface]"), null);
	assert.equal(document.querySelector("[data-native-body]")?.hasAttribute("inert"), false);
}));

it("controlled title/callback updates preserve content; replacement and late asynchronous cleanup run exactly once", async () => withFixture(async f => {
	let mounts = 0, cleanups = 0, lateCleanups = 0;
	let resolve!: (cleanup: () => void) => void;
	let signal!: AbortSignal;
	const handle = await f.open("First", (container, mountedSignal) => {
		mounts++; signal = mountedSignal; container.textContent = "Original";
		return new Promise(done => { resolve = done; });
	});
	const original = surface("First");
	await act(async () => handle.update({ title: "Renamed", onClose() {} }));
	assert.equal(surface("Renamed"), original); assert.equal(mounts, 1); assert.equal(signal.aborted, false);
	await act(async () => handle.update({ content: container => { container.textContent = "Replacement"; return () => { cleanups++; }; } }));
	assert.equal(signal.aborted, true); assert.equal(mounts, 1);
	await act(async () => resolve(() => { lateCleanups++; }));
	assert.equal(lateCleanups, 1); assert.match(original.textContent!, /Replacement/);
	await act(async () => { handle.dispose(); handle.dispose(); handle.update({ title: "Late" }); });
	assert.equal(cleanups, 1); assert.equal(lateCleanups, 1);
}));

it("unknown/expired targets throw synchronously, aborted owners/callers return inert handles, hide-return never revives a token", async () => withFixture(async f => {
	const old = f.target();
	const props = { title: "Stale", content: document.createElement("div") };
	const live = new AbortController(), aborted = new AbortController(); aborted.abort();
	assert.throws(() => f.ui.openSurface({} as PluginSurfaceTarget, props, { signal: live.signal }), /Surface target is no longer active/);
	await f.open("Leaving");
	await f.render({ active: false });
	assert.equal(f.store.getSnapshot().length, 0);
	assert.throws(() => f.ui.openSurface(old, props, { signal: live.signal }), /Surface target is no longer active/);
	const inert = f.ui.openSurface(old, props, { signal: aborted.signal }); inert.update({ title: "Ignored" }); inert.dispose();
	await f.render({ active: true });
	assert.notEqual(f.target(), old);
	assert.throws(() => f.ui.openSurface(old, props, { signal: live.signal }), /Surface target is no longer active/);
	await f.open("New instance");
	await f.render({ viewKey: "session-b" });
	assert.equal(f.store.getSnapshot().length, 0);
	await act(async () => f.lifetime.abort());
	f.ui.openSurface(old, props, { signal: live.signal }).dispose();
	assert.equal(f.store.getSnapshot().length, 0);
}));

it("React Activity hide-retains native DOM but expires surfaces and never revives the old target on re-entry", async () => withFixture(async f => {
	const old = f.target();
	let cleaned = 0;
	await f.open("Activity surface", () => () => { cleaned++; });
	const native = document.querySelector("[data-native-body]");
	await f.render({ retainedHidden: true });
	assert.equal(f.store.getSnapshot().length, 0); assert.equal(cleaned, 1);
	assert.equal(document.querySelector("[data-native-body]"), native, "native view DOM is retained");
	assert.throws(() => f.ui.openSurface(old, { title: "Old", content: document.createElement("div") }, { signal: new AbortController().signal }), /Surface target is no longer active/);
	await f.render({ retainedHidden: false });
	assert.notEqual(f.target(), old);
	assert.throws(() => f.ui.openSurface(old, { title: "Still old", content: document.createElement("div") }, { signal: new AbortController().signal }), /Surface target is no longer active/);
	await f.open("Reentered"); assert.ok(surface("Reentered"));
}));

it("caller abort cancels surface content exactly once without notifying onClose", async () => withFixture(async f => {
	const caller = new AbortController();
	let signal!: AbortSignal, cleaned = 0, closed = 0;
	let handle!: Handle;
	await act(async () => { handle = f.ui.openSurface(f.target(), { title: "Caller owned", onClose() { closed++; }, content(_container, mountedSignal) { signal = mountedSignal; return () => { cleaned++; }; } }, { signal: caller.signal }); });
	assert.equal(signal.aborted, false);
	await act(async () => { caller.abort(); handle.dispose(); handle.update({ title: "Ignored" }); });
	assert.equal(signal.aborted, true); assert.equal(cleaned, 1); assert.equal(closed, 0);
	assert.equal(f.store.getSnapshot().length, 0);
}));

it("native-view expiry before the portal commits aborts content without a late mount or focus return", async () => withFixture(async f => {
	let mounts = 0;
	await act(async () => {
		f.ui.openSurface(f.target(), { title: "Never commit", content() { mounts++; } }, { signal: new AbortController().signal });
		// Deactivate in this same batch before the new portal's layout effects.
		await f.render({ active: false });
	});
	assert.equal(mounts, 0); assert.equal(f.store.getSnapshot().length, 0);
}));

it("entry honors explicit eligible focus, otherwise first editable field, plugin heading, or painted frame", async () => withFixture(async f => {
	let explicit!: HTMLButtonElement;
	const one = await f.open("Explicit", container => {
		container.append(document.createElement("input"));
		explicit = document.createElement("button"); explicit.textContent = "Explicit focus"; container.append(explicit); explicit.focus();
	});
	assert.equal(document.activeElement, explicit);
	await act(async () => one.dispose());
	const two = await f.open("Editable", container => {
		const readonly = document.createElement("input"); readonly.setAttribute("readonly", ""); container.append(readonly);
		const disabled = document.createElement("input"); disabled.disabled = true; container.append(disabled);
		const text = document.createElement("textarea"); text.dataset.entry = ""; container.append(text);
	});
	assert.equal(document.activeElement?.hasAttribute("data-entry"), true);
	await act(async () => two.dispose());
	const three = await f.open("Heading only", container => {
		const heading = document.createElement("h2"); heading.textContent = "Plugin heading"; container.append(heading);
	});
	assert.equal(document.activeElement, surface("Heading only").querySelector("h2"));
	assert.equal(document.activeElement?.getAttribute("tabindex"), "-1");
	await act(async () => three.dispose());
	const native = document.querySelector<HTMLElement>("[data-native-input]")!;
	native.focus();
	await f.open("Accessible name only");
	const root = surface("Accessible name only"), painted = frame(root);
	assert.equal(root.style.display, "contents");
	assert.equal(root.getAttribute("aria-label"), "Accessible name only");
	assert.equal(painted.getAttribute("aria-label"), "Accessible name only");
	assert.equal(painted.getAttribute("tabindex"), "-1");
	assert.equal(document.activeElement, painted, "empty content focuses the painted frame, not the display:contents root, floating X, or covered composer");
	assert.equal(f.controller.isElementEligible(native), false);
}));

for (const strict of [false, true]) it(`surface entry prefers a real marked region before fields/headings with fresh content under StrictMode=${strict}`, async () => withFixture(async f => {
	const mounted: { region: HTMLElement; signal: AbortSignal }[] = [];
	let keys = 0;
	await f.openCurrent("Marked entry", (container, signal) => {
		const owned = document.createElement("div"), region = document.createElement("section");
		region.setAttribute("data-plugin-initial-focus", ""); region.tabIndex = -1;
		region.setAttribute("role", "group"); region.setAttribute("aria-label", "Review card"); region.textContent = "A visible question";
		const heading = document.createElement("h2"); heading.textContent = "Another heading";
		owned.append(document.createElement("input"), heading, region); container.append(owned);
		const keydown = () => { keys++; }; owned.addEventListener("keydown", keydown);
		signal.addEventListener("abort", () => { owned.removeEventListener("keydown", keydown); owned.remove(); }, { once: true });
		mounted.push({ region, signal });
	});
	assert.ok(mounted.length >= (strict ? 2 : 1), "StrictMode actually replays the content mount");
	const latest = mounted.at(-1)!;
	assert.ok(document.activeElement === latest.region, "entry must focus the latest visible marked region before the earlier field/heading"); assert.equal(latest.region.isConnected, true);
	assert.equal(latest.signal.aborted, false);
	for (const old of mounted.slice(0, -1)) { assert.equal(old.signal.aborted, true); assert.equal(old.region.isConnected, false); }
	const event = new window.Event("keydown", { bubbles: true, cancelable: true }); Object.assign(event, { key: " ", code: "Space" });
	document.activeElement!.dispatchEvent(event); assert.equal(keys, 1, "keys reach the content's own listener, not a host ancestor");
}, undefined, strict));

it("marked entry skips hidden/inert/disabled targets and preserves already-owned eligible focus", async () => withFixture(async f => {
	let chosen!: HTMLElement;
	const first = await f.open("Eligible marker", container => {
		container.append(document.createElement("input"));
		for (const attribute of ["hidden", "inert", "aria-hidden", "disabled", "display", "visibility"]) {
			const wrapper = document.createElement("div"), invalid = document.createElement("button");
			invalid.setAttribute("data-plugin-initial-focus", "");
			if (attribute === "disabled") invalid.disabled = true;
			else if (attribute === "display") wrapper.style.display = "none";
			else if (attribute === "visibility") wrapper.style.visibility = "hidden";
			else wrapper.setAttribute(attribute, attribute === "aria-hidden" ? "true" : "");
			wrapper.append(invalid); container.append(wrapper);
		}
		chosen = document.createElement("div"); chosen.tabIndex = -1; chosen.setAttribute("data-plugin-initial-focus", "");
		chosen.textContent = "Visible region"; container.append(chosen, chosen.cloneNode(true));
	});
	assert.ok(document.activeElement === chosen, "entry must skip ineligible markers and choose the first eligible marker");
	await act(async () => first.dispose());
	let explicit!: HTMLElement;
	await f.open("Preserve explicit focus", container => {
		const marker = chosen.cloneNode(true); explicit = document.createElement("button"); explicit.textContent = "Already focused";
		container.append(marker, explicit); explicit.focus();
	});
	assert.ok(document.activeElement === explicit, "a marker never overrides eligible focus already in the surface");
}));

it("a marker that cannot receive focus falls back to the existing field, heading and painted-frame policies", async () => withFixture(async f => {
	for (const kind of ["field", "heading", "frame"] as const) {
		let fallback!: HTMLElement;
		const handle = await f.open(`Unfocusable ${kind}`, container => {
			const marker = document.createElement("div"); marker.setAttribute("data-plugin-initial-focus", "");
			marker.focus = () => {}; // Browser refusal to focus an un-focusable plain div.
			container.append(marker);
			if (kind !== "frame") {
				fallback = document.createElement(kind === "field" ? "input" : "h2"); fallback.textContent = "Fallback"; container.append(fallback);
			}
		});
		assert.ok(document.activeElement === (kind === "frame" ? frame(surface(`Unfocusable ${kind}`)) : fallback), `failed marker focus preserves the ${kind} fallback`);
		await act(async () => handle.dispose());
	}
}));

it("remembered surviving focus wins over its marker, and native-page return does not adopt the surface-only marker", async () => withFixture(async f => {
	const chrome = document.createElement("button"); chrome.textContent = "Temporary opener"; document.body.append(chrome); chrome.focus();
	const one = await f.open("Remembered", container => {
		const marker = document.createElement("div"); marker.tabIndex = -1; marker.setAttribute("data-plugin-initial-focus", "");
		marker.textContent = "Marked region"; container.append(marker, document.createElement("input"));
	});
	const remembered = surface("Remembered").querySelector<HTMLElement>("input")!; remembered.focus();
	chrome.focus();
	const newer = await f.open("Newer", inputContent("Newer field")); chrome.remove();
	await act(async () => newer.dispose());
	assert.ok(document.activeElement === remembered, "remembered focus takes priority over the surviving marker");
	const nativeMarker = document.createElement("div"); nativeMarker.tabIndex = -1; nativeMarker.setAttribute("data-plugin-initial-focus", "");
	nativeMarker.textContent = "Not a surface marker"; document.querySelector("[data-native-body]")!.prepend(nativeMarker);
	await act(async () => one.dispose());
	assert.ok(document.activeElement === document.querySelector("[data-native-input]"), "the marker does not change native page entry");
}));

it("a marked surface cannot steal Settings focus, and a late marker never steals newer-view focus", async () => withFixture(async f => {
	await f.render({ settings: true });
	const settingsFocus = document.activeElement;
	let marker!: HTMLElement;
	await f.open("Below Settings", container => {
		marker = document.createElement("div"); marker.tabIndex = -1; marker.setAttribute("data-plugin-initial-focus", "");
		marker.textContent = "Review card"; container.append(marker);
	});
	assert.ok(document.activeElement === settingsFocus, "the modal stays authoritative above the marked surface");
	await f.render({ settings: false });
	assert.ok(document.activeElement === marker, "the marker becomes eligible only after Settings closes");
	let complete!: () => void;
	await f.open("Late marked content", async container => {
		await new Promise<void>(resolve => { complete = resolve; });
		const late = marker.cloneNode(true); container.append(late);
	});
	await f.open("Newer foreground", inputContent("Foreground field")); const focus = document.activeElement;
	await act(async () => complete()); assert.ok(document.activeElement === focus, "late content never steals foreground focus");
}));

it("foreground close restores an uncovered chrome opener, else remembered surviving region focus; covered disposal never steals", async () => withFixture(async f => {
	const chrome = document.querySelector<HTMLElement>("[data-chrome]")!;
	chrome.focus();
	const one = await f.open("One", inputContent("One field"));
	const oneField = surface("One").querySelector<HTMLElement>("input")!;
	assert.equal(document.activeElement, oneField);
	const two = await f.open("Two", inputContent("Two field"));
	await act(async () => two.dispose());
	assert.equal(document.activeElement, oneField);
	await act(async () => one.dispose());
	assert.equal(document.activeElement, chrome);
	const native = document.querySelector<HTMLElement>("[data-native-input]")!; native.focus();
	const fallback = await f.open("Fallback");
	native.remove();
	await act(async () => fallback.dispose());
	assert.equal(document.activeElement?.textContent, "Session", "detached opener falls back to native entry policy");
}));

it("a delayed covered mount completion never steals focus from a newer view", async () => withFixture(async f => {
	let complete!: () => void;
	let cleaned = 0;
	const first = await f.open("Slow", async container => {
		await new Promise<void>(resolve => { complete = resolve; });
		container.append(document.createElement("input"));
		return () => { cleaned++; };
	});
	await f.open("Newer", inputContent("Newer field"));
	const focus = document.activeElement;
	await act(async () => complete());
	assert.equal(document.activeElement, focus);
	await act(async () => first.dispose());
	assert.equal(cleaned, 1); assert.equal(document.activeElement, focus);
}));

it("native views and surfaces share ordered local paint; an older global modal remains eligible above a late surface", async () => withFixture(async f => {
	await f.open("Surface");
	await f.render({ nativeView: true });
	const native = document.querySelector<HTMLElement>("[data-native-view]")!;
	assert.equal(native.parentElement, document.querySelector("[data-session-surface-region]"));
	assert.ok(Number(native.style.zIndex) > Number(frame(surface("Surface")).style.zIndex));
	assert.equal(surface("Surface").hasAttribute("inert"), true);
	assert.equal(native.hasAttribute("inert"), false);
	await f.render({ settings: true });
	const modal = f.controller.getActiveModal()!;
	const settings = document.querySelector<HTMLElement>("[data-settings-input]")!;
	const settingsFocus = document.activeElement;
	await f.open("Late surface");
	assert.equal(f.controller.getTopLayer(), modal);
	assert.equal(f.controller.isElementEligible(settings), true);
	assert.equal(document.activeElement, settingsFocus);
	const region = document.querySelector<HTMLElement>("[data-session-surface-region]")!;
	assert.doesNotMatch(region.className, /\bz-40\b/);
	const main = region.closest<HTMLElement>("[data-host-main]")!;
	assert.equal(main.style.isolation, "isolate");
	assert.equal(main.contains(modal.rootRef.current), false, "global dialogs escape the isolated main-pane paint stratum");
	assert.equal(modal.rootRef.current!.parentElement, document.body);
	await act(async () => f.lifetime.abort());
	assert.equal(f.controller.getActiveModal(), modal, "global Settings is not lifetime-owned by a plugin surface");
}));

it("the actual native Plan and plugin cover share a host close frame, but retain separate focus, dismissal and popup ownership", async () => withFixture(async f => {
	await f.render({ nativePlan: true });
	const plan = document.querySelector<HTMLElement>('[data-testid="plan-popup"]')!;
	const planLayer = f.controller.getTopLayer()!;
	const planClose = plan.querySelector<HTMLButtonElement>('[data-testid="plan-popup-close"]')!;
	assert.equal(f.controller.getPortalContainer(planClose), document.body, "native portal policy is not changed by the common frame");
	await act(async () => { f.ui.openSidePanel({ title: "Companion", content: inputContent("Companion draft") }, { signal: f.lifetime.signal }); });
	const companion = document.querySelector<HTMLElement>('[aria-label="Companion draft"]')!;
	let closes = 0;
	const handle = await f.open("Plugin above Plan", inputContent("Plugin draft"));
	await act(async () => handle.update({ onClose() { closes++; } }));
	const pluginRoot = surface("Plugin above Plan"), painted = frame(pluginRoot);
	const pluginClose = painted.querySelector<HTMLButtonElement>('[data-page-surface-corner-close]')!;
	assert.equal(painted.hasAttribute("data-page-surface-frame"), true);
	assert.equal(plan.hasAttribute("data-page-surface-frame"), true);
	assert.equal(pluginClose.className, planClose.className, "both use the same pinned close button appearance and location");
	assert.equal(plan.hasAttribute("inert"), true);
	assert.ok(Number(painted.style.zIndex) > Number(plan.style.zIndex));
	assert.equal(f.controller.isElementEligible(companion), true);
	assert.equal(f.controller.getTopLayerFor(companion), null);
	assert.equal(f.controller.getPortalContainer(pluginClose), pluginRoot.querySelector('[data-interaction-popup-host]'));
	await act(async () => painted.click());
	assert.equal(closes, 0, "the plugin cover has no backdrop dismissal");
	await act(async () => pluginClose.click());
	assert.equal(closes, 1); assert.equal(pluginRoot.isConnected, false);
	assert.equal(plan.isConnected, true);
	assert.equal(plan.hasAttribute("inert"), false);
	assert.equal(f.controller.getTopLayer(), planLayer);
	await act(async () => planClose.click());
	assert.equal(plan.isConnected, false);
	assert.equal(f.controller.getTopLayer(), null);
	assert.equal(f.controller.isElementEligible(companion), true);
}));

for (const place of ["full-page view", "floating window"] as const) {
	it(`a popover from a shadow root in a ${place} opens, is covered by another view and closes with its own`, async () => withFixture(async f => {
		const caller = new AbortController();
		const anchor = document.createElement("button"); anchor.textContent = "Shadow tool";
		const content: PluginUiContent = container => {
			const host = document.createElement("div"); container.append(host);
			host.attachShadow({ mode: "open" }).append(anchor);
		};
		let owner!: { dispose(): void };
		if (place === "full-page view") owner = await f.open("Owner", content);
		else await act(async () => { owner = f.ui.openFloatingWindow({ title: "Owner", content }, { signal: caller.signal }); });
		const popup = () => document.querySelector<HTMLElement>('[data-testid="plugin-popover"]');
		let closes = 0;
		await act(async () => { f.ui.openPopover(anchor, { title: "Tool", content: document.createElement("div"), onClose: () => { closes++; } }, { signal: caller.signal }); });
		assert.ok(popup(), "the popover opens");
		assert.equal(popup()!.hasAttribute("inert"), false);
		const cover = await f.open("Another view");
		assert.equal(popup()?.hasAttribute("inert"), true, "covered with its page");
		await act(async () => cover.dispose());
		// A floating window only holds its keys while focus is in it.
		if (place === "full-page view") assert.equal(popup()?.hasAttribute("inert"), false);
		await act(async () => owner.dispose());
		assert.equal(popup(), null, "it closes with its view");
		assert.equal(closes, 0, "as disposal, not as a user close");
	}));
}

it("surface-owned menus/dialogs have explicit interaction ownership and one-Escape behavior", async () => withFixture(async f => {
	await f.open("Owner", container => { const button = document.createElement("button"); button.dataset.anchor = ""; button.textContent = "Open"; container.append(button); });
	const anchor = document.querySelector<HTMLElement>("[data-anchor]")!; anchor.focus();
	const owner = f.controller.getTopLayer()!;
	await act(async () => f.ui.openMenu(anchor, { items: [{ key: "one", label: "One", onSelect() {} }] }, { signal: new AbortController().signal }));
	assert.equal(f.controller.getTopLayer()?.ownerId, owner.id);
	await f.escape();
	assert.equal(f.controller.getTopLayer()?.id, owner.id); assert.ok(surface("Owner"));
	anchor.focus();
	await act(async () => f.ui.openDialog({ title: "Owned dialog", content: document.createElement("div") }, { signal: new AbortController().signal }));
	assert.equal(f.controller.getActiveModal()?.ownerId, owner.id);
	await f.escape();
	assert.equal(f.controller.getActiveModal(), null); assert.ok(surface("Owner"));
}));

for (const expiry of ["dispose", "leave"] as const) {
	it(`anchored menu with independent live owner/caller expires on surface ${expiry}, without close notification or global ghost`, async () => withFixture(async f => {
		const menuOwner = new AbortController(), caller = new AbortController();
		const otherUi = f.store.createUi({ signal: menuOwner.signal });
		let closes = 0;
		const anchor = document.createElement("button"); anchor.textContent = "Owned menu";
		const parent = await f.open("Menu parent", anchor);
		await act(async () => otherUi.openMenu(anchor, { onClose() { closes++; }, items: [{ key: "one", label: "One", onSelect() {} }] }, { signal: caller.signal }));
		assert.equal(f.controller.getTopLayer()?.kind, "popup"); assert.equal(f.store.getSnapshot().length, 2);
		if (expiry === "dispose") await act(async () => parent.dispose());
		else await f.render({ active: false });
		assert.equal(menuOwner.signal.aborted, false); assert.equal(caller.signal.aborted, false);
		assert.equal(closes, 0, "parent teardown is disposal, not a fabricated user close");
		assert.equal(f.store.getSnapshot().length, 0);
		assert.equal(f.controller.getTopLayer(), null);
		assert.equal(document.querySelector("[data-testid='plugin-menu']"), null);
		assert.equal(document.querySelector("[data-lh-menu]"), null);
		// A plugin callback that ignored its old surface signal and resumes late
		// cannot create a new globally portaled popup from the detached anchor.
		await act(async () => {
			await Promise.resolve();
			const stale = otherUi.openMenu(anchor, { onClose() { closes++; }, items: [] }, { signal: caller.signal });
			stale.update({ label: "Too late" }); stale.dispose();
		});
		assert.equal(f.store.getSnapshot().length, 0); assert.equal(f.controller.getTopLayer(), null); assert.equal(closes, 0);
		if (expiry === "leave") await f.render({ active: true });
		await f.open("Replacement menu parent", anchor);
		await act(async () => otherUi.openMenu(anchor, { items: [], onClose() { closes++; } }, { signal: caller.signal }));
		assert.equal(document.querySelectorAll('[role="menu"]').length, 1, "the exact reused anchor has no expired registration");
		await act(async () => otherUi.openMenu(anchor, { items: [] }, { signal: caller.signal }));
		assert.equal(document.querySelectorAll('[role="menu"]').length, 0); assert.equal(closes, 1);
	}));
}

for (const newer of ["plugin", "native"] as const) {
	it(`owned popup and passive tooltip paint above their frame but below a newer ${newer} view`, async () => withFixture(async f => {
		const slot = document.createElement("div");
		await f.open("Older frame", slot);
		const older = surface("Older frame"), olderFrame = frame(older);
		await f.render({ tooltipContainer: slot });
		const hint = document.querySelector<HTMLElement>("[data-slot='tooltip-content']")!;
		assert.ok(hint, "real passive TooltipContent mounted");
		const host = older.querySelector<HTMLElement>("[data-interaction-popup-host]")!;
		assert.equal(hint.closest("[data-interaction-popup-host]"), host);
		assert.equal(olderFrame.contains(hint), false, "popup host is outside the blurred/clipping visual frame");
		assert.equal(host.parentElement, olderFrame.parentElement);
		assert.equal(older.style.display, "contents", "semantic boundary does not establish another paint context");
		assert.equal(Number(host.style.zIndex), Number(olderFrame.style.zIndex));
		assert.equal(olderFrame.nextElementSibling, host, "same integer rank, host after frame, puts even z-50 tooltips above frame");
		assert.ok(Number.isInteger(Number(host.style.zIndex)));
		assert.ok(hint.classList.contains("z-50"), "tooltip's established visual styling is unchanged");
		assert.equal(f.controller.getSnapshot().length, 1, "passive tooltip adds no Escape owner");
		const anchor = slot.querySelector<HTMLElement>("button")!;
		await act(async () => f.ui.openMenu(anchor, { items: [{ key: "one", label: "One", onSelect() {} }] }, { signal: new AbortController().signal }));
		const menu = document.querySelector<HTMLElement>("[data-testid='plugin-menu']")!;
		assert.equal(menu.closest("[data-interaction-popup-host]"), host);
		assert.equal(f.controller.getTopLayer()?.kind, "popup");
		if (newer === "plugin") await f.open("Newer frame");
		else await f.render({ nativeView: true });
		const newerFrame = newer === "plugin" ? frame(surface("Newer frame")) : document.querySelector<HTMLElement>("[data-native-view]")!;
		assert.ok(Number(newerFrame.style.zIndex) > Number(host.style.zIndex), "new view paints above the entire old owned popup/tooltip host");
		assert.ok(host.contains(menu) && host.contains(hint), "covered overlays remain mounted in their older paint context");
		assert.equal(f.controller.getTopLayer()?.kind, "view", "logical foreground matches the higher painted view");
		assert.equal(f.controller.isElementEligible(menu), false);
		assert.equal(f.controller.isElementEligible(hint), false);
	}));
}

it("the shared panel retains inactive native and plugin bodies, reselects them, and never covers the main page", async () => withFixture(async f => {
	await f.render({ dockedHelper: true });
	const boundary = findSurfaceBoundary(f.target())!;
	const native = document.querySelector<HTMLElement>("[data-testid='side-thread-panel']")!;
	const helperInput = native.querySelector<HTMLTextAreaElement>("textarea")!;
	helperInput.value = "Docked draft";
	assert.equal(boundary.rightPanel!.region.parentElement, boundary.frame);
	assert.equal(boundary.body.contains(boundary.rightPanel!.region), false);
	assert.equal(document.querySelectorAll("[role='tab']").length, 1);
	assert.equal(document.querySelector('[data-right-panel-header] [role="tab"]')?.textContent, "Side question");
	assert.ok(document.querySelector('[data-right-panel-header] [aria-label="Float side conversation"]'));
	assert.equal(native.querySelector('[data-testid="side-thread-header"]'), null);
	assert.ok(document.querySelector('[data-right-panel-header] [aria-label="Close side conversation"]'));
	assert.equal(document.querySelectorAll('[aria-label="Close side conversation"]').length, 1);
	let mounts = 0, cleanups = 0, closes = 0;
	const otherLifetime = new AbortController();
	const other = f.store.createUi({ signal: otherLifetime.signal });
	let first!: ReturnType<PluginUi["openSidePanel"]>;
	await act(async () => {
		first = f.ui.openSidePanel(f.target(), { title: "Reader", content(container) {
			mounts++; const input = document.createElement("input"); input.setAttribute("aria-label", "Reader draft"); container.append(input);
			return () => { cleanups++; };
		}, onClose() { closes++; } }, { signal: f.lifetime.signal });
	});
	const reader = document.querySelector<HTMLInputElement>("[aria-label='Reader draft']")!;
	reader.value = "Unsaved annotation";
	assert.equal(isInteractionScopeEligible(reader, f.controller), true);
	assert.equal(isInteractionScopeEligible(helperInput, f.controller), false);
	assert.equal(isInteractionScopeEligible(document.querySelector("[data-native-input]"), f.controller), true);
	assert.equal(f.controller.getTopLayer(), null);
	assert.equal(native.querySelector('[aria-label="Close side conversation"]'), null, "multi-entry tabs supply the only X for native and plugin entries");
	const tabCloses = document.querySelectorAll('[data-right-panel-tab-close]');
	assert.equal(tabCloses.length, 2);
	for (const close of tabCloses) assert.ok(close.querySelector('svg.lucide-x[aria-hidden="true"]'));
	const tab = (title: string) => [...document.querySelectorAll<HTMLButtonElement>("[role='tab']")].find(button => button.textContent === title)!;
	await act(async () => tab("Side question").click());
	assert.equal(isInteractionScopeEligible(helperInput, f.controller), true);
	assert.equal(isInteractionScopeEligible(reader, f.controller), false);
	assert.equal(helperInput.value, "Docked draft");
	await act(async () => tab("Reader").click());
	assert.equal(reader.value, "Unsaved annotation");
	assert.equal(mounts, 1); assert.equal(cleanups, 0);
	await act(async () => { other.openSidePanel({ title: "Notebook", content: document.createElement("div") }, { signal: otherLifetime.signal }); });
	assert.equal(tab("Notebook").getAttribute("aria-selected"), "true");
	assert.equal(document.querySelectorAll("[role='tab']").length, 3);
	await act(async () => otherLifetime.abort());
	assert.equal(tab("Reader").getAttribute("aria-selected"), "true", "unloading another owner restores most recently selected tab");
	await act(async () => first.update({ title: "Renamed reader", onClose() { closes += 2; } }));
	assert.ok(tab("Renamed reader"));
	await act(async () => document.querySelector<HTMLButtonElement>("[aria-label='Close Renamed reader']")!.click());
	assert.equal(closes, 2); assert.equal(cleanups, 1);
	assert.equal(document.querySelectorAll("[role='tab']").length, 1);
	assert.equal(native.querySelector("textarea"), helperInput);
	assert.equal(isInteractionScopeEligible(helperInput, f.controller), true);
	first.dispose(); assert.equal(closes, 2);
}));

for (const nested of [false, true]) it(`panel-owned ${nested ? "nested " : ""}portaled popup retains Escape beside newer main cover`, async () => withFixture(async f => {
	let menuCloses = 0;
	const anchor = document.createElement("button"); anchor.textContent = "Menu";
	await act(async () => { f.ui.openSidePanel({ title: "Panel", content: anchor }, { signal: f.lifetime.signal }); });
	await act(async () => { f.ui.openMenu(anchor, { items: [{ key: "one", label: "One", onSelect() {} }], onClose() { menuCloses++; } }, { signal: f.lifetime.signal }); });
	const first = document.querySelector<HTMLElement>('[data-testid="plugin-menu"]')!;
	const firstItem = first.querySelector<HTMLElement>('[role="menuitem"]')!;
	if (nested) await act(async () => { f.ui.openMenu(firstItem, { items: [{ key: "two", label: "Two", onSelect() {} }], onClose() { menuCloses++; } }, { signal: f.lifetime.signal }); });
	const menu = [...document.querySelectorAll<HTMLElement>('[data-testid="plugin-menu"]')].at(-1)!;
	assert.equal(f.controller.getTopLayer()?.kind, "popup");
	assert.equal(menu.closest('[data-right-panel]'), null, "actual popup portal is outside physical panel");
	const cover = await f.open("Newer main", inputContent("Main cover field"));
	assert.ok(menu.isConnected); assert.equal(menu.closest('[inert]'), null);
	const item = menu.querySelector<HTMLElement>('[role="menuitem"]')!;
	item.focus(); assert.equal(document.activeElement, item);
	assert.equal(f.controller.getTopLayerFor(anchor)?.kind, "popup");
	assert.equal(f.controller.getTopLayerFor(item)?.rootRef.current, f.controller.ownerOf(item)?.rootRef.current);
	assert.equal(isInteractionScopeEligible(item, f.controller), true, "portaled item retains its panel origin");
	const coverField = document.querySelector<HTMLElement>('[aria-label="Main cover field"]')!;
	assert.equal(f.controller.getTopLayerFor(coverField)?.kind, "view", "unrelated main event still belongs to main cover");
	const event = new window.Event("keydown", { bubbles: true, cancelable: true });
	Object.defineProperties(event, { key: { value: "Escape" }, target: { value: item } });
	await act(async () => { f.controller.captureKeyDown(event as KeyboardEvent); f.controller.dispatchEscape(event as KeyboardEvent); });
	assert.equal(menuCloses, 1, "Escape in visible panel popup cannot close unrelated main cover");
	assert.ok(document.querySelector('[data-plugin-session-surface][aria-label="Newer main"]'));
	assert.equal(menu.isConnected, false);
	if (nested) assert.equal(first.isConnected, true);
	await act(async () => cover.dispose());
}));

it("covered main-origin popups cannot own companion Tab or Escape, while visible popups retain priority", async () => withFixture(async f => {
	let closed = 0;
	const panelField = document.createElement("input");
	const anchor = document.createElement("button"); anchor.textContent = "Older menu";
	await act(async () => { f.ui.openSidePanel({ title: "Panel", content(container) { container.append(panelField); } }, { signal: f.lifetime.signal }); });
	await f.open("Older main surface", anchor);
	await act(async () => { f.ui.openMenu(anchor, { items: [{ key: "one", label: "One", onSelect() {} }], onClose() { closed++; } }, { signal: f.lifetime.signal }); });
	const menu = document.querySelector<HTMLElement>('[data-testid="plugin-menu"]')!;
	assert.equal(f.controller.getTopLayer()?.kind, "popup");
	assert.equal(f.controller.getTopLayerFor(panelField)?.kind, "popup", "visible main popup retains priority");
	await f.open("Newer main surface");
	assert.equal(f.controller.getTopLayer()?.kind, "view");
	assert.equal(f.controller.isElementEligible(menu), false);
	assert.ok(menu.closest("[inert]"), "covered popup stays mounted inside its original main surface");
	assert.equal(isInteractionScopeEligible(panelField, f.controller), true);
	panelField.focus(); assert.equal(document.activeElement, panelField);
	const tab = new window.Event("keydown", { bubbles: true, cancelable: true });
	Object.defineProperties(tab, { key: { value: "Tab" }, target: { value: panelField } });
	f.controller.captureKeyDown(tab as KeyboardEvent);
	assert.equal(f.controller.getEventOwner(tab as KeyboardEvent), null, "covered popup does not intercept Tab");
	assert.equal(tab.defaultPrevented, true);
	const escape = new window.Event("keydown", { bubbles: true, cancelable: true });
	Object.defineProperties(escape, { key: { value: "Escape" }, target: { value: panelField } });
	await act(async () => { f.controller.captureKeyDown(escape as KeyboardEvent); f.controller.dispatchEscape(escape as KeyboardEvent); });
	assert.equal(f.controller.getEventOwner(escape as KeyboardEvent), null);
	assert.equal(closed, 0, "Escape from companion cannot dismiss invisible main popup");
	assert.ok(menu.isConnected);
}));

it("a side panel stays eligible beside main-only covers, obeys global modal eligibility and expires across hide-retained navigation", async () => withFixture(async f => {
	let cleanups = 0, closes = 0;
	const token = f.target();
	const props = { title: "Reference", content(container: HTMLElement) { const input = document.createElement("input"); input.dataset.panelField = ""; container.append(input); return () => { cleanups++; }; }, onClose() { closes++; } };
	await act(async () => { f.ui.openSidePanel(props, { signal: f.lifetime.signal }); });
	const input = document.querySelector<HTMLElement>("[data-panel-field]")!;
	assert.equal(isInteractionScopeEligible(input, f.controller), true);
	const cover = await f.open("Cover main only");
	assert.equal(isInteractionScopeEligible(input, f.controller), true);
	assert.equal(isInteractionScopeEligible(document.querySelector("[data-native-input]"), f.controller), false);
	input.focus();
	assert.equal(f.controller.getTopLayerFor(input), null);
	await act(async () => cover.dispose());
	assert.equal(document.activeElement, input, "main cover cleanup cannot steal companion focus");
	assert.equal(isInteractionScopeEligible(input, f.controller), true);
	await f.render({ settings: true });
	assert.equal(isInteractionScopeEligible(input, f.controller), false);
	await f.render({ settings: false });
	assert.equal(isInteractionScopeEligible(input, f.controller), true);
	await f.render({ active: false, retainedHidden: true });
	assert.equal(cleanups, 1); assert.equal(closes, 0);
	assert.throws(() => f.ui.openSidePanel(token, props, { signal: f.lifetime.signal }), /no longer active/);
	await f.render({ active: true, retainedHidden: false });
	assert.notEqual(f.target(), token); assert.equal(document.querySelector("[data-panel-field]"), null);
}));

it("hide/show retains live native and plugin entries, retires popup focus, and closes exact inactive tabs", async () => withFixture(async f => {
	await f.render({ dockedHelper: true });
	const state = findSurfaceBoundary(f.target())!.rightPanel!;
	const reveal = document.querySelector<HTMLButtonElement>("[data-right-panel-reveal]")!;
	const native = state.getSnapshot().entries[0]!;
	const nativeInput = native.root.querySelector<HTMLTextAreaElement>("textarea")!;
	const anchor = document.createElement("button"); anchor.textContent = "Menu anchor";
	let cleanups = 0, closes = 0;
	let signal!: AbortSignal;
	await act(async () => { f.ui.openSidePanel({ title: "Reader", content(container, lifetime) { signal = lifetime; container.append(anchor); return () => { cleanups++; }; }, onClose() { closes++; } }, { signal: f.lifetime.signal }); });
	const reader = state.getSnapshot().entries[1]!;
	assert.equal(reveal.hidden, true);
	await act(async () => { f.ui.openMenu(anchor, { items: [{ key: "a", label: "A", onSelect() {} }] }, { signal: f.lifetime.signal }); });
	document.querySelector<HTMLElement>('[role="menuitem"]')!.focus();
	await act(async () => state.hide());
	assert.equal(state.region.hidden, true); assert.equal(reveal.hidden, false);
	assert.ok(state.region.hasAttribute('data-right-panel-motion'));
	assert.ok(reveal.hasAttribute('data-right-panel-motion'));
	assert.ok(state.region.hasAttribute('inert'), 'paint-only animation never delays eligibility');
	assert.equal(document.activeElement, reveal, "popup retirement restores to the reveal control");
	assert.equal(document.querySelector('[role="menuitem"]'), null);
	assert.equal(isInteractionScopeEligible(anchor, f.controller), false);
	assert.equal(signal.aborted, false); assert.equal(cleanups, 0); assert.equal(closes, 0);
	await act(async () => reveal.click());
	assert.equal(state.region.hidden, false); assert.equal(reveal.hidden, true);
	assert.equal(state.getSnapshot().active, reader.id);
	assert.ok(state.region.hasAttribute('data-right-panel-motion'));
	assert.equal(document.activeElement, reader.root);
	assert.equal(isInteractionScopeEligible(anchor, f.controller), true);
	await act(async () => state.hide());
	await act(async () => state.select(native.id));
	assert.equal(state.region.hidden, false); assert.equal(nativeInput.value, "Docked draft");
	assert.equal(nativeInput, native.root.querySelector("textarea"));
	await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close Reader"]')!.click());
	assert.equal(state.getSnapshot().active, native.id, "inactive close does not select it");
	assert.equal(closes, 1); assert.equal(cleanups, 1); assert.equal(signal.aborted, true);
	assert.equal(state.region.hasAttribute('data-right-panel-motion'), false, 'X never animates');
	await act(async () => state.hide());
	await act(async () => { f.ui.openSidePanel({ title: "Fresh", content: inputContent("Fresh field") }, { signal: f.lifetime.signal }); });
	assert.equal(state.region.hidden, false, "explicit new open reveals the companion");
	assert.equal(state.getSnapshot().entries.find(e => e.id === state.getSnapshot().active)?.title, "Fresh");
	await act(async () => state.hide());
	assert.equal(reveal.hidden, false);
	await f.render({ dockedHelper: false });
	await act(async () => state.getSnapshot().entries[0]!.close());
	assert.equal(reveal.hidden, true, "last entry removed while hidden removes the reopen control");
	assert.equal(state.getSnapshot().entries.length, 0);
}));

it("desktop suppression retains entries and popup focus rules without changing explicit visibility intent", async () => withFixture(async f => {
	await f.render({ dockedHelper: true });
	const state = findSurfaceBoundary(f.target())!.rightPanel!;
	const reveal = document.querySelector<HTMLButtonElement>("[data-right-panel-reveal]")!;
	const native = state.getSnapshot().entries[0]!;
	const input = native.root.querySelector<HTMLTextAreaElement>("textarea")!;
	let expands = 0, cleanups = 0, closes = 0;
	let signal!: AbortSignal;
	const anchor = document.createElement("button");
	await act(async () => { f.ui.openSidePanel({ title: "Reader", content(container, lifetime) { signal = lifetime; container.append(anchor); return () => { cleanups++; }; }, onClose() { closes++; } }, { signal: f.lifetime.signal }); });
	const reader = state.getSnapshot().entries[1]!;
	await act(async () => { f.ui.openMenu(anchor, { items: [{ key: "a", label: "A", onSelect() {} }] }, { signal: f.lifetime.signal }); });
	document.querySelector<HTMLElement>('[role="menuitem"]')!.focus();
	await act(async () => state.setNarrow(true, () => { expands++; }));
	assert.equal(state.region.hidden, true); assert.equal(reveal.hidden, false);
	assert.equal(state.region.hasAttribute('data-right-panel-motion'), false, 'automatic suppression is immediate');
	assert.equal(document.activeElement, reveal);
	assert.equal(document.querySelector('[role="menuitem"]'), null);
	assert.equal(isInteractionScopeEligible(anchor, f.controller), false);
	assert.equal(signal.aborted, false); assert.equal(cleanups, 0); assert.equal(closes, 0);
	assert.equal(expands, 0, "automatic suppression never expands the desktop");
	await act(async () => reveal.click());
	assert.equal(expands, 1); assert.equal(state.region.hidden, true, "request does not pretend space already exists");
	await act(async () => state.setNarrow(false));
	assert.equal(state.region.hidden, false); assert.equal(reveal.hidden, true);
	assert.equal(document.activeElement, reader.root); assert.equal(isInteractionScopeEligible(anchor, f.controller), true);
	await act(async () => state.hide());
	await act(async () => state.setNarrow(true)); await act(async () => state.setNarrow(false));
	assert.equal(state.region.hidden, true, "explicit hide survives narrower and wider frames");
	await act(async () => state.setNarrow(true, () => { expands++; }));
	await act(async () => reveal.click());
	assert.equal(expands, 2);
	await act(async () => state.setNarrow(false));
	assert.equal(state.region.hidden, false, "reveal while cramped updates open intent");
	await act(async () => state.hide()); await act(async () => state.setNarrow(true));
	await act(async () => { f.ui.openSidePanel({ title: "Fresh", content: inputContent("Fresh field") }, { signal: f.lifetime.signal }); });
	assert.equal(state.region.hidden, true); assert.equal(expands, 2, "automatic entry open does not expand");
	await act(async () => state.setNarrow(false));
	assert.equal(state.region.hidden, false); assert.equal(state.getSnapshot().entries.find(e => e.id === state.getSnapshot().active)?.title, "Fresh");
	await act(async () => state.select(native.id));
	assert.equal(input, native.root.querySelector("textarea")); assert.equal(input.value, "Docked draft");
	assert.equal(signal.aborted, false); assert.equal(cleanups, 0); assert.equal(closes, 0);
}));

it("hiding native companion blocks capture commands without finishing an existing destination", async () => withFixture(async f => {
	let toggles = 0, finishes = 0;
	await f.render({ dockedHelper: true, dictation: { phase: "recording", active: true, blocked: false, error: null, clearError() {}, toggle() { toggles++; }, async finish() { finishes++; } } });
	const state = findSurfaceBoundary(f.target())!.rightPanel!;
	const button = document.querySelector<HTMLButtonElement>('[data-testid="side-dictation-toggle"]')!;
	const cover = await f.open("Main-only cover");
	await act(async () => button.click());
	assert.equal(toggles, 1, "main cover does not block active native companion");
	await act(async () => state.hide());
	await act(async () => button.click());
	assert.equal(toggles, 1, "hidden side destination cannot initiate or stop capture");
	assert.equal(finishes, 0, "hide is not close or capture retirement");
	await act(async () => state.show());
	assert.equal(button, document.querySelector('[data-testid="side-dictation-toggle"]'));
	assert.equal(button.getAttribute("aria-pressed"), "true");
	await f.render({ settings: true });
	await act(async () => button.click());
	assert.equal(toggles, 1, "global modal owns interaction");
	await f.render({ settings: false });
	await act(async () => button.click());
	assert.equal(toggles, 2);
	await act(async () => cover.dispose());
}));

it("panel-origin Mod+Enter never captures the native plugin question submit, including inactive tab targets", async () => withFixture(async f => {
	await act(async () => { f.ui.openSidePanel({ title: "Editor", content: inputContent("Editor field") }, { signal: f.lifetime.signal }); });
	const field = document.querySelector<HTMLElement>("[aria-label='Editor field']")!;
	let submits = 0;
	const release = ownPluginQuestionKeys({ eligible: () => true, card: () => true, contains: () => false, key: () => "pass", submit: () => { submits++; }, cycle() {} });
	const key = (target: HTMLElement) => {
		const event = new window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(event, { key: "Enter", ctrlKey: true, target });
		capturePluginQuestionKey(event as KeyboardEvent);
	};
	try {
		key(field); assert.equal(submits, 0);
		await act(async () => { f.ui.openSidePanel({ title: "Other", content: document.createElement("div") }, { signal: f.lifetime.signal }); });
		key(field); assert.equal(submits, 0);
		key(document.querySelector<HTMLElement>("[data-native-input]")!); assert.equal(submits, 1);
	} finally { release(); }
}));

it("a panel-owned menu expires on tab hide even with an independent caller signal", async () => withFixture(async f => {
	const anchor = document.createElement("button"); anchor.textContent = "Menu anchor";
	let closes = 0;
	await act(async () => { f.ui.openSidePanel({ title: "Menu tab", content: anchor }, { signal: f.lifetime.signal }); });
	await act(async () => { f.ui.openMenu(anchor, { items: [{ key: "one", label: "One", onSelect() {} }], onClose() { closes++; } }, { signal: f.lifetime.signal }); });
	assert.ok(document.querySelector("[data-testid='plugin-menu']"));
	await act(async () => { f.ui.openSidePanel({ title: "Second tab", content: document.createElement("div") }, { signal: f.lifetime.signal }); });
	assert.equal(document.querySelector("[data-testid='plugin-menu']"), null);
	assert.equal(closes, 0, "tab expiry is not an invented user-close callback");
	await act(async () => { f.ui.openMenu(anchor, { items: [{ key: "one", label: "One", onSelect() {} }] }, { signal: f.lifetime.signal }); });
	assert.equal(document.querySelector("[data-testid='plugin-menu']"), null, "a retained inactive anchor cannot reopen a menu");
}));

it("opening, selecting and closing a companion transfers focus from its retiring portaled menu, not the page", async () => withFixture(async f => {
	await f.render({ dockedHelper: true });
	const state = findSurfaceBoundary(f.target())!.rightPanel!;
	const anchor = document.createElement("button"); anchor.textContent = "Reader menu";
	let reader!: PluginWidgetHandle<PluginSidePanelProps>;
	let other!: typeof reader;
	await act(async () => { reader = f.ui.openSidePanel({ title: "Reader", content: anchor }, { signal: f.lifetime.signal }); });
	const readerEntry = state.getSnapshot().entries.find(entry => entry.title === "Reader")!;
	const native = state.getSnapshot().entries.find(entry => entry.title === "Side question")!;
	const focusMenu = async () => {
		await act(async () => { f.ui.openMenu(anchor, { items: [{ key: "one", label: "One", onSelect() {} }] }, { signal: f.lifetime.signal }); });
		const item = document.querySelector<HTMLElement>("[role='menuitem']")!;
		item.focus(); assert.equal(document.activeElement, item);
	};
	const assertActiveFocus = () => {
		const active = state.getSnapshot().entries.find(entry => entry.id === state.getSnapshot().active)!;
		assert.equal(document.activeElement === active.root, true, `focus belongs to ${active.title}`);
		assert.equal(document.querySelector("[role='menu']"), null);
	};
	await focusMenu();
	await act(async () => { other = f.ui.openSidePanel({ title: "Newer", content: document.createElement("div") }, { signal: f.lifetime.signal }); });
	assertActiveFocus();
	await act(async () => state.select(readerEntry.id));
	await focusMenu();
	await act(async () => state.select(native.id)); assertActiveFocus();
	await act(async () => state.select(readerEntry.id));
	await focusMenu();
	await act(async () => reader.dispose()); assertActiveFocus();
	await act(async () => other.dispose());
}));

it("nested popup ownership follows anchors through portals and deferred restore yields to newer focus/layers", async () => withFixture(async f => {
	await f.render({ dockedHelper: true });
	const state = findSurfaceBoundary(f.target())!.rightPanel!;
	const anchor = document.createElement("button"); anchor.textContent = "Anchor";
	await act(async () => { f.ui.openSidePanel({ title: "Reader", content: anchor }, { signal: f.lifetime.signal }); });
	const reader = state.getSnapshot().entries.find(entry => entry.title === "Reader")!;
	const native = state.getSnapshot().entries.find(entry => entry.title === "Side question")!;
	const parent = document.createElement("div"), child = document.createElement("div"), nestedAnchor = document.createElement("button"), field = document.createElement("button");
	parent.append(nestedAnchor); child.append(field); document.body.append(parent, child);
	let retireParent!: () => void, retireChild!: () => void;
	const requested: string[] = [];
	const open = async () => act(async () => {
		retireParent = f.controller.register({ id: "parent-menu", kind: "popup", rootRef: { current: parent }, anchorRef: { current: anchor }, onClose: () => { requested.push("parent"); return "pending"; } });
		retireChild = f.controller.register({ id: "child-menu", kind: "popup", rootRef: { current: child }, anchorRef: { current: nestedAnchor }, ownerId: "parent-menu", onClose: () => { requested.push("child"); return "pending"; } });
		field.focus();
	});
	await open();
	await act(async () => state.select(native.id));
	assert.deepEqual(requested, ["child", "parent"]);
	await act(async () => { retireChild(); retireParent(); });
	assert.equal(document.activeElement === native.root, true);
	await act(async () => state.select(reader.id)); await open();
	await act(async () => state.select(native.id));
	const user = document.querySelector<HTMLElement>("[data-native-input]")!;
	user.focus();
	await act(async () => { retireChild(); retireParent(); });
	assert.equal(document.activeElement === user, true, "late retirement cannot override user focus");
	await act(async () => state.select(reader.id)); await open();
	await act(async () => state.select(native.id));
	await f.render({ settings: true });
	const settings = document.querySelector<HTMLElement>("[data-settings-input]")!; settings.focus();
	await act(async () => { retireChild(); retireParent(); });
	assert.equal(document.activeElement === settings, true, "a newer modal owns focus");
	parent.remove(); child.remove();
}));

for (const reenter of [false, true]) it(`last-panel popup retirement cannot restore focus after exact page expiry${reenter ? " and retained-DOM reentry" : ""}`, async () => withFixture(async f => {
	const boundary = findSurfaceBoundary(f.target())!;
	const state = boundary.rightPanel!;
	const opener = document.createElement("button"); document.body.append(opener); opener.focus();
	const anchor = document.createElement("button");
	let panel!: PluginWidgetHandle<PluginSidePanelProps>;
	await act(async () => { panel = f.ui.openSidePanel({ title: "Last panel", content: anchor }, { signal: f.lifetime.signal }); });
	const popup = document.createElement("div"), item = document.createElement("button"); popup.append(item); document.body.append(popup);
	let unregister!: () => void;
	await act(async () => {
		unregister = f.controller.register({ id: "retiring-menu", kind: "popup", rootRef: { current: popup }, anchorRef: { current: anchor }, onClose: () => "pending" });
		item.focus();
	});
	await act(async () => panel.dispose());
	assert.equal(state.getSnapshot().entries.length, 0);
	assert.equal(f.controller.getLayer("retiring-menu") !== undefined, true);
	await f.render({ active: false, retainedHidden: true });
	assert.equal(boundary.signal.aborted, true);
	assert.equal(state.region.isConnected, true, "Activity retains the region after its page expires");
	if (reenter) {
		await f.render({ active: true, retainedHidden: false });
		const successor = findSurfaceBoundary(f.target())!;
		assert.notEqual(successor.signal, boundary.signal);
		assert.equal(successor.rightPanel === state, true, "new boundary reuses retained region");
		await act(async () => { f.ui.openSidePanel({ title: "Successor", content: document.createElement("div") }, { signal: f.lifetime.signal }); });
	}
	await act(async () => { unregister(); popup.remove(); });
	assert.equal(document.activeElement === opener, false, "expired panel must not steal focus to a global opener");
	assert.equal(state.region.contains(document.activeElement), false, "nor focus a newly active panel in a later boundary");
	opener.remove();
}));

it("targetless panels can be opened from an immediate plugin view mount; late cleanup is fenced to its exact page", async () => {
	let finish!: (cleanup: () => void) => void, cleanups = 0, closes = 0;
	await withFixture(async f => {
		assert.ok(document.querySelector("[aria-label='Immediate panel']"));
		await f.render({ active: false });
		assert.equal(document.querySelector("[aria-label='Immediate panel']"), null);
		await act(async () => finish(() => { cleanups++; }));
		assert.equal(cleanups, 1); assert.equal(closes, 0);
	}, ui => { ui.openSidePanel({ title: "Immediate panel", content() { return new Promise(resolve => { finish = resolve; }); }, onClose() { closes++; } }, { signal: new AbortController().signal }); });
});

it("shared control focus handles compose with active, hidden and expired companion lifetimes", async () => withFixture(async f => {
	await f.render({ dockedHelper: true });
	const state = findSurfaceBoundary(f.target())!.rightPanel!;
	let select!: ReturnType<PluginUi["mountSelect"]>, toggle!: ReturnType<PluginUi["mountToggle"]>, options!: ReturnType<PluginUi["mountOptionList"]>;
	let nestedSignal!: AbortSignal, changes = 0, closes = 0;
	const content = (container: HTMLElement, signal: AbortSignal) => {
		nestedSignal = signal;
		select = f.ui.mountSelect(container, { label: "Example select", value: "a", options: [{ value: "a", label: "A" }, { value: "b", label: "B" }], onChange() { changes++; } }, { signal });
		toggle = f.ui.mountToggle(container, { label: "Example toggle", checked: false, onChange() { changes++; } }, { signal });
		options = f.ui.mountOptionList(container, { label: "Example options", mode: "single", options: [{ key: "a", label: "A" }, { key: "b", label: "B" }], selected: ["a"], onChange() { changes++; } }, { signal });
	};
	const open = async () => act(async () => { f.ui.openSidePanel({ title: "Shared controls", content, onClose() { closes++; } }, { signal: f.lifetime.signal }); });
	await open();
	const entry = state.getSnapshot().entries.find(entry => entry.title === "Shared controls")!;
	const native = state.getSnapshot().entries.find(entry => entry.title === "Side question")!;
	select.focus(); assert.equal(document.activeElement, entry.root.querySelector("button[data-thin-select]"));
	toggle.focus(); assert.equal(document.activeElement, entry.root.querySelector('[role="switch"]'));
	options.focus(); assert.equal(document.activeElement, entry.root.querySelector('[data-plugin-choice="a"]'));
	await act(async () => state.select(native.id));
	const main = document.querySelector<HTMLElement>("[data-native-input]")!; main.focus();
	select.focus(); toggle.focus(); options.focus();
	assert.equal(document.activeElement, main, "hidden widget focus is inert");
	assert.equal(nestedSignal.aborted, false, "inactive content remains mounted");
	await act(async () => state.select(entry.id));
	select.focus(); const anchor = entry.root.querySelector<HTMLElement>("button[data-thin-select]")!; assert.equal(document.activeElement, anchor);
	await act(async () => anchor.click());
	assert(document.querySelector('[role="menu"][aria-label="Example select"]'));
	await act(async () => state.select(native.id));
	assert.equal(document.querySelector('[role="menu"][aria-label="Example select"]'), null, "portaled dropdown retires with its panel entry");
	await act(async () => state.select(entry.id)); select.focus();
	await act(async () => { f.ui.openMenu(anchor, { items: [{ key: "one", label: "One", onSelect() { changes++; } }] }, { signal: f.lifetime.signal }); });
	document.querySelector<HTMLElement>('[role="menuitem"]')!.focus();
	await act(async () => state.select(native.id));
	assert.equal(document.activeElement, native.root); assert.equal(document.querySelector('[role="menuitem"]'), null);
	await act(async () => state.select(entry.id)); toggle.focus();
	await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close Shared controls"]')!.click());
	assert.equal(closes, 1); assert.equal(nestedSignal.aborted, true); assert.equal(entry.root.isConnected, false);
	main.focus(); select.focus(); toggle.focus(); options.focus(); assert.equal(document.activeElement, main); assert.equal(changes, 0);
	assert.equal(f.store.getSnapshot().length, 0, "nested widget store entries disposed with content signal");
	await open(); select.focus(); await f.render({ active: false, retainedHidden: true });
	assert.equal(nestedSignal.aborted, true); assert.equal(f.store.getSnapshot().length, 0); assert.equal(closes, 1, "departure is not user close");
	await f.render({ active: true, retainedHidden: false }); main.focus(); select.focus(); toggle.focus(); options.focus();
	assert.equal(document.activeElement, main, "expired widget handles cannot refocus or revive");
}));

it("right panel width accounts for real overlay clearance even when the ordinary ratio cannot fit its controls", () => {
	assert.equal(panelChromeMinimum(0, 16), 224);
	assert.equal(panelMinimumFrame(0), 560);
	assert.equal(panelMinimumFrame(panelChromeMinimum(0, 16)), 560);
	assert.equal(panelMinimumFrame(panelChromeMinimum(69, 16)), 613);
	assert.equal(panelMinimumFrame(panelChromeMinimum(184, 16)), 728);
	assert.equal(panelWidth(100, 640, panelChromeMinimum(138, 16)), 362);
	assert.equal(panelWidth(100, 640, panelChromeMinimum(184, 16)), 408);
	assert.equal(panelWidth(100, 320, panelChromeMinimum(69, 16)), 293);
	assert.equal(panelWidth(Infinity, 320, panelChromeMinimum(69, 16)), 293);
	assert.equal(panelWidth(352, 352, panelChromeMinimum(0, 16)), 224);
	// 928 CSS px is the sidebar's auto-close threshold. With its 288px
	// column open, the available frame is at least 640 CSS px. At smaller
	// widths (closed sidebar), desktop physical 640px / zoom is the frame.
	for (const zoom of [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]) {
		const minimum = panelChromeMinimum(138 / zoom, 16);
		for (const frame of [640 / zoom, 640]) {
			const width = panelWidth(100, frame, minimum);
			assert.ok(width >= minimum && width < frame, `usable chrome and separate main at ${zoom}x / ${frame}px`);
		}
	}
	assert.equal(panelWidth(500, 100, 300), 99, "impossible synthetic geometry stays bounded");
	assert.equal(panelWidth(500, 0, 300), 0);
});

it("right panel tabs fit naturally, shrink without reserving inactive close space, then overflow in stable order with active always visible", () => {
	const ids = ['a','b','c','d','e'];
	const natural = [82, 96, 127, 150, 180];
	const all = fitRightPanelTabs(ids, 'e', 720, 16, natural);
	assert.deepEqual([...all.visible], ids); assert.ok(all.reserveInactive);
	const shrink = fitRightPanelTabs(ids, 'e', 336, 16, natural);
	assert.deepEqual(shrink.hidden, []); assert.equal(shrink.reserveInactive, false);
	const cramped = fitRightPanelTabs(ids, 'e', 240, 16, natural);
	assert.deepEqual(ids.filter(id => cramped.visible.has(id)), ['a','b','e']);
	assert.deepEqual(cramped.hidden, ['c','d']);
	const tight = fitRightPanelTabs(ids, 'c', 115, 16, natural);
	assert.deepEqual([...tight.visible], ['c']); assert.deepEqual(tight.hidden, ['a','b','d','e']); assert.equal(tight.minWidth, 64);
	const impossible = fitRightPanelTabs(ids, 'e', 75, 16, natural);
	assert.deepEqual([...impossible.visible], ['e']); assert.equal(impossible.minWidth, 35);
});

it("right panel width clamps to actual body dimensions without negative or covering geometry", () => {
	assert.equal(panelWidth(352, 1000), 352);
	assert.equal(panelWidth(900, 1000), 680);
	assert.equal(panelWidth(120, 1000), 240);
	assert.equal(panelWidth(900, 280), 120);
	assert.equal(panelWidth(352, 0), 0);
});
