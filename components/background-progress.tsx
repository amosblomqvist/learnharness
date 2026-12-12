"use client";

import { cn } from "@/lib/utils";
import {
	formatProgressUnit,
	stageLabelOf,
	stageLabelsFor,
	type JobKind,
	type JobProgress,
} from "@/src/core";

/**
 * Shared background-task progress bar for BOTH surfaces:
 *   - `variant="compact"`: left sidebar "Background agents" row (uses <span>
 *     phrasing elements only so it is valid HTML inside the disclosure <button>)
 *   - `variant="card"`: in-chat DispatchCard (bar + stage stepper labels)
 *
 * Visual honesty:
 *   - Determinate pipelines (extraction stages + chunks) draw a continuous bar
 *     at their real percentage with a subtle working sheen.
 *   - Open-ended agent loops (demo / visual / pdf / research / plugin) draw a
 *     segmented stage rail: solid completed stages, sliding monochrome activity
 *     in the current stage, muted track ahead — never a fabricated percentage.
 */
export function BackgroundProgressBar({
	process,
	jobKind,
	progress,
	variant = "compact",
	className,
}: {
	process: "job" | "plugin-worker" | "extraction";
	jobKind?: JobKind;
	progress: JobProgress;
	variant?: "compact" | "card";
	className?: string;
}) {
	const labels = stageLabelsFor(process, jobKind, progress.stageCount);
	const currentLabel = stageLabelOf(process, jobKind, progress);
	const isQueued = progress.live?.state === "queued";
	const barHeight = variant === "card" ? "h-1.5" : "h-[3px]";

	const metaLabel = progress.determinate && progress.percent !== undefined
		? `${progress.percent}%`
		: progress.unit
			? formatProgressUnit(progress.unit)
			: `${progress.stageIndex + 1}/${progress.stageCount}`;

	const ariaLabel = progress.determinate && progress.percent !== undefined
		? `${currentLabel} ${progress.percent}%`
		: `${currentLabel} (${progress.stageIndex + 1}/${progress.stageCount})`;

	return (
		<span className={cn("block w-full", className)} data-testid="background-progress">
			{variant === "compact" ? (
				<span className="mt-1 flex items-center gap-2">
					<ProgressTrack
						progress={progress}
						barHeight={barHeight}
						isQueued={isQueued}
						ariaLabel={ariaLabel}
						currentLabel={currentLabel}
					/>
					<span
						data-testid="background-progress-meta"
						className="shrink-0 tabular-nums text-[11px] leading-none text-muted-foreground/85"
					>
						{metaLabel}
					</span>
				</span>
			) : (
				<span className="mt-2.5 block space-y-1.5">
					<ProgressTrack
						progress={progress}
						barHeight={barHeight}
						isQueued={isQueued}
						ariaLabel={ariaLabel}
						currentLabel={currentLabel}
					/>
					<span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs">
						<span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5" data-testid="background-progress-stages">
							{labels.map((label, idx) => {
								const done = idx < progress.stageIndex;
								const active = idx === progress.stageIndex;
								return (
									<span
										key={`${idx}-${label}`}
										className={cn(
											"inline-flex items-center gap-1 transition-colors",
											active
												? "font-medium text-card-foreground"
												: done
													? "text-muted-foreground"
													: "text-muted-foreground/45",
										)}
									>
										<span
											aria-hidden="true"
											className={cn(
												"inline-block size-1.5 rounded-full",
												active
													? isQueued
														? "bg-warning"
														: "bg-foreground"
													: done
														? "bg-foreground/60"
														: "bg-border",
											)}
										/>
										<span>{label}</span>
									</span>
								);
							})}
						</span>
						<span
							data-testid="background-progress-meta"
							className="shrink-0 tabular-nums text-muted-foreground"
						>
							{metaLabel}
						</span>
					</span>
				</span>
			)}
		</span>
	);
}

