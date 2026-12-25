import type { ComponentType } from "react";
import type { ArtifactPartProps, PluginTranscriptEntry } from "@/src/core";
import { showsToolDispatch } from "@/components/artifacts/dispatch-card";
import { DemoCard } from "@/components/artifacts/demo-card";
import { JobCard, PdfJobCard } from "@/components/artifacts/job-card";
import { VisualCard } from "@/components/artifacts/visual-card";
import { ImageCard } from "@/components/artifacts/image-card";
import { ProbeDoneCard } from "@/components/artifacts/probe-done-card";
import { ToolCallCard } from "@/components/artifacts/tool-call-card";
import { ProblemCard, ConcludeCard } from "@/components/practice-cards";

/**
 * Artifact renderer registry — the extension point for tool-part UI.
 *
 * chat.tsx renders any tool part it doesn't specially handle (i.e. not
 * quiz/ask) by looking the tool name up here. Add your renderer — do NOT
 * edit chat.tsx (see docs/archive/plan.md file-ownership rules).
 *
 * Typical shape: while the part is input-available render an activity card
 * (the chat view's jobs feed reads GET /api/jobs?chatId=…; on completion call
 * ChatActionsContext.syncFromServer()); when output-available render the
 * artifact itself from part.output.
 */
export const artifactRenderers: Record<string, ComponentType<ArtifactPartProps>> = {
	research: JobCard,
	pdf: PdfJobCard, // sources v0 — live smoke 2026-09-19 caught the gap: without this the tool-pdf dispatch part rendered nothing
	// plan_* parts render nothing inline by design: the phase seam is a
	// message-level boundary, drawn by PhaseDivider in chat.tsx (the old
	// part-level plan_init divider retired with it).
	// Artifacts (W6 fills in the components):
	demo: DemoCard,
	visual: VisualCard,
	// A learner image shown as-is (issue #363): the picture itself, inline.
	show_image: ImageCard,
	// The probe conclusion: the assessment belongs to the learner as much as
	// to the transcript (docs/archive/probe-teach-split.md §2). Plain v1 card.
	probe_done: ProbeDoneCard,
	// The learner-filesystem set (sources v1): one quiet expandable
	// tool-call card each — collapsed one-liner (tool name + headline
	// argument), full input/output on expand.
	read: ToolCallCard,
	ls: ToolCallCard,
	find: ToolCallCard,
	grep: ToolCallCard,
	// The practice pair (2026-10-04): the pose renders the statement ONLY
	// (the commitment lives in the call's arguments and never renders);
	// the conclusion carries the outcome + verdict + the reveal.
	problem: ProblemCard,
	conclude: ConcludeCard,
	// The prober's graph tools (wave 7): same quiet expandable card —
	// collapsed one-liner (tool name + the session id for
	// list_propositions), the tool's own compact row-per-line output
	// (name / level / date) verbatim on expand, exactly the read/ls
	// discipline (their results are pre-formatted strings too).
	list_sessions: ToolCallCard,
	list_propositions: ToolCallCard,
};

function isDispatchArtifact(Builtin: ComponentType<ArtifactPartProps>) {
	return Builtin === JobCard || Builtin === PdfJobCard || Builtin === DemoCard || Builtin === VisualCard;
}

export function showsSettledArtifact(Builtin: ComponentType<ArtifactPartProps>, part: { state?: string; errorText?: string }) {
	// Stop mid-read settles an awaited pdf call as an aborted error; its card
	// shows the aborted chip. Other pdf call errors (bad path) stay hidden.
	if (Builtin === PdfJobCard && part.state === "output-error") return /abort/i.test(part.errorText ?? "");
	return !isDispatchArtifact(Builtin) || showsToolDispatch(part);
}

export function artifactTranscriptKind(Builtin: ComponentType<ArtifactPartProps>): "work" | "block" {
	return Builtin === ToolCallCard || isDispatchArtifact(Builtin) ? "work" : "block";
}

export function artifactTranscriptEntryKind(Builtin: ComponentType<ArtifactPartProps>): PluginTranscriptEntry["kind"] {
	if (Builtin === ProblemCard || Builtin === ConcludeCard) return "problem";
	return Builtin === ToolCallCard ? "tool" : "artifact";
}
