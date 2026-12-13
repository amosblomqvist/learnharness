"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
	INITIAL_COMPANION_STATS,
	analyzeStreamingText,
	extractAssistantStreamSnapshot,
	reactToPracticeOutcome,
	reactToQuizAnswer,
	reactToTap,
	type CompanionDockMode,
	type CompanionEffect,
	type CompanionExpression,
	type CompanionReaction,
	type CompanionRenderEngine,
	type CompanionStats,
	type LhViewMessage,
	type QuestionAnswerData,
} from "@/src/core";
import { playCompanionSfx } from "./companion-sfx";

const PREFS_KEY = "lh.companion.prefs.v1";
const STATS_KEY = "lh.companion.stats.v1";

interface CompanionPrefs {
	open: boolean;
	dockMode: CompanionDockMode;
	engine: CompanionRenderEngine;
	muted: boolean;
	cubismUrl: string;
}

const DEFAULT_PREFS: CompanionPrefs = {
	open: true,
	dockMode: "panel",
	engine: "layered",
	muted: false,
	cubismUrl: "/companion/cubism/model.model3.json",
};

function readJsonStorage<T>(key: string, fallback: T): T {
	if (typeof window === "undefined") return fallback;
	try {
		const raw = window.localStorage.getItem(key);
		if (!raw) return fallback;
		return { ...fallback, ...(JSON.parse(raw) as Partial<T>) };
	} catch {
		return fallback;
	}
}

export interface UseCompanionArgs {
	chatId: string;
	messages: readonly LhViewMessage[];
	status: "ready" | "submitted" | "streaming" | "error";
	busy: boolean;
}

export function useCompanion({ chatId, messages, status, busy }: UseCompanionArgs) {
	const [prefs, setPrefs] = useState<CompanionPrefs>(DEFAULT_PREFS);
	const [stats, setStats] = useState<CompanionStats>(INITIAL_COMPANION_STATS);
	const [hydrated, setHydrated] = useState(false);

	// Reaction override (quiz right/wrong, practice conclude, manual preview, tap)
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
	const mutedRef = useRef(prefs.muted);
	mutedRef.current = prefs.muted;

	// Hydrate prefs & stats on mount (hydration-safe)
	useEffect(() => {
		setPrefs(readJsonStorage(PREFS_KEY, DEFAULT_PREFS));
		setStats(readJsonStorage(STATS_KEY, INITIAL_COMPANION_STATS));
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

	// Reset stream tracking when switching sessions (avoid replaying old conclude reactions)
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
			bubbleTimerRef.current = setTimeout(() => setBubble(null), reaction.durationMs);
		}
		overrideTimerRef.current = setTimeout(() => {
			setOverrideExpr(null);
		}, reaction.durationMs);
	}, []);

	// Cleanup timers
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

	const triggerPreviewExpression = useCallback(
		(expr: CompanionExpression) => {
			applyReaction({
				expression: expr,
				effect: expr === "happy" ? "sparkle" : expr === "encourage" ? "warm_glow" : "none",
				sfx: expr === "happy" ? "correct" : "tap",
				bubble: null,
				durationMs: 4000,
			});
		},
		[applyReaction],
	);

	// Derive live expression when no temporary reaction override is active
	const speaking = status === "streaming" && !streamSnap.isReasoning && streamSnap.textLength > 0;
	let derivedExpression: CompanionExpression = "neutral";
	if (status === "submitted" || (busy && streamSnap.isReasoning)) {
		derivedExpression = "thinking";
	} else if (speaking) {
		derivedExpression = analyzeStreamingText(streamSnap.tailText);
	}

	const expression = overrideExpr ?? derivedExpression;

	return {
		open: prefs.open,
		dockMode: prefs.dockMode,
		engine: prefs.engine,
		muted: prefs.muted,
		cubismUrl: prefs.cubismUrl,
		stats,
		expression,
		speaking,
		speechPulse,
		bubble,
		effect,
		effectTick,
		setOpen: (open: boolean) => setPrefs((p) => ({ ...p, open })),
		toggleOpen: () => setPrefs((p) => ({ ...p, open: !p.open })),
		toggleDockMode: () =>
			setPrefs((p) => ({ ...p, dockMode: p.dockMode === "panel" ? "floating" : "panel" })),
		setEngine: (engine: CompanionRenderEngine) => setPrefs((p) => ({ ...p, engine })),
		toggleMuted: () => setPrefs((p) => ({ ...p, muted: !p.muted })),
		setCubismUrl: (cubismUrl: string) => setPrefs((p) => ({ ...p, cubismUrl })),
		dismissBubble: () => setBubble(null),
		notifyQuizAnswer,
		handleTap,
		triggerPreviewExpression,
	};
}
