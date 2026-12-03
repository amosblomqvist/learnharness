"use client";

import { useState } from "react";
import { ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { MemorySnapshot } from "@/src/core";

/**
 * The learner-memory card: what this session knew about the learner at
 * birth: the Profile and the topic index (core/memory.ts
 * buildMemorySnapshot). Scaffolding, not a turn: muted and collapsed by
 * default, like the graph-context card. The agent reads the same text from
 * its system prompt; this is the learner's view of it. The snapshot is
 * fixed for the session, so the card can differ from Settings → Memory.
 */
export function MemorySnapshotCard({ snapshot }: { snapshot: MemorySnapshot }) {
	const [open, setOpen] = useState(false);
	// The agent-facing preamble precedes the index; the learner needs only
	// the index itself.
	const start = snapshot.text.indexOf("### Profile");
	const index = start >= 0 ? snapshot.text.slice(start) : snapshot.text;
	return (
		<div data-testid="memory-snapshot-card" className="my-1">
			<button
				type="button"
				data-testid="memory-snapshot-toggle"
				aria-expanded={open}
				onClick={() => setOpen((v) => !v)}
				className="flex w-full cursor-pointer items-center gap-2 rounded-lg border border-dashed border-border/70 px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
			>
				<ChevronRightIcon aria-hidden="true" className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
				<span className="font-medium">Memory</span>
				<span className="min-w-0 flex-1 truncate">as of {snapshot.at.slice(0, 10)}, when this session started</span>
			</button>
			{open && (
				<div
					data-testid="memory-snapshot-body"
					className="mt-1 whitespace-pre-wrap rounded-lg border border-dashed border-border/70 px-4 py-3 text-xs leading-relaxed text-muted-foreground"
				>
					{index}
				</div>
			)}
		</div>
	);
}
