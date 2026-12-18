/**
 * Syllabus & Textbook Coverage service:
 *  - Stage 1: Sync NotebookLM notebook → structured chapter/topic skeleton
 *  - Stage 2: Deep-extract one chapter (or batch all remaining) → native LearnHarness graph import
 *  - Hybrid Coverage Alignment: automatic links + on-demand Cheap-model semantic alignment
 *  - One-click Teach / Practice launch with linked graph nodes + auto-started opening turn
 */

import { nanoid } from "nanoid";
import { normalizeContext, type AssistantMessage } from "@earendil-works/pi-ai";
import {
	buildChapterNotesRelativePath,
	chainsForSelection,
	computeSyllabusCoverage,
	emit,
	extractJsonFromText,
	formatChainLine,
	ModelsNotConfiguredError,
	newGraphContextMessage,
	parseSyllabusOutlinePayload,
	ProviderKeyMissingError,
	toSyllabusSummary,
	type BatchExtractionState,
	type ComputedSyllabusView,
	type GraphContextPick,
	type SyllabusChapter,
	type SyllabusRecord,
	type SyllabusSummary,
	type SyllabusTopic,
	type TopicCoverageStatus,
} from "../core/index.ts";
import { piEngineForSpec } from "../agent/models.ts";
import { createChat, listChats, titleFromPrompt } from "./chats.ts";
import { extraction, handleChatInput } from "./chat-handler.ts";
import { providerKeyPresent } from "./keys.ts";
import { notebookLmClient, type NotebookLmClientApi } from "./notebooklm-client.ts";
import { sourceDirectory } from "./source-organization.ts";
import { effectiveSettings, stores } from "./stores.ts";

// ─── Cheap Model Helper (BYOK-compliant) ────────────────────────────────────

function assistantText(msg: AssistantMessage): string {
	return msg.content
		.filter((part): part is { type: "text"; text: string } => part.type === "text" && typeof part.text === "string")
		.map((part) => part.text)
		.join("\n")
		.trim();
}

async function completeWithCheapModel(systemPrompt: string, userPrompt: string): Promise<string> {
	const effective = effectiveSettings();
	const cheap = effective.models.cheap;
	if (!cheap) {
		throw new ModelsNotConfiguredError(["cheap"]);
	}
	if (!providerKeyPresent(cheap.provider)) {
		throw new ProviderKeyMissingError(cheap.provider, ["cheap"]);
	}
	const engine = piEngineForSpec(cheap, false);
	const stream = engine.streamFn(
		engine.model,
		normalizeContext({
			systemPrompt,
			messages: [{ role: "user", content: userPrompt, timestamp: Date.now() }],
		}),
		{},
	);
	const msg = await stream.result();
	if (msg.stopReason === "error" || msg.stopReason === "aborted") {
		throw new Error(msg.errorMessage || `Cheap model call ended with ${msg.stopReason}`);
	}
	return assistantText(msg);
}

// ─── Batch Extraction Registry (globalThis-backed) ──────────────────────────

interface BatchRunHandle {
	state: BatchExtractionState;
	controller: AbortController;
}

interface GlobalSyllabusState {
	__lhSyllabusBatches?: Map<string, BatchRunHandle>;
}

function batchRegistry(): Map<string, BatchRunHandle> {
	const g = globalThis as typeof globalThis & GlobalSyllabusState;
	return (g.__lhSyllabusBatches ??= new Map());
}

export function getBatchExtractionState(syllabusId: string): BatchExtractionState | null {
	return batchRegistry().get(syllabusId)?.state ?? null;
}

export function cancelBatchExtraction(syllabusId: string): boolean {
	const handle = batchRegistry().get(syllabusId);
	if (!handle || !handle.state.running) return false;
	handle.controller.abort();
	return true;
}

// ─── Read Surfaces ──────────────────────────────────────────────────────────

export function listSyllabi(): SyllabusSummary[] {
	const nodes = stores.graphStore.readNodes();
	const chats = listChats();
	return stores.syllabusStore
		.list()
		.map((record) => toSyllabusSummary(computeSyllabusCoverage(record, nodes, chats)));
}

export function getSyllabusView(id: string): ComputedSyllabusView | null {
	const record = stores.syllabusStore.get(id);
	if (!record) return null;
	return computeSyllabusCoverage(record, stores.graphStore.readNodes(), listChats());
}

