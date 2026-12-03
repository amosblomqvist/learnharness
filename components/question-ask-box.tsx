"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { LightbulbIcon, MessageCircleQuestionIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { joinDictation, useDictationTarget } from "@/components/dictation";
import { PathInput } from "@/components/path-input";
import { DraftImageStrip } from "@/components/draft-images";
import type { DraftImage } from "@/components/pasted-images";
import type { ImageContent } from "@earendil-works/pi-ai";
import { composingQuestionKey, pluginQuestionKeySuppressed } from "./plugin-question-keys";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";

export const ASK_BOX_PLACEHOLDER = "Ask the teacher about this question…";
const ASK_BOX_IDLE_HINT = "↵ ask · ⇧↵ newline";

/**
 * THE QUESTION'S ASK BOX: the learner's way to talk to the teacher without
 * answering. It sits as the last row of the dock shell, under the question
 * card (or its invitation / scroll-folded bar), and offers two things:
 *
 *   Ask teacher  pauses the question and sends the text as a normal message,
 *                with any images pasted into the box (images alone will do).
 *   Hint         asks the cheap helper for a small nudge; the box text, if
 *                any, tells it what he wants. Only when the card is open.
 *                The helper reads text only: pasted images stay in the box.
 *
 * Enter asks (Shift+Enter is a newline), and EVERY Enter here is claimed, so
 * the answer is never submitted from this field. Esc is claimed too: it stops
 * dictation and never opens the Dismiss dialog. The box owns dictation only
 * while it has focus; the buttons keep that focus (no blur on press), so a
 * dictated tail still lands here before the text is sent.
 */
export function QuestionAskBox({
	value,
	revision,
	focusToken = 0,
	onChange,
	canHint,
	hintEnabled,
	hintPending,
	askDisabledReason,
	onAsk,
	onHint,
	onEscape,
	onFocusChange,
	inputRef,
	images,
	onPasteImages,
	onRemoveImage,
}: {
	/** The draft text and a revision that bumps when the page replaces it. */
	value: string;
	revision: number;
	/** Bumps when the box should take focus (text moved in from elsewhere). */
	focusToken?: number;
	onChange: (value: string) => void;
	/** The question can take hints at all (graded, not a prediction). */
	canHint: boolean;
	/** The Hint button is usable now (card open, turn saved, none in flight). */
	hintEnabled: boolean;
	hintPending: boolean;
	/** Why Ask teacher is off right now, shown in the footer; null = ready. */
	askDisabledReason: string | null;
	/** Ask teacher: the text is the box's text (read live, after any dictation lands). */
	onAsk: () => void;
	onHint: () => void;
	/** Esc stops dictation (the page's hook). */
	onEscape?: () => void;
	onFocusChange?: (focused: boolean) => void;
	inputRef?: RefObject<HTMLDivElement | null>;
	/** The box's pasted images (the page owns them); absent: it takes none. */
	images?: readonly DraftImage[];
	onPasteImages?: (images: ImageContent[]) => void;
	onRemoveImage?: (id: string) => void;
}) {
	const controller = useOptionalInteractionLayers();
	const [draft, setDraft] = useState(value);
	// Dictation finals can arrive back to back before React commits.
	const draftRef = useRef(value);
	const localRef = useRef<HTMLDivElement>(null);
	const fieldRef = inputRef ?? localRef;
	const [focused, setFocused] = useState(false);
	useLayoutEffect(() => { draftRef.current = value; setDraft(value); }, [revision, value]);
	const apply = useCallback((next: string) => {
		draftRef.current = next;
		setDraft(next);
		onChange(next);
	}, [onChange]);
	useDictationTarget(useCallback((text: string) => apply(joinDictation(draftRef.current, text)), [apply]), focused);
	const focusRef = useRef(onFocusChange);
	focusRef.current = onFocusChange;
	useEffect(() => { focusRef.current?.(focused); }, [focused]);
	useEffect(() => () => focusRef.current?.(false), []);
	// Only a token that changes while mounted takes focus: a box mounting
	// for a new question never steals it.
	const focusedToken = useRef(focusToken);
	useEffect(() => {
		if (focusToken === focusedToken.current) return;
		focusedToken.current = focusToken;
		if (isInteractionScopeEligible(fieldRef.current, controller)) fieldRef.current?.focus();
	}, [focusToken, fieldRef, controller]);

	const canAsk = askDisabledReason === null && (draft.trim().length > 0 || (images?.length ?? 0) > 0);
	// Pressing a button must not move focus out of the box: the dictation
	// claim and the caret stay where the learner was typing.
	const keepFocus = (event: { preventDefault(): void }) => event.preventDefault();
	return (
		<div data-testid="question-ask-box" className="border-t border-border/60 p-1.5">
			<div className="rounded-[10px] border border-border/70 bg-background/60 transition-colors focus-within:border-primary/50">
				{images && onRemoveImage && <DraftImageStrip images={images} onRemove={onRemoveImage} className="px-2.5 pt-2" />}
				<PathInput
					ref={fieldRef}
					value={draft}
					onValueChange={apply}
					onPasteImages={onPasteImages}
					onFocus={() => setFocused(true)}
					onBlur={() => setFocused(false)}
					onKeyDown={(e) => {
						if (composingQuestionKey(e) || pluginQuestionKeySuppressed(e)) return;
						if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
						if (e.key === "Escape") {
							controller?.claimEscape(e);
							e.preventDefault();
							e.stopPropagation();
							onEscape?.();
							return;
						}
						// Enter (and the universal Mod+Enter) is ALWAYS claimed here:
						// empty text asks nothing, but must never submit the answer.
						if (e.key === "Enter" && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
							e.preventDefault();
							e.stopPropagation();
							if (canAsk) onAsk();
						}
					}}
					aria-label="Ask the teacher about this question"
					placeholder={ASK_BOX_PLACEHOLDER}
					className="field-sizing-content lh-input max-h-32 min-h-9 w-full resize-none bg-transparent px-2.5 py-2 outline-none placeholder:text-muted-foreground/70"
				/>
				<div className="flex items-center justify-between gap-2 p-1">
					<span aria-hidden={askDisabledReason === null} className="pl-1.5 text-xs text-muted-foreground">
						{askDisabledReason ?? ASK_BOX_IDLE_HINT}
					</span>
					<div className="flex items-center gap-1.5">
						{canHint && (
							<Button
								type="button"
								variant="outline"
								size="sm"
								data-testid="question-hint-button"
								disabled={!hintEnabled || hintPending}
								onPointerDown={keepFocus}
								onMouseDown={keepFocus}
								onClick={onHint}
							>
								<LightbulbIcon aria-hidden className="size-3.5" />
								Hint
							</Button>
						)}
						<Button
							type="button"
							variant="outline"
							size="sm"
							data-testid="question-ask-button"
							disabled={!canAsk}
							onPointerDown={keepFocus}
							onMouseDown={keepFocus}
							onClick={onAsk}
						>
							<MessageCircleQuestionIcon aria-hidden className="size-3.5" />
							Ask teacher
						</Button>
					</div>
				</div>
			</div>
		</div>
	);
}
