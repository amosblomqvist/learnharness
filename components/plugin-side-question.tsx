"use client";

import type { PluginSideQuestionProps } from "@/src/core";
import { Button } from "./ui/button";
import { run } from "./plugin-composer";
import { SideThreadBody } from "./side-thread";

export function validateSideQuestion({ messages, draft, onDraftChange, onAsk, onStop, action }: PluginSideQuestionProps) {
	if (!Array.isArray(messages) || messages.some(message => (message?.role !== "user" && message?.role !== "assistant") || typeof message.text !== "string")) {
		throw new TypeError("Side question messages must have a user or assistant role and text.");
	}
	if (typeof draft !== "string") throw new TypeError("Side question draft must be a string.");
	if ([onDraftChange, onAsk, onStop].some(callback => typeof callback !== "function")) throw new TypeError("Side question requires onDraftChange, onAsk and onStop callbacks.");
	if (action && (typeof action.label !== "string" || !action.label.trim() || typeof action.onSelect !== "function")) throw new TypeError("Side question action requires a nonblank label and onSelect.");
}

/** The native Side question body over a plugin's own conversation. */
export function PluginSideQuestion({ messages, answering = false, partial = "", error, draft, onDraftChange, onAsk, onStop, action, close, report, anchor, docked, pin, startDrag }: Omit<PluginSideQuestionProps, "onClose"> & {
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
		inputAction={action && <Button type="button" variant="outline" size="xs" className="self-start font-ui" title={action.title} disabled={action.disabled} onClick={() => run(action.onSelect, report)}>{action.label}</Button>} />;
}
