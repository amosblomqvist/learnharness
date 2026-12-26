import assert from "node:assert/strict";
import { test } from "node:test";
import type { CoverageEntry } from "../src/core/contracts/graph.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { captureRecordTranscript, fingerprintRecordMessage, planRecordExtraction, type RecordTranscript } from "../src/core/record-extraction-plan.ts";

type Assistant = Extract<LhMessage, { role: "assistant" }>;
type Result = Extract<LhMessage, { role: "toolResult" }>;
const when = "2026-01-02T00:00:00.000Z";
const chat = "lesson";
const user = (id: string, content = id): LhMessage => ({ id, role: "user", timestamp: 100, content });
const assistant = (id: string, content: Assistant["content"]): Assistant => ({
	id, role: "assistant", timestamp: 100, api: "openai-completions", provider: "openai", model: "test", stopReason: "toolUse", content,
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
});
const call = (id: string, name = "quiz") => ({ type: "toolCall" as const, id, name, arguments: { word: "bird" } });
const result = (id: string, toolCallId: string, toolName = "quiz"): Result => ({
	id, role: "toolResult", timestamp: 110, toolCallId, toolName, content: [{ type: "text", text: "same result text" }], isError: false, details: { score: 1 },
});
const cover = ({ slots }: RecordTranscript, indexes: readonly number[], chatId = chat): CoverageEntry[] => indexes.map(index => ({
	chatId, fp: slots[index]!.fingerprint, tokens: slots[index]!.tokens, foldedAt: when,
}));
const membership = (plan: ReturnType<typeof planRecordExtraction>) => plan.batches.map(batch => batch.context.batchMessageIndexes);

test("one immutable raw snapshot supplies context, but only uncovered members are delivered and budgeted", () => {
	const args = { parts: [{ word: "bird" }] };
	const messages = [user("u"), assistant("a", [{ ...call("c"), arguments: args }]), result("r", "c"), user("tail")];
	const snapshot = captureRecordTranscript(messages);
	const before = structuredClone(messages);
	args.parts[0]!.word = "changed";
	messages.push(user("appended"));
	assert.deepEqual(snapshot.messages, before);
	assert.ok(Object.isFrozen(snapshot.messages));
	const frozen = snapshot.messages[1] as Assistant;
	const block = frozen.content[0];
	assert.equal(block?.type, "toolCall");
	if (block?.type !== "toolCall") assert.fail("lost raw call");
	assert.ok(Object.isFrozen(block.arguments.parts));
	assert.throws(() => { (block.arguments.parts as typeof args.parts)[0]!.word = "forbidden"; }, TypeError);
	const budget = snapshot.slots[2]!.tokens + snapshot.slots[3]!.tokens;
	const plan = planRecordExtraction(snapshot, [...cover(snapshot, [0, 1]), ...cover(snapshot, [2], "other-chat")], chat, budget);
	assert.equal(plan.coveredCount, 2);
	assert.equal(plan.coveredTokens, snapshot.slots[0]!.tokens + snapshot.slots[1]!.tokens);
	assert.equal(plan.uncoveredTokens, budget);
	assert.equal(plan.uncoveredCount, 2);
	assert.deepEqual(membership(plan), [[2, 3]], "covered context never counts toward the budget");
	const batch = plan.batches[0]!;
	assert.equal(batch.context.messages, snapshot.messages);
	assert.equal(batch.messages[0], snapshot.messages[2]);
	assert.deepEqual(batch.context.batchMessageFingerprints, cover(snapshot, [2, 3]).map(row => row.fp));
	assert.throws(() => (batch.context.batchMessageIndexes as number[]).push(0), TypeError);
	assert.deepEqual(membership(planRecordExtraction(snapshot, cover(snapshot, [0, 1, 2, 3]), chat, 1)), []);
});

