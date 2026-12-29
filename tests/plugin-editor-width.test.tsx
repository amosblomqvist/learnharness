import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { StickToBottom } from "use-stick-to-bottom";
import { DockOverlay } from "../components/chat.tsx";
import { appendToPrimaryInput } from "../components/dictation.tsx";
import { AppearanceProvider, useAppearance } from "../components/settings/appearance.tsx";
import { DEFAULT_THEME, type PluginFrontendContext, type PluginProblemSnapshot, type PluginQuestionSnapshot } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const occurrence = { messageId: "pose", contentIndex: 0, toolCallId: "call", toolName: "code" };
const owner = { pluginId: "fixture", typeId: "code", label: "Code", contractVersion: 1, protocolVersion: 1 } as const;
const question: PluginQuestionSnapshot = { ...owner, questionId: "q1", variant: "probe", occurrence, showThinking: true,
	input: { question: "Public question", payload: {} }, questionSchema: { type: "object" }, answerSchema: { type: "string" }, requiresAnswerRefinement: false };
const problem: PluginProblemSnapshot = { ...owner, problemId: "p1", input: { statement: "Public practice problem", payload: {}, mode: "composition", modelSolution: "Fixture" },
	problemSchema: { type: "object" }, submissionSchema: { type: "string" }, requiresSubmissionRefinement: false, requiresProcessing: false };
const noop = () => {};
const refuse = async () => false;
const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; };
type WidthHint = () => number | undefined | Promise<number | undefined>;

