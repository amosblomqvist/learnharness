/**
 * Pure background-task progress model and formatting helpers.
 *
 * Honest progress doctrine:
 * - Determinate pipelines (extraction stages + chunk ratios) report a real
 *   0..100 percentage alongside their current stage.
 * - Open-ended agent loops (research, demo, visual, pdf, plugin) never invent
 *   fake completion percentages — they expose a discrete stage pipeline,
 *   optional concrete counters (PDF pages, sources read, turn budget), and
 *   live ephemeral streaming telemetry (queued / thinking / tool-calling /
 *   tool-running / writing).
 *
 * Pure and browser-safe: shared by server runners, API projections, and UI
 * surfaces via the `@/src/core` barrel.
 */

import type { JobKind } from "./contracts/jobs.ts";

export type ProgressStreamState =
	| "queued"
	| "thinking"
	| "writing"
	| "tool-calling"
	| "tool-running";

export interface JobProgressUnit {
	kind: "pages" | "chunks" | "turns" | "sources";
	current: number;
	total?: number;
}

export interface JobProgressLive {
	state: ProgressStreamState;
	/** Tool currently being generated or executed (e.g. "write_demo", "pdf_render"). */
	toolName?: string;
	/** Approximate output characters streamed in the active assistant turn. */
	chars?: number;
	/** 1-based step/turn index within the current run. */
	step?: number;
	/** 1-based waiting position when queued behind worker request concurrency limits. */
	queuePosition?: number;
}

export interface JobProgress {
	/** 0-based active stage index within the task's stage pipeline. */
	stageIndex: number;
	/** Total stages in the task's stage pipeline (>= 1). */
	stageCount: number;
	/** Machine key for the active stage. */
	stageKey: string;
	/** True only when percent reflects genuine deterministic pipeline progress. */
	determinate: boolean;
	/** 0..100 integer when determinate; omitted for open-ended agent loops. */
	percent?: number;
	/** Concrete item progress when available (chunks, PDF pages, sources, turns). */
	unit?: JobProgressUnit;
	/** Live ephemeral streaming state (memory-only, never written to disk). */
	live?: JobProgressLive;
}

interface StageDef {
	key: string;
	label: string;
}

const EXTRACTION_STAGES: readonly StageDef[] = [
	{ key: "queued", label: "Queued" },
	{ key: "extracting", label: "Extracting" },
	{ key: "waiting", label: "Waiting for merge" },
	{ key: "auditing", label: "Auditing" },
	{ key: "merging", label: "Merging" },
];

const DEMO_STAGES: readonly StageDef[] = [
	{ key: "writing", label: "Writing" },
	{ key: "testing", label: "Testing" },
	{ key: "verifying", label: "Finalizing" },
];

const VISUAL_SCRATCH_STAGES: readonly StageDef[] = [
	{ key: "drawing", label: "Drawing" },
	{ key: "inspecting", label: "Inspecting" },
	{ key: "finishing", label: "Finalizing" },
];

const VISUAL_ANNOTATION_STAGES: readonly StageDef[] = [
	{ key: "preparing", label: "Preparing" },
	{ key: "drawing", label: "Annotating" },
	{ key: "inspecting", label: "Inspecting" },
	{ key: "finishing", label: "Finalizing" },
];

const PDF_STAGES: readonly StageDef[] = [
	{ key: "triage", label: "Triaging" },
	{ key: "reading", label: "Reading" },
	{ key: "synthesizing", label: "Summarizing" },
];

const RESEARCH_STAGES: readonly StageDef[] = [
	{ key: "searching", label: "Searching" },
	{ key: "reading", label: "Reading" },
	{ key: "synthesizing", label: "Summarizing" },
];

const PLUGIN_STAGES: readonly StageDef[] = [
	{ key: "queued", label: "Queued" },
	{ key: "running", label: "Running" },
	{ key: "submitting", label: "Submitting" },
];

const EXTRACTION_STAGE_WEIGHT: Record<string, number> = {
	queued: 0.06,
	extracting: 0.28,
	waiting: 0.56,
	auditing: 0.74,
	merging: 0.94,
};

/** Deterministic progress for an extraction run (single or multi-chunk). */
export function deriveExtractionProgress(
	phase: string | undefined,
	part?: { i: number; n: number },
	live?: JobProgressLive,
): JobProgress {
	const key = phase && EXTRACTION_STAGES.some((s) => s.key === phase) ? phase : "queued";
	const stageIndex = Math.max(0, EXTRACTION_STAGES.findIndex((s) => s.key === key));
	let stageWeight = EXTRACTION_STAGE_WEIGHT[key] ?? 0.1;
	// Subtle honest bump within LLM stages once the model starts submitting.
	if (key === "extracting" && live) {
		if (live.state === "tool-calling" && live.toolName === "submit_findings") stageWeight = 0.44;
		else if ((live.step ?? 0) >= 2) stageWeight = 0.38;
		else if (live.state === "thinking" || live.state === "writing") stageWeight = 0.32;
	} else if (key === "auditing" && live) {
		if (live.state === "tool-calling" && live.toolName === "submit_review") stageWeight = 0.86;
		else if ((live.step ?? 0) >= 2) stageWeight = 0.80;
	}
	const totalChunks = part && part.n > 1 ? part.n : 1;
	const chunkIndex = part && part.n > 1 ? Math.min(totalChunks, Math.max(1, part.i)) : 1;
	const overall = ((chunkIndex - 1) + stageWeight) / totalChunks;
	const percent = Math.min(99, Math.max(1, Math.round(overall * 100)));
	return {
		stageIndex,
		stageCount: EXTRACTION_STAGES.length,
		stageKey: key,
		determinate: true,
		percent,
		...(totalChunks > 1 ? { unit: { kind: "chunks", current: chunkIndex, total: totalChunks } } : {}),
		...(live ? { live } : {}),
	};
}

