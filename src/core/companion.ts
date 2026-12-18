/**
 * Pure, browser-safe Live2D / layered teacher companion state machine &
 * zero-extra-token learning-feedback analyzer.
 *
 * Consumes LearnHarness quiz submissions (`QuestionAnswerData`), practice
 * conclusions, and live streaming `LhViewMessage[]` turns to drive the
 * companion's 7 expressions, 4 hand gestures, real-time lip-sync, motivation
 * streaks, and encouragement bubbles.
 */

import type { QuestionAnswerData } from "./question-core.ts";
import type { LhViewMessage } from "./view.ts";

export type CompanionExpression =
	| "neutral"
	| "happy"
	| "thinking"
	| "encourage"
	| "confident"
	| "surprised"
	| "explain"
	| "shy"
	| "bliss"
	| "pout";

export type CompanionEffect =
	| "none"
	| "sparkle"
	| "streak_burst"
	| "warm_glow"
	| "idea_ping"
	| "heart_burst"
	| "glasses_glint";

export type CompanionSfxCue =
	| "none"
	| "correct"
	| "streak"
	| "encourage"
	| "tap"
	| "pat"
	| "bond_up"
	| "glint";

export type CompanionHitZone =
	| "head"
	| "cheek_l"
	| "cheek_r"
	| "glasses"
	| "shoulder"
	| "hand"
	| "body";

export interface CompanionLiveTouchState {
	/** Currently active hit zone under pointer, if any. */
	zone: CompanionHitZone | null;
	/** Continuous head-pat progress in [0, 1] while rubbing head. */
	headPatProgress: number;
	/** Signed rubbing velocity in [-1, 1] for hair & head sway under fingers. */
	headPatVelocity: number;
	/** Active cheek squish/pinch deformation vector in virtual px. */
	cheekPinchSide: "l" | "r" | null;
	cheekPinchDx: number;
	cheekPinchDy: number;
	/** Instantaneous press depth [0, 1] for soft-body spring response. */
	pressStrength: number;
}

export type CompanionRenderEngine = "layered" | "cubism";
export type CompanionDockMode = "roam" | "panel" | "floating";

export type CompanionRoamActivity = "explaining" | "thinking" | "reacting" | "idle";
export type CompanionRoamPhase = "walking" | "pausing" | "dragging" | "pinned";

export interface CompanionAvoidZone {
	left: number;
	right: number;
}

export interface CompanionMotionSnapshot {
	/** Signed normalized walking velocity in [-1, 1] (negative = left, positive = right). */
	walkVelNorm: number;
	/** Continuous gait phase in radians driven by actual horizontal distance traveled. */
	gaitPhase: number;
	/** Smooth 0..1 walking gait envelope for graceful start/stop easing. */
	gaitStrength: number;
	/** Logical facing direction: 1 = right, -1 = left. */
	facing: 1 | -1;
	/** Smoothly interpolated horizontal turn value in [-1, 1] approaching `facing`. */
	facingScale: number;
	/** Transient horizontal drag velocity impulse in [-1.5, 1.5] for secondary hair lag. */
	dragImpulse: number;
}

export interface CompanionRoamState {
	/** Character horizontal center X in viewport px. */
	x: number;
	/** Current destination horizontal center X in viewport px. */
	targetX: number;
	/** Current horizontal velocity in px/s. */
	vx: number;
	/** Logical facing direction: 1 = right, -1 = left. */
	facing: 1 | -1;
	/** Smoothly interpolated facing value in [-1, 1]. */
	facingScale: number;
	phase: CompanionRoamPhase;
	/** Seconds remaining before picking the next waypoint while pausing. */
	pauseRemaining: number;
	/** Continuous stride cycle phase in radians. */
	gaitPhase: number;
	/** Smooth 0..1 gait envelope. */
	gaitStrength: number;
	activity: CompanionRoamActivity;
	/** Monotonic waypoint counter for deterministic pseudo-random target selection. */
	stepCount: number;
}

export interface CompanionRoamStepInput {
	minX: number;
	maxX: number;
	activity: CompanionRoamActivity;
	paused: boolean;
	hovered: boolean;
	dragging: boolean;
	avoidZone: CompanionAvoidZone | null;
	/** Half-width of the character hit area in px for avoidZone overlap detection. */
	halfWidth: number;
}

export interface CompanionStats {
	streak: number;
	bestStreak: number;
	answered: number;
	correct: number;
	xp: number;
	/** Accumulated learning + interaction bond XP (Girl Cafe Gun affinity system). */
	bondXp?: number;
	/** Total completed head-pat sessions. */
	headPats?: number;
	/** Total cheek poke/pinch interactions. */
	cheekPokes?: number;
	/** Timestamp (ms) of last head-pat bond XP award (gentle anti-spam cooldown). */
	lastPatRewardAt?: number;
}

export interface CompanionBondTier {
	level: number;
	minXp: number;
	title: string;
	unlockSummary: string;
}

export const COMPANION_BOND_TIERS: readonly CompanionBondTier[] = [
	{ level: 1, minXp: 0, title: "初识同桌", unlockSummary: "基础分区触碰与伴学陪伴" },
	{ level: 2, minXp: 60, title: "默契学伴", unlockSummary: "解锁「害羞微笑」表情与亲近摸头语音" },
	{ level: 3, minXp: 160, title: "信赖导师", unlockSummary: "解锁「俏皮轻嗔」表情与摘戴眼镜彩蛋" },
	{ level: 4, minXp: 320, title: "心有灵犀", unlockSummary: "解锁「摸头满足」高甜语音与专属鼓励" },
	{ level: 5, minXp: 550, title: "专属领航员", unlockSummary: "满级羁绊光环与全套亲密互动语音" },
] as const;

export function normalizeCompanionStats(raw: Partial<CompanionStats> | null | undefined): CompanionStats {
	return {
		streak: Math.max(0, Math.floor(raw?.streak ?? 0)),
		bestStreak: Math.max(0, Math.floor(raw?.bestStreak ?? 0)),
		answered: Math.max(0, Math.floor(raw?.answered ?? 0)),
		correct: Math.max(0, Math.floor(raw?.correct ?? 0)),
		xp: Math.max(0, Math.floor(raw?.xp ?? 0)),
		bondXp: Math.max(0, Math.floor(raw?.bondXp ?? 0)),
		headPats: Math.max(0, Math.floor(raw?.headPats ?? 0)),
		cheekPokes: Math.max(0, Math.floor(raw?.cheekPokes ?? 0)),
		lastPatRewardAt: Math.max(0, Math.floor(raw?.lastPatRewardAt ?? 0)),
	};
}

