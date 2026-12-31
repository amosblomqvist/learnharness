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
import type { ChatRecord, GraphChain, GraphNode } from "./contracts.ts";
import type { GraphContextPick } from "./native-messages.ts";
import { projectSessionEvidence } from "./session-evidence.ts";

const DAY_MS = 86_400_000;

/** All scheduling choices in one value. The id is saved with every learner
 *  response, so offers made under different policies stay distinguishable. */
export interface RefresherPolicy {
	readonly id: string;
	/** Lesson to first use. Practice sooner than a day after it is not spaced. */
	readonly firstGapDays: number;
	/** After an idea was missed, needed hints, or was picked but never reached. */
	readonly retryGapDays: number;
	/** After an unaided success. */
	readonly successGapDays: number;
	/** Consecutive unaided days after which an idea is no longer offered. */
	readonly successesToFinish: number;
	/** An unanswered offer lapses after this many days; it never becomes debt. */
	readonly windowDays: number;
	/** The most central ideas of a lesson that are ever offered. */
	readonly ideasPerLesson: number;
	readonly ideasPerOffer: number;
}

export const REFRESHER_POLICY: RefresherPolicy = {
	id: "week-v1",
	firstGapDays: 7,
	retryGapDays: 3,
	successGapDays: 28,
	successesToFinish: 2,
	windowDays: 21,
	ideasPerLesson: 3,
	ideasPerOffer: 3,
};

export interface RefresherLesson {
	chatId: string;
	title: string;
	/** Last conversation activity: continuing a lesson restarts its gap. */
	learnedAtMs: number;
}

/** One idea's use in practice. "picked" was in the session's context, but no
 *  concluded problem names it. */
export interface RefresherUse {
	ideaId: string;
	atMs: number;
	result: "unaided" | "not-yet" | "picked";
}

export interface RefresherOffer {
	policy: string;
	lessons: { chatId: string; title: string }[];
	ideas: GraphContextPick[];
}

export const REFRESHER_RESPONSES = ["started", "later", "stopped"] as const;

/** One saved learner response to an offer (append-only). */
export interface RefresherResponse {
	type: (typeof REFRESHER_RESPONSES)[number];
	at: string;
	policy: string;
	lessons: string[];
	ideas: string[];
	/** The practice session a "started" response opened. */
	chatId?: string;
}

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
	if (chatId !== undefined && (typeof chatId !== "string" || !/^[A-Za-z0-9_-]+$/.test(chatId))) return null;
	return { type: known, at, policy, lessons, ideas, ...(chatId === undefined ? {} : { chatId }) };
}

/** Every response rests offers until the next local day. */
export function refresherAnsweredToday(responses: readonly RefresherResponse[], nowMs: number): boolean {
	const today = localDay(nowMs);
	return responses.some((response) => localDay(Date.parse(response.at)) === today);
}

/** Fold one saved practice session into idea uses. */
export function refresherUses(record: ChatRecord, nodes: readonly GraphNode[]): RefresherUse[] {
	const uses: RefresherUse[] = [];
	const reached = new Set<string>();
	for (const event of projectSessionEvidence(record)?.events ?? []) {
		if (event.kind !== "outcome" || !event.pose || event.atMs === null) continue;
		const message = record.messages[event.pose.messageIndex];
		const block = message?.role === "assistant" ? message.content[event.pose.partIndex] : undefined;
		const target: unknown = block?.type === "toolCall" ? block.arguments?.target : undefined;
		if (!Array.isArray(target)) continue;
		const unaided = event.outcome === "solved" && event.rung === undefined;
		for (const value of new Set(target)) {
			const ideaId = typeof value === "string" ? resolveTargetId(value, nodes) : null;
			if (ideaId === null) continue;
			reached.add(ideaId);
			uses.push({ ideaId, atMs: event.atMs, result: unaided ? "unaided" : "not-yet" });
		}
	}
	const pickedAtMs = Date.parse(record.createdAt);
	for (const message of record.messages) {
		if (message.role !== "custom" || message.customType !== "graph-context") continue;
		const picks = (message.details as { propositions?: unknown } | undefined)?.propositions;
		for (const pick of Array.isArray(picks) ? picks as GraphContextPick[] : []) {
			if (typeof pick?.id === "string" && !reached.has(pick.id)) uses.push({ ideaId: pick.id, atMs: pickedAtMs, result: "picked" });
		}
	}
	return uses;
}

