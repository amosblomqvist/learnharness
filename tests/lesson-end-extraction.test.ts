import assert from "node:assert/strict";
import { it } from "node:test";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { PlanTree } from "../src/core/contracts/plan.ts";
import { lessonFinished } from "../src/server/turn-service.ts";

/**
 * The lesson-end extraction signal: a plan whose every node has been
 * reached by a tagged quiz call, and a last assistant reply that poses no
 * question. The trigger flushes the uncovered remainder under the chunk
 * budget only when this holds.
 */

const tree: PlanTree = {
	nodes: [
		{ id: "a", title: "A" },
		{ id: "b", title: "B" },
	],
	edges: [{ from: "a", to: "b" }],
	version: 1,
} as PlanTree;

let seq = 0;
function teacher(text: string): LhMessage {
	return { id: `m${seq++}`, role: "assistant", content: [{ type: "text", text }] } as unknown as LhMessage;
}
function call(name: string, args: Record<string, unknown> = {}): LhMessage {
	return {
		id: `m${seq++}`,
		role: "assistant",
		content: [{ type: "toolCall", id: `c${seq}`, name, arguments: args }],
	} as unknown as LhMessage;
}
function user(text: string): LhMessage {
	return { id: `m${seq++}`, role: "user", content: text, timestamp: 0 } as unknown as LhMessage;
}

it("is false without a plan", () => {
	assert.equal(lessonFinished({ messages: [teacher("hi")], tree: undefined }), false);
	assert.equal(lessonFinished({ messages: [teacher("hi")], tree: { nodes: [], edges: [], version: 1 } }), false);
});

it("is false while a plan node has not been reached", () => {
	const messages = [call("quiz", { nodeId: "a" }), user("answer"), teacher("Right. Next up is B.")];
	assert.equal(lessonFinished({ messages, tree }), false);
});

it("is false when the last reply poses a quiz on the final node", () => {
	const messages = [call("quiz", { nodeId: "a" }), user("answer"), call("quiz", { nodeId: "b" })];
	assert.equal(lessonFinished({ messages, tree }), false);
});

it("is false when the last reply asks the learner a question", () => {
	const messages = [call("quiz", { nodeId: "a" }), call("quiz", { nodeId: "b" }), user("answer"), call("ask_user_question")];
	assert.equal(lessonFinished({ messages, tree }), false);
});

it("is true once every node was reached and the reply poses no question", () => {
	const messages = [call("quiz", { nodeId: "a" }), user("answer"), call("quiz", { nodeId: "b" }), user("answer"), teacher("That covers the plan. Well done.")];
	assert.equal(lessonFinished({ messages, tree }), true);
});

it("counts explain calls and ignores untagged or unknown nodes", () => {
	const reached = [call("explain", { nodeId: "a" }), call("quiz", { nodeId: "b" }), user("answer"), teacher("Done.")];
	assert.equal(lessonFinished({ messages: reached, tree }), true);
	const unknown = [call("quiz", { nodeId: "a" }), call("quiz", { nodeId: "zzz" }), call("quiz"), user("answer"), teacher("Done.")];
	assert.equal(lessonFinished({ messages: unknown, tree }), false);
});

it("follows a rewritten plan: a node added later must be reached too", () => {
	const rewritten: PlanTree = { ...tree, nodes: [...tree.nodes, { id: "c", title: "C" }], version: 2 } as PlanTree;
	const messages = [call("quiz", { nodeId: "a" }), call("quiz", { nodeId: "b" }), user("answer"), teacher("Done.")];
	assert.equal(lessonFinished({ messages, tree: rewritten }), false);
});
