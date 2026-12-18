import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
	COMPANION_EXPRESSIONS,
	COMPANION_FIXED_VOICE_LINES,
	INITIAL_COMPANION_STATS,
	analyzeStreamingText,
	companionBondProgress,
	companionLevelProgress,
	createInitialRoamState,
	deriveRoamActivity,
	extractAssistantStreamSnapshot,
	getCompanionBubbleVoiceUrl,
	hitTestCompanionZone,
	isInteractiveTouchZone,
	isOverlappingAvoidZone,
	normalizeCompanionStats,
	pickNextRoamTarget,
	reactToGlassesToggle,
	reactToHeadPatComplete,
	reactToPracticeOutcome,
	reactToQuizAnswer,
	reactToTap,
	reactToZoneTap,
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

describe("Girl Cafe Gun Live2D multi-zone touch, bond & glasses system", () => {
	it("resolves accurate anatomical hit zones and honors glasses-off state", () => {
		assert.equal(hitTestCompanionZone(512, 130, true), "head");
		assert.equal(hitTestCompanionZone(512, 228, true), "glasses");
		assert.equal(hitTestCompanionZone(512, 228, false), "head");
		assert.equal(hitTestCompanionZone(452, 265, true), "cheek_r");
		assert.equal(hitTestCompanionZone(572, 265, true), "cheek_l");
		assert.equal(hitTestCompanionZone(360, 410, true), "shoulder");
		assert.equal(hitTestCompanionZone(290, 820, true), "hand");
		assert.equal(hitTestCompanionZone(512, 520, true), "body");
		assert.equal(hitTestCompanionZone(40, 40, true), null);

		assert.equal(isInteractiveTouchZone("head"), true);
		assert.equal(isInteractiveTouchZone("cheek_l"), true);
		assert.equal(isInteractiveTouchZone("glasses"), true);
		assert.equal(isInteractiveTouchZone("body"), false);
		assert.equal(isInteractiveTouchZone("shoulder"), false);
	});

	it("awards bond XP on continuous head-pat completion with bliss expression and pre-rendered voice", () => {
		const res = reactToHeadPatComplete(INITIAL_COMPANION_STATS, 100_000, 1);
		assert.equal(res.reaction.expression, "bliss");
		assert.equal(res.reaction.effect, "heart_burst");
		assert.equal(res.stats.headPats, 1);
		assert.ok((res.stats.bondXp ?? 0) >= 10);
		assert.ok(res.reaction.bubble && getCompanionBubbleVoiceUrl(res.reaction.bubble));

		// Cooldown prevents bond XP spamming within 20s while still awarding small joy increment
		const spam = reactToHeadPatComplete(res.stats, 105_000, 2);
		assert.equal((spam.stats.bondXp ?? 0) - (res.stats.bondXp ?? 0), 2);
	});

	it("escalates rapid cheek pokes from surprised -> shy -> playful pout", () => {
		const p1 = reactToZoneTap("cheek_l", INITIAL_COMPANION_STATS, { seed: 0, consecutiveCheekPokes: 1 });
		const p2 = reactToZoneTap("cheek_l", p1.stats, { seed: 1, consecutiveCheekPokes: 2 });
		const p3 = reactToZoneTap("cheek_l", p2.stats, { seed: 2, consecutiveCheekPokes: 3 });

		assert.equal(p1.reaction.expression, "surprised");
		assert.equal(p2.reaction.expression, "shy");
		assert.equal(p3.reaction.expression, "pout");
		assert.ok(p3.reaction.bubble && getCompanionBubbleVoiceUrl(p3.reaction.bubble));
	});

	it("triggers glasses glint and playful reactions on glasses tap & toggle", () => {
		const tap = reactToZoneTap("glasses", INITIAL_COMPANION_STATS, { seed: 0 });
		assert.equal(tap.reaction.effect, "glasses_glint");
		assert.equal(tap.reaction.sfx, "glint");

		const off = reactToGlassesToggle(false, 0);
		assert.equal(off.expression, "shy");
		assert.ok(off.bubble && getCompanionBubbleVoiceUrl(off.bubble));

		const on = reactToGlassesToggle(true, 1);
		assert.equal(on.expression, "confident");
		assert.equal(on.effect, "glasses_glint");
		assert.ok(on.bubble && getCompanionBubbleVoiceUrl(on.bubble));
	});

	it("tracks 5-tier learning bond progression and normalizes legacy stats safely", () => {
		const legacy = normalizeCompanionStats({ streak: 2, bestStreak: 4, answered: 5, correct: 4, xp: 80 });
		assert.equal(legacy.bondXp, 0);
		assert.equal(legacy.headPats, 0);

		const b1 = companionBondProgress(0);
		assert.equal(b1.level, 1);
		assert.equal(b1.isMax, false);

		const b3 = companionBondProgress(200);
		assert.equal(b3.level, 3);

		const bMax = companionBondProgress(999);
		assert.equal(bMax.level, 5);
		assert.equal(bMax.isMax, true);
		assert.equal(bMax.percent, 100);

		assert.equal(COMPANION_EXPRESSIONS.length, 10);
		assert.ok(COMPANION_FIXED_VOICE_LINES.length >= 40);
	});
});
