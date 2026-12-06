"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { choiceLetter, formatScore, quizSummary, scoreTone, type PracticeProblem, type PracticeSet, type QuestionResult, type WorkLocation } from "@/src/core";
import { buildGraphModel } from "@/components/graph/graph-model";
import { useGraphSnapshot } from "@/components/graph/use-graph-snapshot";
import { fieldGroupOf, useFieldTags } from "@/components/graph/use-field-tags";
import { Tex } from "@/components/graph/claim-panel";
import { MathInline, MathText } from "./math-text";
import { useLessonStart, type LessonClaim } from "./use-lesson-start";
import { QuizSummaryPane } from "./quiz-summary";

const sec = "mt-6 mb-2 font-ui text-[13px] text-jlt-mute";
const quietButton = "rounded-sm border border-border px-3 py-1.5 font-ui text-[13px] text-foreground transition-colors hover:bg-jlt-hover";

const toneClass = { full: "text-ok", zero: "text-bad", partial: "text-jlt-mute" } as const;

/** The opening message for "Ask about this question". */
export function askOpening(kind: PracticeSet["kind"], problem: PracticeProblem, result: QuestionResult | undefined): string {
	const full = result !== undefined && result.score >= result.points;
	const parts = [`${full ? "I want to understand this problem from" : "I got this wrong on"} a practice ${kind} better.`, `The problem: ${problem.statement}`];
	if (problem.choices) parts.push(`Options: ${problem.choices.map((c, i) => `(${choiceLetter(i)}) ${c}`).join(" ")}`);
	if (result?.work) parts.push(`What I wrote: ${result.work}`);
	if (result?.wrong) parts.push(`Feedback: ${result.wrong}`);
	return parts.join("\n\n");
}

/** Your work, cropped on the server to where the grader found it. */
function WorkCrop({ setId, n, where }: { setId: string; n: number; where: WorkLocation }) {
	return (
		<figure className="jlt-work-scan overflow-hidden rounded-[2px]" data-testid="work-crop">
			{/* Rendered at about 200 dpi: shown at half its pixel size, never wider than the column. */}
			{/* eslint-disable-next-line @next/next/no-img-element -- a local page render */}
			<img srcSet={`/api/practice/${setId}/work/${n} 2x`} alt={`Your work for question ${n}`} draggable={false} className="m-3 block h-auto max-w-[calc(100%-1.5rem)]" />
			<figcaption className="px-3 py-1 text-right font-ui text-[10.5px] text-[#8a8279]">{`Page ${where.page}, from your upload`}</figcaption>
		</figure>
	);
}

