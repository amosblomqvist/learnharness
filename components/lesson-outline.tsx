"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { ArrowLeftIcon, ArrowRightIcon, CheckIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { BrailleSpinner } from "@/components/braille-spinner";
import { OverlayScrollArea } from "@/components/overlay-scroll";
import { Hint } from "@/components/ui/hint";
import type { LessonPart, OutlineEntry, PartKind } from "@/components/lesson-parts";
import { cn } from "@/lib/utils";

/**
 * The lesson outline and page chrome (lesson pages, 2026-12-02): the list of
 * parts (docked as a rail on wide windows, a popover from the title bar on
 * narrow ones), the heading at the top of each page, and the links to the
 * pages before and after it at the bottom.
 */

const KIND_NAME: Record<Exclude<PartKind, "step">, string> = {
	start: "Getting started",
	plan: "Plan",
	teach: "Teaching",
};

/** The outline row's text for a part or step. */
export function entryName(entry: { kind: PartKind | "upcoming"; title?: string }): string {
	if (entry.kind === "step" || entry.kind === "upcoming") return entry.title ?? "Step";
	return KIND_NAME[entry.kind];
}

/** The small label above a page's title: "Step 3 of 6", "Plan", … */
export function partLabel(part: LessonPart, totalSteps: number): string {
	if (part.kind === "step") return part.number && totalSteps ? `Step ${part.number} of ${totalSteps}` : "Step";
	return KIND_NAME[part.kind];
}

/** A page's title: the step's name, or the lesson's for the other parts. */
export function partTitle(part: LessonPart, lessonTitle: string, totalSteps: number): string {
	if (part.kind === "step") return part.title ?? "Step";
	if (part.kind === "plan" && totalSteps > 0) return `${totalSteps} step${totalSteps === 1 ? "" : "s"} to the goal`;
	if (part.kind === "plan") return "Making a plan";
	return lessonTitle;
}

/** The list itself: shared by the rail and the title-bar popover. */
export function LessonOutlineList({
	entries,
	selected,
	onSelect,
	working,
}: {
	entries: readonly OutlineEntry[];
	/** Index (into the parts) of the page on screen. */
	selected: number;
	onSelect: (index: number) => void;
	/** A teacher turn is running: the live part shows the spinner. */
	working: boolean;
}) {
	// A step that turns done while the list is on screen draws its check in.
	const seen = useRef<Map<string, OutlineEntry["state"]> | null>(null);
	const fresh = new Set<string>();
	if (seen.current) {
		for (const entry of entries) if (entry.state === "done" && seen.current.get(entry.key) === "live") fresh.add(entry.key);
	}
	useEffect(() => {
		seen.current = new Map(entries.map((e) => [e.key, e.state]));
	});

	return (
		<ol data-testid="lesson-outline" className="flex flex-col gap-px">
			{entries.map((entry) => {
				const isSelected = entry.index === selected;
				const content = (
					<>
						<span
							aria-hidden
							className="jlt-outline-marker absolute bottom-1.5 left-0 top-1.5 w-0.5 origin-center rounded-full bg-foreground"
							style={{ transform: isSelected ? "scaleY(1)" : "scaleY(0)", opacity: isSelected ? 1 : 0 }}
						/>
						<span className="w-4 shrink-0 text-right font-mono text-[11px] tabular-nums">{entry.number ?? ""}</span>
						<span className="line-clamp-2 min-w-0 flex-1">{entryName(entry)}</span>
						{entry.state === "done" && (
							<CheckIcon aria-label="Done" className={cn("size-3.5 shrink-0 self-center text-jlt-mute", fresh.has(entry.key) && "jlt-check-new")} />
						)}
						{entry.state === "live" && working && <BrailleSpinner label="Teacher is writing" className="h-2.5 self-center text-jlt-mute" />}
					</>
				);
				const rowClass = "relative flex w-full items-baseline gap-2.5 rounded-sm py-1.5 pl-2.5 pr-2 text-left font-ui text-[13px] leading-snug";
				return (
					<li key={entry.key} data-state={entry.state} data-selected={isSelected || undefined}>
						{entry.index === null ? (
							<div aria-disabled className={cn(rowClass, "text-jlt-faint")}>{content}</div>
						) : (
							<button
								type="button"
								aria-current={isSelected ? "page" : undefined}
								onClick={() => onSelect(entry.index!)}
								className={cn(
									rowClass,
									"transition-colors duration-100",
									isSelected ? "bg-jlt-active text-foreground" : "text-jlt-body hover:bg-jlt-hover hover:text-foreground",
									!isSelected && entry.state === "live" && "text-foreground",
								)}
							>
								{content}
							</button>
						)}
					</li>
				);
			})}
		</ol>
	);
}

