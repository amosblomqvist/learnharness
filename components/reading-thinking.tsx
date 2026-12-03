"use client";

import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { joinDictation, useDictationTarget } from "@/components/dictation";
import { composingQuestionKey } from "./ime";
import { PathInput } from "@/components/path-input";
import { useInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./interaction-scope";

// Rides the check answer as a separate `readingThinking` channel, never merged with the quiz thinking.
// While the check is unrevealed this field holds the dictation claim; once revealed the dock reclaims it.
export function ReadingThinkingField({
	value,
	revision,
	onChange,
	onEscape,
	onOpen,
	claim,
	inputRef,
}: {
	value: string;
	revision: number;
	onChange: (v: string) => void;
	onEscape?: () => void;
	/** Present while the check is closed: Enter opens it. The caller finishes dictation first so the flush lands here. */
	onOpen?: () => void;
	claim: boolean;
	inputRef?: RefObject<HTMLDivElement | null>;
}) {
	const controller = useInteractionLayers();
	const [draft, setDraft] = useState(value);
	// Appends may arrive back-to-back before React commits, so this ref tracks every edit synchronously.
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
	return (
		<div
			data-testid="reading-thinking-field"
			className="pointer-events-auto mb-2 rounded-2xl border bg-card/60 px-3 py-2 transition-colors focus-within:border-primary/50"
		>
			<div className="pb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
				Thinking while reading
			</div>
			<PathInput
				ref={inputRef}
				value={draft}
				onValueChange={applyDraft}
				onKeyDown={(e) => {
					if (composingQuestionKey(e)) return;
					if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
					if (e.key === "Escape") {
						controller.claimEscape(e);
						// Claimed so the window chain doesn't also read it as abort-turn.
						e.preventDefault();
						e.stopPropagation();
						onEscape?.();
						return;
					}
					// The caller's finishDictation lands spoken text here before the check opens.
					if (e.key === "Enter" && onOpen !== undefined && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
						e.preventDefault();
						e.stopPropagation();
						onOpen();
						return;
					}
					// No submit button here (the check's submit carries this field), so ⌘↵ just blurs.
					if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
						e.preventDefault();
						e.currentTarget.blur();
					}
				}}
				placeholder="Whatever comes to mind as you read."
				/* py-0.5: the 22px font box overflows the 20px line box by 1px, which a zero-padding textarea turns into a permanent scrollbar. */
				className="field-sizing-content lh-input max-h-40 w-full resize-none bg-transparent py-0.5 outline-none placeholder:text-muted-foreground/70"
			/>
		</div>
	);
}
