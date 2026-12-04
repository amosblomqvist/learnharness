/**
 * The transcript joins adjacent text pieces of one assistant message into ONE Markdown block, and
 * across a mid-output model fallback it joins the text before the seam with the text after it, with
 * the fallback model's thinking shown above. Display only: stored content, coverage fingerprints and
 * what is echoed to the provider never change.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { messageFingerprint, teacherProseBlocks } from "../src/core/coverage.ts";
import { toLlmMessages, type LhMessage } from "../src/core/native-messages.ts";
import { firstSourceTextParts, textPartMessageId } from "../src/core/session-navigation.ts";
import { projectView, type LiveTurnState } from "../src/core/view.ts";

function teacher(id: string, content: unknown[], extra: Record<string, unknown> = {}): LhMessage {
	return { id, role: "assistant", content, stopReason: "stop", timestamp: 0, provider: "anthropic", model: "claude-fable-5-2", ...extra } as LhMessage;
}
const text = (value: string) => ({ type: "text", text: value });
const thinking = (value: string) => ({ type: "thinking", thinking: value, thinkingSignature: "sig" });
const partsOf = (message: LhMessage, live?: LiveTurnState) => projectView([message], live)[0]!.parts.filter((part) => part.type !== "step-start");
const kinds = (message: LhMessage, live?: LiveTurnState) => partsOf(message, live).map((part) => [part.type, part.text]);

describe("projectView joins adjacent text blocks", () => {
	it("two adjacent text blocks become one text part, concatenated with no separator", () => {
		const message = teacher("m1", [text("The two resistors are in "), text("series, so they add.")]);
		assert.deepEqual(kinds(message), [["text", "The two resistors are in series, so they add."]]);
		assert.equal(partsOf(message)[0]!.id, "m1-t0");
		// The stored blocks stay separate.
		assert.equal((message as { content: unknown[] }).content.length, 2);
	});

	it("a fence or $$ block cut by the seam is whole again in the joined part", () => {
		const message = teacher("m1", [text("Here is the loop:\n\n```python\nfor i in range(3):\n"), text("    print(i)\n```\n\nThen $$x = "), text("1$$.")]);
		assert.deepEqual(kinds(message), [["text", "Here is the loop:\n\n```python\nfor i in range(3):\n    print(i)\n```\n\nThen $$x = 1$$."]]);
	});

	it("a tool call or a send_to_user call between two text blocks keeps them apart", () => {
		const tool = teacher("m1", [text("Before."), { type: "toolCall", id: "c1", name: "read", arguments: {} }, text("After.")]);
		assert.deepEqual(kinds(tool), [["text", "Before."], ["tool-read", undefined], ["text", "After."]]);
		assert.deepEqual(partsOf(tool).filter((part) => part.type === "text").map((part) => part.id), ["m1-t0", "m1-t1"]);
		// Text after a delivered send_to_user (before the learner speaks) is a
		// recap: it folds into thinking instead of joining or showing as prose.
		const sent = teacher("m1", [
			text("Before."),
			{ type: "toolCall", id: "c1", name: "send_to_user", arguments: { message: "Aside." } },
			text("After."),
		]);
		assert.deepEqual(kinds(sent), [["reasoning", "After."], ["text", "Before."], ["text", "Aside."]]);
		assert.deepEqual(partsOf(sent).filter((part) => part.type === "text").map((part) => part.id), ["m1-t0", "m1-t1"]);
	});

	it("thinking between text blocks WITHOUT a recorded seam keeps them apart (ordinary interleaved thinking)", () => {
		const message = teacher("m1", [text("One."), thinking("hm"), text("Two.")]);
		assert.deepEqual(kinds(message), [["reasoning", "hm"], ["text", "One."], ["text", "Two."]]);
	});

	it("the streaming partial joins too, as each block arrives", () => {
		const live: LiveTurnState = { executions: new Map(), inFlight: true, streamingIds: new Set(["m1"]) };
		assert.deepEqual(kinds(teacher("m1", [text("The two resistors are in "), text("")]), live), [["text", "The two resistors are in "]]);
		assert.deepEqual(kinds(teacher("m1", [text("The two resistors are in "), text("ser")]), live), [["text", "The two resistors are in ser"]]);
	});
});

describe("projectView text join edge cases", () => {
	it("blocks carrying citation or signature metadata join as the plain concatenation", () => {
		const cited = { type: "text", text: "Ohm's law ", textSignature: "sig", citations: [{ type: "char_location", cited_text: "V=IR" }] };
		const message = teacher("m1", [cited, text("says V = IR."), { ...cited, text: " See above." }]);
		const parts = partsOf(message);
		assert.deepEqual(parts.map((part) => [part.type, part.text, part.state]), [["text", "Ohm's law says V = IR. See above.", "done"]]);
	});

	it("a malformed stored seam value reads as no seam instead of throwing", () => {
		for (const bad of [1, "x", { a: 1 }, [null, "2"]]) {
			const message = teacher("m1", [text("A "), thinking("t"), text("B")], { lhSeams: bad });
			assert.deepEqual(kinds(message), [["reasoning", "t"], ["text", "A "], ["text", "B"]]);
		}
	});
});

describe("projectView across a mid-output model fallback seam", () => {
	it("text, the fallback model's thinking, then text: one text part, the thinking shown above it", () => {
		const message = teacher("m1", [text("The two resistors are in "), thinking("opus reasoning"), text("series.")], { lhSeams: [1] });
		assert.deepEqual(kinds(message), [["reasoning", "opus reasoning"], ["text", "The two resistors are in series."]]);
	});

	it("several thinking blocks (redacted too) between the texts all show above the joined text", () => {
		const message = teacher("m1", [text("A "), thinking("one"), { type: "thinking", thinking: "[Reasoning redacted]", thinkingSignature: "x", redacted: true }, text("B")], { lhSeams: [1] });
		assert.deepEqual(kinds(message), [["reasoning", "one"], ["reasoning", "[Reasoning redacted]"], ["text", "A B"]]);
	});

	it("works on the streaming partial: the thinking appears while the continuation has not started, and the text joins once it does", () => {
		const live: LiveTurnState = { executions: new Map(), inFlight: true, streamingIds: new Set(["m1"]) };
		assert.deepEqual(kinds(teacher("m1", [text("The two resistors are in "), thinking("opus reasoning")], { lhSeams: [1] }), live), [["reasoning", "opus reasoning"], ["text", "The two resistors are in "]]);
		assert.deepEqual(kinds(teacher("m1", [text("The two resistors are in "), thinking("opus reasoning"), text("se")], { lhSeams: [1] }), live), [["reasoning", "opus reasoning"], ["text", "The two resistors are in se"]]);
	});

	it("a seam does not join across a tool call, nor text that is not separated only by thinking", () => {
		const call = { type: "toolCall", id: "c1", name: "quiz", arguments: {} };
		assert.deepEqual(kinds(teacher("m1", [text("A "), call, text("B")], { lhSeams: [1] })).filter(([type]) => type === "text"), [["text", "A "], ["text", "B"]]);
		assert.deepEqual(kinds(teacher("m1", [text("A "), thinking("t"), call, text("B")], { lhSeams: [1] })).filter(([type]) => type === "text"), [["text", "A "], ["text", "B"]]);
	});

	it("a seam before any text, or a stale seam past the content, changes nothing", () => {
		assert.deepEqual(kinds(teacher("m1", [thinking("t"), text("Answer.")], { lhSeams: [0] })), [["reasoning", "t"], ["text", "Answer."]]);
		assert.deepEqual(kinds(teacher("m1", [text("A"), thinking("t")], { lhSeams: [5] })), [["reasoning", "t"], ["text", "A"]]);
	});

	it("a two-hop chain joins across both seams", () => {
		const message = teacher("m1", [text("One "), thinking("a"), text("two "), thinking("b"), text("three.")], { lhSeams: [1, 3] });
		assert.deepEqual(kinds(message), [["reasoning", "a"], ["reasoning", "b"], ["text", "One two three."]]);
	});
});

describe("everything keyed on text part ids keeps working", () => {
	it("a joined part keeps the first block's id: the source-passage anchor and message id resolve as before", () => {
		const view = projectView([
			teacher("m1", [text("First "), thinking("t"), text("second.")], { lhSeams: [1] }),
			teacher("m2", [text("Next message.")]),
		]);
		assert.equal(view.length, 1);
		assert.deepEqual([...firstSourceTextParts(view)], [["m1", "m1-t0"], ["m2", "m2-t0"]]);
		const joined = view[0]!.parts.find((part) => part.type === "text")!;
		assert.equal(textPartMessageId(joined.id), "m1");
	});

	it("later parts renumber densely, so ids stay <message>-t<n>", () => {
		// An ordinary tool call between the runs (text after a send_to_user would be a recap, folded into thinking).
		const message = teacher("m1", [text("a"), text("b"), { type: "toolCall", id: "c1", name: "read", arguments: {} }, text("d"), text("e")]);
		assert.deepEqual(partsOf(message).filter((part) => part.type === "text").map((part) => [part.id, part.text]), [["m1-t0", "ab"], ["m1-t1", "de"]]);
	});

	it("coverage reads the stored blocks: fingerprints and prose blocks do not change with the seam or the join", () => {
		const content = [text("The two resistors are in "), thinking("opus reasoning"), text("series.")];
		const plain = teacher("m1", content);
		const seamed = teacher("m1", content, { lhSeams: [1] });
		assert.equal(messageFingerprint(seamed), messageFingerprint(plain));
		assert.deepEqual(teacherProseBlocks([seamed]), ["The two resistors are in", "series."]);
	});

	it("the seam is never sent to a provider: toLlmMessages strips it and keeps the stored blocks separate", () => {
		const seamed = teacher("m1", [text("A "), thinking("t"), text("B")], { lhSeams: [1] });
		const [echoed] = toLlmMessages([{ id: "u", role: "user", content: "q", timestamp: 1 } as LhMessage, seamed]).filter((message) => message.role === "assistant");
		assert.equal("lhSeams" in echoed!, false);
		assert.deepEqual((echoed as { content: unknown[] }).content, [text("A "), thinking("t"), text("B")]);
	});
});
