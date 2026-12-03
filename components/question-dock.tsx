"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import type { ViewReaderRef, NativeQuestionViewState } from "./session-view-readers";
import { ArrowDownIcon, ChevronRightIcon, PlayIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { finishDictation, isDictationActive, joinDictation, useDictationTarget } from "@/components/dictation";
import { useEnterSubmits } from "@/components/enter-submits";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { PathInput, pathInputClassName } from "@/components/path-input";
import { DraftImageStrip, useDraftImages } from "@/components/draft-images";
import { imagesOf } from "@/components/pasted-images";
import { MalformedQuestion } from "@/components/malformed-question";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { QuestionPreview } from "@/components/question-preview";
import { cn } from "@/lib/utils";
import {
	applyAssist,
	assistMode,
	buildAnswer,
	unchangedSinceAttempt,
	toClientQuestion,
	normalizeQuizType,
	CONFIDENCE_STOPS,
	DEFAULT_CONFIDENCE_INDEX,
	emptyDockSelection,
	displayedOptionLetter,
	questionDisplayOptions,
	resolveCorrect,
	toolQuestionKind,
	parseAskInput,
	parseQuizInput,
	parseExplainInput,
	toggleOption,
	toggleOther,
	type AnswerRequest,
	type AskToolInput,
	type DockSelection,
	type ExplainToolInput,
	type AnswerAssist,
	type QuestionAnswerData,
	type QuestionFormDraft,
	type QuestionData,
	type QuestionMode,
	type QuizToolInput,
	type SelectMode,
	type Phase3,
} from "@/src/core";
import type { PrepareBuiltinSubmission } from "./plugin-submission-adapters";
import { CONFIDENCE_COLORS, confidenceRailStyle } from "@/components/confidence-rail";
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
import { QUESTION_PART_ATTRIBUTE, QUESTION_SOURCE_ATTRIBUTE } from "@/components/selection-text";
import { beginLabelPress, labelPressOutcome, type LabelPress } from "@/components/option-label-select";
import { captureReadingPosition, holdAcrossSwitch, restoreReadingPosition, revealFocused, trackReadingPosition, visibleFocused } from "@/components/dock-switch";
import { AnswerAssistStrip, GraderFeedback } from "@/components/answer-assist-strip";
import { CHALLENGE_HINT_UNAVAILABLE, useAnswerAssist, type DockAnswerAssist } from "@/components/use-answer-assist";

export type { QuestionLayoutRequest } from "@/components/use-question-layout";

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

// ─── The question card's static geometry ────────────────────────────────────
// Shared by the card's JSX and by questionCardStandIn below (answered cards
// measure a stand-in of the question card, so both solve the same layout).
const QC_LABEL = "mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground";
const QC_QUESTION = "mb-3 font-medium";
const QC_CONTEXT = "mb-3 text-sm text-muted-foreground";
const QC_OPTION_LIST = "flex flex-col gap-2 pb-2";
const QC_OPTION_ROW = "flex items-center gap-3 rounded-lg border px-3 py-2 text-left text-sm outline-none transition-colors";
const QC_OPTION_MARK = "flex size-4 shrink-0 items-center justify-center border";
const QC_OPTION_LETTER = "text-[0.625rem] font-medium leading-none";
const QC_OTHER_INPUT = "lh-input w-full min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground";
const OTHER_PLACEHOLDER = "Type your own answer…";
// The confidence row has no separator: its padding (CONFIDENCE_ROW_PAD,
// question-layout.ts) centers the slider between the last option (whose
// list ends in 8px) and whatever follows — 8+6 above, 14 below (owner).
const QC_CONFIDENCE_ROW = "flex items-center gap-3";
const QC_CONFIDENCE_LABEL = "shrink-0 text-xs font-medium uppercase tracking-wide";
const QC_CONFIDENCE_TRACK = "relative h-4 min-w-0 flex-1";
// Balanced gaps (owner): the rail is inset 8px in its track on both ends,
// so label→rail is the 12px flex gap + 8px. The slot fits "100%" exactly,
// so rail→"100%" is that same 12px + 8px; shorter values sit CENTERED in
// it, splitting their spare width across both sides.
const QC_CONFIDENCE_VALUE = "w-[4ch] shrink-0 text-center font-mono text-sm tabular-nums";

/** The question card's label: the tool's own name for probe-phase calls; a
 *  challenge and a numeric question by what they are. */
export function questionCardLabel(tool: string | undefined, kind: string, questionType: string | undefined, format?: string): string {
	if (tool === "probe") return "Probe";
	if (tool === "recall") return "Recall";
	if ((kind === "quiz" || kind === "explain") && questionType === "challenge") return "Challenge";
	if (kind === "quiz") return questionType === "predict" ? "Prediction" : "Check";
	if (kind === "explain") return format === "numeric" ? "Numeric" : "Explain";
	return "Question";
}

/** The numeric answer field's placeholder. */
const NUMERIC_PLACEHOLDER = "A number — with its unit if it has one";

/** What an answered card knows of the question it answered. Rendered
 *  content (question, context, option labels) is the card's own LIVE
 *  markdown, cloned — never rendered twice. */
export interface QuestionCardContent {
	label: string;
	kind: "quiz" | "ask";
	multiSelect: boolean;
	/** Containers whose children are the rendered markdown. */
	question: HTMLElement;
	context: HTMLElement | null;
	options: HTMLElement[];
	optionLetters?: readonly (string | undefined)[];
}

/**
 * A detached stand-in of the pending question card's question part, option
 * list and confidence row, built from the same classes as its JSX, for the
 * layout probe: the answered card's layout is then exactly the one the
 * question card had (owner: "exactly when the question card would").
 */
export function questionCardStandIn(doc: Document, c: QuestionCardContent): { question: HTMLElement; options: HTMLElement; confidence: HTMLElement | null } {
	const el = (tag: string, className: string, ...children: (Node | string)[]) => {
		const node = doc.createElement(tag);
		node.className = className;
		node.append(...children);
		return node;
	};
	const contents = (live: HTMLElement) => [...live.childNodes].map((n) => (n instanceof HTMLElement ? cloneWithImageSizes(n) : n.cloneNode(true)));
	const question = el("div", "",
		el("div", QC_LABEL, c.label + (c.multiSelect ? " · select all that apply" : "")),
		el("div", QC_QUESTION, ...contents(c.question)),
	);
	if (c.context) question.append(el("div", QC_CONTEXT, ...contents(c.context)));
	const mark = (round: boolean) => el("span", cn(QC_OPTION_MARK, round ? "rounded-full" : "rounded-sm", "border-muted-foreground/40"));
	const list = el("div", QC_OPTION_LIST);
	for (const [i, option] of c.options.entries()) {
		const icon = mark(!c.multiSelect);
		const letter = c.optionLetters?.[i];
		if (letter) icon.append(el("span", QC_OPTION_LETTER, letter));
		list.append(el("button", QC_OPTION_ROW, icon, el("span", "", ...contents(option))));
	}
	if (c.kind === "quiz") list.append(el("button", cn(QC_OPTION_ROW, "border-dashed"), mark(true), el("span", "", "I don't know")));
	if (c.kind === "ask") {
		const input = el("div", cn(pathInputClassName(true), QC_OTHER_INPUT));
		input.dataset.empty = "true";
		input.dataset.placeholder = OTHER_PLACEHOLDER;
		list.append(el("div", cn(QC_OPTION_ROW, "border-dashed"), mark(!c.multiSelect), input));
	}
	const options = el("div", "", list);
	const confidence = c.kind === "quiz"
		? el("div", CONFIDENCE_ROW_PAD,
			el("div", QC_CONFIDENCE_ROW,
				el("span", QC_CONFIDENCE_LABEL, "Confidence"),
				el("div", QC_CONFIDENCE_TRACK),
				el("span", QC_CONFIDENCE_VALUE, "50%")))
		: null;
	return { question, options, confidence };
}

/**
 * The question dock — a pending quiz/ask REPLACES the chat composer: the
 * persistent bottom blob morphs into the question. Two voices meet here:
 * the teacher's (question, options, explanation) and the learner's —
 * "Your thinking", a labeled composer-twin field for dumping reasoning,
 * with Submit docked inside it exactly like the chat composer's send.
 *
 * The thinking field is the transfer channel of the whole product (wave-2):
 * never called "optional", Enter makes a NEWLINE (it is for dumping — soon
 * dictated, not typed), submission is the button only, and its size scales
 * with the phase (probing stays quick; teaching invites depth). The
 * "Other…" option is an editable option ROW — circle + inline input,
 * styled like its siblings — so picking Other never displaces thinking.
 *
 * Collapse behavior (scroll-up → slim bar) is owned by the DockOverlay in the
 * chat view, which also owns the persistent shell and its height morph. This
 * component is content only. The expanded form stays MOUNTED while collapsed
 * (hidden, not unmounted) so a half-made selection survives scrolling.
 */

export interface QuestionDockProps {
	/** Private click-time view read: no draft save or dictation flush. */
	viewReader?: ViewReaderRef<NativeQuestionViewState>;
	toolName: "quiz" | "probe" | "ask_user_question" | "explain" | "recall";
	toolCallId: string;
	input: QuizToolInput | AskToolInput | ExplainToolInput;
	/** Collapse state, owned by the DockOverlay (it drives the shell's height morph). */
	expanded: boolean;
	/**
	 * Teach-phase check awaiting its reveal (vision §2, W5): while collapsed,
	 * the bar is the "Check your understanding" invitation instead of the
	 * scroll-collapse strip. Owned by the DockOverlay; false once the learner
	 * has revealed (afterwards the normal collapse machine rules apply).
	 */
	reveal?: boolean;
	onExpand: () => void;
	onSubmit: (output: QuestionAnswerData) => void;
	onPrepareSubmission?: PrepareBuiltinSubmission;
	hasPendingInput?: (question: QuestionData) => boolean;
	preparing?: boolean;
	/** Restore only this call's unconfirmed submission after recovery. */
	initialDraft?: QuestionFormDraft;
	onSaveDraft?: (draft: QuestionFormDraft) => void;
	/** Escape in a question field stops dictation (STT wave) — threaded
	 *  from the page that owns the dictation hook. */
	onEscape?: () => void;
	/** The learner's current unsubmitted working (thinking, or the typed
	 *  answer in text mode), kept current for the side thread's nudges. */
	workingRef?: { current: string };
	/** The images pasted into the card and not submitted yet, kept current
	 *  for a pause to ask the teacher (an identical re-pose takes them back). */
	pastedImagesRef?: { current: Pick<QuestionFormDraft, "answerImages" | "thinkingImages"> };
	/** The keyboard machine (wave B) is armed only while the dock is
	 *  expanded — the collapsed bar keeps its native Enter-to-expand. */
	active?: boolean;
	/** Session phase at the question — scales the thinking field: probing
	 *  stays quick (one row), teaching invites dumping (three rows). */
	phase?: Phase3;
	/** Dictation claim (owner 2026-10-03): false while a teach-phase check
	 *  sits UNREVEALED — the reading-thinking field owns dictated speech
	 *  during the reading; the dock reclaims on reveal. Default true (probe
	 *  questions, predictions, old callers). */
	dictationClaim?: boolean;
	/** Compaction is running for this chat (owner round 14): the answer
	 *  POST would block on the server's compaction gate — disable submit
	 *  and say so in the hint row. The server registry is the real gate;
	 *  this is the affordance. */
	compactionRunning?: boolean;
	/** Adaptive layout (Appearance → Adapt question layout); null/absent = off. */
	layoutRequest?: QuestionLayoutRequest | null;
	/** Reports the solved layout (null when off or unmounted). */
	onLayout?: (layout: QuestionLayout | null) => void;
	/** The card's hint list: full width between the question area and the
	 *  form, outside the adaptive layout's measured question part. */
	assistSlot?: ReactNode;
	/** The card's root element once mounted (null on unmount): the viewport
	 *  of the highlight-to-hint toolbar. Passing it also makes the option
	 *  labels selectable text sources of their own: a drag that selects
	 *  label text no longer toggles the option (a plain click still does). */
	onQuestionRoot?: (element: HTMLElement | null) => void;
	/** The question helper that checks a numeric answer, and a challenge's
	 *  answers before one ends it (attempts, hints, Show answer). Absent =
	 *  every answer is submitted as it stands. */
	answerAssist?: DockAnswerAssist;
}

export function QuestionDock({
	viewReader,
	toolName,
	toolCallId,
	input,
	expanded,
	reveal = false,
	onExpand,
	onSubmit,
	onPrepareSubmission,
	hasPendingInput,
	preparing,
	initialDraft,
	onSaveDraft,
	onEscape,
	phase = "probe",
	dictationClaim = true,
	compactionRunning = false,
	workingRef,
	pastedImagesRef,
	layoutRequest,
	onLayout,
	assistSlot,
	onQuestionRoot,
	answerAssist,
}: QuestionDockProps) {
	// The probe-phase names (owner, 2026-10-09) canonicalize onto their
	// teach twins for every dock concern — parse dispatch, labels, kinds:
	// the probe quiz ("probe") is quiz-shaped, the probe free-recall
	// ("recall") is explain-shaped. Old records keep the teach names.
	const canonical =
		toolName === "probe" ? "quiz" : toolName === "recall" ? "explain" : toolName;
	// The chip's display name carries the tool's OWN name (owner
	// 2026-10-09): probe-phase questions label Probe/Recall in the
	// composer; teach tools keep the standing labels.
	const toolLabel = toolName === "probe" ? "Probe" : toolName === "recall" ? "Recall" : undefined;
	// Parse, don't cast (src/core/tool-parts.ts): the model authored this
	// input, and only the schema the tool declared vouches for its shape.
	// The dock mounts on input-available parts (already validated at the
	// bridge), so this is pure defense in depth — but it is STRUCTURAL now:
	// anything that slips through renders the quiet fallback, never a
	// crash on `.map` over model-authored bytes.
	const parsed = useMemo(() =>
		canonical === "quiz" ? parseQuizInput(input) : canonical === "explain" ? parseExplainInput(input) : parseAskInput(input), [canonical, input]);
	if (!parsed) {
		return <MalformedQuestion />;
	}
	const role = canonical === "quiz" || canonical === "explain" ? normalizeQuizType((parsed as { type?: unknown }).type) : undefined;
	const numeric = canonical === "explain" && (parsed as { format?: unknown }).format === "numeric";
	return (
		<>
			{!expanded && (
				<QuestionDockBar
					toolName={canonical}
					question={parsed.question}
					onExpand={onExpand}
					variant={reveal ? "reveal" : "collapsed"}
					toolLabel={toolLabel}
					label={role === "predict" ? "Prediction" : role === "challenge" ? "Challenge" : numeric ? "Numeric" : undefined}
					revealTitle={role === "challenge" ? "Challenge problem" : undefined}
				/>
			)}
			<div className={expanded ? "dock-variant" : "invisible h-0 overflow-hidden"}>
				<QuestionDockForm
					viewReader={viewReader}
					toolName={toolName}
					toolCallId={toolCallId}
					input={parsed}
					phase={phase}
					active={expanded}
					onSubmit={onSubmit}
					onPrepareSubmission={onPrepareSubmission}
					hasPendingInput={hasPendingInput}
					preparing={preparing}
					initialDraft={initialDraft}
					onSaveDraft={onSaveDraft}
					onEscape={onEscape}
					workingRef={workingRef}
					pastedImagesRef={pastedImagesRef}
					dictationClaim={dictationClaim}
					compactionRunning={compactionRunning}
					layoutRequest={layoutRequest}
					onLayout={onLayout}
					assistSlot={assistSlot}
					onQuestionRoot={onQuestionRoot}
					answerAssist={answerAssist}
				/>
			</div>
		</>
	);
}

/** The collapsed strip. Two species (W5): "collapsed" is the scroll minimization
 *  (kind chip + one-liner + Answer ↓); "reveal" is the teach-check invitation —
 *  a distinct, more inviting affordance, because it asks the learner to start
 *  something, not to resume something. */
export function QuestionDockBar({
	toolName,
	question,
	onExpand,
	variant = "collapsed",
	label,
	toolLabel,
	revealTitle = "Check your understanding",
}: {
	toolName: "quiz" | "ask_user_question" | "explain";
	question: string;
	onExpand: () => void;
	variant?: "collapsed" | "reveal";
	/** The kind chip's text (owner 2026-10-03): "Prediction" when a
	 *  predict-type quiz minimizes by scroll — predictions never use the
	 *  reveal variant, but the scroll-collapse strip can still hide them. */
	label?: string;
	/** The chip's TOOL display name (owner 2026-10-09): probe-phase calls
	 *  label Probe/Recall — the phase boundary visible in the composer. */
	toolLabel?: string;
	/** The reveal invitation's title ("Challenge problem" for a challenge). */
	revealTitle?: string;
}) {
	if (variant === "reveal") {
		return (
			<button
				type="button"
				data-testid="teach-check-reveal"
				onClick={onExpand}
				className="dock-variant flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-accent/40"
			>
				<span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
					<PlayIcon className="size-3.5" />
				</span>
				<span className="min-w-0 flex-1">
					<span className="block text-sm font-medium">{revealTitle}</span>
					<span className="block text-xs text-muted-foreground">
						<QuestionPreview>{question}</QuestionPreview>
					</span>
				</span>
				<span className="flex shrink-0 items-center gap-1 text-xs font-medium text-primary">
					Open <ChevronRightIcon className="size-3.5" />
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

/** The expanded question: label, question, options, and the unified bottom row. */
function QuestionDockForm({
	viewReader,
	toolName,
	toolCallId,
	input,
	phase = "probe",
	active,
	onSubmit,
	onPrepareSubmission,
	hasPendingInput,
	preparing,
	initialDraft,
	onSaveDraft,
	onEscape,
	dictationClaim = true,
	compactionRunning = false,
	workingRef,
	pastedImagesRef,
	layoutRequest,
	onLayout,
	assistSlot,
	onQuestionRoot,
	answerAssist,
}: Omit<QuestionDockProps, "expanded" | "onExpand" | "reveal">) {
	const kind = toolQuestionKind(toolName);
	const controller = useOptionalInteractionLayers();
	const rootRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		onQuestionRoot?.(rootRef.current);
		return () => onQuestionRoot?.(null);
	}, [onQuestionRoot]);
	// The press that ends in an option's click, when it began in its label text.
	const labelPress = useRef<LabelPress | null>(null);
	const questionPartRef = useRef<HTMLDivElement>(null);
	const optionsRef = useRef<HTMLDivElement>(null);
	const confidenceRef = useRef<HTMLDivElement>(null);

	// Canonical QuestionData, built once per question. Quiz options are
	// deterministically shuffled (seeded by toolCallId) so position never leaks
	// correctness AND server/client render the same order (hydration-safe);
	// the display order is snapshotted into the answer record at submit time.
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
			// The role (owner 2026-10-03): predict questions gate by it in the
			// view (never collapsed) and the answered card tucks the explanation;
			// a challenge (quiz or explain) labels and lists its attempts.
			questionType: kind === "quiz" || kind === "explain" ? normalizeQuizType((input as { type?: unknown }).type) : undefined,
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
			// The commitment rides the question data (never sent to the
			// client before answering) and snapshots into the answer at submit.
			// One field, reasoning included — no separate explanation
			// (owner ruling 2026-09-27).
			q.committedAnswer = explainInput.correctAnswer;
			if ((explainInput as { format?: unknown }).format === "numeric") q.format = "numeric";
		}
		return q;
	}, [toolCallId, kind, input]);
	// A numeric question keeps the text mode (one typed value) and adds the
	// thinking field; the helper checks such answers, and a challenge's.
	const numeric = qd.format === "numeric";
	const ladder = useAnswerAssist({ mode: assistMode(toolName, input, phase), assist: answerAssist, toolCallId, typed: qd.mode === "text" });
	const checking = ladder.state.status === "checking";

	// The selection state machine lives in question-core (pure, tested):
	// single-select displaces, multi-select coexists — picking the ask
	// "Other…" row in a multi-select must never clear already-picked
	// options, and picking an option must never clear a typed custom answer.
	const [sel, setSel] = useState<DockSelection>(() => initialDraft?.selection ?? emptyDockSelection());
	// The learner's transfer channel — thinking, never "a note".
	const [thinking, setThinking] = useState(initialDraft?.thinking ?? "");
	const [other, setOther] = useState(initialDraft?.other ?? "");
	const [text, setText] = useState(initialDraft?.text ?? "");
	// Mirrors the working out for the side thread (nudges respond to it).
	useEffect(() => {
		if (workingRef) workingRef.current = (numeric ? [text.trim(), thinking.trim()].filter(Boolean).join("\n\n") : qd.mode === "text" ? text : thinking).trim();
	}, [workingRef, qd.mode, numeric, text, thinking]);
	useEffect(() => () => { if (workingRef) workingRef.current = ""; }, [workingRef]);
	/* Refs MIRROR the two dictation-target fields ("nothing gets lost"
	 * round, owner 2026-10-01): the run's flush lands via setState, which
	 * a closure waiting through `await finishDictation()` cannot observe
	 * in time — submit reads these, kept current at every write site. */
	const thinkingTextRef = useRef(initialDraft?.thinking ?? "");
	const answerTextRef = useRef(initialDraft?.text ?? "");
	/* PASTED IMAGES: the card's one multiline field takes them. On a text
	 * question that field is "Your answer" (the answer's images: an answer
	 * may be images alone); otherwise it is "Your thinking". The one-line
	 * fields (Other, a numeric answer) take none. */
	const imageChannel = qd.mode === "text" && !numeric ? "answer" : "thinking";
	const pastedImages = useDraftImages(imageChannel === "answer" ? initialDraft?.answerImages : initialDraft?.thinkingImages);
	const pastedImagesDraft = (): Pick<QuestionFormDraft, "answerImages" | "thinkingImages"> => {
		const images = pastedImages.read();
		return images.length === 0 ? {} : imageChannel === "answer" ? { answerImages: images } : { thinkingImages: images };
	};
	useEffect(() => {
		if (pastedImagesRef) pastedImagesRef.current = pastedImagesDraft();
	});
	useEffect(() => () => { if (pastedImagesRef) pastedImagesRef.current = {}; }, [pastedImagesRef]);
	// Confidence (owner, 2026-10-01): an index into CONFIDENCE_STOPS,
	// resting at 50 — a real coin flip by definition, untouched or
	// deliberate (the same number, the same meaning). The dock unmounts
	// between questions, so each question starts fresh at 50.
	const [confIdx, setConfIdx] = useState<number>(initialDraft?.confidenceIndex ?? DEFAULT_CONFIDENCE_INDEX);
	const selectMode: SelectMode = qd.mode === "multi-select" ? "multi-select" : "single-select";

	// The PRIMARY dictation input (owner, STT round 1): while a question
	// waits, dictated finals land HERE, never in the hidden composer — text
	// mode owns "Your answer", select modes own "Your thinking". The claim
	// is effect-scoped, so the question unmounting releases it and
	// dictation falls back to the composer automatically.
	useDictationTarget(
		useCallback(
			(t: string) => {
				// Ref-first (see the refs block above): the join is computed from
				// the mirror, then both mirrors agree with state — a submit
				// resuming post-finish reads the tail, never a stale closure.
				// A numeric answer is one typed value: speech is his reasoning.
				if (qd.mode === "text" && !numeric) {
					const v = joinDictation(answerTextRef.current, t);
					answerTextRef.current = v;
					setText(v);
				} else {
					const v = joinDictation(thinkingTextRef.current, t);
					thinkingTextRef.current = v;
					setThinking(v);
				}
			},
			[qd.mode, numeric],
		),
		// Released while a teach check sits unrevealed (owner 2026-10-03):
		// the reading-thinking field owns dictated speech during the reading.
		dictationClaim,
	);

	// While the helper checks an answer the card holds still.
	const toggle = (idx: number) => { if (!checking) setSel(toggleOption(selectMode, sel, idx)); };

	const nativeCanSubmit =
		qd.mode === "text"
			? text.trim().length > 0
			: sel.dontKnow || (sel.otherSelected && other.trim().length > 0) || sel.selected.size > 0;

	// A checked answer needs its own: typed text or a selection (drawing-pad
	// ink alone does not do), and after a wrong typed attempt a changed text.
	// A plain text answer may be pasted images alone.
	const canSubmit = ladder.mode !== "none"
		? nativeCanSubmit && !(qd.mode === "text" && unchangedSinceAttempt(text, ladder.lastAttemptText))
		: nativeCanSubmit || (imageChannel === "answer" && pastedImages.images.length > 0) || hasPendingInput?.(qd) === true;
	// The helper must see the question (posing turn saved) and be free.
	const assistHeld = ladder.mode !== "none" && (checking || !answerAssist?.ready || answerAssist.busy);
	const currentQuestion = useRef(qd); currentQuestion.current = qd;
	const mounted = useRef(true);
	useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
	const formValues = useRef({ sel, other, confIdx }); formValues.current = { sel, other, confIdx };
	useLayoutEffect(() => {
		if (!viewReader) return;
		const read = (): NativeQuestionViewState => {
			const { sel, other, confIdx } = formValues.current;
			return { question: qd, draft: { dontKnow: sel.dontKnow,
				values: [...sel.selected].flatMap(index => qd.options[index] ? [qd.options[index]!.value] : []),
				otherSelected: sel.otherSelected, other, text: answerTextRef.current, thinking: thinkingTextRef.current,
				...(kind === "quiz" ? { confidence: CONFIDENCE_STOPS[confIdx] } : {}) } };
		};
		viewReader.current = read;
		return () => { if (viewReader.current === read) viewReader.current = null; };
	}, [viewReader, qd, kind]);
	const viewPresentationKey = JSON.stringify({ ...toClientQuestion(qd), questionType: qd.questionType });
	useLayoutEffect(() => { viewReader?.changed?.(); }, [viewReader, sel, other, text, thinking, confIdx, viewPresentationKey]);
	const submit = () => {
		if (!canSubmit || compactionRunning || preparing) return;
		if (ladder.mode !== "none") {
			if (!assistHeld) void assistSubmit();
			return;
		}
		if (onPrepareSubmission) {
			onPrepareSubmission({ question: qd, isCurrent: () => mounted.current && currentQuestion.current === qd && isInteractionScopeEligible(rootRef.current, controller), capture: captureRequest, captureImages });
			return;
		}
		/* FINISH DICTATION FIRST (owner, 2026-10-01): Enter may arrive while
		 * a run is live with reasoning still in Deepgram's hands. Stop the
		 * run, let the last finals land in the target field, and only then
		 * build the answer — the spoken reasoning is never lost to a
		 * forgotten stop. The field values below come from the REF mirrors
		 * because the flush lands via setState after an await. */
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
			thinking: qd.mode !== "text" || numeric ? thinkingTextRef.current.trim() || undefined : undefined,
			// Always sent on quiz answers (owner: 50 must mean 50, never
			// "untouched"); buildAnswer drops it on "I don't know".
			confidence: kind === "quiz" ? CONFIDENCE_STOPS[confIdx] : undefined,
		};
		// Snapshot before optimistic submission unmounts the form. Ref values
		// include the dictation finals that just landed, unlike stale closures.
		onSaveDraft?.({
			selection: { ...sel, selected: new Set(sel.selected) },
			thinking: thinkingTextRef.current,
			other,
			text: answerTextRef.current,
			confidenceIndex: confIdx,
			...pastedImagesDraft(),
		});
		return req;
	};
	const captureImages = () => {
		const images = imagesOf(pastedImages.read());
		return imageChannel === "answer" ? { answer: images, thinking: [] } : { answer: [], thinking: images };
	};
	const doSubmit = () => {
		if (!canSubmit) return;
		onSubmit(buildAnswer(qd, captureRequest(), toolName));
	};

	/* THE CHECKED ANSWER (numeric questions, challenges): dictation finishes
	 * first, the request is frozen, and the helper checks THAT answer; the
	 * submission that follows carries the frozen request, never a re-read of
	 * fields that may have changed while it was being checked. A wrong
	 * challenge answer that does not end it is an attempt: the selection
	 * clears (thinking stays), a typed answer stays to be edited. */
	const isCurrent = () => mounted.current && currentQuestion.current === qd && isInteractionScopeEligible(rootRef.current, controller);
	const finalSubmit = (frozen: AnswerRequest, helped: AnswerAssist) => {
		// The attempts ride along for the card shown at once; the server
		// stamps its own from the saved entries.
		const assist = ladder.attempts.length > 0 ? { ...helped, attempts: [...ladder.attempts] } : helped;
		// Show answer has no answer to intercept (the plugin path requires one).
		if (assist.gaveUp || !onPrepareSubmission) {
			onSubmit(applyAssist(buildAnswer(qd, assist.gaveUp ? { thinking: frozen.thinking } : frozen, toolName), assist));
			return;
		}
		onPrepareSubmission({ question: qd, isCurrent, capture: () => { captureRequest(); return frozen; }, captureImages, assist });
	};
	// By call id, not object identity: a record sync re-copies the question's
	// input (a new qd) while the same question is still being checked.
	const stillHere = () => mounted.current && currentQuestion.current.id === qd.id;
	const assistSubmit = async () => {
		if (isDictationActive()) await finishDictation();
		if (!stillHere()) return;
		const frozen = captureRequest();
		await ladder.check(frozen, {
			current: stillHere,
			submit: (assist) => finalSubmit(frozen, assist),
			attempted: () => {
				if (qd.mode === "text") return;
				setSel(emptyDockSelection());
				setConfIdx(DEFAULT_CONFIDENCE_INDEX);
				onSaveDraft?.({ selection: emptyDockSelection(), thinking: thinkingTextRef.current, other: formValues.current.other, text: answerTextRef.current, confidenceIndex: DEFAULT_CONFIDENCE_INDEX });
			},
		});
	};
	// Show answer submits directly: it waits for what a submission waits for.
	const showAnswerHeld = checking || !!preparing || compactionRunning || !answerAssist?.ready || answerAssist.busy;
	const showAnswer = async () => {
		if (showAnswerHeld) return;
		if (isDictationActive()) await finishDictation();
		if (!stillHere()) return;
		const frozen = captureRequest();
		ladder.giveUp((assist) => finalSubmit(frozen, assist));
	};

	/* ENTER SUBMITS FROM ANYWHERE (owner round 6, 2026-10-05): the same
	 * law as the practice dock — dictated answers rarely focus the field.
	 * Rides submit() so the dictation-flush law is shared, not forked. */
	useEnterSubmits(submit, rootRef);

	// Selecting Other never clears the thinking field — two channels, the
	// answer and the reasoning behind it, side by side.
	const selectOther = () => setSel(toggleOther(selectMode, sel));

	/* ── The keyboard machine (shortcut wave B, owner rounds 2026-09-17) ──
	   ↑/↓ walk EVERY answerable row in order — options first, then the
	   quiz's "I don't know" or the ask's "Other…" (whichever exists) —
	   CLAMPED at the ends, no wrap (owner: faster to navigate when the
	   walk stops at the last row). Space acts on the walked row exactly
	   like a click (multi toggles, single displaces; Other also focuses
	   its input for typing), Enter submits once an answer exists.
	   Tab toggles FOCUS between the thinking field and the answer rows
	   (owner round 3) — nothing else; Shift+Tab is NOT ours (the global
	   thinking-level cycle owns it). Two guards keep native behavior
	   intact: keys from a TYPING SURFACE keep their meaning (arrows move
	   the caret, space types), and modifier combos are never ours
	   (Alt+arrows cycle sessions — they must not ALSO walk the rows).
	   The listener is document-level and lives only while the dock is
	   expanded — collapsed, the bar's native Enter expands it. */
	const [kbdIdx, setKbdIdx] = useState<number | null>(null);
	const otherInputRef = useRef<HTMLDivElement>(null);
	const thinkingRef = useRef<HTMLDivElement>(null);
	// One row past the options is the trailing row: quiz → don't-know,
	// ask → Other (a question never has both). Text mode (ask/explain)
	// has no rows — the composer IS the answer surface.
	const optionCount = qd.mode === "text" ? 0 : qd.options.length;
	const rowCount = qd.mode === "text" ? 0 : optionCount + 1;

	const kbdAct = (idx: number) => {
		if (checking) return;
		if (idx < optionCount) toggle(idx);
		else if (kind === "quiz")
			setSel((prev) => ({ ...prev, selected: new Set(), otherSelected: false, dontKnow: !prev.dontKnow }));
		else {
			// Space on the ask's Other row (owner refinement round,
			// 2026-09-24): SELECTING it focuses the input for typing, but
			// the Space that DESELECTS an already-selected Other must never
			// drop the user back into the typing field — the core's
			// toggleOther has no single-select off-path (it displaces), so
			// the off-path lives here: clear the pick, keep the typed text,
			// focus stays where it is. Re-selecting is the way back into
			// the field.
			if (sel.otherSelected) setSel((prev) => ({ ...prev, otherSelected: false, dontKnow: false }));
			else {
				otherInputRef.current?.focus();
				selectOther();
			}
		}
	};

	// Focus the walked row's focusable element — the Other row is a div,
	// so its inline input is the focus target there.
	const focusRow = (idx: number) => {
		const row = rootRef.current?.querySelector(`[data-kbdrow="${idx}"]`) as HTMLElement | null;
		if (!row) return;
		const el = (row.querySelector("input, [data-file-path-input]") as HTMLElement | null) ?? row;
		el.focus();
	};

	useEffect(() => {
		if (!active || rowCount === 0) return;
		const onKeyDown = (e: KeyboardEvent) => {
			// Tab is already default-prevented by provider capture; do not
			// treat that as a claim. Eligibility, not focus alone, owns rows.
			if (!isInteractionScopeEligible(rootRef.current, controller)) return;
			const t = e.target as HTMLElement | null;
			// The ask box sits beside the card (not in it): its keys are its own,
			// Tab included (the page's field cycle reaches it).
			if (t?.closest?.("[data-testid='question-ask-box']")) return;
			// A TYPING field is where keys mean text (owner round 4): the
			// thinking/answer fields, search boxes, renames — never a range
			// input, whose focus after a click or drag must not kill the
			// arrow cycling. Everywhere else the arrows act.
			const typing =
				!!t &&
				((t.tagName === "INPUT" && (t as HTMLInputElement).type !== "range") ||
					t.tagName === "TEXTAREA" ||
					t.isContentEditable);
			// Alt/Cmd/Ctrl combos are never ours (Alt+arrows cycle sessions
			// globally — they must not ALSO walk the question rows).
			const modded = e.altKey || e.metaKey || e.ctrlKey;
			// Plain Tab toggles focus: rows → thinking. The confidence
			// slider takes NO focus at all (owner, UI round 2026-10-01) —
			// global ←/→ own its keyboard, so it never joins the chain.
			// Shift+Tab falls through (the global thinking-level cycle owns
			// it), so the shift check matters.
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
			// Keys from a typing surface keep their meaning (arrows move
			// the caret, space types).
			if (typing || modded) return;
			if (e.key === "ArrowDown") {
				e.preventDefault();
				const next = Math.min((kbdIdx ?? -1) + 1, rowCount - 1);
				setKbdIdx(next);
				// Focus follows the walk while the user is IN the rows (Tab
				// put them there) so focused and walked never diverge.
				if (t?.closest?.("[data-kbdrow]")) focusRow(next);
			} else if (e.key === "ArrowUp") {
				e.preventDefault();
				const next = Math.max((kbdIdx ?? rowCount) - 1, 0);
				setKbdIdx(next);
				if (t?.closest?.("[data-kbdrow]")) focusRow(next);
			} else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
				// Global confidence cycling (owner, UI round 2026-10-01): the
				// SAME pattern as ↑/↓ over the rows — works wherever focus
				// sits, no click-in, no focus ring. Dead on "I don't know"
				// (the slider grays out and nothing is sent).
				if (kind !== "quiz" || sel.dontKnow || checking) return;
				e.preventDefault();
				setConfIdx((i) =>
					Math.min(
						CONFIDENCE_STOPS.length - 1,
						Math.max(0, i + (e.key === "ArrowRight" ? 1 : -1)),
					),
				);
				// Confidence scrolls with the options: keep it in view.
				confidenceRef.current?.scrollIntoView({ block: "nearest" });
			} else if (e.key === " ") {
				if (kbdIdx === null) return; // plain Space keeps scrolling the page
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

	// Keep the walked row visible (the question area scrolls internally).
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

	// ADAPTIVE LAYOUT (Appearance → Adapt question layout): solved by the
	// shared hook (components/use-question-layout.ts) — the answered card
	// in the transcript uses the same one. The thinking field is never an
	// input, so typing cannot trigger a re-measure.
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

	// Across a switch the same nodes stay (focus, caret, drags), but the
	// scrolling element changes. Transfer the reading anchor, then give
	// focus priority only if the control was visible before switching.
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

	/* Confidence (owner, 2026-10-01; UI rounds same day): a snapped
		slider below the options and above "Your thinking" — the
		learner's stated probability that his selected answer is
		correct. The thumb's POSITION is the raw fraction; the painted
		RAIL overlays exactly the thumb-center range (inset half a disc
		per side), so 0 and 100 rest flush against the rail's very
		ends. Fill + handle wear the stop's ramp color; SOLID stop
		ticks are background layers behind the fill (empty side only,
		never over the color; 0/100 need no tick — the flush ends say
		them). Keyboard: GLOBAL ←/→ (the ↑/↓ pattern; the ring is gone
		app-wide). Clicking and dragging are native. "I don't know"
		GRAYS it out — the layout holds, no value is sent, the IDK
		signal stands alone. No box of its own (owner, session-appearance-
		layout): right under the options, scrolling with them and sharing
		their padding — in the stacked question area, or in the answer
		column's scroller (owner: the same in both arrangements). */
	const confidenceRow = kind === "quiz" ? (
			<div ref={confidenceRef} data-question-confidence="" className={CONFIDENCE_ROW_PAD}>
				<div className={QC_CONFIDENCE_ROW}>
					<span
						className={cn(
							QC_CONFIDENCE_LABEL,
							sel.dontKnow ? "text-muted-foreground/50" : "text-muted-foreground",
						)}
					>
						Confidence
					</span>
					<div
						className={cn(QC_CONFIDENCE_TRACK, sel.dontKnow && "opacity-40")}
						data-testid="confidence-track"
					>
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
							style={confidenceRailStyle(CONFIDENCE_STOPS[confIdx]!)}
						/>
						<input
							type="range"
							min={0}
							max={100}
							step={1}
							value={CONFIDENCE_STOPS[confIdx]}
							disabled={sel.dontKnow || checking}
							aria-label="Confidence — the probability your selected answer is correct"
							aria-valuetext={`${CONFIDENCE_STOPS[confIdx]} percent`}
							title="The probability your selected answer is correct — 50% is a coin flip. Adjust with ←/→."
							data-testid="confidence-slider"
							onChange={(e) => {
								// Snap to the nearest stop; the rendered VALUE is the stop's own
								// percent, so the thumb always rests at its true fraction (50 =
								// halfway). Keyboard needs no handler here: the dock machine treats
								// a focused range as non-typing (see the guard above) and its ←/→
								// branch preventDefaults, which also cancels the native 1% step.
								const v = Number(e.target.value);
								let best = 0;
								for (let i = 1; i < CONFIDENCE_STOPS.length; i++) {
									if (Math.abs(CONFIDENCE_STOPS[i]! - v) < Math.abs(CONFIDENCE_STOPS[best]! - v)) best = i;
								}
								setConfIdx(best);
							}}
							style={{ color: CONFIDENCE_COLORS[confIdx] }}
							className={cn(
								"absolute inset-0 h-4 w-full cursor-pointer appearance-none bg-transparent outline-none",
								"[&::-webkit-slider-runnable-track]:h-4 [&::-webkit-slider-runnable-track]:bg-transparent",
								"[&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-current",
								"[&::-moz-range-track]:h-4 [&::-moz-range-track]:bg-transparent",
								"[&::-moz-range-thumb]:size-4 [&::-moz-range-thumb]:appearance-none [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-current",
							)}
						/>
					</div>
					<span
						data-testid="confidence-value"
						className={cn(
							// Balanced gaps (owner): the rail is inset 8px in its
							// track on both ends, so label→rail is the 12px flex gap
							// + 8px. The slot fits "100%" exactly, so rail→"100%" is
							// that same 12px + 8px; shorter values sit CENTERED in
							// it, splitting their spare width across both sides.
							QC_CONFIDENCE_VALUE,
							sel.dontKnow && "text-muted-foreground/50",
						)}
					>
						{sel.dontKnow ? "—" : `${CONFIDENCE_STOPS[confIdx]}%`}
					</span>
				</div>
			</div>
	) : null;

	// The question part (label, question, context) and the answer list are
	// shared by both arrangements; the refs feed the layout probe.
	const questionPart = (
		<div ref={questionPartRef} data-question-part="">
			<div className={QC_LABEL}>
				{questionCardLabel(toolName, kind, qd.questionType, qd.format)}
				{qd.mode === "multi-select" && " · select all that apply"}
			</div>
			<div className={QC_QUESTION} {...{ [QUESTION_SOURCE_ATTRIBUTE]: "question", [QUESTION_PART_ATTRIBUTE]: "question" }}>
				<ToolContentResponse>{qd.question}</ToolContentResponse>
			</div>
			{qd.context && (
				<div className={QC_CONTEXT} {...{ [QUESTION_SOURCE_ATTRIBUTE]: "context", [QUESTION_PART_ATTRIBUTE]: "context" }}>
					<ToolContentResponse>{qd.context}</ToolContentResponse>
				</div>
			)}
		</div>
	);
	// Highlight-to-hint watches this card: each option label is a text
	// source of its own (unique id per option) and, unlike a bare button,
	// can start a selection.
	const labelSources = !!onQuestionRoot && kind === "quiz";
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
							// A single-press drag that SELECTS label text (to ask for a hint
							// on it) ends in this click: it must not also toggle the row.
							// Double and triple clicks keep toggling per click, as before.
							onPointerDown={labelSources ? (e) => { labelPress.current = beginLabelPress(e.currentTarget, e.target, e); } : undefined}
							onClick={(e) => {
								const outcome = labelPressOutcome(e.currentTarget, labelPress.current, e);
								labelPress.current = null;
								if (outcome === "selected") return;
								if (outcome === "wobble") e.currentTarget.ownerDocument.defaultView?.getSelection()?.removeAllRanges();
								toggle(i);
							}}
							className={cn(
								QC_OPTION_ROW,
								isSel ? "border-primary bg-accent" : "hover:bg-accent/50",
								i === kbdIdx && !isSel && "ring-1 ring-border bg-accent/40",
							)}
						>
							<span
								className={cn(
									QC_OPTION_MARK,
									qd.mode === "multi-select" ? "rounded-sm" : "rounded-full",
									isSel ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40",
								)}
							>
								{letter ? (
									<span data-option-letter={letter} className={cn(QC_OPTION_LETTER, !isSel && "text-muted-foreground/70")}>
										{letter}
									</span>
								) : isSel && (
									<span className={cn(qd.mode === "multi-select" ? "text-base leading-none" : "size-1.5 rounded-full bg-current")}>
										{qd.mode === "multi-select" ? "✓" : ""}
									</span>
								)}
							</span>
							<span
								{...(labelSources ? { [QUESTION_SOURCE_ATTRIBUTE]: `option:${opt.value}`, [QUESTION_PART_ATTRIBUTE]: "option" } : {})}
								className={labelSources ? "select-text" : undefined}
							>
								<ToolContentResponse>{opt.label}</ToolContentResponse>
								{kind !== "quiz" && opt.description && (
									// Option subtext renders in Source Sans 3 (owner's mockup);
									// the "I don't know" copy stays JetBrains Mono. QUIZ options render
									// NO description (owner ruling 2026-09-26): the model used them to
									// telegraph correctness — the schema dropped the field and old
									// records must not leak either. Same MessageResponse path as the
									// label (owner, 2026-10-12): descriptions are full markdown —
									// LaTeX included — not plain text.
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
						onClick={() => {
							if (!checking) setSel((prev) => ({ ...prev, selected: new Set(), otherSelected: false, dontKnow: !prev.dontKnow }));
						}}
						data-kbdrow={optionCount}
						aria-pressed={sel.dontKnow}
						className={cn(
							// Option-row layout + radio circle (owner); the dashed
							// outline stays — this is the deliberate non-answer.
							QC_OPTION_ROW, "border-dashed",
							sel.dontKnow ? "border-primary text-foreground" : "text-muted-foreground",
							kbdIdx === optionCount && !sel.dontKnow && "ring-1 ring-border bg-accent/40",
						)}
					>
						<span
							className={cn(
								QC_OPTION_MARK, "rounded-full",
								sel.dontKnow
									? "border-primary bg-primary text-primary-foreground"
									: "border-muted-foreground/40",
							)}
						>
							{sel.dontKnow && <span className="size-1.5 rounded-full bg-current" />}
						</span>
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
							sel.otherSelected ? "border-primary bg-accent" : "border-dashed hover:bg-accent/50",
							kbdIdx === optionCount && !sel.otherSelected && "ring-1 ring-border bg-accent/40",
						)}
					>
						<span
							className={cn(
								QC_OPTION_MARK,
								qd.mode === "multi-select" ? "rounded-sm" : "rounded-full",
								sel.otherSelected
									? "border-primary bg-primary text-primary-foreground"
									: "border-muted-foreground/40",
							)}
						>
							{sel.otherSelected && (
								<span className={cn(qd.mode === "multi-select" ? "text-base leading-none" : "size-1.5 rounded-full bg-current")}>
									{qd.mode === "multi-select" ? "✓" : ""}
								</span>
							)}
						</span>
						<PathInput
							ref={otherInputRef}
							singleLine
							value={other}
							onValueChange={(value) => {
								setOther(value);
								// Typing selects the row — displacing in
								// single-select, alongside the siblings in multi.
								setSel((prev) => (prev.otherSelected ? prev : toggleOther(selectMode, prev)));
							}}
							onKeyDown={(e) => {
								if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
								// Esc escapes the typing (owner refinement round,
								// 2026-09-24): focus leaves the input, the row STAYS
								// selected — deselection is the next Space's job, acting
								// on the row — and the arrow walk resumes from this
								// row (kbdIdx pins it). stopPropagation keeps the
								// window chain from reading this Esc as abort-turn.
								if (e.key === "Escape") {
									controller?.claimEscape(e);
									e.preventDefault();
									e.stopPropagation();
									e.currentTarget.blur();
									setKbdIdx(optionCount);
								}
									// Enter submits directly (owner, keyboard round 2026-10-06):
									// the custom answer is a single-line input — no newline
									// to protect, and typing has already selected the row, so
									// the payload is ready. Every Enter (shift or not — nothing
									// else could ever happen in a one-line field) rides the
									// same submit seam as the button, dictation finish-first
									// included.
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
			{/* ONE subtree for both arrangements (identity is what keeps focus,
			    the Other caret, scroll positions and an active drag across a
			    layout switch): only classes and attributes change.
			    STACKED: the outer box is the question area — scrolls internally
			    if very tall, capped by the measured column (--dock-max-h; the old
			    fixed 55dvh cut long questions short — owner round, 2026-10-05);
			    the inner wrappers are display: contents.
			    TWO COLUMNS (Adapt question layout): the question left, the
			    options + confidence right, "Your thinking" full width below. The
			    row caps at --dock-max-h; each column scrolls on its own. No
			    divider: a shorter answer column centers its content vertically.
			    The question track is the flexible one, so while the dock's width
			    morphs the answer column is never clipped. */}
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

			{/* A challenge's earlier attempts and the check's failure notice:
			    full width, outside the adaptive layout's measured parts. */}
			{ladder.mode === "ladder" && (
				<AnswerAssistStrip attempts={ladder.attempts} letterOf={(index) => displayedOptionLetter(qd.optionOrder, index)}>
					{ladder.state.status === "failed" && (
						<div className="flex flex-wrap items-center gap-x-2 pt-1">
							{ladder.state.reason === "hint" && <span data-testid="answer-not-correct" className="text-xs font-medium text-error">Not correct.</span>}
							{ladder.state.reason === "hint" && ladder.state.feedback && <div className="text-xs text-muted-foreground"><GraderFeedback>{ladder.state.feedback}</GraderFeedback></div>}
							<p role="alert" data-testid="answer-check-error" className="text-xs text-destructive">
								{ladder.state.reason === "hint" ? CHALLENGE_HINT_UNAVAILABLE : ladder.state.message}
							</p>
							<Button type="button" variant="ghost" size="xs" data-testid="answer-check-retry" disabled={preparing || answerAssist?.busy} onClick={ladder.retry}>Retry</Button>
						</div>
					)}
				</AnswerAssistStrip>
			)}

			{assistSlot}

			{/* The learner's half of the dock — a composer TWIN: a labeled, bordered
			    field with Submit docked inside, exactly like the chat composer's
			    send. Select modes get "Your thinking" (Enter makes a newline — it
			    is for dumping, soon dictated; the button submits); text mode
			    keeps "Your answer" with Enter-to-submit. A numeric question has
			    both: a one-line answer above, then the thinking field. */}
			<form
				className="border-t border-border/60 p-1.5"
				onSubmit={(e) => {
					e.preventDefault();
					submit();
				}}
			>
				{numeric && (
					<div
						data-testid="numeric-answer-field"
						className="mb-1.5 rounded-[10px] border border-border/70 bg-background/60 transition-colors focus-within:border-primary/50"
					>
						<div className="px-2.5 pt-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Your answer</div>
						<PathInput
							singleLine
							readOnly={checking}
							value={text}
							onValueChange={(value) => {
								answerTextRef.current = value;
								setText(value);
							}}
							onKeyDown={(e) => {
								if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
								if (e.key === "Escape" && onEscape) {
									e.preventDefault();
									e.stopPropagation();
									controller?.claimEscape(e);
									onEscape();
									return;
								}
								// One line: every Enter submits.
								if (e.key === "Enter") {
									e.preventDefault();
									submit();
								}
							}}
							placeholder={NUMERIC_PLACEHOLDER}
							className="lh-input w-full bg-transparent px-2.5 py-2 outline-none placeholder:text-muted-foreground"
						/>
					</div>
				)}
				<div
					data-testid={qd.mode === "text" && !numeric ? "answer-field" : "thinking-field"}
					className="rounded-[10px] border border-border/70 bg-background/60 transition-colors focus-within:border-primary/50"
				>
					<div className="px-2.5 pt-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
						{qd.mode === "text" && !numeric ? "Your answer" : "Your thinking"}
					</div>
					<DraftImageStrip images={pastedImages.images} onRemove={pastedImages.remove} className="px-2.5 pt-1.5" />
					{qd.mode === "text" && !numeric ? (
						<PathInput
							readOnly={checking}
							value={text}
							onValueChange={(value) => {
								answerTextRef.current = value;
								setText(value);
							}}
							onKeyDown={(e) => {
								if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
								// Esc ends dictation (the dictate decisions: click-again
								// or Esc) — stopPropagation claims it (keyboard wave
								// A) so the window chain doesn't also abort a turn.
								if (e.key === "Escape" && onEscape) {
									e.preventDefault();
									e.stopPropagation();
									controller?.claimEscape(e);
									onEscape();
									return;
								}
								// Chat convention: Enter submits, Shift+Enter is a newline;
								// ⌘/Ctrl+Enter also submits (universal across the app).
								if (e.key === "Enter" && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
									e.preventDefault();
									submit();
								}
							}}
							onPasteImages={pastedImages.add}
							placeholder="Type your answer…"
							className="field-sizing-content lh-input max-h-48 min-h-10 w-full resize-none bg-transparent px-2.5 py-2 outline-none placeholder:text-muted-foreground"
						/>
					) : (
						<PathInput
							ref={thinkingRef}
							readOnly={checking}
							value={thinking}
							onValueChange={(value) => {
								thinkingTextRef.current = value;
								setThinking(value);
							}}
							onKeyDown={(e) => {
								if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
								// Esc ends dictation (the dictate decisions: click-again
								// or Esc) — stopPropagation claims it (keyboard wave
								// A) so the window chain doesn't also abort a turn.
								if (e.key === "Escape" && onEscape) {
									e.preventDefault();
									e.stopPropagation();
									controller?.claimEscape(e);
									onEscape();
									return;
								}
								// THE STANDARD CHORD (owner round 5, 2026-10-05): Enter
								// submits, Shift+Enter is a newline, ⌘/Ctrl+Enter works
								// too — identical to the practice dock and the composer.
								if (e.key === "Enter" && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
									e.preventDefault();
									submit();
								}
							}}
							onPasteImages={pastedImages.add}
							placeholder="Why this answer? Whatever comes to mind."
							className={cn(
								"field-sizing-content lh-input max-h-48 w-full resize-none bg-transparent px-2.5 py-2 outline-none placeholder:text-muted-foreground/70",
								// Phase-scaled prominence: teaching invites depth,
								// probing stays quick.
								phase === "teach" ? "min-h-[4.5rem]" : "min-h-10",
							)}
						/>
					)}
					<div className="flex items-center justify-between gap-2 p-1">
						<span aria-hidden className="pl-1.5 text-xs text-muted-foreground">
								{compactionRunning ? "compacting session…" : "↵ submits · ⇧↵ newline"}
						</span>
						{ladder.mode === "ladder" && (
							// A challenge can be ended at any time: the answer shows.
							<Button
								type="button"
								variant="ghost"
								data-testid="show-answer"
								disabled={showAnswerHeld}
								onClick={() => { void showAnswer(); }}
								className="ml-auto h-9 rounded-[6px] px-3 text-sm"
							>
								Show answer
							</Button>
						)}
						<Button
							type="submit"
							data-lh-primary=""
							disabled={!canSubmit || compactionRunning || preparing || assistHeld}
							className={cn(ladder.mode !== "ladder" && "ml-auto", "h-9 rounded-[6px] px-3.5 text-sm font-medium")}
						>
							{checking ? "Checking…" : "Submit answer"}
						</Button>
					</div>
				</div>
			</form>
		</div>
	);
}
