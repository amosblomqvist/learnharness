"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { ArrowRightIcon, CornerDownLeftIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { PathInput } from "@/components/path-input";
import { AttachFilesButton } from "@/components/attach-files-button";
import { useInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./interaction-scope";

// Corner radii are concentric: shell rounded-2xl (16px) − row padding p-1.5 (6px) = button rounded-[10px].
/** Precedence: stop a busy stream, else send, else (practice pause only) fire the next-problem signal. */
export function enterAction(state: {
	busy: boolean;
	canSend: boolean;
	/** Practice session, nothing active, no turn or compaction in flight. */
	nextProblem?: boolean;
}): "stop" | "send" | "next" | "none" {
	// While a turn runs, typed text makes Enter a steer; an empty composer's Enter stays stop.
	if (state.busy) return state.canSend ? "send" : "stop";
	if (state.canSend) return "send";
	if (state.nextProblem) return "next";
	return "none";
}

/** The owning Chat keeps the draft in a ref so typing doesn't rerender the transcript; `revision` signals parent-driven resets. */
export function ChatSessionComposer({
	busy,
	value,
	revision,
	onChange,
	onSend,
	onStop,
	sendAllowed,
	dictationActive,
	autoFocus,
	inputRef,
	onEscape,
	placeholder,
	nextProblem,
	onNext,
}: {
	busy: boolean;
	value: string;
	revision: number;
	onChange: (value: string) => void;
	onSend: () => void;
	onStop: () => void;
	sendAllowed: boolean;
	dictationActive: boolean;
	autoFocus?: boolean;
	inputRef?: React.RefObject<HTMLDivElement | null>;
	onEscape?: () => void;
	placeholder?: string;
	nextProblem?: boolean;
	onNext?: () => void;
}) {
	const [draft, setDraft] = useState(value);
	useLayoutEffect(() => { setDraft(value); }, [revision, value]);
	const canSend = sendAllowed && (draft.trim().length > 0 || dictationActive);
	const applyDraft = useCallback((next: string) => {
		setDraft(next);
		onChange(next);
	}, [onChange]);

	return (
		<Composer
			busy={busy}
			value={draft}
			onChange={applyDraft}
			onSend={onSend}
			onStop={onStop}
			canSend={canSend}
			autoFocus={autoFocus}
			inputRef={inputRef}
			onEscape={onEscape}
			placeholder={placeholder}
			nextProblem={nextProblem}
			onNext={onNext}
		/>
	);
}

export function Composer({
	busy,
	value,
	onChange,
	onSend,
	onStop,
	canSend,
	autoFocus,
	inputRef,
	onEscape,
	placeholder = "Message the teacher",
	nextProblem = false,
	onNext,
}: {
	busy: boolean;
	value: string;
	onChange: (v: string) => void;
	onSend: () => void;
	onStop: () => void;
	canSend: boolean;
	autoFocus?: boolean;
	/** Focused when a dictation run ends. */
	inputRef?: React.RefObject<HTMLDivElement | null>;
	/** Stops a running dictation on Escape. */
	onEscape?: () => void;
	placeholder?: string;
	/** Enter on the empty composer fires the next-problem signal. */
	nextProblem?: boolean;
	onNext?: () => void;
}) {
	const controller = useInteractionLayers();
	const act = () => {
		const action = enterAction({ busy, canSend, nextProblem });
		if (action === "stop") onStop();
		else if (action === "send") onSend();
		else if (action === "next") onNext?.();
	};
	const ownInputRef = useRef<HTMLDivElement>(null);
	const editorRef = inputRef ?? ownInputRef;
	return (
		<form
			data-testid="composer"
			className="flex items-end gap-1 p-1.5"
			onSubmit={(e) => {
				e.preventDefault();
				act();
			}}
		>
			<AttachFilesButton editorRef={editorRef} />
			<PathInput
				ref={editorRef}
				value={value}
				onValueChange={onChange}
				defaultDropTarget
				onKeyDown={(e) => {
					if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
					// stopPropagation so the window-level chain doesn't also abort a turn.
					if (e.key === "Escape" && onEscape) {
						controller.claimEscape(e);
						e.preventDefault();
						e.stopPropagation();
						onEscape();
						return;
					}
					if (e.key === "Enter" && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
						e.preventDefault();
						act();
					}
				}}
				placeholder={placeholder}
				autoFocus={autoFocus}
				className="field-sizing-content lh-input jlt-ui-input max-h-[9.5rem] min-h-8 flex-1 resize-none bg-transparent px-1.5 py-1 outline-none placeholder:text-jlt-faint"
			/>
			
			{/* With text typed during a turn the button stays Send (steering must be clickable); only an empty
				 composer shows Stop. In the practice pause an empty composer shows Next problem. */}
				{nextProblem && !busy && !canSend ? (
					<button
						type="submit"
						data-testid="next-problem-button"
						aria-label="Next problem"
						className="flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-sm bg-foreground px-3 font-ui text-sm font-medium text-background transition-colors duration-100 hover:bg-foreground/90"
					>
						Next problem
						<ArrowRightIcon className="size-4" />
					</button>
				) : (
					busy && !canSend ? (
						<button
							type="submit"
							aria-label="Stop"
							data-testid="composer-stop"
							className="flex h-8 shrink-0 items-center gap-1.5 rounded-sm border border-border px-2.5 font-ui text-sm text-foreground transition-colors duration-100 hover:bg-jlt-hover"
						>
							Stop
							<span className="font-mono text-[10.5px] text-jlt-mute">esc</span>
						</button>
					) : (
						<button
							type="submit"
							aria-label="Send"
							disabled={!busy && !canSend}
							className={cn(
								"flex size-8 shrink-0 items-center justify-center rounded-sm transition-colors duration-100",
								canSend ? "bg-foreground text-background hover:bg-foreground/90" : "bg-jlt-active text-jlt-faint",
							)}
						>
							<CornerDownLeftIcon className="size-4" />
						</button>
					)
				)}
		</form>
	);
}
