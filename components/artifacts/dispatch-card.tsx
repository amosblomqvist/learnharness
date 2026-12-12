"use client";

import { useContext, useEffect, useState } from "react";
import { CheckIcon, SettingsIcon, XIcon } from "lucide-react";
import { JobsContext } from "@/components/jobs-context";
import { ChatActionsContext } from "@/components/chat";
import {
	deriveBuiltinJobProgress,
	formatLiveHint,
	isModelsRefusal,
	isProviderKeyRefusal,
	type JobKind,
	type JobRecord,
} from "@/src/core";
import { BrailleSpinner } from "@/components/braille-spinner";
import { BackgroundProgressBar, PendingProgressBar } from "@/components/background-progress";

/**
 * The dispatch card (contracts.ts "THE ASYNC PROTOCOL" §4): the tool-call
 * box for a background sub-agent. The tool part's output is the FIRE-AND-
 * FORGET ACK (a string) — never the result. Live status comes from the
 * chat-view jobs feed via JobsContext, matched by toolCallId:
 *
 *   job unknown → "dispatched" pulse (the jobs feed hasn't seen it yet)
 *   running     → live activity card (activity line + elapsed)
 *   done/error  → quiet one-liner ("finished" / "failed") — the artifact
 *                 itself arrives in the steer message right below, so the
 *                 box must not duplicate it.
 */
const KIND_LABEL: Record<JobKind, string> = {
	research: "Research agent",
	demo: "Demo agent",
	visual: "Figure agent",
	pdf: "PDF reader",
	plugin: "Plugin worker",
};

export function DispatchCard({ toolCallId, kind }: { toolCallId: string; kind: JobKind }) {
	const jobs = useContext(JobsContext);
	const job = jobs.find((j) => j.toolCallId === toolCallId) ?? null;
	const label = kind === "plugin" ? job?.plugin?.label || job?.plugin?.toolName || KIND_LABEL.plugin : KIND_LABEL[kind];

	if (!job || job.status === "running") {
		return <DispatchActivityCard job={job} kind={kind} label={label} />;
	}
	// BYOK (owner, 2026-09-22): a job refused for missing models is INFO,
	// not scary-error — gray glyph + "needs model setup" + the deep-link
	// into the SetupDialog (the same flow the send interception uses).
	// The provider-key refusal twin (zero-keys wave): a pinned model
	// whose key is gone reads as the key being needed — the deep-link
	// lands on the SetupDialog's first-key stage on its own.
	if (isModelsRefusal(job.error)) {
		return <DispatchRefusedCard label={label} line="needs model setup" button="Set up models" />;
	}
	if (isProviderKeyRefusal(job.error)) {
		return <DispatchRefusedCard label={label} line="needs a provider key" button="Add a key" />;
	}
	const failed = job.status === "error";
	return (
		<div
			className="flex items-center gap-2 text-xs text-muted-foreground"
			data-testid="dispatch-settled"
		>
			{failed ? <XIcon className="size-3.5 text-error" /> : <CheckIcon className="size-3.5" />}
			<span className="font-medium uppercase tracking-wide">{label}</span>
			<span>{failed ? "failed" : "finished"}</span>
		</div>
	);
}

/** The refused card: quiet info tone — nothing red, nothing "failed". */
function DispatchRefusedCard({ label, line, button }: { label: string; line: string; button: string }) {
	const ctx = useContext(ChatActionsContext);
	return (
		<div
			className="flex items-center gap-2 text-xs text-muted-foreground"
			data-testid="dispatch-refused"
		>
			<SettingsIcon className="size-3.5" />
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
		</div>
	);
}

const GENERIC_ACTIVITIES = new Set([
	"starting",
	"queued",
	"researching",
	"building demo",
	"drawing figure",
	"annotating image",
	"finding figure",
	"reading pdf",
]);

function DispatchActivityCard({ job, kind, label }: { job: JobRecord | null; kind: JobKind; label: string }) {
	const createdAt = job?.createdAt;
	const createdMs = createdAt ? Date.parse(createdAt) : Number.NaN;
	const [now, setNow] = useState(() => Date.now());

	useEffect(() => {
		if (!Number.isFinite(createdMs)) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [createdMs]);

	// Elapsed from createdAt — jobs appear here only via the jobs feed (post-mount),
	// so no SSR/hydration mismatch.
	const elapsed = Number.isFinite(createdMs) ? Math.max(0, Math.round((now - createdMs) / 1000)) : null;
	const progress = job
		? (job.progress ??
			deriveBuiltinJobProgress(kind, job.activity, {
				steps: job.usage?.steps,
				hasImageOrPdf:
					kind === "visual" &&
					Boolean(
						(job.input as { image?: unknown; pdf?: unknown } | undefined)?.image ||
							(job.input as { image?: unknown; pdf?: unknown } | undefined)?.pdf,
					),
			}))
		: null;
	const liveHint = progress?.live ? formatLiveHint(progress.live) : null;
	const showRawActivityDetail =
		Boolean(liveHint) &&
		Boolean(job?.activity) &&
		!GENERIC_ACTIVITIES.has(job!.activity.trim().toLowerCase());
	return (
		<div
			className="rounded-xl border bg-card p-4 text-card-foreground"
			data-testid="dispatch-card"
		>
			<div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
				{/* The working-state grammar (owner, streaming round 2026-10-01):
				    the Braille spinner replaces the pulsing dot — one indicator
				    everywhere. */}
				<BrailleSpinner label={`${label} running`} />
				{label}
				{elapsed !== null && <span className="font-normal">· {elapsed}s</span>}
			</div>
			{progress ? (
				<BackgroundProgressBar
					process="job"
					jobKind={kind}
					progress={progress}
					variant="card"
				/>
			) : (
				<PendingProgressBar label="Dispatched…" />
			)}
			{(liveHint || job?.activity) && (
				<div className="mt-2 truncate text-sm text-muted-foreground" data-testid="dispatch-activity-line">
					{liveHint ?? job?.activity}
				</div>
			)}
			{showRawActivityDetail && (
				<div className="mt-0.5 truncate text-xs text-muted-foreground/75" title={job!.activity}>
					{job!.activity}
				</div>
			)}
			{!job && (
				<div className="mt-2 text-sm text-muted-foreground" data-testid="dispatch-pending">
					Dispatched…
				</div>
			)}
		</div>
	);
}
