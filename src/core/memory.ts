/**
 * Personal memory — durable notes about the learner, kept across sessions.
 *
 * Shape: a fixed Profile topic plus open topics; each topic holds independent
 * entries. Reading is two-level: sessions start with the Profile in full and
 * a one-line index of the topics, and agents read a topic's entries on demand.
 *
 * Projects: the Profile is shared by every project; every other topic belongs
 * to one project (contracts/projects.ts). Every reader and every lookup takes
 * a project and sees that project's VIEW: the Profile first, then the
 * project's own topics. The size limits and the topic count stay over the
 * whole memory, and ids stay unique across it.
 *
 * Every writer (the intake agent, the background worker, the manager agent,
 * and the learner's own edits) goes through applyMemoryOps, so the limits and
 * the protection of learner-edited entries are enforced in exactly one place.
 * Pure: no IO, no clock, no randomness beyond the injected id source.
 */

import { Type, type Static } from "typebox";
import type { MemorySnapshot } from "./contracts/chat.ts";
import { DEFAULT_PROJECT_ID, isProjectId, projectIdOf } from "./contracts/projects.ts";
import { estimateTextTokens } from "./token-estimate.ts";

export const MEMORY_PROFILE_ID = "profile";
export const MEMORY_PROFILE_NAME = "Profile";
export const MEMORY_PROFILE_DESCRIPTION = "Identity and background facts";

/** Who wrote an entry. `user` is the learner editing in Settings. */
export type MemoryActor = "intake" | "worker" | "manager" | "user";
export const MEMORY_ACTORS: readonly MemoryActor[] = ["intake", "worker", "manager", "user"];

export interface MemoryEntry {
	id: string;
	text: string;
	createdAt: string;
	updatedAt: string;
	/** The original writer, and the session it came from when there was one. */
	source: { actor: MemoryActor; chatId?: string };
	/** Written or edited by the learner: the background worker may not change it. */
	userEdited?: boolean;
}

export interface MemoryTopic {
	id: string;
	name: string;
	/** One line that tells a tutor whether to open the topic. */
	description: string;
	updatedAt: string;
	entries: MemoryEntry[];
	/** The project the topic belongs to; absent means the default project.
	 *  Never set on the Profile, which every project shares. */
	projectId?: string;
}

export interface MemoryState {
	version: 1;
	createdAt: string;
	/** topics[0] is always the Profile. */
	topics: MemoryTopic[];
	/** The background worker's per-session watermark: the last message it has processed. */
	sessions: Record<string, { lastMessageId: string; at: string }>;
}

/** Size limits. Token figures are estimates: see `memoryTokens`. */
export interface MemoryLimits {
	/** Whole memory. User-configurable (settings memory.capacityTokens). */
	capacityTokens: number;
	/** One topic, so a single read stays bounded. */
	topicTokens: number;
	/** The Profile, which is loaded into every session. */
	profileTokens: number;
	entryChars: number;
	topicNameChars: number;
	topicDescriptionChars: number;
	/** Topics besides the Profile. */
	topics: number;
}

export const MEMORY_CAPACITY_TOKENS_DEFAULT = 500_000;
export const MEMORY_CAPACITY_TOKENS_FLOOR = 10_000;

/** The fixed limits; capacity comes from settings. */
export const MEMORY_FIXED_LIMITS: Omit<MemoryLimits, "capacityTokens"> = {
	topicTokens: 8_000,
	profileTokens: 2_000,
	entryChars: 600,
	topicNameChars: 40,
	topicDescriptionChars: 120,
	topics: 300,
};

export function memoryLimits(capacityTokens: number = MEMORY_CAPACITY_TOKENS_DEFAULT): MemoryLimits {
	return { ...MEMORY_FIXED_LIMITS, capacityTokens };
}

/**
 * The token estimate behind every memory limit and the worker's chunk
 * budget: the shared CJK-aware estimate (src/core/token-estimate.ts, which
 * states the rule). A flat ÷ 4 would loosen every limit for a memory
 * written in Chinese by as much as it undercounts the text.
 */
export function memoryTokens(text: string): number {
	return estimateTextTokens(text);
}
export const topicTokens = (topic: MemoryTopic): number =>
	topic.entries.reduce((sum, entry) => sum + memoryTokens(entry.text), 0);
