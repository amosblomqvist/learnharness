import { useLayoutEffect, useRef, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { GlyphMark } from "@/components/ui/glyph-mark";

// Shared with the detached native layout stand-in; no selection or grading policy.
export const QC_OPTION_LIST = "flex flex-col gap-2 pb-2";
export const QC_OPTION_ROW = "qc-opt-row flex items-center gap-3 rounded-lg border px-3 py-2 text-start text-sm outline-none transition-colors";
export const QC_OPTION_MARK = "flex size-4 shrink-0 items-center justify-center border";
// Let markdown wrap or scroll locally rather than widening the row.
export const QC_OPTION_LABEL = "qc-opt-label min-w-0";
export const QC_OPTION_LETTER = "text-[0.625rem] font-medium leading-none";
// Native dock's number hint, also used by the detached layout probe.
/** Marks the row `data-rtl` when its label text resolves right-to-left, so the
 *  CSS can mirror the row (mark on the right). Reads the BROWSER's resolved
 *  `direction` of the first text block (dir="auto", components/md-bidi.ts):
 *  CSS `:dir()` can't be used — the CSS build lowers it to `:lang()`, which
 *  ignores dir="auto". Runs every render; toggling an attribute is cheap. */
function useRtlRowMark() {
	const label = useRef<HTMLSpanElement>(null);
	useLayoutEffect(() => {
		const el = label.current;
		const row = el?.parentElement;
		if (!el || !row) return;
		const first = el.querySelector("p, li, h1, h2, h3, h4, h5, h6") ?? el;
		const view = el.ownerDocument.defaultView;
		if (typeof view?.getComputedStyle !== "function") return; // non-browser DOM (tests)
		row.toggleAttribute("data-rtl", view.getComputedStyle(first).direction === "rtl");
	});
	return label;
}

export const QC_NUMBER_HINT = "ml-auto text-xs text-muted-foreground/60";
export const ANSWERED_OPTION_LIST = "flex flex-col gap-1.5 text-sm";

export function QuestionOptionMark({ multiple, selected, letter }: { multiple: boolean; selected: boolean; letter?: string }) {
	return <span className={cn(QC_OPTION_MARK, multiple ? "rounded-sm" : "rounded-full",
		selected ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40")}>
		{letter ? <span data-option-letter={letter} className={cn(QC_OPTION_LETTER, !selected && "text-muted-foreground/70")}>{letter}</span>
			: selected && <span className={cn(multiple ? "text-base leading-none" : "size-1.5 rounded-full bg-current")}>{multiple ? "✓" : ""}</span>}
	</span>;
}

/** One ordinary option; callers own keys, policy, focus and meaning. */
export function QuestionOptionRow({ multiple, selected, highlighted, letter, numberHint, children, className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
	multiple: boolean; selected: boolean; highlighted?: boolean; letter?: string; children: ReactNode;
	/** Native question dock only; plugin presentation does not supply a hint. */
	numberHint?: number;
}) {
	const labelRef = useRtlRowMark();
	return <button type="button" role={multiple ? "checkbox" : "radio"} aria-checked={selected} {...props}
		className={cn(QC_OPTION_ROW, selected ? "border-primary bg-accent" : "hover:bg-accent/50",
			highlighted && !selected && "ring-1 ring-border bg-accent/40", className)}>
		<QuestionOptionMark multiple={multiple} selected={selected} letter={letter} />
		{/* Flex order puts the hint at the row's end; the label stays the last child. */}
		{numberHint !== undefined && <kbd aria-hidden="true" className={cn("order-last", QC_NUMBER_HINT)}>{numberHint}</kbd>}
		<span ref={labelRef} dir="auto" className={QC_OPTION_LABEL}>{children}</span>
	</button>;
}

/** Static row. Omitted correctness means an ungraded selection, not incorrect. */
export function AnsweredOptionRow({ selected, correct, letter, children, className, ...props }: HTMLAttributes<HTMLDivElement> & {
	selected: boolean; correct?: boolean; letter?: string; children: ReactNode;
}) {
	const labelRef = useRtlRowMark();
	return <div {...props} className={cn("qc-opt-row flex items-center gap-2 rounded-lg border px-3 py-1.5",
		selected && correct === true && "border-success/60 bg-success/10",
		selected && correct === false && "border-error/60 bg-error/10",
		selected && correct === undefined && "border-primary bg-accent",
		!selected && correct === true && "border-success/40", className)}>
		{letter && <span data-option-letter={letter} className="w-3 shrink-0 text-center text-xs font-medium text-muted-foreground/70">{letter}</span>}
		{correct !== undefined && <span aria-hidden data-mark={correct ? "check" : selected ? "x" : undefined}
			className={cn("flex shrink-0 items-center", correct && "text-success", selected && !correct && "text-error")}>
			{(correct || selected) && <GlyphMark kind={correct ? "check" : "x"} className="size-3.5" />}
		</span>}
		<span ref={labelRef} dir="auto" data-answered-option-label="" className={cn(QC_OPTION_LABEL, !selected && "text-muted-foreground")}>{children}</span>
	</div>;
}