export function companionBondProgress(bondXpRaw = 0): {
	level: number;
	title: string;
	unlockSummary: string;
	nextUnlockSummary: string | null;
	currentInLevel: number;
	nextLevelCost: number;
	percent: number;
	isMax: boolean;
} {
	const xp = Math.max(0, Math.floor(bondXpRaw));
	let tierIdx = 0;
	for (let i = COMPANION_BOND_TIERS.length - 1; i >= 0; i--) {
		if (xp >= COMPANION_BOND_TIERS[i]!.minXp) {
			tierIdx = i;
			break;
		}
	}
	const cur = COMPANION_BOND_TIERS[tierIdx]!;
	const next = COMPANION_BOND_TIERS[tierIdx + 1] ?? null;
	if (!next) {
		return {
			level: cur.level,
			title: cur.title,
			unlockSummary: cur.unlockSummary,
			nextUnlockSummary: null,
			currentInLevel: xp - cur.minXp,
			nextLevelCost: 0,
			percent: 100,
			isMax: true,
		};
	}
	const span = Math.max(1, next.minXp - cur.minXp);
	const currentInLevel = xp - cur.minXp;
	return {
		level: cur.level,
		title: cur.title,
		unlockSummary: cur.unlockSummary,
		nextUnlockSummary: next.unlockSummary,
		currentInLevel,
		nextLevelCost: span,
		percent: Math.min(100, Math.round((currentInLevel / span) * 100)),
		isMax: false,
	};
}

export interface CompanionReaction {
	expression: CompanionExpression;
	effect: CompanionEffect;
	sfx: CompanionSfxCue;
	bubble: string | null;
	durationMs: number;
}

export interface CompanionExpressionMeta {
	id: CompanionExpression;
	label: string;
	shortLabel: string;
	/** Explicit layer opacity overrides (0..1) relative to default neutral pose. */
	layerOverrides: Readonly<Record<string, number>>;
}

export const INITIAL_COMPANION_STATS: CompanionStats = {
	streak: 0,
	bestStreak: 0,
	answered: 0,
	correct: 0,
	xp: 0,
	bondXp: 0,
	headPats: 0,
	cheekPokes: 0,
	lastPatRewardAt: 0,
};

export const COMPANION_EXPRESSIONS: readonly CompanionExpressionMeta[] = [
	{
		id: "neutral",
		label: "微笑待机",
		shortLabel: "微笑",
		layerOverrides: {},
	},
	{
		id: "happy",
		label: "开心大笑",
		shortLabel: "开心",
		layerOverrides: {
			Eye_White_L: 0,
			Eye_Iris_L: 0,
			Eye_Lash_L: 0,
			Eye_White_R: 0,
			Eye_Iris_R: 0,
			Eye_Lash_R: 0,
			Eye_Smile_L: 1,
			Eye_Smile_R: 1,
			Mouth_Smile: 0,
			Mouth_Open_Happy: 1,
			Blush: 0.9,
		},
	},
	{
		id: "thinking",
		label: "托腮思考",
		shortLabel: "思考",
		layerOverrides: {
			Arm_R: 0,
			Hand_Chin: 1,
			Mouth_Smile: 0,
			Mouth_Flat_Think: 1,
		},
	},
	{
		id: "encourage",
		label: "温柔安抚",
		shortLabel: "鼓励",
		layerOverrides: {
			Arm_R: 0,
			Hand_Cheek: 1,
			Blush: 0.65,
		},
	},
	{
		id: "confident",
		label: "推眼镜自信",
		shortLabel: "解析",
		layerOverrides: {
			Arm_R: 0,
			Hand_Glasses: 1,
		},
	},
	{
		id: "surprised",
		label: "惊讶发现",
		shortLabel: "惊讶",
		layerOverrides: {
			Arm_R: 0,
			Hand_Cheek: 1,
			Mouth_Smile: 0,
			Mouth_Open_O: 1,
			Blush: 0.55,
		},
	},
	{
		id: "explain",
		label: "指点讲解",
		shortLabel: "讲解",
		layerOverrides: {
			Arm_R: 0,
			Hand_Point: 1,
			Mouth_Smile: 0,
			Mouth_Open_O: 1,
		},
	},
	{
		id: "shy",
		label: "害羞微笑",
		shortLabel: "害羞",
		layerOverrides: {
			Arm_R: 0,
			Hand_Cheek: 1,
			Blush: 0.95,
			Blush_Deep: 0.72,
		},
	},
	{
		id: "bliss",
		label: "摸头满足",
		shortLabel: "享受",
		layerOverrides: {
			Eye_White_L: 0,
			Eye_Iris_L: 0,
			Eye_Highlight_L: 0,
			Eye_Lash_L: 0,
			Eye_White_R: 0,
			Eye_Iris_R: 0,
			Eye_Highlight_R: 0,
			Eye_Lash_R: 0,
			Eye_Bliss_L: 1,
			Eye_Bliss_R: 1,
			Eye_Smile_L: 0.85,
			Eye_Smile_R: 0.85,
			Blush: 1,
			Blush_Deep: 0.88,
		},
	},
	{
		id: "pout",
		label: "俏皮轻嗔",
		shortLabel: "轻嗔",
		layerOverrides: {
			Arm_R: 0,
			Hand_Chin: 1,
			Mouth_Smile: 0,
			Mouth_Pout: 1,
			Mouth_Flat_Think: 0.65,
			Blush: 0.7,
		},
	},
] as const;

export const EXPRESSION_BY_ID: Readonly<Record<CompanionExpression, CompanionExpressionMeta>> =
	Object.fromEntries(COMPANION_EXPRESSIONS.map((e) => [e.id, e])) as Record<
		CompanionExpression,
		CompanionExpressionMeta
	>;

const PRAISE_LINES = [
	"太棒了！这一步抓得非常准！",
	"答得漂亮！你的理解正在快速变扎实！",
	"完全正确！继续保持这个节奏～",
	"漂亮！这道题被你稳稳拿下了！",
];

const LOW_CONFIDENCE_CORRECT_LINES = [
	"虽然你刚才有点犹豫，但其实答对了！大胆相信自己的直觉～",
	"谦虚啦！你对这个概念的掌握比自己以为的更稳！",
	"这题稳稳过关！下次可以把信心条拉高一点哦！",
];