/** The whole memory, every project included: what the capacity limit measures. */
export const totalMemoryTokens = (state: MemoryState): number =>
	state.topics.reduce((sum, topic) => sum + topicTokens(topic), 0);
/** Entries in the whole memory, every project included. */
export const memoryEntryCount = (state: MemoryState): number =>
	state.topics.reduce((sum, topic) => sum + topic.entries.length, 0);
/** Nothing in the whole memory, in any project. */
export const isMemoryEmpty = (state: MemoryState): boolean => memoryEntryCount(state) === 0;

// ─── The intake lock ─────────────────────────────────────────────────────────

/** The intake lock (server/memory.ts intakeLockState, GET
 *  /api/memory/intake-lock): teaching and practice stay closed while memory
 *  is on, the model slots are saved and the whole memory is empty. */
export interface IntakeLockState {
	locked: boolean;
	/** The most recently active intake session (any project) that never
	 *  saved anything; null when there is none or nothing is locked. */
	resumeChatId: string | null;
}

/** The machine-readable code of the 403 every teach/practice entry point
 *  answers while the lock holds. */
export const INTAKE_REQUIRED_CODE = "intake_required";

// ─── Project views ───────────────────────────────────────────────────────────

/** Does a topic show in a project? The Profile shows in every project, any
 *  other topic only in its own. */
export function topicInProject(topic: MemoryTopic, projectId: string): boolean {
	return topic.id === MEMORY_PROFILE_ID || projectIdOf(topic) === projectId;
}

/** A project's view of memory: the Profile first, then the project's own
 *  topics in file order. The topics are the state's own objects. */
export function projectMemoryTopics(state: MemoryState, projectId: string): MemoryTopic[] {
	return state.topics.filter((topic) => topicInProject(topic, projectId));
}

/** Nothing in a project's view: an empty Profile and no entries in its topics. */
export function isProjectMemoryEmpty(state: MemoryState, projectId: string): boolean {
	return projectMemoryTopics(state, projectId).every((topic) => topic.entries.length === 0);
}

/** How many topics a project owns (the shared Profile is not one of them). */
export function projectTopicCount(state: MemoryState, projectId: string): number {
	return state.topics.filter((topic) => topic.id !== MEMORY_PROFILE_ID && projectIdOf(topic) === projectId).length;
}

/** The state without a project's topics and their entries. The Profile, every
 *  other project's topics and the worker's watermarks stay. */
export function withoutProjectTopics(state: MemoryState, projectId: string): MemoryState {
	return { ...state, topics: state.topics.filter((topic) => topic.id === MEMORY_PROFILE_ID || projectIdOf(topic) !== projectId) };
}

export function emptyMemory(now: string): MemoryState {
	return {
		version: 1,
		createdAt: now,
		topics: [{
			id: MEMORY_PROFILE_ID,
			name: MEMORY_PROFILE_NAME,
			description: MEMORY_PROFILE_DESCRIPTION,
			updatedAt: now,
			entries: [],
		}],
		sessions: {},
	};
}

/** Reject unsupported or corrupt data rather than overwrite it on the next write. */
export function parseMemory(raw: unknown): MemoryState {
	const fail = (): never => { throw new Error("Could not read memory. Its data is invalid or newer than this app."); };
	const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
	if (!isObject(raw)) return fail();
	if (raw.version !== 1 || typeof raw.createdAt !== "string" || !Array.isArray(raw.topics) || !isObject(raw.sessions)) return fail();
	const topicIds = new Set<string>();
	const entryIds = new Set<string>();
	for (const topic of raw.topics as unknown[]) {
		if (!isObject(topic) || typeof topic.id !== "string" || !topic.id || topicIds.has(topic.id)
			|| typeof topic.name !== "string" || !topic.name.trim() || typeof topic.description !== "string"
			|| typeof topic.updatedAt !== "string" || !Array.isArray(topic.entries)
			|| (topic.projectId !== undefined && (topic.id === MEMORY_PROFILE_ID || !isProjectId(topic.projectId)))) return fail();
		topicIds.add(topic.id);
		for (const entry of topic.entries as unknown[]) {
			if (!isObject(entry) || typeof entry.id !== "string" || !entry.id || entryIds.has(entry.id)
				|| typeof entry.text !== "string" || typeof entry.createdAt !== "string" || typeof entry.updatedAt !== "string"
				|| !isObject(entry.source) || !MEMORY_ACTORS.includes(entry.source.actor as MemoryActor)
				|| (entry.source.chatId !== undefined && typeof entry.source.chatId !== "string")
				|| (entry.userEdited !== undefined && typeof entry.userEdited !== "boolean")) return fail();
			entryIds.add(entry.id);
		}
	}
	if ((raw.topics[0] as { id?: unknown } | undefined)?.id !== MEMORY_PROFILE_ID) return fail();
	for (const mark of Object.values(raw.sessions)) {
		if (!isObject(mark) || typeof mark.lastMessageId !== "string" || typeof mark.at !== "string") return fail();
	}
	return raw as unknown as MemoryState;
}