/** Stage-based progress for plugin workers (standalone or chat-linked). */
export function derivePluginWorkerProgress(
	status: "queued" | "running",
	activity?: string,
	turns?: number,
	maxTurns?: number,
	live?: JobProgressLive,
): JobProgress {
	const act = (activity ?? "").toLowerCase();
	let stageIndex = status === "queued" ? 0 : 1;
	if (
		act.includes("submit_result") ||
		act.includes("result accepted") ||
		live?.toolName === "submit_result"
	) {
		stageIndex = 2;
	}
	const stage = PLUGIN_STAGES[stageIndex]!;
	const hasTurnCount = typeof turns === "number" && turns > 0;
	const hasMaxTurns = typeof maxTurns === "number" && maxTurns > 0;
	return {
		stageIndex,
		stageCount: PLUGIN_STAGES.length,
		stageKey: stage.key,
		determinate: false,
		...(hasMaxTurns
			? { unit: { kind: "turns", current: Math.max(0, turns ?? 0), total: maxTurns } }
			: hasTurnCount
				? { unit: { kind: "turns", current: turns } }
				: {}),
		...(live ? { live } : {}),
	};
}

/** Pure fallback derivation from persisted JobRecord fields when live telemetry is absent. */
export function deriveBuiltinJobProgress(
	kind: JobKind,
	activity: string | undefined,
	opts?: { steps?: number; hasImageOrPdf?: boolean },
): JobProgress {
	const act = (activity ?? "").toLowerCase();
	if (kind === "plugin") {
		const status = act === "queued" ? "queued" : "running";
		return derivePluginWorkerProgress(status, activity, opts?.steps);
	}
	if (kind === "demo") {
		let stageIndex = 0;
		if (act.includes("final verification") || act.includes("run_demo: clean")) {
			stageIndex = 2;
		} else if (act.startsWith("run_demo")) {
			stageIndex = 1;
		}
		const stage = DEMO_STAGES[stageIndex]!;
		return {
			stageIndex,
			stageCount: DEMO_STAGES.length,
			stageKey: stage.key,
			determinate: false,
		};
	}
	if (kind === "visual") {
		const isAnnotation =
			opts?.hasImageOrPdf === true ||
			act.includes("loading image") ||
			act.includes("rendering page") ||
			act.includes("finding figure") ||
			act.includes("crop_page") ||
			act.includes("annotating image");
		const stages = isAnnotation ? VISUAL_ANNOTATION_STAGES : VISUAL_SCRATCH_STAGES;
		let stageIndex = 0;
		if (isAnnotation) {
			if (act.includes("final render")) stageIndex = 3;
			else if (act.startsWith("render_svg")) stageIndex = 2;
			else if (act.includes("annotating image") || act.startsWith("write_svg") || act.startsWith("edit_svg")) stageIndex = 1;
			else stageIndex = 0;
		} else {
			if (act.includes("final render")) stageIndex = 2;
			else if (act.startsWith("render_svg")) stageIndex = 1;
			else stageIndex = 0;
		}
		const stage = stages[stageIndex]!;
		return {
			stageIndex,
			stageCount: stages.length,
			stageKey: stage.key,
			determinate: false,
		};
	}
	if (kind === "pdf") {
		let stageIndex = 0;
		if (act.startsWith("pdf_extract") || act.startsWith("pdf_render") || act.startsWith("pdf_search")) {
			stageIndex = 1;
		}
		const stage = PDF_STAGES[stageIndex]!;
		return {
			stageIndex,
			stageCount: PDF_STAGES.length,
			stageKey: stage.key,
			determinate: false,
		};
	}
	// research
	let stageIndex = 0;
	if (
		act.startsWith("web_fetch") ||
		act.startsWith("pdf_info") ||
		act.startsWith("pdf_extract") ||
		act.startsWith("pdf_search")
	) {
		stageIndex = 1;
	}
	const stage = RESEARCH_STAGES[stageIndex]!;
	return {
		stageIndex,
		stageCount: RESEARCH_STAGES.length,
		stageKey: stage.key,
		determinate: false,
	};
}