const STREAK_LINES = [
	(n: number) => `哇，已经 ${n} 连胜了！手感火热，继续冲！`,
	(n: number) => `${n} 连对达成！这套逻辑已经被你彻底吃透啦！`,
	(n: number) => `势不可挡的 ${n} 连胜！老师都忍不住给你鼓掌！`,
];

const ENCOURAGE_WRONG_LINES = [
	"没关系，踩过一次坑反而记得最牢！我们一起看关键点～",
	"差一点就摸到答案了，别灰心，来看看这里的小陷阱！",
	"很棒的尝试！暴露盲区正是进步最快的时候。",
	"没关系的，这道题本来就容易混淆，我带你拆开看！",
];

const DONT_KNOW_LINES = [
	"诚实说出不知道是最好的起点，我来一步步带你推导！",
	"完全没问题！正因为不懂才要学，我们从直觉讲起～",
	"好呀，我们不靠猜，一起把这块拼图补完整！",
];

const EXPLAIN_SUBMIT_LINES = [
	"思路写得很认真，我仔细看看你的推理过程！",
	"收到你的想法啦，让我顺着你的思路检查一下～",
];

const TAP_LINES = [
	"我在认真陪你学习呢，有不懂的随时问我！",
	"学累了可以眨眨眼放松一下，再继续攻克下一题～",
	"每弄懂一个小原理，知识图谱就会亮起新的一块哦！",
	"保持好奇心，你今天的专注度很棒！",
];

const HEAD_TAP_LINES = [
	"呀～怎么突然摸我的头呀？是不是想讨奖励啦？",
	"嘿嘿，头顶的发夹可别被你弄歪了哦～",
	"嗯哼～摸完头就要打起精神继续看下一题啦！",
];

const HEAD_PAT_BLISS_LINES = [
	"唔……你这样温柔地摸着，我都要被你哄开心啦～",
	"嘿嘿，感觉今天陪你学习的动力也翻倍了呢！",
	"好舒服呀……作为回礼，待会儿讲题我会讲得更仔细哦～",
	"真是拿你没办法～被你这么夸着，老师都要脸红啦！",
];

const CHEEK_POKE_LINES = [
	"呀！戳我的脸干嘛呀，软软的也不能一直捏哦～",
	"诶嘿，偷袭脸颊犯规啦！快老实交代这道题看懂没？",
	"唔……再捏的话，我可要给你加一道思考题咯～",
];

const CHEEK_POUT_LINES = [
	"好啦好啦不许再戳啦！脸都要被你捏红了，专心看题嘛～",
	"哼～再欺负老师，等下答错了可不给提示哦！",
];

const GLASSES_TAP_LINES = [
	"叮～推一下眼镜，重点已经帮你锁定啦！",
	"别碰镜片呀，留下指纹就看不清你的解题步骤啦～",
];

const GLASSES_OFF_LINES = [
	"摘掉眼镜换个轻松心情～是不是看起来更亲近一点呀？",
	"偶尔不戴眼镜陪你聊聊天也不错呢～",
];

const GLASSES_ON_LINES = [
	"戴回眼镜，立刻切回严谨认真的金牌导师模式！",
	"镜片就位～准备好一起攻克下一个难点了吗？",
];

const SHOULDER_HAND_LINES = [
	"击个掌！这一节我们一起稳稳拿下！",
	"我一直都在旁边陪着你呢，有卡壳随时拍拍我～",
	"肩并肩一起刷题的感觉真不错，继续加油呀！",
];

const BOND_LEVEL_UP_LINES = [
	"和你的学习默契又升级啦！以后也请多多指教哦～",
	"羁绊等级提升！感觉我们越来越心有灵犀了呢～",
];

const PRACTICE_SOLVED_LINE = "这道实战练习完整拿下！思路非常清晰！";
const PRACTICE_PARTIAL_LINE = "已经攻克一大半啦！把最后这一步记牢就彻底稳了～";
const PRACTICE_MISSED_LINE = "这题确实有挑战性，对照参考解法复盘一遍收获最大！";

export interface CompanionFixedVoiceLine {
	id: string;
	text: string;
	audioUrl: string;
}

const FIXED_VOICE_ENTRIES: ReadonlyArray<readonly [string, string]> = [
	...PRAISE_LINES.map((text, i) => [`praise_${i}`, text] as const),
	...LOW_CONFIDENCE_CORRECT_LINES.map((text, i) => [`lowconf_${i}`, text] as const),
	...ENCOURAGE_WRONG_LINES.map((text, i) => [`wrong_${i}`, text] as const),
	...DONT_KNOW_LINES.map((text, i) => [`dontknow_${i}`, text] as const),
	...EXPLAIN_SUBMIT_LINES.map((text, i) => [`submit_${i}`, text] as const),
	...TAP_LINES.map((text, i) => [`tap_${i}`, text] as const),
	...HEAD_TAP_LINES.map((text, i) => [`head_tap_${i}`, text] as const),
	...HEAD_PAT_BLISS_LINES.map((text, i) => [`head_bliss_${i}`, text] as const),
	...CHEEK_POKE_LINES.map((text, i) => [`cheek_poke_${i}`, text] as const),
	...CHEEK_POUT_LINES.map((text, i) => [`cheek_pout_${i}`, text] as const),
	...GLASSES_TAP_LINES.map((text, i) => [`glasses_tap_${i}`, text] as const),
	...GLASSES_OFF_LINES.map((text, i) => [`glasses_off_${i}`, text] as const),
	...GLASSES_ON_LINES.map((text, i) => [`glasses_on_${i}`, text] as const),
	...SHOULDER_HAND_LINES.map((text, i) => [`shoulder_hand_${i}`, text] as const),
	...BOND_LEVEL_UP_LINES.map((text, i) => [`bond_up_${i}`, text] as const),
	["practice_solved", PRACTICE_SOLVED_LINE] as const,
	["practice_partial", PRACTICE_PARTIAL_LINE] as const,
	["practice_missed", PRACTICE_MISSED_LINE] as const,
];

/** All fixed companion lines backed by pre-rendered static MP3 assets in `public/companion/teacher/voices/`. */
export const COMPANION_FIXED_VOICE_LINES: readonly CompanionFixedVoiceLine[] = FIXED_VOICE_ENTRIES.map(
	([id, text]) => ({
		id,
		text,
		audioUrl: `/companion/teacher/voices/${id}.mp3`,
	}),
);

