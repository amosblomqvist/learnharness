import assert from "node:assert/strict";
import test from "node:test";
import { projectSessionEvidence } from "../src/core/session-evidence.ts";
import { concludedByDismissalPair } from "../src/core/native-messages.ts";
import { assistedPractice, cuedCheck, dismissedPractice, incompleteChecks, legacyRecall, longThinking, pluginCheck, pluginPractice } from "./helpers/session-query-fixtures.ts";

function project(record: Parameters<typeof projectSessionEvidence>[0]) {
	const evidence = projectSessionEvidence(record);
	assert.ok(evidence);
	return evidence;
}

test("recovers original pose, answer, and order across compaction without mistaking later prose for a prior cue", () => {
	const recall = project(legacyRecall);
	const checked = project(cuedCheck);
	const earlyAnswer = recall.events.find(row => row.kind === "answer")!;
	const laterAnswer = checked.events.find(row => row.kind === "answer")!;
	assert.equal(earlyAnswer.pose?.messageId, "msg_recall_pose");
	assert.equal(laterAnswer.pose?.messageId, "msg_teach_pose");
	assert.equal(earlyAnswer.callId, laterAnswer.callId, "tool-call IDs are not global identities");
	assert.equal(earlyAnswer.thinking, "Adding seems more natural to me if two things are changing.");
	assert.equal(laterAnswer.correct, true);
	assert.deepEqual(laterAnswer.choices, [{ index: 2, label: "The units convert in sequence", letter: "B" }]);
	assert.match(laterAnswer.readingThinking ?? "", /ratios/);
	const recallProse = recall.events.find(row => row.kind === "tutor_text")!;
	const checkProse = checked.events.find(row => row.kind === "tutor_text")!;
	assert.equal(recallProse.text, checkProse.text);
	assert.ok(recallProse.messageIndex > earlyAnswer.messageIndex);
	assert.ok(checkProse.messageIndex < laterAnswer.pose!.messageIndex);
	assert.ok(checkProse.atMs! < laterAnswer.atMs!);
	const pose = checked.events.find(row => row.kind === "question");
	assert.match(pose?.context ?? "", /nonzero/);
	assert.equal(pose?.revealText, undefined);
	assert.match(laterAnswer.revealText ?? "", /intermediate units cancel/);
	assert.doesNotMatch(JSON.stringify(checked), /scratchpad|opaque-fixture-signature|synthetic summary/i);
});

test("side exchanges keep their original speaker and anchor, without internal delivery copies", () => {
	const evidence = project(cuedCheck);
	assert.deepEqual(evidence.sideMessages.map(row => [row.messageId, row.role, row.anchorMessageId]), [
		["side_rate_question", "user", "msg_teach_prose"], ["side_rate_answer", "assistant", "msg_teach_prose"],
	]);
	assert.ok(evidence.sideMessages[1]!.atMs! < evidence.events.find(row => row.kind === "answer")!.atMs!);
	assert.doesNotMatch(JSON.stringify(evidence.events), /units of the output of the inner function/);
});

test("rejects structurally malformed records rather than silently reporting complete coverage", () => {
	const thread = cuedCheck.sideChats![0]!;
	assert.equal(projectSessionEvidence({ ...cuedCheck, sideChats: [thread, thread] }), null);
	assert.equal(projectSessionEvidence({ ...cuedCheck, messages: [cuedCheck.messages[0]!, cuedCheck.messages[0]!] }), null);
});

test("binds practice work and final recorded judgment without exposing the solution at pose", () => {
	const rows = project(assistedPractice).events;
	const [pose, before, hint, after, end] = rows;
	assert.deepEqual(rows.map(row => row.kind), ["problem", "work", "tutor_text", "work", "outcome"]);
	assert.equal(pose?.revealText, undefined);
	for (const row of [before, after, end]) assert.equal(row?.pose?.messageIndex, pose?.messageIndex);
	assert.ok(before!.messageIndex < hint!.messageIndex && hint!.messageIndex < after!.messageIndex);
	assert.equal(end?.outcome, "solvedWithHints");
	assert.equal(end?.rung, "R1");
	assert.equal(end?.missClass, "cue");
	assert.match(end?.revealText ?? "", /rate is 30/);
});

