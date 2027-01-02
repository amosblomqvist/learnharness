import React, { act, useCallback, useRef } from "react";
import { keyboardFocus } from "./helpers/keyboard-focus.ts";
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { KeyboardShortcuts } from "../components/keyboard-shortcuts.tsx";
import { formatBinding, saveOverrides } from "../src/core/keyboard.ts";
import { parseHTML } from "linkedom";
import {
	InteractionLayersProvider, useInteractionLayers, type InteractionLayersController,
} from "../components/interaction-layers.tsx";
import {
	claimPluginInputFocus, dispatchFocusedPluginShortcut,
	isInteractionScopeEligible, isInputShortcutScopeEligible,
} from "../components/plugin-input-focus.ts";
import { useFieldCycle } from "../components/field-cycle.ts";
import { useEnterSubmits } from "../components/enter-submits.ts";
import { useChainNavigation, chainRow } from "../components/chain-navigation.ts";
import { QuestionDock } from "../components/question-dock.tsx";
import { createPluginUiStore, PluginUiHost } from "../components/plugin-ui-host";
import { installModalDom } from "./modal-dom";
import { ReadingThinkingField } from "../components/reading-thinking.tsx";
import { SessionFind } from "../components/session-find.tsx";
import { rightPanelState } from "../components/right-panel-state.ts";
import { registerSurfaceBoundary } from "../components/plugin-surface-targets.ts";
import { bindPluginContentScope } from "../components/plugin-content-scope";
import { ownPluginQuestionKeys } from "../components/plugin-question-keys";
import { clearFocusFlash } from "../components/arrival-flash";