const VOICE_URL_BY_TEXT: ReadonlyMap<string, string> = new Map(
	COMPANION_FIXED_VOICE_LINES.map((line) => [line.text, line.audioUrl]),
);

/** Look up the pre-rendered static audio URL for a fixed companion bubble line, or null for dynamic lines. */
export function getCompanionBubbleVoiceUrl(bubbleText: string): string | null {
	return VOICE_URL_BY_TEXT.get(bubbleText.trim()) ?? null;
}

function pick<T>(items: readonly T[], seed: number): T {
	const idx = Math.abs(Math.floor(seed)) % items.length;
	return items[idx]!;
}

/** Compute companion reaction and updated motivation stats when a quiz/probe/explain answer is submitted. */
export function reactToQuizAnswer(
	answer: Pick<QuestionAnswerData, "kind" | "correct" | "dontKnow" | "confidence" | "dismissed">,
	prev: CompanionStats,
	seed = 0,
): { stats: CompanionStats; reaction: CompanionReaction } {
	if (answer.dismissed) {
		return {
			stats: prev,
			reaction: {
				expression: "neutral",
				effect: "none",
				sfx: "none",
				bubble: null,
				durationMs: 2500,
			},
		};
	}

	if (answer.dontKnow) {
		const stats: CompanionStats = {
			...prev,
			streak: 0,
			answered: prev.answered + 1,
			xp: prev.xp + 5,
			bondXp: (prev.bondXp ?? 0) + 3,
		};
		return {
			stats,
			reaction: {
				expression: "encourage",
				effect: "warm_glow",
				sfx: "encourage",
				bubble: pick(DONT_KNOW_LINES, seed + stats.answered),
				durationMs: 5500,
			},
		};
	}

	if (answer.correct === true) {
		const nextStreak = prev.streak + 1;
		const bonus = Math.min(nextStreak * 5, 25);
		const bondGain = nextStreak >= 3 ? 14 : 8;
		const stats: CompanionStats = {
			...prev,
			streak: nextStreak,
			bestStreak: Math.max(prev.bestStreak, nextStreak),
			answered: prev.answered + 1,
			correct: prev.correct + 1,
			xp: prev.xp + 15 + bonus,
			bondXp: (prev.bondXp ?? 0) + bondGain,
		};
		if (nextStreak >= 3) {
			return {
				stats,
				reaction: {
					expression: "happy",
					effect: "streak_burst",
					sfx: "streak",
					bubble: pick(STREAK_LINES, seed + nextStreak)(nextStreak),
					durationMs: 6500,
				},
			};
		}
		if (typeof answer.confidence === "number" && answer.confidence <= 50) {
			return {
				stats,
				reaction: {
					expression: "surprised",
					effect: "sparkle",
					sfx: "correct",
					bubble: pick(LOW_CONFIDENCE_CORRECT_LINES, seed + stats.correct),
					durationMs: 6000,
				},
			};
		}
		return {
			stats,
			reaction: {
				expression: "happy",
				effect: "sparkle",
				sfx: "correct",
				bubble: pick(PRAISE_LINES, seed + stats.correct),
				durationMs: 5500,
			},
		};
	}

	if (answer.correct === false) {
		const stats: CompanionStats = {
			...prev,
			streak: 0,
			answered: prev.answered + 1,
			xp: prev.xp + 5,
			bondXp: (prev.bondXp ?? 0) + 3,
		};
		return {
			stats,
			reaction: {
				expression: "encourage",
				effect: "warm_glow",
				sfx: "encourage",
				bubble: pick(ENCOURAGE_WRONG_LINES, seed + stats.answered),
				durationMs: 6000,
			},
		};
	}

	// Ungraded free-text explain / recall / ask submission
	const stats: CompanionStats = {
		...prev,
		answered: prev.answered + 1,
		xp: prev.xp + 10,
		bondXp: (prev.bondXp ?? 0) + 5,
	};
	return {
		stats,
		reaction: {
			expression: "thinking",
			effect: "idea_ping",
			sfx: "tap",
			bubble: pick(EXPLAIN_SUBMIT_LINES, seed + stats.answered),
			durationMs: 4500,
		},
	};
}

/** React when a practice session calls `conclude` with an outcome verdict. */
export function reactToPracticeOutcome(
	outcome: string,
	prev: CompanionStats,
	seed = 0,
): { stats: CompanionStats; reaction: CompanionReaction } {
	const norm = outcome.trim().toLowerCase();
	if (norm === "solved" || norm === "correct" || norm === "mastered" || norm === "pass") {
		const nextStreak = prev.streak + 1;
		const stats: CompanionStats = {
			...prev,
			streak: nextStreak,
			bestStreak: Math.max(prev.bestStreak, nextStreak),
			answered: prev.answered + 1,
			correct: prev.correct + 1,
			xp: prev.xp + 25 + Math.min(nextStreak * 5, 25),
			bondXp: (prev.bondXp ?? 0) + 12,
		};
		return {
			stats,
			reaction: {
				expression: "happy",
				effect: nextStreak >= 3 ? "streak_burst" : "sparkle",
				sfx: nextStreak >= 3 ? "streak" : "correct",
				bubble:
					nextStreak >= 3
						? pick(STREAK_LINES, seed + nextStreak)(nextStreak)
						: PRACTICE_SOLVED_LINE,
				durationMs: 6000,
			},
		};
	}

	if (norm === "partial" || norm === "hinted" || norm === "assisted") {
		const stats: CompanionStats = {
			...prev,
			answered: prev.answered + 1,
			xp: prev.xp + 12,
		};
		return {
			stats,
			reaction: {
				expression: "confident",
				effect: "idea_ping",
				sfx: "tap",
				bubble: PRACTICE_PARTIAL_LINE,
				durationMs: 5500,
			},
		};
	}

	const stats: CompanionStats = {
		...prev,
		streak: 0,
		answered: prev.answered + 1,
		xp: prev.xp + 8,
	};
	return {
		stats,
		reaction: {
			expression: "encourage",
			effect: "warm_glow",
			sfx: "encourage",
			bubble: PRACTICE_MISSED_LINE,
			durationMs: 6000,
		},
	};
}

