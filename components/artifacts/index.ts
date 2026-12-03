import type { ComponentType } from "react";
import type { ArtifactPartProps } from "@/src/core";
import { DemoCard } from "@/components/artifacts/demo-card";
import { JobCard, PdfJobCard } from "@/components/artifacts/job-card";
import { VisualCard } from "@/components/artifacts/visual-card";
import { ImageCard } from "@/components/artifacts/image-card";
import { ProbeDoneCard } from "@/components/artifacts/probe-done-card";
import { ToolCallCard } from "@/components/artifacts/tool-call-card";
import { ProblemCard, ConcludeCard } from "@/components/practice-cards";

// chat.tsx renders any tool part it doesn't handle itself by looking its name up here.
export const artifactRenderers: Record<string, ComponentType<ArtifactPartProps>> = {
	research: JobCard,
	pdf: PdfJobCard,
	// plan_* parts render nothing inline; PhaseDivider draws the phase boundary.
	demo: DemoCard,
	visual: VisualCard,
	show_image: ImageCard,
	probe_done: ProbeDoneCard,
	read: ToolCallCard,
	ls: ToolCallCard,
	find: ToolCallCard,
	grep: ToolCallCard,
	// The committed answer lives in the problem call's arguments and must never render.
	problem: ProblemCard,
	conclude: ConcludeCard,
	list_sessions: ToolCallCard,
	list_propositions: ToolCallCard,
};
