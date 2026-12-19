import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { transcriptActionAnchor } from "../components/transcript-entry-actions.tsx";
import { sideEntryAnchor, sideThreadReducer as reduce, type SideThreadState } from "../components/use-side-thread.ts";
import type { SideChatThread } from "../src/core/contracts/chat.ts";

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
});

it("resolves a replaced entry only in the transcript that opened the side question", () => {
	const { document } = parseHTML('<html><body><main data-session-find-root><button data-side-segment-id="same"></button></main><main data-session-find-root><button data-side-segment-id="same"></button></main></body></html>');
	const [other, button] = [...document.querySelectorAll("button")];
	const anchor = sideEntryAnchor(button!);
	assert.equal(anchor.element, button);
	const next = button!.cloneNode(true) as HTMLButtonElement;
	button!.replaceWith(next);
	assert.equal(anchor.element, next);
	next.remove();
	assert.ok(other!.isConnected);
	assert.equal(anchor.element, null, "never substitutes the same segment in a retained page");
});

it("cannot follow a still-connected button reused for another segment or moved to another transcript", () => {
	const { document } = parseHTML('<html><body><main data-session-find-root><button data-side-segment-id="A"></button></main><main data-session-find-root></main></body></html>');
	const [source, other] = [...document.querySelectorAll("main")];
	const button = source!.querySelector("button")!;
	const anchor = sideEntryAnchor(button);
	const replacement = button.cloneNode() as HTMLButtonElement;
	source!.append(replacement);
	button.dataset.sideSegmentId = "B";
	assert.equal(anchor.element, replacement);
	other!.append(replacement);
	assert.equal(anchor.element, null);
	button.dataset.sideSegmentId = "A";
	assert.equal(anchor.element, button, "recovers if A appears again in its original transcript");
	source!.remove();
	assert.equal(anchor.element, null, "a removed transcript is no longer an anchor");
});

it("uses the currently visible rail trigger after a streamed button is replaced or overflow changes", () => {
	const { document } = parseHTML('<main data-session-find-root><div class="lh-transcript-action-rail"><button data-side-segment-id="A"></button><button data-transcript-action-trigger></button></div></main>');
	const button = document.querySelector<HTMLButtonElement>("[data-side-segment-id]")!;
	const trigger = document.querySelector<HTMLButtonElement>("[data-transcript-action-trigger]")!;
	const anchor = sideEntryAnchor(button, transcriptActionAnchor);
	assert.equal(anchor.element, trigger);
	const replacement = button.cloneNode(true) as HTMLButtonElement;
	button.replaceWith(replacement);
	assert.equal(anchor.element, trigger);
	trigger.remove();
	assert.equal(anchor.element, replacement);
});
