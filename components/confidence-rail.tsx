import type { CSSProperties, Ref } from "react";
import { cn } from "@/lib/utils";
import { CONFIDENCE_STOPS } from "@/src/core";

/**
 * The confidence RAIL — the slider's paint, shared by two surfaces so they
 * can never drift apart (owner, 2026-10-01):
 *
 *   - the dock's live slider (question-dock) — a transparent range input
 *     rides on top of this paint, disc and all;
 *   - the ANSWERED card (owner round 6) — the same rail with NO disc,
 *     which itself communicates "this is a record, not a control".
 *
 * Geometry law: the rail spans the thumb-CENTER range (inset half a 16px
 * disc per side) so the dock's 0/100 stops sit flush at the very ends.
 * The static card has no thumb, but keeps the identical shape.
 *
 * Stack law: the page background as the base, SOLID stop ticks
 * as background layers UNDER the fill, and the fill itself TRANSPARENT
 * past the value — so ticks show only on the empty side, never over the
 * color. Ticks skip 0 and 100 (the rail's ends already say those).
 */

/** The six-step ramp (owner ruling): 0 red → 100 emerald, indexed by stop. */
export const CONFIDENCE_COLORS: readonly string[] = [
	"#ef4444", // 0
	"#f97316", // 30
	"#eab308", // 50
	"#84cc16", // 70
	"#22c55e", // 90
	"#10b981", // 100
];

/** The stop ticks: the foreground ink at 35% (the old fixed
 *  rgba(230,230,230,.35) was the dark foreground's value). */
const RAIL_TICK = "color-mix(in oklab, var(--foreground) 35%, transparent)";

/** The rail's paint for a stop value (0–100). */
export function confidenceRailStyle(value: number): CSSProperties {
	const color = CONFIDENCE_COLORS[CONFIDENCE_STOPS.indexOf(value)] ?? CONFIDENCE_COLORS[2]!;
	return {
		backgroundColor: "var(--background)",
		backgroundImage: [
			`linear-gradient(90deg, ${color} 0%, ${color} ${value}%, transparent ${value}%, transparent 100%)`,
			...[30, 50, 70, 90].map(() => `linear-gradient(90deg, ${RAIL_TICK}, ${RAIL_TICK})`),
		].join(", "),
		backgroundSize: ["100% 100%", "1px 100%", "1px 100%", "1px 100%", "1px 100%"].join(", "),
		backgroundPosition: ["0 0", ...[30, 50, 70, 90].map((p) => `${p}% 0`)].join(", "),
		backgroundRepeat: "no-repeat",
	};
}

/** The static rail — the slider's look, disc removed. */
export function ConfidenceRail({ value, className }: { value: number; className?: string }) {
	return (
		<div
			aria-hidden
			data-testid="confidence-rail"
			className={cn("h-1.5 w-full rounded-full border border-border", className)}
			style={confidenceRailStyle(value)}
		/>
	);
}

// The confidence row has no separator: its padding (CONFIDENCE_ROW_PAD,
// question-layout.ts) centers the slider between the last option (whose
// list ends in 8px) and whatever follows — 8+6 above, 14 below (owner).
export const QC_CONFIDENCE_ROW = "flex items-center gap-3";
export const QC_CONFIDENCE_LABEL = "shrink-0 text-xs font-medium uppercase tracking-wide";
export const QC_CONFIDENCE_TRACK = "relative h-4 min-w-0 flex-1";
// Balanced gaps (owner): the rail is inset 8px in its track on both ends,
// so label→rail is the 12px flex gap + 8px. The slot fits "100%" exactly,
// so rail→"100%" is that same 12px + 8px; shorter values sit CENTERED in
// it, splitting their spare width across both sides.
export const QC_CONFIDENCE_VALUE = "w-[4ch] shrink-0 text-center font-mono text-sm tabular-nums";

/** The stop nearest a raw slider value. */
function nearestConfidenceIndex(value: number): number {
	let best = 0;
	for (let i = 1; i < CONFIDENCE_STOPS.length; i++) {
		if (Math.abs(CONFIDENCE_STOPS[i]! - value) < Math.abs(CONFIDENCE_STOPS[best]! - value)) best = i;
	}
	return best;
}