/** When the idea is next worth using, or null once it is finished. */
export function refresherDueAt(learnedAtMs: number, uses: readonly RefresherUse[], policy: RefresherPolicy): number | null {
	// Practice within a day of the lesson still works on active knowledge.
	const spaced = uses.filter((use) => use.atMs >= learnedAtMs + DAY_MS).sort((a, b) => a.atMs - b.atMs);
	const concluded = spaced.filter((use) => use.result !== "picked");
	let dueAt = learnedAtMs + policy.firstGapDays * DAY_MS;
	const last = concluded.at(-1);
	if (last) {
		// A retest right after a miss is not independent evidence, so a day
		// counts as a success only if everything on it was solved unaided.
		const days = new Map<string, boolean>();
		for (const use of concluded) {
			const day = localDay(use.atMs);
			days.set(day, (days.get(day) ?? true) && use.result === "unaided");
		}
		const results = [...days.values()];
		const streak = results.length - 1 - results.lastIndexOf(false);
		if (streak >= policy.successesToFinish) return null;
		dueAt = last.atMs + (streak > 0 ? policy.successGapDays : policy.retryGapDays) * DAY_MS;
	}
	const picked = spaced.findLast((use) => use.result === "picked");
	return picked ? Math.max(dueAt, picked.atMs + policy.retryGapDays * DAY_MS) : dueAt;
}

export interface RefresherInput {
	nowMs: number;
	lessons: readonly RefresherLesson[];
	nodes: readonly GraphNode[];
	chains: readonly Pick<GraphChain, "premises">[];
	uses: readonly RefresherUse[];
	/** Lessons the learner asked not to be offered again. */
	stoppedLessons?: ReadonlySet<string>;
}

/** Up to policy.ideasPerOffer due ideas, mixed across lessons; null = none. */
export function selectRefresher(input: RefresherInput, policy: RefresherPolicy = REFRESHER_POLICY): RefresherOffer | null {
	const lessons = new Map(input.lessons.map((lesson) => [lesson.chatId, lesson]));
	const served = new Map<string, number>();
	for (const chain of input.chains) for (const id of new Set(chain.premises)) served.set(id, (served.get(id) ?? 0) + 1);

	// An idea belongs to the latest lesson that covered it: meeting it again
	// in a newer lesson restarts its gap.
	const ideasOf = new Map<RefresherLesson, GraphNode[]>();
	for (const node of input.nodes) {
		let latest: RefresherLesson | undefined;
		for (const { chatId } of node.provenance) {
			const lesson = lessons.get(chatId);
			if (lesson && (!latest || lesson.learnedAtMs > latest.learnedAtMs)) latest = lesson;
		}
		if (latest) ideasOf.set(latest, [...(ideasOf.get(latest) ?? []), node]);
	}

	const queues: { lesson: RefresherLesson; dueAt: number; ideas: GraphNode[] }[] = [];
	for (const [lesson, nodes] of ideasOf) {
		if (input.stoppedLessons?.has(lesson.chatId)) continue;
		const due = nodes
			.sort((a, b) => (served.get(b.id) ?? 0) - (served.get(a.id) ?? 0)) // stable: ties keep graph order
			.slice(0, policy.ideasPerLesson)
			.flatMap((node) => {
				const dueAt = refresherDueAt(lesson.learnedAtMs, input.uses.filter((use) => use.ideaId === node.id), policy);
				return dueAt !== null && dueAt <= input.nowMs && input.nowMs < dueAt + policy.windowDays * DAY_MS ? [{ node, dueAt }] : [];
			});
		if (due.length > 0) queues.push({ lesson, dueAt: Math.max(...due.map((entry) => entry.dueAt)), ideas: due.map((entry) => entry.node) });
	}
	// Newest due first: a backlog lapses instead of crowding out the timely gap.
	queues.sort((a, b) => b.dueAt - a.dueAt);

	const picked: { lesson: RefresherLesson; node: GraphNode }[] = [];
	for (let round = 0; round < policy.ideasPerLesson; round++) {
		for (const { lesson, ideas } of queues) {
			const node = ideas[round];
			if (node && picked.length < policy.ideasPerOffer) picked.push({ lesson, node });
		}
	}
	if (picked.length === 0) return null;
	return {
		policy: policy.id,
		lessons: [...new Set(picked.map((entry) => entry.lesson))].map(({ chatId, title }) => ({ chatId, title })),
		ideas: picked.map(({ node }) => ({ id: node.id, name: node.name, statement: node.statement })),
	};
}

/** Names lessons, never ideas: naming an idea would do the recall. */
export function refresherTitle(offer: RefresherOffer): string {
	return `Refresher: ${offer.lessons.map((lesson) => lesson.title).join(", ")}`;
}

/** The learner's opening message of the practice session. */
export function refresherOpening(offer: RefresherOffer): string {
	const count = offer.ideas.length;
	return [
		refresherTitle(offer),
		`${count === 1 ? "Pose one short problem" : `Pose ${count} short problems, one per idea and mixed`}, in situations that differ from the lesson. ` +
			"If I miss one, retest it once at the end with a new problem, then stop. " +
			"If I no longer have the basics, suggest a new lesson instead of re-teaching here. " +
			"Use the language the ideas are written in.",
	].join("\n\n");
}