export function deleteSyllabus(id: string): boolean {
	cancelBatchExtraction(id);
	batchRegistry().delete(id);
	return stores.syllabusStore.delete(id);
}

// ─── Stage 1: Fast Skeleton Sync ────────────────────────────────────────────

const SKELETON_QUERY_PROMPT = `请严格依据当前笔记本中的教辅/教材全部资料，整理出完整的「章 → 知识点」考纲大纲树，覆盖资料中出现的每一章、每一节的核心知识点，不要遗漏。

请严格只输出一个合法 JSON 对象（不要加多余解释），格式如下：
{
  "title": "教辅书名或主题名",
  "chapters": [
    {
      "title": "第1章 章节标题",
      "summary": "本章核心内容一句话概括",
      "sourceRef": "页码范围或章节号（如 P1-P25，若未知可留空字符串）",
      "topics": [
        {
          "title": "知识点名称（简洁明确）",
          "description": "该知识点的核心含义与考查目标",
          "prerequisites": ["前置知识点1"],
          "keyPoints": ["核心概念/公式/定理要点1", "要点2"],
          "commonMistakes": ["常见易错点或辨析1"],
          "sourceRef": "对应页码或节号（如 §1.1 P3-P6）"
        }
      ]
    }
  ]
}`;

function mergePreservedLinks(oldRecord: SyllabusRecord | null, nextChapters: SyllabusChapter[]): SyllabusChapter[] {
	if (!oldRecord) return nextChapters;
	const oldChapByTitle = new Map(oldRecord.chapters.map((c) => [c.title.trim().toLowerCase(), c]));
	const oldTopicByTitle = new Map<string, SyllabusTopic>();
	for (const c of oldRecord.chapters) {
		for (const t of c.topics) {
			oldTopicByTitle.set(t.title.trim().toLowerCase(), t);
		}
	}

	return nextChapters.map((chap) => {
		const prevChap = oldChapByTitle.get(chap.title.trim().toLowerCase());
		return {
			...chap,
			...(prevChap
				? {
						extractStatus: prevChap.extractStatus,
						importedFilePath: prevChap.importedFilePath,
						importedSourceId: prevChap.importedSourceId,
						importedAt: prevChap.importedAt,
						notesMarkdown: prevChap.notesMarkdown,
					}
				: {}),
			topics: chap.topics.map((topic) => {
				const prev = oldTopicByTitle.get(topic.title.trim().toLowerCase());
				if (!prev) return topic;
				return {
					...topic,
					manualStatus: prev.manualStatus,
					linkedNodeIds: [...prev.linkedNodeIds],
					linkedTeachChatIds: [...prev.linkedTeachChatIds],
					linkedPracticeChatIds: [...prev.linkedPracticeChatIds],
				};
			}),
		};
	});
}

