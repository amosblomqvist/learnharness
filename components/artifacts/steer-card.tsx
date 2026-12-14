"use client";

import { CircleX } from "lucide-react";
import type { PdfResult, ResearchResult, SubagentArtifactData } from "@/src/core";
import type { LhViewMessage, PluginBackgroundResult, PluginSurfaceTarget, SubagentResultMeta } from "@/src/core";
import { isSubagentFailure } from "@/src/core";
import { DemoOutputCard } from "@/components/artifacts/demo-card";
import { PdfBriefCard, ResearchBriefCard } from "@/components/artifacts/job-card";
import { VisualOutputCard } from "@/components/artifacts/visual-card";
import { PluginWorkerCard } from "@/components/artifacts/plugin-worker-card";
import { WorkerResultDetails } from "@/components/artifacts/worker-result-presentation";
import { TranscriptNote } from "@/components/transcript-entry";

/** Space full failure briefs like the other returned artifact cards, not
 * like the short completion line that a successful brief starts with. */
export function describeSubagentSteer(message: LhViewMessage) {
	const data = message.parts.find(part => part.type === "data-subagent-artifact")?.data as SubagentArtifactData | undefined;
	const failedBrief = (data?.kind === "research" || data?.kind === "pdf") && isSubagentFailure(data.kind, data.result);
	const fullCard = failedBrief || data?.kind === "demo" || data?.kind === "visual";
	return { data, failedBrief, kind: fullCard ? "block" : "work" } as const;
}
import { useAppLocale, useT } from "@/components/i18n";
import { pluralForm } from "@/src/core";

/**
 * The sub-agent result delivery card (contracts.ts "THE ASYNC PROTOCOL" §4).
 *
 * When a background job completes, the wake pipeline injects a STEER message
 * into the transcript: a user-role UIMessage whose data part
 * ("data-subagent-artifact") carries the result. It renders as an artifact —
 * NEVER a learner bubble, never wrapped in a message container:
 *
 *   research — a quiet "Research complete" one-liner that expands on demand
 *     (native <details>) to the full persisted brief + sources: the brief is
 *     too long to inline by default and the teacher's wake turn weaves it
 *     into the lesson anyway. Failures keep the failure card (the brief
 *     explains what went wrong).
 *   demo / visual — an opener for the sandboxed demo or the figure itself.
 *     Verification notes are model-facing glue; only failure notes render.
 *   plugin — the separate later task outcome, with an optional registered
 *     tool renderer and a persisted readable fallback (the call keeps its ack).
 */
export function SubagentSteerCard({ message, presentation = describeSubagentSteer(message), pageTarget, demoSourcePending, restoreDemo, onDemoOpen }: {
	message: LhViewMessage;
	presentation?: ReturnType<typeof describeSubagentSteer>;
	pageTarget?: PluginSurfaceTarget;
	demoSourcePending?: boolean;
	restoreDemo?: boolean;
	onDemoOpen?(id: string, running: boolean): void;
}) {
	const { data, failedBrief } = presentation;
	const t = useT();
	// The abort steer (2026-09 dock semantics): its message-type part is
	// data-subagent-aborted (the custom-message scheme — the part, not
	// metadata, is the marker) — a quiet chip, mirroring the complete-badge.
	if (!data) {
		const aborted = message.parts.find((p) => p.type === "data-subagent-aborted") as
			| { data?: { kind?: string; failure?: string } }
			| undefined;
		// Recovery/delivery failures share this marker family, but are not
		// learner aborts and do not invent an outcome for an unreadable task.
		if (typeof aborted?.data?.failure === "string") return (
			<div data-testid="job-delivery-failure" role="alert" className="space-y-1 rounded-xl border bg-card p-4 text-sm">
				<p className="font-medium">{t("artifacts.backgroundJobRecoveryFailed")}</p>
				<p className="whitespace-pre-wrap break-words text-muted-foreground">{aborted.data.failure}</p>
			</div>
		);
		if (aborted?.data) return <AbortedBadge kind={aborted.data.kind ?? "job"} />;
		return (
				<div className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">
				{t("artifacts.subAgentNotDisplayed")}
			</div>
		);
	}
	switch (data.kind) {
		case "plugin": {
			const meta = (message.metadata as { subagentResult?: SubagentResultMeta } | undefined)?.subagentResult;
			return <PluginWorkerCard result={data.result as PluginBackgroundResult} toolCallId={meta?.toolCallId ?? ""} />;
		}
		case "research":
			return failedBrief ? (
				<ResearchBriefCard output={data.result} />
			) : (
				<ResearchCompleteBadge result={data.result as ResearchResult} />
			);
		case "pdf":
			return failedBrief ? (
				<PdfBriefCard output={data.result} />
			) : (
				<PdfCompleteBadge result={data.result as PdfResult} />
			);
		case "demo":
			return <DemoOutputCard output={data.result} messageId={message.id} initialInverted={data.ui?.inverted ?? false} pageTarget={pageTarget}
				sourcePending={demoSourcePending} restore={restoreDemo} onOpenChange={onDemoOpen} />;
		case "visual":
			return <VisualOutputCard output={data.result} messageId={message.id} initialInverted={data.ui?.inverted ?? false} />;
	}
}

