import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	anchorIdFromHash, firstSourceTextParts, firstTeachingStepByNode, messageAnchorId, messageIdFromHash,
	propositionSessionHref, sessionHref, sourceTextJumpId, textPartMessageId, toolCallAnchorId,
} from "../src/core/session-navigation.ts";
import { projectView } from "../src/core/view.ts";
import { newAnswerResult, type LhMessage } from "../src/core/native-messages.ts";

function teacher(id: string, content: unknown[]): LhMessage {
	return { id, role: "assistant", content, stopReason: "stop", timestamp: 0, provider: "openrouter", model: "test" } as LhMessage;
}

describe("proposition source-session links (owner, 2026-10-13)", () => {
	it("chooses the first recorded non-empty anchor for that source", () => {
		const node = { provenance: [
			{ chatId: "other", messageId: "unrelated" },
			{ chatId: "chat_a", messageId: "" },
			{ chatId: "chat_a", messageId: "msg_first" },
			{ chatId: "chat_a", messageId: "msg_latest" },
		] };
		assert.equal(propositionSessionHref(node, "chat_a"), "/chat/chat_a#message-msg_first");
		assert.equal(propositionSessionHref(node, "other"), "/chat/other#message-unrelated");
	});

	it("legacy chat-only/missing provenance remains an ordinary session link", () => {
		assert.equal(propositionSessionHref({ provenance: [{ chatId: "c", messageId: "" }] }, "c"), "/chat/c");
		assert.equal(propositionSessionHref({ provenance: [] }, "c"), "/chat/c");
	});

	it("encodes path/hash values and round-trips the actual message ID", () => {
		const node = { provenance: [{ chatId: "chat /a", messageId: "msg /%#a" }] };
		const href = propositionSessionHref(node, "chat /a");
		assert.equal(href, "/chat/chat%20%2Fa#message-msg%20%2F%25%23a");
		assert.equal(messageIdFromHash(href.slice(href.indexOf("#"))), "msg /%#a");
	});

	it("recognizes only non-empty, well-formed message hashes", () => {
		assert.equal(messageAnchorId("msg_a"), "message-msg_a");
		assert.equal(messageIdFromHash("#message-msg_a"), "msg_a");
		for (const hash of ["", "#", "#message-", "#other-msg_a", "#message-%ZZ"]) {
			assert.equal(messageIdFromHash(hash), null, hash);
		}
	});
});

describe("inline Plan jumps", () => {
	const prose = (text: string) => ({ type: "text", text });
	const quiz = (type: "predict" | "check" | undefined, nodeId = "orbit") => ({ type: "toolCall", name: "quiz", id: `quiz_${nodeId}_${type}`,
		arguments: { type, nodeId, question: "What stays fixed?", options: [{ label: "The sum" }, { label: "Each distance" }],
			correctAnswer: "The sum", explanation: "The distances trade off." },
	});
	const prediction = quiz("predict");
	const answer = newAnswerResult(prediction.id, "quiz", {
		kind: "quiz", questionType: "predict", questionText: "What stays fixed?", dontKnow: true, answers: [], answeredAt: "2026-01-01T00:00:00Z",
	});

	it("jumps after a prediction and its answer, not to the preamble", () => {
		const view = projectView([
			teacher("prediction", [prose("Take a guess before we begin."), prediction]),
			answer,
			teacher("teaching", [prose("The distances trade off.")]),
			teacher("check", [prose("An example follows."), quiz("check")]),
		]);
		assert.equal(firstTeachingStepByNode(view).get("orbit"), "teaching", "the first resolved passage wins");
	});

	it("does not fall back to a prediction preamble or cross another exchange or assessment", () => {
		const open = teacher("prediction", [prose("Take a guess."), prediction]);
		const later = teacher("later", [prose("A different topic.")]);
		const newTurn: LhMessage = { id: "user_a", role: "user", content: "Can we switch topics?", timestamp: 1 };
		const otherCheck = teacher("other-check", [quiz("check", "other")]);
		for (const transcript of [[open], [open, answer, newTurn, later], [open, answer, otherCheck, later]]) {
			assert.equal(firstTeachingStepByNode(projectView(transcript)).has("orbit"), false);
		}
		const resumed = teacher("resumed", [prose("Back to the distances."), quiz("check")]);
		assert.equal(firstTeachingStepByNode(projectView([open, answer, newTurn, resumed])).get("orbit"), "resumed");
	});

	it("jumps to the actual prose just before a check in the same native message", () => {
		const view = projectView([teacher("mixed", [prose("A preamble."), prose("Only the sum stays fixed."), quiz("check")])]);
		const first = firstSourceTextParts(view);
		const text = view[0]!.parts.filter(part => part.type === "text");
		assert.equal(sourceTextJumpId(text[0]!, first), "mixed", "graph provenance still lands on the original first prose");
		const target = sourceTextJumpId(text[1]!, first);
		assert.equal(target, "plan:mixed-t1");
		assert.equal(firstTeachingStepByNode(view).get("orbit"), target);
	});

	it("jumps to the tutor prose before a separate check-only message", () => {
		const view = projectView([
			teacher("teaching", [prose("Only the sum stays fixed.")]),
			teacher("check", [prose(" "), quiz("check")]),
		]);
		assert.equal(firstTeachingStepByNode(view).get("orbit"), "teaching");
	});

	it("uses a legacy role-less pose only when no role-aware passage resolves", () => {
		const legacy = teacher("old", [prose("Old teaching."), quiz(undefined)]);
		const newer = teacher("new", [prose("New teaching."), quiz("check")]);
		assert.equal(firstTeachingStepByNode(projectView([legacy])).get("orbit"), "old");
		assert.equal(firstTeachingStepByNode(projectView([legacy, newer])).get("orbit"), "new");
	});
});

