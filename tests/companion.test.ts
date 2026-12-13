import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
	INITIAL_COMPANION_STATS,
	analyzeStreamingText,
	companionLevelProgress,
	createInitialRoamState,
	deriveRoamActivity,
	extractAssistantStreamSnapshot,
	isOverlappingAvoidZone,
	pickNextRoamTarget,
	reactToPracticeOutcome,
	reactToQuizAnswer,
	reactToTap,
	stepCompanionRoam,
	type CompanionRoamState,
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

describe("companion classroom podium roaming engine", () => {
	it("derives classroom activity priority (reacting > explaining > thinking > idle)", () => {
		assert.equal(
			deriveRoamActivity({ speaking: true, expression: "happy", hasReactionOverride: true }),
			"reacting",
		);
		assert.equal(
			deriveRoamActivity({ speaking: true, expression: "explain", hasReactionOverride: false }),
			"explaining",
		);
		assert.equal(
			deriveRoamActivity({ speaking: false, expression: "thinking", hasReactionOverride: false }),
			"thinking",
		);
		assert.equal(
			deriveRoamActivity({ speaking: false, expression: "neutral", hasReactionOverride: false }),
			"idle",
		);
	});

	it("walks smoothly across the podium, advances gait phase, and faces travel direction", () => {
		let state = createInitialRoamState(900);
		state = { ...state, pauseRemaining: 0.05 };
		const input = {
			minX: 120,
			maxX: 1100,
			activity: "explaining" as const,
			paused: false,
			hovered: false,
			dragging: false,
			avoidZone: null,
			halfWidth: 106,
		};

		let sawWalking = false;
		let maxGait = 0;
		for (let i = 0; i < 120; i++) {
			state = stepCompanionRoam(state, input, 1 / 60);
			if (state.phase === "walking") sawWalking = true;
			if (state.gaitStrength > maxGait) maxGait = state.gaitStrength;
		}

		assert.ok(sawWalking, "teacher should enter walking phase after pause expires");
		assert.ok(maxGait > 0.5, "walking gait envelope should ramp up smoothly");
		assert.ok(state.gaitPhase > 0, "gait phase should advance with real horizontal travel");
		assert.ok(state.x >= input.minX && state.x <= input.maxX, "position stays clamped inside podium bounds");
		assert.notEqual(Math.round(state.x), 900, "teacher should move away from initial spawn spot");
	});

	it("immediately halts and faces center on quiz/tap reaction or when user pins her", () => {
		let state: CompanionRoamState = {
			...createInitialRoamState(820),
			phase: "walking",
			targetX: 250,
			vx: -62,
			gaitStrength: 0.9,
		};

		// Reaction override decelerates to a halt
		for (let i = 0; i < 45; i++) {
			state = stepCompanionRoam(
				state,
				{
					minX: 120,
					maxX: 1100,
					activity: "reacting",
					paused: false,
					hovered: false,
					dragging: false,
					avoidZone: null,
					halfWidth: 106,
				},
				1 / 60,
			);
		}
		assert.equal(state.phase, "pausing");
		assert.equal(state.vx, 0);
		assert.equal(state.facing, -1); // Right side of center -> faces left toward learner

		// Pinned pause keeps her stationary
		const pinnedStartX = state.x;
		for (let i = 0; i < 60; i++) {
			state = stepCompanionRoam(
				state,
				{
					minX: 120,
					maxX: 1100,
					activity: "explaining",
					paused: true,
					hovered: false,
					dragging: false,
					avoidZone: null,
					halfWidth: 106,
				},
				1 / 60,
			);
		}
		assert.equal(state.phase, "pinned");
		assert.equal(state.x, pinnedStartX);
	});

	it("steps aside smoothly when overlapping an actively typed input avoidZone", () => {
		const avoidZone = { left: 380, right: 860 };
		let state = createInitialRoamState(620); // Right in the middle of the composer
		assert.ok(isOverlappingAvoidZone(state.x, 106, avoidZone));

		const picked = pickNextRoamTarget({
			currentX: 620,
			minX: 120,
			maxX: 1160,
			activity: "idle",
			avoidZone,
			halfWidth: 106,
			seed: 1,
		});
		assert.ok(!isOverlappingAvoidZone(picked, 106, avoidZone), "resolved target should sit clear of avoidZone");

		// Simulate 3.5 seconds of typing dodge
		for (let i = 0; i < 210; i++) {
			state = stepCompanionRoam(
				state,
				{
					minX: 120,
					maxX: 1160,
					activity: "idle",
					paused: false,
					hovered: false,
					dragging: false,
					avoidZone,
					halfWidth: 106,
				},
				1 / 60,
			);
		}
		assert.ok(
			!isOverlappingAvoidZone(state.x, 106, avoidZone),
			`teacher should walk clear of typing avoidZone (ended at x=${state.x})`,
		);
	});
});
