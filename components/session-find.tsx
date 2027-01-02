"use client";

import { mouseFocusedControl } from "./enter-submits";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ChevronDownIcon, ChevronUpIcon, SearchIcon, XIcon } from "lucide-react";
import { kbdEventForAction, stepSessionMatch } from "@/src/core";
import {
	createSessionFindIndex, sameSessionRange, sessionRangeIdentity, type SessionRangeIdentity,
} from "@/components/session-find-dom";
import { scheduleSessionFindScan } from "@/components/session-find-scan";
import { scrollSessionTarget, type SessionScrollContext } from "@/components/session-navigation";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { hasLegacyInteractionForeground, isInteractionScopeEligible } from "./plugin-input-focus";
import { rightPanelOrigin } from "./right-panel-state";

export const SESSION_FIND_HIGHLIGHT = "lh-session-find";
export const SESSION_FIND_ACTIVE_HIGHLIGHT = "lh-session-find-active";

/** ::highlight() rules live OUTSIDE globals.css on purpose: the PostCSS/
 *  Tailwind v4 pipeline rejects the Custom Highlight pseudo-element as a
 *  parse error, which downed the whole stylesheet. A tiny <style> element,
 *  injected once on first client mount, ships them verbatim. */
const FIND_STYLE_ID = "lh-session-find-style";
export function injectFindStyles(): void {
	if (document.getElementById(FIND_STYLE_ID)) return;
	const style = document.createElement("style");
	style.id = FIND_STYLE_ID;
	style.textContent = `
::highlight(${SESSION_FIND_HIGHLIGHT}) { background-color: color-mix(in oklab, var(--primary) 25%, transparent); }
::highlight(${SESSION_FIND_ACTIVE_HIGHLIGHT}) { background-color: var(--primary); color: var(--primary-foreground); }`;
	document.head.appendChild(style);
}

export function clearSessionFindHighlights(): void {
	if (typeof CSS === "undefined") return;
	CSS.highlights?.delete(SESSION_FIND_HIGHLIGHT);
	CSS.highlights?.delete(SESSION_FIND_ACTIVE_HIGHLIGHT);
}

function publishActiveHighlight(range: Range | undefined): void {
	if (typeof CSS === "undefined" || !CSS.highlights || typeof Highlight === "undefined") return;
	const active = new Highlight();
	active.priority = 1;
	if (range) active.add(range);
	CSS.highlights.set(SESSION_FIND_ACTIVE_HIGHLIGHT, active);
}

function publishHighlights(ranges: readonly Range[], index: number): void {
	if (typeof CSS === "undefined" || !CSS.highlights || typeof Highlight === "undefined") return;
	let all = CSS.highlights.get(SESSION_FIND_HIGHLIGHT);
	if (all) {
		const next = new Set<AbstractRange>(ranges);
		for (const old of all) if (!next.has(old)) all.delete(old);
		for (const range of next) if (!all.has(range)) all.add(range);
	} else {
		all = new Highlight();
		for (const range of ranges) all.add(range);
		CSS.highlights.set(SESSION_FIND_HIGHLIGHT, all);
	}
	publishActiveHighlight(ranges[index]);
}

/** One-Esc law: a surfaced menu/dialog/cheat sheet outranks this non-modal
 * bar, regardless of where focus happened to be left. Closed Radix exits
 * must not block Find once they have stopped being a surfaced layer. */
export function sessionFindHasForegroundLayer(doc: Document, scope?: HTMLElement | null): boolean {
	return hasLegacyInteractionForeground(doc, scope);
}

/** Mounted for the lifetime of ONE Chat (which is keyed by chatId). Closing
 * keeps the query/reading position; changing sessions resets all local state.
 * The bar lives outside scopeRef, so it never finds its own query or count. */
