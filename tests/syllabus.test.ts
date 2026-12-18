import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	buildChapterNotesRelativePath,
	computeSyllabusCoverage,
	extractJsonFromText,
	parseSyllabusOutlinePayload,
	resolveSettings,
	sanitizeUserSettings,
	type GraphNode,
	type SyllabusRecord,
} from "../src/core/index.ts";
import { createSyllabusStore } from "../src/store/syllabi.ts";
import { parseNotebookListText } from "../src/server/notebooklm-client.ts";
import { parseNotebookLmSettingsBody } from "../src/server/settings-body.ts";
import { buildSyllabusAgentInstructions, createNotebookLmTool } from "../src/agent/tools/notebooklm.ts";

function makeNode(id: string, chatId: string, name = `Node ${id}`): GraphNode {
	return {
		id,
		name,
		statement: `Statement for ${id}`,
		aliases: [],
		createdAt: "2026-12-17T00:00:00.000Z",
		provenance: [{ chatId, messageId: chatId.startsWith("src_") ? "" : "m1" }],
	};
}

function makeSyllabus(): SyllabusRecord {
	return {
		version: 1,
		id: "syl_test_1",
		title: "高一数学1 - 教辅",
		notebookId: "nb-123",
		sources: [{ id: "src-a", title: "gaoyi_math_1.pdf" }],
		createdAt: "2026-12-17T00:00:00.000Z",
		updatedAt: "2026-12-17T00:00:00.000Z",
		chapters: [
			{
				id: "ch_1",
				index: 1,
				title: "第一章 集合与常用逻辑用语",
				summary: "集合的定义、关系与运算",
				extractStatus: "idle",
				topics: [
					{
						id: "ch_1_t_1",
						title: "集合的概念",
						description: "元素与集合的属于关系",
						prerequisites: [],
						keyPoints: ["确定性", "互异性", "无序性"],
						commonMistakes: ["忽略互异性"],
						sourceRef: "P1-P5",
						linkedNodeIds: [],
						linkedTeachChatIds: [],
						linkedPracticeChatIds: [],
					},
					{
						id: "ch_1_t_2",
						title: "集合间的基本关系",
						description: "子集与真子集",
						prerequisites: ["集合的概念"],
						keyPoints: ["空集是任何集合的子集"],
						commonMistakes: ["讨论子集时漏掉空集"],
						linkedNodeIds: ["n_notes_1"],
						linkedTeachChatIds: [],
						linkedPracticeChatIds: [],
					},
					{
						id: "ch_1_t_3",
						title: "集合的基本运算",
						description: "并集、交集与补集",
						prerequisites: ["集合间的基本关系"],
						keyPoints: ["德摩根律"],
						commonMistakes: ["端点开闭区间错误"],
						linkedNodeIds: ["n_teach_1"],
						linkedTeachChatIds: ["chat_teach_1"],
						linkedPracticeChatIds: [],
					},
					{
						id: "ch_1_t_4",
						title: "充分条件与必要条件",
						description: "逻辑推出关系",
						prerequisites: [],
						keyPoints: ["小范围推大范围"],
						commonMistakes: ["颠倒充分与必要"],
						linkedNodeIds: [],
						linkedTeachChatIds: ["chat_teach_1"],
						linkedPracticeChatIds: ["chat_practice_1"],
					},
				],
			},
		],
	};
}

describe("syllabus coverage computation", () => {
	it("computes four-tier coverage and respects manual overrides", () => {
		const syllabus = makeSyllabus();
		const nodes: GraphNode[] = [
			makeNode("n_notes_1", "src_abc123", "子集定义"),
			makeNode("n_teach_1", "chat_teach_1", "德摩根律"),
		];
		const chats = [
			{ id: "chat_teach_1", title: "集合运算课", kind: "teach" as const, updatedAt: "2026-12-17T01:00:00.000Z" },
			{ id: "chat_practice_1", title: "充分必要条件刷题", kind: "practice" as const, updatedAt: "2026-12-17T02:00:00.000Z" },
		];

		const view = computeSyllabusCoverage(syllabus, nodes, chats);
		const topics = view.chapters[0]!.topics;
		assert.equal(topics[0]!.effectiveStatus, "uncovered");
		assert.equal(topics[1]!.effectiveStatus, "imported");
		assert.equal(topics[2]!.effectiveStatus, "taught");
		assert.equal(topics[3]!.effectiveStatus, "practiced");

		assert.deepEqual(
			{
				total: view.stats.total,
				uncovered: view.stats.uncovered,
				imported: view.stats.imported,
				taught: view.stats.taught,
				practiced: view.stats.practiced,
				importedPercent: view.stats.importedPercent,
				learnedPercent: view.stats.learnedPercent,
				practicedPercent: view.stats.practicedPercent,
			},
			{
				total: 4,
				uncovered: 1,
				imported: 1,
				taught: 1,
				practiced: 1,
				importedPercent: 75,
				learnedPercent: 50,
				practicedPercent: 25,
			},
		);

		// Manual override wins over autoStatus
		syllabus.chapters[0]!.topics[0]!.manualStatus = "taught";
		const overridden = computeSyllabusCoverage(syllabus, nodes, chats);
		assert.equal(overridden.chapters[0]!.topics[0]!.autoStatus, "uncovered");
		assert.equal(overridden.chapters[0]!.topics[0]!.effectiveStatus, "taught");
		assert.equal(overridden.stats.learnedCount, 3);
	});
});

