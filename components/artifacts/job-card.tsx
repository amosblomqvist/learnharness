"use client";

import { useContext } from "react";
import { CircleX } from "lucide-react";
import { DispatchCard } from "@/components/artifacts/dispatch-card";
import { JobsContext } from "@/components/jobs-context";
import { MessageResponse } from "@/components/ai-elements/message";
import { WorkerResultDetails } from "@/components/artifacts/worker-result-presentation";
import { isModelsRefusal, isProviderKeyRefusal, isSubagentFailure, isWebSourceUrl, type ArtifactPartProps, type PdfResult, type ResearchResult } from "@/src/core";

/**
 * The research tool-call box (contracts.ts "THE ASYNC PROTOCOL" §4).
 *
 * The part's output is the fire-and-forget dispatch ACK — the box itself is
 * the DispatchCard (live status via the chat view's jobs feed; quiet one-liner
 * once delivered). The research brief itself no longer renders from the
 * tool part at all: it rides the steer message (the user-role delivery
 * injected after the wake turn) and renders there via ResearchBriefCard.
 */
export function JobCard({ part }: ArtifactPartProps) {
	if (part.state !== "output-available") return null;
	return <DispatchCard toolCallId={part.toolCallId} kind="research" />;
}

/**
 * The pdf tool box:
 * - Legacy fire-and-forget transcripts (`output` is a dispatch string) render
 *   `<DispatchCard>` (live activity while running, "finished"/"failed" once
 *   done; the brief rides the steer message below).
 * - Inline-awaited `pdf` turns (#1315) carry `PdfResult` or `{ aborted: true }`
 *   directly in `part.output` and render the complete badge / brief / abort
 *   chip inline without a separate steer message.
 */
export function PdfJobCard({ part }: ArtifactPartProps) {
	const jobs = useContext(JobsContext);
	if (part.state === "output-error") {
		const job = jobs.find((j) => j.toolCallId === part.toolCallId);
		const errorText = part.errorText ?? (typeof part.output === "string" ? part.output : "");
		if (
			job?.delivery?.kind === "abort" ||
			job?.error === "Aborted by learner" ||
			/abort/i.test(errorText)
		) {
			return <AbortedBadge kind="pdf" />;
		}
		return null;
	}
	if (part.state !== "output-available") return null;
	const output = part.output as (PdfResult & { aborted?: boolean }) | { aborted?: boolean } | undefined;
	if (output && typeof output === "object" && output.aborted === true) {
		return <AbortedBadge kind="pdf" />;
	}
	if (output && typeof output === "object" && "brief" in output && typeof output.brief === "string") {
		if (isSubagentFailure("pdf", output)) {
			const job = jobs.find((j) => j.toolCallId === part.toolCallId);
			const refusalReason = job?.error ?? output.brief.replace(/^PDF failed:\s*/i, "");
			if (isModelsRefusal(refusalReason) || isProviderKeyRefusal(refusalReason)) {
				return <DispatchCard toolCallId={part.toolCallId} kind="pdf" />;
			}
			return <PdfBriefCard output={output} />;
		}
		return <PdfCompleteBadge result={output} />;
	}
	return <DispatchCard toolCallId={part.toolCallId} kind="pdf" />;
}

/** The aborted-job chip: shared by inline-aborted pdf calls and aborted-job steers. */
export function AbortedBadge({ kind }: { kind: string }) {
	return (
		<div data-testid="job-aborted-badge" className="flex items-center gap-2 text-xs text-muted-foreground">
			<CircleX className="size-3.5" />
			<span className="font-medium uppercase tracking-wide">{kind}</span>
			<span>aborted by the learner</span>
		</div>
	);
}

/** Quiet one-liner: the badge marks completion, collapsed details carry the
 *  full brief + consulted pages. Shared by inline pdf results and steers. */
