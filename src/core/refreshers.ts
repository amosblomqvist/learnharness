/**
 * Refreshers: the home's offer to use ideas from an earlier lesson again.
 *
 * Teaching ends with the click; practice trains quiet availability, which
 * needs ideas that are no longer active. This module decides WHEN an idea is
 * worth bringing back and WHICH ideas an offer carries. It never writes the
 * graph and keeps no mastery state: every schedule is derived from lessons and
 * saved practice outcomes. The practice session itself stays unchanged.
 *
 * Pure: callers supply time, records, and the policy.
 */

import { resolveTargetId } from "./chains.ts";
import { stripModelValueDebris } from "./value-debris.ts";
import type { ChatRecord, GraphChain, GraphNode } from "./contracts.ts";
import type { GraphContextPick } from "./native-messages.ts";
import { projectSessionEvidence } from "./session-evidence.ts";

const DAY_MS = 86_400_000;

/** All scheduling choices in one value. The id is saved with every learner
 *  response, so offers made under different policies stay distinguishable. */
export interface RefresherPolicy {
	readonly id: string;
	/** The ladder of waits: from being taught to the first use, then after each
	 *  unaided success. Passing the last one finishes the idea. */
	readonly gapDays: readonly [number, ...number[]];
	/** After a miss. The next success starts the ladder again. Also the rest
	 *  after an idea was taught again, or picked but never reached. */
	readonly retryGapDays: number;
	/** An unanswered offer lapses after this many days; it never becomes debt. */
	readonly windowDays: number;
	/** After a started refresher, no new offer for this many days. */
	readonly restDays: number;
	/** The most central ideas of one day in a lesson that are ever offered. */
	readonly ideasPerLessonDay: number;
	readonly problemsPerOffer: number;
	/** Ideas that share an argument are used together in one problem. */
	readonly ideasPerProblem: number;
}

export const REFRESHER_POLICY: RefresherPolicy = {
	id: "ladder-v2",
	gapDays: [7, 28, 90],
	retryGapDays: 3,
	windowDays: 90,
	restDays: 3,
	ideasPerLessonDay: 2,
	problemsPerOffer: 3,
	ideasPerProblem: 2,
};

export interface RefresherLesson {
	chatId: string;
	title: string;
	/** Last conversation activity: the latest an idea can have been taught. */
	lastActiveMs: number;
	/** When each message was sent, by id. Dates the ideas anchored to them, so
	 *  continuing a lesson does not hold back what it taught earlier. */
	messageTimes?: ReadonlyMap<string, number>;
}

/** One idea's use in practice. "picked" was in the session's context, but no
 *  concluded problem names it. */
export interface RefresherUse {
	ideaId: string;
	atMs: number;
	/** "hinted" = solved with hints that never named the idea. */
	result: "unaided" | "hinted" | "missed" | "picked";
}

export interface RefresherOffer {
	policy: string;
	lessons: { chatId: string; title: string }[];
	ideas: GraphContextPick[];
	/** How many problems cover the ideas; related ideas share one. */
	problems: number;
	/** In context-pick order, only when at least one problem combines ideas. */
	problemSizes?: number[];
}

export const REFRESHER_RESPONSES = ["started", "later", "stopped"] as const;

/** One saved learner response to an offer (append-only). */
export type RefresherResponse = {
	at: string;
	policy: string;
	lessons: string[];
	ideas: string[];
} & ({ type: "started"; chatId: string } | { type: "later" | "stopped"; chatId?: never });

