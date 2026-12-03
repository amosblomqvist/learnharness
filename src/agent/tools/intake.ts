import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { LhMessage } from "../../core/native-messages.ts";
import { hasUnresolvedQuestion } from "../../core/native-messages.ts";
import { askUserQuestionTool, questionAttachmentContext } from "../tools.ts";
import { withQuestionAttachments, type QuestionAttachmentContext } from "./question-attachments.ts";
import { readTool } from "./read.ts";
import { lsTool } from "./ls.ts";
import { findTool } from "./find.ts";
import { grepTool } from "./grep.ts";
import { jobTools, type JobToolContext } from "./jobs.ts";
import { proberGraphTools, type GraphToolContext } from "./graph.ts";
import { healToolRecord } from "./heal.ts";
import { memoryCommitTool, memoryReadTool, sessionProject, type MemoryWriteContext } from "./memory.ts";

/**
 * THE INTAKE TOOLS (personal memory): the intake agent's whole registry.
 * It reads what the learner pointed it at (the read-only file set, PDFs),
 * what earlier sessions covered (the map readers, behind the same settings
 * gate as the prober's), interviews with ask_user_question, and writes the
 * result with memory_commit. No quizzing, plan, or lesson tools: an intake
 * session is not a lesson. Memory is read and written in the intake
 * session's own project (its record's, read per call): the shared Profile
 * and that project's topics.
 */
export interface IntakeToolContext {
	chatId: string;
	chatStore: { getChat(id: string): { messages: LhMessage[]; projectId?: string } | null };
	/** The memory writer. The registry fixes its actor to "intake" and its
	 *  project to the session's. */
	memory: Omit<MemoryWriteContext, "actor" | "chatId" | "refuse" | "projectId">;
	/** The pdf job (keyless). Absent (tests) = absent from the registry. */
	jobs?: JobToolContext;
	/** The map readers, when the graph-tools gate is open. */
	graph?: GraphToolContext;
	/** Question attachments (snapshots onto this session). Absent (tests) = unresolved. */
	attachments?: Pick<QuestionAttachmentContext, "chatId" | "chatStore" | "jobStore" | "cropFigure">;
}

export function intakeTools(ctx: IntakeToolContext): Record<string, AgentTool<any>> {
	const jobs = ctx.jobs ? jobTools(ctx.jobs) : null;
	const writer: MemoryWriteContext = {
		...ctx.memory,
		actor: "intake",
		chatId: ctx.chatId,
		projectId: sessionProject(ctx.chatStore, ctx.chatId),
		// The learner confirms the draft through a question; a commit that
		// raced an open one would write what they have not yet answered.
		refuse: () => {
			const record = ctx.chatStore.getChat(ctx.chatId);
			return record && hasUnresolvedQuestion(record.messages)
				? "A question is still open. Wait for the learner's answer before writing to memory."
				: null;
		},
	};
	return healToolRecord({
		ask_user_question: ctx.attachments ? withQuestionAttachments(askUserQuestionTool, questionAttachmentContext(ctx.attachments)) : askUserQuestionTool,
		read: readTool,
		ls: lsTool,
		find: findTool,
		grep: grepTool,
		...(jobs ? { pdf: jobs.pdf! } : {}),
		...(ctx.graph ? proberGraphTools(ctx.graph) : {}),
		memory_read: memoryReadTool(writer, { ids: true }),
		memory_commit: memoryCommitTool(writer),
	});
}
