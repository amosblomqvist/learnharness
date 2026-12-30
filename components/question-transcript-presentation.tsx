"use client";

import type { Ref } from "react";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { useDisclosure } from "@/components/disclosure-store";
import { blurAfterPointerClick } from "@/components/focus-hygiene";
import { useT } from "@/components/i18n";
import { TranscriptChevron, transcriptDisclosureTriggerClass } from "@/components/transcript-entry";
import { cn } from "@/lib/utils";

export const QUESTION_TRANSCRIPT_CARD = "rounded-xl border bg-card text-card-foreground";
export const QUESTION_NEUTRAL_STATUS_COLOR = "var(--muted-foreground)";

/** The posed content stays readable as Markdown, regardless of the outcome. */
export function QuestionTranscriptPrompt({ question, details, questionRef, detailsRef }: {
	question: string;
	details?: string;
	questionRef?: Ref<HTMLDivElement>;
	detailsRef?: Ref<HTMLDivElement>;
}) {
	return <>
		<div ref={questionRef} dir="auto" className="mb-3 font-medium">
			<ToolContentResponse>{question}</ToolContentResponse>
		</div>
		{details && <div ref={detailsRef} dir="auto" className="mb-3 text-sm text-muted-foreground">
			<ToolContentResponse>{details}</ToolContentResponse>
		</div>}
	</>;
}

/** Why and Answer share the same presentation and disclosure setting. */
export function QuestionDisclosure({ label, text }: { label: "Why" | "Answer"; text: string }) {
	const t = useT();
	const [open, setOpen] = useDisclosure("why");
	const why = label === "Why";
	const toggle = open
		? t(why ? "practiceCards.hideWhy" : "practiceCards.hideAnswer")
		: t(why ? "practiceCards.whyToggle" : "practiceCards.answerToggle");
	return (
		<div className="mt-2" data-testid={why ? "tucked-explanation" : "tucked-answer"}>
			<button
				type="button"
				aria-expanded={open}
				onClick={event => {
					setOpen(v => !v);
					blurAfterPointerClick(event);
				}}
				className={cn(transcriptDisclosureTriggerClass, "w-fit font-medium")}
			>
				{toggle}
				<TranscriptChevron />
			</button>
			{open && (
				<div dir="auto" className="mt-1.5 rounded-lg bg-muted py-2 text-sm text-foreground/50">
					<span className="font-medium text-muted-foreground">{t(why ? "practiceCards.whyPrefix" : "practiceCards.answerPrefix")}</span>
					{/* Keep the first paragraph next to its label; later paragraphs remain separate. */}
					<ToolContentResponse className="inline [&>p:first-child]:inline [&>p:first-child]:m-0">{text}</ToolContentResponse>
				</div>
			)}
		</div>
	);
}
