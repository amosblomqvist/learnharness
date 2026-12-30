"use client";

import { Button } from "@/components/ui/button";
import { TranscriptChevron, TranscriptSummary } from "@/components/transcript-entry";
import { cn } from "@/lib/utils";
import type { MermaidErrorComponentProps } from "streamdown";
import { useT } from "@/components/i18n";

/**
 * Fallback for mermaid diagrams that fail to parse — wired via Streamdown's
 * `mermaid.errorComponent`. Replaces the default light-themed red box with a
 * card matching the app: the error, the source in a details block (so a
 * broken diagram doesn't flood the transcript), and a retry.
 */
export const MermaidError = ({
	chart,
	error,
	retry,
	className,
	displayOnly = false,
}: MermaidErrorComponentProps & { className?: string; displayOnly?: boolean }) => {
	const t = useT();
	return (
	<div
		className={cn(
			"my-4 rounded-xl border border-destructive/40 bg-destructive/5 p-4",
			className,
		)}
		data-streamdown="mermaid-error"
	>
		<p className="text-sm font-medium text-destructive">
			{t("citationsMarkdown.diagramFailedToRender")}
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
				{t("citationsMarkdown.showDiagramSource")} <TranscriptChevron />
			</TranscriptSummary>
			<pre className="mt-2 overflow-x-auto rounded-lg bg-muted p-3 font-mono text-xs text-foreground">
				{chart}
			</pre>
		</details>}
		{!displayOnly && <Button className="mt-3" onClick={retry} size="sm" variant="outline">
			{t("citationsMarkdown.retryButton")}
		</Button>}
	</div>
	);
};
