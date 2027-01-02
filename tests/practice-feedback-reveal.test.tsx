import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { StickToBottom, type StickToBottomInstance } from "use-stick-to-bottom";
import { DockOverlay } from "../components/chat.tsx";
import { latestPracticeAttempt, hasPracticeFeedback } from "../components/practice-dock.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { DEFAULT_THEME, newThinkingMessage, newUserMessage, newNextMessage, newMessageId, type LhMessage } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const occurrence = { messageId: "pose", contentIndex: 0, toolCallId: "p1", toolName: "problem" };
const pose: LhMessage = { ...fauxAssistantMessage([fauxToolCall("problem", { statement: "Fixture" }, { id: "p1" })]), id: "pose" };
const first = newThinkingMessage("p1", "Wrong answer");
const second = newThinkingMessage("p1", "Another attempt");
const automatic: LhMessage = { id: "job", role: "custom", customType: "subagent-steer", display: false, details: null, content: "Background result", timestamp: 5 };
const neutral: LhMessage = { ...automatic, id: "side", customType: "side-question", content: "Side conversation reference" };
const assistant = (text: string, reason: "stop" | "error" | "aborted" | "length" = "stop"): LhMessage => ({ ...fauxAssistantMessage(text), id: newMessageId(), stopReason: reason });

test("follow-up is tied to the latest saved attempt and successful visible feedback", () => {
	const earlier = [pose, first, assistant("Hint one")];
	assert.equal(latestPracticeAttempt(earlier, occurrence)?.id, first.id);
	assert.ok(hasPracticeFeedback(earlier, latestPracticeAttempt(earlier, occurrence)!));
	const accepted = [...earlier, second];
	assert.equal(latestPracticeAttempt(earlier, occurrence, accepted)?.id, first.id, "optimistic second attempt is not saved");
	const attempt = latestPracticeAttempt(accepted, occurrence)!;
	assert.equal(attempt.id, second.id);
	assert.equal(hasPracticeFeedback(accepted, attempt), false, "saved input alone isn't feedback");
	for (const suffix of [
		[assistant("")], [assistant("Partial", "aborted")], [assistant("Error", "error")], [assistant("Truncated", "length")],
		[assistant("Partial"), assistant("", "error")], [newUserMessage("Another request"), assistant("Unrelated")],
		[newNextMessage(), assistant("Another problem")], [automatic, assistant("Background comment")],
		[{ ...second, id: "other-attempt", details: { problemCallId: "different", text: "Other" } }, assistant("Other reply")],
	]) assert.equal(hasPracticeFeedback([...accepted, ...suffix], attempt), false);
	assert.ok(hasPracticeFeedback([...accepted, neutral, assistant("Hint two")], attempt));
	assert.equal(latestPracticeAttempt(accepted, { ...occurrence, messageId: "other" }), null);
});

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const noop = () => {};
const refuse = async () => false;
const barSelector = '[data-testid="practice-dock-bar"]';
const formSelector = '[data-testid="practice-thinking-field"]';

