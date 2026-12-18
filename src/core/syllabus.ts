/**
 * NotebookLM Textbook Syllabus & Knowledge-Point Coverage domain types and
 * pure helpers (browser-safe — no node imports).
 *
 * Four-tier coverage ladder:
 *   uncovered → imported → taught → practiced
 * Manual overrides (`manualStatus`) always win when set; otherwise coverage
 * derives deterministically from linked graph nodes (imported notes vs
 * teaching chats) and linked Teach/Practice sessions.
 */

import type { ChatListItem } from "./contracts/chat.ts";
import type { GraphNode } from "./contracts/graph.ts";

export const COVERAGE_STATUSES = ["uncovered", "imported", "taught", "practiced"] as const;
export type TopicCoverageStatus = (typeof COVERAGE_STATUSES)[number];

export const COVERAGE_RANK: Record<TopicCoverageStatus, number> = {
	uncovered: 0,
	imported: 1,
	taught: 2,
	practiced: 3,
};

export function isTopicCoverageStatus(value: unknown): value is TopicCoverageStatus {
	return typeof value === "string" && (COVERAGE_STATUSES as readonly string[]).includes(value);
}

export type ChapterExtractStatus = "idle" | "extracting" | "imported" | "error";

export interface SyllabusTopic {
	id: string;
	title: string;
	description: string;
	prerequisites: string[];
	keyPoints: string[];
	commonMistakes: string[];
	/** Textbook page or section locator (e.g. "P12-P15" or "§1.2"). */
	sourceRef?: string;
	/** Explicit user override. Undefined = derive automatically. */
	manualStatus?: TopicCoverageStatus;
	/** Linked graph proposition IDs (from chapter import or semantic alignment). */
	linkedNodeIds: string[];
	/** Linked Teach session chat IDs. */
	linkedTeachChatIds: string[];
	/** Linked Practice session chat IDs. */
	linkedPracticeChatIds: string[];
}

export interface SyllabusChapter {
	id: string;
	/** 1-based chapter index in the textbook. */
	index: number;
	title: string;
	summary: string;
	sourceRef?: string;
	extractStatus: ChapterExtractStatus;
	extractError?: string;
	/** Deterministic notes import path passed to extraction.importNotes (e.g. "<title>/01_<slug>.md"). */
	importedFilePath?: string;
	/** Notes source ID (`src_...`) produced when imported into LearnHarness's graph. */
	importedSourceId?: string;
	importedAt?: string;
	/** Cached extracted chapter Markdown preview. */
	notesMarkdown?: string;
	topics: SyllabusTopic[];
}

export interface SyllabusSourceMeta {
	id: string;
	title: string;
}

export interface SyllabusRecord {
	version: 1;
	id: string;
	title: string;
	notebookId: string;
	sources: SyllabusSourceMeta[];
	createdAt: string;
	updatedAt: string;
	lastAlignedAt?: string;
	chapters: SyllabusChapter[];
}

export interface CoverageBreakdown {
	total: number;
	uncovered: number;
	imported: number;
	taught: number;
	practiced: number;
	/** Count of topics at least imported (imported + taught + practiced). */
	coveredAny: number;
	/** Count of topics at least taught (taught + practiced). */
	learnedCount: number;
	/** Percentage (0-100) of topics at least imported. */
	importedPercent: number;
	/** Percentage (0-100) of topics at least taught. */
	learnedPercent: number;
	/** Percentage (0-100) of topics practiced. */
	practicedPercent: number;
}

export interface LinkedGraphNodeSummary {
	id: string;
	name: string;
	statement: string;
	fromTeaching: boolean;
}

export interface LinkedChatSummary {
	id: string;
	title: string;
	kind: "teach" | "practice";
	updatedAt: string;
}

export interface ComputedTopicView extends SyllabusTopic {
	autoStatus: TopicCoverageStatus;
	effectiveStatus: TopicCoverageStatus;
	linkedNodes: LinkedGraphNodeSummary[];
	linkedTeachChats: LinkedChatSummary[];
	linkedPracticeChats: LinkedChatSummary[];
}

export interface ComputedChapterView extends Omit<SyllabusChapter, "topics"> {
	topics: ComputedTopicView[];
	stats: CoverageBreakdown;
}

