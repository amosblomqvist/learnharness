"use client";

/**
 * INLINE PROMPT EDITOR (issue #1637, "edit a sent prompt and retry from that
 * point"): the learner row's pencil swaps the passage for this editor. The
 * edit is destructive — the server truncates everything after the prompt and
 * re-runs the turn — so a prompt with a tail asks first. The tail count comes
 * from the fingerprint the view attached (server-computed), never from a
 * client recount.
 *
 * The editor owns only its draft, confirmation and pending/error display.
 * onSave does the network work; a rejection keeps the editor open with the
 * server's message so the learner can adjust and retry.
 */

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { PROMPT_EDIT_MAX_CHARS, type LhViewMessage, type PromptEditFingerprint } from "@/src/core";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";
import type { SessionStatus } from "./session-core";

/** The editor's starting draft: the message's text parts joined exactly like
 *  the server's editablePromptText (images stay in the record, not the
 *  draft). */
export function promptDraftText(message: Pick<LhViewMessage, "parts">): string {
	return message.parts
		.filter((part) => part.type === "text")
		.map((part) => part.text ?? "")
		.join("\n");
}

/**
 * Whether the learner row offers the pencil. The row is the interactive
 * surface: markers, tool results, assistant messages, plugin questions,
 * side-thread content and host markdown never reach it. A live turn or
 * compaction hides the affordance; a failed turn (status error) stays
 * editable so its prompt can be corrected.
 */
export function promptEditAffordance(args: {
	fingerprint?: PromptEditFingerprint;
	busy: boolean;
	compacting: boolean;
	status: SessionStatus;
}): PromptEditFingerprint | undefined {
	const { fingerprint, busy, compacting, status } = args;
	if (!fingerprint || busy || compacting) return undefined;
	if (status !== "ready" && status !== "error") return undefined;
	return fingerprint;
}

export function PromptEditor({
	initialText,
	fingerprint,
	onSave,
	onCancel,
}: {
	initialText: string;
	fingerprint: PromptEditFingerprint;
	onSave: (text: string) => Promise<void>;
	onCancel: () => void;
}) {
	const [text, setText] = useState(initialText);
	const [saving, setSaving] = useState(false);
	const [confirming, setConfirming] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const inputRef = useRef<HTMLTextAreaElement>(null);

	useEffect(() => {
		const input = inputRef.current;
		if (!input) return;
		input.focus({ preventScroll: true });
		input.setSelectionRange?.(input.value.length, input.value.length);
	}, []);

	const canSave = !saving && text !== initialText && text.trim().length > 0 && text.length <= PROMPT_EDIT_MAX_CHARS;

	const save = async () => {
		if (!canSave || saving) return;
		setSaving(true);
		setError(null);
		try {
			await onSave(text);
		} catch (err) {
			// Keep the editor open with the server's message; the learner can
			// fix the draft and try again.
			setConfirming(false);
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSaving(false);
		}
	};

	const requestSave = () => {
		if (!canSave || saving) return;
		if (fingerprint.tailLength > 0 && !confirming) {
			setConfirming(true);
			return;
		}
		void save();
	};

	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (saving) return;
		if (event.key === "Escape") {
			// Claim Esc: the app's one-Esc law must not also open the abort chain.
			event.preventDefault();
			event.stopPropagation();
			if (confirming) setConfirming(false);
			else onCancel();
			return;
		}
		if (event.key === "Enter") {
			const native = event.nativeEvent as { isComposing?: boolean; keyCode?: number };
			// An IME commits its composition with Enter; that Enter is not a save.
			if (native?.isComposing || native?.keyCode === 229) return;
			// Shift+Enter keeps the textarea's newline default.
			if (event.shiftKey) return;
			event.preventDefault();
			event.stopPropagation();
			requestSave();
		}
	};

	return (
		<div data-testid="prompt-editor" className="flex w-full flex-col gap-2" onKeyDown={onKeyDown}>
			<Textarea
				ref={inputRef}
				data-testid="prompt-edit-input"
				aria-label="Edit prompt"
				className="min-h-16 resize-y font-ui text-xs"
				rows={3}
				value={text}
				maxLength={PROMPT_EDIT_MAX_CHARS}
				disabled={saving}
				aria-invalid={error ? true : undefined}
				onChange={(event) => {
					setText(event.target.value);
					setError(null);
				}}
			/>
			{error && (
				<p role="alert" data-testid="prompt-edit-error" className="text-xs text-destructive">
					{error}
				</p>
			)}
			{confirming ? (
				<div className="rounded-md border border-destructive/50 bg-destructive/10 p-2">
					<p className="text-xs text-foreground" data-testid="prompt-edit-confirm-text">
						Replace this prompt and discard {fingerprint.tailLength} later message(s)? This cannot be undone.
					</p>
					<div className="mt-2 flex justify-end gap-2">
						<Button type="button" variant="ghost" size="xs" data-testid="prompt-edit-confirm-cancel"
							disabled={saving} onClick={() => setConfirming(false)}>
							Cancel
						</Button>
						<Button type="button" variant="destructive" size="xs" data-testid="prompt-edit-confirm"
							disabled={saving} onClick={() => void save()}>
							{saving ? "Replacing…" : "Replace & retry"}
						</Button>
					</div>
				</div>
			) : (
				<div className="flex items-center justify-between gap-2">
					<span className="text-[11px] text-muted-foreground">Enter saves · Shift+Enter for a new line · Esc cancels</span>
					<div className="flex justify-end gap-2">
						<Button type="button" variant="ghost" size="xs" data-testid="prompt-edit-cancel"
							disabled={saving} onClick={onCancel}>
							Cancel
						</Button>
						<Button type="button" size="xs" data-testid="prompt-edit-save" disabled={!canSave} onClick={requestSave}>
							{saving ? "Saving…" : "Save & retry"}
						</Button>
					</div>
				</div>
			)}
		</div>
	);
}
