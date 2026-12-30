import React, { act, useRef, useState } from "react";
import { clearFocusFlash } from "../components/arrival-flash";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { KeyboardShortcuts } from "../components/keyboard-shortcuts.tsx";
import { createInteractionLayers } from "../components/interaction-layers.tsx";
import { PluginQuestionDockContent } from "../components/plugin-question-dock.tsx";
import { createPluginUiStore, PluginUiHost } from "../components/plugin-ui-host.tsx";
import { mountChoiceEditor } from "./helpers/plugin-choice-editor.ts";
import { managedSlotPlugin } from "./helpers/plugin-slot-editor.ts";
import type { PreparePluginQuestionSubmission } from "../components/plugin-submission-adapters.ts";
import { ReadingThinkingField } from "../components/reading-thinking.tsx";
import { DictationBar, useDictation, type Dictation } from "../components/dictation.tsx";
import { capturePluginQuestionKey, pluginQuestionKeySuppressed } from "../components/plugin-question-keys.ts";
import type { PluginQuestionDraft } from "../components/session-core.ts";
import type { QuestionRendererRegistration } from "../components/plugin-manager.ts";
import type { ChatInput } from "../src/core/index.ts";
import type { PluginQuestionEditorProps, PluginQuestionEditorHandle, PluginQuestionSnapshot, PluginSavedQuestionSnapshot, PluginQuestionRenderer } from "../src/core/plugin-questions.ts";

const saved: PluginQuestionSnapshot = { protocolVersion: 1, pluginId: "fixture", typeId: "code", label: "Code", variant: "probe", questionId: "q1", contractVersion: 1, occurrence: { messageId: "a", contentIndex: 0, toolCallId: "call", toolName: "code" }, input: { question: "Public question", payload: { reference: "PRIVATE_REFERENCE" } }, questionSchema: { type: "object" }, answerSchema: { type: "string" }, showThinking: false, requiresAnswerRefinement: false };
const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; };
class Socket extends EventTarget {
	static CONNECTING = 0; static OPEN = 1; static all: Socket[] = [];
	readyState = Socket.CONNECTING;
	constructor() { super(); Socket.all.push(this); }
	send() {} close() { this.readyState = 3; }
	open() { this.readyState = Socket.OPEN; this.dispatchEvent(new Event("open")); }
	end(code = 1000) { this.close(); this.dispatchEvent(Object.assign(new Event("close"), { code })); }
	final(text: string) { this.dispatchEvent(Object.assign(new Event("message"), { data: JSON.stringify({ type: "Results", is_final: true, channel: { alternatives: [{ transcript: text }] } }) })); }
}
class AudioGraph { state = "running"; destination = {}; audioWorklet = { addModule: async () => {} }; createMediaStreamSource() { return { connect() {}, disconnect() {} }; } }
class Worklet { port = {}; connect() {} disconnect() {} }
let cleanup: (() => Promise<void>) | undefined;
let restore: (() => void) | undefined;
afterEach(async () => { await cleanup?.(); restore?.(); cleanup = undefined; restore = undefined; });

async function fixture(options: { prepareSubmission?: PreparePluginQuestionSubmission; keyboard?: boolean; thinking?: boolean; check?: boolean; missing?: boolean; available?: boolean; append?: boolean; asyncMount?: boolean; deferPublication?: boolean; ready?: boolean; reconciliation?: "ready" | "syncing" | "failed"; editorFails?: boolean; choiceEditor?: boolean; handleKeyDown?: PluginQuestionEditorHandle["handleKeyDown"]; question?: PluginQuestionRenderer["mountQuestion"]; submitControl?: boolean } = {}) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	let active: Element = dom.document.body;
	Object.defineProperty(dom.document, "activeElement", { get: () => active });
	dom.window.HTMLElement.prototype.focus = function () {
		active = this;
		this.dispatchEvent(new dom.window.Event("focusin", { bubbles: true }));
	};
	dom.window.HTMLElement.prototype.blur = function () { if (active === this) active = dom.document.body; };
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({ React, window: dom.window, document: dom.document, Node: dom.window.Node, MutationObserver: dom.window.MutationObserver, HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} disconnect() {} },
		navigator: { userAgent: "", platform: "", mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } }, WebSocket: Socket, AudioContext: AudioGraph, AudioWorkletNode: Worklet,
		fetch: async (url: string) => { if (url === "/api/stt/token") return Response.json({ token: "fake" }); assert.equal(url, "/api/settings"); return Response.json({ settings: { version: 1, dictation: { language: "en" } }, dictationEngine: "deepgram" }); },
	})) { previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { configurable: true, writable: true, value }); }
	restore = () => { for (const [key, descriptor] of previous) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key]; };
	Socket.all = [];
	const draft: PluginQuestionDraft = { answer: { status: "empty" }, thinking: "", readingThinking: "" };
	const uiStore = createPluginUiStore(), activation = new AbortController(), ui = uiStore.createUi({ signal: activation.signal });
	const snapshot: PluginQuestionSnapshot = { ...saved, showThinking: options.thinking ?? false, ...(options.check ? { variant: "teach" as const, input: { ...saved.input, type: "check" as const, nodeId: "node" } } : {}) };
	const state = { snapshot: snapshot as PluginSavedQuestionSnapshot, expanded: !options.check, reveal: !!options.check, ready: options.ready ?? true, reconciliation: options.reconciliation ?? "ready" as "ready" | "syncing" | "failed", available: options.available ?? true, mic: false, sent: [] as ChatInput[], dismissed: 0, mounts: 0, disposed: 0, updates: [] as boolean[], speech: [] as string[], fallback: [] as string[] };
	const mount = deferred<PluginQuestionEditorHandle>(); const delivery = deferred<void>();
	let editorProps!: PluginQuestionEditorProps;
	let registration: QuestionRendererRegistration | undefined = options.missing ? undefined : { pluginId: "fixture", renderer: { id: "code", supportedContractVersions: [1], ...(options.question ? { mountQuestion: options.question } : {}), mountAnswerEditor(container, props) {
		state.mounts++; editorProps = props;
		if (options.editorFails) throw new Error("PRIVATE_EDITOR_FAILURE");
		if (options.choiceEditor) {
			const editor = mountChoiceEditor(ui, container, props.signal, props.answer, props.active, props.onChange, options.handleKeyDown);
			return { ...editor, update(value) { state.updates.push(value.active); editor.update(value.answer, value.active); } };
		}
		const textarea = container.ownerDocument.createElement("textarea"); textarea.id = "plugin-editor"; container.append(textarea);
		if (options.submitControl) { const button = container.ownerDocument.createElement("button"); button.id = "submit-control"; button.textContent = "I don't know"; props.submitRowContainer!.append(button); }
		if (!options.deferPublication) props.onChange({ status: "ready", value: "  code\n" });
		const handle: PluginQuestionEditorHandle = { ...(options.handleKeyDown ? { handleKeyDown: options.handleKeyDown } : {}), update(value) { state.updates.push(value.active); }, focus() { textarea.focus(); }, dispose() { state.disposed++; },
			...(options.append ? { async appendTranscript(text: string) { state.speech.push(text); await delivery.promise; props.onChange({ status: "ready", value: `  code\n${text}` }); } } : {}) };
		if (options.asyncMount) return mount.promise; return handle;
	} } };
	let dictation!: Dictation;
	function Harness() {
		const reading = useRef<HTMLDivElement>(null);
		const [mic, setMic] = useState(false); state.mic = mic;
		dictation = useDictation({ append: text => { state.fallback.push(text); }, disabled: !mic });
		return <>
			{options.check && <ReadingThinkingField inputRef={reading} value={draft.readingThinking} revision={0} onChange={value => { draft.readingThinking = value; }} claim={state.reveal} />}
			<PluginQuestionDockContent snapshot={state.snapshot} chatId="chat" draft={draft} expanded={state.expanded} reveal={state.reveal} ready={state.ready} reconciliation={state.reconciliation} available={state.available} registration={registration} readingRef={reading} onMicAvailable={setMic}
				prepareSubmission={options.prepareSubmission} onExpand={() => { state.reveal = false; state.expanded = true; }} send={async input => { state.sent.push(input); return true; }} dismiss={async () => { state.dismissed++; }} />
			<DictationBar dictation={dictation} disabled={!mic} />
			{options.choiceEditor && <PluginUiHost store={uiStore} />}
			{options.keyboard && <AppRouterContext.Provider value={{ bfcacheId: "plugin-question-fixture", back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} }}><KeyboardShortcuts /></AppRouterContext.Provider>}
		</>;
	}
	const { createRoot } = await import("react-dom/client"); const root = createRoot(document.getElementById("root")!);
	const render = async () => { await act(async () => { root.render(<Harness />); }); };
	cleanup = async () => { await act(async () => { activation.abort(); root.unmount(); }); };
	await render();
	const commandSubmit = async () => { await act(async () => { capturePluginQuestionKey({ key: "Enter", ctrlKey: true, target: document.getElementById("plugin-editor"), preventDefault() {} } as unknown as KeyboardEvent); }); };
	return { state, draft, render, delivery, mount, get registration() { return registration; }, replaceRegistration(next: QuestionRendererRegistration | undefined) { registration = next; }, commandSubmit, get editorProps() { return editorProps; }, get dictation() { return dictation; }, get socket() { return Socket.all.at(-1)!; } };
}

