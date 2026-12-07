"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDownIcon, ArrowRightIcon, PlayIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { finishDictation, isDictationActive, joinDictation, useDictationTarget } from "@/components/dictation";
import { useEnterSubmits } from "@/components/enter-submits";
import { useInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./interaction-scope";
import { PathInput, pathInputClassName } from "@/components/path-input";
import { MalformedQuestion } from "@/components/malformed-question";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { QuestionPreview } from "@/components/question-preview";
import { cn } from "@/lib/utils";
import {
	buildAnswer,
	normalizeQuizType,
	emptyDockSelection,
	displayedOptionLetter,
	questionDisplayOptions,
	resolveCorrect,
	toolQuestionKind,
	toggleOption,
	toggleOther,
	type AnswerRequest,
	type DockSelection,
	type QuestionAnswerData,
	type QuestionFormDraft,
	type QuestionData,
	type QuestionMode,
	type SelectMode,
	type Phase3,
} from "@/src/core";
import {
	parseAskInput,
	parseQuizInput,
	parseExplainInput,
	type AskToolInput,
	type ExplainToolInput,
	type QuizToolInput,
} from "@/src/core/questions";
import { CONFIDENCE_CHOICES, CONFIDENCE_LABEL, DEFAULT_CONFIDENCE_CHOICE, confidenceValue } from "@/components/confidence-choice";
import {
	ANSWER_COLUMN_FRAME,
	ANSWER_OPTIONS_PAD,
	CONFIDENCE_ROW_PAD,
	QUESTION_COLUMN_PAD,
	STACKED_AREA_PAD,
	cloneWithImageSizes,
	type QuestionLayout,
} from "@/components/question-layout";
import { useQuestionLayout, type QuestionLayoutRequest } from "@/components/use-question-layout";
import { captureReadingPosition, holdAcrossSwitch, restoreReadingPosition, revealFocused, trackReadingPosition, visibleFocused } from "@/components/dock-switch";

export interface BuiltinSubmissionCapture {
	question: QuestionData;
	capture(): AnswerRequest;
	isCurrent(): boolean;
}
export type PrepareBuiltinSubmission = (capture: BuiltinSubmissionCapture) => void;
export type PrepareThinkingSubmission = (capture: () => string, onAccepted: (captured: string) => void) => void;

export type { QuestionLayoutRequest } from "@/components/use-question-layout";

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

// Shared with questionCardStandIn, so answered cards solve the same layout as this card.
const QC_QUESTION = "mb-3 font-prose text-[18px] leading-[1.55] text-foreground";
const QC_CONTEXT = "mb-3 font-prose text-[15px] text-jlt-body";
const QC_OPTION_LIST = "flex flex-col gap-1.5 pb-2";
const QC_OPTION_ROW = "flex items-center gap-3 rounded-md border border-border bg-background px-3 py-2 text-left font-prose text-[16.5px] leading-snug text-jlt-strong outline-none transition-[color,background-color,border-color,transform] duration-100 active:scale-[0.995]";
const QC_OPTION_MARK = "flex size-[22px] shrink-0 items-center justify-center rounded-sm border font-mono text-xs transition-[color,background-color,border-color,transform] duration-150";
const QC_OTHER_INPUT = "lh-input w-full min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground";
const OTHER_PLACEHOLDER = "Type your own answer…";
const QC_MULTI_HINT = "-mt-1.5 mb-3 font-ui text-xs text-jlt-mute";
const QC_CONFIDENCE_GROUP = "inline-flex rounded-sm border border-border bg-jlt-sunk p-0.5";
const QC_CONFIDENCE_BUTTON = "rounded-[2px] px-2.5 py-1 font-ui text-xs";

export function questionCardLabel(tool: string | undefined, kind: string, questionType: string | undefined): string {
	if (tool === "probe") return "Probe";
	if (tool === "recall") return "Recall";
	if (kind === "quiz") return questionType === "predict" ? "Prediction" : "Check";
	if (kind === "explain") return "Explain";
	return "Question";
}

// Rendered content is the answered card's own live markdown, cloned, never rendered twice.
export interface QuestionCardContent {
	label: string;
	kind: "quiz" | "ask";
	multiSelect: boolean;
	// Containers whose children are the rendered markdown.
	question: HTMLElement;
	context: HTMLElement | null;
	options: HTMLElement[];
	optionLetters?: readonly (string | undefined)[];
}

// Built from the same classes as the card's JSX, so the answered card's layout is
// exactly the one the question card had.
export function questionCardStandIn(doc: Document, c: QuestionCardContent): { question: HTMLElement; options: HTMLElement; confidence: HTMLElement | null } {
	const el = (tag: string, className: string, ...children: (Node | string)[]) => {
		const node = doc.createElement(tag);
		node.className = className;
		node.append(...children);
		return node;
	};
	const contents = (live: HTMLElement) => [...live.childNodes].map((n) => (n instanceof HTMLElement ? cloneWithImageSizes(n) : n.cloneNode(true)));
	const question = el("div", "", el("div", QC_QUESTION, ...contents(c.question)));
	if (c.multiSelect) question.append(el("div", QC_MULTI_HINT, "Select all that apply"));
	if (c.context) question.append(el("div", QC_CONTEXT, ...contents(c.context)));
	const mark = (n: string) => el("span", cn(QC_OPTION_MARK, "border-jlt-faint bg-jlt-active"), n);
	const list = el("div", QC_OPTION_LIST);
	for (const [i, option] of c.options.entries()) {
		list.append(el("button", QC_OPTION_ROW, mark(String(i + 1)), el("span", "", ...contents(option))));
	}
	if (c.kind === "quiz") list.append(el("button", cn(QC_OPTION_ROW, "border-dashed font-ui text-sm"), mark(""), el("span", "", "I don't know")));
	if (c.kind === "ask") {
		const input = el("div", cn(pathInputClassName(true), QC_OTHER_INPUT));
		input.dataset.empty = "true";
		input.dataset.placeholder = OTHER_PLACEHOLDER;
		list.append(el("div", cn(QC_OPTION_ROW, "border-dashed"), mark(""), input));
	}
	const options = el("div", "", list);
	const confidence = c.kind === "quiz"
		? el("div", CONFIDENCE_ROW_PAD,
			el("div", QC_CONFIDENCE_GROUP,
				...CONFIDENCE_CHOICES.map((choice) => el("span", QC_CONFIDENCE_BUTTON, CONFIDENCE_LABEL[choice]))))
		: null;
	return { question, options, confidence };
}

export interface QuestionDockProps {
	toolName: "quiz" | "probe" | "ask_user_question" | "explain" | "recall";
	toolCallId: string;
	input: QuizToolInput | AskToolInput | ExplainToolInput;
	// Owned by the DockOverlay, which drives the shell's height morph.
	expanded: boolean;
	// A teach-phase check awaiting its reveal: while collapsed, the bar is the
	// "Check your understanding" invitation instead of the scroll-collapse strip.
	reveal?: boolean;
	onExpand: () => void;
	onSubmit: (output: QuestionAnswerData) => void;
	onPrepareSubmission?: PrepareBuiltinSubmission;
	preparing?: boolean;
	// Restore only this call's unconfirmed submission after recovery.
	initialDraft?: QuestionFormDraft;
	onSaveDraft?: (draft: QuestionFormDraft) => void;
	// Escape in a question field stops dictation.
	onEscape?: () => void;
	// The current unsubmitted working, kept current for the side thread's nudges.
	workingRef?: { current: string };
	// Armed only while expanded; the collapsed bar keeps its native Enter-to-expand.
	active?: boolean;
	phase?: Phase3;
	// False while a teach-phase check sits unrevealed: the reading-thinking field
	// owns dictated speech until the reveal.
	dictationClaim?: boolean;
	// Disables submit: the answer POST would block on the server's compaction gate.
	compactionRunning?: boolean;
	// null/absent = off.
	layoutRequest?: QuestionLayoutRequest | null;
	// null when off or unmounted.
	onLayout?: (layout: QuestionLayout | null) => void;
}

export function QuestionDock({
	toolName,
	toolCallId,
	input,
	expanded,
	reveal = false,
	onExpand,
	onSubmit,
	onPrepareSubmission,
	preparing,
	initialDraft,
	onSaveDraft,
	onEscape,
	phase = "probe",
	dictationClaim = true,
	compactionRunning = false,
	workingRef,
	layoutRequest,
	onLayout,
}: QuestionDockProps) {
	// The probe-phase names map onto their teach twins: "probe" is quiz-shaped,
	// "recall" is explain-shaped.
	const canonical =
		toolName === "probe" ? "quiz" : toolName === "recall" ? "explain" : toolName;
	const toolLabel = toolName === "probe" ? "Probe" : toolName === "recall" ? "Recall" : undefined;
	// The model authored this input: parse it, so anything malformed renders the
	// quiet fallback instead of crashing.
	const parsed = useMemo(() =>
		canonical === "quiz" ? parseQuizInput(input) : canonical === "explain" ? parseExplainInput(input) : parseAskInput(input), [canonical, input]);
	if (!parsed) {
		return <MalformedQuestion />;
	}
	// The form stays mounted (hidden) while collapsed so a half-made selection survives scrolling.
	return (
		<>
			{!expanded && (
				<QuestionDockBar
					toolName={canonical}
					question={parsed.question}
					onExpand={onExpand}
					variant={reveal ? "reveal" : "collapsed"}
					toolLabel={toolLabel}
					label={
						(canonical === "quiz" || canonical === "explain") &&
						normalizeQuizType((parsed as { type?: unknown }).type) === "predict"
							? "Prediction"
							: undefined
					}
				/>
			)}
			<div className={expanded ? "dock-variant" : "invisible h-0 overflow-hidden"}>
				<QuestionDockForm
					toolName={toolName}
					toolCallId={toolCallId}
					input={parsed}
					phase={phase}
					active={expanded}
					onSubmit={onSubmit}
					onPrepareSubmission={onPrepareSubmission}
					preparing={preparing}
					initialDraft={initialDraft}
					onSaveDraft={onSaveDraft}
					onEscape={onEscape}
					workingRef={workingRef}
					dictationClaim={dictationClaim}
					compactionRunning={compactionRunning}
					layoutRequest={layoutRequest}
					onLayout={onLayout}
				/>
			</div>
		</>
	);
}

/** "collapsed" is the scroll minimization; "reveal" is the teach-check invitation. */
export function QuestionDockBar({
	toolName,
	question,
	onExpand,
	variant = "collapsed",
	label,
	toolLabel,
}: {
	toolName: "quiz" | "ask_user_question" | "explain";
	question: string;
	onExpand: () => void;
	variant?: "collapsed" | "reveal";
	// "Prediction" for a predict-type quiz collapsed by scroll.
	label?: string;
	toolLabel?: string;
}) {
	if (variant === "reveal") {
		return (
			<button
				type="button"
				data-testid="teach-check-reveal"
				onClick={onExpand}
				className="dock-variant group flex w-full flex-col gap-3 px-5 py-5 text-left transition-colors hover:bg-accent/40"
			>
				<span className="flex items-center gap-3">
					<span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
						<PlayIcon className="size-4" />
					</span>
					<span className="text-base font-medium">Check your understanding</span>
				</span>
				<span className="text-sm text-muted-foreground">
					Read back over the lesson, then open the question when you&apos;re ready.
				</span>
				{/* The whole card is the button; this is its visible call to action. */}
				<span className="flex h-9 items-center gap-1.5 self-end rounded-sm bg-foreground px-4 font-ui text-sm font-medium text-background transition-colors duration-100 group-hover:bg-foreground/90">
					Open question <ArrowRightIcon className="size-4" />
				</span>
			</button>
		);
	}
	return (
		<button
			type="button"
			data-testid="question-dock-bar"
			onClick={onExpand}
			className="dock-variant flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-sm transition-colors hover:bg-accent/40"
		>
			<span className="shrink-0 text-xs font-medium uppercase tracking-wide text-muted-foreground">
				{label ??
							toolLabel ??
							(toolName === "quiz" ? "Check" : toolName === "explain" ? "Explain" : "Question")}
			</span>
			<span className="min-w-0 flex-1 text-muted-foreground">
				<QuestionPreview>{question}</QuestionPreview>
			</span>
			<span className="flex shrink-0 items-center gap-1 text-xs font-medium">
				Answer <ArrowDownIcon className="size-3.5" />
			</span>
		</button>
	);
}

function QuestionDockForm({
	toolName,
	toolCallId,
	input,
	phase = "probe",
	active,
	onSubmit,
	onPrepareSubmission,
	preparing,
	initialDraft,
	onSaveDraft,
	onEscape,
	dictationClaim = true,
	compactionRunning = false,
	workingRef,
	layoutRequest,
	onLayout,
}: Omit<QuestionDockProps, "expanded" | "onExpand" | "reveal">) {
	const kind = toolQuestionKind(toolName);
	const controller = useInteractionLayers();
	const rootRef = useRef<HTMLDivElement>(null);
	const questionPartRef = useRef<HTMLDivElement>(null);
	const optionsRef = useRef<HTMLDivElement>(null);
	const confidenceRef = useRef<HTMLDivElement>(null);

	// Options are shuffled, seeded by toolCallId: position never leaks correctness
	// and server and client render the same order.
	const qd = useMemo<QuestionData>(() => {
		const quizInput = kind === "quiz" ? (input as QuizToolInput) : null;
		const askInput = kind === "ask" ? (input as AskToolInput) : null;
		const explainInput = kind === "explain" ? (input as ExplainToolInput) : null;
		const multi = input instanceof Object && "multiSelect" in input ? input.multiSelect === true : false;
		const mode: QuestionMode =
			kind === "quiz"
				? multi
					? "multi-select"
					: "single-select"
				: askInput?.options?.length
					? multi
						? "multi-select"
						: "single-select"
						: "text";
		const { options: ordered, optionOrder } = questionDisplayOptions(quizInput?.options ?? askInput?.options, kind, multi, toolCallId);
		const q: QuestionData = {
			id: toolCallId,
			kind,
			// Predict questions are never collapsed, and the answered card tucks the explanation.
			questionType: kind === "quiz" ? normalizeQuizType((input as { type?: unknown }).type) : undefined,
			question: input.question,
			context: input.details,
			mode,
			options: ordered,
			optionOrder,
			createdAt: new Date().toISOString(),
		};
		if (quizInput) {
			const resolved = resolveCorrect(quizInput.correctAnswer, ordered);
			if (resolved.error) console.error("[quiz] correctAnswer did not resolve:", resolved.error);
			q.correctIndices = resolved.indices;
			q.explanation = quizInput.explanation;
		}
		if (explainInput) {
			// Never sent to the client before answering; snapshots into the answer at submit.
			q.committedAnswer = explainInput.correctAnswer;
		}
		return q;
	}, [toolCallId, kind, input]);

	// Picking Other in a multi-select must never clear picked options, and picking
	// an option must never clear a typed custom answer.
	const [sel, setSel] = useState<DockSelection>(() => initialDraft?.selection ?? emptyDockSelection());
	const [thinking, setThinking] = useState(initialDraft?.thinking ?? "");
	const [other, setOther] = useState(initialDraft?.other ?? "");
	const [text, setText] = useState(initialDraft?.text ?? "");
	// The side thread's nudges respond to the working.
	useEffect(() => {
		if (workingRef) workingRef.current = (qd.mode === "text" ? text : thinking).trim();
	}, [workingRef, qd.mode, text, thinking]);
	useEffect(() => () => { if (workingRef) workingRef.current = ""; }, [workingRef]);
	// Dictation flushes land via setState, which a closure awaiting finishDictation()
	// can't observe in time; submit reads these, kept current at every write.
	const thinkingTextRef = useRef(initialDraft?.thinking ?? "");
	const answerTextRef = useRef(initialDraft?.text ?? "");
	// The dock unmounts between questions, so each question starts fresh.
	const [confIdx, setConfIdx] = useState<number>(() => {
		const stored = initialDraft?.confidenceIndex;
		return stored !== undefined && stored >= 0 && stored < CONFIDENCE_CHOICES.length ? stored : CONFIDENCE_CHOICES.indexOf(DEFAULT_CONFIDENCE_CHOICE);
	});
	const confidencePercent = (idx: number) => confidenceValue(CONFIDENCE_CHOICES[idx]!, qd.options.length);
	const selectMode: SelectMode = qd.mode === "multi-select" ? "multi-select" : "single-select";

	// While a question waits, dictation lands here, never in the hidden composer.
	// The claim is effect-scoped, so unmounting falls back to the composer.
	useDictationTarget(
		useCallback(
			(t: string) => {
					// Ref-first, so a submit resuming after finishDictation reads the tail.
				if (qd.mode === "text") {
					const v = joinDictation(answerTextRef.current, t);
					answerTextRef.current = v;
					setText(v);
				} else {
					const v = joinDictation(thinkingTextRef.current, t);
					thinkingTextRef.current = v;
					setThinking(v);
				}
			},
			[qd.mode],
		),
		// The reading-thinking field owns dictation while a teach check is unrevealed.
		dictationClaim,
	);

	const toggle = (idx: number) => setSel(toggleOption(selectMode, sel, idx));

	const canSubmit =
		qd.mode === "text"
			? text.trim().length > 0
			: sel.dontKnow || (sel.otherSelected && other.trim().length > 0) || sel.selected.size > 0;

	const currentQuestion = useRef(qd); currentQuestion.current = qd;
	const mounted = useRef(true);
	useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
	const formValues = useRef({ sel, other, confIdx }); formValues.current = { sel, other, confIdx };
	const submit = () => {
		if (!canSubmit || compactionRunning || preparing) return;
		if (onPrepareSubmission) {
			onPrepareSubmission({ question: qd, isCurrent: () => mounted.current && currentQuestion.current === qd && isInteractionScopeEligible(rootRef.current, controller), capture: captureRequest });
			return;
		}
		// Finish dictation first so the last finals land before the answer is built.
		if (!isDictationActive()) {
			doSubmit();
			return;
		}
		void finishDictation().then(doSubmit);
	};
	const captureRequest = (): AnswerRequest => {
		const { sel, other, confIdx } = formValues.current;
		const req: AnswerRequest = {
			dontKnow: sel.dontKnow,
			values: [...sel.selected].map((i) => qd.options[i]!.value),
			other: sel.otherSelected ? other : undefined,
			text: qd.mode === "text" ? answerTextRef.current : undefined,
			thinking: qd.mode !== "text" ? thinkingTextRef.current.trim() || undefined : undefined,
			// Always sent on quiz answers so 50 means 50, not "untouched";
			// buildAnswer drops it on "I don't know".
			confidence: kind === "quiz" ? confidencePercent(confIdx) : undefined,
		};
		// Snapshot before optimistic submission unmounts the form. Refs include
		// the dictation finals that just landed.
		onSaveDraft?.({
			selection: { ...sel, selected: new Set(sel.selected) },
			thinking: thinkingTextRef.current,
			other,
			text: answerTextRef.current,
			confidenceIndex: confIdx,
		});
		return req;
	};
	const doSubmit = () => {
		if (!canSubmit) return;
		onSubmit(buildAnswer(qd, captureRequest(), toolName));
	};

	// Enter submits from anywhere: dictated answers rarely focus the field.
	useEnterSubmits(submit, rootRef);

	const selectOther = () => setSel(toggleOther(selectMode, sel));

	// ↑/↓ walk every answerable row, clamped (no wrap); Space acts like a click;
	// Tab toggles focus between the thinking field and the rows. Shift+Tab belongs
	// to the global thinking-level cycle and Alt+arrows cycle sessions.
	const [kbdIdx, setKbdIdx] = useState<number | null>(null);
	const otherInputRef = useRef<HTMLDivElement>(null);
	const thinkingRef = useRef<HTMLDivElement>(null);
	// The trailing row is quiz → "I don't know", ask → Other (never both).
	const optionCount = qd.mode === "text" ? 0 : qd.options.length;
	const rowCount = qd.mode === "text" ? 0 : optionCount + 1;

	const kbdAct = (idx: number) => {
		if (idx < optionCount) toggle(idx);
		else if (kind === "quiz")
			setSel((prev) => ({ ...prev, selected: new Set(), otherSelected: false, dontKnow: !prev.dontKnow }));
		else {
				// Deselect without focusing the input: toggleOther has no single-select
				// off-path (it displaces). The typed text is kept.
			if (sel.otherSelected) setSel((prev) => ({ ...prev, otherSelected: false, dontKnow: false }));
			else {
				otherInputRef.current?.focus();
				selectOther();
			}
		}
	};

	// The Other row is a div, so its inline input is the focus target.
	const focusRow = (idx: number) => {
		const row = rootRef.current?.querySelector(`[data-kbdrow="${idx}"]`) as HTMLElement | null;
		if (!row) return;
		const el = (row.querySelector("input, [data-file-path-input]") as HTMLElement | null) ?? row;
		el.focus();
	};

	useEffect(() => {
		if (!active || rowCount === 0) return;
		const onKeyDown = (e: KeyboardEvent) => {
			// Tab is already default-prevented by provider capture; don't treat
			// that as a claim.
			if (!isInteractionScopeEligible(rootRef.current, controller)) return;
			const t = e.target as HTMLElement | null;
			// A range input is not a typing field: focus after a click or drag
			// must not kill the arrow cycling.
			const typing =
				!!t &&
				((t.tagName === "INPUT" && (t as HTMLInputElement).type !== "range") ||
					t.tagName === "TEXTAREA" ||
					t.isContentEditable);
			const modded = e.altKey || e.metaKey || e.ctrlKey;
			// Shift+Tab falls through to the global thinking-level cycle.
			if (e.key === "Tab" && !e.shiftKey && !modded) {
				e.preventDefault();
				e.stopPropagation();
				if (t?.closest?.("[data-kbdrow]")) thinkingRef.current?.focus();
				else {
					const idx = kbdIdx ?? 0;
					setKbdIdx(idx);
					focusRow(idx);
				}
				return;
			}
			if (typing || modded) return;
			if (e.key === "ArrowDown") {
				e.preventDefault();
				const next = Math.min((kbdIdx ?? -1) + 1, rowCount - 1);
				setKbdIdx(next);
				// Focus follows the walk while the user is in the rows, so the two never diverge.
				if (t?.closest?.("[data-kbdrow]")) focusRow(next);
			} else if (e.key === "ArrowUp") {
				e.preventDefault();
				const next = Math.max((kbdIdx ?? rowCount) - 1, 0);
				setKbdIdx(next);
				if (t?.closest?.("[data-kbdrow]")) focusRow(next);
			} else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
				// Confidence cycles globally, wherever focus sits; dead on "I don't know".
				if (kind !== "quiz" || sel.dontKnow) return;
				e.preventDefault();
				setConfIdx((i) =>
					Math.min(
						CONFIDENCE_CHOICES.length - 1,
						Math.max(0, i + (e.key === "ArrowRight" ? 1 : -1)),
					),
				);
				confidenceRef.current?.scrollIntoView({ block: "nearest" });
			} else if (/^[1-9]$/.test(e.key) && Number(e.key) <= optionCount) {
				e.preventDefault();
				const idx = Number(e.key) - 1;
				setKbdIdx(idx);
				toggle(idx);
			} else if (e.key === " ") {
				if (kbdIdx === null) return; // Plain Space keeps scrolling the page.
				e.preventDefault();
				kbdAct(kbdIdx);
			} else if (e.key === "Enter") {
				if (kbdIdx === null || !canSubmit) return;
				e.preventDefault();
				submit();
			}
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	});

	// The question area scrolls internally.
	useEffect(() => {
		if (kbdIdx === null) return;
		rootRef.current
			?.querySelector(`[data-kbdrow="${kbdIdx}"]`)
			?.scrollIntoView({ block: "nearest" });
	}, [kbdIdx]);

	const switchPosition = useRef<{ anchors: ReturnType<typeof captureReadingPosition>; focused: Element | null } | null>(null);
	const readingPosition = useRef<{ id: string; anchors: ReturnType<typeof captureReadingPosition> } | null>(null);
	const holdingPosition = useRef(false);
	const trackPosition = layoutRequest != null;
	useIsoLayoutEffect(() => {
		const question = questionPartRef.current;
		if (!trackPosition || !question) return;
		return trackReadingPosition(question, () => optionsRef.current, (anchors) => {
			if (!holdingPosition.current) readingPosition.current = { id: qd.id, anchors };
		});
	}, [trackPosition, qd.id]);

	// The thinking field is never an input to the layout, so typing never re-measures.
	const layout = useQuestionLayout({
		cacheId: qd.id,
		request: layoutRequest ?? null,
		identity: qd,
		live: () => {
			const root = rootRef.current;
			const question = questionPartRef.current;
			if (!root || !question) return null;
			return { root, question, options: optionsRef.current, observe: [question, optionsRef.current] };
		},
		parts: (live) => ({ root: live.root, question: live.question, options: live.options, confidence: confidenceRef.current }),
		onLayout,
		onSwitch: (_, to) => {
			const question = questionPartRef.current;
			const saved = readingPosition.current;
			const anchors = saved?.id === qd.id ? saved.anchors : question ? captureReadingPosition(question, optionsRef.current, to?.kind === "columns") : [];
			const root = rootRef.current;
			switchPosition.current = {
				anchors: to?.kind === "columns" ? anchors : anchors.filter((a) => a.edge === "top" && a.section === question),
				focused: root && visibleFocused(root),
			};
		},
	});
	const columns = layout?.kind === "columns" ? layout : null;

	// Across a switch the same nodes stay but the scrolling element changes:
	// transfer the reading anchor, and give focus priority only if it was visible.
	const arrangement = columns ? "columns" : "stacked";
	useIsoLayoutEffect(() => {
		const root = rootRef.current;
		const position = switchPosition.current;
		switchPosition.current = null;
		if (!position || !root) return;
		const { anchors, focused } = position;
		if (!anchors.length && !focused) return;
		holdingPosition.current = true;
		return holdAcrossSwitch(root, () => {
			restoreReadingPosition(anchors);
			if (focused && root.ownerDocument.activeElement === focused) revealFocused(root);
		}, { onStop: () => { holdingPosition.current = false; } });
	}, [arrangement, qd.id]);

	const confidenceRow = kind === "quiz" ? (
			<div ref={confidenceRef} data-question-confidence="" className={CONFIDENCE_ROW_PAD}>
				<div
					role="group"
					aria-label="How sure are you?"
					data-testid="confidence-choice"
					className={cn(QC_CONFIDENCE_GROUP, sel.dontKnow && "pointer-events-none opacity-40")}
				>
					{CONFIDENCE_CHOICES.map((choice, i) => (
						<button
							key={choice}
							type="button"
							aria-pressed={confIdx === i}
							data-testid={`confidence-${choice}`}
							disabled={sel.dontKnow}
							onClick={() => setConfIdx(i)}
							className={cn(
								QC_CONFIDENCE_BUTTON, "transition-colors duration-100",
								confIdx === i ? "bg-jlt-active text-foreground" : "text-jlt-mute hover:text-foreground",
							)}
						>
							{CONFIDENCE_LABEL[choice]}
						</button>
					))}
				</div>
			</div>
	) : null;

	const questionPart = (
		<div ref={questionPartRef} data-question-part="">
			<div className={QC_QUESTION}>
					<ToolContentResponse>{qd.question}</ToolContentResponse>
				</div>
				{qd.mode === "multi-select" && <div className={QC_MULTI_HINT}>Select all that apply</div>}
			{qd.context && (
				<div className={QC_CONTEXT}>
					<ToolContentResponse>{qd.context}</ToolContentResponse>
				</div>
			)}
		</div>
	);
	const optionList = qd.mode === "text" ? null : (
		<div ref={optionsRef} data-question-options="">
			<div className={QC_OPTION_LIST} role={qd.mode === "multi-select" ? "group" : "radiogroup"}>
				{qd.options.map((opt, i) => {
					const isSel = sel.selected.has(i);
					const letter = displayedOptionLetter(qd.optionOrder, i + 1);
					return (
						<button
							key={opt.value}
							type="button"
							role={qd.mode === "multi-select" ? "checkbox" : "radio"}
							aria-checked={isSel}
							data-kbdrow={i}
							onClick={() => toggle(i)}
							data-option-letter={letter ?? undefined}
							className={cn(
								QC_OPTION_ROW,
								isSel ? "border-foreground text-foreground" : "hover:border-jlt-faint hover:bg-jlt-hover",
								i === kbdIdx && !isSel && "border-jlt-faint bg-jlt-hover",
							)}
						>
							<span
								data-option-number={i + 1}
								className={cn(
									QC_OPTION_MARK,
									isSel ? "border-foreground bg-foreground text-background" : "border-jlt-faint bg-jlt-active text-foreground",
								)}
							>
								{i + 1}
							</span>
							<span>
								<ToolContentResponse>{opt.label}</ToolContentResponse>
								{kind !== "quiz" && opt.description && (
									// Quiz options never show descriptions: the model used them to
									// telegraph correctness, and old records still have them.
									<ToolContentResponse className="lh-prose block text-xs text-muted-foreground">
										{opt.description}
									</ToolContentResponse>
								)}
							</span>
						</button>
					);
				})}

				{kind === "quiz" && (
					<button
						type="button"
						onClick={() =>
							setSel((prev) => ({ ...prev, selected: new Set(), otherSelected: false, dontKnow: !prev.dontKnow }))
						}
						data-kbdrow={optionCount}
						aria-pressed={sel.dontKnow}
						className={cn(
							QC_OPTION_ROW, "border-dashed font-ui text-sm",
							sel.dontKnow ? "border-foreground text-foreground" : "text-jlt-mute hover:bg-jlt-hover",
							kbdIdx === optionCount && !sel.dontKnow && "bg-jlt-hover",
						)}
					>
						<span
							className={cn(
								QC_OPTION_MARK, "border-dashed",
								sel.dontKnow ? "border-foreground bg-foreground text-background" : "border-jlt-faint",
							)}
						/>
						<span>I don't know</span>
					</button>
				)}

				{kind === "ask" && (
					<div
						role={qd.mode === "multi-select" ? "checkbox" : "radio"}
						aria-checked={sel.otherSelected}
						data-testid="other-option"
						data-kbdrow={optionCount}
						onClick={selectOther}
						className={cn(
							QC_OPTION_ROW,
							sel.otherSelected ? "border-foreground text-foreground" : "border-dashed hover:bg-jlt-hover",
							kbdIdx === optionCount && !sel.otherSelected && "bg-jlt-hover",
						)}
					>
						<span
							className={cn(
								QC_OPTION_MARK, "border-dashed",
								sel.otherSelected ? "border-foreground bg-foreground text-background" : "border-jlt-faint",
							)}
						>
							{sel.otherSelected && qd.mode === "multi-select" ? "✓" : null}
						</span>
						<PathInput
							ref={otherInputRef}
							singleLine
							value={other}
							onValueChange={(value) => {
								setOther(value);
								setSel((prev) => (prev.otherSelected ? prev : toggleOther(selectMode, prev)));
							}}
							onKeyDown={(e) => {
								if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
								// Esc leaves the input but keeps the row selected, and the arrow
								// walk resumes from it. stopPropagation stops abort-turn.
								if (e.key === "Escape") {
									controller.claimEscape(e);
									e.preventDefault();
									e.stopPropagation();
									e.currentTarget.blur();
									setKbdIdx(optionCount);
								}
									if (e.key === "Enter") {
										e.preventDefault();
										submit();
									}
							}}
							placeholder={OTHER_PLACEHOLDER}
							className={QC_OTHER_INPUT}
							onClick={(e) => e.stopPropagation()}
						/>
					</div>
				)}
			</div>
		</div>
	);

	return (
		<div ref={rootRef} data-testid="question-dock" data-question-layout={columns ? "columns" : "stacked"} className="relative">
			{/* One subtree for both arrangements keeps focus, the Other caret, scroll
			    and drags across a switch. The question track is the flexible one, so
			    the answer column never clips while the dock's width morphs. */}
			<div
				data-dock-height-region={columns ? "" : undefined}
				data-dock-scroll-area={columns ? undefined : ""}
				data-session-find-root=""
				data-testid={columns ? "question-columns" : undefined}
				className={columns ? "grid" : cn("max-h-[var(--dock-max-h,55dvh)] overflow-y-auto", STACKED_AREA_PAD)}
				style={columns ? { gridTemplateColumns: `minmax(0, 1fr) ${columns.answer}px` } : undefined}
			>
				<div
					data-dock-scroll-area={columns ? "" : undefined}
					className={columns ? cn("max-h-[var(--dock-max-h,55dvh)] min-w-0 overflow-y-auto", QUESTION_COLUMN_PAD) : "contents"}
				>
					{questionPart}
				</div>
				<div className={columns ? cn("max-h-[var(--dock-max-h,55dvh)] min-h-0 min-w-0", ANSWER_COLUMN_FRAME) : "contents"}>
					<div
						data-dock-scroll-area={columns ? "" : undefined}
						className={columns ? cn("flex min-h-0 flex-col overflow-y-auto", ANSWER_OPTIONS_PAD) : "contents"}
					>
						{optionList}
						{confidenceRow}
					</div>
				</div>
			</div>

			<form
				className="flex items-end gap-2 border-t border-border px-3 py-2.5"
				onSubmit={(e) => {
					e.preventDefault();
					submit();
				}}
			>
				<div
					data-testid={qd.mode === "text" ? "answer-field" : "thinking-field"}
					className="min-w-0 flex-1 rounded-sm border border-border bg-background transition-colors focus-within:border-jlt-mute"
				>
					{qd.mode === "text" ? (
						<PathInput
							value={text}
							onValueChange={(value) => {
								answerTextRef.current = value;
								setText(value);
							}}
							onKeyDown={(e) => {
								if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
								// stopPropagation keeps the window chain from also aborting a turn.
								if (e.key === "Escape" && onEscape) {
									e.preventDefault();
									e.stopPropagation();
									controller.claimEscape(e);
									onEscape();
									return;
								}
								if (e.key === "Enter" && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
									e.preventDefault();
									submit();
								}
							}}
							placeholder="Type your answer"
							className="field-sizing-content lh-input max-h-48 min-h-9 w-full resize-none bg-transparent px-2.5 py-1.5 outline-none placeholder:text-jlt-faint"
						/>
					) : (
						<PathInput
							ref={thinkingRef}
							value={thinking}
							onValueChange={(value) => {
								thinkingTextRef.current = value;
								setThinking(value);
							}}
							onKeyDown={(e) => {
								if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
								// stopPropagation keeps the window chain from also aborting a turn.
								if (e.key === "Escape" && onEscape) {
									e.preventDefault();
									e.stopPropagation();
									controller.claimEscape(e);
									onEscape();
									return;
								}
								if (e.key === "Enter" && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
									e.preventDefault();
									submit();
								}
							}}
							placeholder="Why? (optional)"
							className="field-sizing-content lh-input jlt-ui-input max-h-48 min-h-9 w-full resize-none bg-transparent px-2.5 py-1.5 outline-none placeholder:text-jlt-faint"
						/>
					)}
					</div>
				{(toolName === "probe" || toolName === "recall") && (
					<Button
						type="button"
						variant="ghost"
						disabled={compactionRunning || preparing}
						onClick={() => onSubmit(buildAnswer(qd, { skipped: true }, toolName))}
						className="h-9 shrink-0 rounded-sm px-3.5 font-ui text-sm text-jlt-mute"
					>
						Skip: start from the basics
					</Button>
				)}
				<Button
					type="submit"
					disabled={!canSubmit || compactionRunning || preparing}
					title={compactionRunning ? "Compacting the session" : undefined}
					className="h-9 shrink-0 rounded-sm px-3.5 font-ui text-sm font-medium"
				>
					Submit ↵
				</Button>
			</form>
		</div>
	);
}
