import assert from "node:assert/strict";
import { test } from "node:test";
import { isPracticeRevealWheel, practiceFollowsNext } from "../components/practice-pause.ts";
import { newNextMessage, newProblemDismissedMarker, newSelectedPracticeDismissedMarker, newThinkingMessage, newUserMessage, type LhMessage } from "../src/core/native-messages.ts";

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const pose = (id: string, name = "problem"): Extract<LhMessage, { role: "assistant" }> => ({
	id, role: "assistant", provider: "fixture", model: "fixture", api: "openai-completions", stopReason: "toolUse", usage, timestamp: 2,
	content: [{ type: "text", text: "Synthetic exercise." }, { type: "toolCall", id: "p1", name, arguments: { statement: "Synthetic problem" } }],
});
const occurrence = (id: string, name = "problem") => ({ messageId: id, contentIndex: 1, toolCallId: "p1", toolName: name });
const ack: LhMessage = { id: "ack", role: "toolResult", toolCallId: "p1", toolName: "problem", content: [{ type: "text", text: "ok" }], isError: false, timestamp: 3 };

test("explicit host Next, not a reused call id or a later input, marks the new problem", () => {
	const first = pose("first"), next = pose("next");
	const history = [newUserMessage("Practice"), first, ack, newNextMessage(), next, ack];
	assert.equal(practiceFollowsNext(history, occurrence("first")), false);
	assert.equal(practiceFollowsNext(history, occurrence("next")), true);
	assert.equal(practiceFollowsNext(history, occurrence("missing")), false);
	assert.equal(practiceFollowsNext(history, { ...occurrence("next"), contentIndex: 0 }), false);
	assert.equal(practiceFollowsNext(history, occurrence("next", "wrong")), false);
	assert.equal(practiceFollowsNext([...history, newThinkingMessage("p1", "Attempt"), pose("other")], occurrence("other")), false);
	assert.equal(practiceFollowsNext([newNextMessage(), newUserMessage("Another exercise"), next], occurrence("next")), false);
});

test("same arriving occurrence keeps Next provenance through later hints, including plugin practice", () => {
	const next = pose("plugin", "plugin_practice");
	const history = [newNextMessage(), next, newThinkingMessage("p1", "First attempt")];
	assert.equal(practiceFollowsNext(history, occurrence("plugin", "plugin_practice")), true);
});


test("a successful former pose or an explicit dismissal spends Next; a rejected call does not", () => {
	const first = pose("first"), next = pose("next");
	const history = [newNextMessage(), first];
	assert.equal(practiceFollowsNext([...history, ack, next], occurrence("next")), false);
	assert.equal(practiceFollowsNext([...history, { ...ack, isError: true }, next], occurrence("next")), true);
	const steer: LhMessage = { id: "steer", role: "custom", customType: "subagent-steer", content: "Synthetic background continuation.", display: true, details: {}, timestamp: 3 };
	assert.equal(practiceFollowsNext([...history, newProblemDismissedMarker("p1"), steer, next], occurrence("next")), false);
	assert.equal(practiceFollowsNext([...history, newSelectedPracticeDismissedMarker("problem", occurrence("first")), steer, next], occurrence("next")), false);
	const pluginAck = { ...ack, toolName: "plugin_practice", details: { pluginProblem: {
		protocolVersion: 1, problemId: "plugin-first", pluginId: "fixture", typeId: "exercise", label: "Exercise", contractVersion: 1,
		input: { statement: "Synthetic exercise", mode: "composition", payload: {}, modelSolution: "Example." }, problemSchema: { type: "object" }, submissionSchema: { type: "string" },
		requiresSubmissionRefinement: false, requiresProcessing: false,
	} } };
	assert.equal(practiceFollowsNext([newNextMessage(), pose("prior-plugin", "plugin_practice"), pluginAck, steer, next], occurrence("next")), false);
});

test("only a downward vertical wheel can intentionally reveal Next", () => {
	const event = { deltaY: 10, deltaX: 0, ctrlKey: false, shiftKey: false };
	assert.equal(isPracticeRevealWheel(event), true);
	assert.equal(isPracticeRevealWheel({ ...event, deltaX: 2 }), true);
	assert.equal(isPracticeRevealWheel({ ...event, deltaY: -10 }), false);
	assert.equal(isPracticeRevealWheel({ ...event, deltaY: 0, deltaX: 10 }), false);
	assert.equal(isPracticeRevealWheel({ ...event, deltaX: 20 }), false);
	assert.equal(isPracticeRevealWheel({ ...event, ctrlKey: true }), false);
	assert.equal(isPracticeRevealWheel({ ...event, shiftKey: true }), false);
});
