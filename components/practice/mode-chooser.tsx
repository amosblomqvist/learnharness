"use client";

import type { PracticeSet } from "@/src/core";

export type WorkMode = "app" | "paper";

const card = "flex flex-1 flex-col gap-2 rounded-md border border-border bg-jlt-sunk px-5 py-5 text-left transition-colors hover:border-jlt-faint hover:bg-jlt-hover disabled:pointer-events-none disabled:opacity-60";

/** How to take a new set: answer it here or work on the PDF. Asked on every visit until it is handed in. */
export function ModeChooser({ set, onPick }: { set: PracticeSet; onPick: (mode: WorkMode) => void }) {
	const timed = set.kind === "exam" && !!set.config.timeLimitMin;
	const count = `${set.problems.length} ${set.problems.length === 1 ? "problem" : "problems"}`;
	return (
		<div data-testid="mode-chooser" className="min-w-0 flex-1 overflow-auto">
			<div className="mx-auto flex w-full max-w-[40rem] flex-col items-center px-8 py-16">
				<p className="font-prose text-[22px] text-foreground">{set.title}</p>
				<p className="mt-1 font-ui text-[13px] text-jlt-mute">{timed ? `${count} · ${set.config.timeLimitMin} minutes` : count}</p>
				<h2 className="mt-10 mb-4 font-ui text-[15px] font-medium text-foreground">How do you want to take it?</h2>
				<div className="flex w-full gap-3">
					<button type="button" data-testid="mode-app" className={card} onClick={() => onPick("app")}>
						<span className="font-ui text-[15px] font-medium text-foreground">Take it in the app</span>
						<span className="font-ui text-[13px] leading-5 text-jlt-mute">Answer each question here, then grade your answers.</span>
					</button>
					<button type="button" data-testid="mode-paper" className={card} onClick={() => onPick("paper")}>
						<span className="font-ui text-[15px] font-medium text-foreground">Work on paper</span>
						<span className="font-ui text-[13px] leading-5 text-jlt-mute">Download or print the PDF, then upload a PDF or photos of your work.</span>
					</button>
				</div>
				{timed && !set.startedAt && <p className="mt-4 font-ui text-xs text-jlt-mute">The clock starts when you choose.</p>}
			</div>
		</div>
	);
}
