import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { GlyphMark } from "@/components/ui/glyph-mark";

// Shared with the detached native layout stand-in; no selection or grading policy.
export const QC_OPTION_LIST = "flex flex-col gap-2 pb-2";
export const QC_OPTION_ROW = "flex items-center gap-3 rounded-lg border px-3 py-2 text-left text-sm outline-none transition-colors";
export const QC_OPTION_MARK = "flex size-4 shrink-0 items-center justify-center border";
// Let markdown wrap or scroll locally rather than widening the row.
export const QC_OPTION_LABEL = "min-w-0";
export const QC_OPTION_LETTER = "text-[0.625rem] font-medium leading-none";
export const ANSWERED_OPTION_LIST = "flex flex-col gap-1.5 text-sm";

export function QuestionOptionMark({ multiple, selected, letter }: { multiple: boolean; selected: boolean; letter?: string }) {
	return <span className={cn(QC_OPTION_MARK, multiple ? "rounded-sm" : "rounded-full",
		selected ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40")}>
		{letter ? <span data-option-letter={letter} className={cn(QC_OPTION_LETTER, !selected && "text-muted-foreground/70")}>{letter}</span>
			: selected && <span className={cn(multiple ? "text-base leading-none" : "size-1.5 rounded-full bg-current")}>{multiple ? "✓" : ""}</span>}
	</span>;
}

/** One ordinary option; callers own keys, policy, focus and meaning. */
export function QuestionOptionRow({ multiple, selected, highlighted, letter, children, className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
	multiple: boolean; selected: boolean; highlighted?: boolean; letter?: string; children: ReactNode;
}) {
	return <button type="button" role={multiple ? "checkbox" : "radio"} aria-checked={selected} {...props}
		className={cn(QC_OPTION_ROW, selected ? "border-primary bg-accent" : "hover:bg-accent/50",
			highlighted && !selected && "ring-1 ring-border bg-accent/40", className)}>
		<QuestionOptionMark multiple={multiple} selected={selected} letter={letter} />
		<span className={QC_OPTION_LABEL}>{children}</span>
	</button>;
}

/** The deliberate non-answer, last in a quiz's options. */
export function DontKnowOptionRow({ selected, highlighted, children, className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
	selected: boolean; highlighted?: boolean; children: ReactNode;
}) {
	return <button type="button" aria-pressed={selected} {...props}
		className={cn(QC_OPTION_ROW, "border-dashed", selected ? "border-primary text-foreground" : "text-muted-foreground",
			highlighted && !selected && "ring-1 ring-border bg-accent/40", className)}>
		<QuestionOptionMark multiple={false} selected={selected} />
		<span>{children}</span>
	</button>;
}

/** Static row. Omitted correctness means an ungraded selection, not incorrect. */
export function AnsweredOptionRow({ selected, correct, letter, children, className, ...props }: HTMLAttributes<HTMLDivElement> & {
	selected: boolean; correct?: boolean; letter?: string; children: ReactNode;
}) {
	return <div {...props} className={cn("flex items-center gap-2 rounded-lg border px-3 py-1.5",
		selected && correct === true && "border-success/60 bg-success/10",
		selected && correct === false && "border-error/60 bg-error/10",
		selected && correct === undefined && "border-primary bg-accent",
		!selected && correct === true && "border-success/40", className)}>
		{letter && <span data-option-letter={letter} className="w-3 shrink-0 text-center text-xs font-medium text-muted-foreground/70">{letter}</span>}
		{correct !== undefined && <span aria-hidden data-mark={correct ? "check" : selected ? "x" : undefined}
			className={cn("flex shrink-0 items-center", correct && "text-success", selected && !correct && "text-error")}>
			{(correct || selected) && <GlyphMark kind={correct ? "check" : "x"} className="size-3.5" />}
		</span>}
		<span data-answered-option-label="" className={cn(QC_OPTION_LABEL, !selected && "text-muted-foreground")}>{children}</span>
	</div>;
}
