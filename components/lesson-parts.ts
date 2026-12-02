import { derivePlanStatuses, phaseTimeline, teachStepIndex, type PlanTree } from "@/src/core";
import { planSteps, type PlanStep } from "@/components/plan-steps";

/**
 * A lesson cut into parts, so it reads as pages instead of one long scroll:
 * Getting started (the probing), the Plan, then one part per plan step.
 *
 * The cuts follow the same events the phase fold and the plan statuses read
 * (src/core/phases.ts, contracts/plan.ts), so the pages always agree with the
 * progress bar:
 * - Plan starts at the probe-handoff marker (the old "Planning" divider), or
 *   right after the message whose probe_done ended the probing.
 * - A step starts where the teacher asks the first question tagged with that
 *   step (its prediction question). Consecutive questions on the same step
 *   stay on one page; nodeIds missing from the latest plan move nothing.
 * - A cut inside an assistant message falls on the provider step that made
 *   the call (the teachStepIndex rule), so the text the teacher wrote just
 *   before the question moves to the new page with it.
 * - A cut at the start of a teacher reply takes the learner's message just
 *   before it along: what you said and the reply to it stay on one page.
 *
 * Pure: no React, no DOM.
 */

export type PartKind = "start" | "plan" | "teach" | "step";

/** Where a part begins: a message index and a part index inside it. */
export interface PartPosition {
	message: number;
	part: number;
}

export interface LessonPart {
	/** Stable while the transcript grows: "start", "plan", "teach", "step:<run>:<nodeId>". */
	key: string;
	kind: PartKind;
	/** Steps only: the plan node this part teaches. */
	nodeId?: string;
	/** Steps only: the step's 1-based position in the plan list. */
	number?: number;
	/** Steps only: the plan node's title. */
	title?: string;
	start: PartPosition;
}

interface Part {
	type: string;
	state?: string;
	input?: unknown;
	output?: unknown;
}

interface Message {
	role?: string;
	parts: readonly Part[];
}

function taggedNode(part: Part): string | null {
	if (part.type !== "tool-quiz" && part.type !== "tool-explain") return null;
	const nodeId = (part.input as { nodeId?: unknown } | undefined)?.nodeId;
	return typeof nodeId === "string" && nodeId.length > 0 ? nodeId : null;
}

/** A plain message the learner typed (not a marker, delivery or answer). */
function isLearnerWords(message: Message): boolean {
	return message.role === "user" && message.parts.some((p) => p.type === "text") && !message.parts.some((p) => p.type.startsWith("data-"));
}

/** The part index where the provider step making the call at `callIndex`
 *  begins; 0 when the call sits in the message's first step. */
export function governingStepStart(parts: readonly Part[], callIndex: number): number {
	let starts = 0;
	let latest = 0;
	for (let i = 0; i < callIndex && i < parts.length; i++) {
		if (parts[i]!.type !== "step-start") continue;
		starts++;
		latest = i;
	}
	return starts <= 1 ? 0 : latest;
}

function before(a: PartPosition, b: PartPosition): boolean {
	return a.message < b.message || (a.message === b.message && a.part < b.part);
}

function same(a: PartPosition, b: PartPosition): boolean {
	return a.message === b.message && a.part === b.part;
}

/** The lesson's parts, in transcript order. One part (just "start") means the
 *  lesson has no structure yet; callers then show the transcript as it is. */
