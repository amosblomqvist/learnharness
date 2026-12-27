import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import test from "node:test";
import { Chat } from "../components/chat.tsx";
import { KeyboardShortcuts } from "../components/keyboard-shortcuts.tsx";
import { useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";
import { readViewInput } from "../components/session-view-readers.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { PluginSelectedQuestionSnapshot } from "../src/core/plugin-questions.ts";
import type { PluginSelectedProblemSnapshot } from "../src/core/plugin-problems.ts";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { mountPluginChrome, pluginInfo } from "./helpers/plugin-chrome.tsx";
import { keyDom } from "./helpers/key-dom.ts";
import { selectionDom } from "./helpers/selection-dom.ts";
import { PluginWidgets } from "../components/plugins.tsx";
import type { ChatKind, PluginFrontendContext, PluginPageWindowRegistration, PluginSelection, PluginSessionShape, PluginSidePanelRegistration, PluginTranscriptEntry, PluginTranscriptEntryActionContext } from "../src/core/plugins.ts";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { activeProblemOf, newSelectedPracticeDismissedMarker, pendingQuestionOf } from "../src/core/native-messages.ts";
import { projectView } from "../src/core/view.ts";
import { sessionMarkdown } from "../src/core/session-markdown.ts";
import { useSideThread } from "../components/use-side-thread.ts";

const prepareDom: NonNullable<NonNullable<Parameters<typeof mountPluginChrome>[2]>["prepareDom"]> = dom => {
  const prototype = dom.window.HTMLElement.prototype;
  const saved = [
    [dom.window, "location"], [dom.window, "localStorage"], [prototype, "getAnimations"], [prototype, "offsetWidth"], [globalThis, "ResizeObserver"],
  ].map(([object, key]) => ({ object: object as object, key: key as string, descriptor: Object.getOwnPropertyDescriptor(object, key as string) }));
  // Fixed geometry: draft edits must not simulate legitimate dock-height updates.
  Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
  const values = new Map<string, string>();
  Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/one") });
  Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
  Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
  Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
  return () => { for (const { object, key, descriptor } of saved) { if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key); } };
};
function fixtureFetch(record: { id: string; messages: LhMessage[]; pluginProblemAvailability?: { problemId: string; status: "available" }; sessionKind?: { available: boolean; shape: string; reason?: string } }): typeof fetch {
  return async input => {
    const url = String(input);
    if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
    if (url === "/api/settings") return Response.json({});
    if (url === `/api/chats/${record.id}`) return Response.json(record);
    if (url === `/api/chats/${record.id}/side-chats`) return Response.json({ threads: [] });
    if (url === `/api/jobs?chatId=${record.id}`) return Response.json({ jobs: [], turnInFlight: false });
    assert.fail(`Unexpected fixture request: ${url}`);
  };
}

// Exercise Chat -> DockOverlay -> QuestionDock, not a test-authored notification bridge.
for (const thinking of [false, true]) for (const overflow of [false, true]) test(`production Chat isolates ${thinking ? "thinking" : "answer"} edits with fresh ${overflow ? "overflow" : "inline"} and shortcut actions`, async () => {
  let ownerRenders = 0, controller!: InteractionLayersController;
  // Count the actual component function without replacing its hooks or children.
  const TrackedChat = new Proxy(Chat, { apply(target, self, args) { ownerRenders++; return Reflect.apply(target, self, args); } });
  const question = (id: string): LhMessage[] => [{
    id, role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", timestamp: 1,
    stopReason: "toolUse", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    content: [{ type: "text", text: "Unchanged synthetic lesson." }, { type: "toolCall", id: `pending-${id}`, name: thinking ? "quiz" : "explain", arguments: thinking
      ? { type: "predict", question: "Choose the result", options: [{ label: "One", value: "one" }, { label: "Two", value: "two" }], correctAnswer: "one", explanation: "Fixture" }
      : { question: "Explain the result", correctAnswer: "Fixture" } }],
  }];
  const questionId = `${thinking ? "thinking" : "answer"}-${overflow ? "overflow" : "inline"}`;
  let messages = question(questionId);
  function Session() {
    controller = useInteractionLayers();
    return <><KeyboardShortcuts /><TrackedChat chatId="one" title="Synthetic lesson" initialMessages={messages} /></>;
  }
  const captured: { placement: string; text: string }[] = [];
  let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
  try {
    fixture = await mountPluginChrome({ activate(ctx) {
      ctx.registerAction({ id: "draft", name: "Read draft", shortcut: { scope: { sessions: ["teaching"] }, defaultBinding: "mod+shift+d" }, disabled(context) {
        if (context.surface !== "session" || context.view.input.type !== "answer") return true;
        return !(thinking ? context.view.input.draft.thinking : context.view.input.draft.text).trim();
      }, run(context) {
        if (context.surface === "session" && context.view.input.type === "answer") captured.push({ placement: context.placement, text: thinking ? context.view.input.draft.thinking : context.view.input.draft.text });
      } });
      ctx.placeAction({ id: "draft", actionId: "draft", location: "top-bar", sessions: ["teaching"] });
    } }, <Session />, {
      strictMode: true, pathname: "/chat/one", prepareDom, fetch: fixtureFetch({ id: "one", messages }),
    });
    const mounted = fixture;
    const editor = () => mounted.document.querySelector<HTMLElement>(`[data-testid="${thinking ? "thinking" : "answer"}-field"] [data-file-path-input]`)!;
    assert.ok(editor(), "production dock must expose the real field");
    await mounted.resize(overflow ? 120 : 2400);
    if (overflow) await mounted.click(mounted.document.querySelector<HTMLElement>('[aria-label="More plugin actions"]')!);
    const button = () => mounted.document.querySelector<HTMLButtonElement>('[data-plugin-action="fixture/draft"]')!;
    assert.equal(button().closest('[role="menu"]') !== null, overflow);
    assert.equal(button().disabled, true);
    const baseline = ownerRenders;
    const type = async (value: string) => { await act(async () => { editor().textContent = value; editor().dispatchEvent(new window.Event("input", { bubbles: true })); }); };
    for (let i = 1; i <= 12; i++) await type("a".repeat(i));
    assert.equal(button().disabled, false);
    await type(""); assert.equal(button().disabled, true);
    await type("latest draft"); assert.equal(button().disabled, false);
    assert.equal(ownerRenders, baseline, "draft notification must not invalidate production Chat");
    await mounted.click(button());
    await type("shortcut draft");
    const key = new window.Event("keydown", { bubbles: true, cancelable: true });
    Object.assign(key, { key: "d", code: "KeyD", metaKey: true, shiftKey: true });
    await act(async () => { controller.captureKeyDown(key as KeyboardEvent); mounted.document.body.dispatchEvent(key); });
    assert.equal(key.defaultPrevented, true);
    assert.deepEqual(captured, [{ placement: "top-bar", text: "latest draft" }, { placement: "keyboard", text: "shortcut draft" }]);
    await mounted.render(null);
    assert.equal(mounted.owner.manager.shortcutPageContext(), undefined, "departed Chat must release its shortcut reader");
    await mounted.render(<Session />);
    assert.equal(editor().textContent, "shortcut draft", "reopening the same question restores its draft");
    const restored = mounted.owner.manager.shortcutPageContext();
    assert.ok(restored?.surface === "session" && restored.view.input.type === "answer");
    assert.equal(thinking ? restored.view.input.draft.thinking : restored.view.input.draft.text, "shortcut draft");
    await mounted.render(null);
    messages = question(`${questionId}-next`);
    await mounted.render(<Session />);
    assert.equal(editor().textContent, "", "a different question must start with an empty draft");
    const context = mounted.owner.manager.shortcutPageContext();
    assert.equal(context?.surface, "session");
    if (context?.surface === "session") { assert.equal(context.view.input.type, "answer"); if (context.view.input.type === "answer") assert.equal(thinking ? context.view.input.draft.thinking : context.view.input.draft.text, ""); }
  } finally {
    await fixture?.close();
  }
});

test("production Chat exposes the exact selected question to page actions, never a stale dock occurrence", async () => {
  const occurrence = { messageId: "pose", contentIndex: 1, toolCallId: "same-id", toolName: "selected_probe" };
  const snapshot: PluginSelectedQuestionSnapshot = { protocolVersion: 3, occurrence, input: { question: "Selected stem", payload: { starter: "visible" } },
    questionId: "actual-selected", pluginId: "fixture", typeId: "selected", label: "Selected quiz", variant: "probe", contractVersion: 1,
    questionSchema: { type: "object" }, answerSchema: { type: "string" }, showThinking: false, requiresAnswerRefinement: false };
  const messages: LhMessage[] = [{ id: occurrence.messageId, role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", timestamp: 1,
    stopReason: "toolUse", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    content: [{ type: "text", text: "Selected lesson" }, { type: "toolCall", id: occurrence.toolCallId, name: occurrence.toolName, arguments: { question: snapshot.input.question, payload: snapshot.input.payload } }],
    lhQuestions: { [occurrence.contentIndex]: snapshot },
  }];
  const fixture = await mountPluginChrome({ activate() {} }, <Chat chatId="one" title="Selected lesson" initialMessages={messages} />, {
    strictMode: true, pathname: "/chat/one", prepareDom, fetch: fixtureFetch({ id: "one", messages }),
  });
  try {
    const context = fixture.owner.manager.shortcutPageContext();
    assert.ok(context?.surface === "session");
    const input = context.view.input;
    assert.equal(input.type, "selected-plugin-question-answer");
    assert.deepEqual(input.question.occurrence, occurrence);
    assert.deepEqual(input.input, snapshot.input);
    assert.equal(input.question.questionId, snapshot.questionId);
    const latest = { ...occurrence, messageId: "later-pose", contentIndex: 0 };
    assert.deepEqual(readViewInput(latest, false, () => input, () => assert.fail("pending question has no composer")),
      { type: "unavailable", occurrence: latest, expanded: false, revealed: false });
  } finally { await fixture.close(); }
});

