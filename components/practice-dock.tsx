"use client";

import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { ViewReaderRef } from "./session-view-readers";
import { ChevronRightIcon } from "lucide-react";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { joinDictation, useDictationTarget } from "@/components/dictation";
import { useEnterSubmits } from "@/components/enter-submits";
import { minContentHeight, naturalRegionHeight, regionChrome } from "./dock-height";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { afterPathInputComposition, isPathInputComposing, PathInput } from "@/components/path-input";
import { restoreSubmittedText, type PrepareThinkingSubmission } from "./plugin-submission-adapters";
import { LearnerImageStrip, useLearnerImageClipboard } from "./learner-image-clipboard";
import { cn } from "@/lib/utils";

/**
 * Manual height override for the practice "Your thinking" field:
 * - `floor`: content fits at `height`; the box stays at least `height` tall
 *   (so edits or deletions never collapse a user's manual expansion) while
 *   still auto-expanding if later content grows past it up to the auto cap.
 * - `fixed`: content still overflows `height` (user shrank a long answer or
 *   expanded an overflowing one past the auto cap); keep the chosen viewport
 *   height until resized again, reset, submitted, or switched to a new problem.
 */
export type ManualThinkingHeight = { mode: "floor" | "fixed"; height: number };

const THINKING_MIN_HEIGHT_PX = 64; // matches min-h-16 (4rem)
const THINKING_KEYBOARD_STEP_PX = 24;
// Grow up to half the viewport on desktop while leaving room for the Problem
// statement, submit row, and outer dock chrome on shorter windows.
const THINKING_AUTO_MAX_CSS = "clamp(10rem, calc(100dvh - 23rem), 50dvh)";
const THINKING_MANUAL_MAX_CSS = "75dvh";

export function resolveManualThinkingHeight(
	targetHeight: number,
	contentHeight: number,
	minHeight: number,
): ManualThinkingHeight | null {
	const floor = Math.max(0, Math.round(minHeight));
	const height = Math.max(floor, Math.round(targetHeight));
	if (height <= floor && contentHeight <= floor + 1) return null;
	return { mode: contentHeight > height + 1 ? "fixed" : "floor", height };
}

export function thinkingInputStyle(manual: ManualThinkingHeight | null): CSSProperties {
	if (!manual) return { maxHeight: THINKING_AUTO_MAX_CSS };
	const clamped = `clamp(4rem, ${manual.height}px, ${THINKING_MANUAL_MAX_CSS})`;
	if (manual.mode === "fixed") return { height: clamped, maxHeight: clamped };
	return {
		minHeight: clamped,
		maxHeight: `max(${THINKING_AUTO_MAX_CSS}, ${clamped})`,
	};
}

function baseMinThinkingHeight(input: HTMLElement): number {
	const win = input.ownerDocument.defaultView;
	const rootFont = win?.getComputedStyle ? Number.parseFloat(win.getComputedStyle(input.ownerDocument.documentElement).fontSize) : NaN;
	return Number.isFinite(rootFont) && rootFont > 0 ? Math.round(rootFont * 4) : THINKING_MIN_HEIGHT_PX;
}

/** Measure true natural content height without losing scroll position or leaving
 * temporary inline styles behind (mirrors `naturalDockHeight` in dock-morph). */
function naturalInputHeight(input: HTMLElement): number {
	const prevHeight = input.style.height;
	const prevMin = input.style.minHeight;
	const prevMax = input.style.maxHeight;
	const prevScrollTop = input.scrollTop;
	try {
		input.style.height = "auto";
		input.style.minHeight = "0px";
		input.style.maxHeight = "none";
		return input.scrollHeight;
	} finally {
		input.style.height = prevHeight;
		input.style.minHeight = prevMin;
		input.style.maxHeight = prevMax;
		input.scrollTop = prevScrollTop;
	}
}

/** Ceiling for manual vertical resizing: up to 75% of the viewport, further
 * constrained to the dock viewport budget so the Problem statement keeps at
 * least its 3-line scrollable minimum and the submit row stays visible. */
