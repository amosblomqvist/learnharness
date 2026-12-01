"use client";

import { BookUserIcon } from "lucide-react";

/**
 * Home's invitation to a memory intake: shown above the composer while the
 * learner has no memory yet. Start switches the composer to Intake mode
 * (the learner still writes and sends the opening message themselves);
 * Not now dismisses it for good. Settings → Memory can always start one.
 */
export function MemoryInvite({ onStart, onDismiss }: { onStart: () => void; onDismiss: () => void }) {
	return (
		<div
			data-testid="memory-invite"
			className="pointer-events-auto mb-2 flex items-center gap-3 rounded-xl border border-border bg-card px-3 py-2 shadow-sm"
		>
			<BookUserIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
			<p className="min-w-0 flex-1 font-ui text-xs text-muted-foreground">
				<span className="text-foreground">Start with an intake.</span>{" "}
				A few questions about you, so every lesson begins from what you already know.
			</p>
			<button
				type="button"
				data-testid="memory-invite-start"
				onClick={onStart}
				className="shrink-0 cursor-pointer rounded-sm border border-border bg-background px-3 py-1 font-ui text-xs text-foreground transition-colors hover:border-muted-foreground/50 hover:bg-accent"
			>
				Start
			</button>
			<button
				type="button"
				data-testid="memory-invite-dismiss"
				onClick={onDismiss}
				className="shrink-0 cursor-pointer font-ui text-xs text-muted-foreground transition-colors hover:text-foreground"
			>
				Not now
			</button>
		</div>
	);
}