/** The aborted-job chip: mirrors the complete-badge one-liner — the
 * teacher's wake turn acknowledges the abort in the lesson itself,
 * this just marks what happened. */
function AbortedBadge({ kind }: { kind: string }) {
	const t = useT();
	return (
		<TranscriptNote testId="job-aborted-badge">
			<CircleX aria-hidden="true" className="size-3.5 shrink-0" />
			<span className="font-medium uppercase tracking-wide">{kind}</span>
			<span>{t("artifacts.abortedByLearner")}</span>
		</TranscriptNote>
	);
}

/** Quiet one-liner, the research-badge idiom ported to PDF: the brief is
 * too long to inline by default and the teacher's wake turn weaves it in;
 * the badge marks delivery, the collapsed details carries the full text
 * + consulted pages. */
function PdfCompleteBadge({ result }: { result: PdfResult }) {
	// The honest count is READ pages (extract/render — sources v1 split);
	// the ?? is runtime tolerance for pre-split persisted steers.
	const readPages = result.pagesRead ?? result.pagesConsulted;
	const t = useT();
	const locale = useAppLocale();
	return (
		<WorkerResultDetails testId="pdf-complete-badge" heading={<>
				<span className="font-medium uppercase tracking-wide">PDF</span>
				<span>{t("artifacts.readingComplete")}</span>
				{readPages.length > 0 && (
					<span>
						· {t(`artifacts.pdfBadgeReadPages.${pluralForm(locale, readPages.length)}`, { count: readPages.length })}
					</span>
				)}
			</>}>
			<PdfBriefCard output={result} />
		</WorkerResultDetails>
	);
}

/** Quiet one-liner, the dispatch-settled idiom — the lesson lives in the
 * teacher's wake turn; the badge just marks delivery. The persisted brief
 * rides along in a collapsed <details> (the wave-1 "view full research"
 * affordance): full markdown + sources, one click away, no extra fetch —
 * the artifact part in the record is the single source of truth. */
function ResearchCompleteBadge({ result }: { result: ResearchResult }) {
	const t = useT();
	const locale = useAppLocale();
	return (
		<WorkerResultDetails testId="research-complete-badge" heading={<>
				<span className="font-medium uppercase tracking-wide">{t("artifacts.researchKind")}</span>
				<span>{t("artifacts.completeWord")}</span>
				{result.sources.length > 0 && <span>· {t(`artifacts.researchSourcesCount.${pluralForm(locale, result.sources.length)}`, { count: result.sources.length })}</span>}
			</>}>
			<ResearchBriefCard output={result} />
		</WorkerResultDetails>
	);
}
