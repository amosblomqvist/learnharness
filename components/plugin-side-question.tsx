"use client";

import type { PluginSideQuestionProps } from "@/src/core";
import { Button } from "./ui/button";
import { run } from "./plugin-composer";
import { SideThreadBody } from "./side-thread";

export function validateSideQuestion({ messages, draft, onDraftChange, onAsk, onStop, actions }: PluginSideQuestionProps) {
	if (!Array.isArray(messages) || messages.some(message => (message?.role !== "user" && message?.role !== "assistant") || typeof message.text !== "string")) {
		throw new TypeError("Side question messages must have a user or assistant role and text.");
	}
	if (typeof draft !== "string") throw new TypeError("Side question draft must be a string.");
	if ([onDraftChange, onAsk, onStop].some(callback => typeof callback !== "function")) throw new TypeError("Side question requires onDraftChange, onAsk and onStop callbacks.");
	if (actions !== undefined && (!Array.isArray(actions) || new Set(actions.map(action => action?.key)).size !== actions.length || actions.some(action => typeof action?.key !== "string" || typeof action.label !== "string" || !action.label.trim() || typeof action.onSelect !== "function"))) throw new TypeError("Side question actions require a unique key, a nonblank label and onSelect.");
}

/** The native Side question body over a plugin's own conversation. */
export function PluginSideQuestion({ messages, answering = false, partial = "", error, draft, onDraftChange, onAsk, onStop, actions = [], close, report, anchor, docked, pin, startDrag }: Omit<PluginSideQuestionProps, "onClose"> & {
	close(): void;
	report(error: unknown): void;
	anchor: HTMLElement;
	docked: boolean;
	pin: React.ReactNode;
	startDrag: (event: React.PointerEvent<HTMLElement>) => void;
}) {
	const lastQuestion = messages.findLast(message => message.role === "user")?.text ?? "";
	return <SideThreadBody
		state={{ threadId: "plugin", segmentId: "plugin", mode: docked ? "panel" : "popover", anchor: { kind: "element", element: anchor },
			messages: messages.map(({ role, text, stopped }, index) => ({ id: String(index), at: "", role, text, stopped })), answering, streamText: partial, error }}
		draft={draft} onDraftChange={text => run(() => onDraftChange(text), report)}
		onAsk={async (question, retry) => {
			try { return await onAsk(retry ? lastQuestion : question) !== false; }
			catch (cause) { report(cause); return false; }
		}}
		onStop={() => run(onStop, report)} onClose={close} onExpand={() => {}} onFloat={() => {}}
		onDragStart={startDrag} docked={docked} pin={pin}
		inputActions={actions.length > 0 && <div className="flex flex-wrap gap-1.5">{actions.map(action => <Button key={action.key} type="button" variant="outline" size="xs" className="font-ui aria-disabled:opacity-50"
			// Not natively disabled: losing focus would send the next Escape to the page below.
			title={action.title} aria-disabled={action.disabled || undefined} onClick={() => { if (!action.disabled) run(action.onSelect, report); }}>{action.label}</Button>)}</div>} />;
}
