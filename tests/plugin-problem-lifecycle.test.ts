import test from "node:test";
import assert from "node:assert/strict";
import { Type } from "typebox";
import { SessionModel } from "../components/session-core.ts";
import { copyImmutableData } from "../src/core/immutable-data.ts";
import { projectView } from "../src/core/view.ts";
import { practiceProblemForCall, activeProblemOf, activeProblemOccurrenceOf, modelSolutionForConclude, pendingProblemDismissalOf, needsContinuation, type LhMessage } from "../src/core/native-messages.ts";
import { preparePluginProblemType, pluginProblemForCall } from "../src/core/plugin-problems.ts";

const definition = preparePluginProblemType({ id: "code", label: "Coding problem", contractVersion: 1,
  tool: { toolName: "coding_problem", description: "Pose code" }, problemSchema: Type.Object({ starter: Type.String() }), submissionSchema: Type.String() });
const input = { statement: "Implement f", mode: "composition", modelSolution: "The committed solution", payload: { starter: "function f() {}" } };
const snapshot = { protocolVersion: 1, problemId: "p-one", pluginId: "coding", typeId: "code", label: "Coding problem", contractVersion: 1,
  input, problemSchema: definition.problemSchema, submissionSchema: definition.submissionSchema, requiresSubmissionRefinement: false, requiresProcessing: true };
function pose(id = "call-p", error = false): LhMessage[] {
  return [ { id: "assistant-" + id, role: "assistant", content: [{ type: "toolCall", id, name: "coding_problem", arguments: input }] },
    { id: "result-" + id, role: "toolResult", toolCallId: id, toolName: "coding_problem", content: [{ type: "text", text: "Problem posed" }], isError: error, details: { pluginProblem: snapshot } } ] as unknown as LhMessage[];
}
const conclude = [ { id: "assistant-end", role: "assistant", content: [{ type: "toolCall", id: "call-end", name: "conclude", arguments: { outcome: "solved" } }] },
  { id: "result-end", role: "toolResult", toolCallId: "call-end", toolName: "conclude", content: [], isError: false } ] as unknown as LhMessage[];

test("acknowledged plugin poses share active state, exact occurrence and no-phantom-continuation semantics", () => {
  const messages = pose(), active = activeProblemOf(messages);
  assert.equal(active?.toolCallId, "call-p"); assert.deepEqual(active?.input, input);
  assert.equal(active?.pluginProblem?.problemId, "p-one");
  assert.deepEqual(activeProblemOccurrenceOf(messages), { messageId: "assistant-call-p", contentIndex: 0, toolCallId: "call-p", toolName: "coding_problem" });
  assert.equal(needsContinuation(messages), false);
  assert.equal(activeProblemOf(messages.slice(0,1)), null);
  assert.equal(activeProblemOf(pose("refused", true)), null);
});

test("native conclude closes a plugin problem and reveals its original committed solution", () => {
  const messages = [...pose(), ...conclude];
  assert.equal(activeProblemOf(messages), null);
  assert.equal(modelSolutionForConclude(messages, "call-end"), input.modelSolution);
});

test("a conclude reveal cannot join to a later pose in the same assistant batch", () => {
  const nextInput = { ...input, modelSolution: "Next problem's solution" };
  const batch = [{ id: "batch", role: "assistant", content: [
    { type: "toolCall", id: "call-end", name: "conclude", arguments: { outcome: "solved" } },
    { type: "toolCall", id: "next", name: "coding_problem", arguments: nextInput },
  ] }, conclude[1], { id: "next-ack", role: "toolResult", toolCallId: "next", toolName: "coding_problem", content: [], isError: false,
    details: { pluginProblem: { ...snapshot, problemId: "next-problem", input: nextInput } } }] as unknown as LhMessage[];
  const messages = [...pose(), ...batch];
  assert.equal(modelSolutionForConclude(messages, "call-end"), input.modelSolution);
  assert.equal(activeProblemOf(messages)?.pluginProblem?.problemId, "next-problem");
});

test("plugin poses supersede dismissed-problem markers without depending on a live registry", () => {
  const marker = { id: "dismissed", role: "custom", customType: "problem-dismissed", content: "", details: { problemCallId: "old" }, timestamp: 0 } as LhMessage;
  assert.equal(pendingProblemDismissalOf([marker]), "old");
  assert.equal(pendingProblemDismissalOf([marker, ...pose()]), null);
  assert.equal(activeProblemOf([...pose(), marker]), null);
});

