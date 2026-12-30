"use client";

import { ToolContentResponse } from "@/components/ai-elements/message";
import { AnsweredOptionRow, ANSWERED_OPTION_LIST } from "@/components/question-option-presentation";
import { QUESTION_NEUTRAL_STATUS_COLOR, QUESTION_TRANSCRIPT_CARD, QuestionDisclosure, QuestionTranscriptPrompt } from "@/components/question-transcript-presentation";
import { TranscriptChevron, TranscriptSummary } from "@/components/transcript-entry";
import { StatusBadge } from "@/components/ui/status-badge";
import { questionCardLabel } from "@/components/question-dock";
import { useT, translateEn, type Translate } from "@/components/i18n";
import {
	displayedOptionLetter, normalizeOptions, parseAskInput, parseExplainInput, parseQuizInput, questionDisplayOptions,
	type QuestionAnswerData,
} from "@/src/core";

type DismissedOption = { label: string; description?: string; letter?: string };

/** A dismissal records the posed question, not a selection or a verdict. */
export function DismissedQuestionCard({ label, question, details, options, explanation, translate = translateEn }: {
	label: string;
	question?: string;
	details?: string;
	options?: readonly DismissedOption[];
	explanation?: string;
	translate?: Translate;
}) {
	return (
		<details data-testid="dismissed-question-card" className={QUESTION_TRANSCRIPT_CARD}>
			<TranscriptSummary className="group/dismissed px-4 py-3">
				<span className="font-medium uppercase tracking-wide">{label}</span>
				<StatusBadge text={translate("practiceCards.outcomeDismissed")} color={QUESTION_NEUTRAL_STATUS_COLOR} />
				<TranscriptChevron className="ml-auto motion-safe:transition-[color,rotate] group-hover/dismissed:text-foreground group-focus-visible/dismissed:text-foreground" />
			</TranscriptSummary>
			<div className="px-4 pb-4 [&>*:last-child]:mb-0">
				<QuestionTranscriptPrompt question={typeof question === "string" && question.trim() ? question : translate("practiceCards.questionTextUnavailable")} details={details} />
				{!!options?.length && <div className={ANSWERED_OPTION_LIST}>
					{options.map(({ label, description, letter }, i) => <AnsweredOptionRow key={i} selected={false} letter={letter}>
						<ToolContentResponse>{label}</ToolContentResponse>
						{description && <ToolContentResponse className="lh-prose block text-xs text-muted-foreground">{description}</ToolContentResponse>}
					</AnsweredOptionRow>)}
				</div>}
				{explanation && <QuestionDisclosure label="Why" text={explanation} />}
			</div>
		</details>
	);
}

/** Most dismissal records hold only the prompt. Read the rest from the same
 * validated call as the dock, including its order when the original seed is
 * available. A legacy unreadable call falls back to the saved display text. */
export function DismissedNativeQuestionCard({ answer, input, toolCallId, toolName }: {
	answer: QuestionAnswerData; input?: unknown; toolCallId?: string; toolName?: string;
}) {
	const t = useT();
	const quiz = answer.kind === "quiz" ? parseQuizInput(input) : undefined;
	const ask = answer.kind === "ask" ? parseAskInput(input) : undefined;
	const explain = answer.kind === "explain" ? parseExplainInput(input) : undefined;
	const source = quiz ?? ask ?? explain;
	const rawOptions = (quiz ?? ask)?.options;
	const displayed = toolCallId
		? questionDisplayOptions(rawOptions, answer.kind, (quiz ?? ask)?.multiSelect === true, toolCallId)
		: { options: normalizeOptions(rawOptions), optionOrder: undefined };
	const options = displayed.options.length > 0
		? displayed.options.map(({ label, description }, i) => ({ label, description, letter: displayedOptionLetter(displayed.optionOrder, i + 1) }))
		: answer.options?.map(({ label, index }) => ({ label, letter: displayedOptionLetter(answer.optionOrder, index) }));
	return <DismissedQuestionCard
		label={questionCardLabel(answer.tool ?? toolName, answer.kind, answer.questionType ?? quiz?.type ?? explain?.type, t)}
		question={source?.question ?? answer.questionText}
		details={source?.details}
		options={options}
		explanation={quiz?.explanation ?? answer.explanation}
		translate={t}
	/>;
}