test("semantic revisions include real saved evidence, not provider bookkeeping or JSON key order", () => {
	const original = assistant("call", [{ ...call("reused"), arguments: { z: [{ z: 1, a: 2 }], a: "x" }, thoughtSignature: "original opaque signature" }]);
	const other = { ...original, model: "another", responseId: "response", durationMs: 120, cliContextWindow: 44,
		usage: { ...original.usage, input: 999 }, content: [{ ...call("reused"), arguments: { a: "x", z: [{ a: 2, z: 1 }] }, thoughtSignature: "new opaque signature" }] };
	assert.equal(fingerprintRecordMessage(original), fingerprintRecordMessage(other));
	assert.deepEqual(captureRecordTranscript([other]).messages, [other], "projection does not replace delivered raw data");
	const annotated: Assistant = { ...original, lhQuestions: { 0: { protocolVersion: 1, pluginId: "fixture", typeId: "quiz", label: "Prompt", variant: "teach" } } };
	assert.notEqual(fingerprintRecordMessage(original), fingerprintRecordMessage(annotated));
	const error = { ...original, stopReason: "error" as const, errorMessage: "first failure" };
	assert.notEqual(fingerprintRecordMessage(error), fingerprintRecordMessage({ ...error, errorMessage: "another failure" }));
	const r = result("answer", "reused");
	const bound = { ...r, lhQuestionOccurrence: { messageId: original.id, contentIndex: 0, toolCallId: "reused", toolName: "quiz" } };
	const variants: LhMessage[] = [
		{ ...r, details: { score: 2 } }, { ...r, isError: true }, { ...r, toolName: "probe" }, { ...r, toolCallId: "other" },
		{ ...r, id: "another" }, { ...r, timestamp: 111 }, bound,
	];
	for (const variant of variants) assert.notEqual(fingerprintRecordMessage(r), fingerprintRecordMessage(variant));
	assert.notEqual(fingerprintRecordMessage(bound), fingerprintRecordMessage({ ...bound, lhQuestionOccurrence: { ...bound.lhQuestionOccurrence, contentIndex: 1 } }));
	const nested = (status: "ok" | "error", durationMs: number): Result => ({ ...r, nestedCalls: { complete: true, calls: [{ id: "nested", name: "tool", status, durationMs }] } });
	assert.equal(fingerprintRecordMessage(nested("ok", 1)), fingerprintRecordMessage(nested("ok", 9)));
	assert.notEqual(fingerprintRecordMessage(nested("ok", 1)), fingerprintRecordMessage(nested("error", 1)));
	const marker: LhMessage = { id: "m", role: "custom", customType: "practice-thinking", timestamp: 120, content: "", details: { text: "first" }, display: false };
	assert.notEqual(fingerprintRecordMessage(marker), fingerprintRecordMessage({ ...marker, details: { text: "second" } }));
	assert.notEqual(fingerprintRecordMessage(marker), fingerprintRecordMessage({ ...marker, customType: "practice-next" }));
	// Evidence changes still reopen coverage when the input token estimate is unchanged.
	const before = captureRecordTranscript([r]), after = captureRecordTranscript([{ ...r, details: { score: 2 } }]);
	assert.equal(before.slots[0]!.tokens, after.slots[0]!.tokens);
	assert.deepEqual(membership(planRecordExtraction(after, cover(before, [0]), chat, 1)), [[0]]);
});

test("practice target identity revises only its saved result, with unstamped bytes unchanged", () => {
	const owner = assistant("owner", [call("pose", "problem")]);
	const ack = result("ack", "pose", "problem");
	const stamp = { occurrence: { messageId: owner.id, contentIndex: 0, toolCallId: ack.toolCallId, toolName: ack.toolName },
		recordKindId: "fixture:record", target: ["accepted"] };
	const before = captureRecordTranscript([owner, ack]);
	const after = captureRecordTranscript([owner, { ...ack, lhPracticeTarget: stamp }]);
	assert.equal(fingerprintRecordMessage(ack), fingerprintRecordMessage({ ...ack, lhPracticeTarget: undefined }));
	assert.equal(before.slots[0]!.fingerprint, after.slots[0]!.fingerprint);
	assert.notEqual(before.slots[1]!.fingerprint, after.slots[1]!.fingerprint);
	assert.notEqual(after.slots[1]!.fingerprint, fingerprintRecordMessage({ ...ack, lhPracticeTarget: { ...stamp, target: ["other"] } }));
	const plan = planRecordExtraction(after, cover(before, [0, 1]), chat, 1);
	assert.deepEqual(membership(plan), [[1]], "the covered pose stays context-only");
	assert.deepEqual(plan.batches[0]?.messages[0]?.lhPracticeTarget, stamp);
});

