"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import type { ViewReaderRef, NativeQuestionViewState } from "./session-view-readers";
import { ArrowDownIcon, ChevronRightIcon, PlayIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { finishDictation, isDictationActive, joinDictation, useDictationTarget } from "@/components/dictation";
import { useEnterSubmits } from "@/components/enter-submits";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible, isShownOnPage, isPluginWidgetLocalKey } from "./plugin-input-focus";
import { flashFocus } from "./arrival-flash";
import { isFocusedThinSelectKey } from "./thin-select-keys";
import { composingQuestionKey, pluginQuestionKeySuppressed } from "./plugin-question-keys";
import { rightPanelOrigin } from "./right-panel-state";
import { claimHeldKey } from "./held-keys";
import { usePlugins } from "./plugins";
import { dispatchPluginActionShortcut } from "./plugin-shortcuts";
import { PathInput, pathInputClassName } from "@/components/path-input";
import { MalformedQuestion } from "@/components/malformed-question";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { QuestionPreview } from "@/components/question-preview";
import { cn } from "@/lib/utils";
import {
	buildAnswer,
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
	type QuestionAnswerData,
	type QuestionFormDraft,
	type QuestionData,
	type QuestionMode,
	type QuizToolInput,
	type SelectMode,
	type Phase3,
	isTypingSurface,
	keyOrigin,
} from "@/src/core";
import type { PrepareBuiltinSubmission } from "./plugin-submission-adapters";
import { useSavedDraft } from "./saved-draft";
import { LearnerImageStrip, useLearnerImageClipboard } from "./learner-image-clipboard";
import type { ClipboardImageDraft } from "./clipboard-images";
import { ConfidenceControl, QC_CONFIDENCE_ROW, QC_CONFIDENCE_LABEL, QC_CONFIDENCE_TRACK, QC_CONFIDENCE_VALUE } from "@/components/confidence-rail";
import { QuestionOptionRow, QuestionOptionMark, QC_OPTION_LIST, QC_OPTION_ROW, QC_OPTION_MARK, QC_OPTION_LABEL, QC_OPTION_LETTER } from "@/components/question-option-presentation";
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

export type { QuestionLayoutRequest } from "@/components/use-question-layout";

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

// ─── The question card's static geometry ────────────────────────────────────
// Shared by the card's JSX and by questionCardStandIn below (answered cards
// measure a stand-in of the question card, so both solve the same layout).
const QC_LABEL = "mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground";
const QC_QUESTION = "mb-3 font-medium";
const QC_CONTEXT = "mb-3 text-sm text-muted-foreground";
// The scroll frame is shared with the empty layout stand-in. An emptied
// probe clone never scrolls, even if it copied the live frame's overflow flag.
const QC_OTHER_FRAME = "max-h-48 min-w-0 flex-1 data-[overflowing]:has-[>[data-empty=false]]:overflow-x-hidden data-[overflowing]:has-[>[data-empty=false]]:overflow-y-auto";
const QC_OTHER_INPUT = "lh-input overflow-visible bg-transparent";
const OTHER_PLACEHOLDER = "Type your own answer…";

