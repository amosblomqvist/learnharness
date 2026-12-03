"use client";

import { createContext, Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useChatSession } from "@/components/session";
import { type BuiltinSubmissionCapture, type PrepareBuiltinSubmission, type PrepareThinkingSubmission } from "./question-dock";
import { SubmittedImages } from "./submitted-images";
import { SendLease } from "./send-lease";
import { activeProblemOccurrenceOf, buildAnswer } from "@/src/core";
import { visibleQueuedSteers } from "@/components/session-core";
import { SetupDialog } from "@/components/setup-dialog";
import { Hint } from "@/components/ui/hint";
import { useModelSetup, selectedModelUnavailable, openModelPicker, ZeroKeysPill } from "@/components/setup-cta";
import { useStickToBottomContext, type StickToBottomContext } from "use-stick-to-bottom";
import {
	Conversation,
	ConversationContent,
	ConversationEmptyState,
	ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import { Message, MessageContent } from "@/components/ai-elements/message";
import { RevealText } from "@/components/reveal-text";
import { MakeVideoButton } from "@/components/videos/make-video-button";
import { PathText } from "@/components/file-path-chip";
import { Reasoning, ReasoningContent, ReasoningTrigger } from "@/components/ai-elements/reasoning";
import { Shimmer } from "@/components/ai-elements/shimmer";
import { BrailleSpinner } from "@/components/braille-spinner";
import { ToolPartRenderer } from "@/components/tool-renderers";
import { Separator } from "@/components/ui/separator";
import { AnsweredCard } from "@/components/answered-card";
import { MalformedQuestion } from "@/components/malformed-question";
import { SubagentSteerCard } from "@/components/artifacts/steer-card";
import { ChatSessionComposer } from "@/components/composer";
import { useEnterSubmits } from "@/components/enter-submits";
import { dockStateKey } from "@/components/dock-state-key";
import { clearOpeningPrompt, readOpeningPromptEntry, stashOpeningPrompt, OPENING_PROMPT_FAILURE } from "@/components/opening-prompt";
import { forwardDockWheel, useDockHeight } from "@/components/dock-height";
import { createDockMorph, createDockWidthMorph } from "@/components/dock-morph";
import { useAppearance } from "@/components/settings/appearance";
import { dockContainerMax, layoutFontKey, questionCardGeometry, rootRem, type QuestionLayout } from "@/components/question-layout";
import { QueuedSteersBody, type QueuedSteerLine } from "@/components/queued-steers";
import { DictationBar, finishDictation, joinDictation, useDictation, type Dictation } from "@/components/dictation";
import { useFieldCycle } from "@/components/field-cycle";
import { useInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./interaction-scope";
import { JobsContext } from "@/components/jobs-context";
import { StatsBar } from "@/components/stats-bar";
import { useServerEvent, useServerResync } from "@/components/server-events";
import {
	isProviderKeyRefusal,
	firstSourceTextParts,
	cliContextWindowOf,
	derivePlanStatuses,
	messageAnchorId,
	messageIdFromHash,
	sideEntryPoints,
	sideSegmentId,
	textPartMessageId,
	kbdEventForAction as kbdEventForChat,
	DISCLOSURE_KINDS,
	DISCLOSURES,
	MODELS_NOT_CONFIGURED_CODE,
	type ChatInput,
	type LhMessage,
	type ModelSlotName,
} from "@/src/core";
import { PlanBlock, PlanPopup, latestTree } from "@/components/plan-block";
import { OUTLINE_POPOVER_EVENT, PathProgress } from "@/components/path-progress";
import { lessonParts, outlineEntries, pageRows, partIndexAt, type LessonPart } from "@/components/lesson-parts";
import { LessonOutlineList, LessonRail, PartHeading, PartPager, entryName, partLabel, partTitle } from "@/components/lesson-outline";
import { planSteps } from "@/components/plan-steps";
import { useElementWidth } from "@/components/use-element-width";
import { composerPlaceholder } from "@/components/composer-placeholder";
import { BackgroundWorkLine } from "@/components/background-work-line";
import { MermaidOverlay, SessionMermaidContext, type SessionImage } from "@/components/session-overlay";
import { AbortTurnDialog, type AbortMode } from "@/components/abort-turn-dialog";
import { ArrowRightIcon, MessageCircleQuestionIcon } from "lucide-react";
import type { PlanBlockData } from "@/src/core";
import { QuestionDock } from "@/components/question-dock";
import { composingQuestionKey } from "./ime";
import { SessionFind } from "@/components/session-find";
import { SessionMessageNavigation } from "@/components/session-navigation";
import { SelectionToolbar } from "@/components/selection-toolbar";
import { createCiteAction, type CitationEditTarget } from "@/components/citation-actions";
import { CitationActionsContext, type CitationActions } from "@/components/citation-chip";
import { CitationCommentPopover } from "@/components/citation-comment-popover";
import { revealCitationSource } from "@/components/citation-source";
import { createSideQuestionActions, SideThreadBody, SideThreadPanel } from "@/components/side-thread";
import { useSideThread, type SideThreadOpenArgs } from "@/components/use-side-thread";
import { useRouter } from "next/navigation";
import { PracticeDock } from "@/components/practice-dock";
import { practiceProblemForCall } from "@/src/core";
import { ThinkingCard, type PracticeThinkingData } from "@/components/practice-cards";
import { GraphContextCard, type GraphContextData } from "@/components/graph-context-card";
import { TopBar } from "@/components/top-bar";
import type { JobRecord, Phase3, QuestionAnswerData, QuestionFormDraft, TurnUsage, SessionPricing } from "@/src/core";
import { isSubagentSteer, newestLearnerTurnFrom } from "./transcript-rows";
import { PhaseDivider } from "@/components/phase-divider";
import {
	CompactionCutDivider,
	CompactionMomentDivider,
	type CompactionDividerData,
} from "@/components/compaction-divider";
import { Button } from "@/components/ui/button";
import {
	activeProblemOf,
	pendingQuestionOf,
	malformedQuestionsOf,
	dismissedAnswer,
	endsInFailedTurn,
	findPendingToolCall,
	phaseAt3,
	phaseTimeline,
	teachStepIndex,
	toolQuestionKind,
	questionNeedsReveal,
} from "@/src/core";
import { ReadingThinkingField } from "@/components/reading-thinking";
import { toggleAllDisclosures } from "@/components/disclosure-store";

// The dock is deliberately narrower than the prose column.
const COLUMN = "lh-transcript-column mx-auto w-full px-6";
// px. Narrower sessions open the lesson outline from the title bar instead of docking it.
const RAIL_MIN_WIDTH = 1040;
const OUTLINE_STORAGE_KEY = "jlt:lesson-outline";
const DOCK = "mx-auto w-full max-w-[46rem] px-4";
// The dock overlay's gradient band (h-24), part of the reserved tail.
const GRADIENT_H = 96;
// px from the bottom. Leaving the bottom folds the dock (visual only); returning
// re-opens it. The gap between the two absorbs trackpad drift.
const COLLAPSE_DIST = 96;
const EXPAND_DIST = 16;

/** The central jobs poll calls syncFromServer when a background job settles; its
 * wake turn is already persisted by then, so one pull replaces local state. */
export const ChatActionsContext = createContext<{
	chatId: string;
	syncFromServer: () => Promise<void>;
	sendText: (text: string) => void;
	openSetup: () => void;
} | null>(null);

/** The transport throws the 503 body verbatim as the error message, so the
 * {code, missing} envelope survives to here. Any other text reads as null. */
export function parseModelsRefusal(message: string | undefined): ModelSlotName[] | null {
	if (!message) return null;
	try {
		const body = JSON.parse(message) as { code?: unknown; missing?: unknown };
		if (body.code === MODELS_NOT_CONFIGURED_CODE && Array.isArray(body.missing)
			&& body.missing.every((s) => typeof s === "string")) {
			return body.missing as ModelSlotName[];
		}
		return null;
	} catch {
		return null;
	}
}

/** The 503 body rides the error message verbatim; core's matcher decides, so
 * the wording can't drift client-side. */
export function parseProviderKeyRefusal(message: string | undefined): boolean {
	if (!message) return false;
	try {
		const body = JSON.parse(message) as { code?: unknown; error?: unknown };
		return body.code === "provider_key_missing" && typeof body.error === "string" && isProviderKeyRefusal(body.error);
	} catch {
		return false;
	}
}

/** Retry sends no composer text, so its refusal must not resurrect an earlier
 * send's draft over the unsent composer. Clear it synchronously: by the time
 * Retry settles, a later send may own a new recovery draft. */
export function retryFailedResponse(
	send: (input: ChatInput) => void,
	submittedDraft: { current: string | null },
): void {
	submittedDraft.current = null;
	void send({ type: "retry" });
}

// useLayoutEffect warns during SSR (client components still render on the server).
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

function SystemLine({ children, testId }: { children: React.ReactNode; testId?: string }) {
	return (
		<div
			data-testid={testId}
			className="flex items-center justify-center gap-1.5 py-1 text-xs text-muted-foreground"
		>
			{children}
		</div>
	);
}

export function PendingTurnIndicator() {
	return (
		<span className="flex items-center gap-2 font-ui text-xs font-medium uppercase tracking-wide text-muted-foreground">
			<BrailleSpinner label="Thinking" />
			<Shimmer duration={1}>THINKING…</Shimmer>
		</span>
	);
}

/**
 * The bottom dock is one persistent shell whose contents swap (composer,
 * question dock, collapsed bar). It is sticky inside the scroller so it never
 * covers the transcript at rest or the scrollbar.
 */
export function Chat({
	chatId,
	title,
	initialMessages,
	initialError,
	initiallyInFlight,
	initiallyCompacting = false,
	initialConfigured = false,
	kind = "teach",
}: {
	chatId: string;
	title: string;
	initialMessages: LhMessage[];
/** Memory-only settlement notice supplied on reopening. */
	initialError?: string;
	kind?: "teach" | "practice";
/** A teacher turn is running server-side with no client attached. */
	initiallyInFlight?: boolean;
/** A compaction holds the model gate at mount; its event already fired. */
	initiallyCompacting?: boolean;
/** Only decides whether the setup pill shows; the server gate stays the truth. */
	initialConfigured?: boolean;
}) {
	// Assigned below once syncFromServer exists; a ref avoids a stale capture.
	const reattachSettledRef = useRef<() => void>(() => {});

	const { reconciliation, reconcile, readRecord, readStats, messages, nativeMessages, hasConfirmedConversation, contextTokens, send, continueIfOwed, steer, steerQueue, submitAnswer, dismissQuestion, dismissProblem, questionDraft, saveQuestionDraft, status, error, stop, clearError, resumeStream, setReattachSettled } =
		useChatSession({ chatId, initialMessages, initialError, initiallyInFlight });

	const controller = useInteractionLayers();
	const sessionFindScopeRef = useRef<HTMLDivElement | null>(null);
	// A press while a send is being prepared or posted is ignored.
	const [sending, setSending] = useState(false);
	const [sendLease] = useState(() => new SendLease(setSending));
	const [preparationError, setPreparationError] = useState<string>();
	const sendMounted = useRef(true);
	useEffect(() => { sendMounted.current = true; return () => { sendMounted.current = false; }; }, []);
	const sendLive = useRef({ nativeMessages, ready: true });
	sendLive.current = { nativeMessages, ready: true };
	// Dictation finishes first; a thrown error keeps the learner's input.
	const runSend = (current: () => boolean, deliver: (release: () => void) => boolean | Promise<boolean>): Promise<boolean> =>
		sendLease.run(
			() => sendMounted.current && current(),
			async () => { setPreparationError(undefined); await finishDictation(); },
			deliver,
			(error) => {
				const message = error instanceof Error ? error.message : String(error);
				setPreparationError(`${message}${message.includes("Your input has been kept.") ? "" : ". Your input has been kept."}`);
			},
		);
	const scrollContextRef = useRef<StickToBottomContext | null>(null);
	const sourceTextParts = useMemo(() => firstSourceTextParts(messages), [messages]);
	// Text on screen when the lesson opened renders as is; text that arrives
	// later eases in. Graded answers follow the same rule, keyed "answer:<toolCallId>".
	const settledText = useRef<{ chatId: string; ids: Set<string> } | null>(null);
	const onScreenIds = (list: typeof messages) => list.flatMap((m) => m.parts.flatMap((p) =>
		p.type === "text" && p.id ? [p.id] : p.type.startsWith("tool-") && p.state === "output-available" && p.toolCallId ? [`answer:${p.toolCallId}`] : []));
	if (settledText.current?.chatId !== chatId) settledText.current = null;
	if (settledText.current === null && messages.length > 0) {
		settledText.current = { chatId, ids: new Set(onScreenIds(messages)) };
	}
	const newestTurnFrom = newestLearnerTurnFrom(messages);
	const sideEntries = useMemo(() => sideEntryPoints(nativeMessages, messages), [nativeMessages, messages]);

	setReattachSettled(() => reattachSettledRef.current());

	// Fallback liveness for a server-side turn not attached to this view: gates the
	// composer, shows the shimmer, and drives the record poll if the reattach stream can't attach.
	const [turnInFlight, setTurnInFlight] = useState(initiallyInFlight ?? false);

	// The server never bumps updatedAt on a rename so the sidebar doesn't reorder;
	// the window event patches the sidebar instantly.
	const [titleText, setTitleText] = useState(title);
	const [renaming, setRenaming] = useState(false);
	const [titleDraft, setTitleDraft] = useState("");
	const titleInputRef = useRef<HTMLInputElement | null>(null);

	const commitRename = useCallback(
		async (next: string) => {
			setRenaming(false);
			const t = next.trim();
			if (t === "" || t === titleText) return; // empty commit = discard
			try {
				const res = await fetch(`/api/chats/${chatId}`, {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ title: t }),
				});
				if (!res.ok) throw new Error(`rename failed: ${res.status}`);
				setTitleText(t);
				window.dispatchEvent(
					new CustomEvent("lh:chat-renamed", { detail: { id: chatId, title: t } }),
				);
			} catch (err) {
				console.error("rename failed:", err); // keep the old title
			}
		},
		[chatId, titleText],
	);

	useEffect(() => {
		if (renaming) {
			const el = titleInputRef.current;
			if (el) {
					el.focus();
					el.select();
			}
		}
	}, [renaming]);

	// F2 opens the title rename.
	useEffect(() => {
		const onRename = () => {
			if (!isInteractionScopeEligible(sessionFindScopeRef.current, controller)) return;
			setTitleDraft(titleText);
			setRenaming(true);
		};
		window.addEventListener("lh:kbd-rename-session", onRename);
		return () => window.removeEventListener("lh:kbd-rename-session", onRename);
	}, [titleText, controller]);

	// The sidebar's rename fires the same event; patch the header if it renamed this chat.
	useEffect(() => {
		const onRenamed = (e: Event) => {
			const { id, title } = (e as CustomEvent<{ id: string; title: string }>).detail;
			if (id === chatId) setTitleText((prev) => (title !== prev ? title : prev));
		};
		window.addEventListener("lh:chat-renamed", onRenamed);
		return () => window.removeEventListener("lh:chat-renamed", onRenamed);
	}, [chatId]);

	// Always the remote kill, since turns run decoupled from views. A local stream
	// also stops first so the client settles instantly and keeps the partial.
	const abortInFlightTurn = useCallback(() => {
		if (localStreamRef.current) stop();
		void fetch("/api/activity/abort", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ kind: "turn", id: chatId }),
		}).catch(() => {
			/* transient; the turn settles on its own and the record poll adopts */
		});
		// 409 not_running is a benign raced settle.
	}, [chatId, stop]);
	// Both window listeners fire per Esc, so this state gate (not propagation order)
	// keeps the confirm popup's own Esc from chaining. An open overlay claims Esc first.
	const [abortAsk, setAbortAsk] = useState<AbortMode | null>(null);
	const abortAskRef = useRef<AbortMode | null>(null);
	abortAskRef.current = abortAsk;
	const closeAbortAsk = useCallback(() => { setAbortAsk(null); }, []);
	useEffect(() => {
		const onAbort = () => {
			if (!isInteractionScopeEligible(sessionFindScopeRef.current, controller)) return;
			const target = escAbortTarget({
				abortAsk: abortAskRef.current !== null,
				sideThread: sideThreadOpenRef.current,
				mermaidFocus: mermaidFocusRef.current !== null || figureFocusRef.current !== null,
				planOpen: planOpenRef.current,
				setupOpen: setupOpenRef.current,
				pending: pendingRef.current !== null,
				problem: activeProblemRef.current !== null,
				busy: busyRef.current,
			});
			if (target === "side-thread") closeSideThreadRef.current();
			else if (target === "question") setAbortAsk("question");
			else if (target === "problem") setAbortAsk("problem");
			else if (target === "turn") setAbortAsk("turn");
			else if (target === "mermaid") setMermaidFocus(null);
			else if (target === "plan") setPlanOpen(false);
			// setup closes itself; null means nothing to do.
		};
		window.addEventListener("lh:kbd-abort-turn", onAbort);
		return () => window.removeEventListener("lh:kbd-abort-turn", onAbort);
	}, [controller]);
	const confirmAbort = useCallback(
		(mode: AbortMode) => {
			closeAbortAsk();
			if (mode === "turn") {
				abortInFlightTurn();
				return;
			}
			// Dismissing a pending question is silent (no turn); the next send wakes the
			// teacher. Mid-turn the question dangles because a turn is still running, so kill it too.
			const p = pendingRef.current;
			if (p) {
				const question = (p.input as { question?: string } | null)?.question ?? "";
				const reading = readingThinkingRef.current.trim() || undefined;
				clearReadingThinking();
				void closeSideThreadRef.current(); // its note lands after the skip
				const answer = dismissedAnswer(toolQuestionKind(p.tool), question);
				void dismissQuestion(
					p.toolCallId,
					reading ? { ...answer, readingThinking: reading } : answer,
					p.key,
				);
				if (busyRef.current) abortInFlightTurn();
				return;
			}
			// A practice discard goes through the silent marker route; the conclude
			// synthesis rides the next input. Mid-turn it also kills the running turn.
			const problem = activeProblemRef.current;
			if (problem) {
				void dismissProblem(problem.toolCallId);
				if (busyRef.current) abortInFlightTurn();
			}
		},
		[abortInFlightTurn, dismissQuestion, dismissProblem, closeAbortAsk],
	);
	// If the stored transcript ends with a fulfilled tool (a job result landed while
	// no client was open), resume the lesson once per mount. Never while a turn is
	// already running server-side, which would double-run the teacher.
	const mountContinuation = useRef(false);
	useEffect(() => {
		if (mountContinuation.current) return;
		mountContinuation.current = true;
		if (!turnInFlight) continueIfOwed(initialMessages);
		// mount-only by design (turnInFlight read at its initial value)
	}, []);

	const pending = findPendingToolCall(messages, pendingQuestionOf(nativeMessages));
	const malformedQuestions = malformedQuestionsOf(nativeMessages);
	// The abort listener is mount-scoped but needs the render-scoped value.
	const pendingRef = useRef(pending);
	pendingRef.current = pending;

	// An active problem replaces the composer, like a pending question. Read from the
	// native record because the tools gate on it, not on the projected view.
	const activeProblem = activeProblemOf(nativeMessages);
	const activeProblemRef = useRef(activeProblem);
	activeProblemRef.current = activeProblem;

	const localStream = status === "submitted" || status === "streaming";
	const busy = localStream || turnInFlight || reconciliation !== "ready";
	const busyRef = useRef(busy);
	busyRef.current = busy;
	// Once a resumed stream takes over rendering, localStream covers busy and the
	// shimmer; keeping turnInFlight would double the shimmer and keep the fallback
	// poll fighting the live stream.
	useEffect(() => {
		if (turnInFlight && (status === "submitted" || status === "streaming")) setTurnInFlight(false);
	}, [status, turnInFlight]);

	// A server-side turn none of our views holds: attach through the same resume
	// path as mount reattach. Concurrent resume calls abort the older request, so
	// repeat discovery ticks are harmless.
	const turnInFlightRef = useRef(turnInFlight);
	turnInFlightRef.current = turnInFlight;
	const attachToRunningTurn = useCallback(() => {
		setTurnInFlight(true);
		void resumeStream();
	}, [resumeStream]);

	// Whether the thinking claims an answer is read from the text by the agent, not
	// declared here. The dock stays mounted until the agent concludes.
	const submitThinking = useCallback(
		(text: string) => {
			const problem = activeProblemRef.current;
			if (!problem) return;
			void send({ type: "thinking", problemCallId: problem.toolCallId, text });
		},
		[send],
	);

	// A teach-phase check starts collapsed behind a reveal button; probe- and
	// plan-phase questions and predictions open directly. A pending question always
	// ends the teacher's turn, so the session's current phase is the question's phase.
	const requiresReveal = pending !== null && questionNeedsReveal(pending.tool, pending.input, phaseAt3(messages));

	// A draft field for thinking while reading, mounted while a check waits behind
	// its reveal; it rides the answer (or dismissal) as `readingThinking`.
	const [readingThinkingSeed, setReadingThinkingSeed] = useState({ questionId: null as string | null, value: "", revision: 0 });
	const readingThinkingRef = useRef("");

	const { expandByDefault } = useAppearance().appearance;
	useEffect(() => {
		const unsubscribes = DISCLOSURE_KINDS.map((kind) => {
			const event = kbdEventForChat(DISCLOSURES[kind].action);
			const onToggle = (request: Event) => {
				if (!isInteractionScopeEligible(sessionFindScopeRef.current, controller)) return;
				request.preventDefault();
				toggleAllDisclosures(kind, expandByDefault[kind]);
			};
			window.addEventListener(event, onToggle);
			return () => window.removeEventListener(event, onToggle);
		});
		return () => {
			for (const unsubscribe of unsubscribes) unsubscribe();
		};
	}, [controller, expandByDefault]);
	const applyReadingThinking = useCallback((v: string) => {
		readingThinkingRef.current = v;
	}, []);
	const clearReadingThinking = useCallback(() => {
		readingThinkingRef.current = "";
		setReadingThinkingSeed((previous) => ({ ...previous, value: "", revision: previous.revision + 1 }));
	}, []);
	const pendingQuestionId = pending?.key ?? null;
	useLayoutEffect(() => {
			// Different calls never share a draft; a failed submission of this call
			// restores the reading channel alongside the form's snapshot.
		const value = pendingQuestionId ? questionDraft(pendingQuestionId)?.readingThinking ?? "" : "";
		readingThinkingRef.current = value;
		setReadingThinkingSeed((previous) =>
			previous.questionId === pendingQuestionId && previous.value === value
				? previous
				: { questionId: pendingQuestionId, value, revision: previous.revision + 1 },
		);
	}, [pendingQuestionId, questionDraft]);

	const phases = useMemo(() => phaseTimeline(messages), [messages]);

	// The lesson is cut into parts, one on screen at a time. A null pageChoice
	// follows the live (last) part, so a new step turns the page by itself.
	const planTree = useMemo(() => latestTree(messages), [messages]);
	const planStepList = useMemo(
		() => (planTree ? planSteps(planTree, derivePlanStatuses(planTree, messages as Parameters<typeof derivePlanStatuses>[1])) : []),
		[planTree, messages],
	);
	const lessonPartList = useMemo<LessonPart[]>(
		() => (kind === "practice" ? [{ key: "start", kind: "start", start: { message: 0, part: 0 } }] : lessonParts(messages, planTree)),
		[kind, messages, planTree],
	);
	const outline = useMemo(() => outlineEntries(lessonPartList, planStepList), [lessonPartList, planStepList]);
	const paged = lessonPartList.length > 1;
	const livePart = lessonPartList.length - 1;
	const [pageChoice, setPageChoice] = useState<string | null>(null);
	const chosenPart = pageChoice === null ? -1 : lessonPartList.findIndex((part) => part.key === pageChoice);
	const selectedPart = chosenPart >= 0 ? chosenPart : livePart;
	const selectedPartKey = lessonPartList[selectedPart]?.key ?? "start";
	// While Find is open the lesson shows all its parts, so Find searches every page.
	const [findOpen, setFindOpen] = useState(false);
	// Where the scroller lands after the view changes: the top of an opened page,
	// the bottom when returning to the live part, or a Find match's spot.
	const pageScrollRef = useRef<"top" | "bottom" | { offset: number } | null>(null);
	const selectedPartRef = useRef(selectedPart);
	selectedPartRef.current = selectedPart;
	const openPart = useCallback((index: number, scroll: "top" | "bottom" = "top") => {
		const part = lessonPartList[index];
		if (!part) return;
		if (index === selectedPartRef.current) {
			// Already on it: just move to its top (or, live, its bottom).
			const context = scrollContextRef.current;
			if (scroll === "bottom") void context?.scrollToBottom("smooth");
			else if (context?.scrollRef.current) {
				context.stopScroll();
				context.scrollRef.current.scrollTo({ top: 0, behavior: "smooth" });
			}
			return;
		}
		pageScrollRef.current = scroll;
		setPageChoice(index === lessonPartList.length - 1 ? null : part.key);
	}, [lessonPartList]);
	const showLivePart = useCallback(() => {
		if (pageChoiceRef.current === null) return;
		pageScrollRef.current = "bottom";
		setPageChoice(null);
	}, []);
	const pageChoiceRef = useRef(pageChoice);
	pageChoiceRef.current = pageChoice;
	const onFindOpenChange = useCallback((open: boolean, match: Node | null) => {
		setFindOpen(open);
		if (open || !match) return;
		const element = match instanceof Element ? match : match.parentElement;
		const section = element?.closest<HTMLElement>("[data-lesson-part]");
		const index = Number(section?.dataset.lessonPart);
		if (!section || !element || !Number.isInteger(index)) return;
		const part = lessonPartListRef.current[index];
		if (!part) return;
		pageScrollRef.current = { offset: element.getBoundingClientRect().top - section.getBoundingClientRect().top };
		setPageChoice(index === lessonPartListRef.current.length - 1 ? null : part.key);
	}, []);
	const lessonPartListRef = useRef(lessonPartList);
	lessonPartListRef.current = lessonPartList;
	const pageTurn = useRef<{ key: string | null; index: number; turn: "forward" | "back" | null }>({ key: null, index: -1, turn: null });
	if (pageTurn.current.key !== selectedPartKey) {
		pageTurn.current = {
			key: selectedPartKey,
			index: selectedPart,
			turn: pageTurn.current.key === null ? null : selectedPart >= pageTurn.current.index ? "forward" : "back",
		};
	}
	// Whatever is on screen when the view changes counts as seen, so a page you
	// come back to doesn't replay its arrival.
	const viewKey = `${selectedPartKey}|${findOpen}`;
	const lastViewKey = useRef(viewKey);
	if (lastViewKey.current !== viewKey) {
		lastViewKey.current = viewKey;
		if (settledText.current) for (const id of onScreenIds(messages)) settledText.current.ids.add(id);
	}
	// A link into the lesson opens the page holding the passage before the
	// scroll-to runs. Returns true when the page had to change.
	const pageNavRef = useRef({ paged, lessonPartList, messages, selectedPart, openPart });
	pageNavRef.current = { paged, lessonPartList, messages, selectedPart, openPart };
	const openPageForSource = useCallback((sourceMessageId: string): boolean => {
		const nav = pageNavRef.current;
		if (!nav.paged) return false;
		for (let mi = 0; mi < nav.messages.length; mi++) {
			const pi = nav.messages[mi]!.parts.findIndex((part) => part.type === "text" && textPartMessageId(part.id) === sourceMessageId);
			if (pi < 0) continue;
			const index = partIndexAt(nav.lessonPartList, mi, pi);
			if (index === nav.selectedPart) return false;
			nav.openPart(index);
			return true;
		}
		return false;
	}, []);
	useEffect(() => {
		const follow = () => {
			const id = messageIdFromHash(window.location.hash);
			if (id) openPageForSource(id);
		};
		follow();
		window.addEventListener("hashchange", follow);
		window.addEventListener("popstate", follow);
		return () => {
			window.removeEventListener("hashchange", follow);
			window.removeEventListener("popstate", follow);
		};
	}, [openPageForSource]);
	// ⌘[ / ⌘] flip pages; ⌘⇧O shows or hides the outline.
	const [outlineOpen, setOutlineOpen] = useState(true);
	useEffect(() => {
		if (window.localStorage?.getItem(OUTLINE_STORAGE_KEY) === "closed") setOutlineOpen(false);
	}, []);
	const toggleOutline = useCallback(() => {
		setOutlineOpen((open) => {
			window.localStorage?.setItem(OUTLINE_STORAGE_KEY, open ? "closed" : "open");
			return !open;
		});
	}, []);
	const toggleOutlineRef = useRef(toggleOutline);
	toggleOutlineRef.current = toggleOutline;
	const sessionColumnRef = useRef<HTMLDivElement | null>(null);
	const sessionWidth = useElementWidth(sessionColumnRef);
	const railDockedRef = useRef(false);
	useEffect(() => {
		const step = (delta: number) => () => {
			const nav = pageNavRef.current;
			if (!nav.paged || !isInteractionScopeEligible(sessionFindScopeRef.current, controller)) return;
			const next = nav.selectedPart + delta;
			if (next >= 0 && next < nav.lessonPartList.length) nav.openPart(next, next === nav.lessonPartList.length - 1 ? "bottom" : "top");
		};
		const previous = step(-1);
		const next = step(1);
		// Docked: show or hide the rail. Narrow: open the list under the bar.
		const outline = () => {
			if (!pageNavRef.current.paged || !isInteractionScopeEligible(sessionFindScopeRef.current, controller)) return;
			if (railDockedRef.current) toggleOutlineRef.current();
			else window.dispatchEvent(new CustomEvent(OUTLINE_POPOVER_EVENT));
		};
		window.addEventListener(kbdEventForChat("previous-part"), previous);
		window.addEventListener(kbdEventForChat("next-part"), next);
		window.addEventListener(kbdEventForChat("toggle-outline"), outline);
		return () => {
			window.removeEventListener(kbdEventForChat("previous-part"), previous);
			window.removeEventListener(kbdEventForChat("next-part"), next);
			window.removeEventListener(kbdEventForChat("toggle-outline"), outline);
		};
	}, [controller]);
	const scrolledView = useRef<{ key: string; find: boolean } | null>(null);
	useLayoutEffect(() => {
		const previous = scrolledView.current;
		scrolledView.current = { key: selectedPartKey, find: findOpen };
		const intent = pageScrollRef.current ?? (previous && !findOpen && (previous.key !== selectedPartKey || previous.find) ? "top" : null);
		pageScrollRef.current = null;
		// First paint: the scroller's initial stick-to-bottom owns it.
		// Opening Find: Find scrolls to its first match itself.
		if (!previous || !intent) return;
		const context = scrollContextRef.current;
		const scroller = context?.scrollRef.current;
		if (!context || !scroller) return;
		if (intent === "bottom") {
			void context.scrollToBottom("instant");
			return;
		}
		context.stopScroll();
		if (intent === "top") {
			scroller.scrollTop = 0;
			return;
		}
		const page = scroller.querySelector<HTMLElement>("[data-testid=lesson-page]");
		if (!page) return;
		scroller.scrollTop += page.getBoundingClientRect().top - scroller.getBoundingClientRect().top + intent.offset - scroller.clientHeight / 3;
	}, [selectedPartKey, findOpen]);

	const [composerDraftRevision, setComposerDraftRevision] = useState(0);
	// A ref, so sends and dictation flushes read the latest text without a parent
	// render per keystroke. Explicit resets bump a revision so the field can sync.
	const textRef = useRef("");
	const composerEditRevision = useRef(0);
	const applyText = useCallback((v: string) => {
		textRef.current = v; composerEditRevision.current++;
		setComposerDraftRevision((revision) => revision + 1);
	}, []);
	const recordComposerText = useCallback((v: string) => {
		textRef.current = v; composerEditRevision.current++;
	}, []);
	// Slot completeness is live, but the session's model comes from its own
	// model control, never the current Strong pin.
	const { catalog, configured, zeroKeys } = useModelSetup(initialConfigured);
	const catalogRef = useRef(catalog);
	catalogRef.current = catalog;
	const [selectedModel, setSelectedModel] = useState<string | undefined>();
	const [setupOpen, setSetupOpen] = useState(false);
	// The last explicitly sent draft, restored into the composer on a refusal; it
	// waits there for the learner to re-send. Auto-continuations never set it.
	const draftRef = useRef<string | null>(null);
	const openingDraftRef = useRef<string | null>(null);
	const [openingError, setOpeningError] = useState(false);
	const openingMountedRef = useRef(false);
	useEffect(() => {
		openingMountedRef.current = true;
		return () => { openingMountedRef.current = false; };
	}, []);

	// The form snapshot and reading channel are saved first, so a refused send
	// restores both.
	const prepareBuiltin: PrepareBuiltinSubmission = ({ question, capture, isCurrent }: BuiltinSubmissionCapture) => {
		const original = pending, reveal = requiresReveal;
		if (!original || busyRef.current || compacting) return;
		void runSend(() => {
			const now = pendingQuestionOf(sendLive.current.nativeMessages);
			return isCurrent() && !busyRef.current && now?.messageId === original.messageId && now.contentIndex === original.contentIndex && now.toolCallId === original.toolCallId && now.tool === original.tool;
		}, release => {
			const raw = capture();
			const reading = readingThinkingRef.current;
			saveQuestionDraft(original.key, { readingThinking: reading });
			const answer = buildAnswer(question, { ...raw, ...(reveal && reading ? { readingThinking: reading } : {}) }, original.tool);
			const occurrence = { messageId: original.messageId, contentIndex: original.contentIndex, toolCallId: original.toolCallId, toolName: original.tool };
			return send({ type: "answer", toolCallId: original.toolCallId, occurrence, answer }, undefined, original.key, release);
		});
	};
	// The field clears only on acknowledgment.
	const prepareThinking: PrepareThinkingSubmission = (capture, clear) => {
		const occurrence = activeProblemOccurrenceOf(nativeMessages);
		if (!activeProblem || !occurrence || busyRef.current || compacting) return;
		const expected = JSON.stringify(occurrence);
		void runSend(() => !busyRef.current && JSON.stringify(activeProblemOccurrenceOf(sendLive.current.nativeMessages)) === expected, release => {
			const captured = capture();
			if (!captured.trim()) throw new Error("Thinking text is required. Your input has been kept.");
			return send({ type: "thinking", problemCallId: occurrence.toolCallId, occurrence, text: captured }, () => clear(captured), undefined, release);
		});
	};
	// The composer clears only on acknowledgment (and only if the learner hasn't
	// typed since); a refusal keeps the text.
	const prepareText = (supplied?: string, openingAccepted?: () => void, beforePost?: (captured: string) => boolean): Promise<boolean> => {
		if (pendingRef.current || activeProblemRef.current || compacting) return Promise.resolve(false);
		if (!busyRef.current && zeroKeys) { setSetupOpen(true); return Promise.resolve(false); }
		if (!busyRef.current && selectedModelUnavailable(catalog, selectedModel)) { openModelPicker(); return Promise.resolve(false); }
		return runSend(() => sendLive.current.ready && !pendingQuestionOf(sendLive.current.nativeMessages) && !activeProblemOf(sendLive.current.nativeMessages), release => {
			const capturedRevision = composerEditRevision.current;
			const captured = supplied ?? textRef.current.trim();
			if (!captured.trim()) throw new Error("Message text is required. Your input has been kept.");
			if (beforePost && !beforePost(captured)) return false;
			draftRef.current = captured;
			const accepted = () => { if (composerEditRevision.current === capturedRevision && textRef.current.trim() === captured) applyText(""); openingAccepted?.(); };
			// Branch on busy, not turnInFlight: our own stream clears turnInFlight, which
			// would swallow Enter during our own turn. A raced settle 409s back to a plain send.
			if (busyRef.current) return steer(captured, accepted, release);
			return send({ type: "text", text: captured }, accepted, undefined, release);
		});
	};

	const deliverOpeningPrompt = (prompt: string, captureNative = false) => {
		let submitted = prompt;
		openingDraftRef.current = prompt;
		// Persist before the POST so another mount restores instead of racing the
		// still-arriving request. No storage means no auto-send.
		if (!stashOpeningPrompt(chatId, prompt, true)) {
			applyText(prompt);
			setOpeningError(true);
			return;
		}
		setOpeningError(false);
		draftRef.current = prompt; // The 503 refusal flow must restore it too.
		void prepareText(captureNative ? undefined : prompt, () => {
			clearOpeningPrompt(chatId);
			openingDraftRef.current = null;
			if (draftRef.current === submitted) draftRef.current = null;
		}, captured => {
			submitted = captured; openingDraftRef.current = captured;
			const saved = stashOpeningPrompt(chatId, captured, true);
			if (!saved) setOpeningError(true);
			return saved;
		}).then(accepted => {
			if (!accepted && openingMountedRef.current && openingDraftRef.current === prompt && !textRef.current) {
				applyText(prompt);
			}
		});
	};

	// Deferred to a microtask: StrictMode's simulated cleanup retires the first
	// pass, so only the live mount sends. A start that has begun is never retried.
	const sentInitial = useRef(false);
	useEffect(() => {
		if (sentInitial.current) return;
		let live = true;
		queueMicrotask(() => {
			if (!live || sentInitial.current || !sendMounted.current) return;
			sentInitial.current = true;
			const entry = readOpeningPromptEntry(chatId);
			const prompt = entry?.text;
			if (!initialPromptOwed(initialMessages, prompt)) {
				if (initialMessages.some(m => m.role === "user" || m.role === "assistant")) clearOpeningPrompt(chatId);
				return;
			}
			openingDraftRef.current = prompt!;
			if (entry?.attempted || initiallyInFlight) {
				applyText(prompt!); // Interrupted start: the learner resends explicitly.
				return;
			}
			deliverOpeningPrompt(prompt!);
		});
		return () => { live = false; };
	}, [chatId, initialMessages, initiallyInFlight, deliverOpeningPrompt, applyText]);

	useEffect(() => {
		if (!hasConfirmedConversation) return;
		clearOpeningPrompt(chatId);
		// A later canonical read may confirm a lost acknowledgment. Clear only the
		// unchanged recovered draft, never the learner's newer work.
		const opening = openingDraftRef.current;
		if (opening !== null && textRef.current === opening) applyText("");
		if (draftRef.current === opening) draftRef.current = null;
		openingDraftRef.current = null;
		setOpeningError(false);
	}, [chatId, hasConfirmedConversation, applyText]);

	// A models_not_configured 503 opens setup instead of the error banner. The gate
	// refuses before the write-ahead persist, so refetch the record (dropping the
	// orphaned optimistic message), restore the draft, and open the dialog.
	useEffect(() => {
		if (!error) return;
		const missing = parseModelsRefusal(error.message);
		// A missing provider key also restores the draft. With another provider
		// connected the session's model picker repairs it; otherwise setup does.
		const keyRefused = parseProviderKeyRefusal(error.message);
		if (!missing && !keyRefused) return; // a real error keeps the honest banner
		// clearError() changes this effect's own dep and would cancel the work below,
		// so the dismiss, draft restore and dialog open all land after the refetch.
		let cancelled = false;
		void (async () => {
			try { await readRecord({ isCurrent: () => !cancelled }); }
			catch { /* refusal handling still restores the draft on a failed read */ }
			if (cancelled) return;
			if (draftRef.current !== null) {
				if (!textRef.current) applyText(draftRef.current);
				draftRef.current = null;
			}
			clearError();
			if (keyRefused && catalogRef.current?.providers.some((p) => p.keyPresent)) openModelPicker();
			else setSetupOpen(true);
		})();
		return () => {
			cancelled = true;
		};
		// readRecord and clearError are stable; [error, chatId] is what the flow keys on.
	}, [error, chatId, readRecord]);
	// Tab cycles reading-thinking, the active dock's field, then the composer, with
	// wrap. Gathered from the DOM at event time because the docks mount and unmount.
	const cycleChatFields = useCallback((): readonly HTMLElement[] => {
		const pick = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel));
		return [
			...pick('[data-testid="reading-thinking-field"] [data-file-path-input]'),
			...pick('[data-testid="question-dock"] [data-file-path-input]'),
			...pick('[data-testid="practice-dock"] [data-file-path-input]'),
			...pick('[data-testid="composer"] [data-file-path-input]'),
		];
	}, []);
	useFieldCycle(cycleChatFields);
	const recording = useDictation({
		// Joined from the ref so a send resuming after `await finish()` reads the dictated tail.
		append: (t) => { applyText(joinDictation(textRef.current, t)); },
	});
	const dictation: Dictation = { ...recording,
		phase: recording.destinationId === "main" ? recording.phase : "idle",
		active: recording.destinationId === "main" && recording.active,
		error: recording.destinationId === "main" ? recording.error : null,
		blocked: recording.destinationId !== "main" && recording.active,
	};
	// When dictation ends, the composer takes focus (falling edge of `active` only).
	// With a question pending the composer is unmounted, so the thinking field is left alone.
	const dictationWasActiveRef = useRef(false);
	const composerInputRef = useRef<HTMLDivElement>(null);

	// The transcript's scroll element arrives late (StickToBottom attaches it),
	// so it is reported up.
	const [transcriptElement, setTranscriptElement] = useState<HTMLElement | null>(null);
	const [citationEdit, setCitationEdit] = useState<CitationEditTarget | null>(null);
	const lastCiteInputRef = useRef<HTMLElement | null>(null);
	const citeInput = useCallback(() => {
		const fields = cycleChatFields();
		return fields.find((field) => field === lastCiteInputRef.current) ?? fields[0] ?? composerInputRef.current;
	}, [cycleChatFields]);
	useEffect(() => {
		const remember = (event: FocusEvent) => {
			const input = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-file-path-input]") : null;
			if (input && cycleChatFields().includes(input)) lastCiteInputRef.current = input;
		};
		document.addEventListener("focusin", remember);
		return () => document.removeEventListener("focusin", remember);
	}, [cycleChatFields]);
	const citeAction = useMemo(
		() => createCiteAction({ chatId, composer: citeInput, openEditor: setCitationEdit }),
		[chatId, citeInput],
	);
	// One durable side thread per explanation or check; closing only hides the UI.
	const workingRef = useRef("");
	const sideThread = useSideThread(chatId, nativeMessages, () => workingRef.current);
	const sideNavigation = useRef(0);
	const closeSideThread = useCallback(() => {
		const id = sideThread.state?.threadId;
		if (!id) return;
		const navigation = ++sideNavigation.current;
		void recording.finishFor(`side:${id}`).then(() => {
			if (navigation === sideNavigation.current) sideThread.close(id);
		});
	}, [recording.finishFor, sideThread.state?.threadId, sideThread.close]);
	const openSideThread = useCallback((args: SideThreadOpenArgs) => {
		const navigation = ++sideNavigation.current;
		const current = sideThread.state;
		const source = args.sourceMessageId ?? args.passage?.sourceMessageId ?? (args.questionCallId ? nativeMessages.find((message) => message.role === "assistant" &&
			message.content.some((block) => block.type === "toolCall" && block.id === args.questionCallId))?.id : undefined);
		if (current && current.segmentId !== sideSegmentId(nativeMessages, source) && recording.active && recording.destinationId === `side:${current.threadId}`) {
			void recording.finishFor(`side:${current.threadId}`).then(() => {
				if (navigation === sideNavigation.current) sideThread.open(args);
			});
		} else sideThread.open(args);
	}, [nativeMessages, recording.active, recording.destinationId, recording.finishFor, sideThread.open, sideThread.state]);
	const goToCurrentSideStep = sideThread.state && sideThread.currentSegmentId && sideThread.state.segmentId !== sideThread.currentSegmentId
		? () => openSideThread({ sourceMessageId: sideThread.currentSegmentId!, anchor: sideThread.state!.anchor }) : undefined;
	const sideDictationFor = (id: string) => {
		const destinationId = `side:${id}`;
		const owns = recording.destinationId === destinationId;
		return { phase: owns ? recording.phase : "idle" as const, active: owns && recording.active,
			blocked: !owns && recording.active, error: owns ? recording.error : null, levelRef: recording.levelRef,
			toggle: () => recording.toggleFor({ id: destinationId, append: (text) => sideThread.saveDraft(id, joinDictation(sideThread.draftFor(id), text), true) }),
			finish: () => recording.finishFor(destinationId) };
	};
	const renderSideEntry = (sourceMessageId?: string) => {
		if (!sourceMessageId) return null;
		const hasHistory = sideThread.threads.some((thread) => thread.anchor.messageId === sourceMessageId && thread.messages.length > 0);
		return <div className="mt-1 flex justify-end">
			<Button type="button" variant="ghost" size="icon-xs" data-testid="side-conversation-button" data-side-segment-id={sourceMessageId}
				data-has-history={hasHistory} aria-label={hasHistory ? "Open side conversation" : "Ask a side question"}
				title={hasHistory ? "Open side conversation" : "Ask a side question"}
				className={hasHistory ? "border border-border/60 text-muted-foreground" : "text-muted-foreground/40 hover:text-muted-foreground"}
				onClick={(event) => openSideThread({ sourceMessageId, anchor: { kind: "element", element: event.currentTarget } })}>
				<MessageCircleQuestionIcon aria-hidden className="size-3.5" fill="currentColor" fillOpacity={hasHistory ? 0.12 : 0} />
			</Button>
		</div>;
	};
	const sideThreadOpenRef = useRef(false);
	sideThreadOpenRef.current = sideThread.state !== null;
	const closeSideThreadRef = useRef(closeSideThread);
	closeSideThreadRef.current = closeSideThread;
	const toggleQuestionThread = useCallback(() => {
		if (!isInteractionScopeEligible(sessionFindScopeRef.current, controller)) return;
		if (sideThreadOpenRef.current) closeSideThreadRef.current();
		else openSideThread({ anchor: { kind: "composer" }, questionCallId: pendingRef.current?.toolCallId });
	}, [controller, openSideThread]);
	useEffect(() => {
		window.addEventListener(kbdEventForChat("toggle-question-thread"), toggleQuestionThread);
		return () => window.removeEventListener(kbdEventForChat("toggle-question-thread"), toggleQuestionThread);
	}, [toggleQuestionThread]);
	// Advancing the lesson does not close or disable an old conversation.
	const sideActions = useMemo(() => createSideQuestionActions({ open: openSideThread }), [openSideThread]);
	const selectionActions = useMemo(() => [...sideActions, citeAction], [citeAction, sideActions]);
	const router = useRouter();
	const transcriptElementRef = useRef<HTMLElement | null>(null);
	transcriptElementRef.current = transcriptElement;
	const citationActions = useMemo<CitationActions>(() => ({
		editComment: (citation, source) => setCitationEdit({ citation, link: source.link, start: source.start, host: source.host, input: source.host.closest<HTMLElement>("[data-file-path-input]") ?? undefined }),
		openSource: (citation) => {
			const reveal = () => {
				const context = scrollContextRef.current;
				revealCitationSource({
					transcript: transcriptElementRef.current,
					scroll: context ? { scrollRef: context.scrollRef, stopScroll: context.stopScroll } : null,
					citation,
					currentChatId: chatId,
					navigate: (href) => router.push(href),
				});
			};
			// A passage on another page: open that page first, then reveal once it has rendered.
			if (citation.chatId === chatId && openPageForSource(citation.messageId)) window.setTimeout(reveal, 80);
			else reveal();
		},
	}), [chatId, router, openPageForSource]);
	useEffect(() => {
		if (dictation.active) {
			dictationWasActiveRef.current = true;
		} else if (dictationWasActiveRef.current) {
			dictationWasActiveRef.current = false;
			// Don't steal focus from a helper or a newer interaction owner.
			if (!document.activeElement?.closest('[data-testid="side-thread"]') && isInteractionScopeEligible(composerInputRef.current, controller)) composerInputRef.current!.focus();
		}
	}, [dictation.active, controller]);

	// Jobs never gate the composer: the wake pipeline queues steers until the turn
	// ends. Enter during a turn steers it. A live dictation keeps the composer
	// sendable so Enter can trigger the finish-first send even with an empty field.
	// The server's registry mutex is the real compaction gate; this is the affordance.
	const [compacting, setCompacting] = useState(initiallyCompacting);
	sendLive.current.ready = !compacting && reconciliation === "ready";
	// Retry keeps the saved input and completed work. Offered from "error" too: a
	// dropped stream leaves the model there and send() recovers from it.
	const retryable = (status === "ready" || status === "error") && !busy && !compacting && endsInFailedTurn(nativeMessages);
	const retryFailedTurn = () => retryFailedResponse(send, draftRef);
	const sendAllowed = reconciliation === "ready" && !pending && !activeProblem && !compacting && !sending;

	// Between practice problems: nothing active or in flight, and at least one problem
	// has been posed (a fresh session's opening turn is owed, not a move-on).
	const nextReady =
		kind === "practice" &&
		!pending &&
		!activeProblem &&
		!compacting &&
		!busy &&
		nativeMessages.some(
			(m) => m.role === "assistant" && m.content.some(
					(b, contentIndex) => b.type === "toolCall" && !!practiceProblemForCall(nativeMessages, { messageId: m.id, contentIndex, toolCallId: b.id, toolName: b.name }),
				),
		);
	const sendNext = useCallback(() => {
		if (!nextReady || sendLease.held) return;
		void send({ type: "next" });
	}, [nextReady, send]);

	// Enter from anywhere moves on, not only from the composer. Typing surfaces and
	// buttons keep their own Enter; sendNext self-guards on nextReady.
	useEnterSubmits(sendNext, sessionFindScopeRef);

	const syncFromServer = useCallback(async () => {
		const record = await readRecord().catch(() => undefined);
		if (!record) return;
		if (Array.isArray(record.turns)) setTurns(record.turns);
		setPricing(record.pricing);
		// A job result landing in the record can leave the agent owing a continuation.
		// Canonical sync must never automatically replace a reply that failed to save.
		continueIfOwed(record.messages);
	}, [readRecord, continueIfOwed]);

	// The reattached stream settled: no turn is running and the record is current.
	// Adopting it also fires any owed continuation.
	reattachSettledRef.current = () => {
		setTurnInFlight(false);
		void syncFromServer();
	};

	// Content persisted server-side mid-turn (sub-agent artifacts, abort notes) must
	// show at once. A full snapshot sync mid-stream breaks the in-place continuation
	// merge, so this adoption is append-only: new ids go in canonical order, local
	// ones are never rewritten, and the in-flight tail stays last. syncFromServer
	// stays the full sync at idle.
	const adoptAppendOnly = useCallback(async () => {
		try {
			await readRecord({ adoption: "append" });
		} catch {
			/* transient; the idle full sync catches up */
		}
	}, [readRecord]);

	// The server inserts claimed steers right after our outgoing message, before the
	// stream produces anything, so three bounded record fetches (400ms/1s/2s) catch it.
	const turnStartStatusRef = useRef(status);
	// The window must survive the submitted→streaming flip, so the timers are
	// guarded by this ref and only dropped at unmount.
	const adoptionWindowOpenRef = useRef(false);
	const turnStartTimerRefs = useRef<ReturnType<typeof setTimeout>[]>([]);
	useEffect(() => {
		const was = turnStartStatusRef.current;
		turnStartStatusRef.current = status;
		if (was === "submitted" || status !== "submitted") return;
		adoptionWindowOpenRef.current = true;
		const timers = [400, 1000, 2000].map((ms) =>
			setTimeout(() => {
				if (adoptionWindowOpenRef.current) {
					void adoptAppendOnly();
				}
			}, ms),
		);
		// No cleanup here: this effect re-runs on every status flip, which would
		// cancel the window at submitted→streaming.
		timers.forEach((t) => {
			turnStartTimerRefs.current.push(t);
		});
	}, [status, adoptAppendOnly]);
	useEffect(() => {
		const timers = turnStartTimerRefs;
		return () => {
			adoptionWindowOpenRef.current = false;
			timers.current.forEach(clearTimeout);
			timers.current = [];
		};
	}, []);

	const [planOpen, setPlanOpen] = useState(false);
	// The overlay mounts inside the session area so the drag bar stays usable
	// while a focus owns it.
	const [mermaidFocus, setMermaidFocus] = useState<string | null>(null);
	// Carries the card's invert state so the fullscreen view matches the toggled card.
	const [figureFocus, setFigureFocus] = useState<{ svg: string; inverted: boolean } | { image: SessionImage } | null>(null);

	// Mirrors read by the Esc handler at event time.
	const mermaidFocusRef = useRef(mermaidFocus);
	mermaidFocusRef.current = mermaidFocus;
	// The figure overlay claims Esc itself, like mermaid's, so the window chain stays out.
	const figureFocusRef = useRef(figureFocus);
	figureFocusRef.current = figureFocus;
	const planOpenRef = useRef(planOpen);
	planOpenRef.current = planOpen;
	const setupOpenRef = useRef(setupOpen);
	setupOpenRef.current = setupOpen;

	// Seeded once on mount (the page doesn't carry turns), refreshed when the local
	// stream settles, and kept fresh by syncFromServer.
	const [turns, setTurns] = useState<TurnUsage[]>([]);
	const [pricing, setPricing] = useState<SessionPricing | undefined>();
	// The spacer inside the scroller renders the tail the dock (outside it) reports.
	// 208 ≈ gradient(96) + composer(~112), a pre-hydration guess replaced before paint.
	const [dockReserve, setDockReserve] = useState(208);
	const statsRequest = useRef<AbortController | null>(null);
	const syncTurns = useCallback(async () => {
		statsRequest.current?.abort();
		const request = new AbortController();
		statsRequest.current = request;
		try {
			const stats = await readStats(request.signal);
			if (!stats || request.signal.aborted) return;
			if (Array.isArray(stats.turns)) setTurns(stats.turns);
			setPricing(stats.pricing);
		} catch {
			// transient: stats stay on the last known figures
		} finally {
			if (statsRequest.current === request) statsRequest.current = null;
		}
	}, [readStats]);
	useEffect(() => {
		void syncTurns();
		return () => statsRequest.current?.abort();
	}, [syncTurns]);
	// Our own stream just ended: refetch turns (the server's persist lags by ms).
	// Server-initiated turns are announced on the events channel instead.
	const prevStatusRef = useRef(status);
	useEffect(() => {
		const transitioned = prevStatusRef.current !== "ready" && status === "ready";
		prevStatusRef.current = status;
		if (!transitioned) return;
		void syncTurns();
		// Turn-settled for our own turn arrives while the stream is still open, so the
		// handler flags it and this flip consumes the flag: replacing the view swaps the
		// streamed c_-id copies for server ids, or the next steer-adoption window would
		// render them twice. A wake fires only ≥750ms past this flip, so it isn't missed.
		if (settleAnnouncedRef.current) {
			settleAnnouncedRef.current = false;
			void syncFromServer();
		}
	}, [status, syncTurns, syncFromServer]);

	// A stream that died mid-flight: the server turn runs on behind the error banner,
	// so re-enter the in-flight watch instead of leaving the session blind. One
	// record check per error transition.
	const prevErrorStatusRef = useRef(status);
	useEffect(() => {
		const was = prevErrorStatusRef.current;
		prevErrorStatusRef.current = status;
		if (was === "error" || status !== "error") return;
		let cancelled = false;
		void (async () => {
			try {
				const record = await readRecord({ adoption: "none", isCurrent: () => !cancelled });
				if (!record) return;
				if (record.turnInFlight === true) setTurnInFlight(true);
				else void syncFromServer();
			} catch {
				/* transient: the banner stands; the next send's merge-retry heals */
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [status, readRecord, syncFromServer]);

	// One fetch of /api/jobs drives every job surface and re-syncs the transcript once
	// when a job settles. Fetched on mount, per jobs-changed (debounced 250ms to
	// coalesce sub-agent bursts), and on channel resync.
	//
	// A settle can arrive while the learner's own turn is still streaming. Syncing
	// then would swap in a stale snapshot and break the in-place continuation merge
	// (duplicate message ids), so a settle during a busy turn defers the sync.
	const [jobs, setJobs] = useState<JobRecord[]>([]);
	const localStreamRef = useRef(false);
	localStreamRef.current = localStream;
	const jobStatusRef = useRef<Map<string, string>>(new Map());
	// A settle seen during a busy turn: the sync is owed, not dropped.
	const pendingSyncRef = useRef(false);
	// The first read adopts existing history without nudging; a nudge is only owed
	// for a running job not yet seen this session.
	const firstFetchRef = useRef(true);
	// Fired through a ref so a stale closure never fetches an old chatId.
	const fetchDebounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const fetchJobsRef = useRef<() => void>(() => {});
	const fetchJobs = useCallback(async () => {
		try {
			const res = await fetch(`/api/jobs?chatId=${encodeURIComponent(chatId)}`);
			if (!res.ok) return;
			const data = (await res.json()) as { jobs?: JobRecord[]; turnInFlight?: boolean };
			const list = data.jobs ?? [];
			for (const j of list) {
				const prev = jobStatusRef.current.get(j.id);
				if (prev === "running" && j.status !== "running") {
					// The record is only complete when no turn is in flight locally or
					// server-side, so the full sync waits for idle; delivered content
					// still shows at once via the append-only adoption.
					if (localStreamRef.current || data.turnInFlight === true) {
						pendingSyncRef.current = true;
						void adoptAppendOnly();
					} else {
						void syncFromServer();
					}
				}
				jobStatusRef.current.set(j.id, j.status);
			}
			firstFetchRef.current = false;
			if (
				pendingSyncRef.current &&
				!localStreamRef.current &&
				data.turnInFlight !== true
			) {
				pendingSyncRef.current = false;
				void syncFromServer();
			}
			setJobs(list);
		} catch {
				/* transient; the next jobs-changed announcement re-fetches */
		}
	}, [chatId, syncFromServer, adoptAppendOnly]);
	fetchJobsRef.current = () => void fetchJobs();
	// The immediate (non-debounced) read on mount and chat switch. A switch keeps the
	// status map: job ids are unique per chat, and a newly seen running job may still nudge.
	useEffect(() => {
		firstFetchRef.current = jobStatusRef.current.size === 0;
		void fetchJobs();
	}, [fetchJobs]); // identity changes exactly on chatId
	useServerEvent("jobs-changed", (p) => {
		if (p.chatId != null && p.chatId !== chatId) return; // ours or unattributed
		if (fetchDebounceRef.current) clearTimeout(fetchDebounceRef.current);
		fetchDebounceRef.current = setTimeout(() => {
			fetchDebounceRef.current = undefined;
			fetchJobsRef.current();
		}, 250);
	});
	// Reconnect catch-up: events missed while the channel was down.
	useServerResync(() => fetchJobsRef.current());
	useEffect(
		() => () => {
			if (fetchDebounceRef.current) clearTimeout(fetchDebounceRef.current);
		},
		[],
	);

	// Every turn this chat runs is announced on the events channel (handoff, job
	// wake, another tab). Handlers read refs because events fire between renders.
	const statusRef = useRef(status);
	statusRef.current = status;
	// Turn-settled arrived for our own turn; the ready flip consumes this flag to
	// canonize the view onto the now-durable record.
	const settleAnnouncedRef = useRef(false);
	useServerEvent("turn-started", (p) => {
		// beginTurn emits before registerTurn, so a GET /stream in that sub-ms window
		// gets a settled response; the later turn-settled heals it. Don't engineer around it.
		if (p.chatId !== chatId) return;
		if (localStreamRef.current) return; // our own turn (avoids the 409 race)
		if (turnInFlightRef.current) return; // already attached
		attachToRunningTurn();
	});
	useServerEvent("turn-settled", (p) => {
		if (p.chatId !== chatId) return;
		if (localStreamRef.current) {
			// Our [DONE] path owns the busy settle, but this event (which reliably
			// beats [DONE]) guarantees the record is durable. Flag it; the ready flip
			// canonizes the view. If [DONE] won instead, the idle branch below synced.
			settleAnnouncedRef.current = true;
			return;
		}
		if (turnInFlightRef.current) {
			// The attached stream's terminal frame owns the normal settle; syncing here
			// would swap a stale snapshot mid-stream. Only the error case heals here.
			if (statusRef.current === "error") {
				setTurnInFlight(false);
				clearError();
				void syncFromServer();
			}
			return;
		}
		// Fully idle: a turn we never saw. Adopt now.
		void syncFromServer();
	});
	useServerEvent("compaction-changed", (p) => {
		// Sends gate while the background summary runs (the server awaits it anyway;
		// this keeps the affordance honest). record-changed carries the marker in.
		if (p.chatId !== chatId) return;
		setCompacting(p.running);
	});
	useServerEvent("record-changed", (p) => {
		// A silent dismissal moves only the record. Busy states ignore it: a running
		// turn owns the view, and the write is 409-guarded against exactly that.
		if (p.chatId !== chatId) return;
		if (localStreamRef.current || turnInFlightRef.current) return;
		void syncFromServer();
	});

	const onSend = () => {
		if (!isInteractionScopeEligible(sessionFindScopeRef.current, controller) || sendLease.held) return;
		// Writing to the teacher brings you back to where the lesson is.
		showLivePart();
		if (openingDraftRef.current !== null) { deliverOpeningPrompt(textRef.current.trim(), true); return; }
		void prepareText();
	};

	const railDocked = paged && sessionWidth >= RAIL_MIN_WIDTH && !sideThread.state;
	railDockedRef.current = railDocked;
	const railShown = railDocked && outlineOpen;

	// One transcript row: message `mi`, only its parts [from, to) (a lesson page
	// shows the slice of a message on its side of a cut).
	const renderRow = (m: (typeof messages)[number], mi: number, from = 0, to = m.parts.length) =>
		m.role === "user" && isSubagentSteer(m) ? (
			// No bubble: the artifact card sits in the column directly. The index key
			// covers older transcripts that can hold empty ids.
			<SubagentSteerCard key={m.id || `m-${mi}`} message={m} />
		) : m.role === "user" && m.parts.some((p) => p.type === "data-probe-handoff") ? (
		// The handoff wake is scaffolding, never a user bubble; the divider is the seam.
		paged ? null : <PhaseDivider key={m.id || `m-${mi}`} phase="plan" />
			) : m.role === "user" && m.parts.length > 0 && m.parts.every((p) => p.type.startsWith("data-")) ? (
		// Data-only user messages render as cards, not bubbles; the user branch below
		// renders text only and would show an empty bubble.
		<Fragment key={m.id || `m-${mi}`}>
			{m.parts.map((part, pi) => {
				switch (part.type) {
					case "data-graph-context":
						return <GraphContextCard key={pi} data={part.data as GraphContextData} />;
					case "data-compaction":
						return <CompactionMomentDivider key={pi} data={part.data as CompactionDividerData} />;
					case "data-compaction-cut":
						return <CompactionCutDivider key={pi} data={part.data as CompactionDividerData} />;
					case "data-practice-thinking":
						return <ThinkingCard key={pi} data={part.data as PracticeThinkingData} />;
					case "data-practice-next":
						return (
							<div
								key={pi}
								data-testid="practice-next-line"
								className="my-4 flex items-center justify-center gap-1.5 font-ui text-xs font-medium uppercase tracking-wide text-muted-foreground"
							>
								<ArrowRightIcon className="size-3" />
								Next problem
							</div>
						);
					default:
						return null;
				}
			})}
		</Fragment>
			) : (
			<Fragment key={m.id || `m-${mi}`}>
			{/* Teaching begins at the first nodeId-tagged quiz. If the flip is at the
			message's first step the divider goes before the whole block; a later step
			gets it at that boundary in the loop below. Prepended, never a replacement
			branch, since the teach group is a real message with content. */}
			{!paged &&
			m.role === "assistant" &&
			mi > 0 &&
			phases[mi] === "teach" &&
			phases[mi - 1] !== "teach" &&
			teachStepIndex(m.parts) === -1 ? (
				<PhaseDivider key={`teach-${m.id || `m-${mi}`}`} phase="teach" />
			) : null}
			{m.role === "user" ? (
				/* User text renders plain: the model's LaTeX pipeline isn't applied to
				    learner-authored text. */
					<div
				data-testid="user-message"
				data-older-transcript-row={mi < newestTurnFrom ? "" : undefined}
				className="my-2 w-full border-l-[calc(3ch-14px)] border-muted-foreground/30 bg-card py-1 pl-[14px] pr-4 font-ui text-xs"
			>
						<div className="font-medium uppercase tracking-wide text-muted-foreground">You</div>
						<div className="lh-prose whitespace-pre-wrap text-foreground">
							<PathText text={m.parts.filter((p) => p.type === "text").map((p) => p.text).join("\n")} />
						</div>
						<SubmittedImages images={m.parts.filter((part) => part.type === "image").map(part => ({ type: "image" as const, data: part.data as string, mimeType: part.mimeType as string }))} />
					</div>
			) : (
			<Message from="assistant" className="max-w-full" data-older-transcript-row={mi < newestTurnFrom ? "" : undefined}>
			<MessageContent className="w-full">
					{m.parts.map((part, pi) => {
						// A page shows only its slice of a message split at a cut.
						if (pi < from || pi >= to) return null;
						const isLastPart = mi === messages.length - 1 && pi === m.parts.length - 1;
						// When the teach flip happens in a later step, its PhaseDivider
						// replaces this boundary's plain hairline.
						const teachBoundary =
							!paged &&
							m.role === "assistant" &&
							mi > 0 &&
							phases[mi] === "teach" &&
							phases[mi - 1] !== "teach" &&
							teachStepIndex(m.parts) === pi;
						// A tool call that errored back to the agent is invisible retry work;
						// show one quiet line instead of silence. Aborts are terminal, so they stay silent.
						if (
							part.state === "output-error" &&
							part.type.startsWith("tool-") &&
							part.errorText !== "Operation aborted"
						) {
							return (
								<SystemLine key={`retry-${pi}`} testId="tool-retry">
									Retrying…
								</SystemLine>
							);
						}
						switch (part.type) {
							case "text": {
								const sourceId = textPartMessageId(part.id);
								const anchor = sourceId && sourceTextParts.get(sourceId) === part.id ? messageAnchorId(sourceId) : undefined;
								return (
									<div key={part.id || pi} id={anchor} data-source-message-id={sourceId ?? undefined} className="lh-source-passage">
										<RevealText text={part.text ?? ""} animate={m.role === "assistant" && !!part.id && settledText.current !== null && !settledText.current.ids.has(part.id)} />
									</div>
								);
							}
							case "reasoning":
								return (
									<Reasoning key={pi} isStreaming={status === "streaming" && isLastPart} className="mb-2">
										<ReasoningTrigger />
										<ReasoningContent>{part.text ?? ""}</ReasoningContent>
									</Reasoning>
								);
							case "step-start":
								// At a page's first step the side-question entry belongs to the
								// page before (it closes that block).
								return <Fragment key={`step-${pi}`}>
									{(pi > from || from === 0) && renderSideEntry(sideEntries.get(m.id)?.get(pi))}
									{teachBoundary ? <PhaseDivider phase="teach" /> : pi > from ? <Separator className="my-3" /> : null}
								</Fragment>;
							case "data-plan-block":
								// A frozen snapshot, rendered as carried, never re-derived.
								return (
									<PlanBlock
										key={pi}
										data={part.data as PlanBlockData}
										onOpen={() => setPlanOpen(true)}
									/>
								);
							case "tool-quiz":
							case "tool-probe":
							case "tool-ask_user_question":
							case "tool-explain":
							case "tool-recall": {
								const malformed = !busy && malformedQuestions.find(call => call.messageId === part.sourceMessageId && call.contentIndex === part.sourceContentIndex && call.toolCallId === part.toolCallId);
								if (malformed) return <MalformedQuestion key={pi} disabled={!!pending || compacting}
									reason={pending ? "Answer or discard the remaining question first." : undefined}
									onRetry={() => {
										draftRef.current = null;
										void send({ type: "retry-question", messageId: malformed.messageId, contentIndex: malformed.contentIndex, toolCallId: malformed.toolCallId });
									}} />;
								// Pending questions live in the dock; answered ones render here.
								if (part.state === "output-available") {
									return (
										<AnsweredCard key={pi} answer={part.output as QuestionAnswerData} input={part.input} toolCallId={part.toolCallId}
											animate={!!part.toolCallId && settledText.current !== null && !settledText.current.ids.has(`answer:${part.toolCallId}`)} />
									);
								}
								return null;
							}
							default: {
								if (part.type.startsWith("tool-")) return <ToolPartRenderer key={pi} part={part} />;
								return null;
							}
						}
					})}
				</MessageContent>
				{m.role === "assistant" && renderSideEntry(sideEntries.get(m.id)?.get(to))}
			</Message>
			)}
		</Fragment>
	);

	return (
		<ChatActionsContext.Provider
			value={{
				chatId,
				syncFromServer,
				sendText: (t: string) => { void prepareText(t); },
				openSetup: () => setSetupOpen(true),
			}}
		>
		<SessionMermaidContext.Provider
			value={{
				openMermaid: setMermaidFocus,
				openFigure: (svg, inverted) => setFigureFocus({ svg, inverted }),
				openImage: image => setFigureFocus({ image }),
			}}
		>
		<JobsContext.Provider value={jobs}>
		<CitationActionsContext.Provider value={citationActions}>
		{/* The plan panel is a full-height sibling of the transcript column. The
		    dock overlays the column bottom; a spacer in the transcript reserves its
		    height. data-session-surface scopes reading rules in globals.css. */}
		<div data-session-surface="" className="flex h-dvh">
			<div ref={sessionColumnRef} className="flex min-w-0 flex-1 flex-col">
				{/* Fixed h-15, not auto: the sidebar toggle renders only while the
				    sidebar is closed, and an auto-height row would collapse. 60px also
				    matches the sidebar's wordmark band so the border-b continues it. */}
				<TopBar
					// Not a drag surface while renaming: app-region:drag would eat the
					// mousedown, so click-to-escape could never fire.
					drag={!renaming}
					onMouseDown={(e) => {
						// Any mousedown outside the input blurs it, running the onBlur commit.
						if (renaming && e.target !== titleInputRef.current) titleInputRef.current?.blur();
					}}
				>
					{renaming ? (
						<>
							<input
								ref={titleInputRef}
								value={titleDraft}
								onChange={(e) => setTitleDraft(e.target.value)}
								onKeyDown={(e) => {
									if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
									if (e.key === "Enter") void commitRename(titleDraft);
									// Closing rename must not also abort a turn.
									else if (e.key === "Escape") {
										controller.claimEscape(e);
										e.stopPropagation();
										setRenaming(false);
									}
								}}
								onBlur={() => void commitRename(titleDraft)}
								spellCheck={false}
								aria-label="Session title"
								title="Rename this session"
								className="lh-no-drag min-w-[8ch] max-w-[70%] shrink-0 bg-transparent font-ui text-sm font-medium text-foreground caret-current outline-none [field-sizing:content]"
							/>
							{/* Spacer keeps the chips at the right edge; clicks here commit
							    via the header mousedown handler. */}
							<div className="min-w-4 flex-1" aria-hidden="true" />
						</>
					) : (
					<>
						<Hint
							label="Rename session"
							action="rename-session"
							side="bottom"
						>
<button
							type="button"
														onClick={() => {
								setTitleDraft(titleText);
								setRenaming(true);
							}}
							className="lh-no-drag -mx-1.5 min-w-4 shrink cursor-text truncate rounded-sm px-1.5 py-0.5 text-left font-ui text-sm font-medium text-foreground transition-colors duration-100 hover:bg-jlt-hover"
						>
							{titleText}
							</button>
						</Hint>
							{/* Spacer keeps the chips at the right edge and stays a drag surface. */}
							<div className="min-w-4 flex-1" aria-hidden="true" />
					</>
					)}
					<PathProgress
						steps={planStepList}
						entries={outline}
						selected={selectedPart}
						onSelect={(index) => openPart(index, index === livePart ? "bottom" : "top")}
						working={busy}
						docked={railDocked}
						railOpen={railShown}
						onToggleRail={toggleOutline}
					/>
					{messages.length > 0 && <MakeVideoButton chatId={chatId} title={titleText} />}
				</TopBar>

				<SessionFind scopeRef={sessionFindScopeRef} scrollContextRef={scrollContextRef} onOpenChange={onFindOpenChange} />
				<div ref={sessionFindScopeRef} className="relative flex min-h-0 flex-1">
				<Conversation className="h-full min-w-0 flex-1" initial="instant" contextRef={scrollContextRef}>
					<SessionMessageNavigation />
					<TranscriptElementReporter onElement={setTranscriptElement} />
					<ConversationContent className="min-h-full gap-0 p-0">
						<div data-session-find-root="" className={`${COLUMN} flex flex-1 flex-col gap-4 pt-4`}>
							{messages.length === 0 && !busy && (
								<ConversationEmptyState
									title="New session"
									description="The teacher will open by probing what you already know."
								/>
							)}

							{!paged
								? messages.map((m, mi) => renderRow(m, mi))
								: findOpen
									// Find shows every page so it searches the whole lesson;
									// closing it opens the page of the match.
									? lessonPartList.map((part, index) => (
										<section key={part.key} data-lesson-part={index} className="flex flex-col gap-4">
											<PartHeading label={partLabel(part, planStepList.length)} title={partTitle(part, titleText, planStepList.length)} />
											{pageRows(messages, lessonPartList, index).map((row) => renderRow(messages[row.mi]!, row.mi, row.from, row.to))}
										</section>
									))
									: (() => {
										const part = lessonPartList[selectedPart]!;
										const around = (index: number) => {
											const other = lessonPartList[index];
											return other ? { index, label: partLabel(other, planStepList.length), name: entryName(other) } : null;
										};
										return (
											<section
												key={part.key}
												data-lesson-part={selectedPart}
												data-testid="lesson-page"
												data-turn={pageTurn.current.turn ?? undefined}
												className="jlt-page flex flex-col gap-4"
											>
												<PartHeading
													label={partLabel(part, planStepList.length)}
													title={partTitle(part, titleText, planStepList.length)}
													onPrevious={selectedPart > 0 ? () => openPart(selectedPart - 1) : undefined}
													onNext={selectedPart < livePart ? () => openPart(selectedPart + 1, selectedPart + 1 === livePart ? "bottom" : "top") : undefined}
												/>
												{pageRows(messages, lessonPartList, selectedPart).map((row) => renderRow(messages[row.mi]!, row.mi, row.from, row.to))}
												{selectedPart < livePart && (
													<PartPager
														previous={around(selectedPart - 1)}
														next={around(selectedPart + 1)}
														live={selectedPart + 1 < livePart ? { index: livePart, label: partLabel(lessonPartList[livePart]!, planStepList.length) } : null}
														onSelect={(index) => openPart(index, index === livePart ? "bottom" : "top")}
													/>
												)}
											</section>
										);
									})()}

							{/* Shows from the instant of any token-producing action until the
							    turn's first applied event. An arrived-but-empty message renders
							    the thinking row, so the two never overlap. */}
							{/* Never overlaps the thinking placeholder: the compaction gate sits
							    before beginTurn and the settle kick runs after endTurn. */}
							{compacting && (
								<span className="flex items-center gap-2 font-ui text-xs font-medium uppercase tracking-wide text-muted-foreground">
									<BrailleSpinner label="Compacting context" />
									<Shimmer duration={1}>COMPACTING CONTEXT…</Shimmer>
								</span>
							)}
							{(status === "submitted" || turnInFlight) && (selectedPart === livePart || findOpen) && (
								<PendingTurnIndicator />
							)}
							{openingError && <p role="alert" className="text-sm text-destructive">{OPENING_PROMPT_FAILURE}</p>}
							{error && (
								<div className="flex items-center justify-between gap-3 rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm">
									<span>Something went wrong: {error.message}</span>
									{retryable && (
										<Button variant="outline" size="xs" data-testid="retry-failed-turn" onClick={retryFailedTurn}>
											Retry
										</Button>
									)}
								</div>
							)}
						</div>

						{/* Keeps at-rest transcript content scrolling clear of the overlay. */}
						<div aria-hidden data-testid="dock-spacer" style={{ height: dockReserve }} />
				</ConversationContent>
				{/* An overlay sibling of the scroller (the use-stick-to-bottom pattern). */}
				<DockOverlay
					pending={pending}
					onPrepareBuiltin={prepareBuiltin}
					onPrepareThinking={prepareThinking}
					preparing={sending}
					preparationStatus={<>
						{preparationError && <p role="alert" className="px-4 py-2 text-sm text-destructive">{preparationError}</p>}
					</>}
					reconciliation={reconciliation}
					onRetrySync={() => { void reconcile(); }}
					initialQuestionDraft={pending ? questionDraft(pending.key)?.form : undefined}
					onSaveQuestionDraft={(form) => { if (pending) saveQuestionDraft(pending.key, { form }); }}
					workingRef={workingRef}
					practice={activeProblem}
					compactionRunning={compacting}
					onSubmitThinking={submitThinking}
					chatId={chatId}
					requiresReveal={requiresReveal}
					readingThinking={readingThinkingSeed.value}
					readingThinkingRevision={readingThinkingSeed.revision}
					onReadingThinking={applyReadingThinking}
					phase={phases.at(-1) ?? "probe"}
					onReserve={setDockReserve}
					dictationCancel={dictation.cancel}
					queuedSteers={visibleQueuedSteers(steerQueue, nativeMessages)}
					setupCta={
						zeroKeys ? (
							<ZeroKeysPill onOpen={() => setSetupOpen(true)} />
						) : (
							!configured && (
								<div className="pointer-events-auto mb-2 flex justify-center">
									<button
										type="button"
										data-testid="setup-cta"
										onClick={() => setSetupOpen(true)}
										className="rounded-sm border border-border bg-card px-3 py-1.5 font-ui text-xs text-foreground transition-colors hover:border-muted-foreground/50 hover:bg-accent cursor-pointer"
									>
										Set up your models
									</button>
								</div>
							)
						)
					}
					composer={
						<ChatSessionComposer
							// Stop aborts any in-flight turn server-side, including reattached
							// and wake turns; stop() alone would only detach our view.
							busy={busy}
							value={textRef.current}
							revision={composerDraftRevision}
							onChange={recordComposerText}
							inputRef={composerInputRef}
							onSend={onSend}
							onStop={abortInFlightTurn}
							sendAllowed={sendAllowed}
							dictationActive={dictation.active}
							onEscape={dictation.active ? dictation.cancel : undefined}
							// The placeholder is the hint for Enter-on-empty.
							nextProblem={nextReady}
							onNext={sendNext}
							placeholder={nextReady ? "Ask anything, or press Enter for the next one" : composerPlaceholder(busy)}
						/>
					}
					onSubmitAnswer={(output) => {
						if (!pending) return;
						showLivePart();
						// The hook appends the optimistic graded result and the server persists
						// it before the turn. Dismissals ride this callback too.
						saveQuestionDraft(pending.key, { readingThinking: readingThinkingRef.current });
						const reading = readingThinkingRef.current.trim() || undefined;
						// The pending-id effect clears this only when the question
						// actually leaves. An offline preflight keeps the draft visible.
						const send = () => submitAnswer(pending.tool, pending.toolCallId, reading ? { ...output, readingThinking: reading } : output, pending.key);
						// Never wait for the helper. The server atomically appends new
						// raw side updates with this main answer.
						send();
					}}
				/>
				</Conversation>
				{railShown && (
					<LessonRail>
						<LessonOutlineList
							entries={outline}
							selected={selectedPart}
							working={busy}
							onSelect={(index) => openPart(index, index === livePart ? "bottom" : "top")}
						/>
					</LessonRail>
				)}
				{sideThread.state && (
					<SideThreadPanel>
						<SideThreadBody
							key={sideThread.state.threadId}
							state={sideThread.state}
							chatId={chatId}
							draft={sideThread.draftFor(sideThread.state.threadId)}
							readDraft={sideThread.draftFor.bind(null, sideThread.state.threadId)}
							dictation={sideDictationFor(sideThread.state.threadId)}
							onDraftChange={sideThread.saveDraft.bind(null, sideThread.state.threadId)}
							onAsk={(text, retry) => sideThread.ask(text, retry, sideThread.state!.threadId)}
							onStop={sideThread.stop}
							onExpand={sideThread.expand}
							onFloat={sideThread.float}
							onClose={closeSideThread}
							onCurrentStep={goToCurrentSideStep}
						/>
					</SideThreadPanel>
				)}

				{/* Mounted inside the session area so the top bar stays draggable while
				    a focus is open. */}
				{mermaidFocus !== null && (
					<MermaidOverlay chart={mermaidFocus} onClose={() => setMermaidFocus(null)} />
				)}
				{figureFocus !== null && (
					<MermaidOverlay
						{...figureFocus}
						onClose={() => setFigureFocus(null)}
					/>
				)}
				{planOpen && <PlanPopup messages={messages} onClose={() => setPlanOpen(false)} />}
				<SelectionToolbar viewport={transcriptElement} actions={selectionActions} />
				{citationEdit && (
					<CitationCommentPopover
						key={`${citationEdit.start}:${citationEdit.link}`}
						target={citationEdit}
						transcript={transcriptElement}
						composer={() => citationEdit.input?.isConnected ? citationEdit.input : citeInput()}
						onClose={() => setCitationEdit(null)}
						onSend={() => {
							const input = citationEdit.input?.isConnected ? citationEdit.input : citeInput();
							if (input === composerInputRef.current) onSend();
							else if (input) requestAnimationFrame(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
						}}
					/>
				)}
				<AbortTurnDialog mode={abortAsk} onClose={closeAbortAsk} onConfirm={confirmAbort} busy={busy} />
				</div>
				<StatsBar
					turns={turns}
					contextTokens={contextTokens}
					cliContextWindow={cliContextWindowOf(nativeMessages)}
					pricing={pricing}
					dictationSlot={<DictationBar dictation={dictation} />}
					chatId={chatId}
					onModelChange={setSelectedModel}
					leadingSlot={<BackgroundWorkLine />}
				/>
			</div>
		</div>
		</CitationActionsContext.Provider>
		</JobsContext.Provider>
		</SessionMermaidContext.Provider>
		{/* One mount serves the setup CTA, the refused-send interception, and job
		    cards. Save and Esc both keep the draft in the composer; the server is the gate. */}
		<SetupDialog
			open={setupOpen}
			onClose={() => setSetupOpen(false)}
			onDone={() => {
				setSetupOpen(false);
				// Save only saves; the learner sends the restored draft themselves.
			}}
		/>
		</ChatActionsContext.Provider>
	);
}

/** An open overlay claims Esc (closing itself) before the abort chain may open
 *  its confirm, so it never dismisses a pending question underneath. Priority
 *  follows stacking order. */
export type EscAbortTarget = "side-thread" | "mermaid" | "plan" | "setup" | "question" | "problem" | "turn" | null;
/**
 * The gate is "no real conversation yet", not emptiness: a session started with
 * map picks carries a graph-context marker as message[0], which must not
 * swallow the first send.
 */
export function initialPromptOwed(messages: readonly { role: string }[], prompt: string | undefined): boolean {
	if (!prompt) return false;
	return !messages.some((m) => m.role === "user" || m.role === "assistant");
}

export function escAbortTarget(s: {
	abortAsk: boolean;
	sideThread?: boolean;
	mermaidFocus: boolean;
	planOpen: boolean;
	setupOpen: boolean;
	pending: boolean;
	problem: boolean;
	busy: boolean;
}): EscAbortTarget {
	if (s.abortAsk) return null; // the popup's own Esc, claimed by the dialog
	if (s.sideThread) return "side-thread";
	if (s.mermaidFocus) return "mermaid";
	if (s.planOpen) return "plan";
	if (s.setupOpen) return "setup";
	if (s.pending) return "question";
	if (s.problem) return "problem";
	if (s.busy) return "turn";
	return null;
}

// A teach-phase question arrives collapsed after the composer (the learner reads
// first) but open after another question, since the reading already happened.
export function revealArrival(wasQuestion: boolean): { expanded: boolean; revealed: boolean } {
	return wasQuestion ? { expanded: true, revealed: true } : { expanded: false, revealed: false };
}

/**
 * Open only if the learner is at the bottom following along. Decided during
 * render: an after-paint effect paints one stale-open frame first.
 */
export function probeArrivalExpanded(isAtBottom: boolean): boolean {
	return isAtBottom;
}

/**
 * A reserve growth while a question is pending is our own dock stretching, not
 * the learner leaving, so the fold machine ignores scroll for a beat. Shrinks
 * never stamp: that would mute the at-bottom re-expand and leave the dock stuck collapsed.
 */
export function shouldStampGeometryMute(nextH: number, prevH: number, pending: boolean): boolean {
	return pending && nextH > prevH + 1;
}

/** Its ref lands after first render, so poll until StickToBottom attaches it. */
function TranscriptElementReporter({ onElement }: { onElement: (element: HTMLElement | null) => void }) {
	const { scrollRef } = useStickToBottomContext();
	useEffect(() => {
		if (scrollRef.current) { onElement(scrollRef.current); return () => onElement(null); }
		const id = window.setInterval(() => {
			if (!scrollRef.current) return;
			window.clearInterval(id);
			onElement(scrollRef.current);
		}, 50);
		return () => { window.clearInterval(id); onElement(null); };
	}, [scrollRef, onElement]);
	return null;
}

/**
 * Overlaid at the bottom of the column rather than in flow: an in-flow dock is
 * scroll geometry, so folding it shrinks the content and the browser's clamp
 * re-expands it. As an overlay the fold is visual only. The question form stays
 * mounted while collapsed so a half-made selection survives.
 */
export function DockOverlay({
	pending,
	onPrepareBuiltin, onPrepareThinking, preparing, preparationStatus,
	reconciliation, onRetrySync,
	initialQuestionDraft,
	onSaveQuestionDraft,
	workingRef,
	practice,
	compactionRunning,
	onSubmitThinking,
	requiresReveal,
	readingThinking,
	readingThinkingRevision,
	onReadingThinking,
	phase,
	composer,
	onSubmitAnswer,
	chatId,
	onReserve,
	dictationCancel,
	setupCta,
	queuedSteers,
}: {
	pending: ReturnType<typeof pendingQuestionOf>;
	onPrepareBuiltin: PrepareBuiltinSubmission;
	onPrepareThinking: PrepareThinkingSubmission;
	/** A send is in flight (dictation finish through acknowledgment). */
	preparing: boolean;
	preparationStatus: React.ReactNode;
	reconciliation: "ready" | "syncing" | "failed";
	onRetrySync(): void;
	initialQuestionDraft?: QuestionFormDraft;
	onSaveQuestionDraft: (draft: QuestionFormDraft) => void;
	/** The dock's current unsubmitted working, for the side thread. */
	workingRef?: { current: string };
	/** Affordance only; the server's registry is the real gate. */
	compactionRunning: boolean;
	/** Replaces the composer like a pending question; null in teaching sessions. */
	practice: { toolCallId: string; input: unknown } | null;
	onSubmitThinking: (text: string) => void;
	requiresReveal: boolean;
	/** Owned by the parent so the submit and dismissal paths outside this overlay can merge it. */
	readingThinking: string;
	readingThinkingRevision: number;
	onReadingThinking: (v: string) => void;
	/** Session phase at the pending question; scales the thinking field. */
	phase: Phase3;
	composer: React.ReactNode;
	onSubmitAnswer: (output: QuestionAnswerData) => void;
	chatId: string;
	/** Settled height (block + gradient), fed to the transcript's spacer. */
	onReserve: (h: number) => void;
	/** Esc in a pending question's field stops dictation. */
	dictationCancel?: () => void;
	/** Already filtered to undrained steers. */
	queuedSteers: QueuedSteerLine[];
	setupCta?: React.ReactNode;
}) {
	const controller = useInteractionLayers();
	const { isAtBottom, scrollToBottom, scrollRef } = useStickToBottomContext();
	// Read during render by the arrival block below; an effect would be a frame late.
	const atBottomRef = useRef(isAtBottom);
	atBottomRef.current = isAtBottom;
	// A pending check on reload starts collapsed too; it must not pop open.
	const [expanded, setExpanded] = useState(!requiresReveal);
	// Until the learner opens the invitation, the scroll machine must not
	// auto-expand at the bottom.
	const [revealed, setRevealed] = useState(false);
	const revealPending = requiresReveal && !revealed;

	const pendingId = pending?.key ?? null;
	const readingInputRef = useRef<HTMLDivElement>(null);
	const ownsDock = !!pending || !!practice;
	const initialPendingRef = useRef(pendingId);

	// Arrival state is applied during render, before the first paint. Otherwise the
	// previous question's expanded=true paints one open frame, the dock reserves that
	// height permanently, and a collapsed question scrolls as if it had opened.
	const prevPendingIdRef = useRef(pendingId);
	if (pendingId !== prevPendingIdRef.current) {
		const wasQuestion = prevPendingIdRef.current !== null;
		prevPendingIdRef.current = pendingId;
		if (pendingId && requiresReveal) {
			const arrival = revealArrival(wasQuestion);
			setExpanded(arrival.expanded);
			setRevealed(arrival.revealed);
		} else if (pendingId) {
			// Open only if following at the bottom, painted in this render.
			setExpanded(probeArrivalExpanded(atBottomRef.current));
		}
	}

	// Open/closed is decided during render above; this only owns the scroll for an
	// at-bottom arrival, under the fold suppression (the arrival's growth outruns the
	// scroll catch-up and would read as the learner leaving). No scroll on session mount.
	useEffect(() => {
		if (!pendingId || pendingId === initialPendingRef.current) return;
		if (!requiresReveal && atBottomRef.current) void suppressFoldDuringReveal();
		// fire only when a new question lands
	}, [pendingId]);

	// Position, not velocity: the overlay never moves scroll geometry, so the
	// thresholds can hug the bottom. The dead band keeps trackpad drift from chattering.
	const expandedRef = useRef(expanded);
	expandedRef.current = expanded;
	// A pending question or an active practice problem owns the dock.
	const pendingRef = useRef(ownsDock);
	pendingRef.current = ownsDock;
	const requiresRevealRef = useRef(requiresReveal);
	requiresRevealRef.current = requiresReveal;
	const revealedRef = useRef(revealed);
	revealedRef.current = revealed;

	const blockRef = useRef<HTMLDivElement>(null);
	const viewportRef = useRef<HTMLDivElement>(null);
	const bodyRef = useRef<HTMLDivElement>(null);
	const shellRef = useRef<HTMLDivElement>(null);
	const contentRef = useRef<HTMLDivElement>(null);
	const mode = pending
		? `question:${pending.key}`
		: practice
			? `practice:${practice.toolCallId}`
			: "chat";

	// Width from the dock container's right edge to the block's, tracked live by a
	// ResizeObserver so it never lags during drag-resizes.
	const [blockW, setBlockW] = useState(0);
	// px per rem for the dock's geometry.
	const [rem, setRem] = useState(16);
	const blockWRef = useRef(0);
	// A resize or rewrap re-clamps scrollTop and emits phantom scroll events, so the
	// fold machine ignores scroll for a beat after. Width changes stamp here; height
	// growth stamps in offer. Shrinks never stamp: the fold's own morph shrinks the
	// block, and stamping it would mute the at-bottom re-expand.
	const geometryAtRef = useRef(0);
	useIsoLayoutEffect(() => {
		const block = blockRef.current;
		if (!block) return;
		const measure = () => {
			setRem(rootRem(block.ownerDocument));
			const next = Math.round(block.offsetWidth);
			if (Math.abs(next - blockWRef.current) > 1) {
				blockWRef.current = next;
				setBlockW(next);
				geometryAtRef.current = Date.now();
			}
		};
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(block);
		return () => ro.disconnect();
	}, []);

	// While a native question is expanded, the whole bottom region takes the width
	// the question card solved for, capped at the transcript width. Everything else
	// keeps the default 46rem. The request carries only geometry and font inputs, never typing state.
	const { appearance } = useAppearance();
	const adaptive = appearance.adaptiveQuestions && !!pending;
	// The card's shell may line up with the transcript's text column; a set width caps it.
	const containerMax = dockContainerMax(blockW, rem, appearance.transcriptMaxWidth);
	const fontKey = layoutFontKey(appearance);
	const geometry = questionCardGeometry(rem);
	const DOCK_W = geometry.container;
	const layoutRequest = useMemo(
		() => (adaptive && blockW > 0
			? { available: Math.max(containerMax - geometry.chrome, 0), base: geometry.base, floor: geometry.floor, key: fontKey }
			: null),
		[adaptive, blockW, containerMax, fontKey, geometry.chrome, geometry.base, geometry.floor],
	);
	const [questionLayout, setQuestionLayout] = useState<QuestionLayout | null>(null);
	const adaptedW = adaptive && expanded && !revealPending && questionLayout && questionLayout.width + geometry.chrome > DOCK_W
		? questionLayout.width + geometry.chrome
		: null;
	const dockRef = useRef<HTMLDivElement>(null);
	const widthMorphRef = useRef<ReturnType<typeof createDockWidthMorph> | null>(null);
	if (!widthMorphRef.current) widthMorphRef.current = createDockWidthMorph();
	useIsoLayoutEffect(() => () => widthMorphRef.current?.dispose(), []);

	// The reserve grows immediately, but never shrinks while a question or
	// practice problem owns the dock: shrinking flow space could pin a nearby
	// learner back to the bottom. Composer mode may give space back.
	const reserveRef = useRef(0);
	const offer = useCallback((blockH: number) => {
		const next = blockH + GRADIENT_H;
		if (next <= reserveRef.current + 0.5 && pendingRef.current) return;
		// Stamp growth at the source, including child-only field resizes, so
		// stick-to-bottom's catch-up is not mistaken for the learner leaving.
		if (shouldStampGeometryMute(next, reserveRef.current, pendingRef.current)) geometryAtRef.current = Date.now();
		reserveRef.current = next;
		onReserve(next);
	}, [onReserve]);

	// The scroller reserves symmetric scrollbar gutters, so inset the overlay's right
	// edge by the gutter to keep it off the scrollbar (zero with overlay scrollbars).
	const [sbInset, setSbInset] = useState(0);
	const stateKey = dockStateKey(mode, ownsDock, expanded);
	const heightMorphRef = useRef<ReturnType<typeof createDockMorph> | null>(null);
	if (!heightMorphRef.current) heightMorphRef.current = createDockMorph();
	const retargetOpening = useCallback(() => heightMorphRef.current?.retarget(stateKey), [stateKey]);
	useIsoLayoutEffect(() => () => heightMorphRef.current?.dispose(), []);
	// Mid-width-morph heights aren't settled; the morph's finish offers the natural height.
	const offerSettled = useCallback((blockH: number) => {
		if (!widthMorphRef.current?.animating()) offer(blockH);
	}, [offer]);
	useDockHeight({
		scrollRef, blockRef, viewportRef, bodyRef, shellRef, contentRef,
		// The two-column row replaces the question scroll area as the
		// height-variable region: reconnect the observers when it swaps.
		expanded, enabled: ownsDock, mode: `${mode}:${questionLayout?.kind ?? "default"}`, onScrollbarInset: setSbInset, onHeight: offerSettled,
		onLayout: retargetOpening,
	});

	// During a live turn the transcript grows and stick-to-bottom chases it; the
	// transient distance would read as the learner leaving. Content growth stamps a
	// mute so growth frames never fold. Shrinks stamp nothing.
	const growthAtRef = useRef(0);
	useEffect(() => {
		const el = scrollRef.current;
		const content = el?.firstElementChild as HTMLElement | null | undefined;
		if (!el || !content) return;
		let prevH = content.getBoundingClientRect().height;
		const ro = new ResizeObserver(() => {
			const h = content.getBoundingClientRect().height;
			if (h > prevH + 0.5) growthAtRef.current = Date.now();
			prevH = Math.max(prevH, h);
		});
		ro.observe(content);
		return () => ro.disconnect();
	}, [scrollRef]);

	// The overlay is a sibling of the scroller, so native scroll chaining stops at it.
	// Inner scrollers keep native scrolling; only an unclaimed delta goes to the transcript.
	useEffect(() => {
		const root = blockRef.current;
		const el = scrollRef.current;
		if (!root || !el) return;
		const onWheel = (e: WheelEvent) => forwardDockWheel(e, root, el);
		root.addEventListener("wheel", onWheel, { passive: false });
		return () => root.removeEventListener("wheel", onWheel);
	}, [scrollRef]);

	// The smooth scroll to the bottom takes hundreds of ms inside the collapse zone,
	// so the machine would re-collapse the dock mid-reveal. Suppress the fold until
	// the scroll settles or is interrupted.
	const expandIntentRef = useRef(false);
	const intentTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
	const suppressFoldDuringReveal = () => {
		expandIntentRef.current = true;
		clearTimeout(intentTimerRef.current);
		intentTimerRef.current = setTimeout(() => {
			expandIntentRef.current = false;
		}, 2000);
		return Promise.resolve(scrollToBottom()).finally(() => {
			clearTimeout(intentTimerRef.current);
			expandIntentRef.current = false;
		});
	};
	const expandAndReveal = () => {
		setRevealed(true); // the teach-check invitation was accepted
		setExpanded(true);
		void suppressFoldDuringReveal();
	};
	const expandAndRevealRef = useRef(expandAndReveal);
	expandAndRevealRef.current = expandAndReveal;
	// While a question waits with the dock closed, Enter opens it (dictation finishes
	// first so nothing is lost). Typing surfaces and focused buttons keep their own Enter.
	useEffect(() => {
		if (!pending || expanded) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key !== "Enter" || e.altKey || e.defaultPrevented || composingQuestionKey(e) || !isInteractionScopeEligible(blockRef.current, controller)) return;
			if (e.shiftKey && !e.metaKey && !e.ctrlKey) return;
			const t = e.target as HTMLElement | null;
			if (
				t &&
				((t.tagName === "INPUT" && (t as HTMLInputElement).type !== "range") ||
				t.tagName === "TEXTAREA" ||
				t.isContentEditable ||
				t.closest("button"))
			)
				return;
			e.preventDefault();
			void finishDictation().then(() => {
				expandAndRevealRef.current();
			});
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [pending, expanded, controller]);

	useEffect(() => {
		const el = scrollRef.current;
		if (!el) return;
		const onScroll = () => {
			if (!pendingRef.current) return;
			// A geometry change re-clamps scrollTop and the browser emits it as a scroll.
			if (Date.now() - geometryAtRef.current < 400) return;
			// The transcript growing under a live turn is not the learner leaving.
			if (Date.now() - growthAtRef.current < 400) return;
			const d = el.scrollHeight - el.clientHeight - el.scrollTop;
			if (expandedRef.current) {
				// Distance alone folds on stick-to-bottom's catch-up transients; a real
				// fold also needs stick-to-bottom to agree the learner left.
				if (d > COLLAPSE_DIST && !expandIntentRef.current && !atBottomRef.current) setExpanded(false);
			} else if (d < EXPAND_DIST) {
				// Teach checks stay collapsed until opened; auto-expand would pop the form over the teaching.
				if (requiresRevealRef.current && !revealedRef.current) return;
				setExpanded(true);
				void scrollToBottom();
			}
		};
		el.addEventListener("scroll", onScroll, { passive: true });
		return () => el.removeEventListener("scroll", onScroll);
	}, [scrollRef, scrollToBottom]);

	// Only ever called with natural heights, never a mid-morph value.
	const measureBlock = () => {
		const b = blockRef.current;
		if (b) offer(b.getBoundingClientRect().height);
	};

	// The opening variant appears instantly; the fade is for mid-session transitions.
	const initialModeRef = useRef(mode);

	// A fade on the fold toggle without a remount, so the question form's state survives.
	const prevExpandedForFadeRef = useRef(expanded);
	useIsoLayoutEffect(() => {
		if (prevExpandedForFadeRef.current === expanded) return;
		prevExpandedForFadeRef.current = expanded;
		contentRef.current?.animate(
			[{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "translateY(0)" }],
			{ duration: 160, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
		);
	}, [expanded]);
	// The expanded term belongs to every docked variant. Typing growth keeps the
	// key and never animates.
	useIsoLayoutEffect(() => {
		const el = shellRef.current;
		if (!el) return;
		heightMorphRef.current?.layout(el, stateKey, ownsDock && expanded, measureBlock);
	});
	// After the height morph has measured its natural target at the final width.
	useIsoLayoutEffect(() => {
		const el = dockRef.current;
		if (el) widthMorphRef.current?.layout(el, adaptedW ?? DOCK_W, measureBlock);
	});

	return (
		<div className="pointer-events-none absolute inset-x-0 bottom-0" style={{ right: sbInset }}>
			<div className="h-24 bg-gradient-to-t from-background via-background/85 to-transparent" />
			<div ref={blockRef} className="relative bg-background pb-5">
				<div ref={dockRef} data-dock-width={adaptedW ?? undefined} className={DOCK} style={adaptedW ? { maxWidth: adaptedW } : undefined}>
					<div ref={viewportRef} data-dock-viewport="" className="pointer-events-auto">
					<div ref={bodyRef}>
					{setupCta}
					{reconciliation === "failed" && <div role="alert" className="mb-2 rounded-md border bg-card px-4 py-3 text-sm">Could not sync the saved session. <Button type="button" variant="ghost" onClick={onRetrySync}>Retry syncing</Button></div>}
					{/* A line disappears when its card lands. */}
					<QueuedSteersBody steers={queuedSteers} />
					{/* Mounted while a teach-phase check waits; it claims dictation until
					    the check is revealed, then rides the check answer. */}
					{pending && requiresReveal && (
						<ReadingThinkingField
							inputRef={readingInputRef}
							value={readingThinking}
							revision={readingThinkingRevision}
							onChange={onReadingThinking}
							onEscape={dictationCancel}
							onOpen={
								!expanded
									? () => {
											void finishDictation().then(() => {
												expandAndRevealRef.current();
											});
										}
									: undefined
							}
							claim={revealPending}
						/>
					)}
					<div ref={shellRef} data-attachment-composer="" className="pointer-events-auto overflow-hidden rounded-md border bg-card">
						{preparationStatus}
						{/* Include descendant margins (notably practice thinking's
						    bottom margin) in the natural content measurement. */}
						<div
							ref={contentRef}
							key={mode}
							className={mode === initialModeRef.current ? "flow-root" : "flow-root dock-variant"}
						>
							{pending ? (
								<QuestionDock
									toolName={pending.tool as "quiz" | "probe" | "ask_user_question" | "explain" | "recall"}
									toolCallId={pending.toolCallId}
									input={pending.input as never}
									expanded={expanded}
									reveal={revealPending}
									phase={phase}
									onExpand={expandAndReveal}
									onSubmit={onSubmitAnswer}
									onPrepareSubmission={onPrepareBuiltin}
									preparing={preparing}
									initialDraft={initialQuestionDraft}
									onSaveDraft={onSaveQuestionDraft}
									workingRef={workingRef}
									onEscape={dictationCancel}
									dictationClaim={!revealPending}
									compactionRunning={compactionRunning}
									layoutRequest={layoutRequest}
									onLayout={setQuestionLayout}
								/>
							) : practice ? (
								<PracticeDock
									problemCallId={practice.toolCallId}
									input={practice.input as { statement: string }}
									expanded={expanded}
									onExpand={() => {
										setExpanded(true);
										void suppressFoldDuringReveal();
									}}
									onSubmit={onSubmitThinking}
									onPrepareSubmission={onPrepareThinking}
									preparing={preparing}
									onEscape={dictationCancel}
									compactionRunning={compactionRunning}
								/>
							) : (
								composer
							)}
						</div>
					</div>
					</div>
					</div>
					{/* Anchored to the block's top edge so it rides every height change
					    and never overlaps a dock element. */}
					<ConversationScrollButton className="pointer-events-auto bottom-full mb-2" />
				</div>
			</div>
		</div>
	);
}