function selectedPracticeFixture(requiresProcessing = false) {
  const occurrence = { messageId: "practice-pose", contentIndex: 1, toolCallId: "same-id", toolName: "selected_pose" };
  const snapshot: PluginSelectedProblemSnapshot = { protocolVersion: 2, input: { statement: "Selected practice", payload: { starter: "visible" } },
    problemId: "actual-selected", pluginId: "fixture", typeId: "selected", label: "Selected practice", contractVersion: 1,
    problemSchema: { type: "object" }, submissionSchema: { type: "string" }, requiresSubmissionRefinement: false, requiresProcessing,
    conclude: { typeId: "evaluated", contractVersion: 1, toolName: "selected_close", conclusionSchema: { type: "number" } } };
  const messages: LhMessage[] = [{ ...fauxAssistantMessage([{ type: "text", text: "Selected lesson" }, fauxToolCall(occurrence.toolName,
    { statement: snapshot.input.statement, payload: snapshot.input.payload }, { id: occurrence.toolCallId })], { stopReason: "toolUse" }), id: occurrence.messageId, lhPracticePoseAttempts: [1] },
  { id: "pose-ack", role: "toolResult", toolCallId: occurrence.toolCallId, toolName: occurrence.toolName, content: [], details: {}, timestamp: 2, isError: false,
    lhPracticePose: { occurrence, snapshot } }];
  return { messages, occurrence, snapshot };
}

test("production Chat exposes the exact selected practice pose to page actions, never a stale dock occurrence", async () => {
  const { messages, occurrence, snapshot } = selectedPracticeFixture();
  const fixture = await mountPluginChrome({ activate(ctx) {
    ctx.registerProblemRenderer({ id: "selected", availability: "selected", supportedContractVersions: [1], mountSubmissionEditor() { return { update() {}, focus() {}, dispose() {} }; } });
  } }, <Chat chatId="one" title="Selected lesson" initialMessages={messages} kind="fixture:practice" initialShape="practice" />, {
    strictMode: true, pathname: "/chat/one", prepareDom, fetch: fixtureFetch({ id: "one", messages, pluginProblemAvailability: { problemId: snapshot.problemId, status: "available" } }),
  });
  try {
    const context = fixture.owner.manager.shortcutPageContext();
    assert.ok(context?.surface === "session");
    const input = context.view.input;
    assert.equal(input.type, "selected-plugin-problem-submission");
    assert.deepEqual(input.problem.occurrence, occurrence);
    assert.deepEqual(input.input, snapshot.input);
    assert.match(JSON.stringify(context.view.transcript), /Selected practice/);
    assert.doesNotMatch(JSON.stringify(context.view.transcript), /starter|visible/);
    const latest = { ...occurrence, messageId: "later-practice-pose" };
    assert.deepEqual(readViewInput(latest, false, () => input, () => assert.fail("pending pose has no composer")),
      { type: "unavailable", occurrence: latest, expanded: false, revealed: false });
  } finally { await fixture.close(); }
});

test("only an accepted conclusion mounts its owner renderer with detached immutable inputs", async () => {
  const { messages, occurrence: problem, snapshot } = selectedPracticeFixture();
  const occurrence = { messageId: "close", contentIndex: 0, toolCallId: "close-call", toolName: snapshot.conclude.toolName };
  const input = { statement: "Public closure", payload: 42 };
  messages.push({ ...fauxAssistantMessage([fauxToolCall(occurrence.toolName, input, { id: occurrence.toolCallId })], { stopReason: "toolUse" }), id: occurrence.messageId, lhPracticeCloseAttempts: [0] },
    { id: "close-ack", role: "toolResult", toolCallId: occurrence.toolCallId, toolName: occurrence.toolName, content: [], details: {}, timestamp: 3, isError: false,
      lhPracticeClose: { protocolVersion: 1, problemId: snapshot.problemId, problem, occurrence, pluginId: snapshot.pluginId,
        typeId: snapshot.conclude.typeId, contractVersion: snapshot.conclude.contractVersion, input, attemptIds: [] } });
  let unregister: (() => void) | undefined, cleanups = 0;
  const leases: AbortSignal[] = [];
  const fixture = await mountPluginChrome({ activate(ctx) {
    unregister = ctx.registerConcludeRenderer<{ starter: string }, number>({ id: snapshot.conclude.typeId, supportedContractVersions: [1],
      formatConclusionBadge(input) { return { text: `Score ${input.payload}` }; },
      mountConcluded(container, data) {
        assert.deepEqual(data.problem.occurrence, problem);
        assert.deepEqual(data.conclusion.occurrence, occurrence);
        assert.deepEqual(data.problem.input, snapshot.input);
        assert.notEqual(data.problem.input, snapshot.input);
        assert.ok(Object.isFrozen(data.problem.input.payload) && Object.isFrozen(data.conclusion.occurrence));
        leases.push(data.signal);
        container.textContent = "Plugin assessment";
        return () => { cleanups++; };
      },
    });
  } }, <Chat chatId="one" title="Selected practice" initialMessages={messages} kind="fixture:practice" initialShape="practice" />, {
    strictMode: true, pathname: "/chat/one", prepareDom, fetch: fixtureFetch({ id: "one", messages }),
  });
  try {
    const card = () => fixture.document.querySelector('[data-testid="plugin-practice-conclusion"]')!;
    assert.match(card().textContent ?? "", /Score 42.*Public closure.*Plugin assessment/);
    // The focus rule knows a plugin's controls by this mark (components/focus-origin.ts).
    assert.ok(card().hasAttribute("data-plugin-mount"));
    assert.ok(leases.some(signal => !signal.aborted));
    await act(async () => unregister?.());
    assert.equal(leases.every(signal => signal.aborted), true);
    assert.equal(cleanups, leases.length);
    assert.match(card().textContent ?? "", /Public closure/);
    assert.doesNotMatch(card().textContent ?? "", /Score|Plugin assessment|42/);
  } finally { await fixture.close(); }
});

for (const renderer of ["missing", "badge only", "mount fails", "mounts"] as const) test(`review: selected submitted processing is not public (${renderer})`, async () => {
  const { messages, occurrence, snapshot } = selectedPracticeFixture(true);
  const privateValue = "PRIVATE-SELECTED-SUBMISSION-PROCESSING";
  const result = { result: { privateValue } }, error = { error: `${privateValue}-error` };
  for (const [id, processing] of [["success", result], ["error", error], ["rejected", result]] as const) {
    messages.push({ role: "custom", customType: "plugin-problem-submission", id, display: true, timestamp: 3, content: "",
      lhPracticeAttempt: id === "rejected" ? { ...occurrence, contentIndex: 2 } : occurrence,
      details: { kind: "plugin-problem-submission", pluginId: snapshot.pluginId, typeId: snapshot.typeId, contractVersion: 1, problemId: snapshot.problemId,
        submission: id === "rejected" ? "REJECTED-LEARNER-CODE" : `learner code (${id})`, thinking: "learner thinking", submittedAt: id, processing } });
  }
  const badges: unknown[] = [], mounts: unknown[] = [];
  const fixture = await mountPluginChrome({ activate(ctx) {
    if (renderer === "missing") return;
    ctx.registerProblemRenderer({ id: "selected", availability: "selected", supportedContractVersions: [1],
      mountSubmissionEditor() { return { update() {}, focus() {}, dispose() {} }; },
      formatProcessingBadge(outcome) { badges.push(outcome); return { text: "Checked" }; },
      ...(renderer === "badge only" ? {} : { mountSubmitted(container, data) {
        mounts.push(data.processing);
        if (renderer === "mount fails") throw Error("Synthetic mount error");
        container.textContent = "Plugin-rendered submission";
      } }),
    });
  } }, <Chat chatId="one" title="Selected practice" initialMessages={messages} kind="fixture:practice" initialShape="practice" />, {
    strictMode: true, pathname: "/chat/one", prepareDom, fetch: fixtureFetch({ id: "one", messages, pluginProblemAvailability: { problemId: snapshot.problemId, status: "available" } }),
  });
  try {
    const cards = [...fixture.document.querySelectorAll('[data-testid="plugin-problem-submitted"]')];
    assert.equal(cards.length, 2);
    for (const card of cards) assert.match(card.textContent ?? "", renderer === "mounts" ? /Plugin-rendered submission/ : /learner code/);
    assert.match(fixture.document.body.textContent ?? "", /Problem unavailable/);
    const context = fixture.owner.manager.shortcutPageContext();
    assert.ok(context?.surface === "session");
    assert.match(JSON.stringify(context.view.messages), new RegExp(privateValue));
    const exportMarkdown = sessionMarkdown(messages, { learnerRecord: true });
    assert.match(exportMarkdown, /learner code \(success\)/);
    for (const output of [fixture.document.body.textContent ?? "", JSON.stringify(projectView(messages)), JSON.stringify(context.view.transcript), exportMarkdown]) {
      assert.doesNotMatch(output, /PRIVATE-SELECTED-SUBMISSION-PROCESSING|REJECTED-LEARNER-CODE/);
    }
    if (renderer !== "missing") assert.deepEqual(new Set(badges.map(value => JSON.stringify(value))), new Set([JSON.stringify(result), JSON.stringify(error)]));
    if (renderer === "mounts" || renderer === "mount fails") assert.deepEqual(new Set(mounts.map(value => JSON.stringify(value))), new Set([JSON.stringify(result), JSON.stringify(error)]));
  } finally { await fixture.close(); }
});

function nativePracticeFixture() {
  const call = fauxToolCall("problem", { statement: "Original native problem", mode: "recall", modelSolution: "Native solution" }, { id: "native-problem" });
  const messages: LhMessage[] = [
    { ...fauxAssistantMessage([call], { stopReason: "toolUse" }), id: "native-owner" },
    { id: "native-ack", role: "toolResult", toolCallId: call.id, toolName: call.name, content: [], details: undefined, timestamp: 2, isError: false },
  ];
  return { call, messages };
}

function pendingQuestionFixture() {
  const call = fauxToolCall("ask_user_question", { question: "New pending question", options: [{ label: "Choice A" }, { label: "Choice B" }] }, { id: "new-question" });
  const assistant: LhMessage = { ...fauxAssistantMessage([call], { stopReason: "toolUse" }), id: "question-owner" };
  return { call, assistant };
}