/** Interactive click/poke reaction on the companion character. */
export function reactToTap(stats: CompanionStats, seed = 0): CompanionReaction {
	const expressions: readonly CompanionExpression[] =
		stats.streak >= 2 ? ["happy", "confident", "explain"] : ["happy", "surprised", "confident"];
	return {
		expression: pick(expressions, seed),
		effect: stats.streak >= 2 ? "sparkle" : "idea_ping",
		sfx: "tap",
		bubble: pick(TAP_LINES, seed),
		durationMs: 4200,
	};
}

// ─── Multi-Zone Hit Testing & Girl Cafe Gun Touch Interactions ──────────

/**
 * Resolve which anatomical HitArea in virtual 1024x1024 character space contains (vx, vy).
 * Coordinates correspond to the centered v5 standing portrait (head ~y 75..320, torso ~y 340..660).
 */
export function hitTestCompanionZone(
	vx: number,
	vy: number,
	glassesOn = true,
): CompanionHitZone | null {
	if (vx < 220 || vx > 804 || vy < 48 || vy > 990) return null;

	// Head crown / bangs (head-pat zone)
	if (vx >= 390 && vx <= 634 && vy >= 64 && vy <= 195) {
		return "head";
	}
	// Glasses band over eyes (when worn)
	if (glassesOn && vx >= 425 && vx <= 599 && vy >= 195 && vy <= 258) {
		return "glasses";
	}
	// Left & right cheeks (pinch / poke zones)
	if (vx >= 412 && vx <= 486 && vy >= 225 && vy <= 305) {
		return "cheek_r"; // Character's right cheek (viewer left)
	}
	if (vx >= 538 && vx <= 612 && vy >= 225 && vy <= 305) {
		return "cheek_l"; // Character's left cheek (viewer right)
	}
	// Upper face / forehead fallback -> head
	if (vx >= 410 && vx <= 614 && vy >= 195 && vy <= 318) {
		return "head";
	}
	// Hands (lower sides)
	if ((vx >= 235 && vx <= 345 && vy >= 720 && vy <= 920) || (vx >= 679 && vx <= 789 && vy >= 720 && vy <= 920)) {
		return "hand";
	}
	// Shoulders / upper arms
	if (((vx >= 325 && vx <= 425) || (vx >= 599 && vx <= 699)) && vy >= 340 && vy <= 470) {
		return "shoulder";
	}
	// Torso / outfit silhouette
	if (vx >= 320 && vx <= 704 && vy >= 320 && vy <= 985) {
		return "body";
	}
	return null;
}

/** True for zones that should capture continuous touch gestures (rubbing/pinching) rather than podium dragging. */
export function isInteractiveTouchZone(zone: CompanionHitZone | null): boolean {
	return zone === "head" || zone === "cheek_l" || zone === "cheek_r" || zone === "glasses";
}

const HEAD_PAT_COOLDOWN_MS = 20_000;

/** Handle a tap/click or cheek-pinch release on a specific anatomical hit zone. */
export function reactToZoneTap(
	zone: CompanionHitZone,
	prevRaw: CompanionStats,
	opts: {
		seed?: number;
		consecutiveCheekPokes?: number;
		nowMs?: number;
	} = {},
): { stats: CompanionStats; reaction: CompanionReaction; bondLeveledUp: boolean } {
	const prev = normalizeCompanionStats(prevRaw);
	const seed = opts.seed ?? 0;
	const nowMs = opts.nowMs ?? 0;
	const prevBondLevel = companionBondProgress(prev.bondXp).level;

	if (zone === "head") {
		const canReward = nowMs === 0 || nowMs - (prev.lastPatRewardAt ?? 0) >= HEAD_PAT_COOLDOWN_MS;
		const next: CompanionStats = {
			...prev,
			headPats: (prev.headPats ?? 0) + 1,
			bondXp: (prev.bondXp ?? 0) + (canReward ? 4 : 0),
			lastPatRewardAt: canReward && nowMs > 0 ? nowMs : prev.lastPatRewardAt,
		};
		const leveled = companionBondProgress(next.bondXp).level > prevBondLevel;
		return {
			stats: next,
			bondLeveledUp: leveled,
			reaction: leveled
				? {
						expression: "happy",
						effect: "heart_burst",
						sfx: "bond_up",
						bubble: pick(BOND_LEVEL_UP_LINES, seed),
						durationMs: 5600,
					}
				: {
						expression: prevBondLevel >= 2 ? "shy" : "happy",
						effect: "heart_burst",
						sfx: "pat",
						bubble: pick(HEAD_TAP_LINES, seed),
						durationMs: 4400,
					},
		};
	}

	if (zone === "cheek_l" || zone === "cheek_r") {
		const pokes = opts.consecutiveCheekPokes ?? 1;
		const next: CompanionStats = {
			...prev,
			cheekPokes: (prev.cheekPokes ?? 0) + 1,
			bondXp: (prev.bondXp ?? 0) + (pokes === 1 ? 2 : 0),
		};
		const leveled = companionBondProgress(next.bondXp).level > prevBondLevel;
		if (pokes >= 3) {
			return {
				stats: next,
				bondLeveledUp: leveled,
				reaction: {
					expression: "pout",
					effect: "warm_glow",
					sfx: "tap",
					bubble: pick(CHEEK_POUT_LINES, seed),
					durationMs: 4800,
				},
			};
		}
		return {
			stats: next,
			bondLeveledUp: leveled,
			reaction: {
				expression: pokes === 2 ? "shy" : "surprised",
				effect: "warm_glow",
				sfx: "tap",
				bubble: pick(CHEEK_POKE_LINES, seed),
				durationMs: 4400,
			},
		};
	}

	if (zone === "glasses") {
		return {
			stats: prev,
			bondLeveledUp: false,
			reaction: {
				expression: "confident",
				effect: "glasses_glint",
				sfx: "glint",
				bubble: pick(GLASSES_TAP_LINES, seed),
				durationMs: 4400,
			},
		};
	}

	if (zone === "shoulder" || zone === "hand") {
		const next: CompanionStats = {
			...prev,
			bondXp: (prev.bondXp ?? 0) + 2,
		};
		const leveled = companionBondProgress(next.bondXp).level > prevBondLevel;
		return {
			stats: next,
			bondLeveledUp: leveled,
			reaction: {
				expression: zone === "hand" ? "happy" : "encourage",
				effect: "sparkle",
				sfx: leveled ? "bond_up" : "tap",
				bubble: leveled ? pick(BOND_LEVEL_UP_LINES, seed) : pick(SHOULDER_HAND_LINES, seed),
				durationMs: 4500,
			},
		};
	}

	return {
		stats: prev,
		bondLeveledUp: false,
		reaction: reactToTap(prev, seed),
	};
}