export interface ComputedSyllabusView extends Omit<SyllabusRecord, "chapters"> {
	chapters: ComputedChapterView[];
	stats: CoverageBreakdown;
}

export interface SyllabusSummary {
	id: string;
	title: string;
	notebookId: string;
	sourceCount: number;
	chapterCount: number;
	createdAt: string;
	updatedAt: string;
	lastAlignedAt?: string;
	stats: CoverageBreakdown;
}

export interface BatchExtractionState {
	syllabusId: string;
	running: boolean;
	total: number;
	completed: number;
	failed: number;
	currentChapterId?: string;
	currentChapterTitle?: string;
	startedAt: string;
	finishedAt?: string;
	errors: Array<{ chapterId: string; chapterTitle: string; error: string }>;
}

/** True when a graph node has provenance from at least one real chat session (not only imported notes). */
export function nodeHasTeachingProvenance(node: GraphNode): boolean {
	return node.provenance.some((p) => !p.chatId.startsWith("src_"));
}

export function emptyBreakdown(): CoverageBreakdown {
	return {
		total: 0,
		uncovered: 0,
		imported: 0,
		taught: 0,
		practiced: 0,
		coveredAny: 0,
		learnedCount: 0,
		importedPercent: 0,
		learnedPercent: 0,
		practicedPercent: 0,
	};
}

export function summarizeStatuses(statuses: readonly TopicCoverageStatus[]): CoverageBreakdown {
	const total = statuses.length;
	let uncovered = 0;
	let imported = 0;
	let taught = 0;
	let practiced = 0;
	for (const s of statuses) {
		if (s === "uncovered") uncovered += 1;
		else if (s === "imported") imported += 1;
		else if (s === "taught") taught += 1;
		else if (s === "practiced") practiced += 1;
	}
	const coveredAny = imported + taught + practiced;
	const learnedCount = taught + practiced;
	const pct = (n: number) => (total === 0 ? 0 : Math.round((n / total) * 100));
	return {
		total,
		uncovered,
		imported,
		taught,
		practiced,
		coveredAny,
		learnedCount,
		importedPercent: pct(coveredAny),
		learnedPercent: pct(learnedCount),
		practicedPercent: pct(practiced),
	};
}

/**
 * Pure coverage computation: joins a SyllabusRecord against the live graph
 * nodes and chat list to compute four-tier coverage status per topic, per
 * chapter, and across the whole textbook.
 */
export function computeSyllabusCoverage(
	syllabus: SyllabusRecord,
	graphNodes: readonly GraphNode[],
	chats: readonly Pick<ChatListItem, "id" | "title" | "kind" | "updatedAt">[],
): ComputedSyllabusView {
	const nodeById = new Map<string, GraphNode>();
	for (const node of graphNodes) nodeById.set(node.id, node);

	const chatById = new Map<string, Pick<ChatListItem, "id" | "title" | "kind" | "updatedAt">>();
	for (const chat of chats) chatById.set(chat.id, chat);

	const allStatuses: TopicCoverageStatus[] = [];

	const chapters: ComputedChapterView[] = syllabus.chapters.map((chapter) => {
		const chapterStatuses: TopicCoverageStatus[] = [];

		const topics: ComputedTopicView[] = chapter.topics.map((topic) => {
			const linkedNodes: LinkedGraphNodeSummary[] = [];
			const seenNodeIds = new Set<string>();
			for (const nodeId of topic.linkedNodeIds) {
				if (seenNodeIds.has(nodeId)) continue;
				const node = nodeById.get(nodeId);
				if (!node) continue;
				seenNodeIds.add(nodeId);
				linkedNodes.push({
					id: node.id,
					name: node.name,
					statement: node.statement,
					fromTeaching: nodeHasTeachingProvenance(node),
				});
			}

			const linkedTeachChats: LinkedChatSummary[] = [];
			const seenTeach = new Set<string>();
			for (const chatId of topic.linkedTeachChatIds) {
				if (seenTeach.has(chatId)) continue;
				const chat = chatById.get(chatId);
				if (!chat) continue;
				seenTeach.add(chatId);
				linkedTeachChats.push({
					id: chat.id,
					title: chat.title,
					kind: chat.kind === "practice" ? "practice" : "teach",
					updatedAt: chat.updatedAt,
				});
			}

			const linkedPracticeChats: LinkedChatSummary[] = [];
			const seenPractice = new Set<string>();
			for (const chatId of topic.linkedPracticeChatIds) {
				if (seenPractice.has(chatId)) continue;
				const chat = chatById.get(chatId);
				if (!chat) continue;
				seenPractice.add(chatId);
				linkedPracticeChats.push({
					id: chat.id,
					title: chat.title,
					kind: chat.kind === "practice" ? "practice" : "teach",
					updatedAt: chat.updatedAt,
				});
			}

			let autoStatus: TopicCoverageStatus = "uncovered";
			if (linkedPracticeChats.length > 0) {
				autoStatus = "practiced";
			} else if (linkedTeachChats.length > 0 || linkedNodes.some((n) => n.fromTeaching)) {
				autoStatus = "taught";
			} else if (linkedNodes.length > 0 || chapter.extractStatus === "imported") {
				autoStatus = "imported";
			}

			const effectiveStatus = topic.manualStatus ?? autoStatus;
			chapterStatuses.push(effectiveStatus);
			allStatuses.push(effectiveStatus);

			return {
				...topic,
				autoStatus,
				effectiveStatus,
				linkedNodes,
				linkedTeachChats,
				linkedPracticeChats,
			};
		});

		return {
			...chapter,
			topics,
			stats: summarizeStatuses(chapterStatuses),
		};
	});

	return {
		...syllabus,
		chapters,
		stats: summarizeStatuses(allStatuses),
	};
}

