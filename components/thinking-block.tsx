"use client";

import { ChevronDownIcon } from "lucide-react";
import { blurAfterPointerClick } from "@/components/focus-hygiene";
import { useDisclosure } from "@/components/disclosure-store";
import { cn } from "@/lib/utils";
import { PathText } from "@/components/file-path-chip";

/** User thinking renders with a rail and 50% italics; agent thinking has no rail. */

export function ThinkingBlock({
	label = "Your thinking",
	text,
	testId,
	inCard = false,
}: {
	label?: string;
	text: string;
	testId?: string;
	/** On the card's own background: no band (the accent read too light). */
	inCard?: boolean;
}) {
	const [open, setOpen] = useDisclosure("userThinking");
	return (
		/* The rail is three characters of the mono heading font wide: "YOUR THINKING" is three shorter than
		   "AGENT'S THINKING", so with the agent row flush the chevrons line up. */
		<div
			data-testid={testId}
			className={cn(
				// pr-4 keeps the text off the band's right edge.
				"lh-card-enter my-2 w-full border-l-[calc(3ch-14px)] border-muted-foreground/30 py-1 pl-[14px] pr-4 font-ui text-xs",
				inCard ? "" : "bg-card",
			)}
		>
			<button
				type="button"
				data-testid={testId ? `${testId}-trigger` : undefined}
				onClick={(e) => {
					setOpen((v) => !v);
					blurAfterPointerClick(e);
				}}
				aria-expanded={open}
				className="flex w-full items-center gap-2 font-medium text-jlt-mute transition-colors hover:text-foreground"
			>
				{label}
				<ChevronDownIcon className={cn("size-4 shrink-0 transition-transform", open ? "rotate-180" : "rotate-0")} />
			</button>
			{open && (
				<div>{text && <span className="lh-prose mt-1.5 block whitespace-pre-wrap text-[15px] italic text-foreground/50"><PathText text={text} /></span>}</div>
			)}
		</div>
	);
}
