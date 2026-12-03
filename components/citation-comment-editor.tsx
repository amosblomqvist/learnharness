"use client";

import { useEffect, useRef, useState } from "react";
import { CITATION_MAX_COMMENT_LENGTH } from "@/src/core";
import { Button } from "./ui/button";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";

/**
 * THE CITATION COMMENT EDITOR (2026-10-31; behaviour follows T3 Code's
 * citation comment editor, MIT). Enter saves, ⌘/Ctrl+Enter saves and
 * sends, Shift+Enter is a newline, Escape cancels. Clicking away or moving
 * focus out commits a typed draft; an over-length draft keeps the popover
 * open rather than being dropped.
 */

export type CommentDismissal = "escape" | "outside" | "focus-out";

export function commentDismissalOutcome({ reason, draft, saved }: {
	reason: CommentDismissal;
	/** null = nothing typed since opening. */
	draft: string | null;
	saved: string | undefined;
}): "close" | "commit" | "keep-open" {
	if (reason === "escape" || draft === null) return "close";
	if (draft.trim() === (saved ?? "").trim()) return "close";
	if (draft.length > CITATION_MAX_COMMENT_LENGTH) return "keep-open";
	return "commit";
}

export function commentKeyAction(event: { key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; isComposing: boolean }): "save" | "save-send" | "cancel" | null {
	if (event.isComposing) return null;
	if (event.key === "Escape") return "cancel";
	if (event.key !== "Enter" || event.shiftKey) return null;
	return event.metaKey || event.ctrlKey ? "save-send" : "save";
}

/** The editor's words. The citation comment is the default; the selection
 *  Ask reuses the same small field to send a question to the teacher. */
export interface CommentEditorCopy {
	label: string;
	description: string;
	placeholder: string;
	save: string;
	tooLong: string;
	shorten: string;
}

export const CITATION_COMMENT_COPY: CommentEditorCopy = {
	label: "Comment on selected text",
	description: "Enter to save the citation comment; Command/Ctrl+Enter to save and send; Shift+Enter for a new line.",
	placeholder: "Add an optional comment...",
	save: "Save",
	tooLong: "Comments can contain up to 8,000 characters.",
	shorten: "Shorten comment",
};

export function CitationCommentEditor({ initial, onDraftChange, onSave, onCancel, copy = CITATION_COMMENT_COPY, requireText = false, blocked = null }: {
	initial: string | undefined;
	/** Every keystroke, so the dismissal policy can commit what was typed. */
	onDraftChange: (draft: string) => void;
	onSave: (comment: string, andSend: boolean) => void;
	onCancel: () => void;
	copy?: CommentEditorCopy;
	/** An empty draft cannot be saved (a question, unlike a comment, needs words). */
	requireText?: boolean;
	/** Why saving is off right now, shown under the field; null = it is not. */
	blocked?: string | null;
}) {
	const controller = useOptionalInteractionLayers();
	const [draft, setDraft] = useState(initial ?? "");
	const areaRef = useRef<HTMLTextAreaElement>(null);
	const tooLong = draft.length > CITATION_MAX_COMMENT_LENGTH;
	const saveable = !tooLong && blocked === null && (!requireText || draft.trim().length > 0);
	useEffect(() => { if (isInteractionScopeEligible(areaRef.current, controller)) areaRef.current?.focus(); }, [controller]);
	return (
		<div className="flex flex-col gap-2">
			<textarea
				ref={areaRef}
				value={draft}
				rows={2}
				aria-label={copy.label}
				aria-description={copy.description}
				placeholder={copy.placeholder}
				className="field-sizing-content max-h-40 min-h-16 w-full resize-none rounded-md border bg-background px-2 py-1.5 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
				onChange={(event) => { setDraft(event.target.value); onDraftChange(event.target.value); }}
				onKeyDown={(event) => {
					if (!isInteractionScopeEligible(areaRef.current, controller)) return;
					const action = commentKeyAction({ ...event, isComposing: event.nativeEvent.isComposing || event.keyCode === 229 });
					if (action === null) return;
					event.preventDefault();
					event.stopPropagation();
					if (action === "cancel") onCancel();
					else if (saveable) onSave(draft, action === "save-send");
				}}
			/>
			{tooLong ? (
				<p role="status" className="text-xs text-destructive">{copy.tooLong}</p>
			) : blocked ? (
				<p role="status" data-testid="comment-editor-blocked" className="text-xs text-muted-foreground">{blocked}</p>
			) : null}
			<div className="flex justify-end gap-2">
				<Button type="button" size="xs" variant="outline" onPointerDown={(event) => event.preventDefault()} onClick={onCancel}>Cancel</Button>
				<Button type="button" size="xs" data-testid="comment-editor-save" disabled={!saveable} onPointerDown={(event) => event.preventDefault()} onClick={() => onSave(draft, false)}>
					{tooLong ? copy.shorten : copy.save}
				</Button>
			</div>
		</div>
	);
}