test("silent plugin preparation keeps its submit latch and current draft without adding progress controls", async () => {
	const gate = deferred<void>(); let preparations = 0, captured: ChatInput | undefined;
	const f = await fixture({ prepareSubmission: async (capture, valid) => {
		preparations++; await gate.promise; assert.equal(valid(), true); captured = capture(); return false;
	} });
	// The focus rule knows a plugin's controls by this mark (components/focus-origin.ts).
	assert.ok(document.getElementById("plugin-editor")!.closest("[data-plugin-mount]"));
	await f.commandSubmit(); await f.commandSubmit();
	assert.equal(preparations, 1); assert.equal(document.querySelector('button[type="submit"]')!.hasAttribute("disabled"), true);
	assert.doesNotMatch(document.body.textContent ?? "", /Preparing submission|Cancel/);
	await act(async () => { f.editorProps.onChange({ status: "ready", value: "newer unsent code" }); });
	gate.resolve(); await f.render();
	assert.equal(captured?.type, "plugin-question-answer");
	if (captured?.type === "plugin-question-answer") assert.equal(captured.answer, "newer unsent code");
	assert.deepEqual(f.draft.answer, { status: "ready", value: "newer unsent code" });
	assert.equal(f.state.sent.length, 0); assert.equal(document.querySelector('button[type="submit"]')!.hasAttribute("disabled"), false);
});

test("selected reveal stays closed until opened and never mounts a legacy renderer", async () => {
	const f = await fixture({ check: true });
	const legacy = f.registration!;
	f.state.snapshot = { ...saved, protocolVersion: 3, teachPresentation: "reveal", variant: "teach",
		input: { question: saved.input.question, payload: saved.input.payload, nodeId: "node" } };
	await f.render();
	assert.equal(f.state.mounts, 0);
	assert.ok(document.querySelector('[data-testid="teach-check-reveal"]'));
	f.state.reveal = false; f.state.expanded = true;
	await f.render();
	assert.equal(f.state.mounts, 0);
	assert.match(document.body.textContent ?? "", /Question unavailable/);
	assert.doesNotMatch(document.body.textContent ?? "", /PRIVATE_REFERENCE/);
	f.state.reveal = true; f.state.expanded = false;
	f.replaceRegistration({ ...legacy, renderer: { ...legacy.renderer, availability: "selected" } });
	await f.render();
	assert.equal(f.state.mounts, 0, "even a matching renderer cannot mount before reveal");
	f.state.reveal = false; f.state.expanded = true;
	f.draft.readingThinking = "I noticed this before opening";
	await f.render();
	assert.equal(f.state.mounts, 1);
	assert.equal(f.editorProps.input.nodeId, "node");
	assert.equal("type" in f.editorProps.input, false);
	await f.commandSubmit();
	const sent = f.state.sent[0];
	assert.equal(sent?.type, "plugin-question-answer");
	assert.equal(sent?.readingThinking, "I noticed this before opening");
});

test("missing renderer keeps safe public fallback, thinking drafts and dismiss; no payload or raw errors", async () => {
	const f = await fixture({ missing: true, thinking: true });
	assert.match(document.body.textContent ?? "", /Public question/); assert.match(document.body.textContent ?? "", /Question unavailable/);
	assert.doesNotMatch(document.body.textContent ?? "", /PRIVATE_REFERENCE/);
	assert.ok(document.querySelector('[type="submit"]')!.hasAttribute("disabled")); assert.equal(f.state.mic, true);
	await act(async () => { (Array.from(document.querySelectorAll("button")).find(button => button.textContent === "Dismiss question") as HTMLElement).click(); });
	assert.equal(f.state.dismissed, 1); assert.equal(f.state.sent.length, 0);
});

test("new mounts wait for canonical readiness; a current generation survives reconciliation without remounting", async () => {
	const f = await fixture({ ready: false }); assert.equal(f.state.mounts, 0);
	assert.equal(document.querySelector('[role="status"]'), null, "canonical readiness is not a renderer failure");
	assert.equal(Array.from(document.querySelectorAll("button")).some(button => button.textContent === "Dismiss question"), false);
	f.state.ready = true; await f.render(); assert.equal(f.state.mounts, 1);
	f.state.ready = false; await f.render(); assert.equal(f.state.mounts, 1); assert.equal(f.state.updates.at(-1), false);
	await f.commandSubmit(); assert.equal(f.state.sent.length, 0);
	f.state.ready = true; await f.render(); assert.equal(f.state.mounts, 1); assert.equal(f.state.updates.at(-1), true);
});

test("canonical unknown availability is preparing or read-only failure, never renderer recovery", async () => {
	const f = await fixture({ reconciliation: "syncing", available: false, missing: true, ready: true });
	assert.equal(f.state.mounts, 0);
	assert.match(document.body.textContent ?? "", /Preparing question…/);
	assert.match(document.body.textContent ?? "", /Public question/);
	assert.doesNotMatch(document.body.textContent ?? "", /Question unavailable|Dismiss question|PRIVATE_/);
	assert.ok(document.querySelector('button[type="submit"]')?.hasAttribute("disabled"));
	await f.commandSubmit(); assert.equal(f.state.sent.length, 0);
	f.state.reconciliation = "failed"; await f.render();
	assert.match(document.body.textContent ?? "", /Public question/);
	assert.doesNotMatch(document.body.textContent ?? "", /Preparing question|Question unavailable|Dismiss question|Retry|PRIVATE_/);
	assert.equal(document.querySelector('[role="status"]'), null, "canonical failure is explained by the parent Retry banner only");
	f.state.reconciliation = "ready"; f.state.ready = false; await f.render();
	assert.match(document.body.textContent ?? "", /Question unavailable/);
	const dismiss = Array.from(document.querySelectorAll("button")).find(button => button.textContent === "Dismiss question");
	assert.ok(dismiss); assert.equal(dismiss.disabled, true, "known unavailability is distinct from interaction readiness");
});

