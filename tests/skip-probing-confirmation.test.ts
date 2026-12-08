import assert from "node:assert/strict";
import { test } from "node:test";
import {
	captureSkipProbingTarget,
	confirmSkipProbing,
	isSkipProbingEligible,
	isSkipProbingTargetCurrent,
	type SkipProbingEligibility,
} from "../components/skip-probing-confirmation.ts";
import { SessionModel } from "../components/session-core.ts";
import {
	dismissedAnswer,
	newAnswerResult,
	newGraphContextMessage,
	newProbeSkippedMessage,
	newUserMessage,
	type LhMessage,
} from "../src/core/index.ts";

const quizMsg = (id: string, callId: string, question: string): LhMessage =>
	({
		id,
		role: "assistant",
		api: "openai-completions",
		provider: "fixture",
		model: "fixture",
		stopReason: "toolUse",
		timestamp: 1,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		content: [{
			type: "toolCall",
			id: callId,
			name: "quiz",
			arguments: { question, options: [{ label: "A", value: "a" }, { label: "B", value: "b" }], correctAnswer: "a", explanation: "because" },
		}],
	}) as unknown as LhMessage;

const malformedMsg = (id: string, callId: string): LhMessage =>
	({
		id,
		role: "assistant",
		api: "openai-completions",
		provider: "fixture",
		model: "fixture",
		stopReason: "toolUse",
		timestamp: 1,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		content: [{ type: "toolCall", id: callId, name: "probe", arguments: { question: "Broken", options: [] } }],
	}) as unknown as LhMessage;

const baseState = (canonicalMessages: readonly LhMessage[]): SkipProbingEligibility => ({
	kind: "teach",
	canonicalMessages,
	busy: false,
	compacting: false,
	pluginOwnsDock: false,
	reconciliation: "ready",
	submissionOccupied: false,
});

test("two-window confirmation captures Question A anchor and rejects once Window B advances to Question B", () => {
	const u1 = newUserMessage("Teach me TCP");
	const qA = quizMsg("a_q1", "call_q1", "Question A?");
	const stateA = baseState([u1, qA]);

	const target = captureSkipProbingTarget(stateA)!;
	assert.deepEqual(target, { anchorId: "a_q1", openQuestionKind: "answerable" });
	assert.ok(Object.isFrozen(target));
	assert.equal(isSkipProbingTargetCurrent(target, stateA), true);

	// Window B answers Question A and Prober asks Question B.
	const ansA = newAnswerResult("call_q1", "quiz", dismissedAnswer("quiz", "Question A?"));
	const qB = quizMsg("a_q2", "call_q2", "Question B?");
	const stateB = baseState([u1, qA, ansA, qB]);

	assert.equal(isSkipProbingTargetCurrent(target, stateB), false, "dialog must close when session moves from A to B");
	const sent: Array<{ type: "skip-probing"; lastMessageId: string }> = [];
	assert.equal(confirmSkipProbing(target, { ...stateB, send: (input) => { sent.push(input); } }), false);
	assert.equal(sent.length, 0, "stale confirm must never skip unseen Question B");

	// Freshly opening on B captures B and sends B explicitly.
	const targetB = captureSkipProbingTarget(stateB)!;
	assert.equal(targetB.anchorId, "a_q2");
	assert.equal(confirmSkipProbing(targetB, { ...stateB, send: (input) => { sent.push(input); } }), true);
	assert.deepEqual(sent, [{ type: "skip-probing", lastMessageId: "a_q2" }]);
});

test("confirmation invalidates on phase advance, busy, compacting, plugin lock, reconciliation, submission, or dismissal — but survives background markers", () => {
	const u1 = newUserMessage("Teach me TCP");
	const qA = quizMsg("a_q1", "call_q1", "Question A?");
	const stateA = baseState([u1, qA]);
	const target = captureSkipProbingTarget(stateA)!;

	const invalidStates: SkipProbingEligibility[] = [
		{ ...stateA, busy: true },
		{ ...stateA, compacting: true },
		{ ...stateA, pluginOwnsDock: true },
		{ ...stateA, reconciliation: "syncing" },
		{ ...stateA, reconciliation: "failed" },
		{ ...stateA, submissionOccupied: true },
		baseState([u1, qA, newAnswerResult("call_q1", "quiz", dismissedAnswer("quiz", "Question A?"))]),
		baseState([u1, qA, newAnswerResult("call_q1", "quiz", dismissedAnswer("quiz", "Question A?")), newProbeSkippedMessage(false)]),
	];
	for (const next of invalidStates) {
		assert.equal(isSkipProbingTargetCurrent(target, next), false);
	}

	// Background compaction and side-chat delivery markers do NOT invalidate Question A.
	const compaction: LhMessage = {
		id: "cmp_1",
		role: "custom",
		customType: "compaction",
		content: "summary",
		display: true,
		details: { firstKeptMessageId: qA.id, tokensBefore: 500 },
		timestamp: 2,
	};
	const side: LhMessage = {
		id: "sq_1",
		role: "custom",
		customType: "side-question",
		content: "note",
		display: false,
		details: {},
		timestamp: 3,
	};
	const withBg = baseState([u1, qA, compaction, side]);
	assert.equal(isSkipProbingTargetCurrent(target, withBg), true);
	const sent: string[] = [];
	assert.equal(confirmSkipProbing(target, { ...withBg, send: (i) => sent.push(i.lastMessageId) }), true);
	assert.deepEqual(sent, ["a_q1"]);
});

