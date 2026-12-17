"use client";

import { ChevronRight } from "lucide-react";
import { useMemo, useState, type KeyboardEvent } from "react";
import type { ArtifactPartProps, LhViewPart } from "@/src/core";
import { storedReadContent, toolResultImages } from "../stored-read-images";
import { SubmittedImages } from "../submitted-images";

/**
 * The generic tool-call card (sources v1, 2026-09-19): a quiet, collapsed
 * one-liner per synchronous tool call — the tool name plus the headline
 * argument — expandable to the full input and output. The user's spec:
 * "at least the tool name; for read, the file name; everything collapsed
 * by default; not distracting — background stuff." Unregistered tools
 * still render nothing (chat.tsx's registry default); this card is only
 * for the learner-filesystem set (read/ls/find/grep) where the call IS
 * worth a trace in the transcript.
 */

type ToolCallPart = ArtifactPartProps["part"] & Pick<LhViewPart, "errorText">;

/** The collapsed headline argument per tool: path for read/ls/show_image, pattern for
 *  find/grep — shown as given, never resolved (the absolute path lands in
 *  the expanded view when present in the output). */
function headlineArg(tool: string, input: unknown): string {
	const inp = (input ?? {}) as Record<string, unknown>;
	if (tool === "read" || tool === "ls" || tool === "show_image") {
		const p = typeof inp.path === "string" && inp.path.length > 0 ? inp.path : "~";
		return p;
	}
	if (typeof inp.pattern === "string") return inp.pattern;
	// list_propositions: the session id is the call's subject — the
	// collapsed line reads "list_propositions chat_…". Shown as given
	// (the id is exactly what list_sessions reported to the model).
	if (tool === "list_propositions" && typeof inp.session === "string" && inp.session.length > 0) {
		return inp.session;
	}
	return "";
}

/** Render existing output text and metadata without interpreting it as an image. */
function outputText(output: unknown): string | null {
	if (output == null) return null;
	if (typeof output === "string") return output;
	if (typeof output === "object" && "text" in (output as Record<string, unknown>)) {
		const o = output as { text?: unknown; images?: unknown[] };
		const text = typeof o.text === "string" ? o.text : null;
		const n = Array.isArray(o.images) ? o.images.length : 0;
		return n > 0 ? `${text ?? ""}\n[${n} image${n > 1 ? "s" : ""} attached to the model]`.trim() : text;
	}
	try {
		return JSON.stringify(output, null, 2);
	} catch {
		return String(output);
	}
}

export function ToolCallCard({ part }: ArtifactPartProps) {
	const tool = part.type.replace(/^tool-/, "");
	const arg = headlineArg(tool, part.input);
	return <ToolCallTrace key={tool === "read" ? JSON.stringify([part.toolCallId, arg]) : undefined} part={part} tool={tool} arg={arg} />;
}

/** Tab remains the app's field-cycle shortcut. Walk the opened READ previews
 * locally from its summary instead, without sending keys to a waiting check. */
function readTraceKey(event: KeyboardEvent<HTMLDetailsElement>) {
	if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
	const summary = event.currentTarget.querySelector("summary");
	if (!summary) return;
	const controls = [summary, ...event.currentTarget.querySelectorAll("button")];
	const index = controls.findIndex(control => control === event.target);
	if (index < 0) return;
	if (event.key === "Enter" || event.key === " ") {
		event.stopPropagation(); // Keep native activation for the focused summary/button.
		return;
	}
	if (controls.length === 1 || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
	event.preventDefault();
	event.stopPropagation();
	controls[index + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
}

function ToolCallTrace({ part: p, tool, arg }: { part: ToolCallPart; tool: string; arg: string }) {
	const [open, setOpen] = useState(false);
	const failed = p.state === "output-error" || typeof p.errorText === "string";
	const readContent = tool === "read" && !failed && p.state === "output-available" ? storedReadContent(p) : undefined;
	const hasReadImage = Array.isArray(readContent) && readContent.some(block => block?.type === "image");
	const images = useMemo(() => open ? toolResultImages(readContent) : [], [open, readContent]);
	const filename = arg !== "~" ? arg.split(/[\\/]/).pop() || "Image" : "Image";
	const out = outputText(p.output) ?? (images.length > 0
		? readContent?.flatMap(block => block?.type === "text" && typeof block.text === "string" ? [block.text] : []).join("\n") || null
		: null);
	return (
		<details
			data-testid="tool-call-card"
			data-tool={tool}
			className="group my-1 w-full max-w-2xl select-none"
			onToggle={tool === "read" ? event => { if (event.target === event.currentTarget) setOpen(event.currentTarget.open); } : undefined}
			onKeyDown={hasReadImage ? readTraceKey : undefined}
		>
			<summary aria-keyshortcuts={images.length > 0 ? "ArrowDown ArrowUp" : undefined}
				className="flex cursor-pointer list-none items-center gap-2 text-xs text-muted-foreground [&::-webkit-details-marker]:hidden">
				<span className={`font-medium uppercase tracking-wide ${failed ? "text-error" : ""}`}>
					{tool}
				</span>
				{arg && <span className="truncate">{arg}</span>}
				<ChevronRight className="size-3 shrink-0 opacity-50 transition-transform group-open:rotate-90" />
			</summary>
			<div className="mt-2 space-y-2 rounded-xl border bg-card p-3 text-xs">
				{p.input != null && (
					<div>
						<div className="mb-1 font-medium uppercase tracking-wide text-muted-foreground">
							Input
						</div>
						<pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed">
							{JSON.stringify(p.input, null, 2)}
						</pre>
					</div>
				)}
				{typeof p.errorText === "string" ? (
					<div>
						<div className="mb-1 font-medium uppercase tracking-wide text-muted-foreground">
							Error
						</div>
						<pre className="whitespace-pre-wrap break-all font-mono text-[11px] text-error [unicode-bidi:plaintext]">
							{p.errorText}
						</pre>
					</div>
				) : out != null ? (
					<div>
						<div className="mb-1 font-medium uppercase tracking-wide text-muted-foreground">
							Output
						</div>
						<pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed [unicode-bidi:plaintext]">
							{out}
						</pre>
					</div>
				) : (
					p.state !== "output-available" && (
						<div className="text-muted-foreground italic">running…</div>
					)
				)}
				{images.length > 0 && <SubmittedImages images={images}
					labels={images.map((_, index) => images.length === 1 ? filename : `${filename} (${index + 1})`)} />}
			</div>
		</details>
	);
}
