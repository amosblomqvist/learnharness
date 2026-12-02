"use client";

import { ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { moveTargets } from "@/components/move-session";

/**
 * The session context menu's "Move to project" item: it expands in place to
 * the OTHER projects. With no other project there is nothing to list, so no
 * item. Sits above Delete (the destructive action stays last).
 */
export function MoveToProjectItems({ projects, sessionProjectId, expanded, onToggle, onMove, label = "Move to project" }: {
	projects: readonly { id: string; name: string }[];
	sessionProjectId: string;
	expanded: boolean;
	onToggle: () => void;
	onMove: (projectId: string) => void;
	/** The item's text; a batch says how many sessions move. */
	label?: string;
}) {
	const targets = moveTargets(projects, sessionProjectId);
	if (targets.length === 0) return null;
	return (
		<>
			<button
				type="button"
				data-testid="ctx-move"
				aria-expanded={expanded}
				onClick={onToggle}
				className="flex items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
			>
				{label}
				<ChevronRightIcon aria-hidden="true" className={cn("size-3 transition-transform", expanded && "rotate-90")} />
			</button>
			{expanded && (
				<div role="group" aria-label={label} data-testid="ctx-move-list" className="ml-2 flex flex-col gap-0.5 border-l border-border/60 pl-1.5">
					{targets.map((p) => (
						<button
							key={p.id}
							type="button"
							data-testid={`ctx-move-${p.id}`}
							onClick={() => onMove(p.id)}
							className="flex min-w-0 items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
						>
							<span className="min-w-0 truncate">{p.name}</span>
						</button>
					))}
				</div>
			)}
		</>
	);
}