describe("outline JSON extraction and normalization", () => {
	it("parses fenced JSON wrapped in prose", () => {
		const text = `好的，这是整理好的教辅考纲：\n\`\`\`json\n{"title":"高一数学","chapters":[{"title":"第1章 集合","summary":"基础","topics":[{"title":"集合概念","keyPoints":["互异性"],"pageRef":"P1-P3"},"子集关系"]}]}\n\`\`\`\n希望有帮助。`;
		const extracted = extractJsonFromText(text);
		const parsed = parseSyllabusOutlinePayload(extracted);
		assert.ok(parsed);
		assert.equal(parsed.title, "高一数学");
		assert.equal(parsed.chapters.length, 1);
		assert.equal(parsed.chapters[0]!.topics.length, 2);
		assert.equal(parsed.chapters[0]!.topics[0]!.sourceRef, "P1-P3");
		assert.equal(parsed.chapters[0]!.topics[1]!.title, "子集关系");
	});

	it("builds safe relative paths for LearnHarness notes import", () => {
		const rel = buildChapterNotesRelativePath("高一数学1: 必修/第一册", 2, "一元二次函数?与不等式");
		assert.ok(rel.endsWith(".md"));
		assert.equal(rel.split("/").length, 2);
		assert.ok(!/[\\:*?"<>|]/.test(rel));
	});
});

describe("NotebookLM list parser and settings", () => {
	it("parses notebooklm-mcp-server markdown list output", () => {
		const raw = `Found 2 notebooks:\n\n- **** | no sources\n  ID: c6bf73de-02d7-45a4-9f86-f4c52778b50e\n- **高一数学1 - 教辅** | 1 sources\n  ID: 41d6bd1d-2eec-4c13-8576-2c6ce4b4d115`;
		const list = parseNotebookListText(raw);
		assert.equal(list.length, 2);
		assert.equal(list[0]!.title, "Untitled notebook");
		assert.equal(list[0]!.sourceCount, 0);
		assert.equal(list[1]!.title, "高一数学1 - 教辅");
		assert.equal(list[1]!.sourceCount, 1);
	});

	it("sanitizes, validates, and resolves notebooklm settings", () => {
		const resolvedDefault = resolveSettings(null);
		assert.equal(resolvedDefault.notebooklm.enabled, true);
		assert.equal(resolvedDefault.notebooklm.command, "notebooklm-mcp-server");
		assert.deepEqual(resolvedDefault.notebooklm.args, ["start"]);
		assert.equal(resolvedDefault.notebooklm.agentToolEnabled, true);

		const parsedOk = parseNotebookLmSettingsBody({
			enabled: true,
			command: "npx",
			args: ["-y", "notebooklm-mcp-server", "start"],
			agentToolEnabled: false,
		});
		assert.equal(parsedOk.ok, true);
		if (parsedOk.ok) {
			const sanitized = sanitizeUserSettings({ version: 1, notebooklm: parsedOk.settings });
			assert.ok(sanitized?.notebooklm);
			assert.equal(sanitized.notebooklm.command, "npx");
			assert.equal(sanitized.notebooklm.agentToolEnabled, false);
		}

		const parsedBad = parseNotebookLmSettingsBody({ args: "not-an-array" });
		assert.equal(parsedBad.ok, false);
	});
});

describe("SyllabusStore persistence", () => {
	it("saves, lists, queries by chatId, writes notes, and deletes atomically", () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-syllabus-test-"));
		try {
			const store = createSyllabusStore(path.join(tmp, "syllabi"), path.join(tmp, "syllabi", "notes"));
			const rec = makeSyllabus();
			store.save(rec);

			assert.equal(store.list().length, 1);
			assert.equal(store.get(rec.id)?.title, rec.title);
			assert.equal(store.findByNotebookId("nb-123")?.id, rec.id);

			const teachMatch = store.findByChatId("chat_teach_1");
			assert.ok(teachMatch);
			assert.equal(teachMatch.mode, "teach");
			assert.equal(teachMatch.topic.id, "ch_1_t_3");

			const practiceMatch = store.findByChatId("chat_practice_1");
			assert.ok(practiceMatch);
			assert.equal(practiceMatch.mode, "practice");
			assert.equal(practiceMatch.topic.id, "ch_1_t_4");

			const noteFile = store.saveChapterNotes(rec.id, "01_ch1.md", "# Chapter 1\n");
			assert.equal(fs.readFileSync(noteFile, "utf-8"), "# Chapter 1\n");

			assert.equal(store.delete(rec.id), true);
			assert.equal(store.get(rec.id), null);
			assert.equal(fs.existsSync(noteFile), false);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});
});

describe("query_notebooklm agent tool", () => {
	it("auto-targets bound syllabus notebookId and formats agent instructions", async () => {
		const syllabus = makeSyllabus();
		const bound = {
			syllabus,
			chapter: syllabus.chapters[0]!,
			topic: syllabus.chapters[0]!.topics[0]!,
			mode: "teach" as const,
		};
		const instructions = buildSyllabusAgentInstructions(bound);
		assert.ok(instructions.includes("高一数学1 - 教辅"));
		assert.ok(instructions.includes("query_notebooklm"));

		let captured: { notebookId: string; query: string } | null = null;
		const tool = createNotebookLmTool({
			bound,
			listSyllabi: () => [{ id: syllabus.id, title: syllabus.title, notebookId: syllabus.notebookId }],
			queryNotebook: async (notebookId, query) => {
				captured = { notebookId, query };
				return { answer: "集合元素的三性：确定性、互异性、无序性。" };
			},
		});

		const res = await tool.execute("tc_1", { query: "集合元素的三个性质是什么？" });
		assert.deepEqual(captured, { notebookId: "nb-123", query: "集合元素的三个性质是什么？" });
		assert.ok(res.content[0]?.type === "text" && res.content[0].text.includes("互异性"));
	});
});