test("new editor generations require canonical and interaction readiness independently", async () => {
	const f = await fixture({ reconciliation: "syncing", ready: true });
	assert.equal(f.state.mounts, 0);
	f.state.reconciliation = "failed"; await f.render(); assert.equal(f.state.mounts, 0);
	f.state.reconciliation = "ready"; f.state.ready = false; await f.render(); assert.equal(f.state.mounts, 0);
	assert.doesNotMatch(document.body.textContent ?? "", /Question unavailable|Dismiss question/);
	f.state.ready = true; await f.render(); assert.equal(f.state.mounts, 1);
});

test("an admitted live editor survives reconciliation read-only and rejects publications while availability is unknown", async () => {
	const f = await fixture(); const editor = document.getElementById("plugin-editor"); const props = f.editorProps;
	const before = structuredClone(f.draft.answer);
	f.state.reconciliation = "syncing"; f.state.ready = false; f.state.available = false; await f.render();
	assert.equal(f.state.mounts, 1); assert.equal(f.state.disposed, 0); assert.equal(props.signal.aborted, false);
	assert.equal(document.getElementById("plugin-editor"), editor); assert.equal(f.state.updates.at(-1), false);
	assert.equal(editor?.parentElement?.parentElement?.className, "min-w-0");
	await act(async () => { props.onChange({ status: "ready", value: "unconfirmed" }); });
	assert.deepEqual(f.draft.answer, before);
	await f.commandSubmit(); assert.equal(f.state.sent.length, 0);
	f.state.reconciliation = "failed"; await f.render();
	assert.equal(f.state.disposed, 0); assert.equal(f.state.updates.at(-1), false);
	assert.doesNotMatch(document.body.textContent ?? "", /Question unavailable|Dismiss question|Preparing question/);
	f.state.reconciliation = "ready"; f.state.available = true; await f.render();
	assert.equal(f.state.updates.at(-1), false, "busy/compacting readiness is not canonical readiness");
	await act(async () => { props.onChange({ status: "ready", value: "while busy" }); });
	assert.deepEqual(f.draft.answer, { status: "ready", value: "while busy" }, "current-owner programmatic publication survives interaction read-only state");
	f.state.ready = true; await f.render();
	assert.equal(f.state.mounts, 1); assert.equal(f.state.disposed, 0); assert.equal(f.state.updates.at(-1), true);
	await f.commandSubmit(); assert.equal(f.state.sent.length, 1);
});

test("confirmed unavailability after reconciliation revokes the retained editor and exposes recovery", async () => {
	const f = await fixture(); const props = f.editorProps;
	f.state.reconciliation = "syncing"; f.state.available = false; await f.render(); assert.equal(f.state.disposed, 0);
	f.state.reconciliation = "ready"; await f.render();
	assert.equal(f.state.disposed, 1); assert.equal(props.signal.aborted, true);
	assert.match(document.body.textContent ?? "", /Question unavailable/);
	assert.match(document.body.textContent ?? "", /Dismiss question/);
	await act(async () => { props.onChange({ status: "ready", value: "revoked" }); });
	assert.deepEqual(f.draft.answer, { status: "ready", value: "  code\n" });
	await f.commandSubmit(); assert.equal(f.state.sent.length, 0);
	f.state.available = true; await f.render(); assert.equal(f.state.mounts, 2);
});

for (const change of ["question", "registration", "unregister", "reveal"] as const) test(`unknown reconciliation does not retain a generation across ${change}`, async () => {
	const f = await fixture(); const props = f.editorProps;
	f.state.reconciliation = "syncing"; f.state.ready = false; f.state.available = false;
	if (change === "question") f.state.snapshot = { ...f.state.snapshot, occurrence: { ...f.state.snapshot.occurrence, messageId: "replacement" } };
	if (change === "registration") f.replaceRegistration({ ...f.registration!, renderer: { ...f.registration!.renderer } });
	if (change === "unregister") f.replaceRegistration(undefined);
	if (change === "reveal") f.state.reveal = true;
	await f.render(); assert.equal(f.state.disposed, 1); assert.equal(props.signal.aborted, true); assert.equal(f.state.mounts, 1);
	await act(async () => { props.onChange({ status: "ready", value: "obsolete" }); });
	assert.deepEqual(f.draft.answer, { status: "ready", value: "  code\n" });
});

for (const hook of ["absent", "pass", "handled"] as const) test(`${hook} editor hook uses host Enter default unless explicitly handled`, async () => {
	const calls: string[] = [];
	const f = await fixture(hook === "absent" ? {} : { handleKeyDown(key) { calls.push(key); return hook; } });
	let prevented = 0;
	await act(async () => { capturePluginQuestionKey({ key: "Enter", target: document.getElementById("plugin-editor"), preventDefault() { prevented++; } } as unknown as KeyboardEvent); });
	assert.equal(prevented, 1); assert.equal(f.state.sent.length, hook === "handled" ? 0 : 1);
	assert.deepEqual(calls, hook === "absent" ? [] : ["Enter"]);
});

async function pressQuestionKey(key: string, extra = {}) {
	const target = document.activeElement!;
	const event = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key, ...extra });
	Object.defineProperty(event, "target", { configurable: true, value: target });
	await act(async () => { capturePluginQuestionKey(event as unknown as KeyboardEvent); target.dispatchEvent(event); });
	return event;
}

for (const thinking of [true, false]) test(`a plugin control beside Submit belongs to the editor (thinking field: ${thinking})`, async () => {
	const calls: string[] = [];
	const f = await fixture({ submitControl: true, thinking, handleKeyDown(key) { calls.push(key); return "pass"; } });
	const control = document.getElementById("submit-control")!, slot = f.editorProps.submitRowContainer!;
	const submit = document.querySelector('button[type="submit"]')!;
	assert.equal(slot.parentElement!.nextElementSibling, submit, "it sits directly before Submit");
	assert.equal(slot.closest("[data-plugin-mount]"), slot);
	assert.equal(control.closest("[data-lh-flash-box]"), slot, "arriving here must not outline the thinking field");
	control.focus(); await pressQuestionKey("Tab");
	assert.equal(document.activeElement, thinking ? document.querySelector("[data-file-path-input]") : document.getElementById("plugin-editor"));
	control.focus(); await pressQuestionKey("Escape");
	assert.equal(document.activeElement, thinking ? document.querySelector("[data-file-path-input]") : document.body);
	assert.deepEqual(calls, ["Tab", "Escape"], "the editor's own key hook goes first");
	let page = 0; const onPage = () => { page++; }; document.addEventListener("keydown", onPage);
	control.focus();
	assert.equal((await pressQuestionKey(" ")).defaultPrevented, false); assert.equal(page, 0, "Space stays with the control");
	await pressQuestionKey(" ", { ctrlKey: true }); assert.equal(page, 1);
	document.removeEventListener("keydown", onPage);
	const form = document.querySelector("form")!;
	const send = async (submitter: Element) => { await act(async () => { form.dispatchEvent(Object.assign(new window.Event("submit", { bubbles: true, cancelable: true }), { submitter })); }); };
	await send(control); assert.equal(f.state.sent.length, 0, "an untyped plugin button is no submit button");
	await send(submit); assert.equal(f.state.sent.length, 1);
	control.focus(); await pressQuestionKey("Enter"); assert.equal(f.state.sent.length, 2);
});

