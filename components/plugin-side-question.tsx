"use client";

import { Component, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { PluginSideQuestionProps } from "@/src/core";
import { joinDictation } from "./dictation";
import { useDictationActive } from "./dictation-state";
import { run, useAbortDictation } from "./plugin-composer";
import { claimPluginInputFocus, usePluginDictation } from "./plugin-dictation";
import { composingQuestionKey, pluginQuestionKeySuppressed } from "./plugin-question-keys";
import { Button } from "./ui/button";
import { SideThreadBody } from "./side-thread";

export const SIDE_QUESTION_TITLE = "Side question";
/** Not Button's transition-all: it animates visibility, so the buttons couldn't take focus as the window appears. */
export const SIDE_BUTTON_TRANSITION = "transition-[color,background-color,border-color,opacity,box-shadow]";
const INPUT = '[data-testid="side-thread-input"]';
const CONTROLS = `[data-testid="side-retry"], [data-side-action]:not([aria-disabled="true"]), ${INPUT}, [aria-label="Stop side answer"]`;

/** An update can remove or disable the focused control. Keep focus in the
 * window, or its keys, dictation included, would go to the page below. */
class KeepFocus extends Component<{ root: RefObject<HTMLElement | null>; docked: boolean; children: ReactNode }> {
	getSnapshotBeforeUpdate(): Element | null {
		const root = this.props.root.current, active = root?.ownerDocument.activeElement;
		return active && root.contains(active) ? active : null;
	}
	componentDidUpdate(previous: { docked: boolean }, _state: unknown, held: Element | null) {
		const root = this.props.root.current;
		// Pinning restores focus itself.
		if (previous.docked !== this.props.docked) return;
		if (!root || !held || (held.isConnected && !held.matches(":disabled"))) return;
		const { activeElement, body } = root.ownerDocument;
		if (activeElement && activeElement !== held && activeElement !== body) return;
		(root.querySelector<HTMLElement>(INPUT) ?? root.querySelector<HTMLElement>("[data-side-scroll]"))?.focus({ preventScroll: true });
	}
	render() { return this.props.children; }
}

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
export function PluginSideQuestion({ title, messages, answering = false, partial = "", error, draft, onDraftChange, onAsk, onRetry, onStop, actions = [], readOnlyReason, close, report, signal, finishBeforeClose, anchor, docked, pin, startDrag }: Omit<PluginSideQuestionProps, "title" | "onClose"> & {
	title: string;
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
	const edits = useRef(0);
	const [visibleDraft, setVisibleDraft] = useState(draft);
	useLayoutEffect(() => {
		if (currentDraft.current !== draft) edits.current++;
		currentDraft.current = draft; setVisibleDraft(draft);
	}, [draft]);
	const writeDraft = (text: string) => {
		edits.current++; currentDraft.current = text; setVisibleDraft(text);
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
		const next = index < 0 ? Math.max(0, controls.findIndex(control => control.matches(INPUT))) : (index + 1) % controls.length;
		controls[next]!.focus({ preventScroll: true });
	};
	// One request at a time until the plugin shows it as answering.
	const requesting = useRef<object>(undefined);
	useLayoutEffect(() => { if (answering) requesting.current = undefined; }, [answering]);
	return <KeepFocus root={body} docked={docked}><div className="contents" ref={body} onKeyDown={cycle}><SideThreadBody
		title={title} retryable={!!onRetry && !readOnly} viewOnly={readOnlyReason}
		state={{ threadId: "plugin", segmentId: "plugin", mode: docked ? "panel" : "popover", anchor: { kind: "element", element: anchor },
			messages: messages.map(({ role, text, stopped }, index) => ({ id: String(index), at: "", role, text, stopped })), answering, streamText: partial, error }}
		draft={visibleDraft} readDraft={() => currentDraft.current} onDraftChange={text => run(() => writeDraft(text), report)}
		dictation={readOnly ? undefined : { ...recording, blocked, toggle }}
		onAsk={async (question, retry) => {
			if (signal.aborted || requesting.current) return false;
			const request = requesting.current = {}, edit = edits.current;
			try {
				if (retry) { await onRetry?.(); return false; }
				const accepted = await onAsk(question);
				// A draft written since then is a new question, even with the same text.
				return !signal.aborted && accepted !== false && edits.current === edit;
			} catch (cause) { report(cause); return false; }
			finally { if (requesting.current === request) requesting.current = undefined; }
		}}
		onStop={() => run(onStop, report)} onClose={close} onExpand={() => {}} onFloat={() => {}}
		onDragStart={startDrag} docked={docked} pin={pin}
		inputActions={actions.length > 0 && <div className="flex flex-wrap gap-1.5">{actions.map(action => <Button key={action.key} type="button" data-side-action="" variant="outline" size="xs"
			className={`font-ui ${SIDE_BUTTON_TRANSITION} aria-disabled:opacity-50`}
			// Not natively disabled: losing focus would send the next Escape to the page below.
			title={action.title} aria-disabled={action.disabled || undefined} onClick={() => { if (!action.disabled) run(action.onSelect, report); }}>{action.label}</Button>)}</div>} /></div></KeepFocus>;
}
