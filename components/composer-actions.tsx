"use client";

import type { ReactNode, Ref } from "react";
import { BookOpenIcon, CheckIcon, DumbbellIcon } from "lucide-react";

/** Home and the draft share one wrapping action row. Picker controls lead;
 * setup is centered only when it is the sole action. */
export function ComposerActions({ picker, setup, teaching }: {
	picker?: ReactNode;
	setup?: ReactNode;
	teaching?: { explainFirst: boolean; onChange: (value: boolean) => void; disabled: boolean };
}) {
	if (!picker && !setup && !teaching) return null;
	return (
		<div
			data-testid="composer-actions"
			className={`pointer-events-auto mb-2 flex flex-wrap items-center gap-2 ${picker || teaching ? "justify-start" : "justify-center"}`}
		>
			{picker}
			{teaching && (
				<button
					type="button"
					aria-pressed={teaching.explainFirst}
					disabled={teaching.disabled}
					onClick={() => teaching.onChange(!teaching.explainFirst)}
					className="flex cursor-pointer items-center gap-1.5 rounded-full border border-border/80 px-3 py-1.5 font-ui text-xs text-muted-foreground transition-colors hover:bg-accent aria-pressed:border-primary aria-pressed:bg-primary/10 aria-pressed:text-foreground disabled:opacity-50"
				>
					{teaching.explainFirst ? <CheckIcon aria-hidden className="size-3.5" /> : <BookOpenIcon aria-hidden className="size-3.5" />}
					Explain first
				</button>
			)}
			{setup}
		</div>
	);
}

/** Count and Clear stay together if the setup action wraps onto another line.
 * These are node counts, even when a whole chain supplied the selection. */
export function NodePickerControl({ count, onOpen, onClear, disabled, triggerRef }: {
	count: number;
	onOpen?: () => void;
	onClear?: () => void;
	disabled?: boolean;
	triggerRef?: Ref<HTMLButtonElement>;
}) {
	return (
		<div className="flex items-center gap-1.5">
			<button
				type="button"
				data-testid="practice-props-chip"
				ref={triggerRef}
				disabled={disabled}
				onClick={onOpen}
				className={
					"flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 font-ui text-xs transition-colors " +
					(count > 0
						? "border-border bg-card text-foreground hover:bg-accent"
						: "border-dashed border-border/80 bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground")
				}
			>
				<DumbbellIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
				{count > 0 ? `${count} ${count === 1 ? "node" : "nodes"} selected` : "Pick nodes"}
			</button>
			{count > 0 && (
				<button
					type="button"
					data-testid="practice-props-clear"
					disabled={disabled}
					onClick={onClear}
					className="cursor-pointer rounded-full px-2 py-1 font-ui text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					Clear
				</button>
			)}
		</div>
	);
}