test("a later problem in the same assistant batch does not supply an earlier conclusion's reveal", () => {
	const [pose, ack] = dismissedPractice.messages;
	const [conclude, concludeAck] = assistedPractice.messages.slice(-2);
	assert.ok(pose?.role === "assistant" && ack?.role === "toolResult" && conclude?.role === "assistant" && concludeAck?.role === "toolResult");
	const rows = project({ ...assistedPractice, messages: [
		...assistedPractice.messages.slice(0, -2),
		{ ...conclude, content: [...conclude.content, ...pose.content] }, ack, concludeAck,
	] }).events;
	const outcome = rows.find(row => row.kind === "outcome");
	assert.equal(outcome?.pose?.messageId, "msg_problem");
	assert.match(outcome?.revealText ?? "", /rate is 30/);
	assert.doesNotMatch(JSON.stringify(rows), /unshown solution/);
});

test("distinguishes skipped and incomplete assessments without exposing resolutions", () => {
	const checks = project(incompleteChecks);
	assert.equal(checks.events.filter(row => row.kind === "answer").length, 1);
	assert.equal(checks.events.find(row => row.kind === "answer")?.dismissed, true);
	assert.doesNotMatch(JSON.stringify(checks), /never revealed|parameter is fixed/);
	const synthesized = concludedByDismissalPair("call_problem_skipped");
	const practice = project({ ...dismissedPractice, messages: [...dismissedPractice.messages, ...synthesized] });
	assert.deepEqual(practice.events.map(row => row.kind), ["problem", "work", "outcome"]);
	assert.equal(practice.events[2]?.dismissed, true);
	assert.equal(practice.events[1]?.text, longThinking, "projection keeps the whole trace for SQL substr");
	assert.doesNotMatch(JSON.stringify(practice), /unshown solution/);
});

test("plugin evidence requires host-bound source records and excludes opaque fields", () => {
	const check = project(pluginCheck);
	const practice = project(pluginPractice);
	assert.match(check.events[0]?.text ?? "", /Which arrow/);
	assert.match(check.events[1]?.thinking ?? "", /I followed the arrow/);
	assert.match(practice.events[0]?.text ?? "", /Draw two rates/);
	assert.match(practice.events[1]?.text ?? "", /The middle unit is seconds/);
	assert.doesNotMatch(JSON.stringify([check, practice]), /Internal |unrevealed/);
	const answer = pluginCheck.messages.at(-1)!;
	assert.ok(answer.lhQuestionOccurrence);
	const bad = project({ ...pluginCheck, messages: [pluginCheck.messages[0]!, { ...answer,
		lhQuestionOccurrence: { ...answer.lhQuestionOccurrence, contentIndex: 99 } }] });
	assert.deepEqual(bad.events.map(row => row.kind), ["question"]);
});

test("host cancellation of a plugin question is not a learner dismissal", () => {
	const [pose, answer] = pluginCheck.messages;
	assert.ok(pose?.role === "assistant" && answer?.role === "toolResult" && answer.lhQuestionOccurrence);
	const occurrence = { ...answer.lhQuestionOccurrence };
	const evidence = (reason: "dismissed" | "incompatible") => project({ ...pluginCheck, messages: [pose, {
		...answer, details: { kind: "plugin-question-cancelled", questionId: "diagram-question", occurrence, reason },
	}] }).events;
	assert.deepEqual(evidence("incompatible").map(row => row.kind), ["question"]);
	const skipped = evidence("dismissed");
	assert.deepEqual(skipped.map(row => row.kind), ["question", "answer"]);
	assert.equal(skipped[1]?.dismissed, true);
});

test("reused native tool IDs bind successive results to their own prior poses", () => {
	const recallPose = legacyRecall.messages[1]!;
	const recallResult = legacyRecall.messages[2]!;
	const reused = project({ ...legacyRecall, messages: [...legacyRecall.messages, { ...recallPose, id: "msg_second_pose" }, { ...recallResult, id: "msg_second_answer" }] });
	assert.deepEqual(reused.events.flatMap(row => row.kind === "answer" ? [[row.messageId, row.pose?.messageId]] : []), [
		["msg_recall_answer", "msg_recall_pose"], ["msg_second_answer", "msg_second_pose"],
	]);
});
