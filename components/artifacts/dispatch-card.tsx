"use client";

import { useContext, useEffect, useState } from "react";
import { CheckIcon, CircleHelpIcon, SettingsIcon, XIcon } from "lucide-react";
import { JobsContext, SavedDispatchReturnsContext, type DispatchOutcome } from "@/components/jobs-context";
import { ChatActionsContext } from "@/components/chat";
import { isModelsRefusal, isProviderKeyRefusal, type DispatchJobStatus, type JobKind } from "@/src/core";
import { BrailleSpinner } from "@/components/braille-spinner";
import { TranscriptNote } from "@/components/transcript-entry";
import { useI18n } from "@/components/i18n-provider";

/**
 * The dispatch card (contracts.ts "THE ASYNC PROTOCOL" §4): the tool-call
 * box for a background sub-agent. The tool part's output is the FIRE-AND-
 * FORGET ACK (a string) — never the result. The saved return for this tool
 * call settles the card first. Otherwise, the jobs snapshot/feed provides
 * live or terminal status. If neither knows, the card is static.
 */
const KIND_LABEL_KEY: Record<JobKind, Parameters<ReturnType<typeof useI18n>["t"]>[0]> = {
	research: "dispatch.research",
	demo: "dispatch.demo",
	visual: "dispatch.visual",
	pdf: "dispatch.pdf",
	plugin: "dispatch.plugin",
};

export function showsToolDispatch(part: { state?: string }): boolean {
	return part.state === "output-available";
}

export function DispatchCard({ toolCallId, kind }: { toolCallId: string; kind: JobKind }) {
	const { t } = useI18n();
	const jobs = useContext(JobsContext);
	const saved = useContext(SavedDispatchReturnsContext).get(toolCallId);
	const job = jobs.find((j) => j.toolCallId === toolCallId);
	const label = kind === "plugin" ? job?.plugin?.label || job?.plugin?.toolName || t(KIND_LABEL_KEY.plugin) : t(KIND_LABEL_KEY[kind]);

	if (saved?.kind === kind) return <DispatchStatusLine label={label} outcome={saved.outcome} />;
	if (!job) return <DispatchStatusLine label={label} />;
	if (job.status === "running") return <DispatchActivityCard job={job} label={label} />;
	// BYOK (owner, 2026-09-22): a job refused for missing models is INFO,
	// not scary-error — gray glyph + "needs model setup" + the deep-link
	// into the SetupDialog (the same flow the send interception uses).
	// The provider-key refusal twin (zero-keys wave): a pinned model
	// whose key is gone reads as the key being needed — the deep-link
	// lands on the SetupDialog's first-key stage on its own.
	if (isModelsRefusal(job.error)) {
		return <DispatchRefusedCard label={label} line={t("dispatch.needsModels")} button={t("dispatch.setupModels")} />;
	}
	if (isProviderKeyRefusal(job.error)) {
		return <DispatchRefusedCard label={label} line={t("dispatch.needsKey")} button={t("dispatch.addKey")} />;
	}
	return <DispatchStatusLine label={label} outcome={job.status} />;
}

function DispatchStatusLine({ label, outcome }: { label: string; outcome?: DispatchOutcome }) {
	const { t } = useI18n();
	const Icon = outcome === "error" ? XIcon : outcome === "done" ? CheckIcon : CircleHelpIcon;
	return (
		<TranscriptNote testId={outcome ? "dispatch-settled" : "dispatch-unavailable"} className="whitespace-nowrap">
			<Icon aria-hidden="true" className={outcome === "error" ? "size-3.5 shrink-0 text-error" : "size-3.5 shrink-0"} />
			<span className="min-w-0 truncate font-medium uppercase tracking-wide">{label}</span>
			<span>{outcome === "error" ? t("dispatch.failed") : outcome === "done" ? t("dispatch.finished") : t("dispatch.unavailable")}</span>
		</TranscriptNote>
	);
}

/** The refused card: quiet info tone — nothing red, nothing "failed". */
function DispatchRefusedCard({ label, line, button }: { label: string; line: string; button: string }) {
	const ctx = useContext(ChatActionsContext);
	return (
		<TranscriptNote testId="dispatch-refused" className="flex-wrap">
			<SettingsIcon aria-hidden="true" className="size-3.5 shrink-0" />
			<span className="font-medium uppercase tracking-wide">{label}</span>
			<span>{line}</span>
			{ctx && (
				<button
					type="button"
					data-testid="dispatch-setup-link"
					onClick={ctx.openSetup}
					className="ml-1 rounded-sm border border-border bg-card px-2 py-0.5 font-ui normal-case tracking-normal text-foreground transition-colors hover:border-muted-foreground/50"
				>
					{button}
				</button>
			)}
		</TranscriptNote>
	);
}

function DispatchActivityCard({ job, label }: { job: DispatchJobStatus; label: string }) {
	const { t } = useI18n();
	const createdAt = job.createdAt;
	const createdMs = createdAt ? Date.parse(createdAt) : Number.NaN;
	// Start the clock after hydration; the initial snapshot can include running jobs.
	const [now, setNow] = useState<number>();

	useEffect(() => {
		if (!Number.isFinite(createdMs)) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [createdMs]);

	const elapsed = now !== undefined && Number.isFinite(createdMs) ? Math.max(0, Math.round((now - createdMs) / 1000)) : null;
	return (
		<TranscriptNote testId="dispatch-card">
			{/* Keep the label at the same x-position when the spinner becomes the settled icon. */}
			<span className="flex w-3.5 shrink-0 justify-center"><BrailleSpinner label={t("dispatch.running", { label })} /></span>
			<span className="min-w-0 truncate font-medium uppercase tracking-wide">{label}</span>
			{elapsed !== null && <span className="shrink-0">· {t("dispatch.seconds", { seconds: elapsed })}</span>}
			{job.activity && <span data-testid="dispatch-activity-line" className="min-w-0 truncate">· {job.activity}</span>}
		</TranscriptNote>
	);
}