/** Ordered stage labels for a task's stage pipeline. */
export function stageLabelsFor(
	process: "job" | "plugin-worker" | "extraction",
	jobKind: JobKind | undefined,
	stageCount: number,
): string[] {
	const pick = (list: readonly StageDef[]) => list.map((s) => s.label);
	if (process === "extraction") return pick(EXTRACTION_STAGES);
	if (process === "plugin-worker" || jobKind === "plugin") return pick(PLUGIN_STAGES);
	if (jobKind === "demo") return pick(DEMO_STAGES);
	if (jobKind === "visual") {
		return pick(stageCount >= 4 ? VISUAL_ANNOTATION_STAGES : VISUAL_SCRATCH_STAGES);
	}
	if (jobKind === "pdf") return pick(PDF_STAGES);
	return pick(RESEARCH_STAGES);
}

/** Label for the active stage. */
export function stageLabelOf(
	process: "job" | "plugin-worker" | "extraction",
	jobKind: JobKind | undefined,
	progress: Pick<JobProgress, "stageIndex" | "stageCount">,
): string {
	const labels = stageLabelsFor(process, jobKind, progress.stageCount);
	return labels[progress.stageIndex] ?? labels[0] ?? "Running";
}

/** Compact counter label (e.g. "4/12 pages", "chunk 2/3", "turn 2/6"). */
export function formatProgressUnit(unit: JobProgressUnit): string {
	switch (unit.kind) {
		case "chunks":
			return unit.total ? `chunk ${unit.current}/${unit.total}` : `${unit.current}`;
		case "pages":
			return unit.total
				? `${unit.current}/${unit.total} pages`
				: `${unit.current} ${unit.current === 1 ? "page" : "pages"}`;
		case "turns":
			return unit.total ? `turn ${unit.current}/${unit.total}` : `step ${unit.current}`;
		case "sources":
			return `${unit.current} ${unit.current === 1 ? "source" : "sources"}`;
	}
}

function formatStreamSize(chars: number, asBytes: boolean): string {
	if (asBytes) {
		if (chars >= 1024) return `${(chars / 1024).toFixed(1)} KB`;
		return `${chars} B`;
	}
	if (chars >= 1000) {
		const k = (chars / 1000).toFixed(1).replace(/\.0$/, "");
		return `${k}k chars`;
	}
	return `${chars} chars`;
}

const TOOL_CALLING_LABELS: Record<string, { label: string; bytes?: boolean }> = {
	write_demo: { label: "Writing demo HTML", bytes: true },
	write_svg: { label: "Writing SVG figure", bytes: true },
	edit_svg: { label: "Editing SVG figure", bytes: true },
	submit_findings: { label: "Formatting findings", bytes: true },
	submit_review: { label: "Submitting review" },
	submit_result: { label: "Submitting task output" },
	web_search: { label: "Preparing search" },
	web_fetch: { label: "Preparing fetch" },
	web_fetch_pdf: { label: "Preparing PDF fetch" },
	pdf_info: { label: "Inspecting PDF" },
	pdf_extract: { label: "Preparing extraction" },
	pdf_render: { label: "Preparing render" },
	pdf_search: { label: "Preparing PDF search" },
	crop_page: { label: "Selecting crop box" },
};

const TOOL_RUNNING_LABELS: Record<string, string> = {
	run_demo: "Running headless test…",
	render_svg: "Rendering SVG preview…",
	crop_page: "Cropping PDF figure…",
	pdf_info: "Analyzing PDF structure…",
	pdf_extract: "Extracting PDF text…",
	pdf_render: "Rendering PDF pages…",
	pdf_search: "Searching PDF…",
	web_search: "Searching the web…",
	web_fetch: "Fetching web page…",
	web_fetch_pdf: "Downloading PDF…",
	find_candidates: "Searching graph nodes…",
	list_sessions: "Listing graph sessions…",
	list_propositions: "Inspecting graph nodes…",
};

/** Human-readable live streaming hint for active model/tool activity. */
export function formatLiveHint(live: JobProgressLive): string {
	const chars = typeof live.chars === "number" && live.chars >= 60 ? live.chars : undefined;
	switch (live.state) {
		case "queued":
			return live.queuePosition
				? `Waiting for worker slot (#${live.queuePosition})…`
				: "Waiting for worker slot…";
		case "thinking":
			return chars !== undefined ? `Thinking (${formatStreamSize(chars, false)})…` : "Thinking…";
		case "writing":
			return chars !== undefined ? `Writing (${formatStreamSize(chars, false)})…` : "Writing…";
		case "tool-calling": {
			const entry = live.toolName ? TOOL_CALLING_LABELS[live.toolName] : undefined;
			const base = entry?.label ?? (live.toolName ? `Preparing ${live.toolName}` : "Preparing tool call");
			return chars !== undefined ? `${base} (${formatStreamSize(chars, Boolean(entry?.bytes))})…` : `${base}…`;
		}
		case "tool-running": {
			const entry = live.toolName ? TOOL_RUNNING_LABELS[live.toolName] : undefined;
			if (entry) return entry;
			return live.toolName ? `Running ${live.toolName}…` : "Running tool…";
		}
	}
}
