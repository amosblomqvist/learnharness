"use client";

import { choiceLetter, practiceSubtitle, type PracticeSet } from "@/src/core";
import { MathInline, MathText } from "./math-text";

/** The set as a printed page (the PDF's content, typeset with KaTeX). */
export function PaperView({ set }: { set: Pick<PracticeSet, "title" | "kind" | "problems" | "config"> }) {
	return (
		<article data-testid="practice-paper" className="jlt-paper mx-auto w-full max-w-[44rem] rounded-[2px] px-12 py-11">
			<h2 className="text-center text-[22px] leading-8">{set.title}</h2>
			<p className="jlt-paper-sub mb-6 text-center text-[13px] italic">{practiceSubtitle(set)}</p>
			{set.problems.map((p) => (
				<section key={p.n} className="mb-5" data-testid="paper-problem">
					<div className="flex gap-2">
						<span className="shrink-0 font-bold">{p.n}.</span>
						<div className="min-w-0 flex-1">
							{set.kind === "exam" && <span className="jlt-paper-sub float-right ml-3 text-[13px]">{`${p.points} ${p.points === 1 ? "pt" : "pts"}`}</span>}
							<MathText text={p.statement} />
							{p.type === "multi" && <p className="mt-1 italic">Select all that apply.</p>}
							{p.choices && (
								<ol className="mt-1.5 flex flex-col gap-0.5">
									{p.choices.map((c, i) => <li key={i} className="flex gap-2"><span>({choiceLetter(i)})</span><MathInline text={c} /></li>)}
								</ol>
							)}
						</div>
					</div>
				</section>
			))}
		</article>
	);
}
