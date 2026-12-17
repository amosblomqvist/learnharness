import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildPluginSideChatOpenArgs, sideThreadReducer as reduce, type SideThreadState } from "../components/use-side-thread.ts";
import { SIDE_QUESTION_MAX_CHARS, SIDE_QUOTE_MAX_CHARS, type LhMessage, type SideChatThread } from "../src/core/index.ts";

const anchor = { kind: "composer" as const };
const thread: SideChatThread = { id: "side_lesson", anchor: { messageId: "lesson", partId: "lesson-t0", blockIndex: 0, blockText: "Explanation" },
	open: true, createdAt: "2026-11-05T00:00:00Z", messages: [{ id: "ask", role: "user", text: "Why?", at: "2026-11-05T00:00:01Z" }] };
const open = (): SideThreadState => reduce(null, { type: "open", segmentId: "lesson", anchor, thread })!;

describe("one durable side companion", () => {
	it("opens the existing segment conversation, never a new selection-specific thread", () => {
		const first = open();
		assert.equal(first.threadId, "side_lesson");
		assert.equal(first.messages.length, 1);
		const docked = reduce(first, { type: "mode", mode: "panel" });
		const quoted = reduce(docked, { type: "open", segmentId: "lesson", anchor, passage: { text: "Selected words", sourceMessageId: "lesson" } })!;
		assert.equal(quoted.threadId, first.threadId);
		assert.equal(quoted.mode, "panel");
		assert.equal(quoted.messages, first.messages);
		assert.equal(quoted.pendingPassage?.text, "Selected words");
	});
	it("keeps a newly selected passage through reconnects until that question is accepted", () => {
		const passage = { text: "For the next question", sourceMessageId: "lesson" };
		let state = reduce(open(), { type: "open", segmentId: "lesson", anchor, passage });
		state = reduce(state, { type: "snapshot", thread, answering: true, text: "An earlier answer" });
		state = reduce(state, { type: "text", threadId: thread.id, text: "An earlier answer continues" });
		assert.deepEqual(state?.pendingPassage, passage);
		state = reduce(state, { type: "accepted", threadId: thread.id });
		assert.equal(state?.pendingPassage, undefined);
	});
	it("keeps docking when switching to the current step, with separate histories", () => {
		const docked = reduce(open(), { type: "mode", mode: "panel" });
		const next = reduce(docked, { type: "open", segmentId: "next", anchor })!;
		assert.equal(next.mode, "panel"); assert.equal(next.threadId, "side_next"); assert.deepEqual(next.messages, []);
		assert.equal(docked?.messages, thread.messages);
	});
	it("reopens a closed companion in the last chosen mode", () => {
		const closed = reduce(reduce(open(), { type: "mode", mode: "panel" }), { type: "close" });
		assert.equal(closed, null);
		assert.equal(reduce(closed, { type: "open", segmentId: "lesson", anchor, mode: "panel" })?.mode, "panel");
		assert.equal(reduce(null, { type: "open", segmentId: "lesson", anchor })?.mode, "popover");
	});
	it("uses replacement text snapshots, not appended duplicate deltas", () => {
		let state = reduce(open(), { type: "start", threadId: thread.id });
		state = reduce(state, { type: "text", threadId: thread.id, text: "One" });
		state = reduce(state, { type: "text", threadId: thread.id, text: "One sentence." });
		assert.equal(state?.streamText, "One sentence.");
		assert.equal(state?.answering, true);
	});
	it("never lets a detached stream overwrite the newly opened thread", () => {
		const next = reduce(open(), { type: "open", segmentId: "next", anchor });
		assert.equal(reduce(next, { type: "text", threadId: thread.id, text: "STALE" }), next);
		assert.equal(reduce(next, { type: "done", thread }), next);
		assert.equal(reduce(next, { type: "error", threadId: thread.id, error: "STALE" }), next);
	});
	it("closing only drops the view; reopening still has its durable history", () => {
		assert.equal(reduce(open(), { type: "close" }), null);
		assert.deepEqual(open().messages, thread.messages);
	});
	it("can float again after docking, without discarding the conversation", () => {
		const state = reduce(reduce(open(), { type: "mode", mode: "panel" }), { type: "mode", mode: "popover" });
		assert.deepEqual(state?.messages, thread.messages);
		assert.equal(state?.mode, "popover");
	});
	it("does not let an obsolete cutoff hide new answers in an older thread", () => {
		const updated = { ...thread, contextSnapshot: thread.messages, messages: [...thread.messages, {
			id: "reply", role: "assistant" as const, text: "A late answer.", at: "2026-11-05T00:00:02Z",
		}] };
		const state = reduce(open(), { type: "done", thread: updated })!;
		assert.equal(state.messages.length, 2);
		assert.equal(state.answering, false);
		assert.equal(Object.hasOwn(state, "contextFrozen"), false);
	});
	it("restores exact identity as a fresh dock without a pending selection or previous error", () => {
		let selected = reduce(open(), { type: "open", segmentId: "lesson", anchor, passage: { text: "Unsent", sourceMessageId: "lesson" } });
		selected = reduce(selected, { type: "error", threadId: thread.id, error: "Old error", question: "Old draft" });
		const restored = reduce(selected, { type: "restore", identity: { threadId: thread.id, segmentId: "lesson" }, thread, streamText: "" })!;
		assert.deepEqual(restored, {
			threadId: thread.id, segmentId: "lesson", mode: "panel", anchor, restored: true,
			messages: thread.messages, answering: true, streamText: "",
		});
		assert.equal(reduce(restored, { type: "open", segmentId: "lesson", anchor, thread })?.restored, undefined);
		assert.equal(reduce(restored, { type: "mode", mode: "popover" })?.restored, undefined);
		assert.equal(reduce(restored, { type: "snapshot", thread })?.restored, true, "answer updates do not turn passive restoration into a focus request");
		const mismatched = { ...thread, anchor: { ...thread.anchor, messageId: "next" } };
		assert.equal(reduce(restored, { type: "snapshot", thread: mismatched }), restored);
	});
	it("keeps a failed manually submitted question available rather than silently losing it", () => {
		const failed = reduce(open(), { type: "error", threadId: thread.id, error: "No model", question: "Why?" });
		assert.equal(failed?.failedQuestion, "Why?");
		assert.equal(failed?.answering, false);
		assert.equal(reduce(failed, { type: "start", threadId: thread.id })?.error, undefined);
	});
	it("bumps focusNonce on every explicit open, including re-opening an already-open docked thread", () => {
		const first = open();
		assert.equal(first.focusNonce, 1);
		const docked = reduce(first, { type: "mode", mode: "panel" })!;
		assert.equal(docked.focusNonce, 1);
		const reopened = reduce(docked, { type: "open", segmentId: "lesson", anchor, passage: { text: "Term", sourceMessageId: "lesson" } })!;
		assert.equal(reopened.focusNonce, 2);
		assert.equal(reopened.mode, "panel");
	});
	it("resets answering and streamText on same-thread open only when resetAnswering is requested", () => {
		const started = reduce(reduce(null, { type: "open", segmentId: "fresh", anchor })!, { type: "start", threadId: "side_fresh" })!;
		const streaming = reduce(started, { type: "text", threadId: "side_fresh", text: "Partial answer" })!;
		const preserved = reduce(streaming, { type: "open", segmentId: "fresh", anchor, passage: { text: "Quote", sourceMessageId: "fresh" } })!;
		assert.equal(preserved.answering, true);
		assert.equal(preserved.streamText, "Partial answer");
		assert.equal(preserved.pendingPassage?.text, "Quote");
		const reset = reduce(streaming, { type: "open", segmentId: "fresh", anchor, resetAnswering: true })!;
		assert.equal(reset.answering, false);
		assert.equal(reset.streamText, "");
		assert.equal(reset.focusNonce, streaming.focusNonce! + 1);
	});
	it("prepares plugin side-chat open args with trim-before-clamp quote, blank quote drop, draft clamp, and detached anchor fallback", () => {
		const settled: LhMessage = {
			id: "lesson",
			role: "assistant",
			content: [{ type: "text", text: "ATP powers cellular work." }],
			api: "anthropic-messages",
			provider: "anthropic",
			model: "test",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "stop",
			timestamp: 1,
		};
		assert.equal(buildPluginSideChatOpenArgs([settled], { sourceMessageId: "missing" }), null);
		assert.equal(buildPluginSideChatOpenArgs([settled], { sourceMessageId: "   " }), null);
		assert.equal(buildPluginSideChatOpenArgs([], { quote: "ATP" }), null);

		const trimmed = buildPluginSideChatOpenArgs([settled], {
			quote: `  ${"a".repeat(SIDE_QUOTE_MAX_CHARS)}  `,
			draft: "d".repeat(SIDE_QUESTION_MAX_CHARS + 100),
			anchor: { nodeType: 1, isConnected: false } as unknown as HTMLElement,
		});
		assert.ok(trimmed);
		assert.equal(trimmed.passage?.text, "a".repeat(SIDE_QUOTE_MAX_CHARS));
		assert.equal(trimmed.passage?.sourceMessageId, "lesson");
		assert.equal(trimmed.draft?.length, SIDE_QUESTION_MAX_CHARS);
		assert.deepEqual(trimmed.anchor, { kind: "composer" });

		const blank = buildPluginSideChatOpenArgs([settled], { quote: "  \n\t  " });
		assert.ok(blank);
		assert.equal(blank.passage, undefined);
	});
});