export function measureMaxThinkingHeight(root: HTMLElement | null, input: HTMLElement | null, minHeight: number): number {
	const win = input?.ownerDocument.defaultView;
	const viewportFallback = Math.max(minHeight, Math.floor((win?.innerHeight || 800) * 0.75));
	if (!root || !input) return viewportFallback;
	const viewport = root.closest<HTMLElement>("[data-dock-viewport]");
	if (!viewport) return viewportFallback;
	const viewportMax = Number.parseFloat(viewport.style.maxHeight);
	if (!Number.isFinite(viewportMax) || viewportMax <= 0) return viewportFallback;
	const body = viewport.firstElementChild as HTMLElement | null;
	const bodyHeight = (body ?? root).getBoundingClientRect().height;
	const inputHeight = input.getBoundingClientRect().height;
	const problem = root.querySelector<HTMLElement>("[data-dock-scroll-area]");
	let problemCurrent = 0;
	let problemMin = 0;
	if (problem) {
		problemCurrent = problem.getBoundingClientRect().height;
		const measuredNatural = naturalRegionHeight(problem, problemCurrent);
		const problemNatural = Number.isFinite(measuredNatural) ? measuredNatural : problemCurrent;
		const minVisible = typeof getComputedStyle === "function" ? regionChrome(problem) + minContentHeight(problem) : 0;
		problemMin = Math.min(problemNatural, Number.isFinite(minVisible) ? minVisible : 0);
	}
	const fixedOther = Math.max(bodyHeight - inputHeight - problemCurrent, 0) + problemMin;
	// Stay 1px inside the viewport budget so dragging to the ceiling keeps the
	// Problem statement's scrollable cap instead of flipping whole-dock scroll.
	const dockMax = Math.floor(viewportMax - fixedOther - 1);
	return Math.max(minHeight, Math.min(dockMax, viewportFallback));
}

/**
 * The practice dock (practice sessions, owner design 2026-10-04): an
 * ACTIVE problem replaces the chat composer — the persistent bottom blob
 * morphs into the problem. The agent's statement above; the learner's
 * half below — "Your thinking", a labeled field with ONE Send button
 * (owner round 2, 2026-10-05): Enter sends, Shift+Enter makes a newline.
 * There are no lanes — whether a submission claims an answer is apparent
 * from the thinking itself; the agent reads it. One problem may carry
 * many submissions; each starts a turn.
 *
 * Collapse (scroll-up → slim bar) is owned by the DockOverlay; this
 * component is content only, and the expanded form stays MOUNTED while
 * collapsed (hidden) so a half-written trace survives scrolling.
 *
 * The commitment (modelSolution, decisionPoints, …) rides the tool call's
 * arguments and is NOT rendered here — only the statement is the
 * learner's. Esc dismisses the problem (the layered-Esc chain; the
 * confirm dialog then the silent route) — claimed by the page, not here.
 */

export interface PracticeDockProps {
	viewReader?: ViewReaderRef<string>;
	/** The active problem's tool-call id (submissions target it). */
	problemCallId: string;
	/** The pose's arguments — only the statement is the learner's (the
	 *  mode badge would edge toward announcing the target; dropped). */
	input: { statement: string };
	/** Collapse state, owned by the DockOverlay. */
	expanded: boolean;
	onExpand: () => void;
	/** text — POST {type:"thinking"} (one lane; the register is read from the text). */
	onSubmit: (text: string) => void;
	onPrepareSubmission?: PrepareThinkingSubmission;
	/** Host-owned alternative editor. The native statement/thinking/controls stay shared. */
	customInput?: {
		editor: ReactNode;
		thinking: string;
		onThinkingChange(value: string): void;
		ready: boolean;
		prepare: PrepareThinkingSubmission;
	};
	hasPendingInput?: boolean;
	preparing?: boolean;
	/** Escape in the thinking field stops dictation (threaded from the page). */
	onEscape?: () => void;
	/** Compaction is running for this chat (owner round 14): the thinking
	 *  POST would block on the server's compaction gate — disable submit
	 *  and say so in the hint row. The server registry is the real gate;
	 *  this is the affordance. */
	compactionRunning?: boolean;
}

