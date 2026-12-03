"use client";

import { useState } from "react";
import { BookUserIcon, ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { ArtifactPartProps, MemoryCommitDetails } from "@/src/core";

/**
 * The memory_commit card: what an intake session just wrote to the
 * learner's memory. Collapsed it says how much changed; expanded it lists
 * every operation, including the ones memory rejected (a size limit, a
 * stale id) so the transcript stays honest about what was and was not
 * saved. The details are OUR execute's output, not model-authored input.
 */
export function MemoryCommitCard({ part }: ArtifactPartProps) {
	const [open, setOpen] = useState(false);
	const details = part.output as MemoryCommitDetails | undefined;
	const results = Array.isArray(details?.results) ? details.results : [];
	const applied = results.filter((result) => result.ok).length;
	const rejected = results.length - applied;

	if (!details) {
		return (
			<div data-testid="memory-commit-card" className="my-3 rounded-xl border bg-card/60 p-3 text-sm text-muted-foreground">
				{part.state === "output-error" ? "The memory update was malformed; the agent retried." : "Saving to memory…"}
			</div>
		);
	}
	if (!details.ok) {
		return (
			<div data-testid="memory-commit-card" className="my-3 rounded-xl border bg-card/60 p-3 text-sm text-muted-foreground">
				Memory was not changed: {details.error}
			</div>
		);
	}
	const summary = results.length === 0
		? "No changes"
		: `${applied} change${applied === 1 ? "" : "s"} saved${rejected > 0 ? ` · ${rejected} rejected` : ""}`;
	return (
		<div data-testid="memory-commit-card" className="my-3 overflow-hidden rounded-xl border bg-card/60">
			<button
				type="button"
				data-testid="memory-commit-toggle"
				aria-expanded={open}
				disabled={results.length === 0}
				onClick={() => setOpen((v) => !v)}
				className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-xs font-medium uppercase tracking-wide text-muted-foreground transition-colors enabled:cursor-pointer enabled:hover:text-foreground"
			>
				<BookUserIcon aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
				<span>Memory updated</span>
				<span className="min-w-0 flex-1 truncate normal-case tracking-normal">{summary}</span>
				{results.length > 0 && (
					<ChevronRightIcon aria-hidden="true" className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
				)}
			</button>
			{open && (
				<ul data-testid="memory-commit-body" className="space-y-1 border-t px-4 py-3 text-xs leading-relaxed text-muted-foreground">
					{results.map((result, index) => (
						<li key={index} className={result.ok ? undefined : "text-error"}>
							{result.ok ? result.summary : `Rejected ${result.op}: ${result.error}`}
						</li>
					))}
				</ul>
			)}
		</div>
	);
}