export async function syncSyllabusFromNotebook(
	input: { notebookId: string; title?: string; refreshExistingId?: string },
	nlm: NotebookLmClientApi = notebookLmClient,
): Promise<ComputedSyllabusView> {
	const notebook = await nlm.getNotebook(input.notebookId);
	if (notebook.sources.length === 0) {
		throw new Error("该 NotebookLM 笔记本目前没有任何数据源，请先添加教辅文件后再同步。");
	}

	// Best-effort supplementary context from Source Guides (small, fast)
	const guides: string[] = [];
	for (const src of notebook.sources.slice(0, 6)) {
		try {
			const g = await nlm.getSourceGuide(src.id);
			if (g) guides.push(`### ${src.title}\n${g.slice(0, 2000)}`);
		} catch {
			/* guide optional */
		}
	}

	const queryRes = await nlm.queryNotebook(input.notebookId, SKELETON_QUERY_PROMPT);
	let parsedPayload = parseSyllabusOutlinePayload(extractJsonFromText(queryRes.answer));

	// Fallback: normalize prose response into strict JSON using LearnHarness's Cheap model
	if (!parsedPayload) {
		const normalizationPrompt = `请将下面从教辅抽取的大纲内容整理为严格的 JSON 对象，格式如下：
{
  "title": "${notebook.title}",
  "chapters": [
    {
      "title": "章标题",
      "summary": "概括",
      "sourceRef": "页码或节号",
      "topics": [
        {
          "title": "知识点名称",
          "description": "简述",
          "prerequisites": ["前置知识"],
          "keyPoints": ["核心要点"],
          "commonMistakes": ["易错点"],
          "sourceRef": "页码或节号"
        }
      ]
    }
  ]
}
只输出 JSON，不要输出任何解释或多余字符。

--- NotebookLM 原始回复 ---
${queryRes.answer}
${guides.length > 0 ? `\n--- 来源摘要补充 ---\n${guides.join("\n\n")}` : ""}`;

		const normalizedText = await completeWithCheapModel(
			"You convert textbook outlines into strict valid JSON matching the requested schema.",
			normalizationPrompt,
		);
		parsedPayload = parseSyllabusOutlinePayload(extractJsonFromText(normalizedText));
	}

	if (!parsedPayload) {
		throw new Error("无法从 NotebookLM 返回中解析出有效的「章 → 知识点」结构，请稍后重试或检查笔记本数据源是否已索引完成。");
	}

	const existing =
		(input.refreshExistingId ? stores.syllabusStore.get(input.refreshExistingId) : null) ??
		stores.syllabusStore.findByNotebookId(input.notebookId);

	const now = new Date().toISOString();
	const chapters = mergePreservedLinks(existing, parsedPayload.chapters);
	const resolvedTitle =
		(input.title && input.title.trim()) ||
		(notebook.title && notebook.title !== "Untitled notebook" ? notebook.title : "") ||
		parsedPayload.title ||
		notebook.sources[0]?.title ||
		"未命名教辅";

	const record: SyllabusRecord = {
		version: 1,
		id: existing?.id ?? `syl_${nanoid(10)}`,
		title: resolvedTitle,
		notebookId: input.notebookId,
		sources: notebook.sources,
		createdAt: existing?.createdAt ?? now,
		updatedAt: now,
		...(existing?.lastAlignedAt ? { lastAlignedAt: existing.lastAlignedAt } : {}),
		chapters,
	};

	stores.syllabusStore.save(record);
	return computeSyllabusCoverage(record, stores.graphStore.readNodes(), listChats());
}

// ─── Stage 2: Deep Chapter Extraction → Native Knowledge Graph Import ──────

function buildChapterExtractionPrompt(syllabus: SyllabusRecord, chapter: SyllabusChapter): string {
	const topicLines = chapter.topics
		.map((t, i) => `${i + 1}. ${t.title}${t.sourceRef ? ` (${t.sourceRef})` : ""}${t.keyPoints.length ? ` — 要点：${t.keyPoints.join("；")}` : ""}`)
		.join("\n");

	return `请严格依据教辅资料，针对以下章节输出一份**高密度、结构化、可直接用于构建知识图谱（命题与推理链）的 Markdown 教辅笔记**：

- 教辅名称：${syllabus.title}
- 目标章节：${chapter.title}${chapter.sourceRef ? `（${chapter.sourceRef}）` : ""}
- 本章需完整覆盖的知识点清单：
${topicLines}

要求：
1. 按上述每个知识点分节（使用 \`## 知识点名\`），**不要遗漏任何一个知识点**；
2. 对每个知识点，务必写出：
   - **精确定义与核心命题**（完整、自洽的数学/学科陈述，包含符号与条件）
   - **前置依赖与推导链**（明确“由哪些前提/定义/定理推出什么结论”）
   - **核心方法与高频题型**
   - **常见易错点与反例辨析**
   - **教辅页码/出处**
3. 数学公式使用标准 LaTeX（行内 \`$...$\`，块级 \`$$...$$\`）。
4. 只输出高质量的 Markdown 笔记正文。`;
}

function tokenizeKeywords(text: string): string[] {
	return text
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.split(/\s+/)
		.filter((w) => w.length >= 2);
}