describe("tool-call session links", () => {
	it("links to a session, or to one tool call in it", () => {
		assert.equal(sessionHref("chat_a"), "/chat/chat_a");
		assert.equal(sessionHref("chat_a", ""), "/chat/chat_a");
		assert.equal(sessionHref("chat /a", "call /%#a"), "/chat/chat%20%2Fa#tool-call%20%2F%25%23a");
	});

	it("resolves message and tool-call hashes to their DOM anchors", () => {
		assert.equal(toolCallAnchorId("call_a"), "tool-call_a");
		assert.equal(anchorIdFromHash("#message-msg_a"), "message-msg_a");
		assert.equal(anchorIdFromHash("#tool-call_a"), "tool-call_a");
		const href = sessionHref("c", "call /%#a");
		assert.equal(anchorIdFromHash(href.slice(href.indexOf("#"))), toolCallAnchorId("call /%#a"));
		for (const hash of ["", "#", "#tool-", "#message-", "#other-call_a", "#tool-%ZZ"]) {
			assert.equal(anchorIdFromHash(hash), null, hash);
		}
	});
});

describe("native message anchors survive assistant grouping", () => {
	it("anchors each native teacher message, not only the group's first ID", () => {
		const messages = [
			teacher("msg_a", [{ type: "text", text: "First passage." }]),
			teacher("msg_b", [{ type: "thinking", thinking: "Noise" }, { type: "text", text: "Second passage." }]),
			teacher("msg_c", [{ type: "text", text: "Third passage." }]),
		];
		const view = projectView(messages);
		assert.equal(view.length, 1, "three native messages form one assistant group");
		assert.deepEqual([...firstSourceTextParts(view)], [
			["msg_a", "msg_a-t0"], ["msg_b", "msg_b-t0"], ["msg_c", "msg_c-t0"],
		]);
	});

	it("empty prose and tools do not steal the first non-empty prose anchor", () => {
		const view = projectView([teacher("msg_a", [
			{ type: "text", text: " \n " },
			{ type: "toolCall", id: "tool_a", name: "probe", arguments: {} },
			{ type: "text", text: "Actual source passage." },
			{ type: "text", text: "Later prose from the same message." },
		])]);
		assert.deepEqual([...firstSourceTextParts(view)], [["msg_a", "msg_a-t1"]]);
	});

	it("learner text and teacher messages without prose acquire no source anchor", () => {
		const view = projectView([
			{ id: "user_a", role: "user", content: "Learner text", timestamp: 1 } as LhMessage,
			teacher("msg_a", [{ type: "thinking", thinking: "Private reasoning" }]),
			teacher("msg_b", [{ type: "text", text: "\n\t" }]),
		]);
		assert.equal(firstSourceTextParts(view).size, 0);
	});

	it("reads the suffix only, preserving IDs containing hyphens or -t themselves", () => {
		assert.equal(textPartMessageId("msg_a-t12"), "msg_a");
		assert.equal(textPartMessageId("msg-a-t4-t12"), "msg-a-t4");
		for (const id of [undefined, "", "-t0", "msg_a-r0", "msg_a-twat"]) assert.equal(textPartMessageId(id), null);
	});
});