for (const dock of ["selected", "built-in problem", "built-in question"] as const) test(`an unavailable session kind leaves its ${dock} readable but read-only until the kind returns`, async () => {
  const { messages: selected, occurrence, snapshot } = selectedPracticeFixture();
  const { messages: native } = nativePracticeFixture();
  const question = fauxToolCall("explain", { question: "Explain the result", correctAnswer: "Fixture" }, { id: "pending" });
  const isQuestion = dock === "built-in question";
  const messages = isQuestion ? [{ ...fauxAssistantMessage([question], { stopReason: "toolUse" }), id: "question-owner" }] : dock === "selected" ? selected : native;
  const shape = isQuestion ? "teaching" as const : "practice" as const;
  const reason = "The fixture session kind is unavailable.";
  const record = { id: "one", messages, turnInFlight: false, sessionKind: { available: true, shape, reason },
    ...(dock === "selected" ? { pluginProblemAvailability: { problemId: snapshot.problemId, status: "available" as const } } : {}) };
  const handlers = new Map<string, (data: string) => void>();
  const connect = (): NotifySource => ({ close() {}, onOpen() {}, onEvent(name, fn) { handlers.set(name, fn); } });
  const submissions: { type: string }[] = [], dismissals: { type: string }[] = [], aborts: unknown[] = [];
  const fixture = await mountPluginChrome({ activate(ctx) {
    ctx.registerProblemRenderer({ id: "selected", availability: "selected", supportedContractVersions: [1], mountSubmissionEditor(_container, props) {
      if (props.submission.status === "empty") props.onChange({ status: "ready", value: "selected answer" });
      return { update() {}, focus() {}, dispose() {} };
    } });
  } }, <ServerEventsProvider connect={connect}><Chat chatId="one" title="Read-only toggle" initialMessages={messages} kind={`fixture:${shape}`} initialShape={shape} /></ServerEventsProvider>, {
    pathname: "/chat/one", prepareDom, fetch: async (url, init) => {
      if (String(url) === "/api/chat") { submissions.push(JSON.parse(String(init?.body)).input); return Response.json({ error: "Fixture refusal" }, { status: 400 }); }
      if (String(url) === "/api/chats/one/dismiss") { dismissals.push(JSON.parse(String(init?.body)).input); return Response.json({}); }
      if (String(url) === "/api/activity/abort") { aborts.push(url); return Response.json({}); }
      return fixtureFetch(record)(url, init);
    },
  });
  try {
    const selector = isQuestion ? '[data-testid="question-dock"] button[type="submit"]' : '[data-testid="practice-send"]';
    const button = () => fixture.document.querySelector<HTMLButtonElement>(selector)!;
    const input = () => fixture.document.querySelector<HTMLElement>(`[data-testid="${isQuestion ? "answer" : "practice-thinking"}-field"] [data-file-path-input]`)!;
    const confirm = () => fixture.document.querySelector<HTMLElement>('[data-testid="abort-turn-confirm"]');
    const notice = () => fixture.document.querySelector('[data-testid="session-kind-unavailable"]');
    const escape = () => act(async () => window.dispatchEvent(new window.Event("lh:kbd-abort-turn")));
    const changeKind = (available: boolean) => act(async () => { record.sessionKind.available = available; handlers.get("plugins-changed")!("{}"); });
    if (!input()) await fixture.click(fixture.document.querySelector<HTMLElement>(`[data-testid="${isQuestion ? "question" : "practice"}-dock-bar"]`)!);
    await act(async () => { input().textContent = "kept draft"; input().dispatchEvent(new window.Event("input", { bubbles: true })); });
    assert.equal(button().disabled, false, "initially the draft can be submitted");
    await escape();
    assert.ok(confirm(), "initially the pending item can be dismissed");
    await changeKind(false);
    assert.equal(notice()?.textContent?.trim(), `This session is read-only. ${reason}`);
    assert.match(fixture.document.body.textContent ?? "", isQuestion ? /Explain the result/ : dock === "selected" ? /Selected practice/ : /Original native problem/);
    assert.ok(confirm(), "availability can change while confirmation is already open");
    await fixture.click(confirm()!);
    assert.equal(dismissals.length, 0);
    assert.deepEqual(aborts, []);
    await escape();
    assert.equal(confirm(), null, "read-only pending item does not offer a dismissal");
    assert.equal(button().disabled, true);
    await fixture.click(button());
    const enter = new window.Event("keydown", { bubbles: true, cancelable: true });
    Object.assign(enter, { key: "Enter" });
    await act(async () => fixture.document.body.dispatchEvent(enter));
    assert.equal(submissions.length, 0);
    assert.equal(input().textContent, "kept draft");

    await changeKind(true);
    assert.equal(notice(), null);
    assert.equal(input().textContent, "kept draft");
    assert.equal(button().disabled, false);
    await escape();
    assert.match(confirm()?.closest('[role="dialog"]')?.textContent ?? "", isQuestion ? /Dismiss this question/ : /Discard this problem/);
    await fixture.click(fixture.document.querySelector<HTMLElement>('[data-testid="abort-turn-cancel"]')!);
    if (isQuestion) await act(async () => button().closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
    else await fixture.click(button());
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0]?.type, isQuestion ? "answer" : dock === "selected" ? "plugin-problem-submission" : "thinking");
    if (dock === "selected") assert.deepEqual(submissions[0], { type: "plugin-problem-submission", problemId: snapshot.problemId, occurrence, submission: "selected answer", thinking: "kept draft" });
  } finally { await fixture.close(); }
});

for (const replace of ["none", "selected", "question", "native to selected", "running", "unavailable while running"] as const) test(`review: discard confirmation targets the original pose (${replace})`, async () => {
  const { messages, occurrence, snapshot } = selectedPracticeFixture();
  const latest = { ...occurrence, messageId: "replacement-pose" };
  const replacement = { ...snapshot, problemId: "replacement", input: { ...snapshot.input, statement: "Replacement practice" } };
  const native = replace === "native to selected";
  const { call: nativeCall, messages: nativeMessages } = nativePracticeFixture();
  const initial = native ? nativeMessages : messages;
  const record = { id: "one", messages: initial, sessionKind: { available: true, shape: "practice" as const }, pluginProblemAvailability: { problemId: snapshot.problemId, status: "available" as const } };
  const handlers = new Map<string, (data: string) => void>();
  const connect = (): NotifySource => ({ close() {}, onOpen() {}, onEvent(name, fn) { handlers.set(name, fn); } });
  let unregister: (() => void) | undefined, disposals = 0;
  const posts: unknown[] = [], aborts: unknown[] = [];
  let streamRequested = false;
  const stream = new ReadableStream<Uint8Array>();
  const fixture = await mountPluginChrome({ activate(ctx) {
    unregister = ctx.registerProblemRenderer({ id: "selected", availability: "selected", supportedContractVersions: [1], mountSubmissionEditor() {
      return { update() {}, focus() {}, dispose() { disposals++; } };
    } });
  } }, <ServerEventsProvider connect={connect}><Chat chatId="one" title="Selected practice" initialMessages={initial} kind="fixture:practice" initialShape="practice" /></ServerEventsProvider>, {
    strictMode: true, pathname: "/chat/one", prepareDom, fetch: async (url, init) => {
      if (String(url) === "/api/chats/one/dismiss") { posts.push(JSON.parse(String(init?.body))); return Response.json({}); }
      if (String(url) === "/api/activity/abort") { aborts.push(url); return Response.json({}); }
      if (String(url) === "/api/chats/one/stream") { streamRequested = true; return new Response(stream); }
      return fixtureFetch(record)(url, init);
    },
  });
  try {
    if (!native) {
      const mountedDisposals = disposals;
      await act(async () => unregister?.());
      assert.ok(disposals > mountedDisposals);
      assert.match(fixture.document.body.textContent ?? "", /Problem unavailable/);
    }
    await act(async () => window.dispatchEvent(new window.Event("lh:kbd-abort-turn")));
    const button = () => fixture.document.querySelector<HTMLElement>('[data-testid="abort-turn-confirm"]');
    assert.ok(button(), "discard confirmation opens");
    if (replace === "question") {
      record.messages = [...messages, pendingQuestionFixture().assistant];
      await act(async () => handlers.get("plugins-changed")?.("{}"));
      assert.match(fixture.document.body.textContent ?? "", /New pending question/);
    } else if (replace === "unavailable while running") {
      record.sessionKind.available = false;
      await act(async () => handlers.get("plugins-changed")!("{}"));
      await act(async () => handlers.get("turn-started")!('{"chatId":"one"}'));
      assert.ok(streamRequested, "the session attaches to the running turn before confirming");
    } else if (replace !== "none") {
      record.messages = [...initial, ...(native ? [{ id: "native-dismiss", role: "custom", customType: "problem-dismissed", display: true, details: { problemCallId: nativeCall.id }, content: "", timestamp: 3 } as const]
        : [newSelectedPracticeDismissedMarker(snapshot.problemId, occurrence)]), { ...messages[0]!, id: latest.messageId },
        { ...messages[1]!, id: "replacement-ack", lhPracticePose: { occurrence: latest, snapshot: replacement } }];
      record.pluginProblemAvailability = { problemId: replacement.problemId, status: "available" };
      await act(async () => native ? handlers.get("record-changed")?.('{"chatId":"one"}') : handlers.get("plugins-changed")?.("{}"));
      assert.match(fixture.document.body.textContent ?? "", /Replacement practice/);
      if (replace === "running") {
        await act(async () => handlers.get("turn-started")?.('{"chatId":"one"}'));
        assert.ok(streamRequested, "the session attaches to the running turn before confirming");
      }
    }
    await fixture.click(button()!);
    const exact = { input: { type: "dismiss-problem", problemCallId: occurrence.toolCallId, selected: { occurrence, problemId: snapshot.problemId } } };
    assert.deepEqual(posts, replace === "none" || replace === "question" ? [exact] : []);
    assert.deepEqual(aborts, []);
    assert.equal(fixture.document.querySelector('[data-testid="plugin-practice-conclusion"]'), null);
    if (replace === "unavailable while running") {
      await act(async () => window.dispatchEvent(new window.Event("lh:kbd-abort-turn")));
      assert.match(button()?.closest('[role="dialog"]')?.textContent ?? "", /Abort this turn/);
      await fixture.click(button()!);
      assert.deepEqual(aborts, ["/api/activity/abort"]);
      assert.deepEqual(posts, []);
    }
  } finally { await fixture.close(); }
});