/** Assign newly imported chapter graph nodes to the chapter's topics via lexical overlap (fallback: all chapter nodes). */
function distributeChapterNodesToTopics(
	chapter: SyllabusChapter,
	chapterNodes: Array<{ id: string; name: string; statement: string }>,
): void {
	if (chapterNodes.length === 0) return;
	const assignedAny = new Map<string, string[]>();
	for (const topic of chapter.topics) assignedAny.set(topic.id, []);

	for (const node of chapterNodes) {
		const haystack = `${node.name} ${node.statement}`.toLowerCase();
		let matched = false;
		for (const topic of chapter.topics) {
			const keys = tokenizeKeywords(`${topic.title} ${topic.keyPoints.join(" ")}`);
			const hits = keys.filter((k) => haystack.includes(k)).length;
			if (hits > 0 || haystack.includes(topic.title.toLowerCase())) {
				assignedAny.get(topic.id)!.push(node.id);
				matched = true;
			}
		}
		// If a node didn't lexically match a single subtopic, attach it to the first topic or all topics if only 1.
		if (!matched && chapter.topics.length === 1) {
			assignedAny.get(chapter.topics[0]!.id)!.push(node.id);
		}
	}

	for (const topic of chapter.topics) {
		const matchedIds = assignedAny.get(topic.id) ?? [];
		const toAdd = matchedIds.length > 0 ? matchedIds : chapterNodes.slice(0, 8).map((n) => n.id);
		const set = new Set(topic.linkedNodeIds);
		for (const id of toAdd) set.add(id);
		topic.linkedNodeIds = [...set];
	}
}

export async function extractChapterToGraph(
	syllabusId: string,
	chapterId: string,
	nlm: NotebookLmClientApi = notebookLmClient,
): Promise<{ syllabus: ComputedSyllabusView; importedNodes: number; importedChains: number; filePath: string }> {
	const record = stores.syllabusStore.get(syllabusId);
	if (!record) throw new Error(`Syllabus "${syllabusId}" not found`);
	const chapter = record.chapters.find((c) => c.id === chapterId);
	if (!chapter) throw new Error(`Chapter "${chapterId}" not found`);

	// Mark extracting immediately
	chapter.extractStatus = "extracting";
	chapter.extractError = undefined;
	record.updatedAt = new Date().toISOString();
	stores.syllabusStore.save(record);

	try {
		const prompt = buildChapterExtractionPrompt(record, chapter);
		const queryRes = await nlm.queryNotebook(record.notebookId, prompt);
		const markdownBody = queryRes.answer.trim();
		if (!markdownBody) {
			throw new Error("NotebookLM 返回了空笔记内容");
		}

		const header = `# ${record.title} — ${chapter.title}\n\n> 来源：NotebookLM（${record.notebookId}）${chapter.sourceRef ? ` · ${chapter.sourceRef}` : ""}\n\n`;
		const fullMarkdown = `${header}${markdownBody}\n`;

		const relPath = buildChapterNotesRelativePath(record.title, chapter.index, chapter.title);
		const filename = relPath.split("/").at(-1) ?? `chapter_${chapter.index}.md`;
		stores.syllabusStore.saveChapterNotes(record.id, filename, fullMarkdown);

		// Feed directly into LearnHarness's native graph extraction pipeline
		sourceDirectory.registerImport(relPath);
		const stats = await extraction.importNotes({ filePath: relPath, text: fullMarkdown });
		emit("sources-changed", {});

		// Locate the NotesSource minted by importNotes and collect its graph nodes
		const sources = stores.graphStore.readSources();
		const mintedSource = sources.find((s) => s.filePath === relPath);
		const allNodes = stores.graphStore.readNodes();
		const chapterNodes = mintedSource
			? allNodes.filter((n) => n.provenance.some((p) => p.chatId === mintedSource.id))
			: [];

		// Re-read fresh record before saving final state in case of concurrent edits
		const latest = stores.syllabusStore.get(syllabusId) ?? record;
		const latestChap = latest.chapters.find((c) => c.id === chapterId) ?? chapter;
		latestChap.extractStatus = "imported";
		latestChap.extractError = undefined;
		latestChap.importedFilePath = relPath;
		latestChap.importedSourceId = mintedSource?.id;
		latestChap.importedAt = new Date().toISOString();
		latestChap.notesMarkdown = fullMarkdown;

		distributeChapterNodesToTopics(latestChap, chapterNodes);

		latest.updatedAt = new Date().toISOString();
		stores.syllabusStore.save(latest);

		return {
			syllabus: computeSyllabusCoverage(latest, allNodes, listChats()),
			importedNodes: stats.nodes,
			importedChains: stats.chains ?? 0,
			filePath: relPath,
		};
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		const latest = stores.syllabusStore.get(syllabusId);
		const latestChap = latest?.chapters.find((c) => c.id === chapterId);
		if (latest && latestChap) {
			latestChap.extractStatus = "error";
			latestChap.extractError = message;
			latest.updatedAt = new Date().toISOString();
			stores.syllabusStore.save(latest);
		}
		throw err;
	}
}

