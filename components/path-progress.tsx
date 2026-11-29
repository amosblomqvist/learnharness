"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CheckIcon } from "lucide-react";
import { derivePlanStatuses } from "@/src/core";
import { latestTree, type PopupMessage } from "@/components/plan-block";
import { planSteps } from "@/components/plan-steps";
import { cn } from "@/lib/utils";

/** The lesson's path in the title bar: a thin segmented bar and "4/9";
 *  clicking opens the numbered list of steps. Renders nothing before the
 *  teacher has made a plan. */
export function PathProgress({ messages }: { messages: readonly PopupMessage[] }) {
	const tree = useMemo(() => latestTree(messages), [messages]);
	const steps = useMemo(() => (tree ? planSteps(tree, derivePlanStatuses(tree, messages as Parameters<typeof derivePlanStatuses>[1])) : []), [tree, messages]);
	const [open, setOpen] = useState(false);
	const rootRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!open) return;
		const onDown = (e: PointerEvent) => {
			if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
		};
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.stopPropagation();
				setOpen(false);
			}
		};
		document.addEventListener("pointerdown", onDown);
		document.addEventListener("keydown", onKey, true);
		return () => {
			document.removeEventListener("pointerdown", onDown);
			document.removeEventListener("keydown", onKey, true);
		};
	}, [open]);

	if (steps.length === 0) return null;
	const currentIndex = steps.find((s) => s.status === "current")?.index ?? 0;

	return (
		<div ref={rootRef} className="relative shrink-0">
			<button
				type="button"
				data-testid="path-progress"
				aria-expanded={open}
				aria-label={`Step ${currentIndex} of ${steps.length}. Show the path`}
				onClick={() => setOpen((v) => !v)}
				className={cn(
					"flex items-center gap-2.5 rounded-sm px-2 py-1 transition-colors duration-100 hover:bg-jlt-hover",
					open && "bg-jlt-hover",
				)}
			>
				<span className="flex w-40 gap-[3px]" aria-hidden>
					{steps.map((s) => (
						<span
							key={s.id}
							className={cn(
								"h-0.5 flex-1",
								s.status === "current" ? "bg-foreground" : s.status === "visited" ? "bg-jlt-mute" : "bg-jlt-track",
							)}
						/>
					))}
				</span>
				<span className="font-mono text-xs text-jlt-mute">{`${currentIndex}/${steps.length}`}</span>
			</button>
			{open && (
				<div
					role="list"
					data-testid="path-list"
					className="lh-pop absolute right-0 top-full z-50 mt-1.5 w-80 origin-top-right rounded-lg border bg-card p-1.5"
				>
					<div className="px-2 pb-1.5 pt-1 text-xs text-jlt-faint">Path to goal</div>
					{steps.map((s) => (
						<div
							role="listitem"
							key={s.id}
							data-status={s.status}
							className={cn(
								"flex items-baseline gap-2.5 rounded-sm px-2 py-1.5 text-sm",
								s.status === "current" ? "bg-jlt-active text-foreground" : s.status === "visited" ? "text-jlt-body" : "text-jlt-faint",
							)}
						>
							<span className="w-4 shrink-0 text-right font-mono text-[11px]">{s.index}</span>
							<span className="min-w-0 flex-1">{s.title}</span>
							{s.status === "visited" && <CheckIcon aria-label="Done" className="size-3.5 shrink-0 self-center text-jlt-mute" />}
						</div>
					))}
				</div>
			)}
		</div>
	);
}
