"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
	INITIAL_COMPANION_STATS,
	analyzeStreamingText,
	extractAssistantStreamSnapshot,
	normalizeCompanionStats,
	reactToGlassesToggle,
	reactToHeadPatComplete,
	reactToPracticeOutcome,
	reactToQuizAnswer,
	reactToTap,
	reactToZoneTap,
	type CompanionDockMode,
	type CompanionEffect,
	type CompanionExpression,
	type CompanionHitZone,
	type CompanionReaction,
	type CompanionRenderEngine,
	type CompanionStats,
	type LhViewMessage,
	type QuestionAnswerData,
} from "@/src/core";
import { playCompanionSfx } from "./companion-sfx";

const PREFS_KEY = "lh.companion.prefs.v2";
const LEGACY_PREFS_KEY = "lh.companion.prefs.v1";
const STATS_KEY = "lh.companion.stats.v1";

interface CompanionPrefs {
	open: boolean;
	dockMode: CompanionDockMode;
	engine: CompanionRenderEngine;
	muted: boolean;
	cubismUrl: string;
	roamPaused: boolean;
	roamSizeIdx: number;
	glassesOn: boolean;
}

const DEFAULT_PREFS: CompanionPrefs = {
	open: true,
	dockMode: "roam",
	engine: "layered",
	muted: false,
	cubismUrl: "/companion/cubism/model.model3.json",
	roamPaused: false,
	roamSizeIdx: 1,
	glassesOn: true,
};

function isValidDockMode(v: unknown): v is CompanionDockMode {
	return v === "roam" || v === "panel" || v === "floating";
}

function nextDockMode(mode: CompanionDockMode): CompanionDockMode {
	if (mode === "roam") return "panel";
	if (mode === "panel") return "floating";
	return "roam";
}

function readCompanionPrefs(): CompanionPrefs {
	if (typeof window === "undefined") return DEFAULT_PREFS;
	try {
		const rawV2 = window.localStorage.getItem(PREFS_KEY);
		if (rawV2) {
			const parsed = JSON.parse(rawV2) as Partial<CompanionPrefs>;
			return {
				...DEFAULT_PREFS,
				...parsed,
				dockMode: isValidDockMode(parsed.dockMode) ? parsed.dockMode : DEFAULT_PREFS.dockMode,
				roamSizeIdx:
					typeof parsed.roamSizeIdx === "number" && Number.isFinite(parsed.roamSizeIdx)
						? Math.max(0, Math.min(2, Math.floor(parsed.roamSizeIdx)))
						: DEFAULT_PREFS.roamSizeIdx,
				glassesOn: typeof parsed.glassesOn === "boolean" ? parsed.glassesOn : DEFAULT_PREFS.glassesOn,
			};
		}
		const rawV1 = window.localStorage.getItem(LEGACY_PREFS_KEY);
		if (rawV1) {
			const legacy = JSON.parse(rawV1) as Partial<CompanionPrefs>;
			return {
				...DEFAULT_PREFS,
				open: typeof legacy.open === "boolean" ? legacy.open : DEFAULT_PREFS.open,
				engine: legacy.engine === "cubism" ? "cubism" : "layered",
				muted: typeof legacy.muted === "boolean" ? legacy.muted : DEFAULT_PREFS.muted,
				cubismUrl:
					typeof legacy.cubismUrl === "string" && legacy.cubismUrl ? legacy.cubismUrl : DEFAULT_PREFS.cubismUrl,
				dockMode: "roam",
			};
		}
		return DEFAULT_PREFS;
	} catch {
		return DEFAULT_PREFS;
	}
}

function readStatsStorage(): CompanionStats {
	if (typeof window === "undefined") return INITIAL_COMPANION_STATS;
	try {
		const raw = window.localStorage.getItem(STATS_KEY);
		if (!raw) return INITIAL_COMPANION_STATS;
		return normalizeCompanionStats(JSON.parse(raw) as Partial<CompanionStats>);
	} catch {
		return INITIAL_COMPANION_STATS;
	}
}

export interface UseCompanionArgs {
	chatId: string;
	messages: readonly LhViewMessage[];
	status: "ready" | "submitted" | "streaming" | "error";
	busy: boolean;
	/** True while local TTS audio is actively playing (keeps teacher in speaking/explain pose). */
	audioSpeaking?: boolean;
	/** Optional callback fired whenever a companion encouragement bubble appears. */
	onBubble?: (bubble: string) => void;
}