export function startBatchExtractRemaining(
	syllabusId: string,
	nlm: NotebookLmClientApi = notebookLmClient,
): BatchExtractionState {
	const existing = batchRegistry().get(syllabusId);
	if (existing?.state.running) {
		return existing.state;
	}
	const record = stores.syllabusStore.get(syllabusId);
	if (!record) throw new Error(`Syllabus "${syllabusId}" not found`);

	const pending = record.chapters.filter((c) => c.extractStatus !== "imported");
	const state: BatchExtractionState = {
		syllabusId,
		running: pending.length > 0,
		total: pending.length,
		completed: 0,
		failed: 0,
		startedAt: new Date().toISOString(),
		...(pending.length === 0 ? { finishedAt: new Date().toISOString() } : {}),
		errors: [],
	};
	const controller = new AbortController();
	batchRegistry().set(syllabusId, { state, controller });

	if (pending.length > 0) {
		void (async () => {
			for (const chap of pending) {
				if (controller.signal.aborted) break;
				state.currentChapterId = chap.id;
				state.currentChapterTitle = chap.title;
				try {
					await extractChapterToGraph(syllabusId, chap.id, nlm);
					state.completed += 1;
				} catch (err) {
					state.failed += 1;
					state.errors.push({
						chapterId: chap.id,
						chapterTitle: chap.title,
						error: err instanceof Error ? err.message : String(err),
					});
				}
			}
			state.running = false;
			state.currentChapterId = undefined;
			state.currentChapterTitle = undefined;
			state.finishedAt = new Date().toISOString();
		})();
	}

	return state;
}

// ─── On-Demand Cheap-Model Smart Alignment ──────────────────────────────────

export async function alignSyllabusWithGraph(
	syllabusId: string,
): Promise<{ syllabus: ComputedSyllabusView; matchedTopics: number; addedNodeLinks: number; addedChatLinks: number }> {
	const record = stores.syllabusStore.get(syllabusId);
	if (!record) throw new Error(`Syllabus "${syllabusId}" not found`);

	const nodes = stores.graphStore.readNodes();
	const chats = listChats();
	if (nodes.length === 0 && chats.length === 0) {
		record.lastAlignedAt = new Date().toISOString();
		record.updatedAt = record.lastAlignedAt;
		stores.syllabusStore.save(record);
		return {
			syllabus: computeSyllabusCoverage(record, nodes, chats),
			matchedTopics: 0,
			addedNodeLinks: 0,
			addedChatLinks: 0,
		};
	}

	const topicCatalog = record.chapters.flatMap((c) =>
		c.topics.map((t) => ({
			topicId: t.id,
			chapter: c.title,
			title: t.title,
			keyPoints: t.keyPoints.slice(0, 5),
		})),
	);

	// Cap prompt payload to avoid context blowups on huge graphs
	const nodeCatalog = nodes.slice(0, 250).map((n) => ({
		id: n.id,
		name: n.name,
		statement: n.statement.slice(0, 180),
	}));
	const chatCatalog = chats.slice(0, 100).map((c) => ({
		id: c.id,
		title: c.title,
		kind: c.kind === "practice" ? "practice" : "teach",
	}));

	const systemPrompt =
		"You align textbook syllabus topics against existing knowledge-graph propositions and learning sessions. " +
		"Only link items that genuinely cover or belong to that topic. Return strict JSON only.";

	const userPrompt = `请将现有的知识图谱节点（nodes）和学习会话（chats）语义对齐到教辅考纲知识点（topics）。
只保留高置信度的对应关系，宁缺毋滥。

请严格只输出如下 JSON：
{
  "matches": [
    {
      "topicId": "ch_1_t_1",
      "nodeIds": ["n_xxx"],
      "teachChatIds": ["chat_xxx"],
      "practiceChatIds": ["chat_yyy"]
    }
  ]
}

--- 考纲知识点 (topics) ---
${JSON.stringify(topicCatalog)}

--- 知识图谱节点 (nodes) ---
${JSON.stringify(nodeCatalog)}

--- 已有学习会话 (chats) ---
${JSON.stringify(chatCatalog)}`;

	const responseText = await completeWithCheapModel(systemPrompt, userPrompt);
	const parsed = extractJsonFromText(responseText);
	const rawMatches =
		parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).matches)
			? ((parsed as Record<string, unknown>).matches as unknown[])
			: [];

	const validNodeIds = new Set(nodes.map((n) => n.id));
	const teachChatIdsSet = new Set(chats.filter((c) => c.kind !== "practice").map((c) => c.id));
	const practiceChatIdsSet = new Set(chats.filter((c) => c.kind === "practice").map((c) => c.id));

	const topicById = new Map<string, SyllabusTopic>();
	for (const chap of record.chapters) {
		for (const t of chap.topics) topicById.set(t.id, t);
	}

	let matchedTopics = 0;
	let addedNodeLinks = 0;
	let addedChatLinks = 0;

	for (const item of rawMatches) {
		if (!item || typeof item !== "object" || Array.isArray(item)) continue;
		const m = item as Record<string, unknown>;
		const topic = typeof m.topicId === "string" ? topicById.get(m.topicId) : undefined;
		if (!topic) continue;

		let touched = false;
		if (Array.isArray(m.nodeIds)) {
			const set = new Set(topic.linkedNodeIds);
			for (const id of m.nodeIds) {
				if (typeof id === "string" && validNodeIds.has(id) && !set.has(id)) {
					set.add(id);
					addedNodeLinks += 1;
					touched = true;
				}
			}
			topic.linkedNodeIds = [...set];
		}
		if (Array.isArray(m.teachChatIds)) {
			const set = new Set(topic.linkedTeachChatIds);
			for (const id of m.teachChatIds) {
				if (typeof id === "string" && teachChatIdsSet.has(id) && !set.has(id)) {
					set.add(id);
					addedChatLinks += 1;
					touched = true;
				}
			}
			topic.linkedTeachChatIds = [...set];
		}
		if (Array.isArray(m.practiceChatIds)) {
			const set = new Set(topic.linkedPracticeChatIds);
			for (const id of m.practiceChatIds) {
				if (typeof id === "string" && practiceChatIdsSet.has(id) && !set.has(id)) {
					set.add(id);
					addedChatLinks += 1;
					touched = true;
				}
			}
			topic.linkedPracticeChatIds = [...set];
		}
		if (touched) matchedTopics += 1;
	}

	const now = new Date().toISOString();
	record.lastAlignedAt = now;
	record.updatedAt = now;
	stores.syllabusStore.save(record);

	return {
		syllabus: computeSyllabusCoverage(record, nodes, chats),
		matchedTopics,
		addedNodeLinks,
		addedChatLinks,
	};
}

