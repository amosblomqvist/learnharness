import { projectInstructions } from "./projects.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { modelInstructionsFor } from "../core/model-instructions.ts";
import { withTeachingStyle } from "../core/cram.ts";
import { effectiveQuestionType } from "../core/question-type.ts";
import type { ChatRecord, QuestionType } from "../core/contracts.ts";
import type { LhMessage } from "../core/native-messages.ts";
import type { EffectiveSettings } from "../core/settings-resolution.ts";

/** Assemble project + per-model tutor instructions for a turn. */
export async function resolveForkProjectContext(
	projectId: string | undefined,
	modelInstructions: Readonly<Record<string, string>> | undefined,
	conversation: { provider: string; id: string },
): Promise<string> {
	return [
		await projectInstructions(projectId),
		modelInstructionsFor(modelInstructions, conversation),
	]
		.filter(Boolean)
		.join("\n\n");
}

/** Resolve the fork's cram + live question-type context policy for one turn. */
export function resolveForkTurnQuestionPolicy({
	chatId,
	record,
	agentMessages,
	projectContext,
	effective,
}: {
	chatId: string;
	record: ChatRecord;
	agentMessages: LhMessage[];
	projectContext: string;
	effective: EffectiveSettings;
}) {
	const cramLesson = record.style === "cram";
	const questionType =
		record.kind === "practice"
			? undefined
			: effectiveQuestionType(record.settings?.questionType, cramLesson, effective.agent.tools);
	const styleFor = (type: QuestionType | undefined) =>
		withTeachingStyle(projectContext, { ...record, messages: agentMessages }, effective.general.cramShortProbe, type);
	const liveQuestionType =
		record.kind === "practice"
			? undefined
			: {
					current: () =>
						effectiveQuestionType(
							stores.chatStore.getChat(chatId)?.settings?.questionType,
							cramLesson,
							effectiveSettings().agent.tools,
						),
					projectContextFor: styleFor,
				};
	const proberProjectContext = withTeachingStyle(
		projectContext,
		{ ...record, messages: [] },
		effective.general.cramShortProbe,
	);
	return {
		cram: cramLesson && record.kind !== "practice",
		questionType,
		liveQuestionType,
		projectContext: styleFor(questionType),
		proberProjectContext,
	};
}