test("the place beside Submit follows its editor: hidden with it, replaced with it, gone with it", async () => {
	const f = await fixture({ submitControl: true });
	const first = f.editorProps.submitRowContainer!;
	f.state.reconciliation = "syncing"; f.state.available = false; await f.render();
	assert.equal(first.isConnected, true); assert.equal(first.parentElement!.hasAttribute("hidden"), false);
	f.state.reconciliation = "ready"; f.state.available = true;
	f.replaceRegistration({ ...f.registration!, renderer: { ...f.registration!.renderer } }); await f.render();
	const second = f.editorProps.submitRowContainer!;
	assert.notEqual(second, first); assert.equal(first.isConnected, false);
	assert.equal(document.querySelectorAll("#submit-control").length, 1);
	await act(async () => { f.editorProps.onChange({ status: "broken" } as never); });
	assert.equal(document.querySelector("[data-plugin-submit-slot]")!.hasAttribute("hidden"), true, "a failed editor takes its control out of sight");
	f.replaceRegistration(undefined); await f.render();
	assert.equal(second.isConnected, false); assert.equal(document.getElementById("submit-control"), null);
});

test("a real plugin can bind Tab in the place beside Submit for as long as its editor lives", async () => {
	const f = await fixture({ missing: true }), plugin = await managedSlotPlugin();
	try {
		f.replaceRegistration(plugin.question()); await f.render();
		assert.equal(plugin.mounts.length, 1); plugin.assertBound(0);
		assert.ok(plugin.mounts[0]!.fields[1]!.closest("[data-plugin-submit-slot]"));
		f.replaceRegistration({ ...plugin.question() }); await f.render();
		assert.equal(plugin.mounts.length, 2); plugin.assertRetired(0); plugin.assertBound(1);
		f.replaceRegistration(undefined); await f.render(); plugin.assertRetired(1);
	} finally { await plugin.manager.dispose(); }
});

test("native plugin question editor uses controlled option UI without bypassing capture, field cycle or host submission", async () => {
	const calls: string[] = [];
	const f = await fixture({ choiceEditor: true, thinking: true, handleKeyDown(key) { calls.push(key); return key === "Escape" ? "handled" : "pass"; } });
	await pressQuestionKey("Tab");
	const a = document.querySelector<HTMLElement>('[role="radio"][aria-label="Choice A"]')!, b = document.querySelector<HTMLElement>('[role="radio"][aria-label="Choice B"]')!;
	assert.ok(document.activeElement === a, "host editor focus delegates to selected/first widget option");
	assert.equal((await pressQuestionKey("ArrowDown")).defaultPrevented, true); assert.ok(document.activeElement === b);
	assert.deepEqual(f.draft.answer, { status: "empty" });
	assert.equal((await pressQuestionKey(" ")).defaultPrevented, false, "capture leaves Space to the option button");
	// Linkedom has no trusted Space→click default; exercise the button's real click callback.
	await act(async () => b.click()); assert.deepEqual(f.draft.answer, { status: "ready", value: "b" });
	assert.equal(b.getAttribute("aria-checked"), "true");
	assert.equal((await pressQuestionKey("Escape")).defaultPrevented, true); assert.ok(document.activeElement === b);
	assert.equal((await pressQuestionKey("Enter")).defaultPrevented, true); assert.equal(f.state.sent.length, 1);
	assert.equal((await pressQuestionKey("Enter", { ctrlKey: true })).defaultPrevented, true); assert.equal(f.state.sent.length, 2);
	assert.deepEqual(calls, ["Escape", "Enter"], "reserved Mod+Enter never reaches the editor hook");
	clearFocusFlash();
	await pressQuestionKey("Tab"); assert.ok(document.activeElement === document.querySelector('[data-testid="thinking-field"] [data-file-path-input]'));
	assert.equal(document.querySelectorAll(".lh-focus-flash").length, 1, "the field Tab lands in flashes");
	await pressQuestionKey("Tab"); assert.ok(document.activeElement === b);
	f.state.ready = false; await f.render(); assert.ok(b.hasAttribute("disabled"));
	assert.equal((await pressQuestionKey("Enter", { ctrlKey: true })).defaultPrevented, false); assert.equal(f.state.sent.length, 2);
});

for (const hook of ["absent", "pass"] as const) for (const field of ["thinking", "reading", "none"] as const) test(`${hook} editor Escape moves directly to ${field}, claims that event and preserves the following host Enter`, async () => {
	const calls: string[] = [];
	const f = await fixture({ keyboard: true, thinking: field === "thinking", check: field === "reading", ...(hook === "pass" ? { handleKeyDown(key) { calls.push(key); return "pass"; } } : {}) });
	if (field === "reading") { f.state.reveal = false; f.state.expanded = true; await f.render(); }
	const editor = document.getElementById("plugin-editor")!;
	editor.focus();
	const next = field === "none" ? document.body : document.querySelector<HTMLElement>(`[data-testid="${field === "thinking" ? "thinking-field" : "reading-thinking-field"}"] [data-file-path-input]`)!;
	assert.ok(next);
	let aborts = 0;
	const onAbort = () => { aborts++; };
	window.addEventListener("lh:kbd-abort-turn", onAbort);
	let escape: Event;
	try { escape = await pressQuestionKey("Escape"); } finally { window.removeEventListener("lh:kbd-abort-turn", onAbort); }
	assert.equal(escape.defaultPrevented, true); assert.equal(pluginQuestionKeySuppressed(escape), true);
	assert.equal(aborts, 0); assert.equal(f.state.sent.length, 0);
	assert.equal(document.activeElement, next, "one Escape leaves the plugin without an intermediate unfocused state when a local host field exists");
	assert.deepEqual(calls, hook === "pass" ? ["Escape"] : []);
	if (field !== "none") Object.defineProperty(next, "isContentEditable", { configurable: true, value: true });
	await pressQuestionKey("Enter");
	assert.equal(f.state.sent.length, field === "reading" ? 0 : 1, "the next Enter preserves the existing host field default (reading keeps its newline)");
	if (field === "reading") { await pressQuestionKey("Enter", { ctrlKey: true }); assert.equal(f.state.sent.length, 0, "Mod+Enter in Thinking while reading leaves the field, as with a built-in question"); assert.notEqual(document.activeElement, next); }
	assert.deepEqual(calls, hook === "pass" ? ["Escape"] : []);
	if (field === "none") {
		await pressQuestionKey("Tab"); assert.equal(document.activeElement, editor, "Tab re-enters the existing local editor chain");
	}
});

test("Escape chooses Your thinking before reading in the existing local chain", async () => {
	const f = await fixture({ thinking: true, check: true });
	f.state.reveal = false; f.state.expanded = true; await f.render();
	document.getElementById("plugin-editor")!.focus(); await pressQuestionKey("Escape");
	assert.equal(document.activeElement, document.querySelector('[data-testid="thinking-field"] [data-file-path-input]'));
	assert.equal(f.state.sent.length, 0);
});

test("an editor-claimed Escape keeps focus and performs no host navigation or submission; Tab indentation remains editor-owned", async () => {
	const calls: string[] = [];
	const f = await fixture({ thinking: true, handleKeyDown(key) { calls.push(key); return "handled"; } });
	const editor = document.getElementById("plugin-editor")!; editor.focus();
	for (const key of ["Escape", "Tab"]) {
		const event = await pressQuestionKey(key);
		assert.equal(event.defaultPrevented, true); assert.equal(pluginQuestionKeySuppressed(event), true);
		assert.equal(document.activeElement, editor); assert.equal(f.state.sent.length, 0);
	}
	assert.deepEqual(calls, ["Escape", "Tab"]);
});

