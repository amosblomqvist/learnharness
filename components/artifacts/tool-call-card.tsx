"use client";

import { ChevronRight } from "lucide-react";
import { toolResultImages, type ArtifactPartProps } from "@/src/core";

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

interface ToolCallPart {
	type: string;
	state: string;
	toolCallId: string;
	input?: unknown;
	output?: unknown;
	errorText?: string;
}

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

/** The trace retains text metadata; image attachments render below it. */
function outputText(output: unknown): string | null {
	if (output == null) return null;
	if (typeof output === "string") return output;
	if (typeof output === "object" && "text" in (output as Record<string, unknown>)) {
		const o = output as { text?: unknown; images?: unknown[] };
		const text = typeof o.text === "string" ? o.text : null;
		const n = Array.isArray(o.images) ? o.images.length : 0;
		return n > 0 ? `${text ?? ""}\n[${n} image${n > 1 ? "s" : ""} attached]`.trim() : text;
	}
	try {
		return JSON.stringify(output, null, 2);
	} catch {
		return String(output);
	}
}

export function ToolCallCard({ part }: ArtifactPartProps) {
	const p = part as ToolCallPart;
	const tool = p.type.replace(/^tool-/, "");
	const arg = headlineArg(tool, p.input);
	const out = outputText(p.output);
	const images = p.state === "output-available" && tool === "read"
		? toolResultImages((p.output as { images?: unknown } | null | undefined)?.images)
		: [];
	const pathArg = (p.input as { path?: unknown } | null | undefined)?.path;
	const filename = typeof pathArg === "string" && pathArg.length > 0
		? pathArg.split(/[\\/]/).pop() || "Image"
		: "Image";
	const failed = p.state === "output-error" || typeof p.errorText === "string";
	return (
		<>
		<details
			data-testid="tool-call-card"
			data-tool={tool}
			className="group my-1 w-full max-w-2xl select-none"
		>
			<summary className="flex cursor-pointer list-none items-center gap-2 text-xs text-muted-foreground [&::-webkit-details-marker]:hidden">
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
						<pre className="whitespace-pre-wrap break-all font-mono text-[11px] text-error">
							{p.errorText}
						</pre>
					</div>
				) : out != null ? (
					<div>
						<div className="mb-1 font-medium uppercase tracking-wide text-muted-foreground">
							Output
						</div>
						<pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed">
							{out}
						</pre>
					</div>
				) : (
					p.state !== "output-available" && (
						<div className="text-muted-foreground italic">running…</div>
					)
				)}
			</div>
		</details>
		{images.map((image, index) => {
			const label = images.length === 1 ? filename : `${filename} (${index + 1})`;
			const src = `data:${image.mimeType};base64,${image.data}`;
			return (
				<figure key={index} className="my-4 max-w-full" data-testid="read-image">
					<details>
						<summary aria-label={`Expand image ${label}`} className="w-fit max-w-full cursor-zoom-in list-none [&::-webkit-details-marker]:hidden">
							{/* Native attachments already contain the image; no remote loader is needed. */}
							{/* eslint-disable-next-line @next/next/no-img-element */}
							<img src={src} alt={label} className="block rounded-lg" style={{ height: "auto", maxHeight: "32rem", maxWidth: "100%", objectFit: "contain" }} />
						</summary>
						<div className="mt-2 rounded-lg border" style={{ maxHeight: "80vh", overflow: "auto" }} aria-label={`Full-size image ${label}`}>
							{/* eslint-disable-next-line @next/next/no-img-element */}
							<img src={src} alt={`${label}, full size`} className="block" style={{ maxWidth: "none" }} loading="lazy" />
						</div>
					</details>
					<figcaption className="mt-2 break-all text-xs text-muted-foreground">{label}</figcaption>
				</figure>
			);
		})}
		</>
	);
}
