"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { PluginSideQuestionProps } from "@/src/core";
import { joinDictation } from "./dictation";
import { useDictationActive } from "./dictation-state";
import { run, useAbortDictation } from "./plugin-composer";
import { claimPluginInputFocus, usePluginDictation } from "./plugin-dictation";
import { Button } from "./ui/button";
import { SideThreadBody } from "./side-thread";

export function validateSideQuestion({ messages, draft, onDraftChange, onAsk, onStop, actions }: PluginSideQuestionProps) {
	if (!Array.isArray(messages) || messages.some(message => (message?.role !== "user" && message?.role !== "assistant") || typeof message.text !== "string")) {
		throw new TypeError("Side question messages must have a user or assistant role and text.");
	}
	if (typeof draft !== "string") throw new TypeError("Side question draft must be a string.");
	if ([onDraftChange, onAsk, onStop].some(callback => typeof callback !== "function")) throw new TypeError("Side question requires onDraftChange, onAsk and onStop callbacks.");
	if (actions !== undefined && (!Array.isArray(actions) || actions.some(action => typeof action?.label !== "string" || !action.label.trim() || typeof action.onSelect !== "function"))) throw new TypeError("Side question actions require a nonblank label and onSelect.");
}

/** The native Side question body over a plugin's own conversation. */
export function PluginSideQuestion({ messages, answering = false, partial = "", error, draft, onDraftChange, onAsk, onStop, actions = [], close, report, signal, finishBeforeClose, anchor, docked, pin, startDrag }: Omit<PluginSideQuestionProps, "onClose"> & {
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
	const recording = usePluginDictation({ warmOnMount: false, append: async text => {
		if (signal.aborted) return;
		try { await writeDraft(joinDictation(currentDraft.current, text)); }
		catch (cause) { report(cause); throw cause; }
	} });
	useAbortDictation(signal, recording.cancel);
	const blocked = useDictationActive() && !recording.active;
	const toggle = useCallback(() => { if (!blocked && !signal.aborted) recording.toggle(); }, [blocked, signal, recording.toggle]);
	const body = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		if (body.current) return claimPluginInputFocus(body.current, { toggleDictation: toggle });
	}, [toggle]);
	useLayoutEffect(() => {
		finishBeforeClose.current = recording.active ? recording.finish : undefined;
		return () => { finishBeforeClose.current = undefined; };
	}, [finishBeforeClose, recording.active, recording.finish]);
	const lastQuestion = messages.findLast(message => message.role === "user")?.text ?? "";
	return <div className="contents" ref={body}><SideThreadBody
		state={{ threadId: "plugin", segmentId: "plugin", mode: docked ? "panel" : "popover", anchor: { kind: "element", element: anchor },
			messages: messages.map(({ role, text, stopped }, index) => ({ id: String(index), at: "", role, text, stopped })), answering, streamText: partial, error }}
		draft={visibleDraft} readDraft={() => currentDraft.current} onDraftChange={text => run(() => writeDraft(text), report)}
		dictation={{ ...recording, blocked, toggle }}
		onAsk={async (question, retry) => {
			if (signal.aborted) return false;
			try {
				const accepted = await onAsk(retry ? lastQuestion : question);
				return !signal.aborted && accepted !== false;
			} catch (cause) { report(cause); return false; }
		}}
		onStop={() => run(onStop, report)} onClose={close} onExpand={() => {}} onFloat={() => {}}
		onDragStart={startDrag} docked={docked} pin={pin}
		inputActions={actions.length > 0 && <div className="flex flex-wrap gap-1.5">{actions.map(action => <Button key={action.key} type="button" variant="outline" size="xs" className="font-ui aria-disabled:opacity-50"
			// Not natively disabled: losing focus would send the next Escape to the page below.
			title={action.title} aria-disabled={action.disabled || undefined} onClick={() => { if (!action.disabled) run(action.onSelect, report); }}>{action.label}</Button>)}</div>} /></div>;
}