export function ResultsView({ set, onRework }: { set: PracticeSet; onRework: () => void }) {
	const results = set.results!;
	const isQuiz = set.kind === "quiz";
	const [active, setActive] = useState<number | "summary">(() => (isQuiz ? "summary" : results.questions.find((q) => q.score < q.points)?.n ?? 1));
	const summary = useMemo(() => (isQuiz ? quizSummary(set.problems, results) : null), [isQuiz, set.problems, results]);
	const showSummary = summary !== null && active === "summary";
	const { snapshot } = useGraphSnapshot();
	const fields = useFieldTags();
	const model = useMemo(() => (snapshot ? buildGraphModel(snapshot, fields.view ? fieldGroupOf(fields.view) : undefined) : null), [snapshot, fields.view]);
	const lesson = useLessonStart();

	const problem = set.problems.find((p) => p.n === active) ?? set.problems[0]!;
	const result = results.questions.find((q) => q.n === problem.n);
	const claims = (ids: readonly string[]): (LessonClaim & { field: string })[] =>
		ids.flatMap((id) => { const c = model?.byId.get(id); return c ? [{ id: c.id, name: c.name, statement: c.statement, field: c.group.at(-1) ?? "" }] : []; });
	const missed = results.questions.filter((q) => q.score < q.points);
	const missedClaims = claims([...new Set(missed.flatMap((q) => set.problems.find((p) => p.n === q.n)?.claims ?? []))]);
	const tested = claims(problem.claims);
	const pct = results.total > 0 ? (results.score / results.total) * 100 : 0;

	const reviewMissed = () => {
		const titles = missed.map((q) => set.problems.find((p) => p.n === q.n)?.title).filter(Boolean).join(", ");
		void lesson.start(`Help me review what I missed on "${set.title}": ${titles}.`, missedClaims);
	};

	const reviewGrowth = () => {
		if (!summary) return;
		const growthQuestions = new Set(summary.growth.flatMap((k) => k.questions));
		const growthClaims = claims([...new Set(set.problems.filter((p) => growthQuestions.has(p.n)).flatMap((p) => p.claims))]);
		void lesson.start(`Help me review my growth areas from "${set.title}": ${summary.growth.map((k) => k.keyword).join(", ")}.`, growthClaims);
	};

	return (
		<div className="flex min-h-0 flex-1">
			<nav aria-label="Questions" className="flex w-[15.5rem] shrink-0 flex-col border-r border-border px-2.5 py-3.5">
				<div className="flex items-baseline justify-between px-2.5">
					<span className="font-ui text-[13px] text-jlt-mute">Score</span>
					<span data-testid="practice-score" className="font-mono text-[15px] text-foreground">{`${formatScore(results.score)} / ${formatScore(results.total)}`}</span>
				</div>
				<div className="mx-2.5 mt-2 mb-4 h-[3px] overflow-hidden rounded-full bg-jlt-track"><i className="block h-full bg-foreground" style={{ width: `${pct}%` }} /></div>
				<div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-auto">
					{summary && (
						<button type="button" data-testid="summary-item" aria-current={active === "summary"} onClick={() => setActive("summary")}
							className={`rounded-sm px-2.5 py-2 text-left font-ui text-[13px] transition-colors ${active === "summary" ? "bg-jlt-active text-foreground" : "text-jlt-strong hover:bg-jlt-hover"}`}>
							Summary
						</button>
					)}
					{set.problems.map((p) => {
						const q = results.questions.find((r) => r.n === p.n);
						const tone = q ? scoreTone(q.score, q.points) : "zero";
						return (
							<button key={p.n} type="button" data-testid="result-item" aria-current={p.n === active} onClick={() => setActive(p.n)}
								className={`flex items-baseline justify-between gap-2 rounded-sm px-2.5 py-2 text-left font-ui text-[13px] transition-colors ${p.n === active ? "bg-jlt-active text-foreground" : "text-jlt-strong hover:bg-jlt-hover"}`}>
								<span className="min-w-0 truncate">{`${p.n}. `}<MathInline text={p.title} /></span>
								<span className={`shrink-0 font-mono text-xs ${toneClass[tone]}`}>{`${formatScore(q?.score ?? 0)}/${formatScore(p.points)}`}</span>
							</button>
						);
					})}
				</div>
				{missed.length > 0 && (
					<button type="button" onClick={reviewMissed} className={`${quietButton} mx-2.5 mt-3`}>Review what I missed</button>
				)}
				<button type="button" onClick={onRework} className="mx-2.5 mt-2 text-left font-ui text-xs text-jlt-mute underline-offset-2 hover:text-foreground hover:underline">Change your work and grade again</button>
				{lesson.failed && <p role="alert" className="mx-2.5 mt-2 font-ui text-xs text-error">Couldn&apos;t open the lesson. Try again.</p>}
			</nav>
			<section data-testid="result-detail" className="min-w-0 flex-1 overflow-auto px-10 py-7">
				{showSummary ? (
					<div className="mx-auto max-w-[44rem]">
						<QuizSummaryPane summary={summary} onOpen={setActive} onReviewGrowth={reviewGrowth} />
					</div>
				) : (
					<div className="mx-auto max-w-[44rem]">
						<div className="mb-2.5 flex items-baseline justify-between">
							<span className="font-ui text-[13px] text-jlt-mute">{`Question ${problem.n}`}</span>
							<span className={`font-mono text-[22px] ${result ? toneClass[scoreTone(result.score, result.points)] : "text-foreground"}`}>
								{formatScore(result?.score ?? 0)}<span className="text-sm text-jlt-faint">{` / ${formatScore(problem.points)}`}</span>
							</span>
						</div>
						<MathText text={problem.statement} className="font-prose text-[17px] leading-7 text-foreground" />
						{problem.choices && (
							<ol className="mt-2 flex flex-col gap-0.5 font-prose text-[16px] text-jlt-strong">
								{problem.choices.map((c, i) => <li key={i} className="flex gap-2"><span className="font-mono text-xs leading-6 text-jlt-mute">{choiceLetter(i)}</span><MathInline text={c} /></li>)}
							</ol>
						)}

						<h4 className={sec}>Your work</h4>
						{result?.where ? <WorkCrop setId={set.id} n={problem.n} where={result.where} />
							: result?.work ? <MathText text={result.work} className="jlt-work-scan rounded-[2px] px-4 py-3 font-prose text-[16px]" />
							: <p className="font-ui text-sm text-jlt-faint">No work found.</p>}

						{result?.wrong && <>
							<h4 className={sec}>Where it went wrong</h4>
							<MathText text={result.wrong} className="border-l-2 border-foreground py-1 pl-3.5 font-prose text-[16px] leading-6 text-jlt-strong" />
						</>}

						<h4 className={sec}>Solution</h4>
						<ol data-testid="solution-steps">
							{problem.solution.map((step, i) => {
								const miss = result?.missedStep === i + 1;
								return (
									<li key={i} data-missed={miss || undefined} className={`flex gap-3.5 border-b border-border py-2.5 font-prose text-[16px] leading-6 ${miss ? "text-foreground" : "text-jlt-strong"}`}>
										<span className="w-3.5 shrink-0 text-right font-mono text-xs leading-6 text-jlt-faint">{i + 1}</span>
										<MathText text={step} className="min-w-0 flex-1" />
										{miss && <span className="shrink-0 pl-3 font-ui text-xs leading-6 text-jlt-mute">You went wrong here</span>}
									</li>
								);
							})}
						</ol>

						{tested.length > 0 && <>
							<h4 className={sec}>Tests these claims</h4>
							<div className="flex flex-wrap gap-1.5">
								{tested.map((c) => (
									<Link key={c.id} href={`/graph?claim=${encodeURIComponent(c.id)}`} className="rounded-sm border border-border px-2.5 py-1.5 font-ui text-[13px] text-jlt-strong transition-colors hover:bg-jlt-hover">
										<Tex text={c.statement} />
										{c.field && <span className="ml-1.5 text-[11.5px] text-jlt-faint">{c.field}</span>}
									</Link>
								))}
							</div>
						</>}

						<div className="mt-7 flex gap-2">
							{tested.length > 0 && <button type="button" className={quietButton} onClick={() => void lesson.start(`Help me review these ideas, which "${problem.title}" tests.`, tested)}>Review these claims</button>}
							<button type="button" className={quietButton} onClick={() => void lesson.start(askOpening(set.kind, problem, result), tested)}>Ask about this question</button>
						</div>
					</div>
				)}
			</section>
			{lesson.dialog}
		</div>
	);
}