test("editor Escape ignores modifiers and IME/229, inactive and hidden docks, and covered foreground layers", async () => {
	const calls: string[] = [];
	const f = await fixture({ thinking: true, handleKeyDown(key) { calls.push(key); return "pass"; } });
	const editor = document.getElementById("plugin-editor")!; editor.focus();
	const untouched = async (extra = {}) => {
		const event = await pressQuestionKey("Escape", extra);
		assert.equal(event.defaultPrevented, false); assert.equal(document.activeElement, editor);
		assert.equal(f.state.sent.length, 0); assert.deepEqual(calls, []);
	};
	for (const extra of [{ shiftKey: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }, { keyCode: 229 }]) await untouched(extra);
	f.state.expanded = false; await f.render(); await untouched();
	f.state.expanded = true; f.state.ready = false; await f.render(); await untouched();
	f.state.ready = true; f.state.reconciliation = "syncing"; await f.render(); await untouched();
	f.state.reconciliation = "failed"; await f.render(); await untouched();
	f.state.reconciliation = "ready"; await f.render();
	const root = document.querySelector<HTMLElement>('[data-testid="plugin-question-dock"]')!;
	root.hidden = true; await untouched(); root.hidden = false;
	const modal = document.createElement("div"); modal.setAttribute("role", "dialog"); document.body.append(modal);
	await untouched(); modal.remove();
	await pressQuestionKey("Escape"); assert.deepEqual(calls, ["Escape"]);
	assert.equal(document.activeElement, document.querySelector('[data-testid="thinking-field"] [data-file-path-input]'));
});

test("the same editor Escape claim suppresses the snapshotted layer close as well as the global fallback", async () => {
	const f = await fixture({ keyboard: true, thinking: true });
	const layers = createInteractionLayers(); let closes = 0, aborts = 0;
	const remove = layers.register({ id: "question-view", kind: "view", rootRef: { current: document.querySelector<HTMLElement>('[data-testid="plugin-question-dock"]') }, onClose() { closes++; return "closed"; } });
	const onAbort = () => { aborts++; }; window.addEventListener("lh:kbd-abort-turn", onAbort);
	try {
		const editor = document.getElementById("plugin-editor")!; editor.focus();
		const event = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" });
		Object.defineProperty(event, "target", { configurable: true, value: editor });
		await act(async () => {
			layers.captureKeyDown(event as unknown as KeyboardEvent);
			editor.dispatchEvent(event);
			assert.equal(layers.dispatchEscape(event as unknown as KeyboardEvent), null);
		});
		assert.equal(event.defaultPrevented, true); assert.equal(pluginQuestionKeySuppressed(event), true);
		assert.equal(closes, 0); assert.equal(aborts, 0); assert.equal(f.state.sent.length, 0);
		assert.equal(document.activeElement, document.querySelector('[data-testid="thinking-field"] [data-file-path-input]'));
	} finally { remove(); window.removeEventListener("lh:kbd-abort-turn", onAbort); }
});

test("a pending unadopted editor cannot claim Escape or move focus", async () => {
	const calls: string[] = [];
	await fixture({ thinking: true, asyncMount: true, handleKeyDown(key) { calls.push(key); return "pass"; } });
	const editor = document.getElementById("plugin-editor")!; editor.focus();
	const event = await pressQuestionKey("Escape");
	assert.equal(event.defaultPrevented, false); assert.equal(pluginQuestionKeySuppressed(event), false);
	assert.equal(document.activeElement, editor); assert.deepEqual(calls, []);
});

test("folding/canonical replacement preserve editor generation, active updates and ready-state drafts", async () => {
	const f = await fixture(); assert.equal(f.state.mounts, 1); assert.equal(f.state.mic, false);
	assert.equal(document.querySelector('[data-testid="thinking-field"]'), null);
	assert.equal(Array.from(document.querySelectorAll("button")).some(button => button.textContent === "Dismiss question"), false, "healthy no-thinking questions have no dismissal action either");
	f.state.expanded = false; await f.render(); assert.equal(f.state.updates.at(-1), false); await f.commandSubmit(); assert.equal(f.state.sent.length, 0);
	f.state.snapshot = structuredClone(f.state.snapshot); f.state.expanded = true; await f.render();
	assert.equal(f.state.mounts, 1); assert.equal(f.state.disposed, 0); assert.equal(f.state.updates.at(-1), true);
	await f.commandSubmit(); assert.equal(f.state.sent.length, 1); assert.equal(f.state.sent[0]!.type, "plugin-question-answer");
});

test("component host commands suppress IME/229 without preventing native editing, and covered scopes stay inert", async () => {
	const f = await fixture();
	let prevented = 0;
	await act(async () => {
		for (const extra of [{ isComposing: true }, { keyCode: 229 }]) capturePluginQuestionKey({ key: "Enter", ctrlKey: true, target: document.getElementById("plugin-editor"), ...extra, preventDefault() { prevented++; } } as unknown as KeyboardEvent);
	});
	assert.equal(prevented, 0); assert.equal(f.state.sent.length, 0);
	const enter = async () => { await act(async () => { capturePluginQuestionKey({ key: "Enter", target: document.getElementById("plugin-editor"), preventDefault() {} } as unknown as KeyboardEvent); }); };
	const root = document.querySelector('[data-testid="plugin-question-dock"]') as HTMLElement; root.hidden = true;
	await enter(); await f.commandSubmit(); assert.equal(f.state.sent.length, 0);
	root.hidden = false;
	const modal = document.createElement("div"); modal.setAttribute("role", "dialog"); document.body.append(modal);
	await enter(); await f.commandSubmit(); assert.equal(f.state.sent.length, 0, "foreground modal blocks both native and chord submission");
	modal.remove(); await enter(); assert.equal(f.state.sent.length, 1);
});

test("asynchronous mount is never answer-ready before adoption and stale callbacks cannot submit", async () => {
	const f = await fixture({ asyncMount: true });
	await f.commandSubmit(); assert.equal(f.state.sent.length, 0);
	const old = f.editorProps;
	f.state.available = false; await f.render();
	let disposed = 0;
	await act(async () => { f.mount.resolve({ update() {}, focus() {}, dispose() { disposed++; } }); });
	assert.equal(disposed, 1); assert.equal(old.signal.aborted, true);
	await act(async () => { old.onChange({ status: "ready", value: "STALE" }); });
	assert.deepEqual(f.draft.answer, { status: "ready", value: "  code\n" });
	await f.commandSubmit(); assert.equal(f.state.sent.length, 0);
});

test("explicit answer-speech opt-in awaits final STT delivery before reading refs and submitting", async () => {
	const f = await fixture({ append: true }); assert.equal(f.state.mic, true);
	await act(async () => { f.dictation.toggle(); });
	await act(async () => { f.socket.open(); f.socket.final("first"); });
	await f.commandSubmit(); assert.equal(f.dictation.phase, "stopping"); assert.equal(f.state.sent.length, 0);
	await act(async () => { f.socket.final("tail"); f.socket.end(); });
	assert.deepEqual(f.state.speech, ["first tail"]); assert.equal(f.state.sent.length, 0);
	await act(async () => { f.delivery.resolve(); });
	assert.equal(f.state.sent.length, 1); const input = f.state.sent[0]!;
	assert.equal(input.type, "plugin-question-answer"); if (input.type === "plugin-question-answer") { assert.equal(input.answer, "  code\nfirst tail"); assert.equal("thinking" in input, false); }
	assert.deepEqual(f.state.fallback, []);
});

test("in-flight editor speech cannot publish or submit while its retained generation is unconfirmed", async () => {
	const f = await fixture({ append: true });
	await act(async () => { f.dictation.toggle(); });
	await act(async () => { f.socket.open(); f.socket.final("in flight"); });
	await f.commandSubmit();
	await act(async () => { f.socket.end(); });
	assert.deepEqual(f.state.speech, ["in flight"]); assert.equal(f.state.sent.length, 0);
	f.state.reconciliation = "syncing"; f.state.ready = false; f.state.available = false; await f.render();
	assert.equal(f.state.disposed, 0);
	await act(async () => { f.delivery.resolve(); });
	assert.deepEqual(f.draft.answer, { status: "ready", value: "  code\n" });
	assert.equal(f.state.sent.length, 0); assert.equal(f.state.disposed, 0);
});

