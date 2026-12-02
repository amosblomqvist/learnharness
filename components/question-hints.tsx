"use client";

import { ToolContentResponse } from "@/components/ai-elements/message";
import { BrailleSpinner } from "@/components/braille-spinner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { QuestionAssistEntry } from "@/src/core";

/** After this many hints the list scrolls instead of growing the card. */
export const HINT_LIST_SCROLL_AFTER = 3;

/** What the hint was aimed at, as one quoted line: the passage he
 *  highlighted (in quotation marks) or the words he wrote in the box. */
function hintAbout(entry: QuestionAssistEntry): string | null {
	if (entry.focus?.text) return `“${entry.focus.text}”`;
	if (entry.request) return entry.request;
	return null;
}

/**
 * The hints used on the open question, inside the card between the question
 * and "Your thinking". Entries are the saved ones; a request in flight shows
 * a row of its own and a failed one shows its error, with Retry (the same
 * request again) when the failure is worth retrying. Renders nothing when
 * there is nothing to say.
 */
export function QuestionHints({ hints, pending, error, onRetry }: {
	hints: readonly QuestionAssistEntry[];
	pending: boolean;
	error: string | null;
	/** Re-send the failed request; absent = no Retry (e.g. the error names a fix). */
	onRetry?: () => void;
}) {
	if (hints.length === 0 && !pending && !error) return null;
	const scrolls = hints.length > HINT_LIST_SCROLL_AFTER;
	return (
		<div data-testid="question-hints" className="border-t border-border/60 px-4 py-2">
			{hints.length > 0 && (
				<ol
					data-testid="question-hints-list"
					data-scrolls={scrolls ? "" : undefined}
					className={cn("flex flex-col gap-2", scrolls && "max-h-44 overflow-y-auto")}
				>
					{hints.map((entry, index) => {
						const about = hintAbout(entry);
						return (
							<li key={entry.id} data-testid="question-hint" className="text-sm">
								<div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Hint {index + 1}</div>
								{about && <div data-testid="question-hint-about" className="line-clamp-2 border-l-2 border-border pl-2 text-xs italic text-muted-foreground">{about}</div>}
								<ToolContentResponse>{entry.hint ?? ""}</ToolContentResponse>
							</li>
						);
					})}
				</ol>
			)}
			{pending && (
				<div role="status" data-testid="question-hint-pending" className="flex items-center gap-2 pt-1 text-xs text-muted-foreground">
					<BrailleSpinner label="Getting a hint" />
					Getting a hint…
				</div>
			)}
			{error && !pending && (
				<div className="flex items-center gap-2 pt-1">
					<p role="alert" data-testid="question-hint-error" className="text-xs text-destructive">{error}</p>
					{onRetry && <Button type="button" variant="ghost" size="xs" data-testid="question-hint-retry" onClick={onRetry}>Retry</Button>}
				</div>
			)}
		</div>
	);
}