test("pose details cannot bind to another call occurrence or an old repeated call id", () => {
  const messages = pose(), occurrence = { messageId: "assistant-call-p", contentIndex: 0, toolCallId: "call-p", toolName: "coding_problem" };
  assert.ok(pluginProblemForCall(messages, occurrence));
  assert.equal(pluginProblemForCall(messages, { ...occurrence, toolName: "other" }), null);
  const newer = { id: "new-assistant", role: "assistant", content: [{ type: "toolCall", id: "call-p", name: "coding_problem", arguments: input }] } as unknown as LhMessage;
  assert.equal(pluginProblemForCall([...messages, newer], { ...occurrence, messageId: "new-assistant" }), null);
});

test("session history resolves the first assistant owner, not a user or later assistant with the same id", () => {
  const [owner, ack] = pose("first"), [other, otherAck] = pose("other");
  const user = { id: owner!.id, role: "user", content: "Try a problem", timestamp: 0 } as LhMessage;
  const messages = copyImmutableData([user, owner!, ack!, { ...other!, id: owner!.id }, otherAck!]);
  const parts = projectView(messages).flatMap(message => message.parts).filter(part => part.type === "tool-coding_problem");
  assert.deepEqual(parts.map(part => part.pluginProblem?.problemId), ["p-one", undefined]);
  assert.equal(activeProblemOf(messages)?.toolCallId, "first");
  const native = { id: "native", role: "assistant", content: [
    { type: "toolCall", name: "problem", id: "same", arguments: { statement: "first" } },
  ] } as unknown as LhMessage;
  const repeated = { ...native, content: [{ type: "toolCall", name: "problem", id: "same", arguments: { statement: "later" } }] } as LhMessage;
  assert.deepEqual(practiceProblemForCall(copyImmutableData([native, repeated]), {
    messageId: "native", contentIndex: 0, toolCallId: "same", toolName: "problem",
  })?.input, { statement: "first" });
});

test("reusing a settled assistant does not reuse a previous result batch across stream updates", () => {
  const [owner, ack] = pose();
  const model = new SessionModel({ chatId: "fixture", initialMessages: [owner!] });
  const before = model.getState();
  assert.equal(activeProblemOf(before.nativeMessages), null);
  model.applyWireEvent({ type: "message_end", message: ack });
  const posed = model.getState();
  assert.equal(posed.nativeMessages[0], before.nativeMessages[0]);
  assert.equal(posed.messages[0]?.parts.find(part => part.pluginProblem)?.pluginProblem?.problemId, "p-one");
  assert.equal(activeProblemOf(posed.nativeMessages)?.pluginProblem?.problemId, "p-one");
  model.applyWireEvent({ type: "message_end", message: { ...ack, isError: true } });
  const refused = model.getState();
  assert.equal(refused.messages[0]?.parts.some(part => part.pluginProblem), false);
  assert.equal(activeProblemOf(refused.nativeMessages), null);
  assert.equal(activeProblemOf(posed.nativeMessages)?.pluginProblem?.problemId, "p-one");
});

test("shallow-frozen caller history still resolves owners from current data", () => {
  const messages = Object.freeze(pose());
  const occurrence = { messageId: "assistant-call-p", contentIndex: 0, toolCallId: "call-p", toolName: "coding_problem" };
  assert.ok(pluginProblemForCall(messages, occurrence));
  messages[0]!.id = "changed";
  assert.equal(pluginProblemForCall(messages, occurrence), null);
  assert.ok(practiceProblemForCall(messages, { ...occurrence, messageId: "changed" })?.pluginProblem);
});

test("retains live ownership for copied accessors even when the containers are frozen", () => {
  const [owner, ack] = pose();
  let currentId = owner!.id;
  const accessor = { ...owner!, get id() { return currentId; } };
  const messages = copyImmutableData([accessor, ack!]);
  const occurrence = { messageId: currentId, contentIndex: 0, toolCallId: "call-p", toolName: "coding_problem" };
  assert.ok(Object.isFrozen(messages));
  assert.ok(Object.isFrozen(messages[0]));
  assert.ok(pluginProblemForCall(messages, occurrence));
  currentId = "updated-assistant";
  assert.equal(pluginProblemForCall(messages, occurrence), null);
  assert.equal(practiceProblemForCall(messages, { ...occurrence, messageId: currentId })?.pluginProblem?.problemId, "p-one");
});
