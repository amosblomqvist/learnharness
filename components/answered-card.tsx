"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { CONFIDENCE_LABEL, confidenceChoiceOf } from "@/components/confidence-choice";
import { SubmittedImages } from "./submitted-images";
import { ThinkingBlock } from "@/components/thinking-block";
import { PathText } from "@/components/file-path-chip";
import { cn } from "@/lib/utils";
import { ToolContentResponse } from "@/components/ai-elements/message";
import type { QuestionAnswerData } from "@/src/core";
import { answeredOptionLetters, answerForPresentation, parseAskInput, parseQuizInput } from "@/src/core";
import { useAppearance } from "@/components/settings/appearance";
import { questionCardLabel, questionCardStandIn } from "@/components/question-dock";
import {
	ANSWER_COLUMN_INSET_CSS,
	COLUMN_GAP_CSS,
	layoutFontKey,
	questionCardGeometry,
	rootRem,
} from "@/components/question-layout";
import { useQuestionLayout, type QuestionLayoutRequest } from "@/components/use-question-layout";

/** The nearest scrolling ancestor (the transcript), for "near the screen". */
function scrollParent(el: HTMLElement): HTMLElement | null {
	for (let p = el.parentElement; p; p = p.parentElement) {
		if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) return p;
	}
	return null;
}

/**
 * Static rendering of an answered question (tool part in `output-available`).
 *
 * Quiz answers are GRADED: ✓/✗ marks, the correct answers, and the
 * explanation. Ask answers are NOT graded — a plain record of what was said.
 * (The v1 bug this pins: ask answers must never get quiz grading UI.)
 * Explain answers are graded by the MODEL in its next reply, not by the
 * client — the card reveals his answer, the committed correct answer, and
 * the explanation, with NO verdict chips (owner ruling 2026-09-27).
 */