for (const reconciliation of ["syncing", "failed"] as const) test(`current answer capture starts final delivery during ${reconciliation} without losing or replaying its draft`, async () => {
	const f = await fixture({ append: true });
	await act(async () => { f.dictation.toggle(); }); const socket = f.socket;
	await act(async () => { socket.open(); socket.final("first"); });
	f.state.reconciliation = reconciliation; f.state.ready = false; await f.render();
	assert.equal(f.state.available, true, "cached authority still belongs to this admitted current owner");
	assert.equal(f.state.updates.at(-1), false); assert.equal(f.dictation.phase, "recording");
	await act(async () => { f.dictation.stop(); });
	await act(async () => { socket.final("tail"); socket.end(); });
	assert.deepEqual(f.state.speech, ["first tail"], "read-only current owner still receives its already-captured final");
	assert.equal(f.state.sent.length, 0);
	await act(async () => { f.delivery.resolve(); });
	const expected = "  code\nfirst tail";
	assert.deepEqual(f.draft.answer, { status: "ready", value: expected });
	await f.commandSubmit(); assert.equal(f.state.sent.length, 0, "canonical submission remains gated");
	f.state.reconciliation = "ready"; f.state.ready = true; await f.render();
	await act(async () => { await f.dictation.finish(); socket.end(); });
	assert.deepEqual(f.state.speech, ["first tail"]); assert.deepEqual(f.draft.answer, { status: "ready", value: expected });
	await f.commandSubmit(); const input = f.state.sent[0]!;
	assert.equal(input.type, "plugin-question-answer"); if (input.type === "plugin-question-answer") assert.equal(input.answer, expected);
	assert.equal(f.state.sent.length, 1); assert.equal(f.state.mounts, 1);
});

for (const reconciliation of ["syncing", "failed"] as const) test(`in-flight answer publication completes during ${reconciliation} without losing its current-owner final`, async () => {
	const f = await fixture({ append: true });
	await act(async () => { f.dictation.toggle(); }); const socket = f.socket;
	await act(async () => { socket.open(); socket.final("first"); });
	await f.commandSubmit();
	await act(async () => { socket.final("tail"); socket.end(); });
	assert.deepEqual(f.state.speech, ["first tail"]);
	assert.deepEqual(f.draft.answer, { status: "ready", value: "  code\n" }, "plugin publication is still awaiting its async delivery");
	f.state.reconciliation = reconciliation; f.state.ready = false; await f.render();
	assert.equal(f.state.available, true); assert.equal(f.state.disposed, 0); assert.equal(f.state.updates.at(-1), false);
	await act(async () => { f.delivery.resolve(); });
	const expected = "  code\nfirst tail";
	assert.deepEqual(f.draft.answer, { status: "ready", value: expected });
	assert.equal(f.state.sent.length, 0, "the pending submit must not POST while canonical state is unknown");
	f.state.reconciliation = "ready"; f.state.ready = true; await f.render();
	await act(async () => { await f.dictation.finish(); });
	assert.deepEqual(f.state.speech, ["first tail"]); assert.deepEqual(f.draft.answer, { status: "ready", value: expected });
	await f.commandSubmit(); const input = f.state.sent[0]!;
	assert.equal(input.type, "plugin-question-answer"); if (input.type === "plugin-question-answer") assert.equal(input.answer, expected);
	assert.equal(f.state.sent.length, 1); assert.equal(f.state.mounts, 1);
});

test("an admitted async editor keeps its first current-owner publication and adoption during reconciliation", async () => {
	const f = await fixture({ asyncMount: true, deferPublication: true }); const props = f.editorProps;
	assert.deepEqual(f.draft.answer, { status: "empty" }); assert.equal(f.state.mounts, 1);
	f.state.reconciliation = "syncing"; f.state.ready = false; await f.render();
	const expected = "  delayed initial answer\n";
	await act(async () => { props.onChange({ status: "ready", value: expected }); });
	assert.deepEqual(f.draft.answer, { status: "ready", value: expected });
	await f.commandSubmit(); assert.equal(f.state.sent.length, 0);
	await act(async () => { f.mount.resolve({ update(value) { f.state.updates.push(value.active); }, focus() {}, dispose() { f.state.disposed++; } }); });
	assert.equal(f.state.updates.at(-1), false); assert.equal(props.signal.aborted, false); assert.equal(f.state.disposed, 0);
	f.state.reconciliation = "failed"; await f.render();
	assert.deepEqual(f.draft.answer, { status: "ready", value: expected }); assert.equal(f.state.updates.at(-1), false);
	f.state.reconciliation = "ready"; f.state.ready = true; await f.render();
	assert.equal(f.state.mounts, 1); assert.equal(f.state.updates.at(-1), true);
	assert.deepEqual(f.draft.answer, { status: "ready", value: expected });
	await f.commandSubmit(); const input = f.state.sent[0]!;
	assert.equal(input.type, "plugin-question-answer"); if (input.type === "plugin-question-answer") assert.equal(input.answer, expected);
	assert.equal(f.state.sent.length, 1);
});

test("thinking-on speech stays host-owned, empty thinking remains an applicable answer channel", async () => {
	const f = await fixture({ append: true, thinking: true });
	await f.commandSubmit(); let input = f.state.sent[0]!; if (input.type === "plugin-question-answer") assert.equal(input.thinking, "");
	f.state.sent.length = 0;
	await act(async () => { f.dictation.toggle(); }); await act(async () => { f.socket.open(); f.socket.final("thinking"); });
	await f.commandSubmit(); await act(async () => { f.socket.final("tail"); f.socket.end(); });
	input = f.state.sent[0]!; assert.equal(input.type, "plugin-question-answer"); if (input.type === "plugin-question-answer") { assert.equal(input.answer, "  code\n"); assert.equal(input.thinking, "thinking tail"); }
	assert.deepEqual(f.state.speech, []); assert.deepEqual(f.state.fallback, []);
});

for (const transition of [
	{ label: "syncing with unknown availability", reconciliation: "syncing", ready: false, available: false },
	{ label: "failed canonical read with unknown availability", reconciliation: "failed", ready: false, available: false },
	{ label: "interaction not ready during compaction", reconciliation: "ready", ready: false, available: true },
	{ label: "plugin unavailable", reconciliation: "ready", ready: true, available: false },
] as const) test(`active host-thinking capture retains its final exactly once during ${transition.label}`, async () => {
	const f = await fixture({ thinking: true, append: true });
	f.draft.thinking = "  existing thought";
	await act(async () => { f.dictation.toggle(); });
	const socket = f.socket;
	await act(async () => { socket.open(); socket.final("first"); });
	assert.equal(f.dictation.phase, "recording");
	assert.equal(f.draft.thinking, "  existing thought", "the active capture still buffers its final");
	Object.assign(f.state, transition); await f.render();
	assert.equal(f.dictation.phase, "recording", "ordinary readiness changes do not revoke the host destination");
	await act(async () => { f.dictation.stop(); });
	assert.equal(f.dictation.phase, "stopping");
	await act(async () => { socket.final("tail"); socket.end(); });
	const expected = "  existing thought first tail";
	assert.equal(f.dictation.phase, "idle");
	assert.equal(f.draft.thinking, expected, "final delivery updates the same host draft despite readiness gates");
	assert.deepEqual(f.state.speech, []); assert.deepEqual(f.state.fallback, []); assert.equal(f.state.sent.length, 0);
	f.state.reconciliation = "ready"; f.state.ready = true; f.state.available = true; await f.render();
	await act(async () => { await f.dictation.finish(); socket.end(); });
	assert.equal(f.draft.thinking, expected, "resuming and repeated finish do not replay a delivered final");
	await f.commandSubmit();
	const input = f.state.sent[0]!; assert.equal(input.type, "plugin-question-answer");
	if (input.type === "plugin-question-answer") assert.equal(input.thinking, expected);
	assert.equal(f.state.sent.length, 1);
});

