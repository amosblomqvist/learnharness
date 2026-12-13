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
	| "explain";

export type CompanionEffect =
	| "none"
	| "sparkle"
	| "streak_burst"
	| "warm_glow"
	| "idea_ping";

export type CompanionSfxCue = "none" | "correct" | "streak" | "encourage" | "tap";

export type CompanionRenderEngine = "layered" | "cubism";
export type CompanionDockMode = "panel" | "floating";

export interface CompanionStats {
	streak: number;
	bestStreak: number;
	answered: number;
	correct: number;
	xp: number;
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
		const stats: CompanionStats = {
			streak: nextStreak,
			bestStreak: Math.max(prev.bestStreak, nextStreak),
			answered: prev.answered + 1,
			correct: prev.correct + 1,
			xp: prev.xp + 15 + bonus,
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
			streak: nextStreak,
			bestStreak: Math.max(prev.bestStreak, nextStreak),
			answered: prev.answered + 1,
			correct: prev.correct + 1,
			xp: prev.xp + 25 + Math.min(nextStreak * 5, 25),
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
						: "这道实战练习完整拿下！思路非常清晰！",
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
				bubble: "已经攻克一大半啦！把最后这一步记牢就彻底稳了～",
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
			bubble: "这题确实有挑战性，对照参考解法复盘一遍收获最大！",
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