// The actual DockOverlay with a controlled scroll boundary. Real Chromium
// separately tests browser geometry; here we can isolate a muted/programmatic
// bottom arrival that deliberately does not fire the ordinary scroll reopen.
async function overlayFixture() {
	const state = { atBottom: true, attempt: "restored" as string | undefined, ready: false, key: "p1" as string | null, reveals: 0 };
	const makeRef = () => {
		const ref: ((element: HTMLElement | null) => void) & { current: HTMLElement | null } = Object.assign(
			(element: HTMLElement | null) => { ref.current = element; }, { current: null });
		return ref;
	};
	const scrollRef = makeRef(), contentRef = makeRef();
	const scrollToBottom = () => { state.reveals++; return true; };
	const dimensions: StickToBottomInstance["state"] = { scrollTop: 0, targetScrollTop: 800, calculatedTargetScrollTop: 800, scrollDifference: 0, resizeDifference: 0, velocity: 0, accumulated: 0, escapedFromLock: false, isAtBottom: true, isNearBottom: true };
	const tree = () => <AppearanceProvider initialTheme={DEFAULT_THEME} initialAppearance={{}}><StickToBottom initial={false}
		instance={{ scrollRef, contentRef, scrollToBottom, stopScroll: noop, isAtBottom: state.atBottom, isNearBottom: state.atBottom, escapedFromLock: !state.atBottom, state: dimensions }}>
		<StickToBottom.Content>{null}</StickToBottom.Content>
		<DockOverlay pending={null} practice={state.key ? { toolCallId: state.key, input: { statement: "Fixture" } } : null}
			practiceDraftKey={state.key ?? undefined} practiceFollowUp={!!state.attempt} practiceAttemptId={state.attempt} practiceFeedbackReady={state.ready}
			chatId="retry-fixture" pluginAvailable={false} pluginReady unreadablePlugin={false} reconciliation="ready"
			onPluginMicAvailable={noop} onPluginSend={refuse} onPluginDismiss={async () => {}} onRetrySync={noop}
			onPrepareBuiltin={refuse} onBuiltinPendingInput={() => false} onPrepareThinking={refuse} onPreparePluginQuestion={refuse}
			pendingThinkingInput={false} preparing={false} preparationStatus={null} onSaveQuestionDraft={noop} compactionRunning={false}
			onSubmitThinking={noop} requiresReveal={false} readingThinking="" readingThinkingRevision={0} onReadingThinking={noop}
			phase="probe" turns={[]} contextTokens={null} cliContextWindow={null} composer={null} onSubmitAnswer={noop}
			onModelChange={noop} onReserve={noop} onOpenPlan={noop} queuedSteers={[]} />
	</StickToBottom></AppearanceProvider>;
	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	const restoreObserver = () => savedObserver ? Object.defineProperty(globalThis, "ResizeObserver", savedObserver) : Reflect.deleteProperty(globalThis, "ResizeObserver");
	try {
		const app = await mountPluginChrome({ activate() {} }, tree(), {
			prepareDom(dom) {
				const proto = dom.window.HTMLElement.prototype;
				Object.defineProperty(proto, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
				proto.getAnimations = () => [];
				proto.animate = () => ({ playState: "finished", cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
			}, fetch: async input => Response.json(String(input) === "/api/models" ? { providers: [], models: [], slots: {} } : {}),
		});
		const scroll = scrollRef.current!;
		assert.ok(scroll);
		Object.defineProperties(scroll, { scrollHeight: { configurable: true, value: 1400 }, clientHeight: { configurable: true, value: 600 }, scrollTop: { configurable: true, writable: true, value: 800 } });
		const render = () => app.render(tree());
		const fold = async () => {
			state.atBottom = false; scroll.scrollTop = 100; await render();
			await act(async () => { await delay(450); scroll.dispatchEvent(new window.Event("scroll")); });
			assert.ok(app.document.querySelector(barSelector), "deliberate scroll folds the dock");
		};
		const reachEdge = async () => { state.atBottom = true; scroll.scrollTop = 800; await render(); };
		return { ...app, state, render, fold, reachEdge, close: async () => { try { await app.close(); } finally { restoreObserver(); } } };
	} catch (error) { restoreObserver(); throw error; }
}

test("a settled same-problem attempt opens once; reload, streaming, older history and new problem do not", async () => {
	const f = await overlayFixture();
	const folded = () => assert.ok(f.document.querySelector(barSelector) && !f.document.querySelector(formSelector));
	const open = () => assert.ok(f.document.querySelector(formSelector) && !f.document.querySelector(barSelector));
	try {
		open(); await f.fold(); await f.reachEdge();
		f.state.ready = true; await f.render(); folded(); assert.equal(f.state.reveals, 0, "restored attempt is not a new arrival");

		for (const attempt of ["first", "second", "third"]) {
			f.state.ready = false; f.state.attempt = attempt; await f.render(); folded();
			f.state.ready = true; await f.render(); open();
			const reveals: number = f.state.reveals;
			await f.fold(); await f.reachEdge(); await f.render(); folded();
			assert.equal(f.state.reveals, reveals, "same feedback does not keep reopening after a learner folds it");
			f.state.attempt = undefined; f.state.ready = false; await f.render();
			f.state.attempt = attempt; f.state.ready = true; await f.render(); folded();
			assert.equal(f.state.reveals, reveals, "temporarily missing canonical attempt is not a new arrival");
		}
		assert.equal(f.state.reveals, 3);

		// An actual follow-up while reading far above the latest problem must
		// not yank the transcript. Returning later remains the normal lane.
		f.state.attempt = "far"; f.state.ready = false; await f.fold();
		f.state.ready = true; await f.render(); folded(); assert.equal(f.state.reveals, 3);
		await f.reachEdge(); folded();
		// A pending attempt removed by conclusion/Next cannot reveal P2.
		f.state.attempt = "concluded"; f.state.ready = false; await f.render();
		f.state.key = null; f.state.attempt = undefined; await f.render();
		f.state.key = "p2"; f.state.ready = true; await f.render(); folded(); assert.equal(f.state.reveals, 3);
	} finally { await f.close(); }
});