export function PracticeDock({ viewReader, problemCallId, input, expanded, onExpand, onSubmit, onPrepareSubmission, customInput, hasPendingInput = false, preparing = false, onEscape, compactionRunning = false }: PracticeDockProps) {
	const controller = useOptionalInteractionLayers();
	const clipboard = useLearnerImageClipboard(Boolean(expanded && onPrepareSubmission && !customInput));
	const rootRef = useRef<HTMLElement>(null);
	const [nativeThinking, setNativeThinking] = useState("");
	const custom = useRef(customInput); custom.current = customInput;
	const thinking = customInput ? customInput.thinking : nativeThinking;
	const setThinking = (value: string) => { if (custom.current) custom.current.onThinkingChange(value); else setNativeThinking(value); };
	// Ref MIRRORS the field ("nothing gets lost", the question-dock
	// discipline): a submit resuming after `await finishDictation()` reads
	// the tail, never a stale closure.
	const thinkingRef = useRef(thinking); thinkingRef.current = thinking;
	const editRevision = useRef(0);
	const inputRef = useRef<HTMLDivElement>(null);
	const [manualHeightState, setManualHeightState] = useState<{ problemCallId: string; value: ManualThinkingHeight | null }>({ problemCallId, value: null });
	const manualHeight = manualHeightState.problemCallId === problemCallId ? manualHeightState.value : null;
	const manualHeightRef = useRef(manualHeight);
	manualHeightRef.current = manualHeight;
	const manualHeightRevision = useRef(0);
	const commitManualHeight = useCallback((value: ManualThinkingHeight | null) => {
		manualHeightRef.current = value;
		manualHeightRevision.current++;
		setManualHeightState({ problemCallId, value });
	}, [problemCallId]);
	const [resizing, setResizing] = useState(false);
	const [resizeBounds, setResizeBounds] = useState({ min: THINKING_MIN_HEIGHT_PX, max: 600, now: THINKING_MIN_HEIGHT_PX });
	const dragCleanup = useRef<(() => void) | undefined>(undefined);
	useLayoutEffect(() => {
		if (!expanded) setResizing(false);
		return () => { dragCleanup.current?.(); };
	}, [expanded, problemCallId]);

	const syncResizeBounds = () => {
		const input = inputRef.current;
		if (!input) return;
		const minHeight = baseMinThinkingHeight(input);
		const maxHeight = measureMaxThinkingHeight(rootRef.current, input, minHeight);
		const now = Math.max(minHeight, Math.min(maxHeight, Math.round(input.getBoundingClientRect().height)));
		setResizeBounds({ min: minHeight, max: maxHeight, now });
	};

	const resetResize = () => {
		commitManualHeight(null);
		const input = inputRef.current;
		if (!input) return;
		const minHeight = baseMinThinkingHeight(input);
		const maxHeight = measureMaxThinkingHeight(rootRef.current, input, minHeight);
		const contentHeight = naturalInputHeight(input);
		setResizeBounds({ min: minHeight, max: maxHeight, now: Math.max(minHeight, Math.min(maxHeight, Math.round(contentHeight))) });
	};

	const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (event.button !== 0) return;
		const input = inputRef.current;
		if (!input) return;
		const win = input.ownerDocument.defaultView;
		dragCleanup.current?.();
		const handle = event.currentTarget;
		const pointer = event.pointerId;
		const minHeight = baseMinThinkingHeight(input);
		const maxHeight = measureMaxThinkingHeight(rootRef.current, input, minHeight);
		const startY = event.clientY;
		const startHeight = Math.max(minHeight, Math.round(input.getBoundingClientRect().height));
		let latestHeight = startHeight;
		let moved = false;
		setResizing(true);
		setResizeBounds({ min: minHeight, max: maxHeight, now: startHeight });

		const applyMove = (moveEvent: PointerEvent) => {
			if (moveEvent.pointerId !== pointer) return;
			// DockOverlay is bottom-anchored, so dragging the top edge upward grows height 1:1.
			const deltaY = startY - moveEvent.clientY;
			if (!moved && Math.abs(deltaY) < 1) return;
			moved = true;
			const next = Math.max(minHeight, Math.min(maxHeight, Math.round(startHeight + deltaY)));
			latestHeight = next;
			commitManualHeight({ mode: "fixed", height: next });
			setResizeBounds({ min: minHeight, max: maxHeight, now: next });
		};
		let finished = false;
		const finish = (endEvent?: PointerEvent) => {
			if (endEvent && endEvent.pointerId !== pointer) return;
			if (finished) return;
			finished = true;
			cleanup();
			setResizing(false);
			if (!moved) return;
			const currentInput = inputRef.current;
			const contentHeight = currentInput ? naturalInputHeight(currentInput) : latestHeight;
			const resolved = resolveManualThinkingHeight(latestHeight, contentHeight, minHeight);
			commitManualHeight(resolved);
			setResizeBounds({
				min: minHeight,
				max: maxHeight,
				now: resolved ? resolved.height : Math.max(minHeight, Math.min(maxHeight, Math.round(contentHeight))),
			});
		};
		let captured = false;
		try {
			if (typeof handle.setPointerCapture === "function") {
				handle.setPointerCapture(pointer);
				captured = true;
			}
		} catch {
			captured = false;
		}
		const target: EventTarget = captured ? handle : (win ?? handle);
		const cleanup = () => {
			target.removeEventListener("pointermove", applyMove as EventListener);
			target.removeEventListener("pointerup", finish as EventListener);
			target.removeEventListener("pointercancel", finish as EventListener);
			handle.removeEventListener("lostpointercapture", finish as EventListener);
			dragCleanup.current = undefined;
		};
		dragCleanup.current = cleanup;
		target.addEventListener("pointermove", applyMove as EventListener);
		target.addEventListener("pointerup", finish as EventListener);
		target.addEventListener("pointercancel", finish as EventListener);
		handle.addEventListener("lostpointercapture", finish as EventListener);
	};

	const onResizeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
		if (event.altKey || event.ctrlKey || event.metaKey) return;
		if (event.key !== "ArrowUp" && event.key !== "ArrowDown" && event.key !== "Home") return;
		event.preventDefault();
		event.stopPropagation();
		if (event.key === "Home") {
			resetResize();
			return;
		}
		const input = inputRef.current;
		if (!input) return;
		const minHeight = baseMinThinkingHeight(input);
		const maxHeight = measureMaxThinkingHeight(rootRef.current, input, minHeight);
		const currentHeight = Math.max(minHeight, Math.round(input.getBoundingClientRect().height));
		const delta = event.key === "ArrowUp" ? THINKING_KEYBOARD_STEP_PX : -THINKING_KEYBOARD_STEP_PX;
		const target = Math.max(minHeight, Math.min(maxHeight, currentHeight + delta));
		const contentHeight = naturalInputHeight(input);
		const resolved = resolveManualThinkingHeight(target, contentHeight, minHeight);
		commitManualHeight(resolved);
		setResizeBounds({
			min: minHeight,
			max: maxHeight,
			now: resolved ? resolved.height : Math.max(minHeight, Math.min(maxHeight, Math.round(contentHeight))),
		});
	};
	useLayoutEffect(() => {
		if (!viewReader) return;
		const read = () => thinkingRef.current;
		viewReader.current = read;
		return () => { if (viewReader.current === read) viewReader.current = null; };
	}, [viewReader]);

	useDictationTarget(
		useCallback(
			(t: string) => {
				const v = joinDictation(thinkingRef.current, t);
				thinkingRef.current = v; editRevision.current++;
				setThinking(v);
			},
			[],
		),
		true,
	);

	useLayoutEffect(() => { viewReader?.changed?.(); }, [viewReader, thinking]);
	const submit = () => {
		if (compactionRunning || preparing) return;
		const prepare = customInput?.prepare ?? onPrepareSubmission;
		if (prepare) {
			if (customInput ? !customInput.ready : (!thinkingRef.current.trim() && !hasPendingInput && !clipboard.images.length)) return;
			let capturedRevision = editRevision.current;
			prepare(() => { capturedRevision = editRevision.current; return customInput ? thinkingRef.current : thinkingRef.current.trim(); }, captured => {
				if (isPathInputComposing(inputRef.current) || editRevision.current !== capturedRevision || (customInput ? thinkingRef.current : thinkingRef.current.trim()) !== captured) return;
				const previous = thinkingRef.current;
				const previousManual = manualHeightRef.current;
				thinkingRef.current = "";
				setThinking("");
				commitManualHeight(null);
				const clearManualRevision = manualHeightRevision.current;
				return settled => afterPathInputComposition(inputRef.current, () => {
					thinkingRef.current = restoreSubmittedText(previous, thinkingRef.current);
					setThinking(thinkingRef.current);
					if (manualHeightRevision.current === clearManualRevision && previousManual) commitManualHeight(previousManual);
					settled();
				});
			}, customInput ? undefined : clipboard.capture);
			return;
		}
		const text = thinkingRef.current.trim();
		if (text.length === 0) return;
		thinkingRef.current = "";
		setThinking("");
		commitManualHeight(null);
		onSubmit(text);
	};

	/* ENTER SUBMITS FROM ANYWHERE (owner round 6, 2026-10-05): dictation
	 * means the field is often never focused — the window-level Enter
	 * (typing surfaces and buttons excluded) submits the trace. Mounted
	 * while the dock is — collapsed bar included (the trace survives). */
	useEnterSubmits(submit, rootRef);

	/* ── the collapsed bar ── */
	const bar = (
			<button
				ref={element => { if (!customInput) rootRef.current = element; }}
				type="button"
				data-testid="practice-dock-bar"
				onClick={onExpand}
				className="flex w-full cursor-pointer items-center gap-2 px-4 py-3 text-left text-sm text-muted-foreground transition-colors hover:text-foreground"
			>
				<ChevronRightIcon className="size-4 shrink-0 rotate-90" />
				<span className="font-medium">Problem</span>
				<span className="min-w-0 flex-1 truncate">{input.statement}</span>
			</button>
		);
	if (!expanded && !customInput) return bar;

	/* ── the expanded form ── */
	return (
		<div ref={element => { rootRef.current = element; }} data-testid="practice-dock" data-problem={problemCallId}>
			{!expanded && bar}
			<div hidden={!expanded}>
			{/* The agent's half: the 'Problem' eyebrow (mirroring the quiz
			    cards' label row — owner round, 2026-10-05) + the statement,
			    markdown + LaTeX rendered, capped by the measured column
			    (--dock-max-h; the old fixed 40vh cut long problems short). */}
			<div data-dock-scroll-area="" className="max-h-[var(--dock-max-h,40vh)] overflow-y-auto px-4 pt-3 pb-2">
				<div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Problem</div>
				<div className="lh-prose text-[15px]">
					<ToolContentResponse>{input.statement}</ToolContentResponse>
				</div>
			</div>

			{customInput?.editor}

			{/* The learner's half: Enter SENDS (owner round 2, 2026-10-05);
			    Shift+Enter makes a newline — less to decide about. */}
			<div
				data-testid="practice-thinking-field"
				data-lh-flash-box=""
				className="relative m-1.5 rounded-[10px] border border-border/70 bg-background/60 transition-colors focus-within:border-primary/50"
			>
				<div
					role="separator"
					aria-orientation="horizontal"
					aria-label="Resize your thinking"
					aria-valuemin={resizeBounds.min}
					aria-valuemax={resizeBounds.max}
					aria-valuenow={resizeBounds.now}
					tabIndex={0}
					data-testid="practice-thinking-resize-handle"
					title="Drag to resize · Double-click to reset"
					onMouseDown={(event) => {
						// Prevent mousedown focus/selection transfer while keeping dblclick working.
						if (event.button === 0) event.preventDefault();
					}}
					onPointerDown={startResize}
					onDoubleClick={resetResize}
					onFocus={syncResizeBounds}
					onKeyDown={onResizeKeyDown}
					className="lh-no-drag group/resize absolute inset-x-3 -top-1.5 z-10 flex h-3 cursor-ns-resize touch-none items-center justify-center rounded-full select-none focus-visible:outline-none"
				>
					<span
						aria-hidden="true"
						className={cn(
							"h-[3px] w-9 rounded-full transition-colors",
							resizing
								? "bg-primary/80"
								: "bg-border/90 group-hover/resize:bg-muted-foreground/80 group-focus-visible/resize:bg-primary/80 group-focus-visible/resize:ring-1 group-focus-visible/resize:ring-ring",
						)}
					/>
				</div>
				<div className="px-2.5 pt-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
					YOUR THINKING
				</div>
				<LearnerImageStrip clipboard={clipboard} />
				<PathInput
					ref={inputRef}
					onPasteImages={clipboard.onPasteImages}
					value={thinking}
					onValueChange={(value) => {
						thinkingRef.current = value; editRevision.current++;
						setThinking(value);
					}}
					onKeyDown={(e) => {
						if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
						// Esc ends dictation — stopPropagation claims it (the
						// keyboard machine) so the window chain doesn't also fire.
						if (e.key === "Escape" && onEscape) {
							controller?.claimEscape(e);
							e.preventDefault();
							e.stopPropagation();
							onEscape();
							return;
						}
						// Enter SENDS — the single lane (owner round 2, 2026-10-05);
						// Shift+Enter is the newline, ⌘/Ctrl+Enter the chord too.
						if (e.key === "Enter" && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
							e.preventDefault();
							submit();
						}
					}}
					placeholder="Work here, think out loud."
					style={thinkingInputStyle(manualHeight)}
					className={cn(
						"field-sizing-content lh-input min-h-16 w-full resize-none bg-transparent px-2.5 pb-2 outline-none placeholder:text-muted-foreground",
					)}
				/>
				{/* The submit row (owner round 4, 2026-10-05): IDENTICAL to the
				    question dock's — hint left, the SAME Button (h-9, px-3.5),
				    one p-1 row. Corner radii concentric: shell 16 − m-1.5 (6) =
				    field 10 − p-1 (4) = button 6. */}
				<div className="flex items-center justify-between gap-2 p-1">
					<span aria-hidden className="pl-1.5 text-xs text-muted-foreground">
						{compactionRunning ? "compacting session…" : "↵ submits · ⇧↵ newline"}
					</span>
					<Button
						type="button"
						data-testid="practice-send"
						disabled={(customInput ? !customInput.ready : (!thinking.trim() && !hasPendingInput && !clipboard.images.length)) || compactionRunning || preparing}
						onClick={() => submit()}
						className="ml-auto h-9 rounded-[6px] px-3.5 text-sm font-medium"
					>
						{customInput ? "Submit" : "Submit thinking"}
					</Button>
				</div>
			</div>
			</div>
		</div>
	);
}
