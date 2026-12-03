"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PathInput } from "@/components/path-input";
import { joinDictation, useDictationTarget } from "@/components/dictation";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import type { PlanNodeComment } from "@/src/core";
import { DraftImageStrip } from "@/components/draft-images";
import type { DraftImage } from "@/components/pasted-images";
import type { ImageContent } from "@earendil-works/pi-ai";

/**
 * THE PLAN APPROVAL CARD (owner, 2026-12-02 — modeled on Claude's plan
 * card): once the teacher has presented the plan and ended its turn, the
 * dock offers this card in the composer's place. Start teaching sends the
 * fixed go-ahead; Revise sends the note and any node comments (made in the
 * plan popup) as one ordinary learner message. The note box IS the composer
 * draft (same value/revision/onChange as ChatSessionComposer), so a draft,
 * a dictation into the main target or a Cite chip land in it unchanged.
 */
export function PlanApprovalCard({
	value,
	revision,
	onChange,
	inputRef,
	onEscape,
	comments,
	onOpenPlan,
	onOpenComment,
	onRemoveComment,
	onStart,
	onRevise,
	sendAllowed,
	images,
	onPasteImages,
	onRemoveImage,
}: {
	value: string;
	revision: number;
	onChange: (value: string) => void;
	inputRef?: React.RefObject<HTMLDivElement | null>;
	/** Esc while a dictation runs stops it (the composer's contract). */
	onEscape?: () => void;
	comments: readonly PlanNodeComment[];
	onOpenPlan: () => void;
	/** A chip click: open the plan with that node's comment editor. */
	onOpenComment: (nodeId: string) => void;
	onRemoveComment: (nodeId: string) => void;
	onStart: () => void;
	onRevise: () => void;
	/** The composer's own send gate (setup, sync, compaction). */
	sendAllowed: boolean;
	/** The composer draft's pasted images: they ride the Revise message. */
	images?: readonly DraftImage[];
	onPasteImages?: (images: ImageContent[]) => void;
	onRemoveImage?: (id: string) => void;
}) {
	const controller = useOptionalInteractionLayers();
	const [draft, setDraft] = useState(value);
	useLayoutEffect(() => { setDraft(value); }, [revision, value]);
	const applyDraft = useCallback((next: string) => {
		setDraft(next);
		onChange(next);
	}, [onChange]);
	const hasRevision = draft.trim().length > 0 || comments.length > 0 || (images?.length ?? 0) > 0;
	const canRevise = sendAllowed && hasRevision;
	const canStart = sendAllowed && !hasRevision;
	return (
		<div data-testid="plan-approval-card" className="p-1.5">
			<div className="flex items-center gap-2 px-2.5 pt-1 pb-1.5">
				<span className="text-sm font-medium">The teacher proposed a plan</span>
				<button
					type="button"
					data-testid="plan-approval-open"
					onClick={onOpenPlan}
					className="ml-auto rounded-md px-1.5 py-0.5 text-sm text-primary transition-colors hover:bg-accent"
				>
					Open plan
				</button>
			</div>
			{comments.length > 0 && (
				<ul aria-label="Plan comments" className="flex flex-wrap gap-1.5 px-2.5 pb-1.5">
					{comments.map((comment) => (
						<li
							key={comment.nodeId}
							data-testid="plan-comment-chip"
							className="flex max-w-full items-center gap-0.5 rounded-lg border border-border/70 bg-background/60 text-xs"
						>
							<button
								type="button"
								onClick={() => onOpenComment(comment.nodeId)}
								title={`${comment.title}: ${comment.text}`}
								className="min-w-0 truncate py-1 pl-2 text-left transition-colors hover:text-foreground"
							>
								<span className="font-medium">{comment.title}</span>
								<span className="text-muted-foreground"> · {comment.text}</span>
							</button>
							<button
								type="button"
								aria-label={`Remove the comment on ${comment.title}`}
								onClick={() => onRemoveComment(comment.nodeId)}
								className="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
							>
								<XIcon className="size-3" />
							</button>
						</li>
					))}
				</ul>
			)}
			<div className="rounded-[10px] border border-border/70 bg-background/60 transition-colors focus-within:border-primary/50">
				{images && onRemoveImage && <DraftImageStrip images={images} onRemove={onRemoveImage} className="px-2.5 pt-2" />}
				<PathInput
					ref={inputRef}
					value={draft}
					onValueChange={applyDraft}
					onPasteImages={onPasteImages}
					onKeyDown={(e) => {
						if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
						if (e.key === "Escape" && onEscape) {
							controller?.claimEscape(e);
							e.preventDefault();
							e.stopPropagation();
							onEscape();
							return;
						}
						// Enter is Revise once there is something to send; an empty
						// Enter does nothing, so a stray key never starts the lesson.
						if (e.key === "Enter" && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
							e.preventDefault();
							if (canRevise) onRevise();
						}
					}}
					aria-label="Anything to change in the plan"
					placeholder="Anything to change? Click a node in the plan to comment on it."
					className="field-sizing-content lh-input max-h-40 min-h-10 w-full resize-none bg-transparent px-2.5 py-2 outline-none placeholder:text-muted-foreground/70"
				/>
			</div>
			<div className="flex justify-end gap-1.5 pt-1.5">
				<Button
					type="button"
					size="sm"
					variant={hasRevision ? "default" : "outline"}
					data-testid="plan-approval-revise"
					disabled={!canRevise}
					onClick={onRevise}
				>
					Revise
				</Button>
				<Button
					type="button"
					size="sm"
					variant={hasRevision ? "outline" : "default"}
					data-testid="plan-approval-start"
					disabled={!canStart}
					onClick={onStart}
				>
					Start teaching
				</Button>
			</div>
		</div>
	);
}