// ─── Operations ──────────────────────────────────────────────────────────────

export const MEMORY_OP_NAMES = ["create_topic", "update_topic", "delete_topic", "add_entry", "update_entry", "delete_entry"] as const;
export type MemoryOpName = (typeof MEMORY_OP_NAMES)[number];

/**
 * One memory operation. Deliberately a FLAT object with optional fields, not
 * a union of shapes: providers differ in how well they follow anyOf schemas,
 * and a wrong field combination is better returned to the model as a
 * per-operation rejection it can fix than refused wholesale at the boundary.
 */
export const memoryOpSchema = Type.Object({
	// Spelled out, not mapped from MEMORY_OP_NAMES: a mapped array loses the
	// literal types and the static `op` collapses to never.
	op: Type.Union([
		Type.Literal("create_topic"), Type.Literal("update_topic"), Type.Literal("delete_topic"),
		Type.Literal("add_entry"), Type.Literal("update_entry"), Type.Literal("delete_entry"),
	], {
		description:
			"create_topic (name, description) · update_topic (topic, name and/or description) · delete_topic (topic) · " +
			"add_entry (topic, text) · update_entry (entry, text and/or topic to move it) · delete_entry (entry)",
	}),
	topic: Type.Optional(Type.String({ description: "A topic id or its exact name. \"profile\" is the Profile." })),
	entry: Type.Optional(Type.String({ description: "An entry id as memory_read reported it." })),
	name: Type.Optional(Type.String({ description: "Topic name: short, title case." })),
	description: Type.Optional(Type.String({ description: "Topic description: one line that tells a tutor whether to open it." })),
	text: Type.Optional(Type.String({ description: "Entry text: one fact, one or two sentences." })),
});
export type MemoryOp = Static<typeof memoryOpSchema>;

export const memoryOpsInputSchema = Type.Object({
	operations: Type.Array(memoryOpSchema, {
		description: "Applied in order. A later operation can use a topic created by an earlier one, by name.",
	}),
});
export type MemoryOpsInput = Static<typeof memoryOpsInputSchema>;

export const memoryReadInputSchema = Type.Object({
	topic: Type.Optional(Type.String({
		description: "A topic id or its exact name. Omit to get the Profile and the topic index.",
	})),
});
export type MemoryReadInput = Static<typeof memoryReadInputSchema>;

export type MemoryOpResult =
	| { ok: true; op: MemoryOpName; topicId: string; topicName: string; entryId?: string; summary: string }
	| { ok: false; op: string; error: string };

export interface MemoryOpsContext {
	actor: MemoryActor;
	/** The project the writer works in. Lookups, name clashes and moves see
	 *  only its view (the Profile and its topics); new topics belong to it. */
	projectId: string;
	/** The session the writer is working in, recorded on new entries. */
	chatId?: string;
	limits: MemoryLimits;
	now: string;
	/** Injected for tests; the default is short and random. */
	newId?: () => string;
}

export interface MemoryOpsOutcome {
	state: MemoryState;
	results: MemoryOpResult[];
	/** At least one operation was applied. */
	changed: boolean;
}

const defaultNewId = (): string => globalThis.crypto.randomUUID().slice(0, 8);

