/**
 * Native agent tool `query_notebooklm` — gives prober, teacher, and practice
 * agents live, cited access to the learner's synced NotebookLM textbooks.
 *
 * Pure dependency injection (no server imports inside src/agent/) so it obeys
 * LearnHarness's layer boundary and stays trivially unit-testable.
 */

import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import type { SyllabusChapter, SyllabusRecord, SyllabusTopic } from "../../core/syllabus.ts";

export interface NotebookLmToolContext {
	/** Bound syllabus/topic if this session was launched from the Syllabus view. */
	bound?: {
		syllabus: SyllabusRecord;
		chapter: SyllabusChapter;
		topic: SyllabusTopic;
		mode: "teach" | "practice";
	} | null;
	/** Available synced syllabi for fallback resolution when notebookId is omitted. */
	listSyllabi: () => Array<{ id: string; title: string; notebookId: string }>;
	/** Query function wired by the server layer. */
	queryNotebook: (
		notebookId: string,
		query: string,
		options?: { sourceIds?: string[] },
	) => Promise<{ answer: string }>;
}

export const queryNotebookLmSchema = Type.Object({
	query: Type.String({
		description:
			"Focused question for the textbook/study guide in NotebookLM (e.g. verbatim definition, theorem derivation, worked example, or common mistakes).",
	}),
	notebookId: Type.Optional(
		Type.String({
			description:
				"Optional NotebookLM notebook ID. Omit when this session is already bound to a textbook syllabus or when only one textbook is synced.",
		}),
	),
	sourceIds: Type.Optional(
		Type.Array(Type.String(), {
			description: "Optional subset of source IDs inside the notebook to scope the query.",
		}),
	),
});

export function buildSyllabusAgentInstructions(bound: NonNullable<NotebookLmToolContext["bound"]>): string {
	const { syllabus, chapter, topic, mode } = bound;
	const parts: string[] = [
		`## 绑定教辅考纲上下文`,
		`- 教辅名称：${syllabus.title}（NotebookLM ID: \`${syllabus.notebookId}\`）`,
		`- 章节：${chapter.title}${chapter.sourceRef ? `（${chapter.sourceRef}）` : ""}`,
		`- 当前目标考点：${topic.title}${topic.sourceRef ? `（${topic.sourceRef}）` : ""}`,
	];
	if (topic.description) parts.push(`- 考点说明：${topic.description}`);
	if (topic.prerequisites.length > 0) parts.push(`- 前置知识：${topic.prerequisites.join("、")}`);
	if (topic.keyPoints.length > 0) parts.push(`- 核心要点：${topic.keyPoints.join("；")}`);
	if (topic.commonMistakes.length > 0) parts.push(`- 常见易错点：${topic.commonMistakes.join("；")}`);
	parts.push(
		mode === "practice"
			? `你可以调用 \`query_notebooklm\` 工具（无需传 \`notebookId\`，会自动命中本教辅）检索该考点的教辅原题、典型例题与易错陷阱，用于设计高质量练习题。`
			: `你可以调用 \`query_notebooklm\` 工具（无需传 \`notebookId\`，会自动命中本教辅）实时核对教辅原文定义、推导步骤、符号约定与例题，确保讲解完全贴合教材体系。`,
	);
	return parts.join("\n");
}

export function createNotebookLmTool(ctx: NotebookLmToolContext): AgentTool<typeof queryNotebookLmSchema> {
	return {
		name: "query_notebooklm",
		label: "query_notebooklm",
		description:
			"Query the learner's synced NotebookLM textbook/study-guide sources for verbatim definitions, theorem proofs, worked examples, exercises, or page references. " +
			"Omit `notebookId` to automatically query the textbook bound to this session.",
		parameters: queryNotebookLmSchema,
		execute: serverExecute("query_notebooklm", queryNotebookLmSchema, async (input) => {
			const query = input.query.trim();
			if (!query) {
				throw new Error("query must be a non-empty question");
			}
			const available = ctx.listSyllabi();
			let notebookId = input.notebookId?.trim() || ctx.bound?.syllabus.notebookId || "";
			if (!notebookId && available.length === 1) {
				notebookId = available[0]!.notebookId;
			}
			if (!notebookId) {
				if (available.length === 0) {
					return "当前还没有同步任何 NotebookLM 教辅考纲，请先在「教辅考纲」页面同步笔记本。";
				}
				const list = available.map((s) => `- ${s.title}: notebookId="${s.notebookId}"`).join("\n");
				return `请指定 notebookId 参数。当前已同步的教辅笔记本：\n${list}`;
			}

			const res = await ctx.queryNotebook(notebookId, query, {
				sourceIds: input.sourceIds?.length ? input.sourceIds : undefined,
			});
			const answer = res.answer.trim();
			return answer || "NotebookLM 未返回相关内容。";
		}),
	};
}