for (const change of ["question key", "reveal"] as const) test(`host-thinking capture is still discarded after ${change} changes its destination`, async () => {
	const f = await fixture({ thinking: true }); f.draft.thinking = "keep this draft";
	await act(async () => { f.dictation.toggle(); }); const socket = f.socket;
	await act(async () => { socket.open(); socket.final("obsolete first"); });
	assert.equal(f.dictation.phase, "recording");
	if (change === "question key") f.state.snapshot = { ...f.state.snapshot, occurrence: { ...f.state.snapshot.occurrence, messageId: "new question" } };
	else f.state.reveal = true;
	await f.render();
	assert.equal(f.dictation.phase, "idle"); assert.equal(f.dictation.active, false);
	await act(async () => { socket.final("obsolete tail"); socket.end(); });
	assert.equal(f.draft.thinking, "keep this draft");
	assert.deepEqual(f.state.fallback, []); assert.equal(f.state.sent.length, 0);
});

test("unrevealed check finishes reading speech before reveal, then shows disabled mic without opt-in", async () => {
	const f = await fixture({ check: true }); assert.equal(f.state.mic, true); assert.equal(f.state.mounts, 0, "no plugin slot runs before check reveal");
	await act(async () => { f.dictation.toggle(); }); await act(async () => { f.socket.open(); f.socket.final("reading"); });
	await act(async () => { (document.querySelector('[data-testid="teach-check-reveal"]') as HTMLElement).click(); });
	assert.equal(f.state.reveal, true); assert.equal(f.dictation.phase, "stopping");
	await act(async () => { f.socket.final("tail"); f.socket.end(); });
	assert.equal(f.draft.readingThinking, "reading tail"); assert.equal(f.state.reveal, false);
	await f.render(); assert.equal(f.state.mic, false); assert.ok(document.querySelector('[data-testid="reading-thinking-field"]'));
	const mic = Array.from(document.querySelectorAll("button")).find(button => button.textContent?.includes("Dictate")); assert.ok(mic); assert.equal(mic.hasAttribute("disabled"), true);
	await f.commandSubmit(); const input = f.state.sent[0]!; if (input.type === "plugin-question-answer") { assert.equal(input.readingThinking, "reading tail"); assert.equal("thinking" in input, false); }
	assert.deepEqual(f.state.fallback, []);
});


for (const check of [false, true]) test(`healthy ${check ? "teach" : "probe"} thinking uses the native framed field without Dismiss`, async () => {
	const f = await fixture({ thinking: true, check });
	if (check) { f.state.reveal = false; f.state.expanded = true; await f.render(); }
	const frame = document.querySelector<HTMLElement>('[data-testid="thinking-field"]')!;
	assert.ok(frame);
	for (const token of ["rounded-[10px]", "border", "border-border/70", "bg-background/60", "focus-within:border-primary/50"]) assert.ok(frame.classList.contains(token), token);
	assert.equal(frame.parentElement?.tagName, "FORM");
	for (const token of ["border-t", "border-border/60", "p-1.5"]) assert.ok(frame.parentElement?.classList.contains(token), token);
	const label = frame.firstElementChild!;
	assert.equal(label.textContent?.toLowerCase(), "your thinking");
	for (const token of ["px-2.5", "pt-2", "text-xs", "font-medium", "uppercase"]) assert.ok(label.classList.contains(token), token);
	const input = frame.querySelector<HTMLElement>("[data-file-path-input]")!;
	assert.ok(input);
	assert.equal(input.getAttribute("data-placeholder"), "Your thinking");
	for (const token of ["field-sizing-content", "lh-input", "max-h-48", "w-full", "resize-none", "bg-transparent", "px-2.5", "py-2", "outline-none", "placeholder:text-muted-foreground/70", "min-h-10"]) assert.ok(input.classList.contains(token), token);
	const submit = frame.querySelector<HTMLButtonElement>('button[type="submit"]')!;
	assert.ok(submit); assert.equal(submit.disabled, false);
	assert.equal(submit.textContent, "Submit answer");
	assert.equal(input.classList.contains("min-h-[4.5rem]"), false, "even teaching starts with the approved compact field");
	const row = submit.closest(".lh-submit-row")!;
	const hint = row.querySelector('span[aria-hidden="true"]')!;
	assert.ok(hint); assert.equal(hint.textContent, "↵ submits · ⇧↵ newline");
	for (const token of ["pl-1.5", "text-xs", "text-muted-foreground"]) assert.ok(hint.classList.contains(token), token);
	assert.ok(row.classList.contains("p-1"));
	assert.ok(submit.parentElement?.classList.contains("ml-auto"));
	for (const token of ["h-9", "rounded-[6px]", "px-3.5", "text-sm", "font-medium"]) assert.ok(submit.classList.contains(token), token);
	assert.equal(document.getElementById("plugin-editor")?.closest("form"), null, "arbitrary plugin DOM stays outside the host form");
	assert.equal(Array.from(document.querySelectorAll("button")).some(button => button.textContent === "Dismiss question"), false);
	assert.equal(f.state.dismissed, 0);
});