export function useCompanion({ chatId, messages, status, busy, audioSpeaking = false, onBubble }: UseCompanionArgs) {
	const [prefs, setPrefs] = useState<CompanionPrefs>(DEFAULT_PREFS);
	const [stats, setStats] = useState<CompanionStats>(INITIAL_COMPANION_STATS);
	const [hydrated, setHydrated] = useState(false);
	const [focusOpen, setFocusOpen] = useState(false);

	// Reaction override (quiz right/wrong, practice conclude, manual preview, touch zones)
	const [overrideExpr, setOverrideExpr] = useState<CompanionExpression | null>(null);
	const [bubble, setBubble] = useState<string | null>(null);
	const [effect, setEffect] = useState<CompanionEffect>("none");
	const [effectTick, setEffectTick] = useState(0);
	const [speechPulse, setSpeechPulse] = useState(0);

	const overrideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const bubbleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const lastTextLenRef = useRef(0);
	const seenConcludeIdRef = useRef<string | null>(null);
	const tapCountRef = useRef(0);
	const cheekBurstRef = useRef<{ count: number; lastTs: number }>({ count: 0, lastTs: 0 });
	const mutedRef = useRef(prefs.muted);
	mutedRef.current = prefs.muted;
	const onBubbleRef = useRef(onBubble);
	onBubbleRef.current = onBubble;

	// Hydrate prefs & stats on mount (hydration-safe)
	useEffect(() => {
		setPrefs(readCompanionPrefs());
		setStats(readStatsStorage());
		setHydrated(true);
	}, []);

	// Persist prefs & stats when updated
	useEffect(() => {
		if (!hydrated) return;
		try {
			window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
		} catch {
			/* ignore storage quota */
		}
	}, [prefs, hydrated]);

	useEffect(() => {
		if (!hydrated) return;
		try {
			window.localStorage.setItem(STATS_KEY, JSON.stringify(stats));
		} catch {
			/* ignore storage quota */
		}
	}, [stats, hydrated]);

	const latestMessagesRef = useRef(messages);
	latestMessagesRef.current = messages;

	// Reset stream tracking when switching sessions
	useEffect(() => {
		const snap = extractAssistantStreamSnapshot(latestMessagesRef.current);
		lastTextLenRef.current = snap.textLength;
		seenConcludeIdRef.current = snap.latestConclude?.callId ?? null;
	}, [chatId]);

	const applyReaction = useCallback((reaction: CompanionReaction) => {
		if (overrideTimerRef.current) clearTimeout(overrideTimerRef.current);
		if (bubbleTimerRef.current) clearTimeout(bubbleTimerRef.current);

		setOverrideExpr(reaction.expression);
		if (reaction.effect !== "none") {
			setEffect(reaction.effect);
			setEffectTick((t) => t + 1);
		}
		if (reaction.sfx !== "none") {
			playCompanionSfx(reaction.sfx, mutedRef.current);
		}
		if (reaction.bubble) {
			setBubble(reaction.bubble);
			onBubbleRef.current?.(reaction.bubble);
			bubbleTimerRef.current = setTimeout(() => setBubble(null), reaction.durationMs);
		}
		overrideTimerRef.current = setTimeout(() => {
			setOverrideExpr(null);
		}, reaction.durationMs);
	}, []);

	useEffect(() => {
		return () => {
			if (overrideTimerRef.current) clearTimeout(overrideTimerRef.current);
			if (bubbleTimerRef.current) clearTimeout(bubbleTimerRef.current);
		};
	}, []);

	// Observe live streaming transcript & practice conclusions
	const streamSnap = extractAssistantStreamSnapshot(messages);

	useEffect(() => {
		if (status === "streaming" && streamSnap.textLength > lastTextLenRef.current) {
			setSpeechPulse((p) => p + 1);
		}
		lastTextLenRef.current = streamSnap.textLength;
	}, [status, streamSnap.textLength]);

	useEffect(() => {
		const conclude = streamSnap.latestConclude;
		if (!conclude || conclude.callId === seenConcludeIdRef.current) return;
		seenConcludeIdRef.current = conclude.callId;
		setStats((prev) => {
			const { stats: next, reaction } = reactToPracticeOutcome(conclude.outcome, prev, prev.answered);
			applyReaction(reaction);
			return next;
		});
	}, [streamSnap.latestConclude, applyReaction]);

	const notifyQuizAnswer = useCallback(
		(answer: QuestionAnswerData) => {
			setStats((prev) => {
				const { stats: next, reaction } = reactToQuizAnswer(answer, prev, Date.now());
				applyReaction(reaction);
				return next;
			});
		},
		[applyReaction],
	);

	const handleTap = useCallback(() => {
		tapCountRef.current += 1;
		const reaction = reactToTap(stats, tapCountRef.current);
		applyReaction(reaction);
	}, [stats, applyReaction]);

	const handleTapZone = useCallback(
		(zone: CompanionHitZone) => {
			tapCountRef.current += 1;
			const now = Date.now();
			let consecutiveCheekPokes = 0;
			if (zone === "cheek_l" || zone === "cheek_r") {
				if (now - cheekBurstRef.current.lastTs < 6500) {
					cheekBurstRef.current.count += 1;
				} else {
					cheekBurstRef.current.count = 1;
				}
				cheekBurstRef.current.lastTs = now;
				consecutiveCheekPokes = cheekBurstRef.current.count;
			}
			setStats((prev) => {
				const { stats: next, reaction } = reactToZoneTap(zone, prev, {
					seed: tapCountRef.current,
					consecutiveCheekPokes,
					nowMs: now,
				});
				applyReaction(reaction);
				return next;
			});
		},
		[applyReaction],
	);

	const handleHeadPatComplete = useCallback(() => {
		tapCountRef.current += 1;
		const now = Date.now();
		setStats((prev) => {
			const { stats: next, reaction } = reactToHeadPatComplete(prev, now, tapCountRef.current);
			applyReaction(reaction);
			return next;
		});
	}, [applyReaction]);

	const toggleGlasses = useCallback(() => {
		tapCountRef.current += 1;
		setPrefs((prev) => {
			const nextOn = !prev.glassesOn;
			const reaction = reactToGlassesToggle(nextOn, tapCountRef.current);
			applyReaction(reaction);
			return { ...prev, glassesOn: nextOn };
		});
	}, [applyReaction]);

	const triggerPreviewExpression = useCallback(
		(expr: CompanionExpression) => {
			const eff: CompanionEffect =
				expr === "happy"
					? "sparkle"
					: expr === "bliss" || expr === "shy"
						? "heart_burst"
						: expr === "confident"
							? "glasses_glint"
							: expr === "encourage" || expr === "pout"
								? "warm_glow"
								: "none";
			applyReaction({
				expression: expr,
				effect: eff,
				sfx: expr === "happy" ? "correct" : expr === "bliss" ? "pat" : expr === "confident" ? "glint" : "tap",
				bubble: null,
				durationMs: 4200,
			});
		},
		[applyReaction],
	);

	// Derive live expression when no temporary reaction override is active
	const streamSpeaking = status === "streaming" && !streamSnap.isReasoning && streamSnap.textLength > 0;
	const speaking = streamSpeaking || audioSpeaking;
	let derivedExpression: CompanionExpression = "neutral";
	if (status === "submitted" || (busy && streamSnap.isReasoning)) {
		derivedExpression = "thinking";
	} else if (streamSpeaking) {
		derivedExpression = analyzeStreamingText(streamSnap.tailText);
	} else if (audioSpeaking) {
		derivedExpression = "explain";
	}

	const expression = overrideExpr ?? derivedExpression;

	return {
		open: prefs.open,
		dockMode: prefs.dockMode,
		engine: prefs.engine,
		muted: prefs.muted,
		cubismUrl: prefs.cubismUrl,
		roamPaused: prefs.roamPaused,
		roamSizeIdx: prefs.roamSizeIdx,
		glassesOn: prefs.glassesOn,
		focusOpen,
		stats,
		expression,
		speaking,
		hasReactionOverride: overrideExpr !== null,
		speechPulse,
		bubble,
		effect,
		effectTick,
		setOpen: (open: boolean) => setPrefs((p) => ({ ...p, open })),
		toggleOpen: () => setPrefs((p) => ({ ...p, open: !p.open })),
		setDockMode: (dockMode: CompanionDockMode) => setPrefs((p) => ({ ...p, dockMode })),
		toggleDockMode: () => setPrefs((p) => ({ ...p, dockMode: nextDockMode(p.dockMode) })),
		toggleRoamPaused: () => setPrefs((p) => ({ ...p, roamPaused: !p.roamPaused })),
		cycleRoamSize: () => setPrefs((p) => ({ ...p, roamSizeIdx: (p.roamSizeIdx + 1) % 3 })),
		setEngine: (engine: CompanionRenderEngine) => setPrefs((p) => ({ ...p, engine })),
		toggleMuted: () => setPrefs((p) => ({ ...p, muted: !p.muted })),
		setCubismUrl: (cubismUrl: string) => setPrefs((p) => ({ ...p, cubismUrl })),
		toggleGlasses,
		openFocus: () => setFocusOpen(true),
		closeFocus: () => setFocusOpen(false),
		dismissBubble: () => setBubble(null),
		notifyQuizAnswer,
		handleTap,
		handleTapZone,
		handleHeadPatComplete,
		triggerPreviewExpression,
	};
}