// ─── Manual Topic Update ────────────────────────────────────────────────────

export function updateSyllabusTopic(
	syllabusId: string,
	topicId: string,
	patch: { manualStatus?: TopicCoverageStatus | null; title?: string; description?: string },
): ComputedSyllabusView | null {
	const record = stores.syllabusStore.get(syllabusId);
	if (!record) return null;
	let found: SyllabusTopic | undefined;
	for (const chap of record.chapters) {
		found = chap.topics.find((t) => t.id === topicId);
		if (found) break;
	}
	if (!found) return null;

	if (patch.manualStatus === null) {
		delete found.manualStatus;
	} else if (patch.manualStatus !== undefined) {
		found.manualStatus = patch.manualStatus;
	}
	if (typeof patch.title === "string" && patch.title.trim()) {
		found.title = patch.title.trim();
	}
	if (typeof patch.description === "string") {
		found.description = patch.description.trim();
	}
	record.updatedAt = new Date().toISOString();
	stores.syllabusStore.save(record);
	return computeSyllabusCoverage(record, stores.graphStore.readNodes(), listChats());
}

// ─── One-Click Launch Teach / Practice Session ──────────────────────────────

function buildOpeningPrompt(
	syllabus: SyllabusRecord,
	chapter: SyllabusChapter,
	topic: SyllabusTopic,
	mode: "teach" | "practice",
): string {
	const lines: string[] = [
		mode === "teach"
			? `我想系统学习教辅《${syllabus.title}》中的这个知识点：**${topic.title}**`
			: `请围绕教辅《${syllabus.title}》中的这个知识点为我出题练习：**${topic.title}**`,
		`- 所属章节：${chapter.title}${topic.sourceRef ? `（${topic.sourceRef}）` : chapter.sourceRef ? `（${chapter.sourceRef}）` : ""}`,
	];
	if (topic.description) lines.push(`- 考点说明：${topic.description}`);
	if (topic.prerequisites.length > 0) lines.push(`- 前置知识：${topic.prerequisites.join("、")}`);
	if (topic.keyPoints.length > 0) lines.push(`- 核心要点：${topic.keyPoints.join("；")}`);
	if (topic.commonMistakes.length > 0) lines.push(`- 易错提醒：${topic.commonMistakes.join("；")}`);
	lines.push(
		mode === "teach"
			? "请先探测我当前对前置知识和本考点的理解，再按教辅的逻辑一步步带我学透。如需核对教辅原文定义、推导或例题，可直接调用 `query_notebooklm` 查询。"
			: "请紧扣教辅要求，由浅入深出题检验我对本考点的真实运用和易错点规避能力。如需参考教辅原题或变式题，可直接调用 `query_notebooklm` 查询。",
	);
	return lines.join("\n");
}

