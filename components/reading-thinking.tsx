"use client";

import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { joinDictation, useDictationTarget } from "@/components/dictation";
import { composingQuestionKey, pluginQuestionKeySuppressed } from "./plugin-question-keys";
import { PathInput } from "@/components/path-input";
import { ArrowUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";

/**
 * The reading-thinking field (owner design 2026-10-03, "two questions per
 * teaching unit"): a quiet textarea for thinking WHILE READING the
 * teaching prose — the same transfer channel the question dock's "Your
 * thinking" gives the answer, opened one phase earlier. It mounts while a
 * teach-phase check waits behind its reveal (the same cue that collapses
 * the check), rides the check answer as the SEPARATE `readingThinking`
	 * channel unless sent to the step's side conversation first.
 *
 * Dictation: while the check sits UNREVEALED this field is the primary
 * target (the dock releases its claim — dictated reading-thoughts land
 * here, not in the hidden quiz field); once the learner reveals the
 * check, the dock reclaims and this field is plain typing.
 */
export function ReadingThinkingField({
	value,
	revision,
	onChange,
	onEscape,
	onOpen,
	onSend,
	sending,
	dictationActive,
	claim,
	inputRef,
}: {
	value: string;
	revision: number;
	onChange: (v: string) => void;
	/** Esc in the field stops dictation (threaded from the page's hook). */
	onEscape?: () => void;
	/** The empty field can open a waiting check after dictation finishes. */
	onOpen?: () => void;
	onSend?: (openWhenEmpty?: () => void) => void;
	sending?: boolean;
	dictationActive?: boolean;
	/** Primary dictation claim — true while the check is behind its reveal. */
	claim: boolean;
	inputRef?: RefObject<HTMLDivElement | null>;
}) {
	const controller = useOptionalInteractionLayers();
	const [draft, setDraft] = useState(value);
	// Appends may arrive back-to-back before React commits. Like Chat's
	// submit mirror, this ref includes every edit synchronously.
	const draftRef = useRef(value);
	useLayoutEffect(() => { draftRef.current = value; setDraft(value); }, [revision, value]);
	const applyDraft = useCallback((next: string) => {
		draftRef.current = next;
		setDraft(next);
		onChange(next);
	}, [onChange]);
	useDictationTarget(
		useCallback((text: string) => applyDraft(joinDictation(draftRef.current, text)), [applyDraft]),
		claim,
	);
	const ownsSendKey = !!onSend && !!(onOpen || draft.trim() || dictationActive || sending);
	return (
		<div
			data-testid="reading-thinking-field"
			className={`pointer-events-auto mb-2 rounded-2xl border bg-card/60 px-3 py-2 transition-colors focus-within:border-primary/50${onSend ? " grid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-2" : ""}`}
		>
			<div className="col-span-full pb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
				Thinking while reading
			</div>
			<PathInput
				ref={inputRef}
				value={draft}
				data-reading-submit={ownsSendKey ? "" : undefined}
				onValueChange={applyDraft}
				/* py-0.5 (owner round, 2026-10-07): the scrollbar fix. Source
				   Sans 3's font box is 22px at 16px; lh-input's 1.25 leading
				   gives a 20px line box — the content area sticks 1px below the
				   line, Chromium counts it in scrollHeight, and a zero-padding
				   textarea turns that into a permanent 1px scroll (the bar shows
				   empty and at every size below max-h). 2px of vertical padding
				   absorbs it — the same absorption the composer and dock fields
				   get implicitly from their py-2. Line-height stays 1.25 (the
				   caret law, typography round 2). */
				onKeyDown={(e) => {
					if (composingQuestionKey(e) || pluginQuestionKeySuppressed(e)) return;
					if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
					if (e.key === "Escape") {
						controller?.claimEscape(e);
						// Esc stops dictation (the strip's rule) — claimed so the
						// window chain doesn't also read it as abort-turn.
						e.preventDefault();
						e.stopPropagation();
						onEscape?.();
						return;
					}
					if (e.key === "Enter" && !e.altKey && (!e.shiftKey || e.metaKey || e.ctrlKey) &&
						(onOpen || (onSend && (draftRef.current.trim() || dictationActive || sending)))) {
						e.preventDefault();
						e.stopPropagation();
						if (!sending) {
							if (onSend) onSend(onOpen);
							else onOpen?.();
						}
						return;
					}
					// With an expanded check and an empty field, plain Enter remains a newline.
					if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
						e.preventDefault();
						e.currentTarget.blur();
					}
				}}
				placeholder="Whatever comes to mind as you read."
				className="field-sizing-content lh-input max-h-40 w-full resize-none bg-transparent py-0.5 outline-none placeholder:text-muted-foreground/70"
			/>
			{onSend && <Button type="button" size="icon-xs" aria-label="Send reading thought" title="Send reading thought"
				disabled={sending || (!draft.trim() && !dictationActive)} onClick={() => onSend()}>
				<ArrowUp aria-hidden="true" />
			</Button>}
		</div>
	);
}