test("framed PathInput preserves the thinking ref, typed draft and native editing keys", async () => {
	const f = await fixture({ thinking: true });
	const input = document.querySelector<HTMLElement>('[data-testid="thinking-field"] [data-file-path-input]')!;
	// linkedom does not implement the browser's isContentEditable getter.
	Object.defineProperty(input, "isContentEditable", { configurable: true, value: true });
	await act(async () => {
		document.getElementById("plugin-editor")!.focus();
		capturePluginQuestionKey({ key: "Tab", target: document.getElementById("plugin-editor"), preventDefault() {} } as unknown as KeyboardEvent);
	});
	assert.equal(document.activeElement, input, "host Tab still reaches the thinking ref through its frame");
	await act(async () => { input.textContent = "  typed thinking\nwith spaces  "; input.dispatchEvent(new window.Event("input", { bubbles: true })); });
	assert.equal(f.draft.thinking, "  typed thinking\nwith spaces  ");
	for (const extra of [{ shiftKey: true }, { altKey: true }, { ctrlKey: true, isComposing: true }, { ctrlKey: true, keyCode: 229 }]) {
		await act(async () => { input.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter", ...extra })); });
		assert.equal(f.state.sent.length, 0);
	}
	for (const extra of [{}, { ctrlKey: true }, { metaKey: true }]) {
		f.state.sent.length = 0;
		await act(async () => { input.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter", ...extra })); });
		assert.equal(f.state.sent.length, 1, "plain Enter and both universal submit chords work in host thinking");
	}
	const sent = f.state.sent[0]!; assert.equal(sent.type, "plugin-question-answer");
	if (sent.type === "plugin-question-answer") assert.equal(sent.thinking, "  typed thinking\nwith spaces  ");
});

for (const failure of ["backend", "missing", "editor", "presentation"] as const) test(`${failure} fallback retains Dismiss and recovers to a healthy form`, async () => {
	const f = await fixture({ thinking: true, available: failure !== "backend", missing: failure === "missing", editorFails: failure === "editor",
		...(failure === "presentation" ? { question: async () => { throw new Error("PRIVATE_PRESENTATION_FAILURE"); } } : {}),
	});
	assert.match(document.body.textContent ?? "", /Question unavailable/);
	assert.doesNotMatch(document.body.textContent ?? "", /PRIVATE_/);
	assert.ok(document.querySelector('button[type="submit"]')?.hasAttribute("disabled"));
	const dismiss = Array.from(document.querySelectorAll("button")).find(button => button.textContent === "Dismiss question")!;
	assert.ok(dismiss); assert.equal(dismiss.disabled, false);
	await act(async () => { dismiss.click(); });
	assert.equal(f.state.dismissed, 1); assert.equal(f.state.sent.length, 0);
	f.state.available = true;
	f.replaceRegistration({ pluginId: "fixture", renderer: { id: "code", supportedContractVersions: [1], mountQuestion(container) { container.textContent = "Recovered question"; }, mountAnswerEditor(container, props) {
		const editor = container.ownerDocument.createElement("textarea"); editor.id = "plugin-editor"; container.append(editor);
		props.onChange({ status: "ready", value: "recovered answer" });
		return { update() {}, focus() { editor.focus(); }, dispose() {} };
	} } });
	await f.render();
	assert.equal(document.querySelector('[role="status"]'), null);
	assert.match(document.body.textContent ?? "", /Recovered question/);
	assert.equal(Array.from(document.querySelectorAll("button")).some(button => button.textContent === "Dismiss question"), false);
	assert.equal(document.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled, false);
	await f.commandSubmit(); assert.equal(f.state.sent.length, 1);
});

test("late custom-presentation cleanup cannot erase a replacement slot", async () => {
	const oldCleanup = deferred<() => void>();
	let oldContainer!: HTMLElement;
	const f = await fixture({ question: async container => { oldContainer = container; container.textContent = "old presentation"; return oldCleanup.promise; } });
	assert.match(document.body.textContent ?? "", /old presentation/);
	const previous = f.registration!;
	f.replaceRegistration({ ...previous, renderer: { ...previous.renderer, mountQuestion(container) { container.textContent = "new presentation"; } } });
	await f.render(); assert.match(document.body.textContent ?? "", /new presentation/);
	await act(async () => { oldCleanup.resolve(() => { oldContainer.replaceChildren(); }); });
	assert.match(document.body.textContent ?? "", /new presentation/);
});

test("renderer replacement cancels an old capture rather than delivering it to the new editor", async () => {
	const f = await fixture({ append: true });
	await act(async () => { f.dictation.toggle(); }); await act(async () => { f.socket.open(); f.socket.final("old editor speech"); });
	const replacementSpeech: string[] = [];
	f.replaceRegistration({ ...f.registration!, renderer: { ...f.registration!.renderer, mountAnswerEditor(_container, props) { props.onChange({ status: "ready", value: "new" }); return { update() {}, focus() {}, dispose() {}, appendTranscript(text) { replacementSpeech.push(text); } }; } } });
	await f.render();
	assert.equal(f.dictation.active, false); assert.deepEqual(replacementSpeech, []); assert.deepEqual(f.state.speech, []); assert.deepEqual(f.state.fallback, []);
});

test("a plugin question mounts and submits without the donor confidence control", async () => {
	const f = await fixture();
	assert.equal("mountConfidence" in f.editorProps, false);
	assert.equal(document.querySelector('[data-testid="confidence-slider"]'), null);
	await f.commandSubmit();
	const sent = f.state.sent.at(-1);
	assert.equal(sent?.type, "plugin-question-answer");
	assert.equal(sent && "confidence" in sent, false);
});

test("failed speech aborts question reveal, retains reading and allows an explicit retry", async () => {
	const f = await fixture({ check: true });
	f.draft.readingThinking = "existing reading"; await f.render();
	await act(async () => { f.dictation.toggle(); }); await act(async () => { f.socket.open(); });
	const reveal = () => document.querySelector<HTMLElement>('[data-testid="teach-check-reveal"]')!;
	await act(async () => { reveal().click(); }); assert.equal(f.dictation.phase, "stopping");
	await act(async () => { f.socket.end(1006); });
	assert.equal(f.state.reveal, true); assert.equal(f.draft.readingThinking, "existing reading");
	assert.match(document.body.textContent ?? "", /Deepgram connection lost/);
	await act(async () => { reveal().click(); }); assert.equal(f.state.reveal, false);
});

test("failed speech aborts plugin answer submission and releases its latch", async () => {
	const f = await fixture({ thinking: true });
	f.draft.thinking = "existing thinking"; await f.render();
	await act(async () => { f.dictation.toggle(); }); await act(async () => { f.socket.open(); });
	await f.commandSubmit(); assert.equal(f.dictation.phase, "stopping");
	await act(async () => { f.socket.end(1006); });
	assert.equal(f.state.sent.length, 0); assert.equal(f.draft.thinking, "existing thinking");
	assert.match(document.body.textContent ?? "", /Deepgram connection lost/);
	assert.equal(document.querySelector('button[type="submit"]')!.hasAttribute("disabled"), false);
	await f.commandSubmit(); assert.equal(f.state.sent.length, 1);
});

test("failed speech aborts unavailable plugin dismissal and releases its latch", async () => {
	const f = await fixture({ missing: true, thinking: true });
	f.draft.thinking = "existing thinking"; await f.render();
	await act(async () => { f.dictation.toggle(); }); await act(async () => { f.socket.open(); });
	const dismiss = () => Array.from(document.querySelectorAll("button")).find(button => button.textContent === "Dismiss question")!;
	await act(async () => { dismiss().click(); }); assert.equal(f.dictation.phase, "stopping");
	await act(async () => { f.socket.end(1006); });
	assert.equal(f.state.dismissed, 0); assert.equal(f.draft.thinking, "existing thinking");
	assert.match(document.body.textContent ?? "", /Deepgram connection lost/);
	await act(async () => { dismiss().click(); }); assert.equal(f.state.dismissed, 1);
});

test("the question and the plugin's editor scroll together, above a thinking field that stays in place", async () => {
	await fixture({ thinking: true, submitControl: true });
	const areas = document.querySelectorAll("[data-dock-scroll-area]"), area = areas[0]!;
	assert.equal(areas.length, 1);
	assert.ok(area.textContent!.includes(saved.input.question));
	assert.ok(area.contains(document.getElementById("plugin-editor")));
	for (const pinned of ['[data-testid="thinking-field"]', 'button[type="submit"]', "#submit-control"])
		assert.equal(area.contains(document.querySelector(pinned)!), false, pinned);
});

test("Tab from the thinking field brings a scrolled-away editor into view before it flashes", async () => {
	await fixture({ thinking: true });
	// An editor may focus itself without scrolling, as CodeMirror does. Here it sits 900 down a 300 area.
	const area = document.querySelector<HTMLElement>("[data-dock-scroll-area]")!, editor = document.getElementById("plugin-editor")!;
	let scrolled = 0, atFlash = -1;
	Object.defineProperties(area, { clientHeight: { value: 300 }, scrollHeight: { value: 1200 }, clientTop: { value: 0 }, scrollTop: { get: () => scrolled, set: (value: number) => { scrolled = value; } } });
	area.getBoundingClientRect = () => ({ top: 0, bottom: 300 }) as DOMRect;
	editor.getBoundingClientRect = () => ({ top: 900 - scrolled, bottom: 1000 - scrolled }) as DOMRect;
	const box = editor.closest<HTMLElement>("[data-lh-flash-box]")!;
	box.getBoundingClientRect = () => { atFlash = scrolled; return { left: 0, right: 50, top: 900 - scrolled, bottom: 1000 - scrolled } as DOMRect; };
	document.querySelector<HTMLElement>('[data-testid="thinking-field"] [data-file-path-input]')!.focus();
	await pressQuestionKey("Tab");
	assert.equal(document.activeElement, editor); assert.equal(scrolled, 1000 - 292); assert.equal(atFlash, scrolled);
	await pressQuestionKey("Tab");
	assert.equal(scrolled, 1000 - 292, "going back to the thinking field moves nothing");
	clearFocusFlash();
});