export function AnsweredCard({ answer: savedAnswer, input, toolCallId, animate = false }: {
	answer: QuestionAnswerData;
	input?: unknown;
	toolCallId?: string;
	/** Just answered while you watch: the grading plays in (the marks pop,
	 *  the other options fade, the verdict and explanation follow).
	 *  History renders still. */
	animate?: boolean;
}) {
	const answer = answerForPresentation(savedAnswer, input);
	const optionLetters = answeredOptionLetters(savedAnswer, input);

	// ADAPT QUESTION LAYOUT on the record (owner, session-appearance-layout):
	// an answered question gets two columns exactly when its question card
	// did — the same solver, measured on a stand-in of the question card
	// (questionCardStandIn) built from this card's own rendered markdown,
	// at the same reference width. The card stays full transcript width:
	// the answer column keeps the question card's width, the question takes
	// the rest. Measured once, the first time the card nears the screen.
	const { appearance } = useAppearance();
	const cardRef = useRef<HTMLDivElement>(null);
	const questionColRef = useRef<HTMLDivElement>(null);
	const questionTextRef = useRef<HTMLDivElement>(null);
	const detailsRef = useRef<HTMLDivElement>(null);
	const optionsRef = useRef<HTMLDivElement>(null);
	const adaptable = appearance.adaptiveQuestions && !!toolCallId && !answer.dismissed && !answer.skipped
		&& (answer.kind === "quiz" || answer.kind === "ask") && (answer.options?.length ?? 0) > 0;
	const [near, setNear] = useState(false);
	const [cardInner, setCardInner] = useState(0);
	const [rem, setRem] = useState(16);
	useEffect(() => {
		const card = cardRef.current;
		if (!adaptable || near || !card) return;
		const io = new IntersectionObserver((entries) => {
			if (entries.some((e) => e.isIntersecting)) setNear(true);
		}, { root: scrollParent(card), rootMargin: "100% 0px" });
		io.observe(card);
		return () => io.disconnect();
	}, [adaptable, near]);
	useEffect(() => {
		const card = cardRef.current;
		if (!adaptable || !near || !card) return;
		// The card's inner width (its padding included, borders not) is the
		// question card's budget in the dock: the same transcript width.
		const measure = () => {
			setCardInner(card.clientWidth);
			setRem(rootRem(card.ownerDocument));
		};
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(card);
		return () => ro.disconnect();
	}, [adaptable, near]);
	const fontKey = layoutFontKey(appearance);
	const geometry = questionCardGeometry(rem);
	const request: QuestionLayoutRequest | null = adaptable && near && cardInner > 0
		? { available: cardInner, base: geometry.base, floor: geometry.floor, key: fontKey }
		: null;
	const multiSelect = (answer.kind === "quiz" ? parseQuizInput(input)?.multiSelect : parseAskInput(input)?.multiSelect) ?? false;
	const label = questionCardLabel(answer.tool, answer.kind, answer.questionType);
	const layout = useQuestionLayout({
		cacheId: `answered|${toolCallId ?? ""}`,
		request,
		identity: toolCallId,
		live: () => {
			const card = cardRef.current;
			const question = questionColRef.current;
			const text = questionTextRef.current;
			if (!card || !question || !text) return null;
			return { root: card, question, options: optionsRef.current, observe: [text, detailsRef.current, optionsRef.current] };
		},
		parts: (live) => {
			const labels = [...(live.options?.querySelectorAll<HTMLElement>("[data-answered-option-label]") ?? [])];
			const standIn = questionCardStandIn(live.root.ownerDocument, {
				label,
				kind: answer.kind === "quiz" ? "quiz" : "ask",
				multiSelect,
				question: questionTextRef.current!,
				context: detailsRef.current,
				options: labels,
				optionLetters: answer.options?.map(({ index }) => optionLetters.get(index)),
			});
			return { root: live.root, ...standIn, media: { question: live.question, options: live.options } };
		},
	});
	const columns = layout?.kind === "columns" ? layout : null;
	const columnStyle: CSSProperties | undefined = columns
		? { gridTemplateColumns: `minmax(0, 1fr) calc(${columns.answer}px - ${ANSWER_COLUMN_INSET_CSS})`, columnGap: COLUMN_GAP_CSS }
		: undefined;

	if (answer.dismissed || answer.skipped) {
		return (
			<div className="rounded-md border bg-card p-4 font-ui text-sm text-jlt-mute">
				<span className="font-prose text-[16px] text-jlt-body">{answer.questionText}</span>
				<span className="ml-2">Skipped</span>
			</div>
		);
	}

	const isQuiz = answer.kind === "quiz";
	const isExplain = answer.kind === "explain";
	const selectedIdx = new Set(answer.answers.map((a) => a.index));
	const correctIdx = new Set(answer.correctIndices ?? []);
	// The question's own context rides the ORIGINAL CALL, not the answer
	// snapshot: the details line and ask-option descriptions re-render from
	// the persisted arguments.
	const askInput = answer.kind === "ask" ? parseAskInput(input) : undefined;
	const parsedDetails = askInput?.details ?? (answer.kind === "quiz" ? parseQuizInput(input)?.details : undefined);
	const descByIndex = new Map((askInput?.options ?? []).map((o, i) => [i + 1, o.description]));
	const verdict = !isQuiz ? null : answer.dontKnow ? "dontknow" : answer.correct ? "correct" : "incorrect";
	const note = answer.thinking ?? answer.note;

	return (
		<>
		{(answer.readingThinking || answer.images?.readingThinking?.length) && (
			<ThinkingBlock testId="reading-thinking-block" label="Your thinking" text={answer.readingThinking ?? ""} images={answer.images?.readingThinking} />
		)}
		<div
			ref={cardRef}
			className={cn("rounded-md border bg-card p-4 text-card-foreground [&>*:last-child]:mb-0", animate && "jlt-graded")}
			data-testid="answered-card"
			data-verdict={verdict ?? undefined}
			data-question-layout={columns ? "columns" : "stacked"}
		>
			<div className={columns ? "grid" : "contents"} style={columnStyle}>
			<div ref={questionColRef} className={columns ? "min-w-0 [&>*:last-child]:mb-0" : "contents"}>
			<div ref={questionTextRef} className="mb-3 font-prose text-[18px] leading-[1.55] text-foreground">
				<ToolContentResponse>{answer.questionText}</ToolContentResponse>
			</div>
			{parsedDetails && (
				<div ref={detailsRef} className="mb-3 font-prose text-[15px] text-jlt-body">
					<ToolContentResponse>{parsedDetails}</ToolContentResponse>
				</div>
			)}
			</div>
			<div className={columns ? "flex min-w-0 flex-col justify-center" : "contents"}>

			{((answer.options?.length ?? 0) > 0 || answer.other) && (
				<div ref={optionsRef} className="flex flex-col gap-1.5">
					{answer.options?.map((opt, i) => {
						const sel = selectedIdx.has(opt.index);
						const key = isQuiz && correctIdx.has(opt.index);
						const wrong = isQuiz && sel && !key;
						const letter = optionLetters.get(opt.index);
						return (
							<div
								key={opt.index}
								data-option-letter={letter ?? undefined}
								data-answer-state={key ? "correct" : wrong ? "wrong" : sel ? "chosen" : "other"}
								className={cn(
									"flex items-center gap-3 rounded-md border px-3 py-2 font-prose text-[16.5px] leading-snug",
									key && "border-ok text-foreground",
									wrong && "border-bad text-foreground",
									sel && !isQuiz && "border-foreground text-foreground",
									!sel && !key && (isQuiz ? "border-border text-jlt-strong opacity-45" : "border-border text-jlt-strong"),
								)}
							>
								<span
									className={cn(
										"flex size-[22px] shrink-0 items-center justify-center rounded-sm border font-mono text-xs",
										key ? "border-ok bg-ok text-background" : wrong ? "border-bad text-bad" : sel ? "border-foreground bg-foreground text-background" : "border-jlt-faint bg-jlt-active text-foreground",
									)}
								>
									{i + 1}
								</span>
								<span data-answered-option-label="" className="min-w-0 flex-1">
									<ToolContentResponse>{opt.label}</ToolContentResponse>
									{descByIndex.get(opt.index) && (
										<ToolContentResponse className="lh-prose block font-ui text-xs text-jlt-mute">
											{descByIndex.get(opt.index)}
										</ToolContentResponse>
									)}
								</span>
								{key && <span aria-label="Correct answer" className="jlt-mark shrink-0 font-ui text-sm font-medium text-ok">✓</span>}
								{wrong && <span aria-label="Wrong" className="jlt-mark shrink-0 font-ui text-sm font-medium text-bad">×</span>}
							</div>
						);
					})}
					{answer.other && (
						<div
							data-testid="answered-other"
							className="flex items-center gap-2 rounded-md border border-foreground px-3 py-2 font-prose text-[16.5px]"
						>
							<span>“<PathText text={answer.other} />”</span>
						</div>
					)}
				</div>
			)}

			{answer.text && (
				<div className="mt-1">
					<div className="mb-1 font-ui text-xs text-jlt-mute">Your answer</div>
					<div className="lh-prose whitespace-pre-wrap rounded-md border border-border bg-background px-3 py-2"><PathText text={answer.text} /></div>
				</div>
			)}
			<SubmittedImages images={answer.images?.answer} />
			{isExplain && answer.committed && (
				<div className="mt-3">
					<div className="mb-1 font-ui text-xs text-jlt-mute">Reference answer</div>
					<div className="rounded-md border border-border bg-background px-3 py-2 font-prose text-[16px] text-jlt-strong">
						<ToolContentResponse>{answer.committed}</ToolContentResponse>
					</div>
				</div>
			)}

			{verdict && (
				<div className="mt-3 flex items-baseline gap-3 border-t border-border pt-3 font-ui" data-testid="answered-verdict">
					{verdict === "correct" && <span className="text-sm font-medium text-ok">Correct</span>}
					{verdict === "incorrect" && <span className="text-sm font-medium text-bad">Incorrect</span>}
					{verdict === "dontknow" && <span className="text-sm font-medium text-jlt-mute">You didn't know</span>}
					{answer.confidence != null && verdict !== "dontknow" && (
						<span className="text-xs text-jlt-mute" data-testid="answered-confidence">
							You said <span className="text-jlt-body">{CONFIDENCE_LABEL[confidenceChoiceOf(answer.confidence)]}</span>
						</span>
					)}
				</div>
			)}
			</div>
			</div>

			{isQuiz && answer.explanation && (
				<div className="mt-2 font-prose text-[16px] leading-[1.6] text-jlt-strong" data-testid="answered-explanation">
					<ToolContentResponse>{answer.explanation}</ToolContentResponse>
				</div>
			)}

			{(note || answer.images?.thinking?.length) && (
				<ThinkingBlock
					testId="your-thinking"
					label="Your note"
					text={note ?? ""}
					images={answer.images?.thinking}
					inCard
				/>
			)}
		</div>
		</>
	);
}