/** Triggered when a continuous head-pat rub fills the affection gauge to 100%. */
export function reactToHeadPatComplete(
	prevRaw: CompanionStats,
	nowMs = 0,
	seed = 0,
): { stats: CompanionStats; reaction: CompanionReaction; bondLeveledUp: boolean } {
	const prev = normalizeCompanionStats(prevRaw);
	const prevBondLevel = companionBondProgress(prev.bondXp).level;
	const canReward = nowMs === 0 || nowMs - (prev.lastPatRewardAt ?? 0) >= HEAD_PAT_COOLDOWN_MS;
	const next: CompanionStats = {
		...prev,
		headPats: (prev.headPats ?? 0) + 1,
		bondXp: (prev.bondXp ?? 0) + (canReward ? 10 : 2),
		lastPatRewardAt: nowMs > 0 ? nowMs : prev.lastPatRewardAt,
	};
	const leveled = companionBondProgress(next.bondXp).level > prevBondLevel;
	return {
		stats: next,
		bondLeveledUp: leveled,
		reaction: {
			expression: "bliss",
			effect: "heart_burst",
			sfx: leveled ? "bond_up" : "pat",
			bubble: leveled ? pick(BOND_LEVEL_UP_LINES, seed) : pick(HEAD_PAT_BLISS_LINES, seed),
			durationMs: 5600,
		},
	};
}

/** Playful reaction when toggling glasses on or off. */
export function reactToGlassesToggle(
	glassesOn: boolean,
	seed = 0,
): CompanionReaction {
	if (!glassesOn) {
		return {
			expression: "shy",
			effect: "sparkle",
			sfx: "pat",
			bubble: pick(GLASSES_OFF_LINES, seed),
			durationMs: 4600,
		};
	}
	return {
		expression: "confident",
		effect: "glasses_glint",
		sfx: "glint",
		bubble: pick(GLASSES_ON_LINES, seed),
		durationMs: 4600,
	};
}

// ─── Zero-extra-token semantic analyzer for live AI streaming text ─────────

const RE_HAPPY =
	/(太棒了|完全正确|答对了|非常好|很棒|真不错|漂亮|精准|exactly right|spot on|well done|great job|nailed it|you got it|correct!|nicely done)/i;
const RE_ENCOURAGE =
	/(没关系|别急|别灰心|差一点|常见误区|容易混淆|再想想|不妨换个角度|not quite|close,|don't worry|common misconception|tricky|almost there|let's unpack)/i;
const RE_SURPRISED =
	/(没想到|居然|竟然|有意思|反转|直觉相反|惊人|surprising|counterintuitive|plot twist|aha|remarkably|unexpected)/i;
const RE_CONFIDENT =
	/(关键在于|核心原理|总结一下|本质上|进阶|挑战一下|记住这个规律|the key insight|crucially|in essence|to summarize|here's the trick|challenge)/i;

/** Infer the best facial expression + gesture from the latest chunk of AI prose. */
export function analyzeStreamingText(text: string): CompanionExpression {
	const trimmed = text.trim();
	if (!trimmed) return "thinking";
	// Inspect the trailing ~260 characters so expression shifts dynamically as the teacher speaks
	const tail = trimmed.slice(-260);
	if (RE_HAPPY.test(tail)) return "happy";
	if (RE_SURPRISED.test(tail)) return "surprised";
	if (RE_ENCOURAGE.test(tail)) return "encourage";
	if (RE_CONFIDENT.test(tail)) return "confident";
	return "explain";
}

export interface AssistantStreamSnapshot {
	/** Total visible assistant text length of the latest assistant turn (drives lip-sync velocity). */
	textLength: number;
	/** Trailing text slice for zero-token semantic emotion detection. */
	tailText: string;
	/** True when the latest part is an active reasoning block without trailing prose yet. */
	isReasoning: boolean;
	/** Latest settled practice `conclude` call id & outcome, if present in the transcript. */
	latestConclude: { callId: string; outcome: string } | null;
}

/** Extract live streaming speech & practice conclusion signals from LearnHarness's projected view messages. */
export function extractAssistantStreamSnapshot(messages: readonly LhViewMessage[]): AssistantStreamSnapshot {
	let latestConclude: { callId: string; outcome: string } | null = null;
	for (let i = messages.length - 1; i >= 0; i--) {
		const msg = messages[i]!;
		if (msg.role !== "assistant") continue;
		for (let j = msg.parts.length - 1; j >= 0; j--) {
			const part = msg.parts[j]!;
			if (part.type === "tool-conclude" && part.state === "output-available" && typeof part.toolCallId === "string") {
				const src = (part.output && typeof part.output === "object"
					? part.output
					: part.input && typeof part.input === "object"
						? part.input
						: null) as Record<string, unknown> | null;
				const outcome = typeof src?.outcome === "string" ? src.outcome : typeof src?.result === "string" ? src.result : null;
				if (outcome) {
					latestConclude = { callId: part.toolCallId, outcome };
					break;
				}
			}
		}
		if (latestConclude) break;
	}

	// Inspect the most recent assistant message for live streaming text / reasoning
	for (let i = messages.length - 1; i >= 0; i--) {
		const msg = messages[i]!;
		if (msg.role !== "assistant") continue;
		let totalText = "";
		let lastNonEmptyKind: "text" | "reasoning" | "other" = "other";
		for (const part of msg.parts) {
			if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
				totalText += (totalText ? "\n" : "") + part.text;
				lastNonEmptyKind = "text";
			} else if (part.type === "tool-send_to_user" && part.input && typeof part.input === "object") {
				const inp = part.input as Record<string, unknown>;
				const body = typeof inp.text === "string" ? inp.text : typeof inp.message === "string" ? inp.message : "";
				if (body.trim()) {
					totalText += (totalText ? "\n" : "") + body;
					lastNonEmptyKind = "text";
				}
			} else if (part.type === "reasoning" && typeof part.text === "string" && part.text.trim()) {
				lastNonEmptyKind = "reasoning";
			}
		}
		return {
			textLength: totalText.length,
			tailText: totalText.slice(-300),
			isReasoning: lastNonEmptyKind === "reasoning",
			latestConclude,
		};
	}

	return {
		textLength: 0,
		tailText: "",
		isReasoning: false,
		latestConclude,
	};
}