let root: Root | undefined;
let cleanup: (() => void) | undefined;
function fixture(withNativeFocusEvents = false) {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	let focused: HTMLElement = dom.document.body;
	Object.defineProperty(dom.document, "activeElement", { configurable: true, get: () => focused });
	const proto = dom.window.HTMLElement.prototype;
	const originalFocus = proto.focus, originalBlur = proto.blur, originalScroll = proto.scrollIntoView;
	proto.focus = function () { focused = this; };
	proto.blur = function () { focused = dom.document.body; };
	proto.scrollIntoView = () => {};
	const style = (element: HTMLElement) => ({
		display: element.style.display || "block", visibility: element.style.visibility || "visible", opacity: element.style.opacity || "1",
		position: element.style.position || "static", overflow: element.style.overflow || "visible",
		paddingLeft: "0px", paddingRight: "0px", marginLeft: "0px", marginRight: "0px", borderLeftWidth: "0px", borderRightWidth: "0px",
	});
	const globals = {
		NodeFilter: { SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_SKIP: 3 }, getComputedStyle: style,
		React, window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element, Node: dom.window.Node, MutationObserver: dom.window.MutationObserver,
		CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	Object.assign(dom.window, { getComputedStyle: style, innerWidth: 1200 });
	// Linkedom invokes window capture listeners during bubbling. Run the
	// real capture listeners before target dispatch in key() instead.
	const keydownCapture = new Set<EventListenerOrEventListenerObject>();
	const { addEventListener: addWindowListener, removeEventListener: removeWindowListener } = dom.window;
	dom.window.addEventListener = (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
		if (type === "keydown" && options === true) keydownCapture.add(listener);
		else addWindowListener(type, listener, options);
	};
	dom.window.removeEventListener = (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => {
		if (type === "keydown" && options === true) keydownCapture.delete(listener);
		else removeWindowListener(type, listener, options);
	};
	const restoreModalDom = withNativeFocusEvents ? installModalDom(dom) : undefined;
	if (withNativeFocusEvents) Object.assign(dom.window, { getSelection: () => ({ anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0 }) });
	cleanup = () => {
		restoreModalDom?.();
		dom.window.addEventListener = addWindowListener;
		dom.window.removeEventListener = removeWindowListener;
		proto.focus = originalFocus; proto.blur = originalBlur; proto.scrollIntoView = originalScroll;
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	root = createRoot(document.querySelector("#root")!);
	let controller!: InteractionLayersController;
	function Probe() { controller = useInteractionLayers(); return null; }
	async function render(children: React.ReactNode, provided = true) {
		await act(async () => root!.render(provided ? <InteractionLayersProvider><Probe />{children}</InteractionLayersProvider> : children));
	}
	async function key(target: HTMLElement, key: string, extra: Record<string, unknown> = {}) {
		const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(event, { key, target, ...extra });
		await act(async () => {
			for (const listener of keydownCapture) {
				if (typeof listener === "function") listener.call(dom.window, event);
				else listener.handleEvent(event);
				if (event.cancelBubble) return;
			}
			target.dispatchEvent(event);
		});
		return event;
	}
	function addLayer(id: string, kind: "modal" | "popup" | "view", element: HTMLElement, anchor?: HTMLElement, ownerId?: string) {
		return controller.register({ id, kind, rootRef: { current: element }, anchorRef: { current: anchor ?? null }, ownerId, onClose: () => "blocked" });
	}
	return { dom, render, key, addLayer, controller: () => controller, focus: () => document.activeElement as HTMLElement };
}
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; cleanup?.(); cleanup = undefined; });
const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid='${id}']`)!;
function Shortcuts() {
	const router = { bfcacheId: "keyboard-fixture", back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} };
	return <AppRouterContext.Provider value={router}><KeyboardShortcuts /></AppRouterContext.Provider>;
}

it("one Escape closes only the cheat sheet's original owner and cannot reach abort fallback until the next event", async () => {
	const f = fixture(); let aborts = 0;
	await f.render(<Shortcuts />);
	const onAbort = () => { aborts++; }; window.addEventListener("lh:kbd-abort-turn", onAbort);
	try {
		await f.key(document.body, "?", { code: "Slash" });
		assert.ok(get("cheat-sheet"));
		const heading = document.querySelector<HTMLElement>("[role='heading']")!;
		assert.ok(heading); assert.equal(document.querySelector("[role='dialog']")?.getAttribute("aria-labelledby"), heading.id);
		await f.key(heading, "Escape");
		assert.equal(document.querySelector("[data-testid='cheat-sheet']"), null);
		assert.equal(aborts, 0, "closing the top layer never aborts the turn underneath");
		await f.key(document.body, "Escape"); assert.equal(aborts, 1);
	} finally { window.removeEventListener("lh:kbd-abort-turn", onAbort); }
});

it("the cheat sheet lists right-panel defaults, Toggle all Why and unbound core actions", async () => {
	const f = fixture();
	await f.render(<Shortcuts />);
	await f.key(document.body, "?", { code: "Slash" });
	const keyFor = (label: string) => [...document.querySelectorAll("[data-testid='cheat-sheet'] div")]
		.find(row => row.firstElementChild?.textContent === label)?.querySelector("kbd")?.textContent;
	assert.equal(keyFor("Toggle right panel"), formatBinding("mod+shift+b"));
	assert.equal(keyFor("Close right panel tab"), formatBinding("mod+w"));
	assert.equal(keyFor("Toggle all Why"), formatBinding("mod+y"));
	assert.equal(keyFor("Toggle all agent thinking"), "Unbound");
});

it("Shift+Tab resolves a portaled plugin origin, while rebinding still receives and claims prevented Tab", async () => {
	const f = fixture(); let thinking = 0, candidates = 0, fields = 0;
	await f.render(<><Shortcuts /><div data-testid="plugin"><button data-testid="anchor" /></div><div data-testid="popup"><input data-testid="search" onKeyDown={event => {
		if (event.key === "Tab" && !event.shiftKey) { candidates++; event.stopPropagation(); }
	}} /></div></>);
	const off = claimPluginInputFocus(get("plugin"), { cycleThinking: () => { thinking++; } });
	const remove = f.addLayer("popup", "popup", get("popup"), get("anchor"));
	const onFields = () => { fields++; }; window.addEventListener("lh:kbd-cycle-fields", onFields);
	try {
		get("search").focus();
		const shiftTab = await f.key(get("search"), "Tab", { shiftKey: true });
		assert.equal(shiftTab.defaultPrevented, true); assert.equal(thinking, 1); assert.equal(f.focus(), get("search"));
		const tab = await f.key(get("search"), "Tab");
		assert.equal(tab.defaultPrevented, true); assert.equal(candidates, 1); assert.equal(fields, 0);
	} finally { window.removeEventListener("lh:kbd-cycle-fields", onFields); off(); remove(); }
});

it("a focused editor claim consumes Tab before capture and bubble host actions", async () => {
	const f = fixture(true), store = createPluginUiStore();
	const activation = new AbortController(), mount = new AbortController();
	const reported: unknown[] = [];
	const ui = store.createUi({ signal: activation.signal, onError: error => reported.push(error) });
	const failure = new Error("Synthetic editor failure");
	let offers = 0, result: boolean | Error = true, questionActions = 0, thinking = 0, fields = 0;
	await f.render(<><Shortcuts /><div data-testid="mount"><div contentEditable suppressContentEditableWarning tabIndex={0} data-testid="editor"><span data-testid="child" /></div></div><PluginUiHost store={store} /></>);
	const editor = get("editor"); editor.focus();
	const unbind = bindPluginContentScope(get("mount"), mount.signal, activation.signal);
	ui.registerEditorTabHandler(editor, event => {
		offers++;
		assert.equal(event.target, editor);
		assert.equal(event.defaultPrevented, false, "editor gets the original event before host cancellation");
		if (result instanceof Error) throw result;
		event.preventDefault();
		return result;
	}, { signal: mount.signal });
	const release = ownPluginQuestionKeys({ eligible: key => key === "Tab", card: () => false, contains: () => false, key: () => "pass", submit() {}, cycle() { questionActions++; } });
	const countThinking = () => { thinking++; }, countFields = () => { fields++; };
	window.addEventListener("lh:kbd-cycle-thinking", countThinking);
	window.addEventListener("lh:kbd-cycle-fields", countFields);
	const tab = (extra: Record<string, unknown> = {}) => f.key(editor, "Tab", { target: editor, ...extra });
	try {
		assert.equal((await tab()).defaultPrevented, true);
		assert.equal((await tab({ shiftKey: true })).defaultPrevented, true);
		assert.deepEqual([offers, questionActions, thinking, fields], [2, 0, 0, 0]);
		result = failure;
		assert.equal((await tab()).defaultPrevented, true);
		assert.deepEqual(reported, [failure], "a throw is reported and consumes the key");
		assert.deepEqual([offers, questionActions, thinking, fields], [3, 0, 0, 0]);
		result = false;
		await tab(); await tab({ shiftKey: true });
		assert.deepEqual([offers, questionActions, thinking, fields], [5, 1, 1, 0], "preventDefault alone does not claim either key");
		release();
		await tab(); assert.equal(fields, 1, "unclaimed Tab reaches the field action when no question owns it");
		for (const extra of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }, { keyCode: 229 }]) {
			assert.equal((await tab(extra)).defaultPrevented, true);
		}
		await f.key(get("child"), "Tab", { target: get("child") });
		assert.equal(offers, 6, "modifiers, IME and descendant targets do not reach the handler");
	} finally {
		window.removeEventListener("lh:kbd-cycle-thinking", countThinking);
		window.removeEventListener("lh:kbd-cycle-fields", countFields);
		release(); mount.abort(); unbind();
	}
});

it("editor Tab registration requires an exact owned mount and expires on every retirement path", async () => {
	const f = fixture(true), store = createPluginUiStore();
	const activation = new AbortController(), otherActivation = new AbortController(), mount = new AbortController(), caller = new AbortController();
	const ui = store.createUi({ signal: activation.signal });
	const other = store.createUi({ signal: otherActivation.signal });
	await f.render(<><div data-testid="mount"><input data-testid="disposed" /><input data-testid="aborted" /><input data-testid="detached" /><input data-testid="mounted" /><input data-testid="activation" /><button data-testid="not-editor" /></div><div data-testid="modal" /><input data-testid="outside" /><PluginUiHost store={store} /></>);
	const root = get("mount"), unbind = bindPluginContentScope(root, mount.signal, activation.signal);
	const options = { signal: caller.signal };
	let calls = 0;
	const claim = () => { calls++; return true; };
	const tab = async (target: HTMLElement) => {
		target.focus();
		assert.equal((await f.key(target, "Tab", { target })).defaultPrevented, true);
	};
	try {
		assert.throws(() => ui.registerEditorTabHandler(get("outside"), claim, options), /this plugin's mount/);
		assert.throws(() => ui.registerEditorTabHandler(get("not-editor"), claim, options), /editable node/);
		assert.throws(() => other.registerEditorTabHandler(get("disposed"), claim, options), /this plugin's mount/);
		const dispose = ui.registerEditorTabHandler(get("disposed"), claim, options).dispose;
		assert.throws(() => ui.registerEditorTabHandler(get("disposed"), claim, options), /already has a Tab handler/);
		await tab(get("disposed")); assert.equal(calls, 1);
		const remove = f.addLayer("modal", "modal", get("modal"));
		await tab(get("disposed")); assert.equal(calls, 1, "covered editor does not receive Tab"); remove();
		root.setAttribute("inert", ""); await tab(get("disposed")); assert.equal(calls, 1);
		root.removeAttribute("inert");
		dispose(); dispose(); await tab(get("disposed")); assert.equal(calls, 1);
		ui.registerEditorTabHandler(get("aborted"), claim, options);
		caller.abort(); await tab(get("aborted")); assert.equal(calls, 1);
		const liveOptions = { signal: new AbortController().signal }, detached = get("detached");
		ui.registerEditorTabHandler(detached, claim, liveOptions);
		detached.remove(); root.append(detached);
		await tab(detached); assert.equal(calls, 1, "the same node reattached does not regain a retired claim");
		ui.registerEditorTabHandler(get("mounted"), claim, liveOptions);
		mount.abort(); await tab(get("mounted")); assert.equal(calls, 1);
		unbind();
		const replacement = new AbortController();
		const release = bindPluginContentScope(root, replacement.signal, activation.signal);
		try {
			ui.registerEditorTabHandler(get("activation"), claim, liveOptions);
			activation.abort(); await tab(get("activation")); assert.equal(calls, 1);
		} finally { replacement.abort(); release(); }
	} finally { activation.abort(); otherActivation.abort(); mount.abort(); unbind(); }
});

it("field cycling skips hidden, disabled and modal/popup/view-covered fields, while eligible explicit cycling wraps", async () => {
	const f = fixture();
	function Fields() {
		useFieldCycle(useCallback(() => [...document.querySelectorAll<HTMLElement>("[data-cycle]")], []));
		return <><input data-cycle data-testid="first" /><input data-cycle hidden /><input data-cycle disabled />
			<div style={{ display: "none" }}><input data-cycle /></div><input data-cycle data-testid="last" />
			<div data-testid="surface"><input data-cycle data-testid="foreground" /></div></>;
	}
	await f.render(<Fields />);
	const cycle = async () => act(async () => { window.dispatchEvent(new CustomEvent("lh:kbd-cycle-fields")); });
	await cycle(); assert.equal(f.focus(), get("first"));
	await cycle(); assert.equal(f.focus(), get("last"));
	for (const kind of ["modal", "popup", "view"] as const) {
		const remove = f.addLayer(kind, kind, get("surface"));
		get("first").focus(); await cycle(); assert.equal(f.focus(), get("foreground"), `${kind} owns the field cycle`);
		await cycle(); assert.equal(f.focus(), get("foreground"), "never wraps into covered fields"); remove();
	}
});

it("global Enter submits only its eligible owner and never repeats an already-handled Enter", async () => {
	const f = fixture(); let background = 0, foreground = 0;
	function Submits() {
		const back = useRef<HTMLDivElement>(null), front = useRef<HTMLDivElement>(null);
		useEnterSubmits(() => { background++; }, back); useEnterSubmits(() => { foreground++; }, front);
		return <><div ref={back} data-testid="back" /><div ref={front} data-testid="front" /></>;
	}
	await f.render(<Submits />);
	const remove = f.addLayer("modal", "modal", get("front"));
	await f.key(document.body, "Enter"); assert.equal(background, 0); assert.equal(foreground, 1);
	const event = new f.dom.window.Event("keydown", { bubbles: true, cancelable: true }); Object.assign(event, { key: "Enter" }); event.preventDefault();
	await act(async () => { document.body.dispatchEvent(event); }); assert.equal(foreground, 1);
	remove();
});

it("portaled plugin popup retains only its own model/thinking input profile, never background fields or dictation", async () => {
	const f = fixture();
	await f.render(<><div data-testid="core" tabIndex={-1} /><div data-testid="plugin"><button data-testid="anchor" /></div><div data-testid="popup"><input data-testid="search" /></div></>);
	let core = 0, plugin = 0, dictation = 0;
	const offCore = claimPluginInputFocus(get("core"), { cycleThinking: () => { core++; } });
	const offPlugin = claimPluginInputFocus(get("plugin"), { cycleThinking: () => { plugin++; }, cycleModel: () => { plugin++; }, toggleDictation: () => { dictation++; } });
	const remove = f.addLayer("popup", "popup", get("popup"), get("anchor"));
	try {
		get("search").focus();
		assert.equal(isInteractionScopeEligible(get("plugin"), f.controller()), false);
		assert.equal(isInputShortcutScopeEligible(get("plugin"), f.controller()), true);
		assert.equal(isInputShortcutScopeEligible(get("core"), f.controller()), false);
		assert.equal(dispatchFocusedPluginShortcut("cycle-thinking", f.controller()), true);
		assert.equal(dispatchFocusedPluginShortcut("open-model-picker", f.controller()), true);
		assert.equal(dispatchFocusedPluginShortcut("toggle-dictation", f.controller()), false);
		assert.deepEqual([core, plugin, dictation], [0, 2, 0]);
		get("core").focus(); assert.equal(dispatchFocusedPluginShortcut("cycle-thinking", f.controller()), true);
		assert.deepEqual([core, plugin], [0, 3], "covered DOM focus cannot select a background profile");
	} finally { offCore(); offPlugin(); remove(); }
});

it("question's visible plain-Tab row/thinking cycle survives native Tab prevention, but does nothing behind a modal", async () => {
	const f = fixture();
	await f.render(<><QuestionDock toolName="quiz" toolCallId="q" input={{ question: "Pick", options: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }], correctAnswer: "yes", explanation: "Yes" }} expanded onExpand={() => {}} onSubmit={() => {}} dictationClaim={false} /><div data-testid="modal" tabIndex={-1} /></>);
	// Each box gets its own left edge, so the one flashing can be told apart.
	for (const [edge, box] of [...document.querySelectorAll<HTMLElement>("[data-lh-flash-box]")].entries()) {
		box.getBoundingClientRect = () => ({ left: edge + 1, top: 0, right: edge + 2, bottom: 1 }) as DOMRect;
	}
	const flashed = () => [...document.querySelectorAll<HTMLElement>(".lh-focus-flash")].map(node =>
		[...document.querySelectorAll<HTMLElement>("[data-lh-flash-box]")][parseInt(node.style.left) - 1]?.getAttribute("data-testid") ??
		[...document.querySelectorAll<HTMLElement>("[data-lh-flash-box]")][parseInt(node.style.left) - 1]?.getAttribute("data-question-options"));
	const first = await f.key(document.body, "Tab"); assert.equal(first.defaultPrevented, true);
	assert.ok(f.focus().closest("[data-kbdrow]"));
	assert.deepEqual(flashed(), [""], "the answer list flashes");
	await f.key(f.focus(), "Tab"); assert.ok(f.focus().closest("[data-testid='thinking-field']"));
	assert.deepEqual(flashed(), ["thinking-field"]);
	clearFocusFlash();
	const remove = f.addLayer("modal", "modal", get("modal")); get("modal").focus();
	await f.key(get("modal"), "Tab"); assert.equal(f.focus(), get("modal"));
	assert.deepEqual(flashed(), []);
	remove();
});

it("a walked native question coexists with focused plugin controls without stealing their local keys", async () => {
	const f = fixture(true), store = createPluginUiStore(), scope = new AbortController();
	const ui = store.createUi({ signal: scope.signal }), options = { signal: scope.signal }, changes: unknown[] = [];
	const report = (value: unknown) => { changes.push(value); };
	await f.render(<><QuestionDock toolName="quiz" toolCallId="q" input={{ question: "Pick", options: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }], correctAnswer: "yes", explanation: "Yes" }} expanded onExpand={() => {}} onSubmit={() => {}} dictationClaim={false} />
		{["options", "toggle", "select", "range", "confidence", "segments", "disclosure", "checkbox", "number", "textarea"].map(id => <div key={id} data-testid={`plugin-${id}`} />)}<PluginUiHost store={store} /></>);
	try {
		const choices = [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }];
		await act(async () => {
			ui.mountOptionList(get("plugin-options"), { label: "Choice", mode: "single", selected: [], options: choices.map(option => ({ key: option.value, label: option.label })), onChange: report }, options);
			ui.mountToggle(get("plugin-toggle"), { label: "Toggle", checked: false, onChange: report }, options);
			ui.mountSelect(get("plugin-select"), { label: "Select", value: "a", options: choices, onChange: report }, options);
			ui.mountSlider(get("plugin-range"), { label: "Amount", value: 5, min: 0, max: 10, onChange: report }, options);
			ui.mountConfidencePicker(get("plugin-confidence"), { label: "Chance", value: 50, onChange: report }, options);
			ui.mountSegmentedControl(get("plugin-segments"), { label: "Segments", value: "a", options: choices, onChange: report }, options);
			ui.mountDisclosure(get("plugin-disclosure"), { label: "Detail", expanded: true, content: container => {
				const button = document.createElement("button"); button.textContent = "Unowned arbitrary content"; button.setAttribute("data-testid", "arbitrary-disclosure-content"); container.append(button);
			}, onChange: report }, options);
			ui.mountCheckbox(get("plugin-checkbox"), { label: "Check", checked: false, onChange: report }, options);
			ui.mountInput(get("plugin-number"), { label: "Number", type: "number", value: "", onChange: report }, options);
			ui.mountTextarea(get("plugin-textarea"), { label: "Text", value: "", onChange: report }, options);
		});
		const dock = get("question-dock"), nativeRow = dock.querySelector<HTMLElement>('[data-kbdrow="0"]')!;
		const nativeConfidence = dock.querySelector<HTMLElement>('[data-testid="confidence-slider"]')!;
		const before = nativeConfidence.getAttribute("aria-valuetext");
		assert.equal((await f.key(document.body, "ArrowDown")).defaultPrevented, true);
		const [a, b] = [...get("plugin-options").querySelectorAll<HTMLElement>("button")];
		a!.focus(); assert.equal((await f.key(a!, "ArrowDown")).defaultPrevented, true); assert.equal(f.focus(), b);
		assert.equal((await f.key(b!, " ")).defaultPrevented, false, "native question must not swallow Space on plugin radio");
		// Linkedom does not synthesize native Space activation; exercise its resulting click.
		await act(async () => b!.click()); assert.deepEqual(changes, [["b"]]);
		for (const id of ["toggle", "disclosure", "checkbox"]) {
			const control = get(`plugin-${id}`).querySelector<HTMLElement>("button,input")!; control.focus();
			assert.equal((await f.key(control, " ")).defaultPrevented, false, id);
			if (id !== "checkbox") await act(async () => control.click());
		}
		const range = get("plugin-range").querySelector("input")!; range.focus();
		for (const command of ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"]) assert.equal((await f.key(range, command)).defaultPrevented, false, command);
		const select = get("plugin-select").querySelector<HTMLButtonElement>("button[data-thin-select]")!;
		select.focus();
		for (const command of [" ", "ArrowLeft", "ArrowRight"]) assert.equal((await f.key(select, command)).defaultPrevented, false, command);
		assert.equal((await f.key(select, "ArrowDown")).defaultPrevented, true);
		const popup = document.getElementById(select.getAttribute("aria-controls")!)!;
		assert.equal(document.activeElement, popup);
		await f.key(popup, "End");
		const option = document.activeElement as HTMLButtonElement;
		assert.equal(option.getAttribute("role"), "menuitemradio");
		await f.key(option, " "); // Linkedom does not synthesize the native button click.
		await act(async () => option.click());
		assert.equal(document.activeElement, select);
		assert.equal(select.getAttribute("aria-expanded"), "false");
		const confidence = get("plugin-confidence").querySelector<HTMLElement>("input")!; confidence.focus();
		await f.key(confidence, "ArrowRight"); assert.equal(changes.at(-1), 70);
		const segment = get("plugin-segments").querySelector<HTMLElement>("button")!; segment.focus();
		await f.key(segment, "ArrowRight"); assert.equal(changes.at(-1), "b");
		assert.equal(nativeRow.getAttribute("aria-checked"), "false"); assert.equal(nativeConfidence.getAttribute("aria-valuetext"), before);
		// Neither presentation displays number hints; the shortcut still belongs to the native dock.
		assert.equal(nativeRow.querySelector("kbd"), null);
		assert.equal(get("plugin-options").querySelector("kbd"), null);
		const beforeDigits = changes.length;
		const control = (id: string) => get(`plugin-${id}`).querySelector<HTMLElement>("button,input,select,textarea")!;
		const picked = () => dock.querySelector('[data-kbdrow][aria-checked="true"]')?.getAttribute("data-kbdrow") ?? null;
		// Text and number fields, drop-downs and plugin answer lists use digits.
		for (const id of ["options", "select", "number", "textarea"]) {
			control(id).focus();
			for (const digit of ["1", "2"]) assert.equal((await f.key(control(id), digit)).defaultPrevented, false, `${id}: ${digit}`);
			assert.equal(picked(), null, `native selection unchanged on ${id}`);
		}
		// The other controls ignore digits, so those still reach the question.
		for (const [index, id] of ["toggle", "range", "confidence", "segments", "disclosure", "checkbox"].entries()) {
			const row = (index + 1) % 2; // ends on the first row, which the Space check below acts on
			control(id).focus();
			assert.equal((await f.key(control(id), String(row + 1))).defaultPrevented, true, id);
			assert.equal(picked(), String(row), `${id} lets a digit pick an answer`);
		}
		assert.equal(changes.length, beforeDigits, "no digit changes a plugin control");
		// Native keys remain global when no standalone control owns them.
		document.body.focus(); assert.equal((await f.key(document.body, " ")).defaultPrevented, true);
		assert.equal(nativeRow.getAttribute("aria-checked"), "true");
		assert.equal((await f.key(document.body, "ArrowRight")).defaultPrevented, true);
		assert.notEqual(nativeConfidence.getAttribute("aria-valuetext"), before);
		assert.equal((await f.key(document.body, "2")).defaultPrevented, true);
		assert.equal(dock.querySelector('[data-kbdrow="1"]')?.getAttribute("aria-checked"), "true");
		// The disclosure trigger alone claims its own key; its arbitrary content
		// does not turn an entire subtree into a global shortcut exception.
		const arbitrary = get("arbitrary-disclosure-content"); arbitrary.focus();
		assert.equal((await f.key(arbitrary, "ArrowDown")).defaultPrevented, true);
	} finally { await act(async () => scope.abort()); }
});

for (const [source, command] of [["SDK", "Enter"], ["schema", " "], ["schema", "1"]] as const) {
	it(`the ${source} dropdown keeps ${JSON.stringify(command)} out of a live native question`, async () => {
		const f = fixture(true), store = createPluginUiStore(), scope = new AbortController();
		const ui = store.createUi({ signal: scope.signal }), options = { signal: scope.signal };
		let submits = 0;
		await f.render(<><QuestionDock toolName="quiz" toolCallId="q" input={{ question: "Pick", options: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }], correctAnswer: "yes", explanation: "Yes" }} expanded onExpand={() => {}} onSubmit={() => { submits++; }} dictationClaim={false} />
			<div data-testid="dropdown-target" /><PluginUiHost store={store} /></>);
		try {
			const props = { label: "Choice", value: "a", options: [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }], onChange() {} };
			const target = get("dropdown-target"), nativeRow = get("question-dock").querySelector('[data-kbdrow="0"]')!;
			await act(async () => {
				if (source === "SDK") ui.mountSelect(target, props, options);
				else ui.mountSettingsRows(target, { rows: [{ ...props, type: "dropdown", key: "choice" }] }, options);
			});
			await f.key(document.body, "ArrowDown");
			if (command === "Enter") await f.key(document.body, " "); // selected and submittable
			const selection = command === "Enter" ? "true" : "false";
			assert.equal(nativeRow.getAttribute("aria-checked"), selection);
			const trigger = target.querySelector<HTMLButtonElement>("button[data-thin-select]")!;
			keyboardFocus(trigger);
			const event = await f.key(trigger, command);
			assert.equal(submits, 0, "the dock must not submit its draft");
			assert.equal(nativeRow.getAttribute("aria-checked"), selection, "the dock must not select a walked row");
			assert.equal(event.defaultPrevented, false, "the dock must not swallow native button activation");
			if (command !== "1") {
				await act(async () => trigger.click()); // native activation is covered in Chromium
				const menu = document.getElementById(trigger.getAttribute("aria-controls")!)!;
				assert.equal(document.activeElement, menu);
				await f.key(menu, "ArrowDown");
				for (const key of ["Enter", " ", "1", "ArrowRight"]) await f.key(document.activeElement!, key);
				assert.equal(submits, 0);
				assert.equal(nativeRow.getAttribute("aria-checked"), selection);
			} else assert.equal(trigger.getAttribute("aria-expanded"), "false");
		} finally { await act(async () => scope.abort()); }
	});
}

it("ReadingThinking intentionally claims Escape even with no callback, without closing its containing modal", async () => {
	const f = fixture();
	await f.render(<div data-testid="modal"><ReadingThinkingField value="" revision={0} onChange={() => {}} claim={false} /></div>);
	let closes = 0;
	f.controller().register({ id: "modal", kind: "modal", rootRef: { current: get("modal") }, onClose: () => { closes++; return "blocked"; } });
	const field = document.querySelector<HTMLElement>("[data-file-path-input]")!;
	const event = await f.key(field, "Escape"); assert.equal(event.defaultPrevented, true); assert.equal(closes, 0);
	assert.equal(f.controller().isEscapeOwned(event as unknown as KeyboardEvent), true);
});

it("Chains Find/arrows work inside its OWN modal and are blocked by a child modal", async () => {
	const f = fixture();
	function Chains() {
		const rootRef = useRef<HTMLDivElement>(null), searchRef = useRef<HTMLInputElement>(null);
		useChainNavigation(rootRef, searchRef, true);
		return <div data-testid="modal" role="dialog"><div ref={rootRef} data-testid="chains" tabIndex={-1}><input ref={searchRef} data-testid="search" />
			<div {...chainRow(["row"], 0)} data-testid="row">Row</div></div></div>;
	}
	await f.render(<><Chains /><div data-testid="child" /></>);
	const remove = f.addLayer("modal", "modal", get("modal"));
	let selects = 0; (get("search") as HTMLInputElement).select = () => { selects++; };
	await act(async () => { window.dispatchEvent(new CustomEvent("lh:kbd-find")); });
	assert.equal(f.focus(), get("search")); assert.equal(selects, 1);
	await f.key(get("search"), "ArrowDown"); assert.equal(f.focus(), get("row"));
	const removeChild = f.addLayer("child", "modal", get("child")); get("child").focus();
	await act(async () => { window.dispatchEvent(new CustomEvent("lh:kbd-find")); });
	assert.equal(f.focus(), get("child")); assert.equal(selects, 1);
	removeChild(); remove();
});

it("Session Find cannot open behind a content view, modal or popup", async () => {
	const f = fixture();
	function Find() {
		const scope = useRef<HTMLDivElement>(null), scroll = useRef(null);
		return <><SessionFind scopeRef={scope} scrollContextRef={scroll} /><div ref={scope} data-testid="session" /><div data-testid="surface" /></>;
	}
	await f.render(<Find />);
	for (const kind of ["view", "modal", "popup"] as const) {
		const remove = f.addLayer(kind, kind, get("surface"));
		await act(async () => { window.dispatchEvent(new CustomEvent("lh:kbd-find")); });
		assert.equal(document.querySelector("[data-testid='session-find']"), null, kind); remove();
	}
});

it("legacy unprovided scopes ignore their containing dialog, but reject hidden fields and unrelated foreground layers", async () => {
	const f = fixture(); await f.render(<div role="dialog"><input data-testid="own" /></div>, false);
	assert.equal(isInteractionScopeEligible(get("own")), true);
	const modal = document.createElement("div"); modal.setAttribute("role", "dialog"); document.body.append(modal);
	assert.equal(isInteractionScopeEligible(get("own")), false);
	modal.hidden = true; assert.equal(isInteractionScopeEligible(get("own")), true);
	get("own").hidden = true; assert.equal(isInteractionScopeEligible(get("own")), false);
});

it("panel keys are local to the active companion; hidden origins never claim main submit, Tab, dictation or Escape", async () => {
	const f = fixture(), calls = { submits: 0, fields: 0, dictation: 0, plugin: 0, closes: 0, aborts: 0, sidebar: 0 };
	function Main() {
		const scope = useRef<HTMLDivElement>(null);
		useEnterSubmits(() => { calls.submits++; }, scope);
		return <div ref={scope} data-testid="main" tabIndex={-1} />;
	}
	await f.render(<><Shortcuts /><Main /><aside data-right-panel="" data-testid="panel"><div data-right-panel-entry="" data-testid="first" tabIndex={-1} /><div data-right-panel-entry="" data-testid="second" tabIndex={-1} /></aside></>);
	const state = rightPanelState(get("panel"), f.controller());
	state.add({ id: "first", title: "First", root: get("first"), opener: get("main"), close() { calls.closes++; } });
	state.add({ id: "second", title: "Second", root: get("second"), opener: get("main"), close() { calls.closes++; } });
	const off = claimPluginInputFocus(get("second"), { toggleDictation: () => { calls.plugin++; } });
	const listeners = { "lh:kbd-cycle-fields": () => { calls.fields++; }, "lh:kbd-toggle-dictation": () => { calls.dictation++; }, "lh:kbd-abort-turn": () => { calls.aborts++; }, "lh:kbd-toggle-sidebar": () => { calls.sidebar++; } };
	for (const [event, listener] of Object.entries(listeners)) window.addEventListener(event, listener);
	try {
		get("second").focus();
		// Enter and chat shortcuts reach the page from the companion; Tab does not.
		await f.key(get("second"), "Enter"); await f.key(get("second"), "Tab"); await f.key(get("second"), "d", { ctrlKey: true });
		assert.deepEqual(calls, { submits: 1, fields: 0, dictation: 0, plugin: 1, closes: 0, aborts: 0, sidebar: 0 });
		await f.key(get("first"), "d", { ctrlKey: true }); await f.key(get("first"), "Escape");
		assert.equal(calls.plugin, 1); assert.equal(calls.closes, 0);
		await f.key(get("second"), "Escape"); assert.equal(calls.closes, 1); assert.equal(calls.aborts, 0);
		await f.key(get("second"), "b", { ctrlKey: true }); assert.equal(calls.sidebar, 1, "global app navigation stays available");
		get("main").focus(); await f.key(get("main"), "Enter"); await f.key(get("main"), "Tab"); await f.key(get("main"), "d", { ctrlKey: true });
		assert.deepEqual(calls, { submits: 2, fields: 1, dictation: 1, plugin: 1, closes: 1, aborts: 0, sidebar: 1 });
	} finally {
		off(); for (const [event, listener] of Object.entries(listeners)) window.removeEventListener(event, listener);
	}
});

it("the right-panel toggle preserves entries, moves focus like Hide/Show, and ignores empty panels", async () => {
	const f = fixture(), lifetime = new AbortController();
	await f.render(<><Shortcuts /><div data-page-frame="" data-testid="frame">
		<main data-page-main-body="" data-testid="main"><input data-testid="outside" /><button data-testid="reveal" /></main>
		<aside data-right-panel="" data-testid="panel"><div data-right-panel-entry="" data-testid="entry" tabIndex={-1}><textarea data-testid="draft" /></div></aside>
	</div></>);
	const state = registerSurfaceBoundary(get("main"), lifetime.signal, f.controller(), get("frame"), get("panel")).rightPanel!;
	const unbindReveal = state.bindRevealButton(get("reveal") as HTMLButtonElement);
	const toggle = (target: HTMLElement, mods: { metaKey?: boolean; ctrlKey?: boolean } = { metaKey: true }, repeat = false) => f.key(target, "B", { shiftKey: true, repeat, ...mods });
	try {
		get("outside").focus();
		assert.equal((await toggle(get("outside"))).defaultPrevented, false);
		assert.equal(state.getSnapshot().visible, false);
		state.add({ id: "entry", title: "Entry", root: get("entry"), opener: get("outside"), close() { assert.fail("Hide is not Close"); } });
		get("draft").focus();
		assert.equal((await toggle(get("draft"))).defaultPrevented, true);
		assert.equal(state.getSnapshot().visible, false);
		assert.equal(f.focus(), get("reveal"));
		await toggle(get("reveal"), { metaKey: true }, true);
		assert.equal(state.getSnapshot().visible, false, "holding the chord must not toggle again");
		await toggle(get("reveal"), { ctrlKey: true });
		assert.equal(state.getSnapshot().visible, true);
		assert.equal(f.focus(), get("entry"));
		assert.equal(state.getSnapshot().entries[0]?.root, get("entry"));
		get("outside").focus();
		await toggle(get("outside"));
		assert.equal(state.getSnapshot().visible, false);
		assert.equal(f.focus(), get("outside"));
		await toggle(get("outside"));
		assert.equal(state.getSnapshot().visible, true);
		assert.equal(f.focus(), get("outside"));
	} finally { unbindReveal(); lifetime.abort(); }
});

it("Mod+W claims only an eligible right-panel tab and returns focus through the entry's close action", async () => {
	const f = fixture(), lifetime = new AbortController(), closed: string[] = [];
	await f.render(<><Shortcuts /><div data-page-frame="" data-testid="frame">
		<main data-page-main-body="" data-testid="main"><input data-testid="outside" /></main>
		<aside data-right-panel="" data-testid="panel">
			<div data-right-panel-tab-strip="" role="tablist"><div data-right-panel-tab-slot="first"><button role="tab" data-testid="tab" /></div></div>
			<div data-right-panel-entry="" data-testid="first" tabIndex={-1}><input data-testid="inactive" /></div>
			<div data-right-panel-entry="" data-testid="second" tabIndex={-1}><textarea data-testid="editor" /></div>
		</aside>
	</div></>);
	const state = registerSurfaceBoundary(get("main"), lifetime.signal, f.controller(), get("frame"), get("panel")).rightPanel!;
	for (const id of ["first", "second"]) state.add({ id, title: id, root: get(id), opener: get("outside"), close() { closed.push(id); state.remove(id); } });
	const press = async (id: string, mods: { metaKey?: boolean; ctrlKey?: boolean; repeat?: boolean } = { ctrlKey: true }) => {
		get(id).focus();
		return f.key(get(id), "w", mods);
	};
	try {
		assert.equal((await press("outside")).defaultPrevented, false, "outside the panel a native Close accelerator remains unclaimed");
		assert.equal((await press("inactive")).defaultPrevented, false, "an inactive entry cannot close the active one");
		get("outside").focus();
		assert.equal((await f.key(get("editor"), "w", { ctrlKey: true })).defaultPrevented, false, "an event target alone is not focus");
		assert.deepEqual(closed, []);
		assert.equal((await press("editor")).defaultPrevented, true);
		assert.deepEqual(closed, ["second"]);
		assert.equal(f.focus(), get("first"));
		assert.equal((await press("first", { ctrlKey: true, repeat: true })).defaultPrevented, true);
		assert.deepEqual(closed, ["second"], "holding the chord must not close the next tab");
		assert.equal((await press("tab", { metaKey: true })).defaultPrevented, true);
		assert.deepEqual(closed, ["second", "first"]);
		assert.equal(f.focus(), get("outside"));
		assert.equal((await press("outside")).defaultPrevented, false);
	} finally { lifetime.abort(); }
});

it("a held Ctrl+W stays claimed after the last right-panel tab closes, until release, blur or a new press", async () => {
	const f = fixture(), lifetime = new AbortController();
	await f.render(<><Shortcuts /><div data-page-frame="" data-testid="frame">
		<main data-page-main-body="" data-testid="main"><input data-testid="outside" /></main>
		<aside data-right-panel="" data-testid="panel"><div data-right-panel-entry="" data-testid="entry" tabIndex={-1}><textarea data-testid="editor" /></div></aside>
	</div></>);
	const state = registerSurfaceBoundary(get("main"), lifetime.signal, f.controller(), get("frame"), get("panel")).rightPanel!;
	const press = (repeat = false) => f.key(f.focus(), "w", { code: "KeyW", ctrlKey: true, repeat });
	const release = (key: string, code: string) => {
		get("outside").dispatchEvent(Object.assign(new window.Event("keyup", { bubbles: true }), { key, code }));
	};
	let outsideKeydowns = 0;
	get("outside").addEventListener("keydown", () => { outsideKeydowns++; });
	try {
		for (const [end, finish] of [
			["W keyup", () => release("w", "KeyW")],
			["modifier keyup", () => release("Control", "ControlLeft")],
			["window blur", () => window.dispatchEvent(new window.Event("blur"))],
			["new keydown", async () => assert.equal((await press()).defaultPrevented, false)],
			["new composing keydown", async () => assert.equal((await f.key(f.focus(), "Process", { code: "KeyW", isComposing: true })).defaultPrevented, false)],
		] as const) {
			state.add({ id: "last", title: "Last", root: get("entry"), opener: get("outside"), close() { state.remove("last"); } });
			get("editor").focus();
			assert.equal((await press()).defaultPrevented, true);
			assert.equal(state.getSnapshot().entries.length, 0);
			assert.equal(f.focus(), get("outside"));
			for (const [label, key, flags] of [
				["isComposing", "w", { isComposing: true }],
				["keyCode 229", "w", { keyCode: 229 }],
				["Process", "Process", {}],
			] as const) {
				const before = outsideKeydowns;
				const repeat = await f.key(f.focus(), key, { code: "KeyW", ctrlKey: true, repeat: true, ...flags });
				assert.equal(repeat.defaultPrevented, false, `${label} repeat must stay uncanceled`);
				assert.equal(outsideKeydowns, before + 1, `${label} repeat must reach the focused leaf`);
			}
			const before = outsideKeydowns;
			assert.equal((await press(true)).defaultPrevented, true, "the repeat must not reach the native Close accelerator");
			assert.equal(outsideKeydowns, before, "the repeat must not reach a newly focused leaf handler");
			await finish();
			assert.equal((await press(true)).defaultPrevented, false, `${end} ends the old claim`);
			assert.equal((await press()).defaultPrevented, false, "a fresh outside press is unclaimed");
			assert.equal((await press(true)).defaultPrevented, false, "repeating a fresh outside press is also unclaimed");
		}
	} finally { lifetime.abort(); }
});

it("a covered main popup cannot intercept companion Tab or Escape in the document keyboard route", async () => {
	const f = fixture(); let panelCloses = 0, popupCloses = 0;
	await f.render(<><Shortcuts /><div data-page-frame=""><main data-page-main-body="">
		<div data-testid="older"><button data-testid="anchor"/><div data-testid="main-popup" /></div>
		<div data-testid="cover" />
	</main><aside data-right-panel="" data-testid="panel"><div data-right-panel-entry="" data-testid="entry"><input data-testid="first" tabIndex={0} /><input data-testid="second" tabIndex={0} /></div></aside></div></>);
	for (const node of [get("first"), get("second")]) Object.defineProperty(node, "tabIndex", { value: 0 });
	const controller = f.controller(), state = rightPanelState(get("panel"), controller);
	state.add({ id: "entry", title: "Entry", root: get("entry"), opener: null, close() { panelCloses++; } });
	const retireOlder = f.addLayer("older", "view", get("older"));
	const retirePopup = controller.register({ id: "old-menu", kind: "popup", ownerId: "older", rootRef: { current: get("main-popup") }, anchorRef: { current: get("anchor") }, onClose() { popupCloses++; return "blocked"; } });
	assert.equal(controller.getTopLayerFor(get("first"))?.id, "old-menu");
	const retireCover = f.addLayer("cover", "view", get("cover"));
	get("older").setAttribute("inert", "");
	try {
		get("first").focus();
		assert.equal((await f.key(get("first"), "Tab", { target: get("first") })).defaultPrevented, true);
		assert.equal(f.focus().dataset.testid, "first");
		await f.key(get("first"), "Escape", { target: get("first") });
		assert.equal(panelCloses, 1); assert.equal(popupCloses, 0);
	} finally { retireCover(); retirePopup(); retireOlder(); }
});

it("Tab does not move panel focus; thinking and Ctrl+Tab switch only their existing targets", async () => {
	const f = fixture(); let fields = 0, thinking = 0;
	function MainFields() {
		useFieldCycle(useCallback(() => [get("outside"), get("next-field")], []));
		return <><input data-testid="outside" /><textarea data-testid="next-field" /></>;
	}
	await f.render(<><Shortcuts /><MainFields /><aside id="fixture-panel" data-right-panel="" data-testid="panel">
		<button data-testid="resize" tabIndex={0} />
		<button data-testid="tab-one" data-right-panel-tab="one" id="fixture-panel-tab-one" tabIndex={-1} />
		<button data-testid="tab-two" data-right-panel-tab="two" id="fixture-panel-tab-two" tabIndex={0} />
		<div data-right-panel-entry="" data-testid="one" tabIndex={-1}><button data-testid="one-control" tabIndex={0} /></div>
		<div data-right-panel-entry="" data-testid="two" tabIndex={-1}><input data-testid="input" tabIndex={0} /><button disabled tabIndex={0} /><button data-testid="last" tabIndex={0} /></div>
	</aside></>);
	// linkedom reports -1 even for explicit tabindex="0"; exercise the browser contract.
	for (const node of get("panel").querySelectorAll<HTMLElement>("[tabindex]")) Object.defineProperty(node, "tabIndex", { get: () => Number(node.getAttribute("tabindex")) });
	const state = rightPanelState(get("panel"), f.controller());
	for (const id of ["one", "two"]) state.add({ id, title: id, root: get(id), opener: get("outside"), close() {} });
	const off = claimPluginInputFocus(get("input"), { cycleThinking: () => { thinking++; } });
	const onFields = () => { fields++; }; window.addEventListener("lh:kbd-cycle-fields", onFields);
	try {
		const focused = () => f.focus().dataset.testid;
		for (const id of ["resize", "tab-two", "input", "last"]) {
			get(id).focus();
			for (const shiftKey of [false, true]) {
				assert.equal((await f.key(get(id), "Tab", { shiftKey })).defaultPrevented, true);
				assert.equal(focused(), id, `${shiftKey ? "Shift+Tab" : "Tab"} must not move focus`);
			}
		}
		assert.equal(thinking, 1, "only the focused panel host input claims Shift+Tab");
		await f.key(get("last"), "Tab", { ctrlKey: true }); assert.equal(state.getSnapshot().active, "one"); assert.equal(focused(), "one");
		await f.key(get("one"), "Tab", { ctrlKey: true, shiftKey: true }); assert.equal(state.getSnapshot().active, "two"); assert.equal(focused(), "two");
		assert.equal(fields, 0);
		get("outside").focus(); await f.key(get("outside"), "Tab", { ctrlKey: true }); assert.equal(state.getSnapshot().active, "two");
		await f.key(get("outside"), "Tab"); assert.equal(fields, 1, "main field cycle remains unchanged");
		assert.equal(focused(), "next-field", "Tab in a plain text field focuses the next field");
	} finally { off(); window.removeEventListener("lh:kbd-cycle-fields", onFields); }
});

it("digits reach a visible question from the side panel; Space, arrows and a side question's keys stay put", async () => {
	const f = fixture();
	await f.render(<><QuestionDock toolName="quiz" toolCallId="q" input={{ question: "Pick", options: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }], correctAnswer: "yes", explanation: "Yes" }} expanded onExpand={() => {}} onSubmit={() => {}} dictationClaim={false} />
		<aside data-right-panel="" data-testid="panel"><div data-testid="content" tabIndex={-1} /><div data-testid="side-thread"><button data-testid="side" /></div></aside></>);
	const checked = () => get("question-dock").querySelector('[data-kbdrow][aria-checked="true"]')?.getAttribute("data-kbdrow") ?? null;
	get("side").focus(); await f.key(get("side"), "1");
	get("content").focus();
	for (const key of [" ", "ArrowDown"]) assert.equal((await f.key(get("content"), key)).defaultPrevented, false, key);
	assert.equal(checked(), null);
	assert.equal((await f.key(get("content"), "2")).defaultPrevented, true);
	assert.equal(checked(), "1");
});

it("digits type in a plugin's shadow-root field and a select, and answer past a checkbox, radio or slider", async () => {
	const f = fixture();
	await f.render(<><QuestionDock toolName="quiz" toolCallId="q" input={{ question: "Pick", options: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }], correctAnswer: "yes", explanation: "Yes" }} expanded onExpand={() => {}} onSubmit={() => {}} dictationClaim={false} />
		<div data-testid="host" /><input data-testid="checkbox" type="checkbox" /><input data-testid="radio" type="radio" /><input data-testid="range" type="range" /><select data-testid="select" /></>);
	const checked = () => get("question-dock").querySelector('[data-kbdrow][aria-checked="true"]')?.getAttribute("data-kbdrow") ?? null;
	// An open shadow root: the window sees the host as the target, the path holds the field.
	const field = document.createElement("input");
	const fromField = { composedPath: () => [field, get("host")] };
	for (const key of ["2", " ", "ArrowDown"]) {
		assert.equal((await f.key(get("host"), key, fromField)).defaultPrevented, false, key);
	}
	assert.equal(checked(), null, "the field keeps its keys");
	await f.key(get("select"), "2");
	assert.equal(checked(), null, "a select keeps digits");
	for (const [id, digit, row] of [["checkbox", "2", "1"], ["radio", "1", "0"], ["range", "2", "1"]] as const) {
		await f.key(get(id), digit);
		assert.equal(checked(), row, id);
	}
});

it("a dialog keeps Open Session Structure from the page under it", async () => {
	const f = fixture();
	const values = new Map<string, string>();
	Object.defineProperty(window, "localStorage", { configurable: true, value: {
		getItem: (name: string) => values.get(name) ?? null, setItem: (name: string, value: string) => values.set(name, value), removeItem: (name: string) => values.delete(name),
	} });
	saveOverrides({ "open-session-structure": "mod+alt+u" });
	await f.render(<><Shortcuts /><div data-testid="dialog"><button data-testid="inside" /></div></>);
	let opened = 0;
	const onOpen = () => { opened++; };
	window.addEventListener("lh:kbd-open-session-structure", onOpen);
	try {
		const press = () => f.key(get("inside"), "u", { code: "KeyU", metaKey: true, altKey: true });
		let close!: () => void;
		await act(async () => { close = f.addLayer("dialog", "modal", get("dialog")); });
		await press();
		assert.equal(opened, 0);
		await act(async () => close());
		await press();
		assert.equal(opened, 1);
	} finally { window.removeEventListener("lh:kbd-open-session-structure", onOpen); saveOverrides({}); }
});