export function toSyllabusSummary(view: ComputedSyllabusView): SyllabusSummary {
	return {
		id: view.id,
		title: view.title,
		notebookId: view.notebookId,
		sourceCount: view.sources.length,
		chapterCount: view.chapters.length,
		createdAt: view.createdAt,
		updatedAt: view.updatedAt,
		lastAlignedAt: view.lastAlignedAt,
		stats: view.stats,
	};
}

// ─── Path & Outline Parsing Helpers ─────────────────────────────────────────

/** Sanitize a path segment so it satisfies LearnHarness's validNotesPath contract. */
export function sanitizeNotesSegment(raw: string, fallback = "item"): string {
	const cleaned = raw
		.replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/^\.+|\.+$/g, "")
		.slice(0, 80)
		.trim();
	return cleaned || fallback;
}

export function buildChapterNotesRelativePath(syllabusTitle: string, chapterIndex: number, chapterTitle: string): string {
	const folder = sanitizeNotesSegment(syllabusTitle, "Syllabus");
	const prefix = String(Math.max(1, chapterIndex)).padStart(2, "0");
	const base = sanitizeNotesSegment(chapterTitle, `Chapter_${prefix}`);
	return `${folder}/${prefix}_${base}.md`;
}

/**
 * Extract the first valid JSON value from a possibly prose-wrapped LLM or
 * NotebookLM response (supports fenced ```json blocks or balanced braces).
 */
export function extractJsonFromText(raw: string): unknown | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;

	// 1. Direct parse
	try {
		return JSON.parse(trimmed);
	} catch {
		/* continue */
	}

	// 2. Fenced code blocks (prefer ```json)
	const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
	let match: RegExpExecArray | null;
	while ((match = fenceRegex.exec(trimmed)) !== null) {
		const candidate = match[1]?.trim();
		if (!candidate) continue;
		try {
			return JSON.parse(candidate);
		} catch {
			/* try next block */
		}
	}

	// 3. Balanced object / array scan
	for (const [open, close] of [["{", "}"], ["[", "]"]] as const) {
		let start = trimmed.indexOf(open);
		while (start !== -1) {
			let depth = 0;
			let inString = false;
			let escaped = false;
			for (let i = start; i < trimmed.length; i++) {
				const ch = trimmed[i]!;
				if (inString) {
					if (escaped) escaped = false;
					else if (ch === "\\") escaped = true;
					else if (ch === "\"") inString = false;
					continue;
				}
				if (ch === "\"") {
					inString = true;
				} else if (ch === open) {
					depth += 1;
				} else if (ch === close) {
					depth -= 1;
					if (depth === 0) {
						const slice = trimmed.slice(start, i + 1);
						try {
							return JSON.parse(slice);
						} catch {
							break;
						}
					}
				}
			}
			start = trimmed.indexOf(open, start + 1);
		}
	}

	return null;
}