/** The live Confidence control: label, snapped slider over the rail, and the
 *  read-out. One component for the quiz card and plugin questions, so
 *  they cannot drift apart. `disabled` grays it out ("I don't know").
 *  `stepKeys`: ←/→ on the focused slider move one stop (plugin questions; the
 *  quiz dock instead cycles confidence globally and leaves this off). */
export function ConfidenceSlider({ index, onIndexChange, disabled = false, stepKeys = false, rootRef, className }: {
	index: number;
	onIndexChange: (index: number) => void;
	disabled?: boolean;
	stepKeys?: boolean;
	rootRef?: Ref<HTMLDivElement>;
	className?: string;
}) {
	const value = CONFIDENCE_STOPS[index]!;
	return (
		<div ref={rootRef} data-question-confidence="" className={className}>
			<div className={QC_CONFIDENCE_ROW}>
				<span className={cn(QC_CONFIDENCE_LABEL, disabled ? "text-muted-foreground/50" : "text-muted-foreground")}>
					Confidence
				</span>
				<div className={cn(QC_CONFIDENCE_TRACK, disabled && "opacity-40")} data-testid="confidence-track">
					{/* The RAIL is painted here, not on the input: this overlay spans
						exactly the thumb-CENTER range (inset 8px = half the 16px disc,
						left and right), so at 0 and 100 the disc sits flush against the
						rail's very ends — no bare stub poking past it (owner round 4).
						STACKING LAW (owner round 5): the input is absolute too — a
						positioned overlay paints above an in-flow input no matter the
						DOM order, which put the rail OVER the disc. Both positioned,
						input later in DOM → the disc rides on top. The wrapper's height
						is pinned (h-4) so the rail's top-1/2 and the disc's track share
						one box — centered by construction, not by hope. */}
					<div
						aria-hidden
						data-testid="confidence-rail"
						className="pointer-events-none absolute top-1/2 left-2 right-2 h-1.5 -translate-y-1/2 rounded-full border border-border"
						style={confidenceRailStyle(value)}
					/>
					<input
						type="range"
						min={0}
						max={100}
						step={1}
						value={value}
						disabled={disabled}
						aria-label="Confidence — the probability your selected answer is correct"
						aria-valuetext={`${value} percent`}
						title="The probability your selected answer is correct — 50% is a coin flip. Adjust with ←/→."
						data-testid="confidence-slider"
						onChange={(e) => {
							// Snap to the nearest stop; the rendered VALUE is the stop's own
							// percent, so the thumb always rests at its true fraction (50 =
							// halfway). In the quiz dock keyboard needs no handler here: the
							// dock machine treats a focused range as non-typing and its ←/→
							// branch preventDefaults, which also cancels the native 1% step.
							onIndexChange(nearestConfidenceIndex(Number(e.target.value)));
						}}
						onKeyDown={stepKeys ? (e) => {
							if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
							e.preventDefault();
							onIndexChange(Math.min(CONFIDENCE_STOPS.length - 1, Math.max(0, index + (e.key === "ArrowRight" ? 1 : -1))));
						} : undefined}
						style={{ color: CONFIDENCE_COLORS[index] }}
						className={cn(
							"absolute inset-0 h-4 w-full cursor-pointer appearance-none bg-transparent outline-none",
							"[&::-webkit-slider-runnable-track]:h-4 [&::-webkit-slider-runnable-track]:bg-transparent",
							"[&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-current",
							"[&::-moz-range-track]:h-4 [&::-moz-range-track]:bg-transparent",
							"[&::-moz-range-thumb]:size-4 [&::-moz-range-thumb]:appearance-none [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-current",
						)}
					/>
				</div>
				<span data-testid="confidence-value" className={cn(QC_CONFIDENCE_VALUE, disabled && "text-muted-foreground/50")}>
					{disabled ? "—" : `${value}%`}
				</span>
			</div>
		</div>
	);
}

/** The answered record of a confidence: the rail without its disc, and the %. */
export function ConfidenceRecord({ value, className }: { value: number; className?: string }) {
	return (
		<div className={cn("flex items-center gap-3", className)} data-testid="answered-confidence">
			<ConfidenceRail value={value} className="min-w-0 flex-1" />
			{/* Sized for "100%", shorter values centered (as on the question card). */}
			<span className="w-[4ch] shrink-0 text-center font-mono text-sm tabular-nums text-muted-foreground">
				{value}%
			</span>
		</div>
	);
}
