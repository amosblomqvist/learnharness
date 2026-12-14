import { useCallback, useEffect, useRef, type RefObject } from "react";
import { messageAnchorId, type TutorCitation } from "@/src/core";
import { scrollSessionTarget, type SessionScrollContext } from "./session-navigation";
import { resolveCitationRange, sourceElements } from "./selection-text";

/**
 * Where a citation's words live in the transcript, shown with the CSS Custom
 * Highlight API (the same mechanism session find uses) so the transcript's
 * React-owned markup is never touched.
 */

type HighlightRegistry = { set(name: string, highlight: unknown): void; delete(name: string): boolean };

function registry(): HighlightRegistry | null {
	const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS;
	return css?.highlights && typeof (globalThis as { Highlight?: unknown }).Highlight === "function" ? css.highlights : null;
}

/** ::highlight() rules ship in an injected <style>, never globals.css —
 *  the PostCSS/Tailwind pipeline rejects the pseudo-element (session find's
 *  precedent). */
const STYLE_ID = "lh-citation-style";
function injectStyles(): void {
	if (document.getElementById(STYLE_ID)) return;
	const style = document.createElement("style");
	style.id = STYLE_ID;
	style.textContent = `
::highlight(lh-citation-comment) { background-color: color-mix(in oklab, var(--primary) 30%, transparent); }
::highlight(lh-citation) { background-color: color-mix(in oklab, var(--primary) 45%, transparent); }`;
	document.head.appendChild(style);
}

/** Paint a named highlight over a range; returns the cleanup. No-op where
 *  the Highlight API is missing. */
export function highlightRange(name: "lh-citation" | "lh-citation-comment", range: Range): () => void {
	const highlights = registry();
	if (!highlights) return () => {};
	injectStyles();
	const HighlightCtor = (globalThis as unknown as { Highlight: new (...ranges: Range[]) => unknown }).Highlight;
	highlights.set(name, new HighlightCtor(range));
	return () => { highlights.delete(name); };
}

// ─── Go to source ────────────────────────────────────────────────────────────


export type RevealPlan = "navigate" | "highlight" | "message" | "missing";

export function revealPlan({ citationChatId, currentChatId, rangeFound, messageFound }: {
	citationChatId: string; currentChatId: string; rangeFound: boolean; messageFound: boolean;
}): RevealPlan {
	if (citationChatId !== currentChatId) return "navigate";
	if (rangeFound) return "highlight";
	return messageFound ? "message" : "missing";
}

/** The graph links' arrival path: the chat, scrolled to the message. */
export function citationSourceHref({ chatId, messageId }: Pick<TutorCitation, "chatId" | "messageId">): string {
	return `/chat/${encodeURIComponent(chatId)}#${encodeURIComponent(messageAnchorId(messageId))}`;
}

let stopPulse: (() => void) | null = null;

/** Exactly two quick pulses, then gone (one short steady hold under reduced motion). */
export function citationPulseSteps(reducedMotion: boolean): ReadonlyArray<readonly [on: boolean, at: number]> {
	return reducedMotion ? [[true, 0], [false, 750]] : [[true, 0], [false, 250], [true, 500], [false, 750]];
}
function pulse(range: Range, reducedMotion: boolean): void {
	stopPulse?.();
	const steps = citationPulseSteps(reducedMotion);
	let clear: () => void = () => {};
	const timers = steps.map(([on, at]) => window.setTimeout(() => {
		clear();
		clear = on ? highlightRange("lh-citation", range) : () => {};
	}, at));
	stopPulse = () => { timers.forEach((timer) => window.clearTimeout(timer)); clear(); stopPulse = null; };
}

function scrollCitationTarget(
	target: Range | HTMLElement,
	transcript: HTMLElement,
	scroll: SessionScrollContext | null,
	onJumpScroll?: (scrollTop: number) => void,
): void {
	const main = scroll?.scrollRef.current;
	const previousTop = main?.scrollTop;
	scrollSessionTarget(target, transcript, scroll);
	if (main && previousTop !== undefined && main.scrollTop !== previousTop) onJumpScroll?.(main.scrollTop);
}