/** Compute learning level & progress toward next level from XP (gentle gamification curve). */
export function companionLevelProgress(xp: number): {
	level: number;
	currentInLevel: number;
	nextLevelCost: number;
	percent: number;
} {
	const safeXp = Math.max(0, Math.floor(xp));
	const step = 100;
	const level = Math.floor(safeXp / step) + 1;
	const currentInLevel = safeXp % step;
	return {
		level,
		currentInLevel,
		nextLevelCost: step,
		percent: Math.round((currentInLevel / step) * 100),
	};
}

// ─── Classroom Podium Roaming State Machine ──────────────────────────────

function clampNum(v: number, lo: number, hi: number): number {
	return Math.max(lo, Math.min(hi, v));
}

/** Deterministic pseudo-random float in [0, 1) from an integer seed. */
function seededUnit(seed: number): number {
	const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
	return x - Math.floor(x);
}

/** Derive the teacher's classroom pacing activity from live companion state. */
export function deriveRoamActivity(args: {
	speaking: boolean;
	expression: CompanionExpression;
	hasReactionOverride: boolean;
}): CompanionRoamActivity {
	if (args.hasReactionOverride) return "reacting";
	if (args.speaking) return "explaining";
	if (args.expression === "thinking") return "thinking";
	return "idle";
}

export function createInitialRoamState(initialX: number): CompanionRoamState {
	return {
		x: initialX,
		targetX: initialX,
		vx: 0,
		facing: -1,
		facingScale: -1,
		phase: "pausing",
		pauseRemaining: 1.6,
		gaitPhase: 0,
		gaitStrength: 0,
		activity: "idle",
		stepCount: 0,
	};
}

export function isOverlappingAvoidZone(
	x: number,
	halfWidth: number,
	avoidZone: CompanionAvoidZone | null,
): boolean {
	if (!avoidZone) return false;
	const pad = halfWidth * 0.65;
	return x + pad > avoidZone.left && x - pad < avoidZone.right;
}

/** Compute the nearest clear horizontal spot outside `avoidZone` within [minX, maxX]. */
export function resolveAvoidTarget(args: {
	currentX: number;
	minX: number;
	maxX: number;
	halfWidth: number;
	avoidZone: CompanionAvoidZone;
}): number {
	const { currentX, minX, maxX, halfWidth, avoidZone } = args;
	const margin = halfWidth * 0.85 + 14;
	const leftSpot = avoidZone.left - margin;
	const rightSpot = avoidZone.right + margin;
	const canLeft = leftSpot >= minX;
	const canRight = rightSpot <= maxX;

	if (canLeft && canRight) {
		return Math.abs(currentX - leftSpot) <= Math.abs(currentX - rightSpot) ? leftSpot : rightSpot;
	}
	if (canLeft) return leftSpot;
	if (canRight) return rightSpot;
	// Fallback on narrow screens: pick whichever edge is further from the avoid zone center
	const zoneMid = (avoidZone.left + avoidZone.right) * 0.5;
	return currentX <= zoneMid ? minX : maxX;
}

/** Choose a natural next classroom waypoint along [minX, maxX]. */
export function pickNextRoamTarget(args: {
	currentX: number;
	minX: number;
	maxX: number;
	activity: CompanionRoamActivity;
	avoidZone: CompanionAvoidZone | null;
	halfWidth: number;
	seed: number;
}): number {
	const { currentX, minX, maxX, activity, avoidZone, halfWidth, seed } = args;
	const span = Math.max(0, maxX - minX);
	if (span < 32) return (minX + maxX) * 0.5;

	if (avoidZone && isOverlappingAvoidZone(currentX, halfWidth, avoidZone)) {
		return resolveAvoidTarget({ currentX, minX, maxX, halfWidth, avoidZone });
	}

	const r1 = seededUnit(seed * 3 + 1);
	const r2 = seededUnit(seed * 3 + 2);
	const mid = (minX + maxX) * 0.5;

	let minStride = 110;
	let maxStride = 300;
	if (activity === "explaining") {
		minStride = 140;
		maxStride = Math.min(400, span * 0.62);
	} else if (activity === "thinking") {
		minStride = 75;
		maxStride = Math.min(200, span * 0.34);
	} else {
		minStride = 110;
		maxStride = Math.min(340, span * 0.52);
	}
	maxStride = Math.max(minStride, maxStride);

	// Prefer walking back toward the opposite side if near an edge
	let dir: 1 | -1;
	if (currentX - minX < Math.min(120, span * 0.22)) {
		dir = 1;
	} else if (maxX - currentX < Math.min(120, span * 0.22)) {
		dir = -1;
	} else if (activity === "thinking") {
		dir = seed % 2 === 0 ? 1 : -1;
	} else {
		// Slight bias toward crossing center so she paces naturally across the podium
		const biasRight = currentX < mid ? 0.65 : 0.35;
		dir = r1 < biasRight ? 1 : -1;
	}

	const dist = minStride + r2 * (maxStride - minStride);
	let candidate = clampNum(currentX + dir * dist, minX, maxX);

	if (Math.abs(candidate - currentX) < 40) {
		candidate = clampNum(currentX - dir * dist, minX, maxX);
	}

	if (avoidZone && isOverlappingAvoidZone(candidate, halfWidth, avoidZone)) {
		return resolveAvoidTarget({ currentX: candidate, minX, maxX, halfWidth, avoidZone });
	}

	return candidate;
}

function pauseDurationForActivity(activity: CompanionRoamActivity, seed: number): number {
	const r = seededUnit(seed * 7 + 5);
	switch (activity) {
		case "explaining":
			return 2.2 + r * 2.0; // Pause periodically to gesture & explain
		case "thinking":
			return 1.0 + r * 1.1; // Gentle contemplative pacing
		case "idle":
			return 4.5 + r * 4.0; // Relaxed occasional stroll
		case "reacting":
			return 1.2;
	}
}

function maxSpeedForActivity(activity: CompanionRoamActivity, dodging: boolean): number {
	if (dodging) return 145;
	switch (activity) {
		case "explaining":
			return 64;
		case "thinking":
			return 42;
		case "idle":
			return 52;
		case "reacting":
			return 0;
	}
}