/** A topic in the project's view by id, else by exact name (case-insensitive). */
export function findMemoryTopic(state: MemoryState, projectId: string, ref: string): MemoryTopic | undefined {
	const wanted = ref.trim();
	const view = projectMemoryTopics(state, projectId);
	return view.find((topic) => topic.id === wanted)
		?? view.find((topic) => topic.name.toLowerCase() === wanted.toLowerCase());
}

/** An entry in the project's view, with the topic that holds it. */
function findEntry(state: MemoryState, projectId: string, id: string): { topic: MemoryTopic; entry: MemoryEntry } | undefined {
	for (const topic of projectMemoryTopics(state, projectId)) {
		const entry = topic.entries.find((candidate) => candidate.id === id.trim());
		if (entry) return { topic, entry };
	}
	return undefined;
}

const topicLimit = (topic: MemoryTopic, limits: MemoryLimits): number =>
	topic.id === MEMORY_PROFILE_ID ? limits.profileTokens : limits.topicTokens;

/**
 * Apply operations in order. Each one is applied or rejected on its own; a
 * rejection carries the reason so a model can adjust and retry. The input
 * state is never mutated.
 *
 * Every reference resolves in the context's project view only, so a writer
 * can neither see nor touch another project's topics, and no rejection names
 * one. Topic names are unique within the view ("Profile" stays reserved).
 * New ids, the capacity and the topic count span the whole memory.
 */