function asStringArray(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value
		.map((item) => (typeof item === "string" ? item.trim() : ""))
		.filter(Boolean);
}

/**
 * Normalize an arbitrary parsed JSON outline (from NotebookLM or Cheap LLM)
 * into clean `SyllabusChapter[]`. Returns null if no chapters/topics exist.
 */
export function parseSyllabusOutlinePayload(payload: unknown): { title?: string; chapters: SyllabusChapter[] } | null {
	if (!payload || typeof payload !== "object") return null;

	const rawChapters = Array.isArray(payload)
		? payload
		: Array.isArray((payload as Record<string, unknown>).chapters)
			? ((payload as Record<string, unknown>).chapters as unknown[])
			: null;

	if (!rawChapters || rawChapters.length === 0) return null;

	const title =
		!Array.isArray(payload) && typeof (payload as Record<string, unknown>).title === "string"
			? ((payload as Record<string, unknown>).title as string).trim() || undefined
			: undefined;

	const chapters: SyllabusChapter[] = [];
	rawChapters.forEach((rawChap, cIdx) => {
		if (!rawChap || typeof rawChap !== "object" || Array.isArray(rawChap)) return;
		const c = rawChap as Record<string, unknown>;
		const chapTitle = typeof c.title === "string" && c.title.trim() ? c.title.trim() : `第 ${cIdx + 1} 章`;
		const chapSummary = typeof c.summary === "string" ? c.summary.trim() : "";
		const chapRef = typeof c.sourceRef === "string" && c.sourceRef.trim() ? c.sourceRef.trim() : undefined;
		const chapId = `ch_${cIdx + 1}`;

		const rawTopics = Array.isArray(c.topics) ? c.topics : [];
		const topics: SyllabusTopic[] = [];
		rawTopics.forEach((rawTopic, tIdx) => {
			if (typeof rawTopic === "string" && rawTopic.trim()) {
				topics.push({
					id: `${chapId}_t_${tIdx + 1}`,
					title: rawTopic.trim(),
					description: "",
					prerequisites: [],
					keyPoints: [],
					commonMistakes: [],
					linkedNodeIds: [],
					linkedTeachChatIds: [],
					linkedPracticeChatIds: [],
				});
				return;
			}
			if (!rawTopic || typeof rawTopic !== "object" || Array.isArray(rawTopic)) return;
			const t = rawTopic as Record<string, unknown>;
			const topicTitle = typeof t.title === "string" && t.title.trim()
				? t.title.trim()
				: typeof t.name === "string" && t.name.trim()
					? t.name.trim()
					: "";
			if (!topicTitle) return;
			const sourceRef =
				typeof t.sourceRef === "string" && t.sourceRef.trim()
					? t.sourceRef.trim()
					: typeof t.pageRef === "string" && t.pageRef.trim()
						? t.pageRef.trim()
						: undefined;
			topics.push({
				id: `${chapId}_t_${tIdx + 1}`,
				title: topicTitle,
				description: typeof t.description === "string" ? t.description.trim() : "",
				prerequisites: asStringArray(t.prerequisites),
				keyPoints: asStringArray(t.keyPoints ?? t.key_points),
				commonMistakes: asStringArray(t.commonMistakes ?? t.common_mistakes),
				...(sourceRef ? { sourceRef } : {}),
				linkedNodeIds: [],
				linkedTeachChatIds: [],
				linkedPracticeChatIds: [],
			});
		});

		if (topics.length === 0) {
			// Ensure every chapter has at least one actionable topic entry.
			topics.push({
				id: `${chapId}_t_1`,
				title: chapTitle,
				description: chapSummary,
				prerequisites: [],
				keyPoints: [],
				commonMistakes: [],
				...(chapRef ? { sourceRef: chapRef } : {}),
				linkedNodeIds: [],
				linkedTeachChatIds: [],
				linkedPracticeChatIds: [],
			});
		}

		chapters.push({
			id: chapId,
			index: chapters.length + 1,
			title: chapTitle,
			summary: chapSummary,
			...(chapRef ? { sourceRef: chapRef } : {}),
			extractStatus: "idle",
			topics,
		});
	});

	if (chapters.length === 0) return null;
	return { ...(title ? { title } : {}), chapters };
}
