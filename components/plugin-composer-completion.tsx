"use client";

import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { PluginComposerCompletionItem } from "@/src/core";
import { usePlugins } from "./plugins";
import { PluginSessionContext } from "./plugin-renderers";
import { computeMenuPlacement, type MenuPlacement } from "./menu-shell";
import { INTERACTION_LAYER_Z_BASE } from "./host-dialog";
import { useOptionalInteractionLayers } from "./interaction-layers";

export interface ComposerCompletionMatch {
	trigger: string;
	query: string;
	start: number;
	end: number;
}

const MAX_QUERY_LEN = 80;

/** Scan backwards from `caret` for an active `<trigger><query>` mention token.
 *  Skips inside quoted backtick paths (`...`) and rejects newlines or mid-word triggers. */
export function findComposerCompletionMatch(
	value: string,
	caret: number,
	triggers: readonly string[],
): ComposerCompletionMatch | null {
	if (!triggers.length || caret <= 0 || caret > value.length) return null;
	const before = value.slice(0, caret);
	// Never open while the caret is inside an unclosed backtick-quoted path.
	let backticks = 0;
	for (let i = 0; i < before.length; i++) {
		if (before[i] === "`") backticks++;
	}
	if (backticks % 2 === 1) return null;

	const triggerSet = new Set(triggers);
	const limit = Math.max(0, caret - MAX_QUERY_LEN - 1);
	for (let i = caret - 1; i >= limit; i--) {
		const ch = before[i]!;
		if (ch === "\n" || ch === "\r" || ch === "`") return null;
		if (triggerSet.has(ch)) {
			const prev = i > 0 ? before[i - 1]! : "";
			if (i === 0 || /\s|[([{"'.,;:]/.test(prev)) {
				const query = before.slice(i + 1);
				// Avoid triggering on stray whitespace right after trigger unless query starts immediately
				if (/^\s/.test(query)) return null;
				return { trigger: ch, query, start: i, end: caret };
			}
			return null;
		}
	}
	return null;
}

export interface UseComposerCompletionArgs {
	anchorRef: RefObject<HTMLElement | null>;
	value: string;
	caret: number | null;
	focused: boolean;
	fileInsertion?: boolean;
	onApply: (match: ComposerCompletionMatch, item: PluginComposerCompletionItem) => void;
}

export interface UseComposerCompletionResult {
	hasCompleters: boolean;
	open: boolean;
	onKeyDown: (event: KeyboardEvent | ReactKeyboardEvent) => boolean;
	menu: ReactNode;
}

export function useComposerCompletion({
	anchorRef,
	value,
	caret,
	focused,
	fileInsertion = true,
	onApply,
}: UseComposerCompletionArgs): UseComposerCompletionResult {
	const { snapshot } = usePlugins();
	const session = useContext(PluginSessionContext);
	const completers = snapshot.composerCompleters ?? [];
	const hasCompleters = completers.length > 0;
	const sessionId = session?.sessionId;

	const triggers = useMemo(() => [...new Set(completers.map((entry) => entry.completer.trigger))], [completers]);
	const match = useMemo(
		() => (hasCompleters && focused && caret !== null ? findComposerCompletionMatch(value, caret, triggers) : null),
		[hasCompleters, focused, caret, value, triggers],
	);

	const [dismissedKey, setDismissedKey] = useState<string | null>(null);
	const matchKey = match ? `${match.start}:${match.trigger}:${match.query}` : null;
	const suppressed = matchKey !== null && dismissedKey === matchKey;

	const [items, setItems] = useState<readonly PluginComposerCompletionItem[]>([]);
	const [label, setLabel] = useState("Suggestions");
	const [selectedIndex, setSelectedIndex] = useState(0);
	const [placed, setPlaced] = useState<MenuPlacement | null>(null);
	const menuRef = useRef<HTMLDivElement>(null);
	const controller = useOptionalInteractionLayers();

	useEffect(() => {
		if (!match || suppressed) {
			setItems([]);
			return;
		}
		const matching = completers.filter((entry) => entry.completer.trigger === match.trigger);
		if (!matching.length) {
			setItems([]);
			return;
		}
		const controller = new AbortController();
		setLabel(matching[0]!.completer.label);
		void Promise.all(
			matching.map(async (entry) => {
				try {
					const list = await entry.completer.items({
						trigger: match.trigger,
						query: match.query,
						sessionId,
						signal: controller.signal,
					});
					return Array.isArray(list) ? list : [];
				} catch {
					return [];
				}
			}),
		).then((groups) => {
			if (controller.signal.aborted) return;
			const merged = groups
				.flat()
				.filter((item) => item && (fileInsertion || item.insert.kind !== "filePath"));
			setItems(merged);
			setSelectedIndex(0);
		});
		return () => controller.abort();
	}, [match, suppressed, completers, sessionId, fileInsertion]);

	// Reset dismissal whenever the token changes or closes.
	useEffect(() => {
		if (!matchKey) setDismissedKey(null);
	}, [matchKey]);

	const open = Boolean(match && !suppressed && items.length > 0);

	// Close on outside click
	useEffect(() => {
		if (!open) return;
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target;
			if (!(target instanceof Node)) return;
			if (menuRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
			setDismissedKey(matchKey);
		};
		document.addEventListener("pointerdown", onPointerDown, true);
		return () => document.removeEventListener("pointerdown", onPointerDown, true);
	}, [open, anchorRef, matchKey]);

	const onApplyRef = useRef(onApply);
	onApplyRef.current = onApply;
	const stateRef = useRef({ open, match, items, selectedIndex, matchKey });
	stateRef.current = { open, match, items, selectedIndex, matchKey };

	const selectItem = useCallback((item: PluginComposerCompletionItem) => {
		const { match: activeMatch } = stateRef.current;
		if (!activeMatch) return;
		setItems([]);
		onApplyRef.current(activeMatch, item);
	}, []);

	const onKeyDown = useCallback((event: KeyboardEvent | ReactKeyboardEvent): boolean => {
		const { open: isOpen, items: list, selectedIndex: idx, matchKey: key } = stateRef.current;
		if (!isOpen || list.length === 0) return false;
		if (event.key === "ArrowDown") {
			setSelectedIndex((prev) => (prev + 1) % list.length);
			return true;
		}
		if (event.key === "ArrowUp") {
			setSelectedIndex((prev) => (prev - 1 + list.length) % list.length);
			return true;
		}
		if (event.key === "Enter" || event.key === "Tab") {
			const chosen = list[idx] ?? list[0];
			if (chosen) selectItem(chosen);
			return true;
		}
		if (event.key === "Escape") {
			setDismissedKey(key);
			return true;
		}
		return false;
	}, [selectItem]);

	// Keep active option visible when cycling via ArrowDown/ArrowUp
	useEffect(() => {
		if (!open) return;
		const activeEl = menuRef.current?.querySelector<HTMLElement>('[data-active="true"]');
		activeEl?.scrollIntoView?.({ block: "nearest" });
	}, [open, selectedIndex]);

	// Position the non-focus-stealing completion popup against anchorRef (re-measures on scroll/resize/item count).
	useLayoutEffect(() => {
		if (!open) {
			setPlaced(null);
			return;
		}
		let raf = 0;
		const place = () => {
			const anchor = anchorRef.current;
			const menuEl = menuRef.current;
			if (!anchor || !menuEl) return;
			const rect = anchor.getBoundingClientRect();
			const viewportWidth = typeof window !== "undefined" && window.innerWidth > 0 ? window.innerWidth : 1280;
			const viewportHeight = typeof window !== "undefined" && window.innerHeight > 0 ? window.innerHeight : 800;
			const p = computeMenuPlacement(
				rect,
				{ width: viewportWidth, height: viewportHeight },
				menuEl.scrollHeight,
				"up",
				"left",
			);
			const menuWidth = menuEl.offsetWidth || 320;
			if (typeof p.style.left === "number") {
				const maxLeft = Math.max(8, viewportWidth - menuWidth - 8);
				p.style.left = Math.max(8, Math.min(p.style.left, maxLeft));
			}
			setPlaced(p);
		};
		place();
		const rePlace = () => {
			cancelAnimationFrame(raf);
			raf = requestAnimationFrame(place);
		};
		window.addEventListener("scroll", rePlace, true);
		window.addEventListener("resize", rePlace);
		return () => {
			cancelAnimationFrame(raf);
			window.removeEventListener("scroll", rePlace, true);
			window.removeEventListener("resize", rePlace);
		};
	}, [open, anchorRef, items.length]);

	const portal = open
		? (controller?.getPortalContainer(anchorRef.current) ?? anchorRef.current?.ownerDocument.body ?? (typeof document === "undefined" ? null : document.body))
		: null;

	const menu = open && portal ? createPortal(
		<div
			ref={menuRef}
			role="listbox"
			aria-label={label}
			data-testid="plugin-composer-completion-menu"
			onMouseDown={(event) => {
				// Prevent clicks inside the completion popup (including scrollbar drags) from blurring the composer.
				event.preventDefault();
			}}
			style={
				placed
					? {
						position: "fixed",
						zIndex: INTERACTION_LAYER_Z_BASE + 50,
						...placed.style,
						maxHeight: Math.min(296, placed.maxHeight),
						overflowY: "auto",
					}
					: {
						position: "fixed",
						left: 0,
						top: 0,
						visibility: "hidden",
					}
			}
			className="flex min-w-[280px] max-w-[420px] flex-col gap-0.5 rounded-xl border border-border/90 bg-popover/98 p-1.5 text-popover-foreground shadow-2xl"
		>
			{items.map((item, idx) => {
				const active = idx === selectedIndex;
				return (
					<button
						key={item.id}
						type="button"
						tabIndex={-1}
						role="option"
						aria-selected={active}
						data-active={active ? "true" : "false"}
						title={item.title ?? item.label}
						className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors ${active ? "bg-foreground/10 text-popover-foreground" : "text-popover-foreground/90 hover:bg-foreground/8"}`}
						onPointerEnter={() => setSelectedIndex(idx)}
						onMouseDown={(event) => {
							event.preventDefault();
						}}
						onPointerDown={(event) => {
							event.preventDefault();
							event.stopPropagation();
							selectItem(item);
						}}
					>
						{item.icon ? (
							<span
								aria-hidden="true"
								className="inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground"
								dangerouslySetInnerHTML={{ __html: item.icon }}
							/>
						) : null}
						<span className="min-w-0 flex-1 truncate text-[13px] font-medium leading-snug">
							{item.label}
						</span>
						{item.detail ? (
							<span className="max-w-[132px] shrink-0 truncate text-xs text-muted-foreground">
								{item.detail}
							</span>
						) : null}
					</button>
				);
			})}
		</div>,
		portal,
	) : null;

	return { hasCompleters, open, onKeyDown, menu };
}
