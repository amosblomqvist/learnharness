"use client";

import { TranscriptChevron, transcriptDisclosureTriggerClass } from "@/components/transcript-entry";
import { blurAfterPointerClick } from "@/components/focus-hygiene";
import { useDisclosure } from "@/components/disclosure-store";
import { cn } from "@/lib/utils";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { ComponentProps } from "react";
import { SubmittedImages } from "./submitted-images";
import { PathText } from "@/components/file-path-chip";
import type { TranscriptEntry } from "./transcript-flow";

/** What the learner wrote in a saved thinking channel, or "" when that is nothing.
 *  Built-in answers are saved tool details nobody validated, so check the type. */
export function writtenThinking(saved: unknown): string {
	return typeof saved === "string" && saved.trim() ? saved : "";
}

/** Saved before the question was opened, so this is a learner entry in its
 * own right. The transcript places it before the card and owns both seams. */
export function readingThinkingEntry(key: TranscriptEntry["key"], saved: unknown, images?: readonly Readonly<ImageContent>[]): TranscriptEntry | null {
	const text = writtenThinking(saved);
	if (!text && !images?.length) return null;
	return {
		key: `reading:${key}`, kind: "learner",
		node: <ThinkingBlock testId="reading-thinking-block" text={text} images={images} />,
	};
}

/** Shared authorship rail; each learner passage owns its label and semantics. */
function LearnerRail({ className, ...props }: ComponentProps<"div">) {
	return <div {...props} className={cn("w-full border-l-[calc(3ch-14px)] border-muted-foreground/30 py-1 pl-[14px] pr-4 font-ui text-xs", className)} />;
}

/** The recorded answer is not a thinking disclosure. It stays readable even
 * when the learner collapses all thinking rows. */
export function LearnerAnswer({ text, images, plain = false, lang, dir }: {
	text?: string;
	images?: readonly Readonly<ImageContent>[];
	/** Exactly the typed text: no file or citation chips. */
	plain?: boolean;
	/** Of the answer, not of the heading. */
	lang?: string;
	dir?: "ltr" | "rtl" | "auto";
}) {
	if (!text && !images?.length) return null;
	return (
		<LearnerRail data-testid="your-answer" className="mt-2">
			<div className="font-medium uppercase tracking-wide text-muted-foreground">Your answer</div>
			{text && <div lang={lang} dir={dir} className="lh-prose mt-1.5 whitespace-pre-wrap text-foreground">{plain ? text : <PathText text={text} />}</div>}
			<SubmittedImages images={images} />
		</LearnerRail>
	);
}

/** The unified user-thinking row (owner round, 2026-10-05): ONE visual
 *  language for every surface where the learner's own thinking renders —
 *  practice thinking traces, the reading channel lifted above the answered
 *  card, the quiz answer's thinking inside its container. It arrives as
 *  a trigger row in the exact register of the agent's reasoning rows
 *  (muted label + chevron + hover affordance); expanding opens the quote
 *  block — rail, 50% opacity, italics. The italics + the half-opacity
 *  text are the inner-voice signature; the rail marks it as learner
 *  material. No shell, no border: document material, full width.
 *
 *  The glance-level law (owner): user thinking = rail + 50% italic;
 *  agent thinking = no rail.
 *
 *  THE DOCUMENT, ALL-IN (owner rounds two+three, 2026-10-07): no chat
 *  sides — user rows are full-width CARD-COLOR BANDS (the band is the
 *  authorship mark against the agent's transparent prose) with the rail
 *  along the left edge. ONE geometry everywhere, in cards and out: the
 *  band padding is a tight 5px (round three: halved — subtle, not tall),
 *  and the left gap MATCHES it, so the rail fills the rest of the 3ch
 *  inset — total inset stays 3ch (the chevron-alignment law with the
 *  agent's flush rows survives). Round five (owner, 2026-10-07): the
 *  rail narrows again (gap 14px, rail calc(3ch-14px) — the wide rail
 *  was distracting); band padding 4px; pr-4 so the expanded text wraps
 *  EARLY. In-card rows (on the card's own background) take NO band —
 *  the accent step read too light (owner verdict); rail only, identical
 *  heights (`inCard`). Every row, in a card or not, starts at the
 *  Appearance "Your thinking" setting; ⌘T (toggle-user-thinking) sets
 *  every row through the disclosure store. */

export function ThinkingBlock({
	label = "YOUR THINKING",
	text,
	images,
	testId,
	dataCommit,
	inCard = false,
	className,
}: {
	label?: string;
	text: string;
	images?: readonly Readonly<ImageContent>[];
	testId?: string;
	/** The practice marker's register flag (commit vs nudge). */
	dataCommit?: boolean;
	/** On the card's own background: no band (the accent read too light). */
	inCard?: boolean;
	className?: string;
}) {
	const [open, setOpen] = useDisclosure("userThinking");
	return (
		/* The rail GROUPS and the rail IS THE MISSING CHARACTER (owner
		   rounds, 2026-10-05): the heading sits INSIDE the rail, and the
		   rail's full width (border + padding) is exactly THREE CHARACTERS of
		   the mono heading font — 'YOUR THINKING' is three chars shorter
		   than 'AGENT'S THINKING', so with the user row offset by the rail
		   and the agent row flush, the chevrons line up vertically. Three
		   (not one, owner round 5): the wider gap reads better than the
		   cramped single-char rail. The heading
		   register is the card eyebrows' small mono caps (text-xs = the
		   11px rung). */
		<LearnerRail
			data-testid={testId}
			data-commit={dataCommit === undefined ? undefined : dataCommit ? "true" : "false"}
			className={cn("lh-card-enter", inCard ? "my-2" : "bg-card", className)}
		>
			<button
				type="button"
				data-testid={testId ? `${testId}-trigger` : undefined}
				onClick={(e) => {
					setOpen((v) => !v);
					blurAfterPointerClick(e);
				}}
				aria-expanded={open}
				className={cn(transcriptDisclosureTriggerClass, "font-medium uppercase tracking-wide")}
			>
				{label}
				<TranscriptChevron />
			</button>
			{open && (
				<div>{text && <span className="lh-prose mt-1.5 block whitespace-pre-wrap text-[15px] italic text-foreground/50"><PathText text={text} /></span>}<SubmittedImages images={images} /></div>
			)}
		</LearnerRail>
	);
}
