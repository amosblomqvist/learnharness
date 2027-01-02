"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PluginSideQuestionProps } from "@/src/core";
import { joinDictation } from "./dictation";
import { useDictationActive } from "./dictation-state";
import { run, useAbortDictation } from "./plugin-composer";
import { claimPluginInputFocus, usePluginDictation } from "./plugin-dictation";
import { composingQuestionKey, pluginQuestionKeySuppressed } from "./plugin-question-keys";
import { Button } from "./ui/button";
import { SideThreadBody } from "./side-thread";

export const SIDE_QUESTION_TITLE = "Side question";
/** In reading order, the input last. */
const CONTROLS = '[data-testid="side-retry"], [data-side-action]:not([aria-disabled="true"]), [data-testid="side-thread-input"]';

export function validateSideQuestion({ title, messages, draft, onDraftChange, onAsk, onRetry, onStop, actions, readOnlyReason, onClose }: PluginSideQuestionProps) {
	if (typeof title !== "string" || !title.trim()) throw new TypeError("Side question title must be nonblank.");
	if (!Array.isArray(messages) || messages.some(message => (message?.role !== "user" && message?.role !== "assistant") || typeof message.text !== "string")) {
		throw new TypeError("Side question messages must have a user or assistant role and text.");
	}
	if (typeof draft !== "string") throw new TypeError("Side question draft must be a string.");
	if ([onDraftChange, onAsk, onStop].some(callback => typeof callback !== "function")) throw new TypeError("Side question requires onDraftChange, onAsk and onStop callbacks.");
	if ([onRetry, onClose].some(callback => callback !== undefined && typeof callback !== "function")) throw new TypeError("Side question onRetry and onClose must be callbacks.");
	if (readOnlyReason !== undefined && (typeof readOnlyReason !== "string" || !readOnlyReason.trim())) throw new TypeError("Side question readOnlyReason must be nonblank.");
	if (actions === undefined) return;
	if (!Array.isArray(actions) || actions.some(action => typeof action?.key !== "string" || !action.key || typeof action.label !== "string" || !action.label.trim() || typeof action.onSelect !== "function")) {
		throw new TypeError("Side question actions require a key, a nonblank label and onSelect.");
	}
	if (new Set(actions.map(action => action.key)).size !== actions.length) throw new TypeError("Side question action keys must be unique.");
}

/** The native Side question body over a plugin's own conversation. */
export function PluginSideQuestion({ title, messages, answering = false, partial = "", error, draft, onDraftChange, onAsk, onRetry, onStop, actions = [], readOnlyReason, close, report, signal, finishBeforeClose, anchor, docked, pin, startDrag }: Omit<PluginSideQuestionProps, "onClose"> & {
	signal: AbortSignal;
	finishBeforeClose: { current?: () => Promise<void> };
	close(): void;
	report(error: unknown): void;
	anchor: HTMLElement;
	docked: boolean;
	pin: React.ReactNode;
	startDrag: (event: React.PointerEvent<HTMLElement>) => void;
}) {
	// The plugin controls the draft, but may deliver a new prop after Send
	// reads it. Keep edits and the final transcript available in the same turn.
	const currentDraft = useRef(draft);
	const [visibleDraft, setVisibleDraft] = useState(draft);
	useLayoutEffect(() => { currentDraft.current = draft; setVisibleDraft(draft); }, [draft]);
	const writeDraft = (text: string) => {
		currentDraft.current = text; setVisibleDraft(text);
		return onDraftChange(text);
	};
	// Opening another card must not replace the app's prewarmed speech token.
	const recording = usePluginDictation({ warmOnMount: false, disabled: readOnlyReason !== undefined, append: async text => {
		if (signal.aborted) return;
		try { await writeDraft(joinDictation(currentDraft.current, text)); }
		catch (cause) { report(cause); throw cause; }
	} });
	useAbortDictation(signal, recording.cancel);
	const readOnly = readOnlyReason !== undefined;
	const cancelRecording = recording.cancel;
	useEffect(() => { if (readOnly) cancelRecording(); }, [readOnly, cancelRecording]);
	const blocked = useDictationActive() && !recording.active;
	// Claimed even when nothing can record here, so the shortcut never starts
	// the lesson's recorder from inside this window.
	const toggle = useCallback(() => { if (!readOnly && !blocked && !signal.aborted) recording.toggle(); }, [readOnly, blocked, signal, recording.toggle]);
	const body = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		if (body.current) return claimPluginInputFocus(body.current, { toggleDictation: toggle });
	}, [toggle]);
	useLayoutEffect(() => {
		finishBeforeClose.current = recording.active ? recording.finish : undefined;
		return () => { finishBeforeClose.current = undefined; };
	}, [finishBeforeClose, recording.active, recording.finish]);
	// The app's Tab moves between text fields only, so the buttons need their own stop.
	const cycle = (event: React.KeyboardEvent<HTMLDivElement>) => {
		if (event.key !== "Tab" || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || composingQuestionKey(event) || pluginQuestionKeySuppressed(event)) return;
		const controls = [...event.currentTarget.querySelectorAll<HTMLElement>(CONTROLS)];
		if (!controls.length) return;
		event.preventDefault(); event.stopPropagation();
		const index = controls.indexOf(event.target as HTMLElement);
		// From anywhere else in the window, start at the input.
		controls[index < 0 && !readOnly ? controls.length - 1 : (index + 1) % controls.length]!.focus({ preventScroll: true });
	};
	return <div className="contents" ref={body} onKeyDown={cycle}><SideThreadBody
		title={title} retryable={!!onRetry} viewOnly={readOnlyReason}
		state={{ threadId: "plugin", segmentId: "plugin", mode: docked ? "panel" : "popover", anchor: { kind: "element", element: anchor },
			messages: messages.map(({ role, text, stopped }, index) => ({ id: String(index), at: "", role, text, stopped })), answering, streamText: partial, error }}
		draft={visibleDraft} readDraft={() => currentDraft.current} onDraftChange={text => run(() => writeDraft(text), report)}
		dictation={readOnly ? undefined : { ...recording, blocked, toggle }}
		onAsk={async (question, retry) => {
			if (signal.aborted) return false;
			if (retry) { if (onRetry) run(onRetry, report); return false; }
			try {
				const accepted = await onAsk(question);
				return !signal.aborted && accepted !== false;
			} catch (cause) { report(cause); return false; }
		}}
		onStop={() => run(onStop, report)} onClose={close} onExpand={() => {}} onFloat={() => {}}
		onDragStart={startDrag} docked={docked} pin={pin}
		inputActions={actions.length > 0 && <div className="flex flex-wrap gap-1.5">{actions.map(action => <Button key={action.key} type="button" data-side-action="" variant="outline" size="xs" className="font-ui aria-disabled:opacity-50"
			// Not natively disabled: losing focus would send the next Escape to the page below.
			title={action.title} aria-disabled={action.disabled || undefined} onClick={() => { if (!action.disabled) run(action.onSelect, report); }}>{action.label}</Button>)}</div>} /></div>;
}
