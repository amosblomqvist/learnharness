"use client";

// The pending and answered question cards both use this, so they always agree.
// Measuring (off-screen, once per question and font) is separate from deciding
// (pure arithmetic per width), so a resize never forces layout.

import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import {
	createProbeHost,
	measureQuestionLayout,
	onFontsLoaded,
	questionContentFingerprint,
	questionContentReady,
	solveMeasured,
	type QuestionLayout,
	type QuestionMeasure,
	type QuestionParts,
} from "@/components/question-layout";

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** px; null = adaptation off. */
export interface QuestionLayoutRequest {
	// Transcript width less chrome.
	available: number;
	// 46rem container less chrome.
	base: number;
	// 23rem.
	floor: number;
	// Font family + size: a change re-measures.
	key: string;
}

export function sameLayout(a: QuestionLayout | null, b: QuestionLayout | null): boolean {
	if (a === null || b === null) return a === b;
	if (a.kind === "stacked" || b.kind === "stacked") return a.kind === b.kind && a.width === b.width;
	return a.question === b.question && a.answer === b.answer;
}

// Keyed per question, card kind and font, never per width, so a resize only decides.
type Measured = { measure: QuestionMeasure; content: string };
const measured = new Map<string, Measured>();
const MEASURED_MAX = 256;
function remember(key: string, entry: Measured) {
	measured.delete(key);
	measured.set(key, entry);
	if (measured.size > MEASURED_MAX) measured.delete(measured.keys().next().value!);
}

export interface LiveQuestion {
	root: HTMLElement;
	// May be display: contents.
	question: HTMLElement;
	options: HTMLElement | null;
	// Boxes whose height change at an unchanged width is late content.
	observe: (HTMLElement | null)[];
}

export interface UseQuestionLayout {
	cacheId: string;
	// null = adaptation off (or not yet near the screen).
	request: QuestionLayoutRequest | null;
	// A different identity re-solves.
	identity: unknown;
	live: () => LiveQuestion | null;
	// Default: the live parts + confidence.
	parts: (live: LiveQuestion) => QuestionParts;
	onLayout?: (layout: QuestionLayout | null) => void;
	// Called just before columns ⇄ stacked switches, while the DOM still shows the old one.
	onSwitch?: (from: QuestionLayout | null, to: QuestionLayout | null) => void;
}

const arrangement = (l: QuestionLayout | null) => (l?.kind === "columns" ? "columns" : "stacked");

export function useQuestionLayout({ cacheId, request, identity, live, parts, onLayout, onSwitch }: UseQuestionLayout): QuestionLayout | null {
	const [layout, setLayout] = useState<QuestionLayout | null>(null);
	const [contentVersion, bumpContent] = useReducer((n: number) => n + 1, 0);
	const onLayoutRef = useRef(onLayout);
	onLayoutRef.current = onLayout;
	const onSwitchRef = useRef(onSwitch);
	onSwitchRef.current = onSwitch;
	const liveRef = useRef(live);
	liveRef.current = live;
	const partsRef = useRef(parts);
	partsRef.current = parts;
	const layoutRef = useRef<QuestionLayout | null>(null);
	// A content bump means the content changed since the last solve: re-measure.
	const seenVersionRef = useRef(contentVersion);
	const staleRef = useRef(false);
	const hostRef = useRef<HTMLElement | null>(null);
	// Set while a measurement waits on rich content or fonts, so whatever settles
	// it (even a font failure) brings the solve back.
	const deferredRef = useRef(false);
	const enabled = !!request;
	useIsoLayoutEffect(() => {
		let next: QuestionLayout | null = null;
		const now = liveRef.current();
		if (request && now) {
			const key = `${cacheId}|${request.base}|${request.floor}|${request.key}`;
			if (contentVersion !== seenVersionRef.current) {
				seenVersionRef.current = contentVersion;
				staleRef.current = true;
			}
			const host = () => {
				if (!hostRef.current || hostRef.current.parentNode !== now.root) hostRef.current = createProbeHost(now.root);
				return hostRef.current;
			};
			const content = questionContentFingerprint(now);
			const known = measured.get(key);
			if (!staleRef.current && known && known.content === content) {
				deferredRef.current = false;
				next = solveMeasured(known.measure, request);
			} else if (!questionContentReady(now)) {
				// Not settled yet: the settling signal brings us back. Meanwhile, reuse old
				// measurements, or fall back to stacked if the columns no longer fit.
				deferredRef.current = true;
				const current = layoutRef.current;
				if (known) next = solveMeasured(known.measure, request);
				else if (current && current.kind === "columns" && current.width > request.available + 0.5) {
					next = { kind: "stacked", width: Math.max(request.base, Math.min(current.width, request.available)), binding: true };
				} else return;
			} else {
				deferredRef.current = false;
				const result = measureQuestionLayout(partsRef.current(now), request, host());
				next = result.layout;
				staleRef.current = false;
				remember(key, { measure: result.measure, content });
			}
		}
		if (sameLayout(layoutRef.current, next)) return;
		if (arrangement(layoutRef.current) !== arrangement(next)) onSwitchRef.current?.(layoutRef.current, next);
		layoutRef.current = next;
		// Same commit for both: a caller's width and the columns land together.
		setLayout(next);
		onLayoutRef.current?.(next);
		// Deps are the request's fields, not its identity.
	}, [identity, cacheId, enabled, request?.available, request?.base, request?.floor, request?.key, contentVersion]);
	useEffect(() => () => {
		onLayoutRef.current?.(null);
		hostRef.current?.remove();
		hostRef.current = null;
	}, []);
	// Late content: a height change at an unchanged width (our own width changes
	// always move the width).
	useEffect(() => {
		if (!enabled) return;
		const now = liveRef.current();
		if (!now) return;
		const seen = new Map<Element, { w: number; h: number }>();
		let frame = 0;
		const schedule = () => {
			if (frame) return;
			frame = requestAnimationFrame(() => { frame = 0; bumpContent(); });
		};
		const ro = new ResizeObserver((entries) => {
			for (const entry of entries) {
				const { width: w, height: h } = entry.contentRect;
				const last = seen.get(entry.target);
				seen.set(entry.target, { w, h });
				if (last && Math.abs(last.w - w) < 0.5 && Math.abs(last.h - h) > 0.5) schedule();
			}
		});
		for (const el of now.observe) if (el) ro.observe(el);
		const fonts = document.fonts;
		const offFonts = onFontsLoaded(fonts, schedule);
		// A deferred solve retries when fonts stop loading, even if nothing new loaded.
		let alive = true;
		const onFontsSettled = () => { if (alive && deferredRef.current && fonts.status !== "loading") schedule(); };
		fonts.addEventListener("loadingdone", onFontsSettled);
		fonts.addEventListener("loadingerror", onFontsSettled);
		void fonts.ready.then(onFontsSettled, onFontsSettled);
		// Images with fixed sizes finish loading without changing height.
		const root = now.root;
		const onLoad = (e: Event) => { if ((e.target as Element | null)?.tagName === "IMG") schedule(); };
		root.addEventListener("load", onLoad, true);
		root.addEventListener("error", onLoad, true);
		return () => {
			alive = false;
			ro.disconnect();
			offFonts();
			fonts.removeEventListener("loadingdone", onFontsSettled);
			fonts.removeEventListener("loadingerror", onFontsSettled);
			root.removeEventListener("load", onLoad, true);
			root.removeEventListener("error", onLoad, true);
			if (frame) cancelAnimationFrame(frame);
		};
		// Re-observe on a layout switch in case a caller's boxes changed.
	}, [enabled, identity, layout?.kind]);
	return layout;
}
