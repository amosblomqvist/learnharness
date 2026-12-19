"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { TranscriptChevron, TranscriptSummary } from "@/components/transcript-entry";
import { cn } from "@/lib/utils";
import type { MermaidErrorComponentProps } from "streamdown";

/**
 * Fallback for mermaid diagrams that fail to parse — wired via Streamdown's
 * `mermaid.errorComponent`. Replaces the default light-themed red box with a
 * card matching the app: the error, the source in a details block (so a
 * broken diagram doesn't flood the transcript), and a retry.
 *
 * `edit` (the inline-editor pencil, supplied by MermaidInline only when the
 * chat edit context allows) renders in the panel's top-right corner — a
 * failed diagram is exactly the block a user wants to fix by hand. It needs
 * the `group/md relative` anchoring added below; without `edit` the panel
 * markup is unchanged, and display-only never shows it (or Retry).
 */
export const MermaidError = ({
	chart,
	error,
	retry,
	className,
	displayOnly = false,
	edit,
}: MermaidErrorComponentProps & { className?: string; displayOnly?: boolean; edit?: ReactNode }) => (
	<div
		className={cn(
			"my-4 rounded-xl border border-destructive/40 bg-destructive/5 p-4",
			edit && "group/md relative",
			className,
		)}
		data-streamdown="mermaid-error"
	>
		<p className="text-sm font-medium text-destructive">
			Diagram failed to render
		</p>
		<p className="mt-1 font-mono text-xs break-words text-muted-foreground">
			{error}
		</p>
		{displayOnly ? (
			<pre className="mt-3 overflow-x-auto rounded-lg bg-muted p-3 font-mono text-xs text-foreground">
				{chart}
			</pre>
		) : <details className="mt-3">
			<TranscriptSummary>
				Show diagram source <TranscriptChevron />
			</TranscriptSummary>
			<pre className="mt-2 overflow-x-auto rounded-lg bg-muted p-3 font-mono text-xs text-foreground">
				{chart}
			</pre>
		</details>}
		{!displayOnly && <Button className="mt-3" onClick={retry} size="sm" variant="outline">
			Retry
		</Button>}
		{!displayOnly && edit}
	</div>
);
