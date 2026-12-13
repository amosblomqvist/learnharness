import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
	INITIAL_COMPANION_STATS,
	analyzeStreamingText,
	companionLevelProgress,
	extractAssistantStreamSnapshot,
	reactToPracticeOutcome,
	reactToQuizAnswer,
	reactToTap,
	type LhViewMessage,
} from "../src/core/index.ts";

describe("companion core reaction engine", () => {
	it("rewards correct answers with happy expression, sparkle, and streak increment", () => {
		const { stats, reaction } = reactToQuizAnswer(
			{ kind: "quiz", correct: true, dontKnow: false, confidence: 80 },
			INITIAL_COMPANION_STATS,
			1,
		);
		assert.equal(stats.streak, 1);
		assert.equal(stats.correct, 1);
		assert.equal(stats.answered, 1);
		assert.ok(stats.xp > 0);
		assert.equal(reaction.expression, "happy");
		assert.equal(reaction.effect, "sparkle");
		assert.equal(reaction.sfx, "correct");
		assert.ok(reaction.bubble && reaction.bubble.length > 0);
	});

	it("celebrates 3+ streaks with streak_burst and streak sfx", () => {
		const prev = { streak: 2, bestStreak: 2, answered: 2, correct: 2, xp: 45 };
		const { stats, reaction } = reactToQuizAnswer(
			{ kind: "quiz", correct: true, dontKnow: false, confidence: 90 },
			prev,
			0,
		);
		assert.equal(stats.streak, 3);
		assert.equal(stats.bestStreak, 3);
		assert.equal(reaction.expression, "happy");
		assert.equal(reaction.effect, "streak_burst");
		assert.equal(reaction.sfx, "streak");
		assert.match(reaction.bubble ?? "", /3/);
	});

	it("reassures learners who answer correctly with low confidence", () => {
		const { reaction } = reactToQuizAnswer(
			{ kind: "quiz", correct: true, dontKnow: false, confidence: 30 },
			INITIAL_COMPANION_STATS,
			0,
		);
		assert.equal(reaction.expression, "surprised");
		assert.equal(reaction.effect, "sparkle");
		assert.ok(reaction.bubble);
	});

	it("encourages warmly and resets streak on incorrect or dontKnow answers while granting effort XP", () => {
		const prev = { streak: 4, bestStreak: 4, answered: 4, correct: 4, xp: 100 };
		const wrong = reactToQuizAnswer(
			{ kind: "quiz", correct: false, dontKnow: false, confidence: 70 },
			prev,
			0,
		);
		assert.equal(wrong.stats.streak, 0);
		assert.equal(wrong.stats.bestStreak, 4);
		assert.ok(wrong.stats.xp > prev.xp);
		assert.equal(wrong.reaction.expression, "encourage");
		assert.equal(wrong.reaction.effect, "warm_glow");

		const idk = reactToQuizAnswer(
			{ kind: "quiz", dontKnow: true },
			prev,
			1,
		);
		assert.equal(idk.stats.streak, 0);
		assert.equal(idk.reaction.expression, "encourage");
	});

	it("handles practice conclude outcomes", () => {
		const solved = reactToPracticeOutcome("solved", INITIAL_COMPANION_STATS, 0);
		assert.equal(solved.reaction.expression, "happy");
		assert.equal(solved.stats.streak, 1);

		const partial = reactToPracticeOutcome("partial", INITIAL_COMPANION_STATS, 0);
		assert.equal(partial.reaction.expression, "confident");

		const missed = reactToPracticeOutcome("missed", solved.stats, 0);
		assert.equal(missed.reaction.expression, "encourage");
		assert.equal(missed.stats.streak, 0);
	});

	it("analyzes Chinese and English streaming prose with zero extra tokens", () => {
		assert.equal(analyzeStreamingText(""), "thinking");
		assert.equal(analyzeStreamingText("太棒了！你完全抓住了核心思路！"), "happy");
		assert.equal(analyzeStreamingText("Spot on! You got it immediately."), "happy");
		assert.equal(analyzeStreamingText("没关系，这是一个常见误区，我们拆开看。"), "encourage");
		assert.equal(analyzeStreamingText("Wait — this is surprisingly counterintuitive!"), "surprised");
		assert.equal(analyzeStreamingText("关键在于理解梯度下降的方向。"), "confident");
		assert.equal(analyzeStreamingText("首先把矩阵分解为特征值和特征向量。"), "explain");
	});

	it("extracts streaming snapshot and practice conclude verdict from view messages", () => {
		const msgs: LhViewMessage[] = [
			{
				id: "m1",
				role: "assistant",
				parts: [
					{ type: "reasoning", text: "Checking learner reasoning..." },
					{ type: "text", text: "关键在于把能量守恒写出来。" },
					{
						type: "tool-conclude",
						state: "output-available",
						toolCallId: "call_1",
						output: { outcome: "solved" },
					},
				],
			},
		];
		const snap = extractAssistantStreamSnapshot(msgs);
		assert.equal(snap.isReasoning, false);
		assert.ok(snap.textLength > 5);
		assert.deepEqual(snap.latestConclude, { callId: "call_1", outcome: "solved" });
	});

	it("computes level progress and tap easter eggs cleanly", () => {
		assert.deepEqual(companionLevelProgress(145), {
			level: 2,
			currentInLevel: 45,
			nextLevelCost: 100,
			percent: 45,
		});
		const tap = reactToTap(INITIAL_COMPANION_STATS, 2);
		assert.ok(tap.bubble && tap.bubble.length > 0);
	});
});