/** Compact stage stepper list for the expanded sidebar detail panel. */
export function BackgroundStageStepper({
	process,
	jobKind,
	progress,
}: {
	process: "job" | "plugin-worker" | "extraction";
	jobKind?: JobKind;
	progress: JobProgress;
}) {
	const labels = stageLabelsFor(process, jobKind, progress.stageCount);
	const isQueued = progress.live?.state === "queued";
	return (
		<div
			data-testid="activity-stage-stepper"
			className="flex flex-wrap items-center gap-x-2 gap-y-1 py-0.5 text-xs"
		>
			{labels.map((label, idx) => {
				const done = idx < progress.stageIndex;
				const active = idx === progress.stageIndex;
				return (
					<span
						key={`${idx}-${label}`}
						className={cn(
							"inline-flex items-center gap-1",
							active
								? "font-medium text-card-foreground"
								: done
									? "text-muted-foreground"
									: "text-muted-foreground/45",
						)}
					>
						<span
							aria-hidden="true"
							className={cn(
								"inline-block size-1.5 rounded-full",
								active
									? isQueued
										? "bg-warning"
										: "bg-foreground"
									: done
										? "bg-foreground/60"
										: "bg-border",
							)}
						/>
						<span>{label}</span>
					</span>
				);
			})}
		</div>
	);
}

/** Pending indeterminate bar while a newly dispatched job awaits its first /api/jobs snapshot. */
export function PendingProgressBar({ label }: { label: string }) {
	return (
		<span
			role="progressbar"
			aria-label={label}
			data-testid="background-progress"
			className="mt-2.5 block h-1.5 w-full overflow-hidden rounded-full bg-border/60"
		>
			<span className="lh-progress-indeterminate block h-full rounded-full bg-foreground/65" />
		</span>
	);
}

function ProgressTrack({
	progress,
	barHeight,
	isQueued,
	ariaLabel,
	currentLabel,
}: {
	progress: JobProgress;
	barHeight: string;
	isQueued: boolean;
	ariaLabel: string;
	currentLabel: string;
}) {
	if (progress.determinate && progress.percent !== undefined) {
		const pct = Math.min(100, Math.max(0, Math.round(progress.percent)));
		return (
			<span
				role="progressbar"
				aria-label={ariaLabel}
				aria-valuemin={0}
				aria-valuemax={100}
				aria-valuenow={pct}
				aria-valuetext={`${currentLabel} ${pct}%`}
				data-progress-mode="determinate"
				className={cn("relative block min-w-0 flex-1 overflow-hidden rounded-full bg-border/60", barHeight)}
			>
				<span
					style={{ width: `${pct}%` }}
					className={cn(
						"relative block h-full overflow-hidden rounded-full transition-[width] duration-300 ease-out",
						isQueued ? "bg-warning/75" : "bg-foreground/75",
					)}
				>
					{!isQueued && (
						<span
							aria-hidden="true"
							className="lh-progress-sheen pointer-events-none absolute inset-y-0 left-0 bg-gradient-to-r from-transparent via-background/45 to-transparent"
						/>
					)}
				</span>
			</span>
		);
	}

	const count = Math.max(1, progress.stageCount);
	const activeIdx = Math.min(count - 1, Math.max(0, progress.stageIndex));
	return (
		<span
			role="progressbar"
			aria-label={ariaLabel}
			aria-valuemin={0}
			aria-valuemax={count}
			aria-valuenow={activeIdx + 1}
			aria-valuetext={currentLabel}
			data-progress-mode="staged"
			className="flex min-w-0 flex-1 items-center gap-1"
		>
			{Array.from({ length: count }, (_, idx) => {
				const done = idx < activeIdx;
				const active = idx === activeIdx;
				return (
					<span
						key={idx}
						data-stage-state={done ? "done" : active ? "active" : "pending"}
						className={cn(
							"relative block flex-1 overflow-hidden rounded-full",
							barHeight,
							done ? "bg-foreground/75" : "bg-border/55",
						)}
					>
						{active && (
							<span
								aria-hidden="true"
								className={cn(
									"block h-full rounded-full",
									isQueued
										? "w-full animate-pulse bg-warning/70"
										: "lh-progress-indeterminate bg-foreground/75",
								)}
							/>
						)}
					</span>
				);
			})}
		</span>
	);
}
