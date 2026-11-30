"use client";

import { useCallback, useRef, useState } from "react";
import { usePopoverDismiss } from "@/components/popover-dismiss";
import { useActivity, type ActivityFeed } from "@/components/activity-dock";
import { workLabel, type WorkKind } from "@/components/work-label";

type RunningWork = { id: string; label: string };

/** Everything running right now, newest first, as plain-language lines. */
export function runningWork(feed: ActivityFeed): RunningWork[] {
	const jobs = feed.jobs
		.filter((j) => j.status === "running")
		.map((j) => ({ id: j.id, label: workLabel({ kind: j.kind as WorkKind, title: j.kind === "plugin" ? j.title : undefined }) }));
	const plugins = (feed.pluginWorkers ?? []).map((w) => ({ id: w.id, label: workLabel({ kind: "plugin", title: w.title }) }));
	const extractions = feed.extractions.map((e) => ({ id: e.id, label: workLabel({ kind: "extraction" }) }));
	return [...jobs, ...plugins, ...extractions];
}

/** The status bar's left slot: one line while background work runs, nothing
 *  when idle. Clicking it lists everything running. */
export function BackgroundWorkLine({ feed: feedProp }: { feed?: ActivityFeed }) {
	const live = useActivity();
	const work = runningWork(feedProp ?? live.feed);
	const [open, setOpen] = useState(false);
	const rootRef = useRef<HTMLSpanElement>(null);
	const listRef = useRef<HTMLSpanElement>(null);
	const close = useCallback(() => setOpen(false), []);
	usePopoverDismiss(rootRef, open && work.length > 0, close, { layerRootRef: listRef });
	if (work.length === 0) return null;
	const first = work[0]!;
	return (
		<span ref={rootRef} className="relative mr-auto">
			<button
				type="button"
				data-testid="background-work-line"
				onClick={() => setOpen((v) => !v)}
				className="font-ui text-jlt-body transition-colors hover:text-foreground"
			>
				{first.label}
				{work.length > 1 && <span className="text-jlt-faint">{` and ${work.length - 1} more`}</span>}
			</button>
			{open && (
				<span
					ref={listRef}
					role="list"
					className="lh-pop-up absolute bottom-full left-0 origin-bottom-left mb-2 flex w-64 flex-col gap-0.5 rounded-lg border bg-card p-1.5"
				>
					{work.map((w) => (
						<span role="listitem" key={w.id} className="rounded-sm px-2 py-1 font-ui text-xs text-jlt-strong">
							{w.label}
						</span>
					))}
				</span>
			)}
		</span>
	);
}