/** Advance the classroom podium roaming controller by `dt` seconds (pure, deterministic). */
export function stepCompanionRoam(
	prev: CompanionRoamState,
	input: CompanionRoamStepInput,
	dtRaw: number,
): CompanionRoamState {
	const dt = clampNum(dtRaw, 0, 0.08);
	const minX = Math.min(input.minX, input.maxX);
	const maxX = Math.max(input.minX, input.maxX);
	const center = (minX + maxX) * 0.5;
	const clampedX = clampNum(prev.x, minX, maxX);

	// 1. User drag overrides autonomous locomotion cleanly
	if (input.dragging) {
		const nextFacingScale =
			prev.facingScale + clampNum(prev.facing - prev.facingScale, -dt * 11, dt * 11);
		return {
			...prev,
			x: clampedX,
			targetX: clampedX,
			vx: 0,
			facingScale: nextFacingScale,
			phase: "dragging",
			gaitStrength: Math.max(0, prev.gaitStrength - dt * 6),
			activity: input.activity,
		};
	}

	const overlappingAvoid = isOverlappingAvoidZone(clampedX, input.halfWidth, input.avoidZone);

	// 2. User-pinned freeze (still allows smooth deceleration & facing toward center)
	if (input.paused) {
		const decelVx = prev.vx * Math.exp(-dt * 10);
		const vx = Math.abs(decelVx) < 1 ? 0 : decelVx;
		const x = clampNum(clampedX + vx * dt, minX, maxX);
		const facingScale =
			prev.facingScale + clampNum(prev.facing - prev.facingScale, -dt * 11, dt * 11);
		return {
			...prev,
			x,
			targetX: x,
			vx,
			facingScale,
			phase: "pinned",
			gaitStrength: Math.max(0, prev.gaitStrength - dt * 5),
			activity: input.activity,
		};
	}

	let targetX = clampNum(prev.targetX, minX, maxX);
	let phase: CompanionRoamPhase = prev.phase === "dragging" || prev.phase === "pinned" ? "pausing" : prev.phase;
	let pauseRemaining = prev.pauseRemaining;
	let stepCount = prev.stepCount;
	let facing: 1 | -1 = prev.facing;

	// 3. Typing dodge takes priority when user is typing in an overlapping input/quiz box
	if (overlappingAvoid && input.avoidZone) {
		const safeTarget = resolveAvoidTarget({
			currentX: clampedX,
			minX,
			maxX,
			halfWidth: input.halfWidth,
			avoidZone: input.avoidZone,
		});
		if (Math.abs(safeTarget - clampedX) > 10) {
			targetX = safeTarget;
			phase = "walking";
			pauseRemaining = 0;
		}
	} else if (input.activity === "reacting" || input.hovered) {
		// Stop immediately on quiz/tap reactions or direct hover so user can interact comfortably
		phase = "pausing";
		targetX = clampedX;
		pauseRemaining = Math.max(pauseRemaining, input.activity === "reacting" ? 0.9 : 0.5);
		// Politely face toward the center of the classroom while reacting
		if (input.activity === "reacting") {
			facing = clampedX >= center ? -1 : 1;
		}
	} else {
		// Normal classroom pacing state transitions
		if (prev.activity !== input.activity && (input.activity === "explaining" || input.activity === "thinking")) {
			// When transitioning into explaining/thinking, shorten long idle waits so she comes alive promptly
			pauseRemaining = Math.min(pauseRemaining, 0.9);
		}

		if (phase === "pausing") {
			pauseRemaining -= dt;
			if (pauseRemaining <= 0) {
				stepCount += 1;
				targetX = pickNextRoamTarget({
					currentX: clampedX,
					minX,
					maxX,
					activity: input.activity,
					avoidZone: input.avoidZone,
					halfWidth: input.halfWidth,
					seed: stepCount,
				});
				if (Math.abs(targetX - clampedX) > 16) {
					phase = "walking";
				} else {
					pauseRemaining = pauseDurationForActivity(input.activity, stepCount);
				}
			}
		}
	}

	// 4. Integrate velocity & position smoothly
	let vx = prev.vx;
	let x = clampedX;

	if (phase === "walking") {
		const dx = targetX - x;
		const absDx = Math.abs(dx);
		if (absDx <= 4 && Math.abs(vx) < 16) {
			x = targetX;
			vx = 0;
			phase = "pausing";
			stepCount += 1;
			pauseRemaining = pauseDurationForActivity(input.activity, stepCount);
			// Face gently toward the center of the viewport when stopping to talk
			facing = x >= center ? -1 : 1;
		} else {
			const maxSpeed = maxSpeedForActivity(input.activity, overlappingAvoid);
			// Smooth arrival ramp over the final ~55px so stops feel weighted and natural
			const desiredSpeed = Math.min(maxSpeed, Math.max(18, absDx * 1.9));
			const desiredVx = Math.sign(dx) * desiredSpeed;
			const accelRate = overlappingAvoid ? 9.5 : 5.5;
			vx = vx + (desiredVx - vx) * (1 - Math.exp(-dt * accelRate));
			x = clampNum(x + vx * dt, minX, maxX);
			if (Math.abs(vx) > 6) {
				facing = vx > 0 ? 1 : -1;
			}
			// If clamped at viewport boundary while pushing into it, settle cleanly
			if ((x <= minX + 0.5 && dx < 0) || (x >= maxX - 0.5 && dx > 0)) {
				vx = 0;
				phase = "pausing";
				stepCount += 1;
				pauseRemaining = pauseDurationForActivity(input.activity, stepCount);
				facing = x >= center ? -1 : 1;
			}
		}
	} else {
		vx = vx * Math.exp(-dt * 11);
		if (Math.abs(vx) < 0.8) vx = 0;
		x = clampNum(x + vx * dt, minX, maxX);
	}

	// 5. Advance gait cycle strictly proportional to real distance traveled (zero foot-sliding)
	const speed = Math.abs(vx);
	const gaitPhase = (prev.gaitPhase + speed * dt * 0.095) % (Math.PI * 2);
	const targetGaitStrength = clampNum(speed / 44, 0, 1);
	const gaitStrength =
		prev.gaitStrength + (targetGaitStrength - prev.gaitStrength) * (1 - Math.exp(-dt * 10));

	// 6. Smooth crisp horizontal turn (~0.18s)
	const facingScale =
		prev.facingScale + clampNum(facing - prev.facingScale, -dt * 11, dt * 11);

	return {
		x,
		targetX,
		vx,
		facing,
		facingScale,
		phase,
		pauseRemaining,
		gaitPhase,
		gaitStrength,
		activity: input.activity,
		stepCount,
	};
}
