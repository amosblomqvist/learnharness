"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ViewReaderRef } from "./session-view-readers";
import { ChevronRightIcon } from "lucide-react";
import { practiceRetryStatement, practiceStatementExcerpt } from "./practice-retry-statement";
import { failedOutputCallIds, nativeInputCause, userFacingTextOf, type LhMessage, type PluginSubmissionOccurrence } from "@/src/core";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { joinDictation, useDictationTarget } from "@/components/dictation";
import { useEnterSubmits } from "@/components/enter-submits";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { afterPathInputComposition, isPathInputComposing, PathInput } from "@/components/path-input";
import { restoreSubmittedText, type PrepareThinkingSubmission } from "./plugin-submission-adapters";
import { LearnerImageStrip, useLearnerImageClipboard } from "./learner-image-clipboard";
import { cn } from "@/lib/utils";

/** The saved record is the prefix of live history. The dock may already own
 * a newer streamed pose, or contain an optimistic, unconfirmed first attempt. */
export function latestPracticeAttempt(saved: readonly LhMessage[], pose: PluginSubmissionOccurrence, live = saved): { id: string; index: number } | null {
	const isOwner = (m: LhMessage) => m.id === pose.messageId;
	const index = live.findIndex(isOwner);
	const owner = saved[index];
	if (owner?.role !== "assistant" || owner.id !== pose.messageId || index !== live.findLastIndex(isOwner)) return null;
	const call = owner.content[pose.contentIndex];
	if (pose.toolName !== "problem" || call?.type !== "toolCall" || call.name !== pose.toolName || call.id !== pose.toolCallId
		|| owner.content.some((c, i) => i !== pose.contentIndex && c.type === "toolCall" && c.id === pose.toolCallId)) return null;
	let attempt: { id: string; index: number } | null = null;
	for (let i = index + 1; i < saved.length; i++) {
		const message = saved[i]!;
		if (message.role === "assistant" && message.content.some(c => c.type === "toolCall" && c.id === pose.toolCallId)) break;
		if (message.role === "custom" && message.customType === "practice-thinking"
			&& (message.details as { problemCallId?: string } | null)?.problemCallId === pose.toolCallId) attempt = { id: message.id, index: i };
	}
	return attempt;
}

export function hasPracticeAttempt(saved: readonly LhMessage[], pose: PluginSubmissionOccurrence, live = saved): boolean {
	return latestPracticeAttempt(saved, pose, live) !== null;
}

/** A retry is ready only after the accepted attempt's tutor turn finishes
 * normally with learner-facing feedback. The caller also checks that the
 * same problem remains active and the session is idle. No prose grading:
 * a successful conclude removes the problem from the dock instead. */
export function hasPracticeFeedback(saved: readonly LhMessage[], attempt: { id: string; index: number }): boolean {
	if (saved[attempt.index]?.id !== attempt.id) return false;
	const tail = saved.slice(attempt.index + 1);
	const last = tail.findLast(message => message.role === "assistant");
	if (last?.role !== "assistant" || last.stopReason !== "stop") return false;
	// Another learner input or background request supersedes this attempt.
	if (tail.some(message => nativeInputCause(message, saved) !== "neutral")) return false;
	const failedOutput = failedOutputCallIds(tail);
	return tail.some(message => message.role === "assistant" && (message.stopReason === "stop" || message.stopReason === "toolUse")
		&& userFacingTextOf(message.content, failedOutput).length > 0);
}

function FollowUpReference({ fullStatement, context }: { fullStatement: string; context: string | null }) {
	const [full, setFull] = useState(false);
	return (
		<>
			{context !== null && <button type="button" data-dock-problem-label="" aria-expanded={full} onClick={() => setFull(!full)}
				className="mb-1 flex cursor-pointer items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground">
				<ChevronRightIcon className={cn("size-3", full && "rotate-90")} />
				{full ? "Hide full problem" : "Show full problem"}
			</button>}
			<ToolContentResponse>{full || context === null ? fullStatement : context}</ToolContentResponse>
		</>
	);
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
 * component keeps the draft above the collapsed/expanded branches so
 * a half-written trace survives scrolling.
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
	followUp?: boolean;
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

export function PracticeDock({ viewReader, problemCallId, input, followUp, expanded, onExpand, onSubmit, onPrepareSubmission, customInput, hasPendingInput = false, preparing = false, onEscape, compactionRunning = false }: PracticeDockProps) {
	const controller = useOptionalInteractionLayers();
	// Saved tool arguments can still contain a number after boundary validation.
	const rawStatement: unknown = input?.statement;
	const source = typeof rawStatement === "string" ? rawStatement : "";
	const legacyNumber = typeof rawStatement === "number" && Number.isFinite(rawStatement) ? rawStatement : undefined;
	const statement = useMemo(() => customInput ? { full: source, context: null }
		: practiceRetryStatement(source), [source, customInput]);
	// Preserve the renderer's legacy non-string path despite its string prop type.
	const fullStatement = (legacyNumber ?? statement.full) as string;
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
				thinkingRef.current = "";
				setThinking("");
				return settled => afterPathInputComposition(inputRef.current, () => {
					thinkingRef.current = restoreSubmittedText(previous, thinkingRef.current);
					setThinking(thinkingRef.current);
					settled();
				});
			}, customInput ? undefined : clipboard.capture);
			return;
		}
		const text = thinkingRef.current.trim();
		if (text.length === 0) return;
		thinkingRef.current = "";
		setThinking("");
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
				<span className="font-medium">{followUp ? "Your thinking" : "Problem"}</span>
				{!expanded && !followUp && <span className="min-w-0 flex-1 truncate">{legacyNumber ?? (customInput ? source : practiceStatementExcerpt(statement.full))}</span>}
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
				{followUp ? <FollowUpReference key={source} fullStatement={fullStatement} context={statement.context} /> : (
					<>
						<div data-dock-problem-label="" className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Problem</div>
						<div className="lh-prose text-[15px]">
							<ToolContentResponse>{fullStatement}</ToolContentResponse>
						</div>
					</>
				)}
			</div>

			{customInput?.editor}

			{/* The learner's half: Enter SENDS (owner round 2, 2026-10-05);
			    Shift+Enter makes a newline — less to decide about. */}
			<div
				data-testid="practice-thinking-field"
				data-lh-flash-box=""
				className="m-1.5 rounded-[10px] border border-border/70 bg-background/60 transition-colors focus-within:border-primary/50"
			>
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
					data-dock-thinking-height=""
					style={{ maxHeight: "var(--dock-thinking-max-h, 16rem)" }}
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