test("revoking a session kind cancels a preparing answer and releases its draft for an explicit resend", async () => {
  const question = fauxToolCall("explain", { question: "Explain the result", correctAnswer: "Fixture" }, { id: "pending" });
  const messages: LhMessage[] = [{ ...fauxAssistantMessage([question], { stopReason: "toolUse" }), id: "question-owner" }];
  const record = { id: "one", messages, sessionKind: { available: true, shape: "teaching", reason: "Fixture unavailable" } };
  const handlers = new Map<string, (data: string) => void>();
  const connect = (): NotifySource => ({ close() {}, onOpen() {}, onEvent(name, fn) { handlers.set(name, fn); } });
  const posts: { type: string }[] = [];
  let release!: () => void;
  let canceled: AbortSignal | undefined;
  const held = new Promise<void>(resolve => { release = resolve; });
  const fixture = await mountPluginChrome({ activate(ctx) {
    ctx.registerSubmissionInterceptor({ id: "held-answer", async intercept(_input, context) {
      if (!canceled) { canceled = context.signal; await held; }
    } });
  } }, <ServerEventsProvider connect={connect}><Chat chatId="one" title="Read-only toggle" initialMessages={messages} kind="fixture:teaching" initialShape="teaching" /></ServerEventsProvider>, {
    pathname: "/chat/one", prepareDom, fetch: async (url, init) => {
      if (String(url) === "/api/chat") { posts.push(JSON.parse(String(init?.body)).input); return Response.json({ error: "Fixture refusal" }, { status: 400 }); }
      return fixtureFetch(record)(url, init);
    },
  });
  try {
    const button = () => fixture.document.querySelector<HTMLButtonElement>('[data-testid="question-dock"] button[type="submit"]')!;
    const input = () => fixture.document.querySelector<HTMLElement>('[data-testid="answer-field"] [data-file-path-input]')!;
    const submit = () => act(async () => button().closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
    const changeKind = (available: boolean) => act(async () => { record.sessionKind.available = available; handlers.get("plugins-changed")!("{}"); });
    if (!input()) await fixture.click(fixture.document.querySelector<HTMLElement>('[data-testid="question-dock-bar"]')!);
    await act(async () => { input().textContent = "kept draft"; input().dispatchEvent(new window.Event("input", { bubbles: true })); });
    assert.equal(button().disabled, false);
    await submit();
    assert.equal(canceled?.aborted, false, "the interceptor is still preparing the answer");
    await changeKind(false);
    assert.equal(canceled?.aborted, true);
    assert.equal(button().disabled, true);
    await changeKind(true);
    assert.equal(button().disabled, false, "the reservation is released before the hook finishes");
    await act(async () => release());
    assert.equal(posts.length, 0, "the old preparation may not post after the kind returns");
    assert.equal(input().textContent, "kept draft");
    await submit();
    assert.deepEqual(posts.map(post => post.type), ["answer"]);
  } finally { release(); await fixture.close(); }
});

for (const mode of ["retry turn", "retry malformed question", "continue turn", "server refusal", "native continuation"] as const) test(`saved kind admission: ${mode}`, async () => {
  const learner = { role: "user", id: "answer", timestamp: 2, content: "Understood." } as const;
  const read = fauxToolCall("read", { path: "fixture.txt" }, { id: "read" });
  const malformed = fauxToolCall("quiz", { type: "check", question: "Missing options" }, { id: "bad" });
  const messages: LhMessage[] = mode === "retry turn"
    ? [learner, { ...fauxAssistantMessage("Original reply", { stopReason: "error" }), id: "failed", errorMessage: "Original failure" }]
    : mode === "retry malformed question" ? [learner, { ...fauxAssistantMessage([malformed], { stopReason: "toolUse" }), id: "quiz" }]
    : [learner, { ...fauxAssistantMessage([read], { stopReason: "toolUse" }), id: "call" },
      { role: "toolResult", id: "result", toolCallId: "read", toolName: "read", timestamp: 3, isError: false, content: [{ type: "text", text: "Fixture" }] }];
  const native = mode === "native continuation", serverRefusal = mode === "server refusal";
  const reason = "This fixture kind has been removed.";
  const record = { id: "one", messages, turnInFlight: false, sessionKind: { available: native || serverRefusal, shape: "teaching", reason } };
  const handlers = new Map<string, (data: string) => void>();
  const connect = (): NotifySource => ({ close() {}, onOpen() {}, onEvent(name, fn) { handlers.set(name, fn); } });
  const posts: unknown[] = [];
  const fixture = await mountPluginChrome({ activate() {} }, <ServerEventsProvider connect={connect}><Chat chatId="one" title="Read-only actions" initialMessages={messages}
    kind={native ? "teach" : "fixture:teaching"} initialShape="teaching" initialKindUnavailable={record.sessionKind.available ? undefined : reason} /></ServerEventsProvider>, {
    pathname: "/chat/one", prepareDom, fetch: async (url, init) => {
      if (String(url) === "/api/chat") {
        posts.push(JSON.parse(String(init?.body)).input);
        if (serverRefusal && posts.length === 1) {
          record.sessionKind.available = false;
          return Response.json({ code: "session-kind-unavailable", error: reason }, { status: 409 });
        }
        return Response.json({ error: "Fixture refusal" }, { status: 400 });
      }
      return fixtureFetch(record)(url, init);
    },
  });
  try {
    const notice = () => fixture.document.querySelector('[data-testid="session-kind-unavailable"]');
    const retry = (id: string) => fixture.document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
    if (native) {
      assert.deepEqual(posts, [{ type: "continue" }]);
      assert.equal(notice(), null);
      return;
    }
    assert.match(notice()?.textContent ?? "", /This fixture kind has been removed\./);
    assert.doesNotMatch(fixture.document.body.textContent ?? "", /A turn is already running/);
    if (mode === "retry turn") assert.equal(retry("retry-failed-turn"), null);
    if (mode === "retry malformed question") {
      assert.equal(retry("retry-malformed-question")?.disabled, true);
      await fixture.click(retry("retry-malformed-question")!);
    }
    const recordChanged = () => act(async () => handlers.get("record-changed")!('{"chatId":"one"}'));
    const kindChanged = () => act(async () => handlers.get("plugins-changed")!("{}"));
    await recordChanged();
    assert.deepEqual(posts, serverRefusal ? [{ type: "continue" }] : [], "neither mount nor record refresh may post while read-only");
    record.sessionKind.available = true;
    await kindChanged();
    assert.equal(notice(), null);
    if (mode === "retry turn") {
      await fixture.click(retry("retry-failed-turn")!);
      assert.deepEqual(posts, [{ type: "retry" }]);
    } else if (mode === "retry malformed question") {
      assert.equal(retry("retry-malformed-question")?.disabled, false);
      await fixture.click(retry("retry-malformed-question")!);
      assert.deepEqual(posts, [{ type: "retry-question", messageId: "quiz", contentIndex: 0, toolCallId: "bad" }]);
    } else {
      await kindChanged();
      assert.deepEqual(posts, serverRefusal ? [{ type: "continue" }, { type: "continue" }] : [{ type: "continue" }]);
    }
  } finally { await fixture.close(); }
});

for (const placement of ["popover", "panel"] as const) test(`read-only side question ${placement} keeps history and drafts and permits Stop`, async () => {
  const messages = [{ ...fauxAssistantMessage("Earlier synthetic explanation."), id: "earlier" },
    { role: "user", id: "learner", timestamp: 2, content: "Understood." } as const,
    { ...fauxAssistantMessage("Current synthetic explanation."), id: "current" }];
  const thread = { id: "older", anchor: { messageId: "earlier", partId: "earlier-t0", blockIndex: 0, blockText: "Earlier synthetic explanation." },
    open: true, createdAt: "2026-11-06T00:00:00Z", messages: [{ id: "ask", role: "user", text: "Saved side question", at: "2026-11-06T00:00:01Z" }] };
  const record = { id: "one", messages, sessionKind: { available: true, shape: "teaching", reason: "Fixture kind unavailable" } };
  const handlers = new Map<string, (data: string) => void>();
  const connect = (): NotifySource => ({ close() {}, onOpen() {}, onEvent(name, fn) { handlers.set(name, fn); } });
  const posts: { retry?: boolean; text: string }[] = [], stops: string[] = [];
  const sideUrl = "/api/chats/one/side-chats";
  let stream: ReadableStreamDefaultController<Uint8Array>;
  const replyStream = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
  const fixture = await mountPluginChrome({ activate() {} }, <ServerEventsProvider connect={connect}><Chat chatId="one" title="Side question" initialMessages={messages}
    kind="fixture:teaching" initialShape="teaching" /></ServerEventsProvider>, {
    pathname: "/chat/one", prepareDom(dom) {
      const restoreDom = prepareDom(dom);
      const selection = Object.getOwnPropertyDescriptor(dom.window, "getSelection");
      Object.defineProperty(dom.window, "getSelection", { configurable: true, value: () => ({ anchorNode: null, focusNode: null, anchorOffset: 0, focusOffset: 0 }) });
      return () => {
        if (selection) Object.defineProperty(dom.window, "getSelection", selection);
        else Reflect.deleteProperty(dom.window, "getSelection");
        if (typeof restoreDom === "function") restoreDom();
      };
    }, fetch: async (url, init) => {
      if (String(url) === sideUrl && init?.method === "POST") {
        posts.push(JSON.parse(String(init.body)));
        return posts.length === 1 ? new Response(replyStream) : Response.json({ error: "Fixture refusal" }, { status: 400 });
      }
      if (String(url) === `${sideUrl}/${thread.id}/stop`) {
        stops.push(String(url));
        stream.enqueue(new TextEncoder().encode(`${JSON.stringify({ type: "done", thread })}\n`)); stream.close();
        return Response.json({});
      }
      if (String(url) === sideUrl) return Response.json({ threads: [thread], answering: {} });
      if (String(url) === `${sideUrl}/${thread.id}`) return new Response(`${JSON.stringify({ type: "done", thread })}\n`);
      return fixtureFetch(record)(url, init);
    },
  });
  try {
    const changeKind = (available: boolean) => act(async () => { record.sessionKind.available = available; handlers.get("plugins-changed")!("{}"); });
    const withLabel = (label: string) => fixture.document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
    await fixture.click(fixture.document.querySelector<HTMLElement>('[data-side-segment-id="earlier"]')!);
    if (placement === "panel") await fixture.click(withLabel("Dock side conversation"));
    const side = () => fixture.document.querySelector(`[data-testid="side-thread-${placement}"] [data-testid="side-thread"]`)!;
    const input = () => side().querySelector<HTMLTextAreaElement>('[data-testid="side-thread-input"]')!;
    const retry = () => [...side().querySelectorAll('button')].find(button => button.textContent?.trim() === "Retry answer")!;
    const draft = "Keep this side question";
    const enter = () => act(async () => input().dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter" })));
    assert.match(side().textContent ?? "", /Saved side question/);
    await act(async () => {
      input().focus();
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(input(), draft);
      // React loaded before the synthetic DOM, so its legacy change path uses keyup.
      input().dispatchEvent(new window.Event("keyup", { bubbles: true }));
    });
    assert.equal(withLabel("Send side question").disabled, false);
    await changeKind(false);
    assert.match(side().textContent ?? "", /Fixture kind unavailable/);
    assert.match(side().textContent ?? "", /Saved side question/);
    assert.equal(retry().disabled, true);
    assert.equal(withLabel("Send side question").disabled, true);
    await fixture.click(retry());
    await fixture.click(withLabel("Send side question"));
    await enter();
    assert.equal(posts.length, 0);
    assert.equal(input().value, draft);

    await changeKind(true);
    assert.equal(retry().disabled, false);
    assert.equal(withLabel("Send side question").disabled, false);
    await fixture.click(retry());
    assert.equal(posts[0]?.retry, true);
    await changeKind(false);
    assert.equal(withLabel("Stop side answer").disabled, false);
    await fixture.click(withLabel("Stop side answer"));
    assert.equal(stops.length, 1);
    assert.equal(input().value, draft);
    await changeKind(true);
    await enter();
    assert.deepEqual(posts.map(({ text, retry }) => ({ text, retry })), [{ text: "", retry: true }, { text: draft, retry: undefined }]);
  } finally { await fixture.close(); }
});

test("side delivery checks the current kind even through a previously captured ask", async () => {
  const messages = [{ ...fauxAssistantMessage("Saved explanation."), id: "lesson" }];
  let reason: string | null = null;
  let side!: ReturnType<typeof useSideThread>;
  const admission = { readOnlyReason: () => reason, beginPost: () => (next: string) => { reason = next; } };
  function Harness() { side = useSideThread("one", messages, undefined, undefined, admission); return null; }
  let posts = 0;
  const fixture = await mountPluginChrome({ activate() {} }, <Harness />, { prepareDom, fetch: async (_url, init) => {
    if (init?.method !== "POST") return Response.json({ threads: [], answering: {} });
    posts++;
    return Response.json({ code: "session-kind-unavailable", error: "The side kind disappeared." }, { status: 409 });
  } });
  try {
    await act(async () => side.open({ anchor: { kind: "composer" }, sourceMessageId: "lesson" }));
    const ask = side.ask;
    side.saveDraft(side.state!.threadId, "Keep me");
    reason = "Unavailable without rerendering this view";
    await act(async () => { assert.equal(await ask("Keep me"), false); });
    assert.equal(posts, 0);
    reason = null;
    await act(async () => { assert.equal(await ask("Keep me"), false); });
    assert.equal(posts, 1);
    assert.equal(reason, "The side kind disappeared.");
    assert.equal(side.state!.answering, false);
    assert.equal(side.draftFor(side.state!.threadId), "Keep me");
  } finally { await fixture.close(); }
});

for (const newerFails of [false, true]) test(`availability GET ordering uses the last ${newerFails ? "successful" : "applied"} answer`, async () => {
  const messages = [{ ...fauxAssistantMessage("Done."), id: "done" }];
  const handlers = new Map<string, (data: string) => void>();
  const connect = (): NotifySource => ({ close() {}, onOpen() {}, onEvent(name, fn) { handlers.set(name, fn); } });
  const older = Promise.withResolvers<Response>();
  let requests = 0;
  const record = (available: boolean) => Response.json({ id: "one", messages, sessionKind: { available, shape: "teaching", reason: "Older GET says unavailable" } });
  const fixture = await mountPluginChrome({ activate() {} }, <ServerEventsProvider connect={connect}><Chat chatId="one"
    title="Read-only ordering" initialMessages={messages} kind="fixture:teaching" initialShape="teaching" /></ServerEventsProvider>, {
    pathname: "/chat/one", prepareDom, fetch: async (url, init) => {
      if (String(url) === "/api/chats/one" && init?.cache === "no-store") return ++requests === 1 ? older.promise : newerFails ? new Response(null, { status: 503 }) : record(true);
      return fixtureFetch({ id: "one", messages })(url, init);
    },
  });
  try {
    const notice = () => fixture.document.querySelector('[data-testid="session-kind-unavailable"]');
    const fire = () => act(async () => handlers.get("plugins-changed")!("{}"));
    await fire();
    assert.equal(requests, 1);
    await fire();
    assert.equal(requests, 2);
    assert.equal(notice(), null);
    await act(async () => older.resolve(record(false)));
    if (newerFails) assert.match(notice()?.textContent ?? "", /Older GET says unavailable/);
    else assert.equal(notice(), null, "an older unavailable GET cannot overwrite the newer applied answer");
  } finally { older.resolve(record(false)); await fixture.close(); }
});

for (const mode of ["resume", "unavailable", "refuse again", "busy retry"] as const) test(`an overlapping continuation 409: ${mode}`, { timeout: 5000 }, async () => {
  const read = fauxToolCall("read", { path: "fixture.txt" }, { id: "read" });
  const messages: LhMessage[] = [{ role: "user", id: "answer", timestamp: 2, content: "Understood." },
    { ...fauxAssistantMessage([read], { stopReason: "toolUse" }), id: "call" },
    { role: "toolResult", id: "result", toolCallId: "read", toolName: "read", timestamp: 3, isError: false, content: [{ type: "text", text: "Fixture" }] }];
  const handlers = new Map<string, (data: string) => void>();
  const connect = (): NotifySource => ({ close() {}, onOpen() {}, onEvent(name, fn) { handlers.set(name, fn); } });
  const first = Promise.withResolvers<Response>(), secondStarted = Promise.withResolvers<void>();
  const posts: unknown[] = [];
  let reads = 0, available = true;
  const refused = (error: string) => Response.json({ code: "session-kind-unavailable", error }, { status: 409 });
  const fixture = await mountPluginChrome({ activate() {} }, <ServerEventsProvider connect={connect}><Chat chatId="one"
    title="Read-only ordering" initialMessages={messages} kind="fixture:teaching" initialShape="teaching" /></ServerEventsProvider>, {
    pathname: "/chat/one", prepareDom, fetch: async (url, init) => {
      if (String(url) === "/api/chat" && init?.method === "POST") {
        posts.push(JSON.parse(String(init.body)).input);
        if (posts.length === 1) return first.promise;
        assert.equal(posts.length, 2, "the fixture must not start a continuation loop");
        secondStarted.resolve();
        return mode === "resume" ? Response.json({ error: "End fixture" }, { status: 400 }) : refused("The second POST refused");
      }
      if (String(url) === "/api/chats/one") {
        if (init?.cache === "no-store") reads++;
        return Response.json({ id: "one", messages, turnInFlight: false, sessionKind: { available, shape: "teaching", reason: "Current GET says unavailable" } });
      }
      return fixtureFetch({ id: "one", messages })(url, init);
    },
  });
  try {
    const notice = () => fixture.document.querySelector('[data-testid="session-kind-unavailable"]');
    const changeKind = (next: boolean) => act(async () => { available = next; handlers.get("plugins-changed")!("{}"); });
    assert.equal(posts.length, 1, "mount admitted an owed continuation");
    await changeKind(false);
    assert.match(notice()?.textContent ?? "", /Current GET says unavailable/);
    await changeKind(true);
    assert.equal(notice(), null);
    assert.equal(posts.length, 1, "restoration cannot continue while the first POST is open");
    const beforeRefusal = reads;
    if (mode === "unavailable") available = false; // no event yet: ask the server to resolve the conflict
    await act(async () => {
      first.resolve(mode === "busy retry" ? Response.json({ error: "A turn is already running" }, { status: 409 }) : refused("First POST refused"));
      if (mode !== "unavailable") await secondStarted.promise;
    });
    switch (mode) {
      case "unavailable":
        assert.match(notice()?.textContent ?? "", /Current GET says unavailable/);
        assert.equal(reads - beforeRefusal, 1, "fetch the current reason instead of trusting the old refusal");
        assert.equal(posts.length, 1);
        break;
      case "busy retry":
        assert.match(notice()?.textContent ?? "", /The second POST refused/);
        assert.equal(reads, beforeRefusal, "the busy retry's actual POST starts after the restore GETs");
        assert.deepEqual(posts, [{ type: "continue" }, { type: "continue" }]);
        break;
      case "resume":
      case "refuse again":
        assert.equal(reads - beforeRefusal, 1, "one fresh availability GET, with no second-refusal recheck loop");
        assert.deepEqual(posts, [{ type: "continue" }, { type: "continue" }]);
        if (mode === "resume") assert.equal(notice(), null);
        else assert.match(notice()?.textContent ?? "", /The second POST refused/);
    }
  } finally { first.resolve(refused("Fixture cleanup")); await fixture.close(); }
});

test("a side answer's late 409 checks availability again but does not retry the side answer", async () => {
  const messages = [{ ...fauxAssistantMessage("Saved explanation."), id: "lesson" }];
  const thread = { id: "side_lesson", anchor: { messageId: "lesson", partId: "lesson-t0", blockIndex: 0, blockText: "Saved explanation." },
    open: true, createdAt: "2026-11-06T00:00:00Z", messages: [{ id: "ask", role: "user", text: "Why?", at: "2026-11-06T00:00:01Z" }] };
  const reply = Promise.withResolvers<Response>();
  const handlers = new Map<string, (data: string) => void>();
  const connect = (): NotifySource => ({ close() {}, onOpen() {}, onEvent(name, fn) { handlers.set(name, fn); } });
  let available = true, reads = 0, posts = 0;
  const fixture = await mountPluginChrome({ activate() {} }, <ServerEventsProvider connect={connect}><Chat chatId="one"
    title="Read-only side ordering" initialMessages={messages} kind="fixture:teaching" initialShape="teaching" /></ServerEventsProvider>, {
    pathname: "/chat/one", prepareDom, fetch: async (url, init) => {
      if (String(url) === "/api/chats/one/side-chats") {
        if (init?.method === "POST") { posts++; return reply.promise; }
        return Response.json({ threads: [thread], answering: {} });
      }
      if (String(url) === `/api/chats/one/side-chats/${thread.id}`) return new Response(`${JSON.stringify({ type: "done", thread })}\n`);
      if (String(url) === "/api/chats/one") {
        if (init?.cache === "no-store") reads++;
        return Response.json({ id: "one", messages, sessionKind: { available, shape: "teaching", reason: "Side kind missing" } });
      }
      return fixtureFetch({ id: "one", messages })(url, init);
    },
  });
  try {
    const changeKind = (next: boolean) => act(async () => { available = next; handlers.get("plugins-changed")!("{}"); });
    const notice = () => fixture.document.querySelector('[data-testid="session-kind-unavailable"]');
    const side = () => fixture.document.querySelector('[data-testid="side-thread"]')!;
    const retry = () => [...side().querySelectorAll('button')].find(button => button.textContent?.trim() === "Retry answer")!;
    await fixture.click(fixture.document.querySelector<HTMLElement>('[data-side-segment-id="lesson"]')!);
    await fixture.click(retry());
    assert.equal(posts, 1);
    await changeKind(false);
    assert.match(notice()?.textContent ?? "", /Side kind missing/);
    await changeKind(true);
    assert.equal(notice(), null);
    const beforeRefusal = reads;
    await act(async () => reply.resolve(Response.json({ code: "session-kind-unavailable", error: "Stale side refusal" }, { status: 409 })));
    assert.ok(reads > beforeRefusal, "a late side refusal needs a fresh read");
    assert.equal(notice(), null);
    assert.equal(retry().disabled, false);
    assert.match(side().textContent ?? "", /Why\?/);
    assert.equal(posts, 1);
  } finally { reply.resolve(Response.json({ error: "Fixture cleanup" }, { status: 400 })); await fixture.close(); }
});

for (const mode of ["unavailable", "failed read", "resume", "refuse again", "side refusal"] as const) test(`a pre-POST availability GET cannot undo a later refusal: ${mode}`, async () => {
  const sideRefusal = mode === "side refusal", owesContinuation = mode === "resume" || mode === "refuse again";
  const messages: LhMessage[] = [{ ...fauxAssistantMessage("Done."), id: "done" }];
  const read = fauxToolCall("read", { path: "fixture.txt" }, { id: "read" });
  const owedMessages: LhMessage[] = [...messages, { role: "user", id: "answer", timestamp: 2, content: "Understood." },
    { ...fauxAssistantMessage([read], { stopReason: "toolUse" }), id: "call" },
    { role: "toolResult", id: "result", toolCallId: "read", toolName: "read", timestamp: 3, isError: false, content: [{ type: "text", text: "Fixture" }] }];
  const thread = { id: "side_done", anchor: { messageId: "done", partId: "done-t0", blockIndex: 0, blockText: "Done." },
    open: true, createdAt: "2026-11-06T00:00:00Z", messages: [{ id: "ask", role: "user", text: "Why?", at: "2026-11-06T00:00:01Z" }] };
  const handlers = new Map<string, (data: string) => void>();
  const connect = (): NotifySource => ({ close() {}, onOpen() {}, onEvent(name, fn) { handlers.set(name, fn); } });
  const older = Promise.withResolvers<Response>(), fresh = Promise.withResolvers<Response>();
  const posts: string[] = [];
  let reads = 0;
  const record = (available: boolean, after = false) => ({ id: "one", messages: after && owesContinuation ? owedMessages : messages, turnInFlight: false,
    sessionKind: { available, shape: "teaching", reason: "The fresh GET says unavailable" } });
  const refused = (error: string) => Response.json({ code: "session-kind-unavailable", error }, { status: 409 });
  const fixture = await mountPluginChrome({ activate() {} }, <ServerEventsProvider connect={connect}><Chat chatId="one"
    title="Reverse ordering" initialMessages={messages} kind="fixture:teaching" initialShape="teaching" initialConfigured /></ServerEventsProvider>, {
    pathname: "/chat/one", prepareDom, fetch: async (url, init) => {
      if (String(url) === "/api/chat") {
        posts.push(JSON.parse(String(init?.body)).input.type);
        if (posts.length === 1) return refused("The first POST refused");
        return mode === "refuse again" ? refused("The continuation refused") : Response.json({ error: "End fixture" }, { status: 400 });
      }
      if (String(url) === "/api/chats/one" && init?.cache === "no-store") {
        switch (++reads) {
          case 1: return older.promise;
          case 2: return fresh.promise;
          default: return Response.json(record(true));
        }
      }
      if (String(url) === "/api/chats/one/side-chats") {
        if (init?.method === "POST") { posts.push("side"); return refused("The first POST refused"); }
        return Response.json({ threads: [thread], answering: {} });
      }
      if (String(url) === `/api/chats/one/side-chats/${thread.id}`) return new Response(`${JSON.stringify({ type: "done", thread })}\n`);
      if (String(url) === "/api/models") return Response.json({ providers: [{ id: "fixture", keyPresent: true }], models: [], slots: {} });
      return fixtureFetch(record(owesContinuation, posts.length > 0))(url, init);
    },
  });
  const notice = () => fixture.document.querySelector('[data-testid="session-kind-unavailable"]')?.textContent ?? null;
  const input = () => fixture.document.querySelector<HTMLElement>('[data-testid="composer"] [data-file-path-input]')!;
  const earlierAvailable = () => Response.json(record(true));
  const freshResult = () => mode === "failed read" ? new Response(null, { status: 503 }) : Response.json(record(owesContinuation, true));
  try {
    await act(async () => handlers.get("plugins-changed")!("{}"));
    assert.equal(reads, 1);
    if (sideRefusal) {
      await fixture.click(fixture.document.querySelector<HTMLElement>('[data-side-segment-id="done"]')!);
      const retry = [...fixture.document.querySelectorAll<HTMLButtonElement>('[data-testid="side-thread"] button')].find(button => button.textContent?.trim() === "Retry answer")!;
      await fixture.click(retry);
    } else {
      await act(async () => { input().textContent = "kept refusal draft"; input().dispatchEvent(new window.Event("input", { bubbles: true })); });
      await act(async () => fixture.document.querySelector('[data-testid="composer"]')!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
    }
    const firstPost = sideRefusal ? "side" : "text";
    assert.deepEqual(posts, [firstPost]);
    assert.match(notice() ?? "", /The first POST refused/);
    // In two cases let the invalidated GET settle last: it must neither
    // substitute for a failed fresh read nor trigger a second refusal recheck.
    const olderSettlesLast = mode === "refuse again" || mode === "failed read";
    if (!olderSettlesLast) {
      await act(async () => older.resolve(earlierAvailable()));
      assert.match(notice() ?? "", /The first POST refused/, "the older available answer is not authoritative");
      assert.deepEqual(posts, [firstPost], "only a fresh available answer can run the continuation");
    }
    assert.equal(reads, 2, "the refusal starts one independent availability check");
    await act(async () => fresh.resolve(freshResult()));
    if (olderSettlesLast) await act(async () => older.resolve(earlierAvailable()));
    assert.deepEqual(posts, owesContinuation ? [firstPost, "continue"] : [firstPost]);
    assert.equal(reads, 2, "there is no recheck loop");
    if (mode === "resume") assert.equal(notice(), null);
    else if (mode === "refuse again") assert.match(notice() ?? "", /The continuation refused/);
    else if (mode === "failed read") assert.match(notice() ?? "", /The first POST refused/);
    else assert.match(notice() ?? "", /The fresh GET says unavailable/);
    if (!sideRefusal && !owesContinuation) {
      await act(async () => handlers.get("plugins-changed")!("{}"));
      assert.equal(notice(), null);
      assert.equal(input().textContent, "kept refusal draft");
      assert.deepEqual(posts, [firstPost], "restoration must not send the learner's draft automatically");
    }
  } finally { older.resolve(earlierAvailable()); fresh.resolve(freshResult()); await fixture.close(); }
});

for (const onQuestion of [false, true]) test(onQuestion ? "a built-in question confirmation doesn't dismiss an active native problem after the question is answered" : "a native problem confirmation doesn't dismiss a newly pending built-in question", async () => {
  const { call: problem, messages } = nativePracticeFixture();
  const { call: question, assistant } = pendingQuestionFixture();
  const pending = [...messages, assistant];
  const record = { id: "one", messages: onQuestion ? pending : messages };
  const handlers = new Map<string, (data: string) => void>();
  const connect = (): NotifySource => ({ close() {}, onOpen() {}, onEvent(name, fn) { handlers.set(name, fn); } });
  const posts: unknown[] = [];
  const fixture = await mountPluginChrome({ activate() {} }, <ServerEventsProvider connect={connect}><Chat chatId="one" title="Native practice" initialMessages={record.messages} kind="practice" /></ServerEventsProvider>, {
    pathname: "/chat/one", prepareDom, fetch: async (url, init) => {
      if (String(url) === "/api/chats/one/dismiss") { posts.push(JSON.parse(String(init?.body))); return Response.json({}); }
      return fixtureFetch(record)(url, init);
    },
  });
  try {
    await act(async () => window.dispatchEvent(new window.Event("lh:kbd-abort-turn")));
    const button = () => fixture.document.querySelector<HTMLElement>('[data-testid="abort-turn-confirm"]');
    assert.ok(button());
    assert.match(button()?.closest('[role="dialog"]')?.textContent ?? "", onQuestion ? /Dismiss this question/ : /Discard this problem/);
    record.messages = onQuestion ? [...pending, { id: "question-answer", role: "toolResult", toolCallId: question.id, toolName: question.name,
      timestamp: 3, content: [], details: { dismissed: true }, isError: false }] : pending;
    await act(async () => handlers.get("record-changed")?.('{"chatId":"one"}'));
    const context = fixture.owner.manager.shortcutPageContext();
    assert.ok(context?.surface === "session");
    // Both host readers are pure; the SDK freezes the very same wire data.
    const viewMessages = context.view.messages as readonly LhMessage[];
    assert.equal(activeProblemOf(viewMessages)?.toolCallId, problem.id);
    assert.equal(pendingQuestionOf(viewMessages)?.toolCallId ?? null, onQuestion ? null : question.id);
    assert.ok(button());
    await fixture.click(button()!);
    assert.deepEqual(posts, onQuestion ? [] : [{ input: { type: "dismiss-problem", problemCallId: problem.id } }]);
  } finally { await fixture.close(); }
});

const savedReply: LhMessage[] = [{ ...fauxAssistantMessage("Saved."), id: "hello" }];
/** Refuses every send after recording it, so no turn stream is needed. */
function sendingFetch(posts: { type: string; text?: string }[], chatId = "one"): typeof fetch {
  return async (url, init) => {
    if (String(url) === "/api/chat") { posts.push(JSON.parse(String(init?.body)).input); return Response.json({ error: "End fixture" }, { status: 400 }); }
    if (String(url) === "/api/models") return Response.json({ providers: [{ id: "fixture", keyPresent: true }], models: [], slots: {} });
    return fixtureFetch({ id: chatId, messages: savedReply })(url, init);
  };
}
function composerOf(fixture: Awaited<ReturnType<typeof mountPluginChrome>>) {
  const editor = () => fixture.document.querySelector<HTMLElement>('[data-testid="composer"] [data-file-path-input]')!;
  return {
    send: () => fixture.document.querySelector<HTMLButtonElement>('[data-testid="composer"] button[aria-label="Send"]')!,
    type: (value: string) => act(async () => { editor().textContent = value; editor().dispatchEvent(new window.Event("input", { bubbles: true })); }),
    submit: () => act(async () => { fixture.document.querySelector('[data-testid="composer"]')!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); }),
  };
}
const freeChat = <Chat chatId="one" title="Free" kind="fixture:free" initialShape="free" initialConfigured initialMessages={savedReply} />;

test("free Chat: a hook that has not opted in cannot change, stop, stall or enable a send", async () => {
  const calls: string[] = [], posts: { type: string; text?: string }[] = [];
  const fixture = await mountPluginChrome({ activate(ctx) {
    const hooks = {
      throws: () => { throw new Error("legacy hook ran"); },
      stalls: () => new Promise<never>(() => {}),
      rewrites: () => ({ type: "text" as const, content: { text: "rewritten", images: [] } }),
      cancels: () => null,
    };
    for (const [id, run] of Object.entries(hooks)) ctx.registerSubmissionInterceptor({ id,
      hasPendingInput() { calls.push(`pending ${id}`); if (id === "throws") throw new Error("legacy predicate ran"); return true; },
      intercept() { calls.push(`prepare ${id}`); return run(); } });
  } }, <Chat {...freeChat.props} chatId="free-skip-hook" />, { pathname: "/chat/free-skip-hook", prepareDom, fetch: sendingFetch(posts, "free-skip-hook") });
  try {
    const composer = composerOf(fixture);
    assert.equal(composer.send().disabled, true, "a skipped hook cannot make an empty box sendable");
    await composer.submit();
    assert.equal(posts.length, 0);
    await composer.type("ordinary free prompt");
    await composer.submit();
    assert.deepEqual(posts.map(input => input.text), ["ordinary free prompt"]);
    assert.deepEqual(calls, []);
    assert.doesNotMatch(fixture.document.body.textContent ?? "", /Could not prepare submission/);
    assert.equal(fixture.owner.manager.getSnapshot().plugins[0]!.error, undefined);
  } finally { await fixture.close(); }
});

test("free Chat: an opted-in hook runs while unregistering or disabling a skipped one leaves the send alone", async () => {
  const calls: string[] = [], posts: { type: string; text?: string }[] = [];
  let release!: () => void, unregister!: () => void, preparing: AbortSignal | undefined;
  const held = new Promise<void>(resolve => { release = resolve; });
  const plugins = [pluginInfo("current"), pluginInfo("legacy")];
  const fixture = await mountPluginChrome({ activate(ctx) {
    if (ctx.manifest.id === "legacy") {
      const hook = { priority: 1, hasPendingInput: () => { calls.push("pending legacy"); return true; }, intercept() { calls.push("prepare legacy"); return null; } };
      unregister = ctx.registerSubmissionInterceptor({ ...hook, id: "unregistered" });
      ctx.registerSubmissionInterceptor({ ...hook, id: "disabled" });
    } else ctx.registerSubmissionInterceptor({ id: "opted", freeSessions: true,
      hasPendingInput(target) { calls.push(`pending opted ${target.sessionKind}`); return true; },
      async intercept(input, context) {
        calls.push(`prepare opted ${context.sessionKind}`); preparing = context.signal; await held;
        if (input.type === "text") return { type: "text", content: { text: `${input.content.text}, opted in`, images: [] } };
      } });
  } }, freeChat, { pathname: "/chat/one", prepareDom, fetch: sendingFetch(posts),
    catalogFetch: async () => Response.json({ plugins, directory: "/in-memory-plugins" }) });
  try {
    const composer = composerOf(fixture);
    assert.equal(composer.send().disabled, false, "the opted-in hook owns pending input");
    await composer.type("free prompt");
    await composer.submit();
    assert.equal(preparing?.aborted, false);
    await act(async () => unregister());
    await act(async () => { fixture.owner.manager.reconcile([plugins[0]!, { ...plugins[1]!, enabled: false, status: "disabled" }]); });
    assert.equal(preparing?.aborted, false, "a skipped hook does not own the send");
    await act(async () => release());
    assert.deepEqual(posts.map(input => input.text), ["free prompt, opted in"]);
    assert.deepEqual([...new Set(calls)], ["pending opted free", "prepare opted free"]);
  } finally { release(); await fixture.close(); }
});

for (const [kind, shape] of [["teach", "teaching"], ["practice", "practice"], ["fixture:lesson", "teaching"], ["fixture:drill", "practice"]] as const) {
  test(`${kind} Chat still runs a hook that has no freeSessions field`, async () => {
    const calls: string[] = [], posts: { type: string; text?: string }[] = [];
    const fixture = await mountPluginChrome({ activate(ctx) {
      ctx.registerSubmissionInterceptor({ id: "legacy",
        hasPendingInput(target) { calls.push(`pending ${target.sessionKind} ${target.sessionKindId}`); return true; },
        intercept(_input, context) {
          calls.push(`prepare ${context.sessionKind} ${context.sessionKindId}`);
          return { type: "text", content: { text: "changed by the hook", images: [] } };
        } });
    } }, <Chat chatId="one" title="Unchanged" kind={kind} initialShape={shape} initialConfigured initialMessages={savedReply} />,
    { pathname: "/chat/one", prepareDom, fetch: sendingFetch(posts) });
    try {
      const composer = composerOf(fixture);
      assert.equal(composer.send().disabled, false);
      await composer.submit();
      assert.deepEqual(posts.map(input => input.text), ["changed by the hook"]);
      assert.deepEqual([...new Set(calls)], [`pending ${shape} ${kind}`, `prepare ${shape} ${kind}`]);
    } finally { await fixture.close(); }
  });
}

test("free Chat: a plugin that has not opted in keeps its app shortcut, panel and page window, all told free", async () => {
  const told: string[] = [];
  let controller!: InteractionLayersController, panel!: PluginSidePanelRegistration, float!: PluginPageWindowRegistration;
  function Session() {
    controller = useInteractionLayers();
    return <><KeyboardShortcuts />{freeChat}<PluginWidgets /></>;
  }
  const mount = (name: string): Parameters<PluginFrontendContext["registerSidePanel"]>[0]["mount"] => (root, context) => {
    told.push(`${name} ${context.surface === "session" ? context.kind : context.surface}`);
    root.textContent = `${name} mounted`;
  };
  const fixture = await mountPluginChrome({ activate(ctx) {
    ctx.registerSubmissionInterceptor({ id: "legacy", intercept() { throw new Error("legacy hook ran"); } });
    ctx.registerAction({ id: "app", name: "App action", shortcut: { scope: "app", defaultBinding: "mod+shift+l" }, run(context) {
      told.push(`shortcut ${context.surface === "session" ? `${context.kind} ${context.view.phase}` : context.surface}`);
    } });
    panel = ctx.registerSidePanel({ id: "notes", title: "Notes", mount: mount("panel") });
    float = ctx.registerPageWindow({ id: "float", title: "Floating", mount: mount("window") });
  } }, <Session />, { pathname: "/chat/one", prepareDom, fetch: sendingFetch([]) });
  try {
    const key = new window.Event("keydown", { bubbles: true, cancelable: true });
    Object.assign(key, { key: "l", code: "KeyL", metaKey: true, shiftKey: true });
    await act(async () => { controller.captureKeyDown(key as KeyboardEvent); fixture.document.body.dispatchEvent(key); });
    await act(async () => { panel.open(); });
    await act(async () => { float.open(); });
    assert.deepEqual(told, ["shortcut free free", "panel free", "window free"]);
  } finally { await fixture.close(); }
});

test("free Chat: a plugin that has not opted in gets its button on a tutor message, and it runs for that entry", async () => {
  const offered: PluginTranscriptEntry[] = [], runs: PluginTranscriptEntryActionContext[] = [];
  const fixture = await mountPluginChrome({ activate(ctx) {
    ctx.registerSubmissionInterceptor({ id: "legacy", intercept() {} });
    ctx.registerTranscriptEntryAction({ id: "inspect",
      button(entry) {
        if (entry.kind !== "message" || entry.author !== "tutor") return null;
        offered.push(entry);
        return { label: "Inspect tutor message" };
      },
      run(context) { runs.push(context); },
    });
  } }, freeChat, { pathname: "/chat/one", prepareDom, fetch: sendingFetch([]) });
  try {
    const button = fixture.document.querySelector<HTMLButtonElement>('button[aria-label="Inspect tutor message"]');
    assert.ok(button, "the button shows in a free session");
    await fixture.click(button);
    assert.equal(runs.length, 1);
    assert.deepEqual(runs[0]!.entry, offered.at(-1));
    assert.equal(runs[0]!.text, "Saved.");
  } finally { await fixture.close(); }
});

test("free shape: saved unavailable conversation stays readable and refuses main sends", async () => {
  const messages = [{ ...fauxAssistantMessage("Saved free reply."), id: "old" }];
  const handlers = new Map<string, (data: string) => void>();
  const connect = (): NotifySource => ({ close() {}, onOpen() {}, onEvent(name, fn) { handlers.set(name, fn); } });
  const posts: string[] = [];
  let available = false;
  const f = await mountPluginChrome({ activate() {} }, <ServerEventsProvider connect={connect}><Chat chatId="one" title="Free" kind="fixture:free" initialShape="free" initialConfigured hasRecord={false}
    initialKindUnavailable="The kind is missing" initialMessages={messages} /></ServerEventsProvider>, {
    pathname: "/chat/one", prepareDom, fetch: async (url, init) => {
      if (init?.method === "POST") { posts.push(String(url)); return Response.json({ error: "End fixture" }, { status: 400 }); }
      if (String(url) === "/api/models") return Response.json({ providers: [{ id: "fixture", keyPresent: true }], models: [], slots: {} });
      return fixtureFetch({ id: "one", messages, sessionKind: { available, shape: "free", reason: "The kind is missing" } })(url, init);
    },
  });
  try {
    assert.match(f.document.body.textContent ?? "", /Saved free reply/);
    assert.match(f.document.querySelector('[data-testid="session-kind-unavailable"]')?.textContent ?? "", /The kind is missing/);
    assert.equal(f.document.querySelector('[data-testid="composer"]'), null);
    assert.equal(f.document.querySelector('[data-testid="session-structure-chip"], [data-testid="phase-chip"]'), null);
    for (const surface of ["before", "after"]) {
      const page = f.owner.manager.shortcutPageContext();
      assert.equal(page?.surface, "session"); assert.equal(page.kind, "free"); assert.equal(page.view.phase, "free");
      if (surface === "before") await act(async () => { available = true; handlers.get("plugins-changed")!("{}"); });
    }
    assert.ok(f.document.querySelector('[data-testid="composer"] [data-placeholder="Ask anything…"]'));
    assert.deepEqual(posts, []);
  } finally { await f.close(); }
});

// Two plugins each register an ordinary button and one that opts into other
// plugins' sessions. The first saved kind belongs to the plugin named "owner".
const everySelectionButton = ["owner plain", "owner opted", "guest plain", "guest opted"];
for (const { name, kind, shape, readOnly = false, shown } of [
  { name: "an old native chat", kind: undefined, shape: "teaching", shown: everySelectionButton },
  { name: "native practice", kind: "practice", shape: "practice", shown: everySelectionButton },
  { name: "a plugin's own drill", kind: "owner:drill", shape: "practice", shown: ["owner plain", "owner opted", "guest opted"] },
  { name: "a missing plugin's drill", kind: "missing:drill", shape: "practice", readOnly: true, shown: ["owner opted", "guest opted"] },
  { name: "a malformed saved kind", kind: "missing:retired_drill", shape: "teaching", readOnly: true, shown: [] },
] satisfies { name: string; kind?: string; shape: PluginSessionShape; readOnly?: boolean; shown: string[] }[]) test(`Chat offers the right plugin selection buttons in ${name}`, async () => {
  const calls: { button: string; selection: PluginSelection }[] = [];
  const handlers = new Map<string, (data: string) => void>();
  const connect = (): NotifySource => ({ close() {}, onOpen() {}, onEvent(event, fn) { handlers.set(event, fn); } });
  const record = { id: "one", messages: savedReply, sessionKind: { available: !readOnly, shape: shape as PluginSessionShape, reason: "The kind is missing" } };
  let dom!: ReturnType<typeof selectionDom>;
  const fixture = await mountPluginChrome({ activate(ctx) {
    for (const [id, otherPluginSessions] of [["plain", undefined], ["opted", true]] as const) {
      const button = `${ctx.manifest.id} ${id}`;
      ctx.registerSelectionAction({ id, name: button, otherPluginSessions, run(selection) { calls.push({ button, selection }); } });
    }
  } }, <ServerEventsProvider connect={connect}><Chat chatId="one" title="Selection" kind={kind as ChatKind | undefined} initialShape={shape} initialConfigured
    initialKindUnavailable={readOnly ? record.sessionKind.reason : undefined} initialMessages={savedReply} /></ServerEventsProvider>, {
    pathname: "/chat/one", prepareDom(value) { const restore = prepareDom(value); dom = selectionDom(value); return restore; },
    fetch: fixtureFetch(record), catalogFetch: async () => Response.json({ plugins: [pluginInfo("owner"), pluginInfo("guest")], directory: "/in-memory-plugins" }),
  });
  try {
    const buttons = () => [...fixture.document.querySelectorAll<HTMLButtonElement>('[data-testid="selection-toolbar"] button')];
    const pluginButtons = () => buttons().map(button => button.textContent ?? "").filter(label => everySelectionButton.includes(label));
    const select = () => act(async () => {
      dom.select(fixture.document.querySelector('[data-source-message-id="hello"] p')!.firstChild!, 0, 5);
      fixture.document.dispatchEvent(new window.Event("selectionchange"));
      await new Promise(resolve => setTimeout(resolve, 30));
    });
    await select();
    assert.ok(buttons().some(button => button.textContent === "Ask"), "the toolbar is open");
    assert.deepEqual(pluginButtons(), shown);
    if (shown.length) {
      await fixture.click(buttons().find(button => button.textContent === "owner opted")!);
      assert.deepEqual(calls.map(({ button, selection }) => [button, selection.kind, selection.text]), [["owner opted", shape, "Saved"]]);
    }
    if (kind === "owner:drill") {
      // The open toolbar follows a re-read shape. This reply is forced: the server keeps a valid saved chat's shape.
      await select();
      await act(async () => { record.sessionKind.shape = "free"; handlers.get("plugins-changed")!("{}"); });
      assert.deepEqual(buttons().map(button => button.textContent), ["Cite", "Ask"]);
    }
  } finally { await fixture.close(); }
});

function selectedQuestionFixture() {
  const occurrence = { messageId: "question-pose", contentIndex: 1, toolCallId: "question-call", toolName: "selected_probe" };
  const snapshot: PluginSelectedQuestionSnapshot = { protocolVersion: 3, occurrence, input: { question: "Selected stem", payload: { starter: "visible" } },
    questionId: "keys-question", pluginId: "fixture", typeId: "selected", label: "Selected quiz", variant: "probe", contractVersion: 1,
    questionSchema: { type: "object" }, answerSchema: { type: "string" }, showThinking: true, requiresAnswerRefinement: false };
  const messages: LhMessage[] = [{ ...fauxAssistantMessage([{ type: "text", text: "Selected lesson" }, fauxToolCall(occurrence.toolName,
    { question: snapshot.input.question, payload: snapshot.input.payload }, { id: occurrence.toolCallId })], { stopReason: "toolUse" }), id: occurrence.messageId, lhQuestions: { [occurrence.contentIndex]: snapshot } }];
  return { messages, occurrence, snapshot };
}

// One ready answer, and every place on the page a learner might press these keys.
for (const dock of ["question", "problem"] as const) test(`Mod+Enter submits a plugin ${dock} only from its card, and Tab reaches the selection toolbar first`, async () => {
  const question = selectedQuestionFixture(), problem = selectedPracticeFixture();
  const messages = [...savedReply, ...(dock === "question" ? question : problem).messages];
  const thread = { id: "side_hello", anchor: { messageId: "hello", partId: "hello-t0", blockIndex: 0, blockText: "Saved." }, open: true, createdAt: "2026-11-06T00:00:00Z",
    messages: [{ id: "ask", role: "user", text: "Why?", at: "2026-11-06T00:00:01Z" }] };
  const posts: string[] = [];
  let ui!: PluginFrontendContext["ui"], signal!: AbortSignal;
  let keys!: ReturnType<typeof keyDom>, dom!: ReturnType<typeof selectionDom>;
  const mount = (container: HTMLElement, publish: () => void) => {
    const editor = container.ownerDocument.createElement("textarea"); editor.id = "plugin-editor"; container.append(editor);
    publish();
    return { update() {}, focus() { editor.focus(); }, dispose() { editor.remove(); } };
  };
  const f = await mountPluginChrome({ activate(ctx) {
    ui = ctx.ui; signal = ctx.signal;
    ctx.registerQuestionRenderer({ id: "selected", availability: "selected", supportedContractVersions: [1],
      mountAnswerEditor: (container, props) => mount(container, () => props.onChange({ status: "ready", value: "fixture" })) });
    ctx.registerProblemRenderer({ id: "selected", availability: "selected", supportedContractVersions: [1],
      mountSubmissionEditor: (container, props) => mount(container, () => props.onChange({ status: "ready", value: "fixture" })) });
  } }, <><KeyboardShortcuts /><Chat chatId="one" title="Keys" kind={dock === "question" ? "fixture:lesson" : "fixture:drill"} initialShape={dock === "question" ? "teaching" : "practice"} initialConfigured initialMessages={messages} /><PluginWidgets /></>, {
    pathname: "/chat/one",
    prepareDom(value) { const restore = prepareDom(value); dom = selectionDom(value); keys = keyDom(value); return () => { keys.restore(); restore?.(); }; },
    async fetch(input, init) {
      const url = String(input);
      // A refused submission keeps the same draft ready for the next key.
      if (init?.method === "POST") { posts.push(url.endsWith("/side-chats") ? "side question" : JSON.parse(String(init.body)).input.type); return Response.json({ error: "Synthetic refusal" }, { status: 400 }); }
      if (url === "/api/chats/one/side-chats") return Response.json({ threads: [thread], answering: {} });
      if (url === "/api/chats/one") return Response.json({ id: "one", messages, ...(dock === "question"
        ? { pluginQuestionAvailability: { status: "available", questionId: question.snapshot.questionId, occurrence: question.occurrence } }
        : { pluginProblemAvailability: { status: "available", problemId: problem.snapshot.problemId } }) });
      return fixtureFetch({ id: "one", messages })(input, init);
    },
  });
  const get = (selector: string) => { const found = f.document.querySelector<HTMLElement>(selector); assert.ok(found, selector); return found; };
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const press = async (target: HTMLElement, key: string, extra?: object) => {
    const before = posts.length;
    await act(async () => { if (target !== f.document.body && target.matches("button, textarea, [data-file-path-input]")) target.focus(); keys.press(target, key, extra); await wait(10); });
    return posts.slice(before);
  };
  const chord = (target: HTMLElement) => press(target, "Enter", { ctrlKey: true });
  try {
    const submission = dock === "question" ? "plugin-question-answer" : "plugin-problem-submission";
    const card = get(`[data-testid="plugin-${dock}-dock"]`);
    const saved = get('[data-source-message-id="hello"] p');
    for (const [name, inside] of [["editor", get("#plugin-editor")], ["thinking", card.querySelector<HTMLElement>("[data-file-path-input]")!]] as const)
      assert.deepEqual(await chord(inside), [submission], name);
    assert.deepEqual(await chord(f.document.body), [], "nothing focused");
    assert.deepEqual(await chord(saved), [], "transcript");
    assert.deepEqual(await press(f.document.body, "Enter"), [submission], "plain Enter still submits from the page");

    await press(saved, "Tab");
    assert.equal(f.document.activeElement?.id, "plugin-editor", "Tab without a selection enters the editor");
    await act(async () => { (f.document.activeElement as HTMLElement).blur(); dom.select(saved.firstChild!, 0, 5); f.document.dispatchEvent(new window.Event("selectionchange")); await wait(30); });
    await press(saved, "Tab");
    const toolbar = get('[data-testid="selection-toolbar"]');
    assert.equal(f.document.activeElement, toolbar.querySelector("button"), "Tab from selected text enters its toolbar");
    assert.deepEqual(await chord(f.document.activeElement as HTMLElement), [], "selection toolbar");

    // A floating plugin window owns its own Tab and Mod+Enter.
    let handle!: { dispose(): void };
    await act(async () => { handle = ui.openFloatingWindow({ title: "Tool", content(container) { const field = container.ownerDocument.createElement("textarea"); field.id = "window-field"; container.append(field); } }, { signal }); await wait(30); });
    assert.deepEqual(await chord(get("#window-field")), [], "floating plugin window");
    await press(get("#window-field"), "Tab");
    assert.equal(f.document.activeElement?.id, "window-field", "Tab stays in the floating window");
    await act(async () => { handle.dispose(); });

    await f.click(get('[data-side-segment-id="hello"]'));
    const side = get('[data-testid="side-thread-input"]') as HTMLTextAreaElement;
    await act(async () => { side.focus(); Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(side, "Side draft"); side.dispatchEvent(new window.Event("keyup", { bubbles: true })); });
    assert.deepEqual(await chord(side), ["side question"], "a side question sends only itself");
  } finally { await f.close(); }
});