test("native calls and their results are indivisible, even when oversized; covered positions inside a span stay context only", () => {
	const snapshot = captureRecordTranscript([
		assistant("call", [call("first"), call("second", "problem")]),
		result("one", "first"), { ...result("two", "second", "problem"), isError: true },
		assistant("open-tail", [call("no-result-yet")]),
	]);
	assert.deepEqual(membership(planRecordExtraction(snapshot, [], chat, 1)), [[0, 1, 2], [3]]);
	assert.deepEqual(membership(planRecordExtraction(snapshot, cover(snapshot, [1]), chat, 1)), [[0, 2], [3]]);
	assert.deepEqual(membership(planRecordExtraction(snapshot, cover(snapshot, [0]), chat, 1)), [[1], [2], [3]]);
});

test("only an exact saved binding can link across assistant epochs; overlapping spans keep source order", () => {
	const first = assistant("first-call", [{ type: "text", text: "intro" }, call("same")]);
	const second = assistant("second-call", [call("same")]);
	const late = { ...result("first-question-answer", "same"), lhQuestionOccurrence: { messageId: "first-call", contentIndex: 1, toolCallId: "same", toolName: "quiz" } };
	const tail = result("second-native-result", "same");
	const snapshot = captureRecordTranscript([first, second, late, tail]);
	assert.deepEqual(membership(planRecordExtraction(snapshot, [], chat, 1)), [[0, 1, 2, 3]]);
	const mismatch = captureRecordTranscript([first, second, { ...late, lhQuestionOccurrence: { ...late.lhQuestionOccurrence, contentIndex: 0 } }, tail]);
	assert.deepEqual(membership(planRecordExtraction(mismatch, [], chat, 1)), [[0], [1, 2, 3]], "no old-occurrence bond; chronology still includes intermediate members");
	const badOnly = captureRecordTranscript([first, second, { ...late, toolName: "probe" }]);
	assert.deepEqual(membership(planRecordExtraction(badOnly, [], chat, 1)), [[0], [1], [2]]);
	const noFallback = captureRecordTranscript([first, second, { ...late, lhQuestionOccurrence: { ...late.lhQuestionOccurrence, messageId: "missing" } }]);
	assert.deepEqual(membership(planRecordExtraction(noFallback, [], chat, 1)), [[0], [1], [2]], "bad explicit binding must not fall through to the same-id current call");
});

test("plain results cannot borrow a reused id across turns or match ambiguous sibling calls", () => {
	const plan = (messages: LhMessage[]) => membership(planRecordExtraction(captureRecordTranscript(messages), [], chat, 1));
	const first = assistant("first", [call("reused")]);
	const second = assistant("second", [call("reused", "problem")]);
	assert.deepEqual(plan([first, second, result("wrong-name", "reused")]), [[0], [1], [2]]);
	assert.deepEqual(plan([first, second, result("latest", "reused", "problem")]), [[0], [1, 2]]);
	assert.deepEqual(plan([first, user("different-turn"), result("orphan", "reused")]), [[0], [1], [2]]);
	assert.deepEqual(plan([assistant("ambiguous", [call("reused"), call("reused")]), result("r", "reused")]), [[0], [1]]);
});

test("a batch id denotes its exact ordered member revisions, not context or a future partition", () => {
	const id = (messages: LhMessage[], covered: number[], budget = 1000) => {
		const snapshot = captureRecordTranscript(messages);
		return planRecordExtraction(snapshot, cover(snapshot, covered), chat, budget).batches[0]!.batchId;
	};
	const history = [user("covered", "early"), user("one"), user("two")];
	assert.equal(id(history, [0]), id([user("covered", "edited context"), ...history.slice(1), user("tail")], [0, 3]));
	assert.notEqual(id(history, [0]), id([history[0]!, history[2]!, history[1]!], [0]));
	assert.notEqual(id(history, [0]), id(history, [0], 1));
});