export async function startTopicSession(
	syllabusId: string,
	topicId: string,
	mode: "teach" | "practice",
): Promise<{ chatId: string; title: string; turnStarted: boolean; turnError?: string }> {
	const record = stores.syllabusStore.get(syllabusId);
	if (!record) throw new Error(`Syllabus "${syllabusId}" not found`);

	let targetChapter: SyllabusChapter | undefined;
	let targetTopic: SyllabusTopic | undefined;
	for (const chap of record.chapters) {
		const hit = chap.topics.find((t) => t.id === topicId);
		if (hit) {
			targetChapter = chap;
			targetTopic = hit;
			break;
		}
	}
	if (!targetChapter || !targetTopic) throw new Error(`Topic "${topicId}" not found`);

	const sessionTitle = titleFromPrompt(
		mode === "practice"
			? `练习：${targetTopic.title}（${record.title}）`
			: `${targetTopic.title}（${record.title}）`,
	);
	const chat = createChat(sessionTitle, mode === "practice" ? "practice" : undefined);

	// Stamp Strong model slot onto the new session (mirrors POST /api/chats)
	const strong = stores.settingsStore.readSettings()?.models?.strong;
	if (strong?.model) {
		stores.chatStore.saveSettings(chat.id, {
			model: { provider: strong.model.provider, id: strong.model.id },
			thinkingLevel: strong.thinkingLevel,
		});
	}

	// Attach linked graph nodes + reasoning chains if already imported into the knowledge graph
	const allNodes = stores.graphStore.readNodes();
	const byId = new Map(allNodes.map((n) => [n.id, n]));
	const pickedNodes = targetTopic.linkedNodeIds
		.map((id) => byId.get(id))
		.filter((n): n is NonNullable<typeof n> => n !== undefined)
		.slice(0, 32);

	if (pickedNodes.length > 0) {
		const picks: GraphContextPick[] = pickedNodes.map((n) => ({
			id: n.id,
			name: n.name,
			statement: n.statement,
		}));
		const chainLines = chainsForSelection(pickedNodes, stores.graphStore.readChains()).map((c) =>
			formatChainLine(c, Object.fromEntries(byId)),
		);
		stores.chatStore.saveMessages(chat.id, [newGraphContextMessage(picks, chainLines)]);
	}

	// Persist session link BEFORE firing the opening turn so the agent sees syllabus binding immediately
	if (mode === "practice") {
		targetTopic.linkedPracticeChatIds = [...new Set([...targetTopic.linkedPracticeChatIds, chat.id])];
	} else {
		targetTopic.linkedTeachChatIds = [...new Set([...targetTopic.linkedTeachChatIds, chat.id])];
	}
	record.updatedAt = new Date().toISOString();
	stores.syllabusStore.save(record);

	// Auto-send opening prompt so the session starts streaming immediately
	const openingPrompt = buildOpeningPrompt(record, targetChapter, targetTopic, mode);
	const turnRes = await handleChatInput(chat.id, { type: "text", text: openingPrompt });
	if (!turnRes.ok) {
		const body = (await turnRes.json().catch(() => ({}))) as { error?: string };
		return {
			chatId: chat.id,
			title: chat.title,
			turnStarted: false,
			turnError: body.error || `HTTP ${turnRes.status}`,
		};
	}

	return {
		chatId: chat.id,
		title: chat.title,
		turnStarted: true,
	};
}
