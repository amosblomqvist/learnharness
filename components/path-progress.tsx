"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePopoverDismiss } from "@/components/popover-dismiss";
import { Hint } from "@/components/ui/hint";
import { LessonOutlineList, entryName } from "@/components/lesson-outline";
import type { OutlineEntry } from "@/components/lesson-parts";
import type { PlanStep } from "@/components/plan-steps";
import { cn } from "@/lib/utils";

/** ⌘⇧O on a narrow window: open (or close) the outline list. */
export const OUTLINE_POPOVER_EVENT = "jlt:outline-popover";

/** The lesson's path in the title bar: a thin segmented bar and "4/9" (or,
 *  before there is a plan, the name of the page on screen). On wide windows
 *  it shows and hides the docked outline; on narrow ones it opens the
 *  outline as a list under it. Renders nothing while the lesson is one
 *  page. */
export function PathProgress({
	steps,
	entries,
	selected,
	onSelect,
	working,
	docked,
	railOpen,
	onToggleRail,
}: {
	steps: readonly PlanStep[];
	entries: readonly OutlineEntry[];
	selected: number;
	onSelect: (index: number) => void;
	working: boolean;
	/** The window is wide enough to dock the outline beside the lesson. */
	docked: boolean;
	railOpen: boolean;
	onToggleRail: () => void;
}) {
	const [open, setOpen] = useState(false);
	const rootRef = useRef<HTMLDivElement>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const close = useCallback(() => setOpen(false), []);
	// A popup layer: Esc and outside clicks close it in the app's layer order.
	usePopoverDismiss(rootRef, open && !docked, close, { layerRootRef: listRef });
	useEffect(() => {
		const toggle = () => setOpen((v) => !v);
		window.addEventListener(OUTLINE_POPOVER_EVENT, toggle);
		return () => window.removeEventListener(OUTLINE_POPOVER_EVENT, toggle);
	}, []);

	const pages = entries.filter((e) => e.index !== null).length;
	if (pages < 2 && steps.length === 0) return null;
	const current = steps.find((s) => s.status === "current")?.index ?? 0;
	const showing = entries.find((e) => e.index === selected);
	const label = docked ? (railOpen ? "Hide the lesson outline" : "Show the lesson outline") : "Show the lesson outline";

	return (
		<div ref={rootRef} className="relative shrink-0">
			<Hint label={label} action="toggle-outline" side="bottom">
				<button
					type="button"
					data-testid="path-progress"
					aria-expanded={docked ? railOpen : open}
					aria-label={steps.length ? `Step ${current} of ${steps.length}. ${label}` : label}
					onClick={() => (docked ? onToggleRail() : setOpen((v) => !v))}
					className={cn(
						"flex items-center gap-2.5 rounded-sm px-2 py-1 transition-[background-color,transform] duration-100 hover:bg-jlt-hover active:scale-[0.97]",
						(docked ? railOpen : open) && "bg-jlt-hover",
					)}
				>
					{steps.length > 0 ? (
						<>
							<span className="flex w-24 gap-[3px] sm:w-40" aria-hidden>
								{steps.map((s) => (
									<span
										key={s.id}
										className={cn(
											"jlt-progress-segment h-0.5 flex-1",
											s.status === "current" ? "bg-foreground" : s.status === "visited" ? "bg-jlt-mute" : "bg-jlt-track",
										)}
									/>
								))}
							</span>
							<span className="font-mono text-xs text-jlt-mute">{`${current}/${steps.length}`}</span>
						</>
					) : (
						<span className="max-w-40 truncate font-ui text-xs text-jlt-mute">{showing ? entryName(showing) : ""}</span>
					)}
				</button>
			</Hint>
			{open && !docked && (
				<div
					ref={listRef}
					data-testid="path-list"
					className="lh-pop absolute right-0 top-full z-50 mt-1.5 max-h-[min(32rem,calc(100dvh-6rem))] w-[min(20rem,calc(100vw-1.5rem))] origin-top-right overflow-y-auto rounded-lg border bg-card p-1.5"
				>
					<div className="px-2 pb-1.5 pt-1 font-ui text-xs text-jlt-faint">In this lesson</div>
					<LessonOutlineList
						entries={entries}
						selected={selected}
						working={working}
						onSelect={(index) => {
							onSelect(index);
							setOpen(false);
						}}
					/>
				</div>
			)}
		</div>
	);
}