export function lessonParts(messages: readonly Message[], tree: PlanTree | null): LessonPart[] {
	const parts: LessonPart[] = [{ key: "start", kind: "start", start: { message: 0, part: 0 } }];
	if (messages.length === 0) return parts;
	const push = (part: LessonPart) => {
		const last = parts.at(-1)!;
		const said = messages[part.start.message - 1];
		if (part.kind !== "plan" && part.start.part === 0 && said && isLearnerWords(said)) {
			const earlier = { message: part.start.message - 1, part: 0 };
			if (before(last.start, earlier)) part = { ...part, start: earlier };
		}
		// Two cuts at one spot: the later, more specific one wins.
		if (same(last.start, part.start)) {
			if (last.kind !== "start") parts.pop();
			else return;
		} else if (before(part.start, last.start)) return;
		parts.push(part);
	};

	const phases = phaseTimeline(messages as never);
	// Plan: the handoff marker, else the message after the probe ended.
	let planAt = messages.findIndex((m) => m.role === "user" && m.parts.some((p) => p.type === "data-probe-handoff"));
	if (planAt < 0) {
		const flip = phases.findIndex((phase) => phase !== "probe");
		if (flip >= 0 && phases[flip] === "plan") planAt = flip + 1;
	}
	if (planAt > 0 && planAt < messages.length) push({ key: "plan", kind: "plan", start: { message: planAt, part: 0 } });

	// Teaching without a known step at its first question (no plan yet, or a
	// rewrite dropped that node): one plain "Teaching" part keeps the cut.
	const teachAt = phases.findIndex((phase) => phase === "teach");
	const ids = new Set(tree?.nodes.map((n) => n.id) ?? []);
	const steps = tree ? planSteps(tree, derivePlanStatuses(tree, messages as never)) : [];
	const byId = new Map(steps.map((s) => [s.id, s]));
	let firstStepAt: PartPosition | null = null;
	let run = 0;
	let current: string | null = null;
	const stepParts: LessonPart[] = [];
	messages.forEach((m, mi) => {
		m.parts.forEach((part, pi) => {
			const nodeId = taggedNode(part);
			if (!nodeId || !ids.has(nodeId) || nodeId === current) return;
			current = nodeId;
			const start = { message: mi, part: governingStepStart(m.parts, pi) };
			firstStepAt ??= start;
			const step = byId.get(nodeId);
			stepParts.push({ key: `step:${run++}:${nodeId}`, kind: "step", nodeId, number: step?.index, title: step?.title, start });
		});
	});
	if (teachAt >= 0) {
		const index = teachStepIndex(messages[teachAt]!.parts);
		const start = { message: teachAt, part: index < 0 ? 0 : index };
		if (!firstStepAt || before(start, firstStepAt)) push({ key: "teach", kind: "teach", start });
	}
	for (const part of stepParts) push(part);
	return parts;
}

/** The index of the part holding transcript position (message, part). */
export function partIndexAt(parts: readonly LessonPart[], message: number, part = 0): number {
	let found = 0;
	for (let i = 0; i < parts.length; i++) {
		const start = parts[i]!.start;
		if (before({ message, part }, start)) break;
		found = i;
	}
	return found;
}

/** One transcript row on a page: message `mi`, its parts [from, to). */
export interface PageRow {
	mi: number;
	from: number;
	to: number;
}

/** The rows that make up part `index`'s page. */
export function pageRows(messages: readonly Message[], parts: readonly LessonPart[], index: number): PageRow[] {
	const start = parts[index]?.start;
	if (!start) return [];
	const end = parts[index + 1]?.start ?? { message: messages.length, part: 0 };
	const rows: PageRow[] = [];
	for (let mi = start.message; mi < messages.length; mi++) {
		if (mi > end.message || (mi === end.message && end.part === 0)) break;
		const length = messages[mi]!.parts.length;
		const from = mi === start.message ? start.part : 0;
		const to = mi === end.message ? end.part : length;
		if (from < to || length === 0) rows.push({ mi, from, to });
	}
	return rows;
}

/** One line of the outline: a part you can open, or a step not reached yet. */
export interface OutlineEntry {
	key: string;
	kind: PartKind | "upcoming";
	/** Index into the parts list; null for upcoming steps. */
	index: number | null;
	number?: number;
	title?: string;
	/** A step left behind (✓), the part the lesson is on, an earlier
	 *  non-step part, or a plan step not reached yet. */
	state: "done" | "live" | "past" | "upcoming";
}

export function outlineEntries(parts: readonly LessonPart[], steps: readonly PlanStep[]): OutlineEntry[] {
	const last = parts.length - 1;
	const entries: OutlineEntry[] = parts.map((part, index) => ({
		key: part.key,
		kind: part.kind,
		index,
		number: part.number,
		title: part.title,
		state: index === last ? "live" : part.kind === "step" ? "done" : "past",
	}));
	const reached = new Set(parts.map((p) => p.nodeId).filter(Boolean));
	for (const step of steps) {
		if (!reached.has(step.id)) entries.push({ key: `upcoming:${step.id}`, kind: "upcoming", index: null, number: step.index, title: step.title, state: "upcoming" });
	}
	return entries;
}