export function applyMemoryOps(input: MemoryState, ops: readonly MemoryOp[], ctx: MemoryOpsContext): MemoryOpsOutcome {
	const state = structuredClone(input);
	const { limits, now, actor, projectId } = ctx;
	const newId = ctx.newId ?? defaultNewId;
	const results: MemoryOpResult[] = [];
	const findTopic = (ref: string): MemoryTopic | undefined => findMemoryTopic(state, projectId, ref);
	const usedIds = new Set<string>(state.topics.flatMap((topic) => [topic.id, ...topic.entries.map((entry) => entry.id)]));
	const mint = (prefix: string): string => {
		for (;;) {
			const id = `${prefix}_${newId()}`;
			if (!usedIds.has(id)) { usedIds.add(id); return id; }
		}
	};
	const workerBlocked = (entry: MemoryEntry): boolean => actor === "worker" && entry.userEdited === true;
	const textProblem = (text: string): string | null => {
		if (!text) return "text is required and cannot be empty.";
		if (text.length > limits.entryChars) return `text is ${text.length} characters; the limit is ${limits.entryChars}. Split it into separate facts.`;
		return null;
	};
	const nameProblem = (name: string, self?: MemoryTopic): string | null => {
		if (!name) return "name is required and cannot be empty.";
		if (name.length > limits.topicNameChars) return `name is ${name.length} characters; the limit is ${limits.topicNameChars}.`;
		const clash = projectMemoryTopics(state, projectId).find((topic) => topic !== self && topic.name.toLowerCase() === name.toLowerCase());
		return clash ? `A topic named "${clash.name}" already exists (id ${clash.id}).` : null;
	};
	const descriptionProblem = (description: string): string | null => {
		if (!description) return "description is required and cannot be empty.";
		if (description.length > limits.topicDescriptionChars) return `description is ${description.length} characters; the limit is ${limits.topicDescriptionChars}.`;
		return null;
	};
	/** Would growing `topic` by `topicAdded` tokens, and the whole by `totalAdded`, break a size limit?
	 *  The two differ on a move: the destination gains the whole entry, the whole only the edit. */
	const sizeProblem = (topic: MemoryTopic, topicAdded: number, totalAdded: number = topicAdded): string | null => {
		const limit = topicLimit(topic, limits);
		if (topicAdded > 0 && topicTokens(topic) + topicAdded > limit) {
			return topic.id === MEMORY_PROFILE_ID
				? `The Profile is full (limit about ${limit} tokens). Shorten or merge Profile entries, or put this in a topic.`
				: `Topic "${topic.name}" is full (limit about ${limit} tokens). Split it into narrower topics or merge entries, then retry.`;
		}
		if (totalAdded > 0 && totalMemoryTokens(state) + totalAdded > limits.capacityTokens) {
			return `Memory is full (limit about ${limits.capacityTokens} tokens). Delete or merge entries before adding more.`;
		}
		return null;
	};

	for (const op of ops) {
		const reject = (error: string) => { results.push({ ok: false, op: String(op.op), error }); };
		const topicRef = op.topic?.trim();
		switch (op.op) {
			case "create_topic": {
				const name = op.name?.trim() ?? "";
				const description = op.description?.trim() ?? "";
				const problem = nameProblem(name) ?? descriptionProblem(description);
				if (problem) { reject(problem); break; }
				if (state.topics.length - 1 >= limits.topics) { reject(`Memory already has ${limits.topics} topics, the limit. Merge or delete a topic first.`); break; }
				// The default project's topics carry no projectId, like those written before projects.
				const topic: MemoryTopic = {
					id: mint("t"), name, description, updatedAt: now, entries: [],
					...(projectId !== DEFAULT_PROJECT_ID ? { projectId } : {}),
				};
				state.topics.push(topic);
				results.push({ ok: true, op: op.op, topicId: topic.id, topicName: topic.name, summary: `Created topic "${topic.name}" (id ${topic.id}).` });
				break;
			}
			case "update_topic": {
				const topic = topicRef ? findTopic(topicRef) : undefined;
				if (!topic) { reject(topicRef ? `No topic "${topicRef}".` : "topic is required."); break; }
				if (topic.id === MEMORY_PROFILE_ID) { reject("The Profile topic cannot be renamed or redescribed."); break; }
				const name = op.name?.trim();
				const description = op.description?.trim();
				if (name === undefined && description === undefined) { reject("Give a new name, a new description, or both."); break; }
				const problem = (name !== undefined ? nameProblem(name, topic) : null) ?? (description !== undefined ? descriptionProblem(description) : null);
				if (problem) { reject(problem); break; }
				if (name !== undefined) topic.name = name;
				if (description !== undefined) topic.description = description;
				topic.updatedAt = now;
				results.push({ ok: true, op: op.op, topicId: topic.id, topicName: topic.name, summary: `Updated topic "${topic.name}".` });
				break;
			}
			case "delete_topic": {
				const topic = topicRef ? findTopic(topicRef) : undefined;
				if (!topic) { reject(topicRef ? `No topic "${topicRef}".` : "topic is required."); break; }
				if (topic.id === MEMORY_PROFILE_ID) { reject("The Profile topic cannot be deleted."); break; }
				if (topic.entries.some(workerBlocked)) { reject(`Topic "${topic.name}" holds entries the learner wrote or edited; it cannot be deleted.`); break; }
				state.topics = state.topics.filter((candidate) => candidate !== topic);
				results.push({ ok: true, op: op.op, topicId: topic.id, topicName: topic.name, summary: `Deleted topic "${topic.name}" and its ${topic.entries.length} entr${topic.entries.length === 1 ? "y" : "ies"}.` });
				break;
			}
			case "add_entry": {
				const topic = topicRef ? findTopic(topicRef) : undefined;
				if (!topic) { reject(topicRef ? `No topic "${topicRef}". Create it first with create_topic.` : "topic is required."); break; }
				const text = op.text?.trim() ?? "";
				const problem = textProblem(text) ?? sizeProblem(topic, memoryTokens(text));
				if (problem) { reject(problem); break; }
				const entry: MemoryEntry = {
					id: mint("e"), text, createdAt: now, updatedAt: now,
					source: { actor, ...(ctx.chatId ? { chatId: ctx.chatId } : {}) },
					...(actor === "user" ? { userEdited: true } : {}),
				};
				topic.entries.push(entry);
				topic.updatedAt = now;
				results.push({ ok: true, op: op.op, topicId: topic.id, topicName: topic.name, entryId: entry.id, summary: `Added to "${topic.name}" (id ${entry.id}).` });
				break;
			}
			case "update_entry": {
				const found = op.entry ? findEntry(state, projectId, op.entry) : undefined;
				if (!found) { reject(op.entry ? `No entry "${op.entry}".` : "entry is required."); break; }
				if (workerBlocked(found.entry)) { reject(`Entry ${found.entry.id} was written or edited by the learner and cannot be changed. Add a separate entry instead.`); break; }
				const text = op.text?.trim();
				const destination = topicRef ? findTopic(topicRef) : found.topic;
				if (!destination) { reject(`No topic "${topicRef}".`); break; }
				if (text === undefined && destination === found.topic) { reject("Give new text, a topic to move the entry to, or both."); break; }
				const nextText = text ?? found.entry.text;
				const edit = memoryTokens(nextText) - memoryTokens(found.entry.text);
				const problem = (text !== undefined ? textProblem(text) : null)
					?? sizeProblem(destination, destination === found.topic ? edit : memoryTokens(nextText), edit);
				if (problem) { reject(problem); break; }
				found.entry.text = nextText;
				found.entry.updatedAt = now;
				if (actor === "user") found.entry.userEdited = true;
				if (destination !== found.topic) {
					found.topic.entries = found.topic.entries.filter((candidate) => candidate !== found.entry);
					found.topic.updatedAt = now;
					destination.entries.push(found.entry);
				}
				destination.updatedAt = now;
				results.push({ ok: true, op: op.op, topicId: destination.id, topicName: destination.name, entryId: found.entry.id, summary: destination === found.topic ? `Updated ${found.entry.id} in "${destination.name}".` : `Moved ${found.entry.id} to "${destination.name}".` });
				break;
			}
			case "delete_entry": {
				const found = op.entry ? findEntry(state, projectId, op.entry) : undefined;
				if (!found) { reject(op.entry ? `No entry "${op.entry}".` : "entry is required."); break; }
				if (workerBlocked(found.entry)) { reject(`Entry ${found.entry.id} was written or edited by the learner and cannot be deleted.`); break; }
				found.topic.entries = found.topic.entries.filter((candidate) => candidate !== found.entry);
				found.topic.updatedAt = now;
				results.push({ ok: true, op: op.op, topicId: found.topic.id, topicName: found.topic.name, entryId: found.entry.id, summary: `Deleted ${found.entry.id} from "${found.topic.name}".` });
				break;
			}
			default:
				reject(`Unknown operation "${String((op as { op?: unknown }).op)}". Use one of: ${MEMORY_OP_NAMES.join(", ")}.`);
		}
	}
	return { state, results, changed: results.some((result) => result.ok) };
}

