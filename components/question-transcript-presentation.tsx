"use client";

import type { ReactNode, Ref } from "react";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { useDisclosure } from "@/components/disclosure-store";
import { blurAfterPointerClick } from "@/components/focus-hygiene";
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
		<div ref={questionRef} className="mb-3 font-medium">
			<ToolContentResponse>{question}</ToolContentResponse>
		</div>
		{details && <div ref={detailsRef} className="mb-3 text-sm text-muted-foreground">
			<ToolContentResponse>{details}</ToolContentResponse>
		</div>}
	</>;
}

/** Keeps the first paragraph next to its label; later paragraphs remain separate. */
export const DISCLOSURE_TEXT = "inline [&>p:first-child]:inline [&>p:first-child]:m-0";
export function DisclosureLabel({ children }: { children: string }) {
	return <span className="font-medium text-muted-foreground">{`${children}: `}</span>;
}

/** Why and Answer share the same presentation and disclosure setting. */
export function QuestionDisclosure({ label, text }: { label: "Why" | "Answer"; text: string }) {
	return <QuestionDisclosureFrame label={label}>
		<DisclosureLabel>{label}</DisclosureLabel>
		<ToolContentResponse className={DISCLOSURE_TEXT}>{text}</ToolContentResponse>
	</QuestionDisclosureFrame>;
}

export function QuestionDisclosureFrame({ label, children }: { label: "Why" | "Answer"; children: ReactNode }) {
	const [open, setOpen] = useDisclosure("why");
	return (
		<div className="mt-2" data-testid={label === "Why" ? "tucked-explanation" : "tucked-answer"}>
			<button
				type="button"
				aria-expanded={open}
				onClick={event => {
					setOpen(v => !v);
					blurAfterPointerClick(event);
				}}
				className={cn(transcriptDisclosureTriggerClass, "w-fit font-medium")}
			>
				{open ? `Hide ${label.toLowerCase()}` : label}
				<TranscriptChevron />
			</button>
			{open && (
				<div className="mt-1.5 rounded-lg bg-muted py-2 text-sm text-foreground/50">
					{children}
				</div>
			)}
		</div>
	);
}
