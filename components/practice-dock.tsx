"use client";

import { useCallback, useRef, useState } from "react";
import { ChevronRightIcon } from "lucide-react";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { joinDictation, useDictationTarget } from "@/components/dictation";
import { useEnterSubmits } from "@/components/enter-submits";
import { useInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./interaction-scope";
import { PathInput } from "@/components/path-input";
import type { PrepareThinkingSubmission } from "./question-dock";
import { cn } from "@/lib/utils";

// The expanded form stays mounted while collapsed so a half-written trace survives scrolling.
// The commitment (modelSolution, …) is never rendered; only the statement is the learner's.

export interface PracticeDockProps {
	problemCallId: string;
	input: { statement: string };
	expanded: boolean;
	onExpand: () => void;
	onSubmit: (text: string) => void;
	onPrepareSubmission?: PrepareThinkingSubmission;
	preparing?: boolean;
	onEscape?: () => void;
	/** The server would block the thinking POST, so submit is disabled; the server is the real gate. */
	compactionRunning?: boolean;
}

export function PracticeDock({ problemCallId, input, expanded, onExpand, onSubmit, onPrepareSubmission, preparing = false, onEscape, compactionRunning = false }: PracticeDockProps) {
	const controller = useInteractionLayers();
	const rootRef = useRef<HTMLElement>(null);
	const [thinking, setThinking] = useState("");
	// Read through a ref: a submit resuming after `await finishDictation()` must see the dictated tail.
	const thinkingRef = useRef(thinking); thinkingRef.current = thinking;
	const editRevision = useRef(0);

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

	const submit = () => {
		if (compactionRunning || preparing) return;
		if (onPrepareSubmission) {
			if (!thinkingRef.current.trim()) return;
			let capturedRevision = editRevision.current;
			onPrepareSubmission(() => { capturedRevision = editRevision.current; return thinkingRef.current.trim(); }, captured => {
				if (editRevision.current === capturedRevision && thinkingRef.current.trim() === captured) { thinkingRef.current = ""; setThinking(""); }
			});
			return;
		}
		const text = thinkingRef.current.trim();
		if (text.length === 0) return;
		thinkingRef.current = "";
		setThinking("");
		onSubmit(text);
	};

	// Window-level Enter submits: with dictation the field is often never focused. Stays mounted while collapsed.
	useEnterSubmits(submit, rootRef);

	const bar = (
			<button
				ref={element => { rootRef.current = element; }}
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
	if (!expanded) return bar;

	return (
		<div ref={element => { rootRef.current = element; }} data-testid="practice-dock" data-problem={problemCallId}>
			<div data-dock-scroll-area="" className="max-h-[var(--dock-max-h,40vh)] overflow-y-auto px-4 pt-3 pb-2">
				<div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Problem</div>
				<div className="lh-prose text-[15px]">
					<ToolContentResponse>{input.statement}</ToolContentResponse>
				</div>
			</div>

			<div
				data-testid="practice-thinking-field"
				className="m-1.5 rounded-[10px] border border-border/70 bg-background/60 transition-colors focus-within:border-primary/50"
			>
				<div className="px-2.5 pt-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
					YOUR THINKING
				</div>
				<PathInput
					value={thinking}
					onValueChange={(value) => {
						thinkingRef.current = value; editRevision.current++;
						setThinking(value);
					}}
					onKeyDown={(e) => {
						if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
						// stopPropagation so the window Esc chain doesn't also fire.
						if (e.key === "Escape" && onEscape) {
							controller.claimEscape(e);
							e.preventDefault();
							e.stopPropagation();
							onEscape();
							return;
						}
						if (e.key === "Enter" && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
							e.preventDefault();
							submit();
						}
					}}
					placeholder="Work here, think out loud."
					className={cn(
						"field-sizing-content lh-input max-h-64 min-h-16 w-full resize-none bg-transparent px-2.5 pb-2 outline-none placeholder:text-muted-foreground",
					)}
				/>
				{/* Radii are concentric: shell 16 − m-1.5 (6) = field 10 − p-1 (4) = button 6. */}
				<div className="flex items-center justify-between gap-2 p-1">
					<span aria-hidden className="pl-1.5 text-xs text-muted-foreground">
						{compactionRunning ? "compacting session…" : "↵ submits · ⇧↵ newline"}
					</span>
					<Button
						type="button"
						data-testid="practice-send"
						disabled={!thinking.trim() || compactionRunning || preparing}
						onClick={() => submit()}
						className="ml-auto h-9 rounded-[6px] px-3.5 text-sm font-medium"
					>
						Submit thinking
					</Button>
				</div>
			</div>
		</div>
	);
}
