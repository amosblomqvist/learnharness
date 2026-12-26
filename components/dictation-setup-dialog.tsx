"use client";

import { useId } from "react";
import { HostDialog } from "@/components/host-dialog";

/** The centered missing-setup prompt (dictation). The body is the dictation
 * hook's own setup error line, shown unchanged. Both buttons end the
 * prompt; only "Open settings" continues on to the Keys row. Escape and a
 * backdrop click close through the shared layer, which the caller treats as
 * "Not now". */
export function DictationSetupDialog({ error, onClose, onOpenSettings }: {
	error: string;
	onClose: () => void;
	onOpenSettings: () => void;
}) {
	const reasonId = useId();
	const frame = (
		<div
			role="dialog"
			aria-modal="true"
			aria-label="Set up dictation"
			data-testid="dictation-setup-dialog"
			onClick={(e) => e.stopPropagation()}
			className="mx-4 w-full max-w-sm rounded-xl border bg-card p-5 shadow-lg"
		>
			<h2 className="text-sm font-semibold text-card-foreground" data-testid="dictation-setup-heading">
				Set up dictation
			</h2>
			<p id={reasonId} className="mt-1.5 text-xs text-muted-foreground">{error}</p>
			{/* The abort-turn dialog's quiet secondary plus a primary fill —
			    this action is helpful, not destructive. */}
			<div className="mt-4 flex justify-end gap-2">
				<button
					type="button"
					data-testid="dictation-setup-dismiss"
					onClick={onClose}
					className="rounded-sm px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
				>
					Not now
				</button>
				<button
					type="button"
					data-testid="dictation-setup-open"
					onClick={onOpenSettings}
					className="rounded-sm bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90"
				>
					Open settings
				</button>
			</div>
		</div>
	);
	return <HostDialog open frame={frame} aria-label="Set up dictation" aria-describedby={reasonId}
		onClose={() => { onClose(); return "closed"; }}
		backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm" }}>
		{frame.props.children}
	</HostDialog>;
}