export function PdfCompleteBadge({ result }: { result: PdfResult }) {
	// The honest count is READ pages (extract/render — sources v1 split);
	// the ?? is runtime tolerance for pre-split persisted steers.
	const readPages = result.pagesRead ?? result.pagesConsulted;
	return (
		<WorkerResultDetails testId="pdf-complete-badge" heading={<>
				<span className="font-medium uppercase tracking-wide">PDF</span>
				<span>reading complete</span>
				{readPages.length > 0 && (
					<span>
						· read {readPages.length} page{readPages.length === 1 ? "" : "s"}
					</span>
				)}
			</>}>
			<PdfBriefCard output={result} />
		</WorkerResultDetails>
	);
}

/**
 * The PDF reading brief (sources v0) — markdown body + the consulted-pages
 * line. Exported: the steer card renders it under the PDF-complete badge,
 * the same expand-on-demand idiom as research.
 */
export function PdfBriefCard({ output }: { output: unknown }) {
	const result = output as PdfResult | undefined;
	if (!result || typeof result.brief !== "string") {
		return (
			<div className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">
				PDF reading completed, but the result could not be displayed.
			</div>
		);
	}
	const failed = result.brief.startsWith("PDF failed");
	// Read = extract/render output entered the loop; consulted = every page
	// incl. search hits (the full audit set — the brief's citations may point
	// there). The ?? fallbacks tolerate pre-split persisted records.
	const readList = result.pagesRead ?? result.pagesConsulted ?? [];
	const consultedList = result.pagesConsulted ?? [];
	return (
		<div className="rounded-xl border bg-card p-4 text-card-foreground" data-testid="pdf-brief-card">
			<div className="mb-1 flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
				PDF brief
				{failed && <span className="rounded bg-error/15 px-1.5 py-0.5 text-error">failed</span>}
			</div>
			<div className="text-sm [&_p:first-child]:mt-0 [&_p:last-child]:mb-0">
				<MessageResponse>{result.brief}</MessageResponse>
			</div>
			{!failed && readList.length > 0 && (
				<div className="mt-3 border-t pt-2 text-xs text-muted-foreground">
					Pages read: {readList.join(", ")}
				</div>
			)}
			{!failed && consultedList.length > readList.length && (
				<div className="mt-3 border-t pt-2 text-xs text-muted-foreground">
					Pages consulted: {consultedList.join(", ")}
				</div>
			)}
		</div>
	);
}

/**
 * The research brief — markdown body + a small source link list. Exported:
 * the steer card (sub-agent result delivery) renders the same artifact.
 */
export function ResearchBriefCard({ output }: { output: unknown }) {
	const result = output as ResearchResult | undefined;
	if (!result || typeof result.brief !== "string") {
		return (
			<div className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">
				Research completed, but the result could not be displayed.
			</div>
		);
	}
	const failed = result.brief.startsWith("Research failed");
	return (
		<div className="rounded-xl border bg-card p-4 text-card-foreground" data-testid="research-brief-card">
			<div className="mb-1 flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
				Research brief
				{failed && <span className="rounded bg-error/15 px-1.5 py-0.5 text-error">failed</span>}
			</div>
			<div className="text-sm [&_p:first-child]:mt-0 [&_p:last-child]:mb-0">
				<MessageResponse>{result.brief}</MessageResponse>
			</div>
			{result.sources.length > 0 && (
				<div className="mt-3 border-t pt-2">
					<div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Sources</div>
					<ul className="flex flex-col gap-0.5 text-xs">
						{result.sources.map((s) => (
							<li key={s.url} className="truncate">
								{isWebSourceUrl(s.url) ? (
									<a
										href={s.url}
										target="_blank"
										rel="noopener noreferrer"
										className="text-primary underline-offset-2 hover:underline"
									>
										{s.title}
									</a>
								) : (
									// Saved before sources were limited to http(s): never a link.
									<span className="text-muted-foreground">{s.title}</span>
								)}
							</li>
						))}
					</ul>
				</div>
			)}
		</div>
	);
}