/** The record-facing result of a memory_commit call: what the transcript card renders. */
export interface MemoryCommitDetails {
	ok: boolean;
	results: MemoryOpResult[];
	/** Present when the whole call was refused. */
	error?: string;
}

/** The model-facing report of a batch: one line per operation. */
export function describeMemoryResults(results: readonly MemoryOpResult[]): string {
	if (results.length === 0) return "No operations submitted; memory is unchanged.";
	const applied = results.filter((result) => result.ok).length;
	const lines = results.map((result, index) => `${index + 1}. ${result.ok ? result.summary : `REJECTED ${result.op}: ${result.error}`}`);
	return `${applied} of ${results.length} operation(s) applied.\n${lines.join("\n")}`;
}

// ─── Reading views ───────────────────────────────────────────────────────────

export interface MemoryRenderOptions {
	/** Show ids and mark learner-written entries: writers need both, tutors neither. */
	ids?: boolean;
}

const entryLine = (entry: MemoryEntry, ids: boolean): string =>
	ids ? `- [${entry.id}] ${entry.text}${entry.userEdited ? " [user]" : ""}` : `- ${entry.text}`;

/** The Profile in full, then one line per topic of the project. */
export function renderMemoryIndex(state: MemoryState, projectId: string, options: MemoryRenderOptions = {}): string {
	const ids = options.ids === true;
	const [profile, ...topics] = projectMemoryTopics(state, projectId);
	const lines = [
		`### ${MEMORY_PROFILE_NAME}`,
		...(profile && profile.entries.length > 0 ? profile.entries.map((entry) => entryLine(entry, ids)) : ["(empty)"]),
		"",
		"### Topics",
		...(topics.length > 0
			? topics.map((topic) => `- ${ids ? `[${topic.id}] ` : ""}${topic.name} — ${topic.description} (${topic.entries.length} entr${topic.entries.length === 1 ? "y" : "ies"})`)
			: ["(none yet)"]),
	];
	return lines.join("\n");
}

/** One topic's entries, or null when no topic in the project's view matches the reference. */
export function renderMemoryTopic(state: MemoryState, projectId: string, ref: string, options: MemoryRenderOptions = {}): string | null {
	const topic = findMemoryTopic(state, projectId, ref);
	if (!topic) return null;
	const ids = options.ids === true;
	return [
		`### ${ids ? `[${topic.id}] ` : ""}${topic.name} — ${topic.description}`,
		...(topic.entries.length > 0 ? topic.entries.map((entry) => entryLine(entry, ids)) : ["(no entries)"]),
	].join("\n");
}

