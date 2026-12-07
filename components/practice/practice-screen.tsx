"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { TopBar } from "@/components/top-bar";
import { formatClock, timeLeftMs, type PracticeSet } from "@/src/core";
import { practiceActions, usePracticeSet, type SetResponse } from "./practice-api";
import { WorkView } from "./work-view";
import { ResultsView } from "./results-view";
import { ModeChooser, type WorkMode } from "./mode-chooser";

/** Elapsed seconds since `from` (ISO), ticking. */
export function useElapsed(from: string | undefined, running: boolean): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!running) return;
		const t = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(t);
	}, [running]);
	return from ? Math.max(0, Math.round((now - Date.parse(from)) / 1000)) : 0;
}

export const mmss = (seconds: number) => formatClock(seconds * 1000);

/** "$0.31", or null when nothing was priced (Claude Code bills to your plan). */
export function costLabel(cost: number | null): string | null {
	if (cost === null) return null;
	return cost < 0.01 ? "<$0.01" : `$${cost.toFixed(2)}`;
}

function ExamTimer({ set }: { set: PracticeSet }) {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const t = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(t);
	}, []);
	const left = timeLeftMs(set, now);
	if (left === null) return null;
	return <span data-testid="exam-timer" className="font-mono text-xs text-jlt-mute">{left > 0 ? `${formatClock(left)} left` : "Time's up"}</span>;
}

const shortModel = (model: string | undefined) => model?.split(":").slice(1).join(":") || null;

export function PracticeScreen({ id, initial }: { id: string; initial?: SetResponse | null }) {
	const router = useRouter();
	const { data, setData, missing, error, reload } = usePracticeSet(id, initial);
	const set = data?.set ?? null;
	const [retaking, setRetaking] = useState(false);
	const [rework, setRework] = useState(false);
	useEffect(() => { if (set?.status === "grading") setRework(false); }, [set?.status]);
	const started = useRef(false);
	// This visit's pick, keyed by set so "Retake similar" asks again. Until one is made, a submitted
	// set opens in the mode it was handed in.
	const [pick, setPick] = useState<{ id: string; mode: WorkMode | null } | null>(null);
	const picked = pick?.id === id ? pick.mode : undefined;
	const setPicked = (next: WorkMode | null) => setPick({ id, mode: next });
	const sub = set?.submission;
	const mode: WorkMode | null = picked !== undefined ? picked : sub ? ("answers" in sub ? "app" : "paper") : null;

	// An exam's clock starts the first time a way to take it is picked.
	useEffect(() => {
		if (!set || mode === null || started.current || set.status !== "ready" || set.kind !== "exam" || !set.config.timeLimitMin || set.startedAt) return;
		started.current = true;
		void practiceActions.start(id).then(setData).catch(() => {});
	}, [set, mode, id, setData]);

	const retake = async () => {
		if (retaking) return;
		setRetaking(true);
		try { router.push(`/practice/${(await practiceActions.retake(id)).id}`); } catch { setRetaking(false); }
	};

	const working = set?.status === "generating" || set?.status === "grading";
	const elapsed = useElapsed(set?.status === "generating" ? set.createdAt : set?.status === "grading" && set.submission ? set.submission.at : undefined, working);
	const cost = costLabel(data?.cost ?? null);
	const model = shortModel(set?.status === "graded" || set?.status === "grading" ? set.models?.grade ?? set.models?.read : set?.models?.write);

	return (
		<div className="flex h-dvh flex-col">
			<TopBar>
				<nav aria-label="Breadcrumb" className="flex min-w-0 items-center font-ui text-[13px]">
					<Link href="/practice/new" className="text-jlt-mute transition-colors hover:text-foreground">Practice</Link>
					<span aria-hidden="true" className="mx-1.5 text-jlt-faint">/</span>
					<span data-testid="practice-title" className="truncate font-medium text-foreground">{set?.title ?? (missing ? "Not found" : "")}</span>
				</nav>
				<span className="flex-1" />
				{set?.status === "ready" && set.kind === "exam" && <ExamTimer set={set} />}
				{set?.status === "graded" && (
					<button type="button" onClick={() => void retake()} disabled={retaking}
						className="rounded-sm border border-border px-3 py-1 font-ui text-[13px] text-foreground transition-colors hover:bg-jlt-hover disabled:text-jlt-faint">Retake similar</button>
				)}
			</TopBar>
			<div className="relative flex min-h-0 flex-1">
				{missing && <Centered>That practice set is gone. <Link href="/practice/new" className="text-foreground underline-offset-2 hover:underline">Start a new one</Link></Centered>}
				{!set && !missing && error && <Centered>{error} <button type="button" onClick={() => void reload()} className="text-foreground underline-offset-2 hover:underline">Retry</button></Centered>}
				{set?.status === "generating" && (
					<Centered>
						<span data-testid="practice-progress" className="text-foreground">{set.progress ?? "Writing problems"}</span>
						<span className="font-mono text-xs text-jlt-faint">{mmss(elapsed)}</span>
					</Centered>
				)}
				{set?.status === "failed" && set.problems.length === 0 && (
					<Centered>
						<span role="alert" className="max-w-md text-center text-foreground">{set.error?.message ?? "Something went wrong."}</span>
						<button type="button" onClick={() => void practiceActions.retry(id).then(setData)}
							className="rounded-sm bg-foreground px-3 py-1.5 font-ui text-[13px] font-medium text-background hover:opacity-90">Try again</button>
					</Centered>
				)}
				{set && (set.status === "ready" || set.status === "grading" || (set.status === "failed" && set.problems.length > 0) || (set.status === "graded" && rework)) && (
					mode === null
						? <ModeChooser set={set} onPick={setPicked} />
						: <WorkView set={set} elapsed={elapsed} mode={mode} onMode={setPicked} onChange={setData} />
				)}
				{set?.status === "graded" && !rework && <ResultsView set={set} onRework={() => setRework(true)} />}
			</div>
			<footer className="flex h-[26px] shrink-0 items-center justify-end gap-[18px] border-t border-border px-3.5 font-mono text-[11px] text-jlt-faint">
				{set?.status === "graded" && set.results && <span>{`Graded in ${mmss(set.results.seconds)}`}</span>}
				{model && <span>{model}</span>}
				{cost && <span>{cost}</span>}
			</footer>
		</div>
	);
}

function Centered({ children }: { children: React.ReactNode }) {
	return <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 font-ui text-sm text-jlt-mute">{children}</div>;
}