/** Show a citation's words: highlight the quote, else flash its message,
 *  or open the other chat at that message. */
export function revealCitationSource({ transcript, scroll, citation, currentChatId, navigate, onJumpScroll }: {
	transcript: HTMLElement | null;
	scroll: SessionScrollContext | null;
	citation: TutorCitation;
	currentChatId: string;
	navigate: (href: string) => void;
	onJumpScroll?: (scrollTop: number) => void;
}): RevealPlan {
	const range = transcript && citation.chatId === currentChatId ? resolveCitationRange(transcript, citation.messageId, citation) : null;
	const message = transcript
		? (transcript.ownerDocument.getElementById(messageAnchorId(citation.messageId)) ?? sourceElements(transcript, citation.messageId)[0] ?? null)
		: null;
	const plan = revealPlan({ citationChatId: citation.chatId, currentChatId, rangeFound: range !== null, messageFound: message !== null });
	if (plan === "navigate") navigate(citationSourceHref(citation));
	else if (plan === "highlight" && transcript) {
		scrollCitationTarget(range!, transcript, scroll, onJumpScroll);
		pulse(range!, window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);
	} else if (plan === "message" && transcript && message instanceof HTMLElement) {
		scrollCitationTarget(message, transcript, scroll, onJumpScroll);
		message.classList.add("lh-source-highlight");
		window.setTimeout(() => message.classList.remove("lh-source-highlight"), 2_000);
	}
	return plan;
}

/** Reveal a citation whose source message may currently sit outside the
 *  mounted history window, then scroll and highlight once it mounts. */
export function useCitationSourceReveal({
	transcriptRef,
	scrollRef,
	currentChatId,
	navigate,
	renderFrom,
	onMissingTarget,
	onJumpScroll,
}: {
	transcriptRef: RefObject<HTMLElement | null>;
	scrollRef: RefObject<SessionScrollContext | null>;
	currentChatId: string;
	navigate: (href: string) => void;
	renderFrom: number;
	onMissingTarget: (messageId: string) => boolean;
	onJumpScroll: (scrollTop: number) => void;
}): (citation: TutorCitation) => RevealPlan {
	const pending = useRef<TutorCitation | null>(null);
	const currentChatIdRef = useRef(currentChatId);
	currentChatIdRef.current = currentChatId;
	const navigateRef = useRef(navigate);
	navigateRef.current = navigate;
	const onMissingTargetRef = useRef(onMissingTarget);
	onMissingTargetRef.current = onMissingTarget;
	const onJumpScrollRef = useRef(onJumpScroll);
	onJumpScrollRef.current = onJumpScroll;

	useEffect(() => {
		const citation = pending.current;
		if (!citation) return;
		if (citation.chatId !== currentChatId) {
			pending.current = null;
			return;
		}
		const plan = revealCitationSource({
			transcript: transcriptRef.current,
			scroll: scrollRef.current,
			citation,
			currentChatId,
			navigate: navigateRef.current,
			onJumpScroll: onJumpScrollRef.current,
		});
		if (plan !== "missing" || !onMissingTargetRef.current(citation.messageId)) {
			pending.current = null;
		}
	}, [renderFrom, currentChatId, transcriptRef, scrollRef]);

	return useCallback((citation: TutorCitation): RevealPlan => {
		pending.current = null;
		const plan = revealCitationSource({
			transcript: transcriptRef.current,
			scroll: scrollRef.current,
			citation,
			currentChatId: currentChatIdRef.current,
			navigate: navigateRef.current,
			onJumpScroll: onJumpScrollRef.current,
		});
		if (plan === "missing" && citation.chatId === currentChatIdRef.current && onMissingTargetRef.current(citation.messageId)) {
			pending.current = citation;
		}
		return plan;
	}, [transcriptRef, scrollRef]);
}
