"use client";

import { mouseFocusedControl } from "../enter-submits";
import { OverlayScrollArea } from "@/components/overlay-scroll";
import { composingQuestionKey } from "@/components/plugin-question-keys";
import { TranscriptChevron, TranscriptSummary } from "@/components/transcript-entry";
import { useMemo, useState, type KeyboardEvent } from "react";
import type { ArtifactPartProps, LhViewPart } from "@/src/core";
import { storedReadContent, toolResultImages } from "../stored-read-images";
import { SubmittedImages } from "../submitted-images";
import { useI18n } from "@/components/i18n-provider";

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
function outputText(output: unknown, t: ReturnType<typeof useI18n>["t"]): string | null {
	if (output == null) return null;
	if (typeof output === "string") return output;
	if (typeof output === "object" && "text" in (output as Record<string, unknown>)) {
		const o = output as { text?: unknown; images?: unknown[] };
		const text = typeof o.text === "string" ? o.text : null;
		const n = Array.isArray(o.images) ? o.images.length : 0;
		return n > 0 ? `${text ?? ""}\n${t(n === 1 ? "tool.imagesAttachedOne" : "tool.imagesAttachedMany", { count: n })}`.trim() : text;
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

/** Tab remains the app's field-cycle shortcut. Right/Left move between
 * the summary and open payloads; Up/Down in a payload scroll it natively.
 * READ retains its existing Up/Down path from the summary to its previews. */
function toolTraceKey(event: KeyboardEvent<HTMLDetailsElement>, hasReadImage: boolean) {
	if (event.defaultPrevented || composingQuestionKey(event) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
	const details = event.currentTarget;
	const summary = details.querySelector("summary");
	if (!summary) return;
	const inPayload = event.target instanceof Element && event.target.hasAttribute("data-tool-payload");
	if (details.open && (event.target === summary || inPayload) && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
		const controls = [summary, ...details.querySelectorAll<HTMLElement>("[data-tool-payload]")];
		const index = controls.findIndex(control => control === event.target);
		const next = controls[index + (event.key === "ArrowRight" ? 1 : -1)];
		if (next) {
			event.preventDefault();
			event.stopPropagation();
			next.focus();
		}
		return;
	}
	if (!hasReadImage || inPayload) return;
	const controls = [summary, ...details.querySelectorAll("button")];
	const index = controls.findIndex(control => control === event.target);
	if (index < 0) return;
	if (event.key === "Enter" && mouseFocusedControl(event.nativeEvent)) return;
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
	const { t } = useI18n();
	const [open, setOpen] = useState(false);
	const failed = p.state === "output-error" || typeof p.errorText === "string";
	const readContent = tool === "read" && !failed && p.state === "output-available" ? storedReadContent(p) : undefined;
	const hasReadImage = Array.isArray(readContent) && readContent.some(block => block?.type === "image");
	const images = useMemo(() => open ? toolResultImages(readContent) : [], [open, readContent]);
	const filename = arg !== "~" ? arg.split(/[\\/]/).pop() || t("artifact.image") : t("artifact.image");
	const out = outputText(p.output, t) ?? (images.length > 0
		? readContent?.flatMap(block => block?.type === "text" && typeof block.text === "string" ? [block.text] : []).join("\n") || null
		: null);
	const hasPayload = p.input != null || out != null || typeof p.errorText === "string";
	const shortcuts = [hasPayload ? "ArrowRight" : "", images.length > 0 ? "ArrowDown ArrowUp" : ""].filter(Boolean).join(" ");
	return (
		<details
			data-testid="tool-call-card"
			data-tool={tool}
			className="group w-full max-w-2xl select-none"
			onToggle={tool === "read" ? event => { if (event.target === event.currentTarget) setOpen(event.currentTarget.open); } : undefined}
			onKeyDown={event => toolTraceKey(event, hasReadImage)}
		>
			<TranscriptSummary aria-keyshortcuts={shortcuts || undefined}>
				<span className={`font-medium uppercase tracking-wide ${failed ? "text-error" : ""}`}>
					{tool}
				</span>
				{arg && <span className="truncate">{arg}</span>}
				<TranscriptChevron />
			</TranscriptSummary>
			<div className="mt-2 space-y-2 text-xs">
				{hasPayload && <div className="grid w-fit max-w-full gap-2">
					{p.input != null && <ToolPayload kind="Input">{JSON.stringify(p.input, null, 2)}</ToolPayload>}
					{typeof p.errorText === "string" ? (
						<div className="min-w-0">
							<div className="mb-1 font-medium uppercase tracking-wide text-error">{t("tool.error")}</div>
							<ToolPayload kind="Error">{p.errorText}</ToolPayload>
						</div>
					) : out != null ? <ToolPayload kind="Output">{out}</ToolPayload> : null}
				</div>}
				{p.errorText == null && out == null && p.state !== "output-available" && <div className="text-(--lh-transcript-quiet) italic">{t("tool.running")}</div>}
				{images.length > 0 && <SubmittedImages images={images}
					labels={images.map((_, index) => images.length === 1 ? filename : `${filename} (${index + 1})`)} />}
			</div>
		</details>
	);
}

function ToolPayload({ kind, children }: { kind: "Input" | "Output" | "Error"; children: string }) {
	const { t } = useI18n();
	const kindLabel = kind === "Input" ? t("tool.input") : kind === "Output" ? t("tool.output") : t("tool.error");
	return <OverlayScrollArea role="region" aria-label={t("tool.regionAria", { kind: kindLabel.toLowerCase() })} data-tool-payload="" tabIndex={0}
		aria-keyshortcuts="ArrowLeft ArrowRight"
		areaClassName={`lh-tool-payload min-w-0 flex-none overflow-hidden ${kind === "Input" ? "max-h-32" : "max-h-64"}`}
		className={`select-text outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring ${kind === "Error" ? "text-error" : "text-(--lh-transcript-quiet)"}`}>
		<pre className="whitespace-pre-wrap wrap-anywhere p-1.5 font-mono text-[11px] leading-relaxed">{children}</pre>
	</OverlayScrollArea>;
}