export function SessionFind({ scopeRef, scrollContextRef, history }: {
	scopeRef: RefObject<HTMLDivElement | null>;
	scrollContextRef: RefObject<SessionScrollContext | null>;
	history?: {
		renderFrom: number;
		gapStart?: number;
		loadMore: () => void;
		begin?: () => void;
		finish?: () => void;
		loadButton?: RefObject<HTMLButtonElement | null>;
		followingButton?: RefObject<HTMLButtonElement | null>;
		restoreLoadFocus?: () => void;
	};
}) {
	const controller = useOptionalInteractionLayers();
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [ready, setReady] = useState(false);
	const [result, setResult] = useState({ query: "", index: -1, count: 0, renderFrom: 0, gapStart: undefined as number | undefined });
	useEffect(injectFindStyles, []);
	const inputRef = useRef<HTMLInputElement | null>(null);
	const findBarRef = useRef<HTMLDivElement | null>(null);
	const previousFocus = useRef<HTMLElement | null>(null);
	const previousFocusWasLoad = useRef(false);
	const rangesRef = useRef<Range[]>([]);
	const indexRef = useRef(-1);
	const identityRef = useRef<SessionRangeIdentity | null>(null);
	const lastQueryRef = useRef("");
	const pendingOldestJump = useRef(false);
	const cancelSearch = useRef<(() => void) | null>(null);
	const refreshSearch = useRef<(() => void) | null>(null);
	const indexLease = useRef<{ index: ReturnType<typeof createSessionFindIndex>; dispose: () => void } | null>(null);
	const renderFrom = history?.renderFrom ?? 0;
	const gapStart = history?.gapStart;
	const hasMore = renderFrom > 0 || gapStart !== undefined;
	const loadMore = history?.loadMore;
	const historyLoadButton = history?.loadButton;
	const followingButton = history?.followingButton;
	const restoreLoadFocus = history?.restoreLoadFocus;
	const beginHistory = history?.begin, finishHistory = history?.finish;
	useLayoutEffect(() => {
		if (open && query) beginHistory?.();
	}, [open, query, beginHistory]);

	const discardIndex = useCallback(() => {
		cancelSearch.current?.();
		indexLease.current?.dispose();
		indexLease.current = null;
		rangesRef.current = [];
		clearSessionFindHighlights();
	}, []);

	const close = useCallback(() => {
		pendingOldestJump.current = false;
		discardIndex();
		finishHistory?.();
		setReady(false);
		setOpen(false);
		const previous = previousFocus.current;
		if (previous && isInteractionScopeEligible(previous, controller)) {
			previous.focus({ preventScroll: true });
		} else if (previousFocusWasLoad.current && previous && !previous.isConnected
			&& findBarRef.current?.contains(previous.ownerDocument.activeElement)
			&& isInteractionScopeEligible(scopeRef.current, controller)) {
			restoreLoadFocus?.();
		}
	}, [controller, discardIndex, finishHistory, restoreLoadFocus, scopeRef]);

	useEffect(() => {
		const onFind = () => {
			if (!isInteractionScopeEligible(scopeRef.current, controller)) return;
			if (!open) {
				previousFocus.current = document.activeElement as HTMLElement | null;
				previousFocusWasLoad.current = !!previousFocus.current &&
					(previousFocus.current === historyLoadButton?.current || previousFocus.current === followingButton?.current);
			}
			setOpen(true);
			// A second Mod+F focuses/selects the retained query, not a second bar.
			if (open) { inputRef.current?.focus({ preventScroll: true }); inputRef.current?.select(); }
		};
		window.addEventListener(kbdEventForAction("find"), onFind);
		return () => window.removeEventListener(kbdEventForAction("find"), onFind);
	}, [open, controller, historyLoadButton, followingButton, scopeRef]);

	useEffect(() => {
		if (!open || !isInteractionScopeEligible(scopeRef.current, controller)) return;
		inputRef.current?.focus({ preventScroll: true });
		inputRef.current?.select();
		const onEscape = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented || rightPanelOrigin(event.target) || controller?.isEscapeOwned(event) || !isInteractionScopeEligible(scopeRef.current, controller)) return;
			controller?.claimEscape(event);
			event.preventDefault();
			event.stopPropagation();
			close();
		};
		document.addEventListener("keydown", onEscape);
		return () => document.removeEventListener("keydown", onEscape);
	}, [open, close, controller, scopeRef]);

	useEffect(() => {
		if (!open || !query || !scopeRef.current) return;
		const scope = scopeRef.current;
		if (!indexLease.current) {
			const index = createSessionFindIndex(scope);
			const observer = new MutationObserver((records) => {
				if (index.invalidate(records)) refreshSearch.current?.();
			});
			observer.observe(scope, { subtree: true, childList: true, characterData: true, attributes: true, attributeOldValue: true,
				attributeFilter: ["hidden", "style", "class", "data-state", "aria-expanded", "contenteditable", "data-session-find-exclude"] });
			const resize = () => { index.clear(); refreshSearch.current?.(); };
			window.addEventListener("resize", resize);
			indexLease.current = { index, dispose: () => {
				observer.disconnect();
				window.removeEventListener("resize", resize);
			} };
		}
		const { index } = indexLease.current;
		const changedQuery = lastQueryRef.current !== query;
		if (changedQuery) {
			lastQueryRef.current = query;
			indexRef.current = -1;
			identityRef.current = null;
			rangesRef.current = [];
			clearSessionFindHighlights();
		}

		let olderTimer: number | undefined;
		let requestedOlder = false;
		const finish = (ranges: Range[]) => {
			// The earliest mounted result is provisional until the whole history
			// has been scanned. Only a fresh, unnavigated query jumps to its first hit.
			const selectFirst = !hasMore && pendingOldestJump.current;
			if (selectFirst) pendingOldestJump.current = false;
			let active = selectFirst && ranges.length ? 0 : ranges.findIndex((range) => sameSessionRange(range, identityRef.current));
			if (active < 0 && ranges.length) active = Math.max(0, Math.min(indexRef.current, ranges.length - 1));
			rangesRef.current = ranges;
			indexRef.current = active;
			identityRef.current = ranges[active] ? sessionRangeIdentity(ranges[active]!) : null;
			setResult((old) => old.query === query && old.index === active && old.count === ranges.length && old.renderFrom === renderFrom && old.gapStart === gapStart
				? old : { query, index: active, count: ranges.length, renderFrom, gapStart });
			setReady(true);
			publishHighlights(ranges, active);
			if (selectFirst && ranges[active]) scrollSessionTarget(ranges[active]!, scope, scrollContextRef.current, { revealMathX: true });
			if (hasMore && loadMore && !requestedOlder) {
				// Finish one batch's DOM work before asking React for another.
				requestedOlder = true;
				olderTimer = window.setTimeout(loadMore, 0);
			}
		};
		const { start, stop } = scheduleSessionFindScan(index, query, finish);
		const release = () => {
			stop();
			if (olderTimer !== undefined) window.clearTimeout(olderTimer);
			if (refreshSearch.current === start) refreshSearch.current = null;
		};
		refreshSearch.current = start;
		cancelSearch.current = release;
		start();
		return () => {
			release();
			if (cancelSearch.current === release) cancelSearch.current = null;
		};
	}, [open, query, renderFrom, gapStart, hasMore, loadMore, scopeRef, scrollContextRef]);

	useEffect(() => {
		if (query) return;
		lastQueryRef.current = "";
		indexRef.current = -1;
		identityRef.current = null;
	}, [query]);

	useEffect(() => discardIndex, [discardIndex]);

	const step = (direction: 1 | -1) => {
		if (!ready || !query || result.query !== query) return;
		const ranges = rangesRef.current;
		if (!ranges.length) return;
		pendingOldestJump.current = false;
		const index = stepSessionMatch(indexRef.current, ranges.length, direction);
		indexRef.current = index;
		identityRef.current = ranges[index] ? sessionRangeIdentity(ranges[index]!) : null;
		setResult((old) => ({ ...old, index }));
		publishActiveHighlight(ranges[index]);
		if (ranges[index] && scopeRef.current) scrollSessionTarget(ranges[index]!, scopeRef.current, scrollContextRef.current, { revealMathX: true });
	};

	if (!open) return null;
	const current = ready && result.query === query;
	const partial = hasMore || result.renderFrom !== renderFrom || result.gapStart !== gapStart;
	const buttonClass = "flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40";
	return (
		<div
			ref={findBarRef}
			role="search"
			aria-label="Session Find"
			data-testid="session-find"
			className="lh-no-drag flex h-10 shrink-0 items-center gap-2 border-b border-border px-6 font-ui text-sm"
			onKeyDown={(event) => {
				if (event.key === "Enter") {
					event.stopPropagation(); // NEVER reach question/global Enter submits.
					if (mouseFocusedControl(event.nativeEvent)) event.preventDefault();
					if ((event.target as HTMLElement).tagName !== "INPUT" || event.nativeEvent.isComposing) return;
					event.preventDefault();
					step(event.shiftKey ? -1 : 1);
				} else if (event.key === "Escape") {
					if (!isInteractionScopeEligible(inputRef.current, controller)) return;
					controller?.claimEscape(event);
					event.preventDefault();
					event.stopPropagation();
					close();
				}
			}}
		>
			<SearchIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
			<input
				ref={inputRef}
				aria-label="Find in session"
				placeholder="Find in session…"
				value={query}
				onChange={(event) => {
					const next = event.target.value;
					pendingOldestJump.current = !!next;
					if (next) {
						cancelSearch.current?.();
						clearSessionFindHighlights();
					} else discardIndex();
					setReady(false);
					setQuery(next);
				}}
				spellCheck={false}
				className="lh-input min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
			/>
			<output aria-live="polite" aria-busy={!!query && (!current || partial)} data-testid="session-find-count" className="shrink-0 text-xs tabular-nums text-muted-foreground">
				{query ? current ? `${result.index + 1}/${result.count}${partial ? "+" : ""}` : "…" : ""}
			</output>
			<button type="button" aria-label="Previous match" title="Previous match (Shift+Enter)" className={buttonClass}
				disabled={!query || !current || !result.count} onMouseDown={(event) => event.preventDefault()} onClick={() => step(-1)}>
				<ChevronUpIcon className="size-4" aria-hidden />
			</button>
			<button type="button" aria-label="Next match" title="Next match (Enter)" className={buttonClass}
				disabled={!query || !current || !result.count} onMouseDown={(event) => event.preventDefault()} onClick={() => step(1)}>
				<ChevronDownIcon className="size-4" aria-hidden />
			</button>
			<button type="button" aria-label="Close Find" title="Close Find (Esc)" className={buttonClass} onClick={close}>
				<XIcon className="size-4" aria-hidden />
			</button>
		</div>
	);
}
