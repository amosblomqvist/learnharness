"use client";

import type { ReactNode } from "react";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { PathText } from "@/components/file-path-chip";
import type { ChallengeAttempt, QuestionAssistAnswer } from "@/src/core";
import { SOURCE_ATTRIBUTE } from "@/components/selection-text";

/** One earlier answer, as short as it can be said: the option letters he
 *  saw (labels when the options carry no letters), "I don't know", or his
 *  typed words. */
function AttemptAnswer({ answer, letterOf }: { answer: QuestionAssistAnswer; letterOf?: (index: number) => string | undefined }) {
	if (answer.dontKnow) return <span>“I don't know”</span>;
	if (answer.answers?.length) {
		const letters = answer.answers.map((a) => letterOf?.(a.index));
		if (letters.every(Boolean)) return <span data-testid="challenge-attempt-letters">{letters.join(", ")}</span>;
		return (
			<span className="inline-flex flex-wrap gap-x-1">
				{answer.answers.map((a, i) => (
					<ToolContentResponse key={a.value} className="inline [&>p:first-child]:inline [&>p:first-child]:m-0">{`${a.label}${i < answer.answers!.length - 1 ? ";" : ""}`}</ToolContentResponse>
				))}
			</span>
		);
	}
	return <span>“<PathText text={answer.text ?? ""} />”</span>;
}

/** The grader's sentence on a typed answer: markdown and math like a hint,
 *  in the surrounding text's own font and size (the important flags beat the
 *  unlayered prose rule). */
export function GraderFeedback({ children }: { children: string }) {
	return (
		<ToolContentResponse className="inline [font-family:inherit]! [font-size:inherit]! [line-height:inherit]! [&>p:first-child]:inline [&>p:first-child]:m-0">{children}</ToolContentResponse>
	);
}

/**
 * A challenge's earlier wrong attempts, oldest first: what he answered, the
 * grader's sentence on a typed answer, and the hint he was shown after it.
 * The live dock (with its notice row as children) and the answered card
 * both render it, full width and outside the adaptive layout's measured
 * parts. Renders nothing when there is nothing to show.
 */
export function AnswerAssistStrip({ attempts, letterOf, children, className, sourceMessageId }: {
	attempts: readonly ChallengeAttempt[];
	/** The displayed letter of a one-based option position (none for unlettered options). */
	letterOf?: (index: number) => string | undefined;
	/** A row under the attempts (the dock's checking or failure notice). */
	children?: ReactNode;
	className?: string;
	/** The answered card only: the grader's sentence and the hint become
	 *  citable text of this tutor message (his own attempts do not). */
	sourceMessageId?: string;
}) {
	if (attempts.length === 0 && !children) return null;
	const source = sourceMessageId ? { [SOURCE_ATTRIBUTE]: sourceMessageId } : {};
	return (
		<div data-testid="challenge-attempts" className={className ?? "border-t border-border/60 px-4 py-2 text-sm"}>
			{attempts.length > 0 && (
				<ol className="flex flex-col gap-2">
					{attempts.map((attempt, i) => (
						<li key={`${attempt.at}-${i}`} data-testid="challenge-attempt">
							<div className="flex flex-wrap items-baseline gap-x-1.5 text-sm">
								<span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Attempt {i + 1}</span>
								<span className="text-muted-foreground">·</span>
								<AttemptAnswer answer={attempt.answer} letterOf={letterOf} />
								<span className="text-xs text-error">— not correct</span>
							</div>
							{attempt.feedback && <div data-testid="challenge-attempt-feedback" className="text-xs text-muted-foreground" {...source}><GraderFeedback>{attempt.feedback}</GraderFeedback></div>}
							{attempt.hint && (
								<div data-testid="challenge-attempt-hint" className="mt-0.5">
									<span className="mr-1 font-medium text-muted-foreground">Hint:</span>
									<span {...source}><ToolContentResponse className="inline [&>p:first-child]:inline [&>p:first-child]:m-0">{attempt.hint}</ToolContentResponse></span>
								</div>
							)}
						</li>
					))}
				</ol>
			)}
			{children}
		</div>
	);
}
