import assert from "node:assert/strict";
import { it } from "node:test";
import { acceptedPoseKeys, observedPose, parsePoseResponse } from "../src/poses.ts";
const call = (id = "p", name = "problem") => ({ role: "assistant", id: `m-${id}`, content: [{ type: "toolCall", id, name, arguments: { modelSolution: "Never read this" } }] });
const ack = (id = "p", name = "problem", extra = {}) => ({ role: "toolResult", toolCallId: id, toolName: name, ...extra });
it("identifies an acknowledged pose by its tool call id, whether its message id is local or saved", () => {
  for (const id of ["c_live", "msg_saved"]) assert.deepEqual(acceptedPoseKeys([{ ...call(), id }, ack()]), ["p"]);
});
it("tells apart poses whose tool call id saved history reuses", () => {
  const keys = acceptedPoseKeys([{ ...call(), id: "m1" }, ack(), { ...call(), id: "m2" }, ack()]);
  assert.equal(new Set(keys).size, 2);
  const occurrence = (messageId: string) => ({ messageId, contentIndex: 0, toolCallId: "p", toolName: "problem" });
  assert.equal(observedPose(new Set(keys), occurrence("m2")), true);
  assert.equal(observedPose(new Set(keys), occurrence("m3")), false);
});
it("ignores errored, dangling, mismatched, and pre-call acknowledgments", () => {
  for (const history of [[call()], [call(), ack("p", "problem", { isError: true })], [call(), ack("x")], [ack(), call()], [call(), ack("p", "other")]])
    assert.deepEqual(acceptedPoseKeys(history), []);
});
it("recognizes custom poses only through host acknowledgment metadata", () => {
  const details = { pluginProblem: { protocolVersion: 1, problemId: "p", pluginId: "custom", typeId: "code" } };
  assert.equal(acceptedPoseKeys([call("p", "code_problem"), ack("p", "code_problem", { details })]).length, 1);
  assert.deepEqual(acceptedPoseKeys([call("p", "code_problem"), ack("p", "code_problem")]), []);
});
it("recognizes a selected pose only through a marker that matches its own call", () => {
  const occurrence = { messageId: "m-p", contentIndex: 0, toolCallId: "p", toolName: "code_problem" };
  const snapshot = { protocolVersion: 2, problemId: "p", pluginId: "custom", typeId: "code" };
  const poses = (extra: object) => acceptedPoseKeys([call("p", "code_problem"), ack("p", "code_problem", extra)]);
  assert.deepEqual(poses({ lhPracticePose: { occurrence, snapshot } }), ["p"]);
  for (const other of [{ messageId: "m-other" }, { contentIndex: 1 }, { toolCallId: "x" }, { toolName: "other_problem" }])
    assert.deepEqual(poses({ lhPracticePose: { occurrence: { ...occurrence, ...other }, snapshot } }), []);
  assert.deepEqual(poses({ isError: true, lhPracticePose: { occurrence, snapshot } }), []);
  assert.deepEqual(poses({ details: { pluginProblem: snapshot } }), [], "a selected snapshot without its marker is not accepted");
  assert.deepEqual(acceptedPoseKeys([ack("p", "code_problem", { lhPracticePose: { occurrence, snapshot } }), call("p", "code_problem")]), []);
});
it("conclusion, dismissal and model prose do not erase accepted-pose identity", () => {
  const original = [call(), ack()];
  const later = [...original, call("c", "conclude"), ack("c", "conclude"), { role: "custom", customType: "problem-dismissed" },
    { role: "assistant", id: "later", content: [{ type: "text", text: "New problem!" }] }];
  assert.deepEqual(acceptedPoseKeys(later), acceptedPoseKeys(original));
});
it("orders multiple accepted native/custom poses by their source occurrences", () => {
  assert.equal(acceptedPoseKeys([call("a"), ack("a"), call("b"), ack("b")]).length, 2);
});
it("does not inspect model solutions, custom input, or tool text", () => {
  const args = Object.defineProperty({}, "modelSolution", { get() { assert.fail("read committed solution"); } });
  const message = call(); message.content[0]!.arguments = args as { modelSolution: string };
  assert.equal(acceptedPoseKeys([message, ack()]).length, 1);
});
it("validates lifecycle operation responses against the original session", () => {
  assert.deepEqual(parsePoseResponse({ sessionId: "a", poses: ["x"] }, "a"), ["x"]);
  for (const value of [null, {}, { sessionId: "b", poses: [] }, { sessionId: "a", poses: [0] }]) assert.throws(() => parsePoseResponse(value, "a"));
});