/** The docked outline on wide windows: a full-height column at the right. */
export function LessonRail({ children }: { children: ReactNode }) {
	return (
		<aside aria-label="Lesson outline" data-testid="lesson-rail" className="jlt-slide-in flex w-60 shrink-0 flex-col border-l border-border bg-background">
			<div className="px-4 pb-1 pt-4 font-ui text-xs text-jlt-faint">In this lesson</div>
			<OverlayScrollArea className="px-2 pb-4">
				{children}
			</OverlayScrollArea>
		</aside>
	);
}

/** The top of a page: "Step 3 of 6" over the step's name, with quiet
 *  previous/next arrows at the right. */
export function PartHeading({
	label,
	title,
	onPrevious,
	onNext,
}: {
	label: string;
	title: string;
	onPrevious?: () => void;
	onNext?: () => void;
}) {
	const arrow = "flex size-7 items-center justify-center rounded-sm text-jlt-mute transition-[color,background-color,transform] duration-100 hover:bg-jlt-hover hover:text-foreground enabled:active:scale-[0.94] disabled:opacity-30";
	return (
		<header data-testid="part-heading" className="jlt-part-heading mb-2 flex items-start gap-3 pt-2">
			<div className="min-w-0 flex-1">
				<div className="font-mono text-[11px] uppercase tracking-wider text-jlt-faint">{label}</div>
				<h2 className="mt-1 text-balance font-ui text-[26px] font-normal leading-tight tracking-[-0.015em] text-foreground">{title}</h2>
			</div>
			{(onPrevious || onNext) && (
				<div className="flex shrink-0 gap-0.5 pt-0.5">
					<Hint label="Previous part" action="previous-part" side="bottom">
						<button type="button" aria-label="Previous part" disabled={!onPrevious} onClick={onPrevious} className={arrow}>
							<ChevronLeftIcon className="size-4" />
						</button>
					</Hint>
					<Hint label="Next part" action="next-part" side="bottom">
						<button type="button" aria-label="Next part" disabled={!onNext} onClick={onNext} className={arrow}>
							<ChevronRightIcon className="size-4" />
						</button>
					</Hint>
				</div>
			)}
		</header>
	);
}

/** The end of a page that isn't the live one: big links to the pages either
 *  side, and a way back to where the lesson is when that isn't next. */
export function PartPager({
	previous,
	next,
	live,
	onSelect,
}: {
	previous: { index: number; label: string; name: string } | null;
	next: { index: number; label: string; name: string } | null;
	/** The live part, when it isn't `next`. */
	live: { index: number; label: string } | null;
	onSelect: (index: number) => void;
}) {
	const card = "group flex min-w-0 flex-1 flex-col gap-1 rounded-md border border-border px-4 py-3 font-ui transition-[background-color,border-color,transform] duration-150 hover:border-jlt-faint hover:bg-jlt-hover active:scale-[0.99]";
	return (
		<nav aria-label="Lesson pages" data-testid="part-pager" className="mt-6 flex flex-col gap-3">
			<div className="flex flex-col gap-2 sm:flex-row">
				{previous ? (
					<button type="button" onClick={() => onSelect(previous.index)} className={cn(card, "items-start text-left")}>
						<span className="flex items-center gap-1.5 text-xs text-jlt-faint">
							<ArrowLeftIcon className="size-3 transition-transform duration-150 group-hover:-translate-x-0.5" />
							{previous.label}
						</span>
						<span className="line-clamp-2 text-sm text-jlt-body group-hover:text-foreground">{previous.name}</span>
					</button>
				) : <span className="hidden flex-1 sm:block" />}
				{next && (
					<button type="button" onClick={() => onSelect(next.index)} className={cn(card, "items-end text-right")}>
						<span className="flex items-center gap-1.5 text-xs text-jlt-faint">
							{next.label}
							<ArrowRightIcon className="size-3 transition-transform duration-150 group-hover:translate-x-0.5" />
						</span>
						<span className="line-clamp-2 text-sm text-foreground">{next.name}</span>
					</button>
				)}
			</div>
			{live && (
				<button
					type="button"
					onClick={() => onSelect(live.index)}
					className="self-center rounded-sm px-2 py-1 font-ui text-xs text-jlt-mute transition-colors duration-100 hover:bg-jlt-hover hover:text-foreground"
				>
					Back to where you are: {live.label} →
				</button>
			)}
		</nav>
	);
}