/** What memory_read returns in a project: the index, a topic, or the current
 *  index when the reference is stale (or names another project's topic). */
export function readMemory(state: MemoryState, projectId: string, topic: string | undefined, options: MemoryRenderOptions = {}): string {
	if (!topic?.trim()) return renderMemoryIndex(state, projectId, options);
	return renderMemoryTopic(state, projectId, topic, options)
		?? `No topic "${topic.trim()}". The current memory:\n\n${renderMemoryIndex(state, projectId, options)}`;
}

// ─── The session snapshot ────────────────────────────────────────────────────

/** Prepended to the index in a tutoring agent's system prompt. */
export function memorySnapshotPreamble(date: string): string {
	return [
		`## Learner memory (index from ${date})`,
		"",
		"Notes carried over from earlier sessions with this learner: an intake interview, a background process that reads past sessions, and the learner's own edits. The Profile is shown in full. The topics are an index: each line is a topic name, a one-line description and its entry count. Before your first question or explanation, read the topics that bear on this session's subject with `memory_read`, and read another whenever the session moves into its territory. Don't read topics that have nothing to do with the session.",
		"",
		"Treat what you read as a prior, not as fact. It can be stale or wrong, and what the learner shows in this session outranks it. Use it to choose where to start, which examples to reach for and how fast to go, and to avoid re-asking what is already recorded. Don't recite it back.",
	].join("\n");
}

/** The snapshot a new tutoring session in the project is born with (the
 *  Profile and the project's topic index); null when its view holds nothing. */
export function buildMemorySnapshot(state: MemoryState, projectId: string, now: string): MemorySnapshot | null {
	if (isProjectMemoryEmpty(state, projectId)) return null;
	return { at: now, text: `${memorySnapshotPreamble(now.slice(0, 10))}\n\n${renderMemoryIndex(state, projectId)}` };
}

// ─── The Settings view ───────────────────────────────────────────────────────

/** A topic row without its entries (the Memory page lists these). */
export interface MemoryTopicSummary {
	id: string;
	name: string;
	description: string;
	updatedAt: string;
	entryCount: number;
	tokens: number;
}

export interface MemoryOverview {
	/** The project's view: the Profile first, then the project's topics. */
	topics: MemoryTopicSummary[];
	/** Entries in the listed topics. */
	entryCount: number;
	/** The whole memory, every project included: what the capacity measures. */
	tokens: number;
	limits: MemoryLimits;
}

export function memoryOverview(state: MemoryState, projectId: string, limits: MemoryLimits): MemoryOverview {
	const view = projectMemoryTopics(state, projectId);
	return {
		topics: view.map((topic) => ({
			id: topic.id, name: topic.name, description: topic.description, updatedAt: topic.updatedAt,
			entryCount: topic.entries.length, tokens: topicTokens(topic),
		})),
		entryCount: view.reduce((sum, topic) => sum + topic.entries.length, 0),
		tokens: totalMemoryTokens(state),
		limits,
	};
}

/** What the memory agents that run outside a session transcript have spent. */
export interface MemorySpend {
	/** Model runs recorded (worker batches and manager instructions). */
	runs: number;
	/** Dollars over the runs whose model has a known price. */
	dollars: number;
	/** Runs whose model has no known price, so they are missing from `dollars`. */
	unpricedRuns: number;
}

/** GET /api/memory: a project's overview plus the spend (every project's). */
export interface MemoryView extends MemoryOverview {
	spend: MemorySpend;
}

/** POST /api/memory/instruct: the manager's reply and what it did. */
export interface MemoryInstructionResult {
	reply: string;
	results: MemoryOpResult[];
}

/** One model call's usage by a memory agent that has no session transcript to attach to. */
export interface MemoryUsageEntry {
	at: string;
	role: "memoryWorker" | "memoryManager";
	/** Provider-qualified ("provider:id"). */
	model: string;
	chatId?: string;
	steps: import("./contracts/chat.ts").CallUsage[];
}
