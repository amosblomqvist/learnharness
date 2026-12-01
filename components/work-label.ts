/** What background work is doing, in plain words for the status bar. */
export type WorkKind = "research" | "pdf" | "demo" | "visual" | "extraction";

const VERB: Record<WorkKind, string> = {
	research: "Researching",
	pdf: "Reading a PDF",
	demo: "Building a demo",
	visual: "Making a diagram",
	extraction: "Updating the graph",
};

/** "Making a diagram for step 4", "Researching"… */
export function workLabel(job: { kind: WorkKind; title?: string }): string {
	const title = job.title?.trim();
	return title ? `${VERB[job.kind]} for ${title}` : VERB[job.kind];
}