test("malformed questions capture malformed kind; graph-context-only birth records are ineligible", () => {
	const u1 = newUserMessage("Teach me TCP");
	const mal = malformedMsg("a_mal", "call_mal");
	const target = captureSkipProbingTarget(baseState([u1, mal]))!;
	assert.deepEqual(target, { anchorId: "a_mal", openQuestionKind: "malformed" });

	const gc = newGraphContextMessage([{ id: "n1", name: "Packets", statement: "Data moves in packets." }], []);
	assert.equal(isSkipProbingEligible(baseState([gc])), false, "graph-context alone has no learner topic");
	assert.equal(captureSkipProbingTarget(baseState([gc])), null);
});

test("SessionModel fails fast on skip-probing 409 and reconciles silently on 400 when another window already left probe", async () => {
	const u1 = newUserMessage("Teach me TCP");
	const qA = quizMsg("a_q1", "call_q1", "Question A?");
	const qB = quizMsg("a_q2", "call_q2", "Question B?");
	const ansA = newAnswerResult("call_q1", "quiz", dismissedAnswer("quiz", "Question A?"));

	// 1. 409 fails fast without polling /api/jobs.
	const urls409: string[] = [];
	const model409 = new SessionModel({
		chatId: "c1",
		initialMessages: [u1, qA],
		fetch: async (url) => {
			urls409.push(String(url));
			if (String(url) === "/api/chat") return Response.json({ error: "busy" }, { status: 409 });
			return Response.json({ messages: [u1, qA], turnInFlight: true });
		},
	});
	const ok409 = await model409.send({ type: "skip-probing", lastMessageId: "a_q1" });
	assert.equal(ok409, false);
	assert.equal(urls409.some((u) => u.includes("/api/jobs")), false, "skip-probing must not poll /api/jobs on 409");

	// 2. 400 when Window B already skipped probing -> silent reconcile, no error banner.
	const skippedRecord = [u1, qA, ansA, newProbeSkippedMessage(false)];
	const modelAlreadySkipped = new SessionModel({
		chatId: "c2",
		initialMessages: [u1, qA],
		fetch: async (url) => {
			if (String(url) === "/api/chat") return Response.json({ error: "This session is not probing" }, { status: 400 });
			return Response.json({ messages: skippedRecord, turnInFlight: false });
		},
	});
	await modelAlreadySkipped.send({ type: "skip-probing", lastMessageId: "a_q1" });
	assert.equal(modelAlreadySkipped.getState().error, null, "already-past-probe 400 reconciles silently");
	assert.equal(modelAlreadySkipped.getState().status, "ready");
	assert.equal(modelAlreadySkipped.getState().canonicalMessages.length, skippedRecord.length);

	// 3. 400 when Window B moved to Question B (still probing) -> adopts Question B AND keeps honest error.
	const qBRecord = [u1, qA, ansA, qB];
	const modelMovedToB = new SessionModel({
		chatId: "c3",
		initialMessages: [u1, qA],
		fetch: async (url) => {
			if (String(url) === "/api/chat") return Response.json({ error: "The session changed before probing was skipped." }, { status: 400 });
			return Response.json({ messages: qBRecord, turnInFlight: false });
		},
	});
	await modelMovedToB.send({ type: "skip-probing", lastMessageId: "a_q1" });
	assert.equal(modelMovedToB.getState().error?.message, "The session changed before probing was skipped.");
	assert.equal(modelMovedToB.getState().canonicalMessages.at(-1)?.id, "a_q2", "read-only reconcile surfaces Question B");
});
