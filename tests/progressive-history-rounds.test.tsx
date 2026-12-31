import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { parseHTML } from "linkedom";
import { Chat } from "../components/chat.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { historyUnits, unitForPart } from "../components/history-units.ts";
import { historyTarget } from "../components/session-navigation.tsx";
import { firstSourceTextParts, projectView, sideEntryPoints, type LhMessage } from "../src/core/index.ts";

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const tutor = (id: string, content: Extract<LhMessage, { role: "assistant" }>["content"]): LhMessage => ({
	id, role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", usage, timestamp: 2, stopReason: "stop", content,
});
const ask = (id: string): LhMessage => ({ id, role: "user", timestamp: 1, content: id });
function quiz(i: number): LhMessage[] {
	const id = `round-${i}`, call = `call-${i}`, question = `Question ${i}?`;
	return [tutor(id, [{ type: "toolCall", id: call, name: "quiz", arguments: { type: "check", question, options: [{ label: "Yes", value: "yes" }], correctAnswer: "yes", explanation: "Yes." } }]),
		{ role: "toolResult", id: `result-${i}`, timestamp: 3, toolCallId: call, toolName: "quiz", isError: false, content: [{ type: "text", text: "Yes" }],
			details: { kind: "quiz", tool: "quiz", questionText: question, options: [{ index: 1, label: "Yes" }], answers: [{ index: 1, label: "Yes", value: "yes" }], correct: true, correctIndices: [1], dontKnow: false, answeredAt: "fixture" } }];
}

function initialTranscript(messages: LhMessage[]) {
	const router = { bfcacheId: "test", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	const html = renderToStaticMarkup(<InteractionLayersProvider><ServerEventsProvider><AppRouterContext.Provider value={router}><PathnameContext.Provider value="/chat/rounds">
		<Chat chatId="rounds" title="Fixture" initialMessages={messages} />
	</PathnameContext.Provider></AppRouterContext.Provider></ServerEventsProvider></InteractionLayersProvider>);
	return parseHTML(html).document.querySelector("[data-session-find-transcript]")!;
}

test("150 answered quizzes share one canonical group, but only recent cards and their own side actions mount", () => {
	const messages = [ask("begin"), ...Array.from({ length: 150 }, (_, i) => quiz(i)).flat()];
	const view = projectView(messages), side = sideEntryPoints(messages, view);
	assert.equal(view.length, 2);
	const layout = historyUnits(view, side);
	const source = historyTarget(view, firstSourceTextParts(view), "round-17")!;
	assert.equal(source.index, 1);
	assert.equal(layout.units[unitForPart(layout, source.index, source.part)]!.start, source.part);
	const column = initialTranscript(messages);
	const cards = [...column.querySelectorAll('[data-testid="answered-card"]')];
	assert.ok(cards.length > 0 && cards.length <= 20, `mounted quiz cards: ${cards.length}`);
	assert.match(column.textContent ?? "", /Load earlier messages/);
	assert.match(cards.at(-1)!.textContent ?? "", /Question 149/);
	assert.ok(!column.querySelector("#message-round-17"));
	assert.ok(column.querySelector("#message-round-149"));
	for (const card of cards) {
		const i = card.textContent?.match(/Question (\d+)/)?.[1];
		assert.ok(i);
		assert.ok(card.closest(".lh-transcript-action-entry")?.querySelector(`[data-side-segment-id="round-${i}"]`));
	}
});

test("150 typed replies remain recent-first", () => {
	const messages = Array.from({ length: 150 }, (_, i) => [ask(`ask-${i}`), tutor(`reply-${i}`, [{ type: "text", text: `Reply ${i}.` }])]).flat();
	const column = initialTranscript(messages);
	const learners = column.querySelectorAll('[data-testid="user-message"]');
	assert.ok(learners.length > 0 && learners.length <= 14, `mounted learner rows: ${learners.length}`);
	assert.ok(column.querySelector("#message-reply-149"));
	assert.ok(!column.querySelector("#message-reply-0"));
});