// Linkedom exercises the real registered mount, lease and dock renderer; a
// browser separately exercises layout and scrolling with CodeMirror.
async function fixture(kind: "question" | "practice" | "native-practice", initialHint?: WidthHint, { adaptive = true, reveal = false, deferMount = false, dismissOnly = false } = {}) {
	const state = { key: occurrence, available: true, requiresReveal: reveal, chatId: "width-fixture", active: true, practiceAfterNext: false, problemId: problem.problemId };
	const calls = { mounts: 0, hints: 0, dismissals: 0, micAvailable: false };
	let changeAppearance!: ReturnType<typeof useAppearance>["onAppearanceChange"], context!: PluginFrontendContext;
	let changeDraft!: (value: { status: "ready"; value: string }) => void, unregister = noop;
	const mountGate = deferred<void>();
	const register = (getHint?: WidthHint) => {
		const mount = (container: HTMLElement, props: { onChange(value: { status: "ready"; value: string }): void }) => {
			calls.mounts++; changeDraft = props.onChange;
			const field = container.ownerDocument.createElement("textarea");
			field.id = "width-test-editor"; container.append(field);
			props.onChange({ status: "ready", value: "initial" });
			const handle = { update() {}, dispose() {}, focus() { field.focus(); },
				...(getHint ? { getPreferredContentWidth() { calls.hints++; return getHint(); } } : {}) };
			return deferMount ? mountGate.promise.then(() => handle) : handle;
		};
		return kind === "question"
			? context.registerQuestionRenderer({ id: "code", supportedContractVersions: [1], mountAnswerEditor: mount })
			: context.registerProblemRenderer({ id: "code", supportedContractVersions: [1], mountSubmissionEditor: mount });
	};
	const pluginDraft = { answer: { status: "empty" } as import("../src/core/index.ts").PluginQuestionAnswerState, thinking: "", readingThinking: "" };
	const practiceDraft = { submission: { status: "empty" } as import("../src/core/index.ts").PluginProblemSubmissionState, thinking: "" };
	function Overlay() {
		changeAppearance = useAppearance().onAppearanceChange;
		return <StickToBottom initial={false}><StickToBottom.Content>{null}</StickToBottom.Content><DockOverlay pending={null}
			practice={kind !== "question" && state.active ? { toolCallId: state.key.toolCallId, input: problem.input } : null}
			practiceDraftKey={state.key.toolCallId} practiceAfterNext={state.practiceAfterNext}
			pluginQuestion={kind === "question" ? { ...question, occurrence: state.key, ...(state.requiresReveal ? { variant: "teach" as const,
				input: { ...question.input, type: "check" as const, nodeId: "node" } } : {}) } : undefined}
			pluginDraft={pluginDraft}
			pluginPractice={kind === "practice" && state.active ? { snapshot: { ...problem, problemId: state.problemId }, occurrence: state.key, chatId: state.chatId,
				draft: practiceDraft, available: state.available, ready: true, reconciliation: "ready", send: refuse } : undefined}
			chatId={state.chatId} pluginAvailable={state.available && !dismissOnly} pluginDismissOnly={dismissOnly} pluginReady unreadablePlugin={false} reconciliation="ready"
			onPluginMicAvailable={(available) => { calls.micAvailable = available; }} onPluginSend={refuse} onPluginDismiss={async () => { calls.dismissals++; }} onRetrySync={noop}
			onPrepareBuiltin={refuse} onBuiltinPendingInput={() => false} onPrepareThinking={refuse} onPreparePluginQuestion={refuse}
			pendingThinkingInput={false} preparing={false} preparationStatus={null} onSaveQuestionDraft={noop} compactionRunning={false}
			onSubmitThinking={noop} requiresReveal={state.requiresReveal} readingThinking="" readingThinkingRevision={0} onReadingThinking={noop}
			phase="probe" turns={[]} contextTokens={null} cliContextWindow={null} composer={null} onSubmitAnswer={noop}
			onModelChange={noop} onReserve={noop} onOpenPlan={noop} queuedSteers={[]} />
		</StickToBottom>;
	}
	const tree = () => <AppearanceProvider initialTheme={DEFAULT_THEME} initialAppearance={{ adaptiveQuestions: adaptive }}><Overlay /></AppearanceProvider>;
	class Observer {
		constructor(readonly callback: (entries: { contentRect: { height: number } }[]) => void) {}
		notify = () => this.callback([{ contentRect: { height: 0 } }]);
		observe() { window.addEventListener("resize", this.notify); }
		unobserve() { this.disconnect(); }
		disconnect() { window.removeEventListener("resize", this.notify); }
	}
	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	Object.assign(globalThis, { ResizeObserver: Observer });
	const restoreObserver = () => savedObserver ? Object.defineProperty(globalThis, "ResizeObserver", savedObserver) : Reflect.deleteProperty(globalThis, "ResizeObserver");
	try {
		const app = await mountPluginChrome({ activate(ctx) { context = ctx; unregister = register(initialHint); } }, tree(), {
			prepareDom(dom) {
				Object.defineProperty(dom.window.HTMLElement.prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
				dom.window.HTMLElement.prototype.getAnimations = () => [];
				dom.window.HTMLElement.prototype.animate = () => ({ playState: "finished", cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
			}, fetch: async input => Response.json(String(input) === "/api/models" ? { providers: [], models: [], slots: {} } : {}),
		});
		return { ...app, state, calls, pluginDraft,
			close: async () => { try { await app.close(); } finally { restoreObserver(); } },
			width: () => Number(app.document.querySelector("[data-dock-width]")?.getAttribute("data-dock-width")) || null,
			editor: () => app.document.querySelector<HTMLElement>("#width-test-editor"),
			draft: () => act(async () => { changeDraft({ status: "ready", value: "edited incredibly long draft" }); }),
			admit: () => act(async () => mountGate.resolve()),
			appearance: (adaptiveQuestions: boolean, transcriptMaxWidth?: number) => act(async () => changeAppearance({ adaptiveQuestions, transcriptMaxWidth })),
			refresh: () => app.render(tree()),
			replace: (hint?: WidthHint) => act(async () => { unregister(); unregister = register(hint); }),
		};
	} catch (error) { restoreObserver(); throw error; }
}

for (const kind of ["question", "practice"] as const) test(`${kind}: opt-in expands only with Adapt On; clamped by transcript and the measured column, uncoupled from drafts`, async () => {
	const f = await fixture(kind, () => 800, { adaptive: false });
	try {
		await f.resize(1600);
		const editor = f.editor();
		assert.ok(editor, "the opt-in uses the normal editor mount");
		assert.equal(f.width(), null);
		assert.equal(f.calls.hints, 0);
		await f.appearance(true);
		assert.equal(f.width(), 866, "800px plus the host's two pairs of gutters and card borders");
		await f.draft(); await f.draft();
		assert.equal(f.width(), 866);
		assert.equal(f.calls.hints, 1);
		await f.appearance(true, 48);
		assert.equal(f.width(), 768, "transcript cap limits only extra widening");
		await f.resize(750);
		assert.equal(f.width(), null, "fall back to the standard fluid dock when the main column is narrow");
		await f.resize(840);
		await f.appearance(true);
		assert.equal(f.width(), 824, "Full still reserves the existing transcript inset");
		await f.appearance(false); assert.equal(f.width(), null);
		await f.appearance(true); assert.equal(f.width(), 824);
		assert.equal(f.calls.hints, 1);
		assert.equal(f.calls.mounts, 1);
		assert.equal(f.editor(), editor, "the host must keep the original editor through width changes");
	} finally { await f.close(); }
});

test("a dismiss-only pending question exposes Dismiss but no Answer or editor", async () => {
	const f = await fixture("question", undefined, { dismissOnly: true });
	try {
		const dock = f.document.querySelector('[data-testid="plugin-question-dock"]');
		assert(dock);
		assert.match(dock.textContent ?? "", /Public question/);
		assert.doesNotMatch(dock.textContent ?? "", /Submit answer/);
		assert.equal(f.calls.mounts, 0);
		const button = [...dock.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "Dismiss question");
		assert(button && !button.disabled);
		await f.click(button);
		assert.equal(f.calls.dismissals, 1);
	} finally { await f.close(); }
});

test("Dismiss-only does not register a mic destination or write to the hidden thinking draft", async () => {
	const f = await fixture("question", undefined, { dismissOnly: true });
	try {
		assert(!f.calls.micAvailable);
		await act(async () => { assert.equal(appendToPrimaryInput("captured elsewhere"), false); });
		assert.equal(f.pluginDraft.thinking, "");
	} finally { await f.close(); }
});

test("reveal postpones measuring until a mounted editor is revealed and adopted", async () => {
	const f = await fixture("question", () => 800, { reveal: true, deferMount: true });
	try {
		assert.equal(f.calls.mounts, 0); assert.equal(f.width(), null);
		const invitation = [...f.document.querySelectorAll("button")].find(button => button.textContent?.includes("Public question"));
		assert.ok(invitation);
		await f.click(invitation);
		assert.equal(f.calls.mounts, 1); assert.equal(f.calls.hints, 0);
		await f.admit();
		assert.equal(f.width(), 866); assert.equal(f.calls.hints, 1);
	} finally { await f.close(); }
});

test("an absent, malformed or failing width hint never widens the dock or fails the editor", async () => {
	const f = await fixture("question");
	try {
		assert.equal(f.width(), null);
		for (const value of [undefined, 0, -1, NaN, Infinity, "1200" as unknown as number, 50]) {
			await f.replace(() => value);
			assert.equal(f.width(), null, `must keep standard width for ${String(value)}`);
			assert.equal(f.document.querySelector<HTMLButtonElement>('[type="submit"]')?.disabled, false);
		}
		for (const hint of [() => { throw Error("fixture"); }, async () => { throw Error("fixture"); }]) {
			await f.replace(hint);
			assert.equal(f.width(), null);
			assert.equal(f.document.querySelector<HTMLButtonElement>('[type="submit"]')?.disabled, false);
		}
		assert.equal(f.calls.hints, 9);
	} finally { await f.close(); }
});

for (const kind of ["question", "practice"] as const) test(`${kind}: late hints cannot cross exact occurrences or registration replacements`, async () => {
	const old = deferred<number>(), replacement = deferred<number>();
	const f = await fixture(kind, () => old.promise);
	try {
		assert.equal(f.calls.hints, 1);
		let replacementQueries = 0;
		await f.replace(() => ++replacementQueries === 1 ? replacement.promise : 770);
		assert.equal(f.calls.hints, 2);
		await act(async () => old.resolve(800));
		assert.equal(f.width(), null, "revoked registration's hint must be ignored");
		f.state.key = { ...occurrence, contentIndex: 1 };
		await f.refresh();
		if (kind === "question") {
			assert.equal(f.width(), null, "a new off-bottom question starts folded");
			assert.equal(f.calls.hints, 2);
			const bar = [...f.document.querySelectorAll("button")].find(button => button.textContent?.includes("Public question"));
			assert.ok(bar); await f.click(bar);
		}
		assert.equal(f.width(), 836);
		await act(async () => replacement.resolve(900));
		assert.equal(f.width(), 836, "the old occurrence's deferred hint cannot overwrite the current one");
		f.state.available = false; await f.refresh();
		assert.equal(f.width(), null);
	} finally { await f.close(); }
});


for (const kind of ["practice", "native-practice"] as const) test(`${kind}: host Next changes the same dock from the composer to a folded new problem`, async () => {
	const f = await fixture(kind);
	const bar = () => f.document.querySelector<HTMLButtonElement>('[data-testid="practice-dock-bar"]');
	const field = () => f.document.querySelector<HTMLElement>('[data-testid="practice-thinking-field"]');
	try {
		assert.ok(field(), "initial practice opens normally");
		assert.equal(bar(), null);
		f.state.active = false;
		await f.refresh();
		assert.equal(field(), null, "concluding returns to the composer");
		f.state.active = true;
		f.state.practiceAfterNext = true;
		f.state.key = { ...occurrence, messageId: "second-pose", toolCallId: "second-call" };
		f.state.problemId = "second-problem";
		await f.refresh();
		assert.ok(bar(), "the new occurrence is folded before the first paint");
		assert.equal(field()?.closest("[hidden]") !== null || !field(), true, "no visible form");
		await f.refresh();
		assert.ok(bar(), "same pending occurrence stays folded after a rerender");
		await f.click(bar()!);
		assert.ok(field(), "learner can reveal the new exercise");
		assert.equal(bar(), null);
		await f.refresh();
		assert.equal(bar(), null, "the already revealed occurrence is not folded by later hints");
		if (kind === "practice") {
			// v1 problemId is minted by the host and stays stable while the
			// streamed assistant's local message ID becomes canonical.
			f.state.key = { ...f.state.key, messageId: "saved-second-pose" };
			await f.refresh();
			assert.equal(bar(), null, "canonical message adoption must not re-fold an already revealed plugin problem");
		}
	} finally { await f.close(); }
});