/** The question card's label: the tool's own name for probe-phase calls. */
export function questionCardLabel(tool: string | undefined, kind: string, questionType: string | undefined): string {
	if (tool === "probe") return "Probe";
	if (tool === "recall") return "Recall";
	if (kind === "quiz") return questionType === "predict" ? "Prediction" : "Check";
	if (kind === "explain") return "Explain";
	return "Question";
}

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
		list.append(el("button", QC_OPTION_ROW, icon, el("span", QC_OPTION_LABEL, ...contents(option))));
	}
	if (c.kind === "quiz") list.append(el("button", cn(QC_OPTION_ROW, "border-dashed"), mark(true), el("span", "", "I don't know")));
	if (c.kind === "ask") {
		const input = el("div", cn(pathInputClassName(false), QC_OTHER_INPUT));
		input.dataset.empty = "true";
		input.dataset.placeholder = OTHER_PLACEHOLDER;
		list.append(el("div", cn(QC_OPTION_ROW, "border-dashed"), mark(!c.multiSelect), el("div", QC_OTHER_FRAME, input)));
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
	imageDraft?: ClipboardImageDraft;
	hasPendingInput?: (question: QuestionData) => boolean;
	preparing?: boolean;
	/** Restore only this call's unconfirmed submission after recovery. */
	initialDraft?: QuestionFormDraft;
	draftKey?: string;
	onSaveDraft?: (draft: QuestionFormDraft) => void;
	/** Escape in a question field stops dictation (STT wave) — threaded
	 *  from the page that owns the dictation hook. */
	onEscape?: () => void;
	/** The learner's current unsubmitted working (thinking, or the typed
	 *  answer in text mode), kept current for the side thread's nudges. */
	workingRef?: { current: string };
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
	imageDraft,
	hasPendingInput,
	preparing,
	initialDraft,
	draftKey,
	onSaveDraft,
	onEscape,
	phase = "probe",
	dictationClaim = true,
	compactionRunning = false,
	workingRef,
	layoutRequest,
	onLayout,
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
	return (
		<>
			{!expanded && (
				<QuestionDockBar
					toolName={canonical}
					question={parsed.question}
					onExpand={() => {
						if (isDictationActive()) void finishDictation().then(onExpand, () => {});
						else onExpand();
					}}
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
					key={draftKey ?? toolCallId}
					viewReader={viewReader}
					toolName={toolName}
					toolCallId={toolCallId}
					input={parsed}
					phase={phase}
					active={expanded}
					onSubmit={onSubmit}
					onPrepareSubmission={onPrepareSubmission}
					imageDraft={imageDraft}
					hasPendingInput={hasPendingInput}
					preparing={preparing}
					initialDraft={initialDraft}
					draftKey={draftKey}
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
					<span className="block text-sm font-medium">Check your understanding</span>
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
	imageDraft,
	hasPendingInput,
	preparing,
	initialDraft,
	draftKey,
	onSaveDraft,
	onEscape,
	dictationClaim = true,
	compactionRunning = false,
	workingRef,
	layoutRequest,
	onLayout,
}: Omit<QuestionDockProps, "expanded" | "onExpand" | "reveal">) {
	const kind = toolQuestionKind(toolName);
	const controller = useOptionalInteractionLayers();
	const { manager } = usePlugins();
	const clipboard = useLearnerImageClipboard(Boolean(active && onPrepareSubmission), imageDraft);
	const rootRef = useRef<HTMLDivElement>(null);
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
			// view (never collapsed) and the answered card tucks the explanation.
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
			// The commitment rides the question data (never sent to the
			// client before answering) and snapshots into the answer at submit.
			// One field, reasoning included — no separate explanation
			// (owner ruling 2026-09-27).
			q.committedAnswer = explainInput.correctAnswer;
		}
		return q;
	}, [toolCallId, kind, input]);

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
		if (workingRef) workingRef.current = (qd.mode === "text" ? text : thinking).trim();
	}, [workingRef, qd.mode, text, thinking]);
	useEffect(() => () => { if (workingRef) workingRef.current = ""; }, [workingRef]);
	/* Refs MIRROR the two dictation-target fields ("nothing gets lost"
	 * round, owner 2026-10-01): the run's flush lands via setState, which
	 * a closure waiting through `await finishDictation()` cannot observe
	 * in time — submit reads these, kept current at every write site. */
	const thinkingTextRef = useRef(initialDraft?.thinking ?? "");
	const answerTextRef = useRef(initialDraft?.text ?? "");
	// Confidence (owner, 2026-10-01): an index into CONFIDENCE_STOPS,
	// resting at 50 — a real coin flip by definition, untouched or
	// deliberate (the same number, the same meaning). The dock unmounts
	// between questions, so each question starts fresh at 50.
	const [confIdx, setConfIdx] = useState<number>(initialDraft?.confidenceIndex ?? DEFAULT_CONFIDENCE_INDEX);
	const saveDraft = useSavedDraft(draftKey, raw => {
		try {
			const draft = JSON.parse(raw);
			const { selection, thinking, other, text, confidenceIndex } = draft;
			if (typeof thinking !== "string" || typeof other !== "string" || typeof text !== "string" ||
				!Array.isArray(selection?.selected) || typeof selection.otherSelected !== "boolean" ||
				typeof selection.dontKnow !== "boolean" || !Number.isInteger(confidenceIndex) ||
				CONFIDENCE_STOPS[confidenceIndex] === undefined) return;
			setSel({ ...selection, selected: new Set(selection.selected.filter((index: number) => Number.isInteger(index) && !!qd.options[index])) });
			thinkingTextRef.current = thinking;
			answerTextRef.current = text;
			setThinking(thinking);
			setText(text);
			setOther(other);
			setConfIdx(confidenceIndex);
		} catch { /* Ignore an unreadable saved form. */ }
	});
	const previousDraft = useRef<string | undefined>(undefined);
	useLayoutEffect(() => {
		if (!draftKey) return;
		const draft = thinking || other || text || sel.selected.size || sel.otherSelected || sel.dontKnow || confIdx !== DEFAULT_CONFIDENCE_INDEX
			? JSON.stringify({ selection: { ...sel, selected: [...sel.selected] }, thinking, other, text, confidenceIndex: confIdx }) : "";
		if (previousDraft.current !== undefined && previousDraft.current !== draft) saveDraft(draft);
		previousDraft.current = draft;
	}, [draftKey, sel, text, thinking, other, confIdx, saveDraft]);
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
		// Released while a teach check sits unrevealed (owner 2026-10-03):
		// the reading-thinking field owns dictated speech during the reading.
		dictationClaim,
	);

	const toggle = (idx: number) => setSel(toggleOption(selectMode, sel, idx));

	const nativeCanSubmit =
		qd.mode === "text"
			? text.trim().length > 0 || clipboard.images.length > 0
			: sel.dontKnow || (sel.otherSelected && other.trim().length > 0) || sel.selected.size > 0;

	const canSubmit = nativeCanSubmit || hasPendingInput?.(qd) === true;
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
		if (onPrepareSubmission) {
			onPrepareSubmission({ question: qd, isCurrent: () => mounted.current && currentQuestion.current === qd && isShownOnPage(rootRef.current, controller), capture: captureRequest, captureImages: clipboard.capture });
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
		// The recorder already displays the failure. Keep the answer editable.
		void finishDictation().then(doSubmit, () => {});
	};
	const captureRequest = (): AnswerRequest => {
		const { sel, other, confIdx } = formValues.current;
		const req: AnswerRequest = {
			dontKnow: sel.dontKnow,
			values: [...sel.selected].map((i) => qd.options[i]!.value),
			other: sel.otherSelected ? other : undefined,
			text: qd.mode === "text" ? answerTextRef.current : undefined,
			thinking: qd.mode !== "text" ? thinkingTextRef.current.trim() || undefined : undefined,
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
		});
		return req;
	};
	const doSubmit = () => {
		if (!canSubmit) return;
		onSubmit(buildAnswer(qd, captureRequest(), toolName));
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
	const otherFrameRef = useRef<HTMLDivElement>(null);
	const syncOtherOverflow = useCallback(() => {
		const frame = otherFrameRef.current;
		const editor = otherInputRef.current;
		if (!frame || !editor) return;
		// Measure layout height, not scrollHeight: ink can extend past a line
		// box even when every line fits. Measure at the scrollbar-free width,
		// or the classic gutter can cause wrapping that keeps itself active.
		const hasGutter = frame.offsetWidth > frame.clientWidth;
		const scrollTop = hasGutter ? frame.scrollTop : 0;
		if (hasGutter) frame.style.setProperty("scrollbar-width", "none");
		const overflows = editor.getBoundingClientRect().height > frame.getBoundingClientRect().height;
		if (hasGutter) frame.style.removeProperty("scrollbar-width");
		frame.toggleAttribute("data-overflowing", overflows);
		// The temporary wider layout can clamp the scroll position. Restore
		// it if we're still over the cap after putting the scrollbar back.
		if (hasGutter && overflows && frame.scrollTop !== scrollTop) frame.scrollTop = scrollTop;
	}, []);
	// Edits can change wrapping at full width without resizing the narrower
	// editor, so a resize observer alone isn't enough once the gutter is on.
	useIsoLayoutEffect(syncOtherOverflow, [kind, qd.mode, other, syncOtherOverflow]);
	useIsoLayoutEffect(() => {
		const frame = otherFrameRef.current;
		const editor = otherInputRef.current;
		if (!frame || !editor || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(syncOtherOverflow);
		observer.observe(frame);
		observer.observe(editor);
		return () => observer.disconnect();
	}, [kind, qd.mode, syncOtherOverflow]);
	// Selecting Other moves focus into its input during keydown. Remember only
	// that physical shortcut's repeats, not fresh typing in the newly focused field.
	const otherFocusKey = useRef<string | null>(null);
	const thinkingRef = useRef<HTMLDivElement>(null);
	// One row past the options is the trailing row: quiz → don't-know,
	// ask → Other (a question never has both). Text mode (ask/explain)
	// has no rows — the composer IS the answer surface.
	const optionCount = qd.mode === "text" ? 0 : qd.options.length;
	const rowCount = qd.mode === "text" ? 0 : optionCount + 1;

	const kbdAct = (idx: number, event: KeyboardEvent) => {
		if (idx < optionCount) toggle(idx);
		else if (kind === "quiz")
			setSel((prev) => ({ ...prev, selected: new Set(), otherSelected: false, dontKnow: !prev.dontKnow }));
		else {
			// Space (or a digit) on the ask's Other row (owner refinement round,
			// 2026-09-24): SELECTING it focuses the input for typing, but
			// the key that DESELECTS an already-selected Other must never
			// drop the user back into the typing field — the core's
			// toggleOther has no single-select off-path (it displaces), so
			// the off-path lives here: clear the pick, keep the typed text,
			// focus stays where it is. Re-selecting is the way back into
			// the field.
			if (sel.otherSelected) setSel((prev) => ({ ...prev, otherSelected: false, dontKnow: false }));
			else {
				otherFocusKey.current = event.code || event.key;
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
		if (!active || rowCount === 0) {
			otherFocusKey.current = null;
			return;
		}
		const onKeyUp = (e: KeyboardEvent) => {
			if (otherFocusKey.current === (e.code || e.key)) otherFocusKey.current = null;
		};
		const onKeyDown = (e: KeyboardEvent) => {
			const key = e.code || e.key;
			// A fresh press is also a release boundary if keyup was missed.
			if (!e.repeat && otherFocusKey.current === key) otherFocusKey.current = null;
			// Tab is already default-prevented by provider capture; do not
			// treat that as a claim. Eligibility, not focus alone, owns rows.
			const t = e.target as HTMLElement | null;
			// A side question keeps all its keys.
			if (t?.closest?.('[data-testid="side-thread"]')) return;
			// Digits reach a visible question from the side panel and floating
			// plugin windows too; the other row keys stay where focus is.
			const digit = /^[1-9]$/.test(e.key) && !(e.altKey || e.metaKey || e.ctrlKey);
			if (digit ? !isShownOnPage(rootRef.current, controller)
				: rightPanelOrigin(e.target) || !isInteractionScopeEligible(rootRef.current, controller)) return;
			// A TYPING field is where keys mean text (owner round 4): the
			// thinking/answer fields, search boxes, renames — never a range
			// input, whose focus after a click or drag must not kill the
			// arrow cycling. Everywhere else the arrows act.
			// The real origin, so a field in a plugin's open shadow root counts.
			const origin = keyOrigin(e);
			const typing =
				!!origin &&
				((origin.tagName === "INPUT" && (origin as HTMLInputElement).type !== "range") ||
					origin.tagName === "TEXTAREA" ||
					origin.isContentEditable);
			// Alt/Cmd/Ctrl combos are never ours (Alt+arrows cycle sessions
			// globally — they must not ALSO walk the question rows).
			const modded = e.altKey || e.metaKey || e.ctrlKey;
			// The shortcut's own repeat can now target Other rather than a row.
			// Consume it before the typing guard, without claiming ordinary editing.
			if (e.repeat && otherFocusKey.current === key && t && otherInputRef.current?.contains(t)
				&& !modded && !e.defaultPrevented && !pluginQuestionKeySuppressed(e) && !composingQuestionKey(e)) {
				e.preventDefault();
				return;
			}
			// Plain Tab toggles focus: rows → thinking. The confidence
			// slider takes NO focus at all (owner, UI round 2026-10-01) —
			// global ←/→ own its keyboard, so it never joins the chain.
			// Shift+Tab falls through (the global thinking-level cycle owns
			// it), so the shift check matters.
			if (e.key === "Tab" && !e.shiftKey && !modded) {
				e.preventDefault();
				e.stopPropagation();
				if (t?.closest?.("[data-kbdrow]")) {
					thinkingRef.current?.focus();
					if (thinkingRef.current) flashFocus(thinkingRef.current, controller);
				} else {
					const idx = kbdIdx ?? 0;
					setKbdIdx(idx);
					focusRow(idx);
					if (optionsRef.current) flashFocus(optionsRef.current, controller);
				}
				return;
			}
			// Keys from a typing surface keep their meaning (arrows move
			// the caret, space types). A digit is kept only where it types
			// or picks an option: checkboxes, radios and sliders ignore it.
			if ((digit ? isTypingSurface(e) : typing) || modded || e.isComposing || isFocusedThinSelectKey(e, controller) || isPluginWidgetLocalKey(e)) return;
			if (/^[1-9]$/.test(e.key)) {
				// Number keys pick the row at that on-screen position; Enter still submits.
				// Respect leaf claims and the shared IME fallback, just like global shortcuts.
				if (e.defaultPrevented || pluginQuestionKeySuppressed(e) || composingQuestionKey(e)) return;
				const idx = Number(e.key) - 1;
				if (idx >= rowCount) return;
				// A focused plugin view's own action goes before the question.
				if (dispatchPluginActionShortcut(e, manager, controller, { viewOnly: true })) return;
				e.preventDefault();
				// A held digit auto-repeats keydowns; each one would toggle the row again.
				if (e.repeat) return;
				// Deselecting Other keeps focus where it is (kbdAct's rule), so the
				// walked row is not focused in that one case.
				const deselectsOther = kind === "ask" && idx === optionCount && sel.otherSelected;
				setKbdIdx(idx);
				kbdAct(idx, e);
				// Focus follows the walk while the user is IN the rows, as ↑/↓ do.
				if (!deselectsOther && t?.closest?.("[data-kbdrow]")) focusRow(idx);
			} else if (e.key === "ArrowDown") {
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
				if (kind !== "quiz" || sel.dontKnow) return;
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
				// A held Space auto-repeats; only the first keydown acts.
				if (e.repeat) return;
				kbdAct(kbdIdx, e);
			} else if (e.key === "Enter") {
				// A walked answer row submits rather than toggling. Anywhere
				// else the page's Enter listener decides (enter-submits.ts).
				if (kbdIdx === null || !canSubmit || e.repeat || e.defaultPrevented || !t?.closest?.("[data-kbdrow]")) return;
				e.preventDefault();
				claimHeldKey(e);
				submit();
			}
		};
		document.addEventListener("keydown", onKeyDown);
		document.addEventListener("keyup", onKeyUp, true);
		return () => {
			document.removeEventListener("keydown", onKeyDown);
			document.removeEventListener("keyup", onKeyUp, true);
		};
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
			const options = optionsRef.current;
			const editor = otherInputRef.current;
			// Other grows with its draft. Watch the other rows individually so
			// their late content still counts without counting the draft's height.
			const observedOptions = options && editor
				? [...options.querySelectorAll<HTMLElement>("[data-kbdrow]")].filter(row => !row.contains(editor))
				: [options];
			return { root, question, options, observe: [question, ...observedOptions] };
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
				<ConfidenceControl label="Confidence" ariaLabel="Confidence — the probability your selected answer is correct"
					title="The probability your selected answer is correct — 50% is a coin flip. Adjust with ←/→."
					value={CONFIDENCE_STOPS[confIdx]!} disabled={sel.dontKnow}
					onChange={value => setConfIdx(CONFIDENCE_STOPS.indexOf(value))} />
			</div>
	) : null;

	// The question part (label, question, context) and the answer list are
	// shared by both arrangements; the refs feed the layout probe.
	const questionPart = (
		<div ref={questionPartRef} data-question-part="">
			<div className={QC_LABEL}>
				{questionCardLabel(toolName, kind, qd.questionType)}
				{qd.mode === "multi-select" && " · select all that apply"}
			</div>
			<div className={QC_QUESTION}>
				<ToolContentResponse>{qd.question}</ToolContentResponse>
			</div>
			{qd.context && (
				<div className={QC_CONTEXT}>
					<ToolContentResponse>{qd.context}</ToolContentResponse>
				</div>
			)}
		</div>
	);
	const optionList = qd.mode === "text" ? null : (
		<div ref={optionsRef} data-question-options="" data-lh-flash-box="" className="rounded-lg">
			<div className={QC_OPTION_LIST} role={qd.mode === "multi-select" ? "group" : "radiogroup"}>
				{qd.options.map((opt, i) => {
					const isSel = sel.selected.has(i);
					const letter = displayedOptionLetter(qd.optionOrder, i + 1);
					return (
						<QuestionOptionRow key={opt.value} multiple={qd.mode === "multi-select"} selected={isSel}
							highlighted={i === kbdIdx} letter={letter} data-kbdrow={i} onClick={() => toggle(i)}>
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
						</QuestionOptionRow>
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
							// Option-row layout + radio circle (owner); the dashed
							// outline stays — this is the deliberate non-answer.
							QC_OPTION_ROW, "border-dashed",
							sel.dontKnow ? "border-primary text-foreground" : "text-muted-foreground",
							kbdIdx === optionCount && !sel.dontKnow && "ring-1 ring-border bg-accent/40",
						)}
					>
						<QuestionOptionMark multiple={false} selected={sel.dontKnow} />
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
						<QuestionOptionMark multiple={qd.mode === "multi-select"} selected={sel.otherSelected} />
						<div ref={otherFrameRef} data-testid="other-answer-scroll" className={QC_OTHER_FRAME}>
							<PathInput
								ref={otherInputRef}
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
									// Like Your thinking: Shift+Enter edits; Enter or Mod+Enter
									// submits through the same step as the button.
									if (e.key === "Enter" && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
										e.preventDefault();
										submit();
									}
								}}
								placeholder={OTHER_PLACEHOLDER}
								className={QC_OTHER_INPUT}
								onClick={(e) => e.stopPropagation()}
							/>
						</div>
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

			{/* The learner's half of the dock — a composer TWIN: a labeled, bordered
			    field with Submit docked inside, exactly like the chat composer's
			    send. Select modes get "Your thinking" (Enter makes a newline — it
			    is for dumping, soon dictated; the button submits); text mode
			    keeps "Your answer" with Enter-to-submit. */}
			<form
				className="border-t border-border/60 p-1.5"
				onSubmit={(e) => {
					e.preventDefault();
					submit();
				}}
			>
				<div
					data-testid={qd.mode === "text" ? "answer-field" : "thinking-field"}
					data-lh-flash-box=""
					className="rounded-[10px] border border-border/70 bg-background/60 transition-colors focus-within:border-primary/50"
				>
					<div className="px-2.5 pt-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
						{qd.mode === "text" ? "Your answer" : "YOUR THINKING"}
					</div>
					<LearnerImageStrip clipboard={clipboard} />
					{qd.mode === "text" ? (
						<PathInput
							onPasteImages={clipboard.onPasteImages}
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
							placeholder="Type your answer…"
							className="field-sizing-content lh-input max-h-48 min-h-10 w-full resize-none bg-transparent px-2.5 py-2 outline-none placeholder:text-muted-foreground"
						/>
					) : (
						<PathInput
							onPasteImages={clipboard.onPasteImages}
							ref={thinkingRef}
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
						<Button
							type="submit"
							disabled={!canSubmit || compactionRunning || preparing}
							className="ml-auto h-9 rounded-[6px] px-3.5 text-sm font-medium"
						>
							Submit answer
						</Button>
					</div>
				</div>
			</form>
		</div>
	);
}