/**
 * The node comment editor, shown in the plan popup beside the clicked node.
 * Save with an empty box removes the comment. Esc cancels the edit only (the
 * popup stays open). Focused, it claims dictation like the question ask box.
 */
export function PlanCommentEditor({
	title,
	initial,
	onSave,
	onCancel,
	style,
}: {
	title: string;
	initial: string;
	onSave: (text: string) => void;
	onCancel: () => void;
	style: React.CSSProperties;
}) {
	const controller = useOptionalInteractionLayers();
	const [text, setText] = useState(initial);
	const textRef = useRef(initial);
	const [focused, setFocused] = useState(false);
	const apply = useCallback((next: string) => { textRef.current = next; setText(next); }, []);
	useDictationTarget(useCallback((spoken: string) => apply(joinDictation(textRef.current, spoken)), [apply]), focused);
	const save = () => onSave(textRef.current.trim());
	return (
		<div
			data-plan-comment-editor=""
			data-testid="plan-comment-editor"
			className="pointer-events-auto absolute z-10 w-72 rounded-xl border bg-card p-2 shadow-lg"
			style={style}
			onPointerDown={(e) => e.stopPropagation()}
		>
			<p className="truncate px-1 pb-1.5 text-xs text-muted-foreground">
				Comment on <span className="font-medium text-foreground">{title}</span>
			</p>
			<div className="rounded-[10px] border border-border/70 bg-background/60 transition-colors focus-within:border-primary/50">
				<PathInput
					value={text}
					onValueChange={apply}
					autoFocus
					onFocus={() => setFocused(true)}
					onBlur={() => setFocused(false)}
					defaultDropTarget={false}
					fileInsertion={false}
					onKeyDown={(e) => {
						if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
						if (e.key === "Escape") {
							controller?.claimEscape(e);
							e.preventDefault();
							e.stopPropagation();
							onCancel();
							return;
						}
						if (e.key === "Enter" && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
							e.preventDefault();
							e.stopPropagation();
							save();
						}
					}}
					aria-label={`Comment on ${title}`}
					placeholder="What should change here?"
					className="field-sizing-content lh-input max-h-32 min-h-9 w-full resize-none bg-transparent px-2.5 py-2 text-sm outline-none placeholder:text-muted-foreground/70"
				/>
			</div>
			<div className="flex justify-end gap-1.5 pt-1.5">
				{initial && (
					<Button type="button" size="xs" variant="ghost" onClick={() => onSave("")}>
						Remove
					</Button>
				)}
				<Button type="button" size="xs" variant="ghost" onClick={onCancel}>
					Cancel
				</Button>
				<Button type="button" size="xs" data-testid="plan-comment-save" disabled={!text.trim() && !initial} onClick={save}>
					Save
				</Button>
			</div>
		</div>
	);
}