function localDay(ms: number): string {
	const date = new Date(ms);
	return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

const strings = (value: unknown): value is string[] =>
	Array.isArray(value) && value.length > 0 && value.length <= 64 && value.every((item) => typeof item === "string" && item.length > 0 && item.length <= 200);

/** Shape guard for the request body and for ledger lines; null when invalid. */
export function parseRefresherResponse(raw: unknown): RefresherResponse | null {
	if (!raw || typeof raw !== "object") return null;
	const { type, at, policy, lessons, ideas, chatId } = raw as Record<string, unknown>;
	const known = REFRESHER_RESPONSES.find((candidate) => candidate === type);
	if (!known || typeof at !== "string" || !Number.isFinite(Date.parse(at))) return null;
	if (typeof policy !== "string" || !policy || policy.length > 200 || !strings(lessons) || !strings(ideas)) return null;
	if (known === "started") {
		if (typeof chatId !== "string" || chatId.length > 200 || !/^[A-Za-z0-9_-]+$/.test(chatId)) return null;
		return { type: known, at, policy, lessons, ideas, chatId };
	}
	return chatId === undefined ? { type: known, at, policy, lessons, ideas } : null;
}

/** Every response rests offers until the next local day, a started refresher
 *  for policy.restDays. */
export function refresherResting(responses: readonly RefresherResponse[], nowMs: number, policy: RefresherPolicy = REFRESHER_POLICY): boolean {
	const today = localDay(nowMs);
	return responses.some((response) => {
		const at = Date.parse(response.at);
		return localDay(at) === today || (response.type === "started" && at <= nowMs && nowMs < at + policy.restDays * DAY_MS);
	});
}

/** Hint rungs that leave the retrieval to the learner; from R3 on the idea is
 *  named (practice doctrine, "The hint ladder"). */
const RETRIEVAL_HINTS = new Set(["R0", "R1", "R2"]);

/** Fold one saved practice session into idea uses. */
export function refresherUses(record: ChatRecord, nodes: readonly GraphNode[]): RefresherUse[] {
	const uses: RefresherUse[] = [];
	const reached = new Set<string>();
	// A picked name is a snapshot: an idea renamed (or deleted) since the
	// session must not transfer its evidence to a different idea with its old name.
	const picks: Pick<GraphContextPick, "name" | "id">[] = [];
	for (const message of record.messages) {
		if (message?.role !== "custom" || message.customType !== "graph-context") continue;
		const items = (message.details as { propositions?: unknown } | undefined)?.propositions;
		if (Array.isArray(items)) for (const pick of items) {
			if (typeof pick?.id === "string" && typeof pick.name === "string") picks.push(pick);
		}
	}
	const targets = new Map<number, Map<number, readonly string[]>>();
	for (const event of projectSessionEvidence(record)?.events ?? []) {
		if (event.kind === "problem" && event.targets) {
			const batch = targets.get(event.messageIndex) ?? new Map<number, readonly string[]>();
			batch.set(event.partIndex, event.targets);
			targets.set(event.messageIndex, batch);
		}
		if (event.kind !== "outcome" || !event.pose || event.atMs === null) continue;
		const target = targets.get(event.pose.messageIndex)?.get(event.pose.partIndex);
		if (!target) continue;
		const solved = event.outcome === "solved" || event.outcome === "solvedWithHints";
		const result = !solved ? "missed"
			: event.rung === undefined && event.outcome === "solved" ? "unaided"
			: event.rung && RETRIEVAL_HINTS.has(event.rung) ? "hinted" : "missed";
		const ids = new Set<string>();
		for (const value of target) {
			const normalized = stripModelValueDebris(value);
			const id = nodes.some(node => node.id === normalized) ? normalized
				: resolveTargetId(value, picks) ?? resolveTargetId(value, nodes);
			if (id !== null) ids.add(id);
		}
		for (const ideaId of ids) {
			reached.add(ideaId);
			uses.push({ ideaId, atMs: event.atMs, result });
		}
	}
	const pickedAtMs = Date.parse(record.createdAt);
	for (const id of new Set(picks.map(pick => pick.id))) {
		if (!reached.has(id)) uses.push({ ideaId: id, atMs: pickedAtMs, result: "picked" });
	}
	return uses;
}

/** When the idea is next worth using, or null once it is finished. */
export function refresherDueAt(taughtAtMs: number, uses: readonly RefresherUse[], policy: RefresherPolicy, retaughtAt: readonly number[] = []): number | null {
	// Practice within a day of the lesson still works on active knowledge.
	const spaced = uses.filter((use) => use.atMs >= taughtAtMs + DAY_MS &&
		!retaughtAt.some(at => use.atMs >= at && use.atMs < at + DAY_MS)).sort((a, b) => a.atMs - b.atMs);
	// A retest right after a miss is not independent evidence, so a day counts
	// by the weakest result on it.
	const days = new Map<string, { atMs: number; result: RefresherUse["result"] }>();
	for (const { atMs, result } of spaced) {
		if (result === "picked") continue;
		const earlier = days.get(localDay(atMs))?.result;
		const weakest = [earlier, result].includes("missed") ? "missed" : [earlier, result].includes("hinted") ? "hinted" : "unaided";
		days.set(localDay(atMs), { atMs, result: weakest });
	}
	// The wait the idea is on: an index into gapDays, or -1 after a miss.
	let step = 0;
	let dueAt = taughtAtMs + policy.gapDays[0] * DAY_MS;
	for (const { atMs, result } of days.values()) {
		if (result === "missed") step = -1;
		else if (result === "hinted") step = 0;
		// Success well before it was due says little: wait again, same step.
		else if (atMs >= dueAt - DAY_MS) step++;
		if (step >= policy.gapDays.length) return null;
		dueAt = atMs + (step < 0 ? policy.retryGapDays : policy.gapDays[step]!) * DAY_MS;
	}
	const picked = spaced.findLast((use) => use.result === "picked");
	return picked ? Math.max(dueAt, picked.atMs + policy.retryGapDays * DAY_MS) : dueAt;
}

export interface RefresherInput {
	nowMs: number;
	lessons: readonly RefresherLesson[];
	nodes: readonly GraphNode[];
	chains: readonly Pick<GraphChain, "premises" | "conclusion">[];
	uses: readonly RefresherUse[];
	/** Lessons the learner asked not to be offered again, and when. What such a
	 *  lesson teaches afterwards is offered as usual. */
	stoppedAtMs?: ReadonlyMap<string, number>;
	/** Exact ids survive a missing message anchor when a stopped lesson continues. */
	stoppedIdeas?: ReadonlySet<string>;
}

/** Up to policy.problemsPerOffer problems on due ideas, mixed across lessons
 *  and with related ideas joined; null = none. */
export function selectRefresher(input: RefresherInput, policy: RefresherPolicy = REFRESHER_POLICY): RefresherOffer | null {
	const lessons = new Map(input.lessons.map((lesson) => [lesson.chatId, lesson]));
	const served = new Map<string, number>();
	const related = new Map<string, Set<string>>();
	for (const { premises, conclusion } of input.chains) {
		for (const id of new Set(premises)) served.set(id, (served.get(id) ?? 0) + 1);
		const ids = [...premises, conclusion];
		for (const id of ids) related.set(id, new Set([...(related.get(id) ?? []), ...ids]));
	}

	// An idea belongs to the day and lesson that first taught it.
	type Taught = { lesson: RefresherLesson; node: GraphNode; atMs: number; retaughtAt: number[] };
	const taughtOn = new Map<string, Taught[]>();
	for (const node of input.nodes) {
		const points = node.provenance.flatMap(({ chatId, messageId }) => {
			const lesson = lessons.get(chatId);
			if (!lesson) return [];
			return [{ lesson, atMs: lesson.messageTimes?.get(messageId) ?? lesson.lastActiveMs }];
		}).sort((a, b) => a.atMs - b.atMs);
		const first = points[0];
		if (!first) continue;
		const key = `${first.lesson.chatId} ${localDay(first.atMs)}`;
		const entry = { ...first, node, retaughtAt: points.slice(1).map(point => point.atMs) };
		const day = taughtOn.get(key);
		if (day) day.push(entry); else taughtOn.set(key, [entry]);
	}

	type Due = { lesson: RefresherLesson; node: GraphNode; dueAt: number };
	const byLesson = new Map<string, Due[]>();
	const usesByIdea = new Map<string, RefresherUse[]>();
	for (const use of input.uses) {
		const uses = usesByIdea.get(use.ideaId);
		if (uses) uses.push(use); else usesByIdea.set(use.ideaId, [use]);
	}
	for (const taught of taughtOn.values()) {
		const due = taught
			.filter(({ lesson, node, atMs }) => !input.stoppedIdeas?.has(node.id) && atMs > (input.stoppedAtMs?.get(lesson.chatId) ?? -Infinity))
			.sort((a, b) => (served.get(b.node.id) ?? 0) - (served.get(a.node.id) ?? 0)) // stable: ties keep graph order
			.slice(0, policy.ideasPerLessonDay)
			.flatMap(({ lesson, node, atMs, retaughtAt }): Due[] => {
				const scheduled = refresherDueAt(atMs, usesByIdea.get(node.id) ?? [], policy, retaughtAt);
				if (scheduled === null) return [];
				// Just taught again: still active, so there is nothing to retrieve yet.
				const lastAtMs = retaughtAt.at(-1);
				const dueAt = lastAtMs === undefined ? scheduled : Math.max(scheduled, lastAtMs + policy.retryGapDays * DAY_MS);
				return dueAt <= input.nowMs && input.nowMs < dueAt + policy.windowDays * DAY_MS ? [{ lesson, node, dueAt }] : [];
			});
		for (const entry of due) {
			const queue = byLesson.get(entry.lesson.chatId);
			if (queue) queue.push(entry); else byLesson.set(entry.lesson.chatId, [entry]);
		}
	}
	// The daily cap protects centrality; the round-robin is across distinct
	// lessons, so several due days in one continuing lesson cannot monopolize it.
	const newest = (a: Due, b: Due) => b.dueAt - a.dueAt;
	let queues = [...byLesson.values()].map(queue => queue.sort(newest)).sort((a, b) => newest(a[0]!, b[0]!));
	const waiting: Due[] = [];
	for (let round = 0; queues.length; round++) {
		for (const queue of queues) waiting.push(queue[round]!);
		queues = queues.filter(queue => queue.length > round + 1);
	}

	const problems: Due[][] = [];
	while (waiting.length > 0 && problems.length < policy.problemsPerOffer) {
		const problem = [waiting.shift()!];
		for (let index = 0; index < waiting.length && problem.length < policy.ideasPerProblem;) {
			const candidate = waiting[index]!;
			if (problem.some((entry) => related.get(entry.node.id)?.has(candidate.node.id))) problem.push(...waiting.splice(index, 1));
			else index++;
		}
		problems.push(problem);
	}
	if (problems.length === 0) return null;
	const picked = problems.flat();
	return {
		policy: policy.id,
		lessons: [...new Set(picked.map((entry) => entry.lesson))].map(({ chatId, title }) => ({ chatId, title })),
		ideas: picked.map(({ node }) => ({ id: node.id, name: node.name, statement: node.statement })),
		problems: problems.length,
		...(picked.length > problems.length ? { problemSizes: problems.map(problem => problem.length) } : {}),
	};
}

/** Names lessons, never ideas: naming an idea would do the recall. */
export function refresherTitle(offer: RefresherOffer): string {
	return `Refresher: ${offer.lessons.map((lesson) => lesson.title).join(", ")}`;
}

/** The learner's opening message of the practice session. */
export function refresherOpening(offer: RefresherOffer): string {
	const count = offer.problems;
	let index = 0;
	const groups = offer.problemSizes?.map(size => Array.from({ length: size }, () => ++index).join(" and "));
	return [
		refresherTitle(offer),
		`${count === 1 ? "Pose one short problem" : `Pose ${count} short, mixed problems`} covering all the ideas, in situations that differ from the lesson. ` +
			(groups ? `Use one problem per group of context picks, in the order shown: ${groups.join("; ")}. Target every pick in its group. ` : "") +
			"If I miss one, retest it once at the end with a new problem, then stop. " +
			"If I no longer have the basics, suggest a new lesson instead of re-teaching here. " +
			"Use the language the ideas are written in.",
	].join("\n\n");
}
