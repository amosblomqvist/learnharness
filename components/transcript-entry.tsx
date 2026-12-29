"use client";

import type { ComponentProps, ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Shimmer } from "./ai-elements/shimmer";
import { BrailleSpinner } from "./braille-spinner";
import { blurAfterPointerClick } from "./focus-hygiene";
import { Separator } from "./ui/separator";

const lineClass = "flex w-full items-center gap-2 font-ui text-xs";

/** The learner's quote rail and surface color in both transcript and outline. */
export const transcriptLearnerSurfaceClass = "border-l-[calc(3ch-14px)] border-muted-foreground/30 bg-card";

/** Buttons and native summaries share the look, not each other's behavior. */
export const transcriptDisclosureTriggerClass = `${lineClass} cursor-pointer text-left text-(--lh-transcript-heading) transition-colors hover:text-foreground focus-visible:text-foreground`;

export function TranscriptSummary({ className, onClick, ...props }: ComponentProps<"summary">) {
	return <summary
		{...props}
		data-transcript-summary=""
		className={cn(transcriptDisclosureTriggerClass, "list-none [&::-webkit-details-marker]:hidden", className)}
		onClick={event => {
			onClick?.(event);
			blurAfterPointerClick(event);
		}}
	/>;
}

/** Native details and controlled buttons each provide their own open state. */
export function TranscriptChevron({ className }: { className?: string }) {
	return <ChevronRightIcon aria-hidden="true" className={cn("lh-transcript-chevron size-3.5 shrink-0 motion-safe:transition-transform", className)} />;
}

export function TranscriptNote({ align = "left", children, className, testId }: {
	align?: "left" | "center";
	children: ReactNode;
	className?: string;
	testId?: string;
}) {
	return <div data-testid={testId} className={cn(lineClass, align === "center" ? "justify-center py-1 text-(--lh-transcript-quiet)" : "text-muted-foreground", className)}>{children}</div>;
}

/** The same animated label fits a transcript notice or a thinking disclosure. */
export function TranscriptWorkingLabel({ label, text = `${label.toUpperCase()}…` }: { label: string; text?: string }) {
	return <>
		<BrailleSpinner label={label} />
		<Shimmer as="span" duration={1}>{text}</Shimmer>
	</>;
}

export function TranscriptWorkingNote({ label, text }: { label: string; text?: string }) {
	return <TranscriptNote className="font-medium tracking-wide"><TranscriptWorkingLabel label={label} text={text} /></TranscriptNote>;
}

/** Plain and named rules consume the same entire seam, including whitespace. */
function TranscriptDivider({ children, testId }: { children: ReactNode; testId: string }) {
	return <div data-testid={testId} className="lh-transcript-divider flex w-full flex-none items-center gap-3">{children}</div>;
}

export function TranscriptRule() {
	return <TranscriptDivider testId="transcript-prose-rule"><Separator /></TranscriptDivider>;
}

export function TranscriptCut({ children, testId }: { children: ReactNode; testId: string }) {
	return <TranscriptDivider testId={testId}>
		<span className="h-0 flex-1 border-t-2 border-dotted border-border/50" aria-hidden />
		<span className="rounded-full border border-border/80 px-2.5 py-0.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">{children}</span>
		<span className="h-0 flex-1 border-t-2 border-dotted border-border/50" aria-hidden />
	</TranscriptDivider>;
}
