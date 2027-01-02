"use client";

import { createContext, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import { usePathname } from "next/navigation";
import { useChatSession } from "@/components/session";
import { usePlugins } from "./plugins";
import { SessionKindTag } from "./session-kind-icon";
import { PluginSubmissionRunner, SubmissionModelEpoch, type SubmissionAttempt } from "./plugin-submission-runner";
import { assertClipboardSubmissionFits, builtinClipboardSubmission, encodeClipboardImages, restoreSubmittedText, submissionImages, type BuiltinSubmissionCapture, type CaptureClipboardSubmission, type PrepareBuiltinSubmission, type PrepareThinkingSubmission, type PreparePluginQuestionSubmission, type PreparePluginProblemSubmission, type RestoreClearedThinking } from "./plugin-submission-adapters";
import { ClipboardImageDraft } from "./clipboard-images";
import { afterPathInputComposition, isPathInputComposing } from "./path-input";
import { useLearnerImageClipboard } from "./learner-image-clipboard";
import { SubmittedImages } from "./submitted-images";
import { usePageSurfaceBoundary, SurfaceRegion } from "./plugin-surfaces";
import { findSurfaceBoundary } from "./plugin-surface-targets";
import { RightPanelRegion, RightPanelRevealButton } from "./right-panel";
import { NATIVE_SIDE_PANEL, NATIVE_SIDE_PANEL_IDENTITY, rightPanelOrigin } from "./right-panel-state";
import { scheduleOpeningSubmission } from "./plugin-submission-opening";
import { activeProblemOccurrenceOf, selectedPracticeHistoryOf, samePluginQuestionOccurrence, transcriptViewSource, type PluginQuestionOccurrence, nativeSubmissionDraftKey, buildAnswer, toClientQuestion, type PluginSubmission, type PluginSubmissionTarget, type QuestionData } from "@/src/core";
import { validatePluginBuiltinSubmissionAnswer } from "@/src/core";
import { ComposerModelDisplay } from "./model-picker";
import { parseSessionSeed } from "./session-seed";
import { visibleQueuedSteers } from "@/components/session-core";
import { SetupDialog } from "@/components/setup-dialog";
import { Hint } from "@/components/ui/hint";
import { cn } from "@/lib/utils";
import { useModelSetup, selectedModelUnavailable, openModelPicker, ZeroKeysPill } from "@/components/setup-cta";
import { useStickToBottomContext, type StickToBottomContext } from "use-stick-to-bottom";
import {
	Conversation,
	ConversationContent,
	ConversationEmptyState,
	ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import { Message as UiMessage, MessageContent as UiMessageContent, MessageResponse, type MessageProps, type MessageContentProps } from "@/components/ai-elements/message";
import { PathText } from "@/components/file-path-chip";
import { Reasoning, ReasoningContent, ReasoningTrigger } from "@/components/ai-elements/reasoning";
import { ToolPartRenderer, transcriptToolPresentation } from "@/components/plugin-renderers";
import { AnsweredCard } from "@/components/answered-card";
import { MalformedQuestion } from "@/components/malformed-question";
import { describeSubagentSteer, SubagentSteerCard } from "@/components/artifacts/steer-card";
import { ChatSessionComposer } from "@/components/composer";
import { useEnterSubmits } from "@/components/enter-submits";
import { blurAfterPointerClick } from "@/components/focus-hygiene";
import { dockStateKey } from "@/components/dock-state-key";
import { clearOpeningPrompt, readOpeningPromptEntry, stashOpeningPrompt, updateOpeningPromptAfterImageRemoval, OPENING_IMAGES_LOST, OPENING_PROMPT_FAILURE } from "@/components/opening-prompt";
import { canScrollInside, DOCK_FADE_PX, dockEventTarget, dockTouchGesture, dockScrollOwner, forwardDockWheel, hasDockScrollbar, isDockScrollKey, useDockHeight, verticalDockWheel } from "@/components/dock-height";
import { createDockGestureGate, createDockInnerWheel, createDockReturnIntent, DOCK_COLLAPSE_DIST, DOCK_WHEEL_IDLE_MS } from "@/components/dock-gestures";
import { createDockMorph, createDockWidthMorph } from "@/components/dock-morph";
import { useAppearance } from "@/components/settings/appearance";
import { dockContainerMax, layoutFontKey, questionCardGeometry, rootRem, type QuestionLayout } from "@/components/question-layout";
import { QueuedSteersBody, type QueuedSteerLine } from "@/components/queued-steers";
import { DictationBar, finishDictation, joinDictation, useDictation, type Dictation } from "@/components/dictation";
import { DictationNotice } from "@/components/dictation-notice";
import { TopBarRecordingSign } from "@/components/recording-sign";
import { useFieldCycle } from "@/components/field-cycle";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible, isShownOnPage } from "./plugin-input-focus";
import { JobsContext, SavedDispatchReturnsContext, savedDispatchReturns } from "@/components/jobs-context";
import { StatsBar } from "@/components/stats-bar";
import { useServerEvent, useServerResync } from "@/components/server-events";
import {
	isProviderKeyRefusal,
	firstSourceTextParts,
	firstTeachingStepByNode,
	cliContextWindowOf,
	messageAnchorId,
	sideEntryPoints,
	sideSegmentId,
	sourceTextJumpId,
	textPartMessageId,
	kbdEventForAction as kbdEventForChat,
	DISCLOSURE_KINDS,
	DISCLOSURES,
	type ChatInput,
	type ChatSettings,
	type LhMessage,
	type LhViewMessage,
	type LhViewPart,
	type ModelSlotName,
	type PluginTranscriptEntry,
} from "@/src/core";
import { PlanBlock, PlanPopup, SessionPlanPopup, latestTree } from "@/components/plan-block";
import { PlanMarginalia, planExists } from "@/components/plan-window";
import { useSessionPlanOpening } from "./session-plan-opening";
import { MermaidOverlay, SessionMermaidContext, type SessionImage, type TikzFocus } from "@/components/session-overlay";
import { AbortTurnDialog, type AbortMode } from "@/components/abort-turn-dialog";
import { ArrowRightIcon, ListTreeIcon, MessageCircleQuestionIcon, WaypointsIcon } from "lucide-react";
import type { PlanBlockData } from "@/src/core";
import { QuestionDock } from "@/components/question-dock";
import { PluginQuestionDockContent } from "./plugin-question-dock";
import { PluginQuestionPart, pluginQuestionTranscript } from "./plugin-question-part";
import { pluginQuestionKeySuppressed, composingQuestionKey } from "./plugin-question-keys";
import { capturePluginQuestionDismissal, confirmPluginQuestionDismissal, type PluginQuestionDismissalTarget } from "./plugin-question-dismissal";
import { pendingPluginQuestionOf, pluginQuestionCallsOf } from "@/src/core";
import { pluginQuestionNeedsReveal, pluginQuestionOccurrenceKey, type PluginSavedQuestionSnapshot } from "@/src/core";
import { questionRendererMatches } from "./plugin-question-slots";
import type { PluginQuestionDraft } from "./session-core";
import { SessionFind } from "@/components/session-find";
import { historyUnits, unitForPart } from "@/components/history-units";
import { findReadingPosition, historyWindow, retainDemoRow, TRANSCRIPT_TAIL_TOLERANCE, transcriptScrollEnd, useHistoryViewport, useProgressiveHistory } from "@/components/progressive-history";
import { historyTarget, jumpToSessionTarget, resolveOverviewTarget, scrollSessionTarget, SessionMessageNavigation } from "@/components/session-navigation";
import type { OverviewDestination } from "./session-overview-model";
import { SessionStructureTab, useSessionStructureFilters, useSessionStructurePanel } from "./session-structure-panel";
import { SelectionToolbar } from "@/components/selection-toolbar";
import { selectionActionsFor } from "@/components/selection-action-registry";
import { createCiteAction, type CitationEditTarget } from "@/components/citation-actions";
import { CitationActionsContext, type CitationActions } from "@/components/citation-chip";
import { CitationCommentPopover } from "@/components/citation-comment-popover";
import { useCitationSourceReveal } from "@/components/citation-source";
import { createSideQuestionActions, SideThreadBody, SideThreadPanel, SideThreadPopover } from "@/components/side-thread";
import { useSideThread, type SideThreadOpenArgs } from "@/components/use-side-thread";
import type { SessionKindAdmission } from "@/components/session-kind-admission";
import { useNativeFloatingSideThread } from "./native-floating-side-thread";
import { useRouter } from "next/navigation";
import { PracticeDock } from "@/components/practice-dock";
import { PluginProblemDockContent, problemRendererMatches, type PluginProblemDockProps } from "./plugin-problem-dock";
import { nextProblemReady } from "@/components/practice-pause";
import { PluginProblemSubmitted } from "./plugin-problem-submitted";
import { readPluginProblemSubmission, pluginProblemById } from "@/src/core";
import { PluginPracticeConclusion } from "./plugin-practice-conclusion";
import { ThinkingCard, ProblemCard, type PracticeThinkingData } from "@/components/practice-cards";
import { GraphContextCard, type GraphContextData } from "@/components/graph-context-card";
import { TopBar } from "@/components/top-bar";
import { PluginSessionTopBarActions } from "@/components/plugin-chrome";
import { usePluginShortcutPage } from "@/components/plugin-shortcuts";
import { createPluginSessionActionContext, type PluginPageActionContext, type PluginSessionViewInput } from "@/src/core";
import { readViewInput, type SessionInputViewReader, type SessionViewTargets, type NativeQuestionViewState, type ViewReaderRef } from "./session-view-readers";
import type { ChatKind, PluginSessionShape, DispatchJobStatus, Phase3, QuestionAnswerData, QuestionFormDraft, TurnUsage, SessionPricing } from "@/src/core";
import { isSubagentSteer, newestLearnerTurnFrom, transcriptTeachingCut } from "./transcript-rows";
import { renderTranscriptFlow, type TranscriptEntry, type TranscriptEntryKind, type TranscriptGroup } from "./transcript-flow";
import { TranscriptNote, TranscriptWorkingNote, transcriptLearnerSurfaceClass } from "./transcript-entry";
import { TRANSCRIPT_QUIET_ACTION_INK, TranscriptEntryActions, transcriptActionAnchor } from "./transcript-entry-actions";
import { transcriptEntryIdentity } from "./transcript-entry-identity";
import { useDemoTranscriptRows, useRestoredDemoPanels } from "./demo-transcript";
import type { TranscriptEntryDescriptor, TranscriptPluginActionScope } from "./transcript-plugin-entry-actions";
import { readingThinkingEntry } from "./thinking-block";
import { PhaseDivider } from "@/components/phase-divider";
import {
	CompactionCutDivider,
	CompactionMomentDivider,
	type CompactionDividerData,
} from "@/components/compaction-divider";
import { CoverageRing } from "@/components/extraction-coverage";
import { Button } from "@/components/ui/button";
import {
	activeProblemOf,
	pendingQuestionOf,
	malformedQuestionsOf,
	dismissedAnswer,
	endsInFailedTurn, hasPendingAcpLearnerWriteFailure,
	findPendingToolCall,
	phaseAt3,
	phaseTimeline,
	toolQuestionKind,
	questionNeedsReveal,
} from "@/src/core";
import { ReadingThinkingField } from "@/components/reading-thinking";
import { toggleAllDisclosures } from "@/components/disclosure-store";

// Keep Find markers on the existing transcript containers.
const Message = (props: MessageProps) => <UiMessage {...props} data-session-find-group="" />;
const MessageContent = (props: MessageContentProps) => <UiMessageContent {...props} data-session-find-group="" />;

/**
 * Width tokens (wave-5 reskin, owner decision): the teaching PROSE spans the
 * full session width with a thin px-6 margin; the composer/question DOCK is
 * deliberately narrower (~46rem centered) per the reference. Same ELEMENT,
 * same place — width polish only.
 *
 * Transcript width (Appearance, session-appearance-layout): an optional cap
 * on the whole transcript, centered (globals.css .lh-transcript-column).
 * Full (unset) is exactly the full-bleed column above.
 */
const COLUMN = "lh-transcript-column mx-auto w-full";
const DOCK = "lh-chat-dock mx-auto w-full max-w-[46rem] px-4";
// The DOCK container's fixed width (46rem, questionCardGeometry at the
// root font size — with its horizontal chrome, px-4 + the shell's 1px
// borders: an adapted card's content width plus that chrome is the
// container's max width) and the plan marginalia's
// geometry (owner, plan-placement round): the bare diagram sits in the
// dock band's RIGHT flank — MARGIN_GAP from the DOCK container's edge and
// the same from the column's right edge. The box width is pure CSS, so
// the diagram shrinks CONTINUOUSLY with the flank; MARGIN_MIN_W is only
// the fade floor (owner, resize round) — below it the marginalia fades
// out over the normal transition instead of popping away, and it stays
// mounted while the question owns the band so widening fades it back.
const MARGIN_GAP = 16;
const MARGIN_MIN_W = 220;
// Scrollbar/keyboard navigation still uses the established position threshold;
// wheel/touch requests instead use distinct gestures at the edge.
const EXPAND_DIST = 16;
const reduceDockMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/**
 * Server-sync channel for artifact renderers: the CENTRAL jobs poll in Chat
 * calls syncFromServer() when a background job settles — the wake turn's
 * steer + response are already persisted by then, so fresh messages replace
 * local state in one pull. sendText feeds the demo error-fix loop.
 * (contracts.ts "THE ASYNC PROTOCOL" §4.)
 */
export const ChatActionsContext = createContext<{
	chatId: string;
	syncFromServer: () => Promise<void>;
	/** Send a user message into the session (demo error-fix loop, W6). */
	sendText: (text: string) => void;
	/** Opens the model setup dialog (BYOK, 2026-09-22): refused job cards
	 *  deep-link into the same SetupDialog the send interception uses. */
	openSetup: () => void;
} | null>(null);

/** The BYOK refusal envelope from the transport's error text: the
 *  DefaultChatTransport throws the 503 body VERBATIM as the error message,
 *  so the machine-readable {code, missing} shape survives to here. Real
 *  errors (any other text) read as null and keep the honest banner.
 *  Exported pure for tests. */
export function parseModelsRefusal(message: string | undefined): ModelSlotName[] | null {
	if (!message) return null;
	try {
		const body = JSON.parse(message) as { code?: unknown; missing?: unknown };
		if (body.code === "models_not_configured" && Array.isArray(body.missing)
			&& body.missing.every((s) => typeof s === "string")) {
			return body.missing as ModelSlotName[];
		}
		return null;
	} catch {
		return null;
	}
}

/** The provider-key refusal's transport seam (zero-keys wave, Platform's
 *  66dbea9): same discipline as parseModelsRefusal — the 503 body rides
 *  the thrown error message verbatim, so the envelope's own matcher
 *  (core, invariant-tail) decides; the wording can never drift client-
 *  side. Exported pure for tests. */
export function parseProviderKeyRefusal(message: string | undefined): boolean {
	if (!message) return false;
	try {
		const body = JSON.parse(message) as { code?: unknown; error?: unknown };
		return body.code === "provider_key_missing" && typeof body.error === "string" && isProviderKeyRefusal(body.error);
	} catch {
		return false;
	}
}

/** Retry sends no composer text. Its refusal must not resurrect the draft
 * from an earlier, already-durable text send over today's unsent composer.
 * Retire that fallback synchronously, never when the async Retry settles:
 * a later ordinary send may own a new recovery draft by then. */
export function retryFailedResponse(
	send: (input: ChatInput) => void,
	submittedDraft: { current: string | null },
): void {
	submittedDraft.current = null;
	void send({ type: "retry" });
}

/** useLayoutEffect that is silent during SSR (client components still render on the server in Next). */
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** One immediate optimistic placeholder; only its wording changes during
 * host-managed submission evaluation. The spinner keeps its identity. */
export function PendingTurnIndicator({ evaluating }: { evaluating: boolean }) {
	return <TranscriptWorkingNote label={evaluating ? "Evaluating" : "Thinking"} />;
}

/** The Server Component handoff. Decode once per seed, before mounting the session. */
export function ChatFromSeed({ seedJson, ...props }: Omit<ComponentProps<typeof Chat>, "initialMessages" | "initialJobs"> & { seedJson: string }) {
	const { messages, jobs, modelDisplay } = useMemo(() => parseSessionSeed(seedJson), [seedJson]);
	return <ComposerModelDisplay seed={modelDisplay}>
		<Chat {...props} initialMessages={messages} initialJobs={jobs} />
	</ComposerModelDisplay>;
}

/**
 * The teaching session. All chat state lives in useChat; the server persists
 * the canonical transcript after every turn.
 *
 * The bottom blob is ONE persistent shell whose contents swap (chat composer ↔
 * question dock ↔ collapsed bar). The shell is sticky INSIDE the scroller —
 * never overlapping the transcript at rest, never covering the scrollbar —
 * and DockOverlay animates its height on variant changes.
 */
export function Chat({
	chatId,
	title,
	initialMessages,
	initialJobs,
	initialError,
	initialPrompt,
	initiallyInFlight,
	initiallyCompacting = false,
	initialConfigured = false,
	kind = "teach",
	initialShape,
	initialKindAppearance,
	initialKindUnavailable,
	pluginRecordBoundPractice,
	hasRecord = kind !== "practice",
}: {
	chatId: string;
	title: string;
	initialMessages: LhMessage[];
	/** Dispatch status from disk for the first paint, before the live feed. */
	initialJobs?: DispatchJobStatus[];
	/** Memory-only settlement notice supplied on reopening. */
	initialError?: string;
	/** The exact saved session kind (default teaching when absent). */
	kind?: ChatKind;
	/** Plugin session kinds only: the kind's lifecycle shape as the server
	 *  resolved it for the first paint (absent or unavailable: teaching). */
	initialShape?: PluginSessionShape;
	/** First-paint name and icon for an active plugin kind, before the live catalog. */
	initialKindAppearance?: ComponentProps<typeof SessionKindTag>["initialAppearance"];
	/** Plugin session kinds only (stage B, owner P5): the declaring plugin's
	 *  name while the kind is unavailable — the session opens read-only. */
	initialKindUnavailable?: string;
	/** Immutable saved binding, independent of the live kind's availability. */
	pluginRecordBoundPractice?: boolean;
	hasRecord?: boolean;
	initialPrompt?: string;
	/** A teacher turn is running server-side but attached to no client
	 * (navigated away mid-turn, returned while in flight). */
	initiallyInFlight?: boolean;
	/** A compaction holds the chat's model gate at mount (navigated away
	 * mid-compaction — the registry is live server state, the
	 * compaction-changed event already fired). The transcript spinner
	 * and send gates key on it. */
	initiallyCompacting?: boolean;
	/** slotsConfigured(server record) — the persistent setup CTA keys on
	 *  it (BYOK, owner 2026-09-22). The server gate stays the truth; this
	 *  only decides whether the pill rides the composer. */
	initialConfigured?: boolean;
}) {
	// Reattach plumbing (background-turn runner wave): the hook holds the
	// settled terminal's callback — a stable ref assigned below, once
	// syncFromServer exists (refs, not closures: no stale capture).
	const reattachSettledRef = useRef<() => void>(() => {});
	const [selectedModel, setSelectedModel] = useState<string | undefined>();
	const pluginSessionKind = kind !== "teach" && kind !== "practice";
	const [kindUnavailable, setKindUnavailable] = useState<string | null>(initialKindUnavailable ?? null);
	const kindUnavailableRef = useRef(kindUnavailable);
	const submissionMounted = useRef(true);
	const readKindAvailability = useRef<(checkOwed?: boolean) => void>(() => {});
	const kindReads = useRef({ issued: 0, applied: 0, refusedThrough: 0, pending: new Set<number>(), checkOwedFrom: 0 });
	const [, submissionChanged] = useState(0);
	const [submissionRunner] = useState(() => new PluginSubmissionRunner(() => submissionChanged(n => n + 1)));
	const updateKindAvailability = useCallback((reason: string | null) => {
		const restored = kindUnavailableRef.current !== null && reason === null;
		kindUnavailableRef.current = reason;
		// An observed revocation ends the preparation even if the kind
		// returns before its hook resolves (or before React renders).
		if (reason !== null) submissionRunner.cancel();
		setKindUnavailable(reason);
		return restored;
	}, [submissionRunner]);
	const [kindAdmission] = useState<SessionKindAdmission>(() => ({
		readOnlyReason: () => kindUnavailableRef.current,
		beginPost() {
			const lastReadAtPost = kindReads.current.issued;
			return reason => {
				if (!submissionMounted.current) return;
				const reads = kindReads.current;
				if (reads.applied > lastReadAtPost) {
					// The server may have refused either before or after that
					// read. Only a fresh read can decide which still holds.
					readKindAvailability.current(true);
				} else {
					// A read still in flight can also disagree with this refusal.
					// Fence those reads now and let one fresh read resolve it.
					const recheck = [...reads.pending].some(ticket => ticket > reads.applied);
					reads.refusedThrough = reads.issued;
					reads.pending.clear();
					updateKindAvailability(reason);
					if (recheck) readKindAvailability.current();
				}
			};
		},
	}));
	const canStartModelWork = useCallback(() => kindAdmission.readOnlyReason() === null, [kindAdmission]);

	// THE SESSION HOOK (Wave D, owner-approved 2026-09-26): the app-owned
	// replacement for useChat + the AI-SDK transport. The record is native
	// history; the VIEW (grouped, golden-master) is derived client-side
	// (core/view.ts projectView); sends are ONE explicit input event each
	// ({chatId, input} — the stash indirection died with the SDK), and the
	// turn stream is the VERBATIM AgentEvent passthrough the server emits.
	const { canonicalMessages, reconciliation, reconcile, pluginQuestionAvailability, pluginQuestionDraft, pluginProblemAvailability, pluginProblemDraft, dismissPluginQuestion, readRecord, readStats, messages, replayDemoIds, activeMarkdownPartId, nativeMessages, hasConfirmedConversation, contextTokens, send, continueIfOwed, steer, steerQueue, submitAnswer, dismissQuestion, dismissProblem, questionDraft, questionImageDraft, saveQuestionDraft, status, evaluating, error, stop, clearError, resumeStream, setReattachSettled } =
		useChatSession({ chatId, initialMessages, initialError, initiallyInFlight, pluginRecordBoundPractice, kindAdmission: pluginSessionKind ? kindAdmission : undefined, selectedModel });

	const controller = useOptionalInteractionLayers();
	const sessionFindScopeRef = useRef<HTMLDivElement | null>(null);
	const pageFrameRef = useRef<HTMLDivElement>(null);
	const rightPanelRef = useRef<HTMLElement>(null);
	const pathname = usePathname();
	const panelContextReader = useRef<(() => Extract<PluginPageActionContext, { surface: "session" }> | undefined) | undefined>(undefined);
	const surfaceTarget = usePageSurfaceBoundary({ active: pathname === `/chat/${encodeURIComponent(chatId)}`, viewKey: chatId, bodyRef: sessionFindScopeRef, frameRef: pageFrameRef, panelRef: rightPanelRef,
		panelView: ["session", chatId], readSessionPanel: () => panelContextReader.current?.() });
	const { rows: transcriptRows, reportDemoOpen } = useDemoTranscriptRows(messages, replayDemoIds, surfaceTarget);
	const { manager: pluginManager, snapshot: pluginSnapshot } = usePlugins();
	// The session's lifecycle shape: native practice, or a plugin kind's
	// declared shape (re-read with its availability below). Practice-shaped
	// sessions get the Next pause and practice contexts.
	const [shape, setShape] = useState<PluginSessionShape>(kind === "practice" ? "practice" : initialShape ?? "teaching");
	const pluginDismissal = useRef({ canonicalMessages, reconciliation, stop, dismissPluginQuestion });
	pluginDismissal.current = { canonicalMessages, reconciliation, stop, dismissPluginQuestion };
	const [preparationError, setPreparationError] = useState<string>();
	const [submissionModel] = useState(() => new SubmissionModelEpoch());
	useEffect(() => { submissionMounted.current = true; return () => { submissionMounted.current = false; submissionRunner.dispose(); }; }, [submissionRunner]);
	useEffect(() => () => submissionRunner.dispose(), [surfaceTarget, submissionRunner]);
	const refreshPluginActions = useRef<(() => void) | null>(null);
	// One stable object with `changed` from the start: React's development
	// server renderer seals useRef objects, so adding `changed` to a ref later
	// threw "object is not extensible" and every chat page 500ed under next dev.
	const [inputViewReader] = useState<SessionInputViewReader>(() => ({
		current: null,
		changed: () => { if (submissionMounted.current) refreshPluginActions.current?.(); },
	}));
	const submissionLive = useRef({ nativeMessages, surfaceTarget, ready: true });
	submissionLive.current = { nativeMessages, surfaceTarget, ready: true };
	const runSubmission = async (target: PluginSubmissionTarget, capture: (signal: AbortSignal) => PluginSubmission | Promise<PluginSubmission>, current: () => boolean, deliver: (prepared: PluginSubmission, attempt: SubmissionAttempt) => Promise<boolean>): Promise<boolean> => {
		if (!canStartModelWork()) return false;
		const modelRevision = submissionModel.capture();
		const attempt = submissionRunner.begin(target, pluginManager?.captureSubmissionInterceptors(target) ?? [], () => canStartModelWork() && submissionMounted.current && submissionModel.isCurrent(modelRevision) && submissionLive.current.surfaceTarget === target.surfaceTarget && !!findSurfaceBoundary(target.surfaceTarget) && current());
		if (!attempt) return false;
		setPreparationError(undefined);
		try {
			try { await attempt.finalize(finishDictation); }
			catch {
				// Dictation owns its error UI. Release the reservation without
				// capturing, preparing or clearing any draft on failed speech.
				attempt.cancel(); attempt.refused();
				return false;
			}
			const input = await attempt.finalize(() => capture(attempt.signal));
			const prepared = await attempt.prepare(input, submissionLive.current.nativeMessages);
			if (!prepared) return false;
			attempt.check();
			return await deliver(prepared, attempt);
		} catch (error) {
			attempt.cancel(); attempt.refused();
			if (!(error instanceof DOMException && error.name === "AbortError")) setPreparationError(attempt.preparationFailure(error).message);
			return false;
		}
	};
	const textTarget = (): Extract<PluginSubmissionTarget, { type: "text" }> | undefined => surfaceTarget ? { type: "text", sessionId: chatId, sessionKind: shape, sessionKindId: kind, surfaceTarget, channels: ["content"] } : undefined;
	const scrollContextRef = useRef<StickToBottomContext | null>(null);
	const returnToThinkingStart = useCallback((block: HTMLElement) => {
		const context = scrollContextRef.current;
		const scroller = context?.scrollRef.current;
		if (scroller?.contains(block)) scrollSessionTarget(block, scroller, context);
	}, []);
	const sourceTextParts = useMemo(() => firstSourceTextParts(messages), [messages]);
	const newestTurnFrom = newestLearnerTurnFrom(messages);
	const sideEntries = useMemo(() => sideEntryPoints(nativeMessages, messages), [nativeMessages, messages]);
	const layout = useMemo(() => historyUnits(messages, sideEntries), [messages, sideEntries]);
	const { renderFrom, gap, loadOlder: prependHistory, loadFollowing, revealMessage, beginFind, finishFind } = useProgressiveHistory(layout.units);

	// The reattach settled terminal → the sync-and-continue seam (below).
	setReattachSettled(() => reattachSettledRef.current());

	// A turn running server-side, attached to no live view of ours (navigate
	// away mid-turn, or a wake turn discovered mid-session): the reattach
	// stream is the primary channel (resumeStream — the same rendering path
	// as a live turn); this flag is the FALLBACK liveness source — it gates
	// the composer, shows the pre-first-chunk shimmer, and drives the 1500ms
	// record poll that adopts at settle if the stream can't attach.
	const [turnInFlight, setTurnInFlight] = useState(initiallyInFlight ?? false);
	const restoredDemos = useRestoredDemoPanels(canonicalMessages, nativeMessages,
		!turnInFlight && status === "ready" && reconciliation === "ready", surfaceTarget);
	const { rows: visibleRows, totalCount } = historyWindow(transcriptRows, layout.units[renderFrom]?.index ?? 0, messages.length, restoredDemos);

	// Session title: click-to-rename (owner, 2026-09-17). Clicking the header
	// title opens edit mode with everything selected — typing replaces, arrows
	// move inside. Enter or a click away commits (PUT /api/chats/:id); Escape
	// discards. The server never bumps updatedAt on a rename (sidebar order
	// must not churn), and the sidebar patch is instant via the window event —
	// its 2.5s poll is only a backstop.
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

	// Select-all when edit mode opens: the click means "replace", so the
	// whole title highlights on entry (owner ask, 2026-09-17).
	useEffect(() => {
		if (renaming) {
			const el = titleInputRef.current;
			if (el) {
					el.focus();
					el.select();
			}
		}
	}, [renaming]);

	// ── Keyboard seams (shortcut wave A, 2026-09-17) ──
	// F2 opens the title rename (the chat header owns the editing state).
	useEffect(() => {
		const onRename = () => {
			if (!isShownOnPage(sessionFindScopeRef.current, controller)) return;
			setTitleDraft(titleText);
			setRenaming(true);
		};
		window.addEventListener("lh:kbd-rename-session", onRename);
		return () => window.removeEventListener("lh:kbd-rename-session", onRename);
	}, [titleText, controller]);

	// The OTHER rename surface (wave 6: the sidebar's inline rename): its
	// commit dispatches the same lh:chat-renamed event this header's rename
	// does — if it renamed THIS chat, patch the header title in place (the
	// event is the single source of truth; the header is one more listener).
	useEffect(() => {
		const onRenamed = (e: Event) => {
			const { id, title } = (e as CustomEvent<{ id: string; title: string }>).detail;
			if (id === chatId) setTitleText((prev) => (title !== prev ? title : prev));
		};
		window.addEventListener("lh:chat-renamed", onRenamed);
		return () => window.removeEventListener("lh:chat-renamed", onRenamed);
	}, [chatId]);

	// The Esc chain's last link: abort the turn. The background runner
	// decoupled turns from views, so the abort is ALWAYS the remote kill
	// (POST /api/activity/abort — any in-flight turn dies server-side, our
	// view renders the aborted-partial close when the finish arrives). A
	// LOCAL view also detaches first — stop() settles the client instantly
	// and keeps the partial; the server-side partial persists via the
	// abort's own onFinish. Inert when nothing runs (busyRef gate).
	const abortInFlightTurn = useCallback(() => {
		if (localStreamRef.current) stop();
		void fetch("/api/activity/abort", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ kind: "turn", id: chatId }),
		}).catch(() => {
			/* transient — the turn settles on its own; the record poll adopts */
		});
		// 409 not_running is the benign raced-settle: the stream's finish
			// already settled the view (or the poll fallback adopts) — nothing owed.
	}, [chatId, stop]);
	// ESC-abort guard (owner, 2026-10-02): the abort chain opens a confirm
	// popup EVERYWHERE (streams and pending questions alike). Both window
	// listeners fire per Esc, so the state gate here — not stopPropagation
	// ordering — is what keeps the popup's own Esc from chaining.
	// LAYERED ESC (owner, 2026-10-04): an open overlay CLAIMS Esc — closing
	// itself — before the abort chain may open its confirm. A mermaid focus,
	// the plan popup, or the setup dialog over a pending question must not
	// dismiss the question underneath.
	const [abortAsk, setAbortAsk] = useState<AbortMode | null>(null);
	const abortAskRef = useRef<AbortMode | null>(null);
	abortAskRef.current = abortAsk;
	const pluginAbortTarget = useRef<PluginQuestionDismissalTarget | null>(null);
	const selectedProblemAbortTarget = useRef<{ problemId: string; occurrence: PluginQuestionOccurrence } | null>(null);
	const closeAbortAsk = useCallback(() => { pluginAbortTarget.current = null; selectedProblemAbortTarget.current = null; setAbortAsk(null); }, []);
	useEffect(() => {
		const onAbort = () => {
			if (!isShownOnPage(sessionFindScopeRef.current, controller)) return;
			const kindAvailable = canStartModelWork();
			const pluginQuestion = kindAvailable ? capturePluginQuestionDismissal(pluginDismissal.current.canonicalMessages) : null;
			const side = sideThreadStateRef.current;
			const sideRoot = (side?.mode === "panel" ? rightPanelRef.current : sessionFindScopeRef.current)?.querySelector<HTMLElement>("[data-native-side-thread]") ?? null;
			const target = escAbortTarget({
				abortAsk: abortAskRef.current !== null,
				sideThread: !!side && isShownOnPage(sideRoot, controller) &&
					(side.mode !== "popover" || !side.restored || !!sideRoot?.contains(document.activeElement)),
				mermaidFocus: mermaidFocusRef.current !== null || figureFocusRef.current !== null,
				planOpen: planOpenRef.current && !planDocked.current,
				setupOpen: setupOpenRef.current,
				pending: kindAvailable && (pendingRef.current !== null || pluginQuestion !== null),
				problem: kindAvailable && activeProblemRef.current !== null,
				busy: busyRef.current,
			});
			if (target === "side-thread") closeSideThreadRef.current();
			else if (target === "question") { pluginAbortTarget.current = pluginQuestion; setAbortAsk("question"); }
			else if (target === "problem") {
				const problem = activeProblemRef.current?.pluginProblem;
				const occurrence = activeProblemOccurrenceRef.current;
				if (problem?.protocolVersion === 2) {
					if (!occurrence) return;
					selectedProblemAbortTarget.current = { problemId: problem.problemId, occurrence: { ...occurrence } };
				}
				setAbortAsk("problem");
			}
			else if (target === "turn") setAbortAsk("turn");
			else if (target === "mermaid") setMermaidFocus(null);
			else if (target === "plan") closePlanRef.current();
			// setup closes itself; null = nothing to do — both claimed.
		};
		window.addEventListener("lh:kbd-abort-turn", onAbort);
		return () => window.removeEventListener("lh:kbd-abort-turn", onAbort);
	}, [controller, canStartModelWork]);
	const confirmAbort = useCallback(
		(mode: AbortMode) => {
			const pluginQuestion = pluginAbortTarget.current;
			const selectedProblem = selectedProblemAbortTarget.current;
			closeAbortAsk();
			if (mode === "turn") {
				abortInFlightTurn();
				return;
			}
			if (!canStartModelWork()) return;
			if (mode === "question" && pluginQuestion) {
				confirmPluginQuestionDismissal(pluginQuestion, pluginDismissal.current);
				return;
			}
			// The practice discard (owner, 2026-10-04): ask-style — the
			// silent marker route; for a native problem the conclude synthesis
			// rides the user's next input. The composer returns immediately.
			// Mid-turn the discard also kills the running turn (park + settle).
			if (mode === "problem") {
				const problem = activeProblemRef.current, occurrence = activeProblemOccurrenceRef.current;
				if (!problem) return;
				// A selected discard belongs to the exact pose that opened the
				// dialog. Never retarget it or fall through to a pending question.
				if (selectedProblem) {
					if (!occurrence || problem.pluginProblem?.protocolVersion !== 2 || problem.pluginProblem.problemId !== selectedProblem.problemId ||
						!samePluginQuestionOccurrence(occurrence, selectedProblem.occurrence)) return;
					void dismissProblem(problem.toolCallId, selectedProblem);
				} else {
					if (problem.pluginProblem?.protocolVersion === 2) return;
					void dismissProblem(problem.toolCallId);
				}
				if (busyRef.current) abortInFlightTurn();
				return;
			}
			// From a pending question the dismiss is silent (A2, 2026-10-03):
			// the skipped toolResult lands via the SILENT route, no turn, no
			// wake — the next plain send is the wake. MID-TURN (owner,
			// 2026-10-04 — the GLM loop): the question can only dangle because a
			// turn is STILL RUNNING, so the discard ALSO kills that turn; the
			// route parks the dismissal (202) and the settle applies it.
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
			}
		},
		[abortInFlightTurn, dismissQuestion, dismissProblem, closeAbortAsk, canStartModelWork],
	);
	// Mount continuation: if the stored transcript ends with a fulfilled tool
	// (a job result landed while no client was open), resume the lesson — the
	// SDK's sendAutomaticallyWhen only fires inside addToolOutput, so reloads
	// need this nudge. Once per mount; the turn that follows ends in text (or
	// a pending question), so no loop. NEVER while a turn is already running
	// server-side — that would double-run the teacher (the server would 409
	// it; the poll below resumes instead).
	const mountContinuation = useRef(false);
	useEffect(() => {
		if (mountContinuation.current) return;
		mountContinuation.current = true;
		if (!turnInFlight && canStartModelWork()) continueIfOwed(initialMessages);
		// mount-only by design (turnInFlight read at initial value)
	}, []);

	const pendingPlugin = pendingPluginQuestionOf(canonicalMessages);
	const unreadablePlugin = pluginQuestionCallsOf(canonicalMessages).find(call => call.status === "unreadable");
	const pluginOwnsDock = !!pendingPlugin || !!unreadablePlugin;
	// A failed learner write can cross a valid pending question. Keep GET's
	// answer availability separate from the saved kind's read-only action gate.
	const pluginReadOnly = kindUnavailable !== null;
	const pluginAnswerAvailable = !!pendingPlugin && pluginQuestionAvailability?.questionId === pendingPlugin.questionId && pluginQuestionAvailability.status === "available";
	const pluginDismissOnly = !!pendingPlugin && (pluginReadOnly || !pluginAnswerAvailable) && hasPendingAcpLearnerWriteFailure(canonicalMessages);
	const [pluginMicAvailable, setPluginMicAvailable] = useState(false);
	const pluginProblemIdentity = activeProblemOf(canonicalMessages)?.pluginProblem?.problemId;
	const pluginCanonicalIdentity = pendingPlugin?.questionId ?? (unreadablePlugin ? pluginQuestionOccurrenceKey(unreadablePlugin.occurrence) : pluginProblemIdentity ?? null);
	useEffect(() => {
		// Effect reconnection (including StrictMode replay) must renew the
		// canonical read; a retained identity ref cannot certify a connection.
		if (pluginCanonicalIdentity) void reconcile();
	}, [pluginCanonicalIdentity, reconcile]);
	useServerEvent("plugins-changed", () => {
		if ((pluginOwnsDock || pluginProblemIdentity) && status !== "submitted" && status !== "streaming") void reconcile();
	});
	const pending = findPendingToolCall(messages, pendingQuestionOf(nativeMessages));
	const malformedQuestions = malformedQuestionsOf(nativeMessages);
	// The abort handler reads the pending question from a ref (the window
	// listener is mount-scoped; the value it needs is render-scoped).
	const pendingRef = useRef(pending);
	pendingRef.current = pending;

	// THE ACTIVE PRACTICE PROBLEM (practice sessions, 2026-10-04): the
	// same dock-ownership rule as a pending question — an active problem
	// replaces the composer. Computed from the NATIVE record (the fold is
	// the gate the tools themselves read), not the projected view.
	const selectedPracticeHistory = useMemo(() => selectedPracticeHistoryOf(nativeMessages), [nativeMessages]);
	const activeProblem = activeProblemOf(nativeMessages);
	const activeProblemOccurrence = activeProblemOccurrenceOf(nativeMessages);
	const activeProblemRef = useRef(activeProblem);
	activeProblemRef.current = activeProblem;
	const activeProblemOccurrenceRef = useRef(activeProblemOccurrence);
	activeProblemOccurrenceRef.current = activeProblemOccurrence;

	const localStream = status === "submitted" || status === "streaming";
	const busy = localStream || turnInFlight || reconciliation !== "ready";
	const busyRef = useRef(busy);
	busyRef.current = busy;
	// The attach handoff (stream-reattach wave): the moment a resumed
	// stream takes over the rendering — the SDK left "ready", so
	// submitted/streaming means chunks are flowing — localStream covers
	// busy/shimmer/gates on its own. Keeping turnInFlight set would only
	// double-render the shimmer and keep the 1500ms fallback poll fighting
	// the live stream it was a fallback FOR.
	useEffect(() => {
		if (turnInFlight && (status === "submitted" || status === "streaming")) setTurnInFlight(false);
	}, [status, turnInFlight]);

	// Mid-session discovery (jobs poll, handoff watch): a server-side turn
	// exists that none of our views holds — attach to it through the same
	// resume path as mount reattach (live rendering, instant catch-up). The
	// flag stays as the fallback until the stream attaches (watcher above);
	// concurrent resume calls are SDK-guarded (a newer one aborts the older
	// request), so discovery ticks re-firing this are harmless.
	const turnInFlightRef = useRef(turnInFlight);
	turnInFlightRef.current = turnInFlight;
	const attachToRunningTurn = useCallback(() => {
		setTurnInFlight(true);
		void resumeStream();
	}, [resumeStream]);

	// The practice dock's send (ONE lane, owner 2026-10-05): POSTs the
	// thinking against the ACTIVE problem — whether it claims an answer is
	// read from the text by the agent, not declared here. Starts a turn;
	// the dock stays mounted (the problem is still active until the agent
	// concludes).
	const submitThinking = useCallback(
		(text: string) => {
			const problem = activeProblemRef.current;
			if (!problem || !canStartModelWork()) return;
			void send({ type: "thinking", problemCallId: problem.toolCallId, text });
		},
		[send, canStartModelWork],
	);

	// Teach-phase check (W5, vision §2): a pending QUIZ that lands once a
	// plan node is OCCUPIED (phaseAt3 "teach") starts collapsed behind a
	// "Check your understanding" reveal button; probe- and plan-phase
	// questions auto-open as today. Both teach quizzing tools obey the
	// law (owner, 2026-10-09: explain checks join quiz checks behind the
	// reveal); predictions of either mechanic and ask always arrive open.
	// A pending question can never precede its phase's seam in the transcript (the teacher's turn
	// ends at the question call), so the session's current phase IS the
	// question's phase.
	const requiresReveal = pendingPlugin ? !pluginDismissOnly && pluginQuestionNeedsReveal(pendingPlugin) : pending !== null && questionNeedsReveal(pending.tool, pending.input, phaseAt3(messages));

	/* The READING-THINKING channel (owner 2026-10-03): a draft field for
	 * thinking while reading the teaching prose, mounted while a check waits
	 * behind its reveal, riding the check answer (or its dismissal) as the
	 * separate `readingThinking` field. Reset per pending question. */
	const [readingThinkingSeed, setReadingThinkingSeed] = useState({ questionId: null as string | null, value: "", revision: 0 });
	const readingThinkingRef = useRef("");

	const { expandByDefault } = useAppearance().appearance;
	useEffect(() => {
		const unsubscribes = DISCLOSURE_KINDS.map((kind) => {
			const event = kbdEventForChat(DISCLOSURES[kind].action);
			const onToggle = (request: Event) => {
				if (!isShownOnPage(sessionFindScopeRef.current, controller)) return;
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
	const pendingQuestionId = pendingPlugin ? pluginQuestionOccurrenceKey(pendingPlugin.occurrence) : pending?.key ?? null;
	useLayoutEffect(() => {
		// Different calls never share a draft; a failed submission of THIS
		// call restores the reading channel alongside the form's snapshot.
		const value = pendingPlugin ? pluginQuestionDraft(pendingPlugin).readingThinking : pendingQuestionId ? questionDraft(pendingQuestionId)?.readingThinking ?? "" : "";
		readingThinkingRef.current = value;
		setReadingThinkingSeed((previous) =>
			previous.questionId === pendingQuestionId && previous.value === value
				? previous
				: { questionId: pendingQuestionId, value, revision: previous.revision + 1 },
		);
	}, [pendingQuestionId, questionDraft, pluginQuestionDraft]);

	// The phase at every message (one linear fold): the transcript draws a
	// color-coded dotted divider at each boundary; the header chip reads the
	// session's current phase.
	const phases = useMemo(() => shape === "free" ? [] : phaseTimeline(messages), [messages, shape]);

	const [composerDraftRevision, setComposerDraftRevision] = useState(0);
	const refreshComposer = useCallback(() => setComposerDraftRevision((revision) => revision + 1), []);
	/* The composer draft ref is synchronous, so sends and dictation flushes
	 * read the latest text without a parent render per input event. Explicit
	 * resets still bump a revision so the local field can sync. */
	const textRef = useRef("");
	const composerInputRef = useRef<HTMLDivElement>(null);
	const composerEditRevision = useRef(0);
	const applyText = useCallback((v: string) => {
		textRef.current = v; composerEditRevision.current++;
		refreshComposer();
	}, [refreshComposer]);
	const recordComposerText = useCallback((v: string) => {
		textRef.current = v; composerEditRevision.current++;
	}, []);
	// Saved slot completeness is live, but the session's selected route
	// comes from its own ordinary model control, never today's Strong pin.
	const { catalog, configured, zeroKeys } = useModelSetup(initialConfigured);
	const catalogRef = useRef(catalog);
	catalogRef.current = catalog;
	const recordSelectedModel = useCallback((model: string | undefined) => { submissionModel.observe(model); setSelectedModel(model); }, [submissionModel]);
	const [setupOpen, setSetupOpen] = useState(false);
	/** The last explicitly-sent draft (composer send): the
	 *  refusal flow restores it into the composer, where it waits for the
	 *  learner to re-send (Save never auto-sends, owner 2026-10-09).
	 *  Auto-continuations (probe answers) never set it — their refusal
	 *  opens recovery with no replay. */
	const draftRef = useRef<string | null>(null);
	const openingDraftRef = useRef<string | null>(null);
	// Stay above the morphing dock, and adopt a handed-off draft only after
	// mounting. Neither the server render nor hydration reads browser state.
	const [composerImageDraft, setComposerImageDraft] = useState(() => new ClipboardImageDraft());
	const composerClipboard = useLearnerImageClipboard(true, composerImageDraft, () => {
		// Removing a newer attachment while the opening is in flight must
		// not rewrite the recoverable opening with its visually cleared text.
		const opening = submissionRunner.occupied ? openingDraftRef.current : null;
		updateOpeningPromptAfterImageRemoval(chatId, opening ?? textRef.current.trim(), composerImageDraft);
	});
	const [openingError, setOpeningError] = useState<string>();

	const builtinTarget = (question: QuestionData): Extract<PluginSubmissionTarget, { type: "answer" }> | undefined => {
		if (!surfaceTarget || !pending) return;
		return { type: "answer", sessionId: chatId, sessionKind: shape, sessionKindId: kind, surfaceTarget,
			channels: ["answer", "thinking", ...(requiresReveal ? ["readingThinking" as const] : [])],
			question: { ...toClientQuestion(question), occurrence: { messageId: pending.messageId, contentIndex: pending.contentIndex, toolCallId: pending.toolCallId, toolName: pending.tool }, ...(question.questionType ? { questionType: question.questionType } : {}) },
		};
	};
	const prepareBuiltin: PrepareBuiltinSubmission = ({ question, capture, isCurrent, captureImages }: BuiltinSubmissionCapture) => {
		const target = builtinTarget(question), original = pending;
		if (!target || !original || busyRef.current || compacting) return;
		let clipboard: ReturnType<CaptureClipboardSubmission> | undefined;
		void runSubmission(target, signal => {
			const raw = capture();
			const reading = readingThinkingRef.current;
			clipboard = captureImages?.();
			saveQuestionDraft(original.key, { readingThinking: reading });
			return builtinClipboardSubmission(question, raw, requiresReveal ? reading : "", clipboard?.files ?? [], signal);
		}, () => {
			const now = pendingQuestionOf(submissionLive.current.nativeMessages);
			return isCurrent() && !busyRef.current && now?.messageId === original.messageId && now.contentIndex === original.contentIndex && now.toolCallId === original.toolCallId && now.tool === original.tool;
		}, async (prepared, attempt) => {
			if (prepared.type !== "answer") return false;
			const raw = validatePluginBuiltinSubmissionAnswer(question, prepared.answer);
			const answer = buildAnswer(question, { ...raw, ...(prepared.thinking.text ? { thinking: prepared.thinking.text } : {}), ...(requiresReveal && prepared.readingThinking.text ? { readingThinking: prepared.readingThinking.text } : {}) }, original.tool);
			const images = submissionImages(prepared, target.channels);
			// Save newer native edits without changing the prepared payload.
			capture(); saveQuestionDraft(original.key, { readingThinking: readingThinkingRef.current });
			const input = { type: "answer" as const, toolCallId: original.toolCallId, occurrence: target.question.occurrence, answer: { ...answer, ...(images ? { images } : {}) } };
			if (clipboard?.files.length && images) assertClipboardSubmissionFits(chatId, input);
			attempt.deliver();
			return send(input, () => { clipboard?.accepted(); attempt.accepted(); }, original.key, attempt.refused);
		});
	};
	const thinkingTarget = (): Extract<PluginSubmissionTarget, { type: "thinking" }> | undefined => {
		const occurrence = activeProblemOccurrenceOf(nativeMessages);
		if (!surfaceTarget || !activeProblem || activeProblem.pluginProblem || !occurrence) return;
		return { type: "thinking", sessionId: chatId, sessionKind: shape, sessionKindId: kind, surfaceTarget, channels: ["content"], problem: { occurrence, statement: (activeProblem.input as { statement: string }).statement } };
	};
	const prepareThinking: PrepareThinkingSubmission = (capture, clear, captureImages) => {
		const target = thinkingTarget();
		if (!target || busyRef.current || compacting) return;
		let captured = "";
		let clipboard: ReturnType<CaptureClipboardSubmission> | undefined;
		void runSubmission(target, async signal => {
			captured = capture();
			clipboard = captureImages?.();
			return { type: "thinking", content: { text: captured, images: await encodeClipboardImages(clipboard?.files ?? [], signal) } };
		}, () => !busyRef.current && JSON.stringify(activeProblemOccurrenceOf(submissionLive.current.nativeMessages)) === JSON.stringify(target.problem.occurrence), async (prepared, attempt) => {
			if (prepared.type !== "thinking") return false;
			if (!prepared.content.text.trim() && !prepared.content.images.length) throw new Error("Thinking text or images are required. Your input has been kept.");
			const input = { type: "thinking" as const, problemCallId: target.problem.occurrence.toolCallId, occurrence: target.problem.occurrence, text: prepared.content.text, ...(prepared.content.images.length ? { images: prepared.content.images.map(image => ({ ...image })) } : {}) };
			if (clipboard?.files.length && input.images) assertClipboardSubmissionFits(chatId, input);
			attempt.deliver();
			let accepted = false;
			let restoreText: RestoreClearedThinking | void;
			return send(input, () => {
				accepted = true;
				clipboard?.accepted();
				attempt.accepted();
			}, undefined, () => {
				if (!accepted) {
					clipboard?.restore();
					if (restoreText) { restoreText(attempt.refused); return; }
				}
				attempt.refused();
			}, () => { restoreText = clear(captured); clipboard?.hide(); });
		});
	};
	const pluginProblemTarget = (): Extract<PluginSubmissionTarget, { type: "plugin-problem-submission" }> | undefined => {
		const original = activeProblem?.pluginProblem, occurrence = activeProblemOccurrence;
		if (!surfaceTarget || !original || !occurrence) return;
		return { type: "plugin-problem-submission", sessionId: chatId, sessionKind: "practice", sessionKindId: kind, surfaceTarget,
			channels: ["submission", "thinking"], problem: { problemId: original.problemId, occurrence, pluginId: original.pluginId, typeId: original.typeId, contractVersion: original.contractVersion, label: original.label, statement: original.input.statement } };
	};
	const preparePluginProblem: PreparePluginProblemSubmission = (capture, isCurrent, onAccepted) => {
		const original = activeProblem?.pluginProblem, occurrence = activeProblemOccurrence, target = pluginProblemTarget();
		if (!target || !original || !occurrence || busyRef.current || compacting) return Promise.resolve(false);
		return runSubmission(target, () => {
			const raw = capture();
			return { type: "plugin-problem-submission", submission: raw.submission, submissionImages: [], thinking: { text: raw.thinking ?? "", images: [] } };
		}, () => isCurrent() && !busyRef.current && activeProblemOf(submissionLive.current.nativeMessages)?.pluginProblem?.problemId === original.problemId, async (prepared, attempt) => {
			if (prepared.type !== "plugin-problem-submission") return false;
			const images = { ...(prepared.submissionImages.length ? { submission: prepared.submissionImages } : {}), ...(prepared.thinking.images.length ? { thinking: prepared.thinking.images } : {}) };
			attempt.deliver();
			return send({ type: "plugin-problem-submission", problemId: original.problemId, occurrence, submission: prepared.submission as Extract<ChatInput, { type: "plugin-problem-submission" }>["submission"],
				thinking: prepared.thinking.text, ...(Object.keys(images).length ? { images } : {}),
			}, () => { onAccepted(); attempt.accepted(); }, undefined, attempt.refused);
		});
	};
	const pluginQuestionTarget = (): Extract<PluginSubmissionTarget, { type: "plugin-question-answer" }> | undefined => {
		if (!surfaceTarget || !pendingPlugin) return;
		const original = pendingPlugin;
		return { type: "plugin-question-answer", sessionId: chatId, sessionKind: shape, sessionKindId: kind, surfaceTarget,
			channels: ["answer", ...(original.showThinking ? ["thinking" as const] : []), ...(requiresReveal ? ["readingThinking" as const] : [])],
			question: { questionId: original.questionId, occurrence: original.occurrence, pluginId: original.pluginId, typeId: original.typeId, contractVersion: original.contractVersion, label: original.label, variant: original.variant, showThinking: original.showThinking },
		};
	};
	const preparePluginQuestion: PreparePluginQuestionSubmission = (capture, isCurrent) => {
		const target = pluginQuestionTarget();
		if (!target || !pendingPlugin || busyRef.current || compacting) return Promise.resolve(false);
		const original = pendingPlugin;
		return runSubmission(target, () => {
			const raw = capture();
			return { type: "plugin-question-answer", answer: raw.answer, answerImages: [], thinking: { text: raw.thinking ?? "", images: [] }, readingThinking: { text: raw.readingThinking ?? "", images: [] } };
		}, () => isCurrent() && !busyRef.current && pendingPluginQuestionOf(submissionLive.current.nativeMessages)?.questionId === original.questionId, async (prepared, attempt) => {
			if (prepared.type !== "plugin-question-answer") return false;
			const images = submissionImages(prepared, target.channels);
			attempt.deliver();
			return send({ type: "plugin-question-answer", questionId: original.questionId, occurrence: original.occurrence, answer: prepared.answer as Extract<ChatInput, { type: "plugin-question-answer" }>["answer"],
				...(original.showThinking ? { thinking: prepared.thinking.text } : {}), ...(requiresReveal ? { readingThinking: prepared.readingThinking.text } : {}), ...(images ? { images } : {}),
			}, attempt.accepted, undefined, attempt.refused);
		});
	};
	const prepareText = (supplied?: string, openingAccepted?: () => void, beforePost?: (captured: string) => boolean, captureImages?: CaptureClipboardSubmission) => {
		const target = textTarget();
		if (!target || pendingRef.current || pluginOwnsDock || activeProblemRef.current || compacting) return Promise.resolve(false);
		if (!busyRef.current && zeroKeys) { setSetupOpen(true); return Promise.resolve(false); }
		if (!busyRef.current && selectedModelUnavailable(catalog, selectedModel)) { openModelPicker(); return Promise.resolve(false); }
		let captured = "", capturedRevision = 0;
		let clipboard: ReturnType<CaptureClipboardSubmission> | undefined;
		return runSubmission(target, async signal => {
			capturedRevision = composerEditRevision.current;
			captured = supplied ?? textRef.current.trim();
			clipboard = captureImages?.();
			return { type: "text", content: { text: captured, images: await encodeClipboardImages(clipboard?.files ?? [], signal) } };
		}, () => submissionLive.current.ready && !pendingQuestionOf(submissionLive.current.nativeMessages) && !pendingPluginQuestionOf(submissionLive.current.nativeMessages) && !activeProblemOf(submissionLive.current.nativeMessages), async (prepared, attempt) => {
			if (prepared.type !== "text") return false;
			if (!prepared.content.text.trim() && !prepared.content.images.length) throw new Error("Message text or images are required. Your input has been kept.");
			if (beforePost && !beforePost(captured)) { attempt.cancel(); return false; }
			const input = { type: "text" as const, text: prepared.content.text, ...(prepared.content.images.length ? { images: prepared.content.images.map(image => ({ ...image })) } : {}) };
			if (clipboard?.files.length && input.images) assertClipboardSubmissionFits(chatId, input);
			draftRef.current = captured;
			const clearText = () => {
				if (isPathInputComposing(composerInputRef.current) || composerEditRevision.current !== capturedRevision || textRef.current.trim() !== captured) return;
				const previous = textRef.current;
				applyText("");
				return previous;
			};
			let previewed = false, delivered = false;
			let clearedText: string | undefined;
			const preview = () => {
				previewed = true;
				clearedText = clearText();
				clipboard?.hide();
			};
			const accepted = () => {
				delivered = true;
				// A queued steer has no optimistic transcript row. Its existing
				// ACK clears the draft unless it fell back to an ordinary send.
				if (!previewed) clearText();
				clipboard?.accepted();
				openingAccepted?.();
				attempt.accepted();
			};
			const settled = () => {
				if (previewed && !delivered && submissionMounted.current) {
					clipboard?.restore();
					const previous = clearedText;
					if (previous) {
						// This restore owns the failed text, including for BYOK refusal.
						// Do not queue a stale external reset over the learner's IME.
						if (draftRef.current === captured) draftRef.current = null;
						afterPathInputComposition(composerInputRef.current, () => {
							if (submissionMounted.current) applyText(restoreSubmittedText(previous, textRef.current));
							attempt.refused();
						});
						return;
					}
				}
				attempt.refused();
			};
			attempt.deliver();
			if (busyRef.current) return steer(prepared.content.text, prepared.content.images, accepted, settled, preview);
			return send(input, accepted, undefined, settled, preview);
		});
	};

	const deliverOpeningPrompt = (prompt: string, options: { captureNative?: boolean; imageDraft?: ClipboardImageDraft; captureImages?: CaptureClipboardSubmission } = {}) => {
		let submitted = prompt;
		openingDraftRef.current = prompt;
		// Mark attempted BEFORE the POST: a remount restores the draft but
		// must not race or replay the still-arriving request.
		const stashAttempt = (text: string) => stashOpeningPrompt(chatId, text, true, options.imageDraft);
		if (!stashAttempt(prompt)) {
			setOpeningError(OPENING_PROMPT_FAILURE);
			return;
		}
		setOpeningError(undefined);
		draftRef.current = prompt; // The existing 503 flow must restore it too.
		void prepareText(options.captureNative ? undefined : prompt, () => {
			clearOpeningPrompt(chatId);
			openingDraftRef.current = null;
			if (draftRef.current === submitted) draftRef.current = null;
		}, captured => {
			submitted = captured; openingDraftRef.current = captured;
			const saved = stashAttempt(captured);
			if (!saved) setOpeningError(OPENING_PROMPT_FAILURE);
			return saved;
		}, options.captureImages);
	};

	const sentInitial = useRef(false);
	useEffect(() => {
		if (sentInitial.current || !surfaceTarget) return;
		return scheduleOpeningSubmission(
			() => !sentInitial.current && submissionMounted.current && submissionLive.current.surfaceTarget === surfaceTarget && !!findSurfaceBoundary(surfaceTarget),
			() => {
				sentInitial.current = true;
				const entry = readOpeningPromptEntry(chatId);
				const imageDraft = entry?.imageDraft;
				const missingImages = !imageDraft && !!entry?.imageCount;
				const prompt = entry && (imageDraft || missingImages) ? entry.text : initialPrompt || entry?.text || "";
				if (!initialPromptOwed(initialMessages, prompt, missingImages || !!imageDraft?.images.length)) {
					if (initialMessages.some(m => m.role === "user" || m.role === "assistant")) clearOpeningPrompt(chatId);
					return;
				}
				openingDraftRef.current = prompt;
				applyText(prompt);
				if (imageDraft) setComposerImageDraft(imageDraft);
				if (missingImages) {
					setOpeningError(OPENING_IMAGES_LOST);
					return; // A document fallback must not send an incomplete draft.
				}
				if (entry?.attempted || initiallyInFlight) return; // Explicit resend only.
				// Automatic opening sends only the source snapshot. It must not
				// pick up the learner's subsequent edits on the destination page.
				const openingImages = imageDraft && composerClipboard.captureFrom(imageDraft);
				deliverOpeningPrompt(prompt, { imageDraft, captureImages: openingImages ? () => openingImages : undefined });
			},
		);
	}, [chatId, initialPrompt, initialMessages, initiallyInFlight, surfaceTarget, deliverOpeningPrompt, applyText, composerClipboard]);

	useEffect(() => {
		if (!hasConfirmedConversation) return;
		clearOpeningPrompt(chatId);
		// A later canonical read may confirm a lost acknowledgment. Clear
		// only the unchanged recovered draft, never the learner's newer work.
		const opening = openingDraftRef.current;
		if (opening !== null && textRef.current === opening) {
			afterPathInputComposition(composerInputRef.current, () => {
				if (submissionMounted.current && textRef.current === opening) applyText("");
			});
		}
		if (draftRef.current === opening) draftRef.current = null;
		openingDraftRef.current = null;
		setOpeningError(undefined);
	}, [chatId, hasConfirmedConversation, applyText]);

	// THE BYOK REFUSAL (owner, 2026-09-22): a send that lands the server's
	// 503 models_not_configured envelope renders as the SETUP FLOW, never
	// the error banner. The gate refuses BEFORE the write-ahead persist,
	// so the server record is the truth minus the refused send — the
	// optimistic message is an orphan that goes HOME: refetch the record,
	// drop the orphan, put the draft back in the composer, open the
	// dialog (the prefilled tiers carry their picks, the unpinned ones the
	// "needed" marks). The draft stays in the composer until the learner
	// re-sends it (owner ruling 2026-10-09).
	useEffect(() => {
		if (!error) return;
		const missing = parseModelsRefusal(error.message);
		// The key-refusal twin (zero-keys wave): a pinned model whose
		// provider key is gone also restores the draft. With another provider
		// connected, repair belongs to the ordinary current-session picker;
		// otherwise setup derives its exclusive provider/loading stage.
		const keyRefused = parseProviderKeyRefusal(error.message);
		if (!missing && !keyRefused) return; // a real error keeps the honest banner
		// ORDER MATTERS: clearError() flips this effect's own dep (`error`)
		// and would cancel the in-flight work below — so the banner dismiss,
		// the draft restore, and the dialog open all land TOGETHER after the
		// record refetch (the honest truth minus the refused send).
		let cancelled = false;
		void (async () => {
			try { await readRecord({ isCurrent: () => !cancelled }); }
			catch { /* refusal handling still restores the draft on a failed read */ }
			if (cancelled) return;
			// Setup and the picker take focus; let the active IME finish before
			// either one can interrupt the draft recovery queued by the send.
			afterPathInputComposition(composerInputRef.current, () => {
				if (cancelled) return;
				if (draftRef.current !== null) {
					if (!textRef.current) applyText(draftRef.current);
					draftRef.current = null;
				}
				clearError();
				if (keyRefused && catalogRef.current?.providers.some((p) => p.keyPresent)) openModelPicker();
				else setSetupOpen(true);
			});
		})();
		return () => {
			cancelled = true;
		};
		// (readRecord/clearError are stable per useChat instance — the
		//  dep pair [error, chatId] is what the flow actually keys on.)
	}, [error, chatId, readRecord]);
	// Voice dictation (STT wave, 2026-09-17): finals append at the end of
	// the current text (the page owns the separator, dictate-flush style);
	// interims ghost in the stats bar's middle slot next to the meter.
	// TAB CYCLES THE CHAT'S FIELDS (owner, keyboard round 2026-10-06):
	// reading-thinking → the active dock's field → the composer, in
	// visual order, forward-only with wrap; Tab from anywhere else
	// focuses the first live field (navigate IN). Gathered from live
	// DOM at event time — the docks mount and unmount, refs would go
	// stale. The quiz dock's rows↔thinking claim never reaches here.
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
		// Ref-first (see textRef): the join is computed from the mirror so a
		// send resuming after `await finish()` reads the dictated tail.
		append: (t) => { if (!pluginOwnsDock) applyText(joinDictation(textRef.current, t)); },
		disabled: pluginOwnsDock && (pluginDismissOnly || !pluginMicAvailable),
	});
	const dictation: Dictation = { ...recording,
		phase: recording.destinationId === "main" ? recording.phase : "idle",
		active: recording.destinationId === "main" && recording.active,
		error: recording.destinationId === "main" ? recording.error : null,
		setupRequest: recording.destinationId === "main" ? recording.setupRequest : null,
		blocked: recording.destinationId !== "main" && recording.active,
	};
	/* When a dictation run ends, the bare composer takes focus (owner
	 * 2026-10-01) — the hands are already on the keyboard from the stop.
	 * Falling edge of `active` only (idle→idle never focuses), and ONLY the
	 * composer: with a question pending the Composer is unmounted, the ref
	 * is null, and the thinking field is left alone by design. */
	const dictationWasActiveRef = useRef(false);
	const sideComposer = useCallback(() => composerInputRef.current, []);
	// The shell stays mounted through composer, quiz and practice variants.
	const sideDockAnchor = useCallback(() => sessionFindScopeRef.current?.querySelector<HTMLElement>("[data-attachment-composer]") ?? null, []);

	// CITE (2026-10-31): selected tutor text → a citation chip in the
	// composer, then its comment popover. The transcript's scroll element
	// arrives late (StickToBottom attaches it), so it is reported up.
	const [transcriptElement, setTranscriptElement] = useState<HTMLElement | null>(null);
	const loadOlderButton = useRef<HTMLButtonElement | null>(null);
	const loadFollowingButton = useRef<HTMLButtonElement | null>(null);
	const historyGapStart = useRef<HTMLSpanElement | null>(null);
	const historyStart = useRef<HTMLSpanElement | null>(null);
	const { loadOlder, loadOlderFromButton, loadFollowingFromButton, rememberLoadFocus, ignoreScrollEventAt, cancelPendingAnchor, restoreLoadFocus } = useHistoryViewport({
		scrollElement: transcriptElement, scrollContext: scrollContextRef,
		loadButton: loadOlderButton, renderFrom, prepend: prependHistory, historyStart,
		followingButton: loadFollowingButton, gapMarker: historyGapStart, gapStart: gap?.start, fillFollowing: loadFollowing,
	});
	const closeFindHistory = useCallback(() => {
		cancelPendingAnchor();
		const position = findReadingPosition(transcriptColumnRef.current, transcriptElement);
		flushSync(() => finishFind(position?.first ?? -1, position?.last ?? -1));
		if (position?.anchor.isConnected && transcriptElement) {
			transcriptElement.scrollTop += position.anchor.getBoundingClientRect().top - position.top;
			ignoreScrollEventAt(transcriptElement.scrollTop);
		}
	}, [cancelPendingAnchor, finishFind, transcriptElement, ignoreScrollEventAt]);
	const revealSourceMessage = useCallback((sourceId: string): boolean => {
		const target = historyTarget(messages, sourceTextParts, sourceId);
		if (!target) return false;
		const unit = unitForPart(layout, target.index, target.part);
		if (unit >= renderFrom && (!gap || unit < gap.start || unit >= gap.end)) return false;
		cancelPendingAnchor();
		revealMessage(unit);
		return true;
	}, [messages, sourceTextParts, layout, renderFrom, gap, cancelPendingAnchor, revealMessage]);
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
	// One durable companion per explanation/check, in teaching AND practice.
	// Main requests append new raw exchanges from every thread; closing only hides the UI.
	const workingRef = useRef("");
	const sideThread = useSideThread(chatId, nativeMessages, () => {
		// Plugin editors own opaque answer/submission values. Only host Thinking
		// is safe helper context; read its live draft without introspecting the renderer.
		if (pendingPlugin) return pendingPlugin.showThinking ? pluginQuestionDraft(pendingPlugin).thinking : "";
		if (activeProblem?.pluginProblem) return pluginProblemDraft(activeProblem.pluginProblem).thinking;
		return workingRef.current;
	}, { canonicalMessages, historyReady: !busy && (status === "ready" || status === "error") }, pluginSessionKind ? kindAdmission : undefined);
	const sideNavigation = useRef(0);
	const { restorePanel: restoreSidePanel, leave: leaveSideView } = sideThread;
	const { cancelFloatingRestore, openSideThreadView, floatSideThreadView, closeSideThreadView, popoverProps } = useNativeFloatingSideThread(surfaceTarget, sideThread);
	useLayoutEffect(() => {
		const boundary = findSurfaceBoundary(surfaceTarget);
		const panel = boundary?.rightPanel;
		if (!boundary || !panel) return;
		const generation = {};
		const sync = () => {
			if (boundary.signal.aborted || !panel.isLayoutReady()) return;
			const intent = panel.getLayout().entries.find(entry => entry.id[0] === NATIVE_SIDE_PANEL);
			if (!intent?.nativeThread) return;
			panel.requestRemembered(intent, generation, opening => {
				void restoreSidePanel(intent.nativeThread!, opening.signal).then(result => {
					if (result === "missing") opening.dispose();
					else if (result === "failed" || result === "expired") opening.fail();
				});
			}, boundary.signal);
		};
		const unsubscribe = panel.subscribe(sync);
		const expire = () => { sideNavigation.current++; leaveSideView(); };
		boundary.signal.addEventListener("abort", expire, { once: true });
		sync();
		return () => { unsubscribe(); boundary.signal.removeEventListener("abort", expire); if (!boundary.signal.aborted) expire(); };
	}, [surfaceTarget, restoreSidePanel, leaveSideView]);
	const closeSideThread = useCallback(() => {
		const id = sideThread.state?.threadId;
		if (!id) return;
		const navigation = ++sideNavigation.current;
		const docked = sideThread.state?.mode === "panel";
		void recording.finishFor(`side:${id}`).then(() => {
			if (navigation !== sideNavigation.current) return;
			if (docked) findSurfaceBoundary(surfaceTarget)?.rightPanel?.forgetIntent(NATIVE_SIDE_PANEL_IDENTITY);
			closeSideThreadView(id);
		}, () => {}); // Keep the companion and its dictation error visible.
	}, [recording.finishFor, sideThread.state?.threadId, sideThread.state?.mode, closeSideThreadView, surfaceTarget]);
	const expandSideThread = () => { sideNavigation.current++; sideThread.expand(); };
	const floatSideThread = () => { sideNavigation.current++; floatSideThreadView(); };
	const revealDockedSideThread = useCallback(() => {
		const panel = findSurfaceBoundary(surfaceTarget)?.rightPanel;
		if (!panel || panel.isShown(NATIVE_SIDE_PANEL) || !panel.getSnapshot().entries.some(entry => entry.id === NATIVE_SIDE_PANEL)) return false;
		panel.select(NATIVE_SIDE_PANEL);
		const input = panel.region.querySelector<HTMLElement>('[data-native-side-thread] [data-testid="side-thread-input"]');
		if (isInteractionScopeEligible(input, controller)) input?.focus({ preventScroll: true });
		return true;
	}, [surfaceTarget, controller]);
	const openSideThread = useCallback((args: SideThreadOpenArgs) => {
		revealDockedSideThread();
		const navigation = ++sideNavigation.current;
		cancelFloatingRestore();
		const current = sideThread.state;
		// An explicit floating opening supersedes a still-pending restored dock.
		// Never let its delayed read retarget the newly chosen conversation.
		if (current?.mode !== "panel") findSurfaceBoundary(surfaceTarget)?.rightPanel?.forgetIntent(NATIVE_SIDE_PANEL_IDENTITY);
		const source = args.sourceMessageId ?? args.passage?.sourceMessageId ?? (args.questionCallId ? nativeMessages.find((message) => message.role === "assistant" &&
			message.content.some((block) => block.type === "toolCall" && block.id === args.questionCallId))?.id : undefined);
		if (current && current.segmentId !== sideSegmentId(nativeMessages, source) && recording.active && recording.destinationId === `side:${current.threadId}`) {
			void recording.finishFor(`side:${current.threadId}`).then(() => {
				if (navigation === sideNavigation.current) openSideThreadView(args);
			}, () => {});
		} else openSideThreadView(args);
	}, [nativeMessages, recording.active, recording.destinationId, recording.finishFor, openSideThreadView, sideThread.state, revealDockedSideThread, cancelFloatingRestore, surfaceTarget]);
	const goToCurrentSideStep = sideThread.state && sideThread.currentSegmentId && sideThread.state.segmentId !== sideThread.currentSegmentId
		? () => openSideThread({ sourceMessageId: sideThread.currentSegmentId!, anchor: sideThread.state!.anchor }) : undefined;
	const sideDictationFor = (id: string) => {
		const destinationId = `side:${id}`;
		const owns = recording.destinationId === destinationId;
		return { phase: owns ? recording.phase : "idle" as const, active: owns && recording.active,
			blocked: !owns && recording.active, error: owns ? recording.error : null,
			setupRequest: owns ? recording.setupRequest : null, clearError: recording.clearError, levelRef: recording.levelRef,
			toggle: () => recording.toggleFor({ id: destinationId, append: (text) => sideThread.saveDraft(id, joinDictation(sideThread.draftFor(id), text), true) }),
			finish: () => recording.finishFor(destinationId), controlRef: owns ? recording.controlRef : undefined };
	};
	const dockActionPrefix = useId();
	const renderSideAction = (sourceMessageId: string, id?: string) => {
		const hasHistory = sideThread.threads.some((thread) => thread.anchor.messageId === sourceMessageId && thread.messages.length > 0);
		return <Button id={id} type="button" variant="ghost" size="icon-xs" data-testid="side-conversation-button" data-side-segment-id={sourceMessageId}
			data-has-history={hasHistory} aria-label={hasHistory ? "Open side conversation" : "Ask a side question"}
			title={hasHistory ? "Open side conversation" : "Ask a side question"}
			className={hasHistory ? "border border-border/60 text-muted-foreground focus-visible:text-foreground" : TRANSCRIPT_QUIET_ACTION_INK}
			onClick={(event) => openSideThread({ sourceMessageId, anchor: { kind: "element", element: transcriptActionAnchor(event.currentTarget) } })}>
			<MessageCircleQuestionIcon aria-hidden className="size-3.5" fill="currentColor" fillOpacity={hasHistory ? 0.12 : 0} />
		</Button>;
	};
	const sideThreadStateRef = useRef(sideThread.state);
	sideThreadStateRef.current = sideThread.state;
	const closeSideThreadRef = useRef(closeSideThread);
	closeSideThreadRef.current = closeSideThread;
	const toggleQuestionThread = useCallback(() => {
		if (!isShownOnPage(sessionFindScopeRef.current, controller)) return;
		if (revealDockedSideThread()) return;
		if (sideThreadStateRef.current) closeSideThreadRef.current();
		else openSideThread({ anchor: { kind: "composer" }, questionCallId: pendingRef.current?.toolCallId });
	}, [controller, openSideThread, revealDockedSideThread]);
	useEffect(() => {
		window.addEventListener(kbdEventForChat("toggle-question-thread"), toggleQuestionThread);
		return () => window.removeEventListener(kbdEventForChat("toggle-question-thread"), toggleQuestionThread);
	}, [toggleQuestionThread]);
	// Advancing the lesson does not close or disable an old conversation.
	const sideActions = useMemo(() => createSideQuestionActions({ open: openSideThread }), [openSideThread]);
	const selectionActions = useMemo(() => selectionActionsFor([citeAction, ...sideActions], pluginSnapshot.plugins, pluginManager, {
		sessionId: chatId, sessionKindId: kind, shape, surfaceTarget,
	}), [citeAction, sideActions, pluginSnapshot.plugins, pluginManager, chatId, kind, shape, surfaceTarget]);
	const router = useRouter();
	const transcriptElementRef = useRef<HTMLElement | null>(null);
	transcriptElementRef.current = transcriptElement;
	const navigateToCitation = useCallback((href: string) => router.push(href), [router]);
	const openCitationSource = useCitationSourceReveal({
		transcriptRef: transcriptElementRef,
		scrollRef: scrollContextRef,
		currentChatId: chatId,
		navigate: navigateToCitation,
		renderFrom: gap ? `${renderFrom}:${gap.start}:${gap.end}` : renderFrom,
		onMissingTarget: revealSourceMessage,
		onJumpScroll: ignoreScrollEventAt,
	});
	const citationActions = useMemo<CitationActions>(() => ({
		editComment: (citation, source) => setCitationEdit({ citation, link: source.link, start: source.start, host: source.host, input: source.host.closest<HTMLElement>("[data-file-path-input]") ?? undefined }),
		openSource: openCitationSource,
	}), [openCitationSource]);
	useEffect(() => {
		if (dictation.active) {
			dictationWasActiveRef.current = true;
		} else if (dictationWasActiveRef.current) {
			dictationWasActiveRef.current = false;
			// Return after a normal stop, not an asynchronous failure or a move to a helper.
			if (!dictation.error && !document.activeElement?.closest('[data-testid="side-thread"]') && !rightPanelOrigin(document.activeElement) && isInteractionScopeEligible(composerInputRef.current, controller)) composerInputRef.current!.focus();
		}
	}, [dictation.active, dictation.error, controller]);

	// Jobs never gate the composer (contracts.ts "THE ASYNC PROTOCOL" §4): job
	// tools resolve with an ack mid-turn, so the learner can interject while
	// sub-agents run — a feature, not a race: the wake pipeline queues steers
	// until the current turn ends. Only a QUESTION pending or a turn in
	// flight (client or server-side wake turn) gates sending.
	// A LIVE dictation also makes the composer sendable (owner 2026-10-01):
	// the spoken text is deferred in the run's buffer — Enter must be able
	// to trigger the finish-first send (see onSend), not be gated out by an
	// empty textarea. If nothing was said, the send is a harmless no-op.
	// Steering (2026-10-03): a turn in flight no longer gates the composer —
	// Enter while a turn runs STEERS it (the quiet queue above the composer);
	// a pending question still owns the interaction (the dock replaces the
	// composer, and there is no live turn to steer anyway — questions end
	// turns).
	// Compaction (owner round 14): the RUNNING state — compaction-changed
	// flips it; the send paths, canSend, and the docks gate on it (the
	// server's registry mutex is the structural gate; this is the
	// affordance).
	const [compacting, setCompacting] = useState(initiallyCompacting);
	submissionLive.current.ready = !compacting && reconciliation === "ready";
	// A failed model response (issue #110): Retry keeps the saved input
	// and completed work, without another learner message. Offered from
	// "error" too: a dropped stream leaves the model there, and send()
	// recovers from it. Later compaction requires new input instead.
	const retryable = !pluginReadOnly && !pluginOwnsDock && (status === "ready" || status === "error") && !busy && !compacting && endsInFailedTurn(nativeMessages);
	const retryFailedTurn = () => { if (canStartModelWork()) retryFailedResponse(send, draftRef); };
	const readOnlyNotice = kindUnavailable === null ? null : (
		<p role="status" data-testid="session-kind-unavailable" className="pointer-events-auto rounded-sm border border-border bg-card px-4 py-3 font-ui text-sm text-muted-foreground">
			This session is read-only. {kindUnavailable}
		</p>
	);
	const sendAllowed = kindUnavailable === null && !pluginOwnsDock && reconciliation === "ready" && !pending && !activeProblem && !compacting && !submissionRunner.occupied;
	const pendingTextTarget = textTarget();
	const pendingTextInput = !!pendingTextTarget && !!pluginManager?.hasPendingSubmissionInput(pendingTextTarget);
	const pendingThinkingTarget = thinkingTarget();
	const pendingThinkingInput = !!pendingThinkingTarget && !!pluginManager?.hasPendingSubmissionInput(pendingThinkingTarget);

	/* THE PRACTICE PAUSE (owner round 16; components/practice-pause.ts). */
	const nextReady = nextProblemReady({
		shape,
		idle: !pluginReadOnly && !pending && !pluginOwnsDock && !activeProblem && !compacting && !busy,
		messages: nativeMessages,
	});
	const sendNext = useCallback(() => {
		if (!nextReady || submissionRunner.occupied) return;
		if (openingDraftRef.current === null && composerClipboard.images.length) { void prepareText(undefined, undefined, undefined, composerClipboard.capture); return; }
		if (pendingTextInput) { void prepareText(); return; }
		void send({ type: "next" });
	}, [nextReady, send, submissionRunner, pendingTextInput, composerClipboard]);


	const syncFromServer = useCallback(async () => {
		const record = await readRecord().catch(() => undefined);
		if (!record) return;
		if (Array.isArray(record.turns)) setTurns(record.turns);
		setPricing(record.pricing);
		// The continuation seam (contracts.ts protocol §4): a job result
		// landing in the record leaves the agent owing a continuation — the
		// record ENDS on un-consumed results, the dock owns no question, and
		// nothing runs. The native fold (needsContinuation) is the old SDK
		// lastAssistantMessageIsCompleteWithToolCalls check.
		// Current model truth also guards retained/live failures: canonical
		// sync must never automatically replace a reply that failed to save.
		if (canStartModelWork() && (!pluginSessionKind || !record.turnInFlight)) continueIfOwed(record.messages);
	}, [readRecord, continueIfOwed, canStartModelWork, pluginSessionKind]);

	// Recheck the saved kind after plugin changes or a lost event connection.
	// A restored kind checks the current record, not the mount's old suffix.
	readKindAvailability.current = (checkOwed = false) => {
		if (!pluginSessionKind) return;
		const reads = kindReads.current;
		const ticket = ++reads.issued;
		reads.pending.add(ticket);
		if (checkOwed && !reads.checkOwedFrom) reads.checkOwedFrom = ticket;
		void fetch(`/api/chats/${encodeURIComponent(chatId)}`, { cache: "no-store" })
			.then((res) => (res.ok ? res.json() : null))
			.then((body: { sessionKind?: { available: boolean; shape?: PluginSessionShape; reason?: string } } | null) => {
				const next = body?.sessionKind;
				if (!next || !submissionMounted.current || ticket <= reads.refusedThrough || ticket < reads.applied) return;
				reads.applied = ticket;
				// A failed or superseded read must not consume this check.
				const recheck = reads.checkOwedFrom !== 0 && ticket >= reads.checkOwedFrom;
				if (recheck) reads.checkOwedFrom = 0;
				if (next.shape) setShape(next.shape);
				const restored = updateKindAvailability(next.available ? null : next.reason ?? "The saved session kind is unavailable.");
				if (next.available && (restored || recheck)) void syncFromServer();
			})
			.catch(() => {})
			.finally(() => reads.pending.delete(ticket));
	};
	useServerEvent("plugins-changed", () => readKindAvailability.current());
	useServerResync(() => readKindAvailability.current());

	// The settled terminal's other half (stream-reattach wave): the
	// transport resolved turn-settled — no turn running, the record is
	// current. Drop the fallback busy state and adopt the record (its
	// continuation check fires the owed next turn, exactly as the poll's
	// settle branch always did).
	reattachSettledRef.current = () => {
		setTurnInFlight(false);
		void syncFromServer();
	};

	// ── Append-only record adoption (owner ground rules, 2026-09-15) ──
	// Content delivered into the record server-side — sub-agent
	// artifacts, abort notes — must become visible the
	// moment it persists, mid-turn included: it sits between messages, and
	// nothing about a running turn should hide it. The full snapshot sync
	// mid-stream is forbidden (it breaks the SDK's in-place continuation
	// merge — the stale-snapshot lesson), so adoption here is APPEND-ONLY
	// (the session hook's adoptRecord): insert the record's new ids in their canonical
	// order, never rewrite a local one, keep the in-flight tail last. The
	// full syncFromServer stays the net at idle (reorder, plan blocks, turns).
	const adoptAppendOnly = useCallback(async () => {
		try {
			await readRecord({ adoption: "append" });
		} catch {
			/* transient — the idle full sync is the net */
		}
	}, [readRecord]);

	// Turn-start window: the server inserts claimed steers right after our
	// outgoing message, BEFORE the stream produces anything — so a bounded,
	// self-terminating window of three record fetches (400ms/1s/2s) catches
	// the insert and shows the marker during the turn, then stops. No
	// standing poll — the window exists only for these seconds. (The dock
	// nudges that lived here died at S5: dispatch writes announce jobs-changed
	// from the store, extraction announces activity-changed at setPhase.)
	const turnStartStatusRef = useRef(status);
	// The window must survive the submitted→streaming flip (the stream starts
	// in well under 400ms), so the timers are guarded by this ref — dropped at
	// unmount, left alone otherwise: the window self-terminates after 2s.
	const adoptionWindowOpenRef = useRef(false);
	const turnStartTimerRefs = useRef<ReturnType<typeof setTimeout>[]>([]);
	useEffect(() => {
		const was = turnStartStatusRef.current;
		turnStartStatusRef.current = status;
		if (was === "submitted" || status !== "submitted") return;
		// A turn just started (status flipped ready → submitted): open the
		// bounded adoption window.
		adoptionWindowOpenRef.current = true;
		const timers = [400, 1000, 2000].map((ms) =>
			setTimeout(() => {
				if (adoptionWindowOpenRef.current) {
					void adoptAppendOnly();
				}
			}, ms),
		);
		// Deliberately no cleanup here: this effect re-runs on every status
		// flip, which would cancel the window at submitted→streaming.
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

	const hasPlan = useMemo(() => shape !== "free" && planExists(messages), [messages, shape]);
	const { isOpen: planOpen, isRestored: planRestored, open: openPlan, close: closePlan, docked: planDocked, onDockChange: onPlanDockChange } =
		useSessionPlanOpening(surfaceTarget, hasPlan, !busy && reconciliation === "ready");
	// The coverage ring's refresh chain (extraction-UX redesign): bumped at
	// turn settle — the moment this session's uncovered mass changes.
	const [coverageTick, setCoverageTick] = useState(0);
	// The mermaid focus (chrome-melt wave, 2026-09-19): md-blocks' expand
	// button registers the chart source here; the overlay (and the plan
	// popup) mount INSIDE the session-area div — both are session-scoped, so
	// the drag bar stays sharp and draggable while a focus owns the area.
	const [mermaidFocus, setMermaidFocus] = useState<string | null>(null);
	// Figure focus (2026-10-07): the figure card's fullscreen button — same
	// overlay shell as mermaid, but carrying the raw svg + the card's invert
	// state so the fullscreen view stays faithful to the toggled card.
	const [figureFocus, setFigureFocus] = useState<{ svg: string; inverted: boolean } | { image: SessionImage } | { tikz: TikzFocus } | null>(null);

	// Overlay mirrors for the layered-Esc gate (owner 2026-10-04): the
	// lh:kbd-abort-turn handler reads these at EVENT time — declared here
	// beside their states, consumed below wherever the states live.
	const mermaidFocusRef = useRef(mermaidFocus);
	mermaidFocusRef.current = mermaidFocus;
	// The figure focus rides the mermaid layer in the Esc gate — the same
	// overlay class (session-scoped diagram focus, Esc claimed at the
	// document level by the overlay itself); the window chain must stay out.
	const figureFocusRef = useRef(figureFocus);
	figureFocusRef.current = figureFocus;
	const planOpenRef = useRef(planOpen);
	planOpenRef.current = planOpen;
	const closePlanRef = useRef(closePlan);
	closePlanRef.current = closePlan;
	const setupOpenRef = useRef(setupOpen);
	setupOpenRef.current = setupOpen;
	// The session's live plan (drives the top-bar chip; the marginalia
	// derives its own from the same transcript).
	const planTree = useMemo(() => shape === "free" ? null : latestTree(messages), [messages, shape]);
	const planTeachingSteps = useMemo(() => planOpen ? firstTeachingStepByNode(messages) : null, [planOpen, messages]);
	const planNodeLink = (nodeId: string) => {
		const step = planTeachingSteps?.get(nodeId);
		if (step) return { href: `#${encodeURIComponent(messageAnchorId(step))}`, label: "Go to teaching step" };
	};
	const followPlanNode = (href: string, docked: boolean) => {
		if (!docked) closePlan();
		if (window.location.hash === href) window.dispatchEvent(new HashChangeEvent("hashchange"));
		else window.location.hash = href;
	};

	// ── Session usage (wave-4 stats bar) ──
	// The money channel: the record's turns log and read-time server Pi
	// pricing projection. Seeded once on mount (the page doesn't carry turns),
	// refreshed when the local stream settles (each turn appends to the log
	// server-side), and kept fresh by syncFromServer whenever it already
	// fetches the record. No turns yet → the bar renders "—" everywhere.
	const [turns, setTurns] = useState<TurnUsage[]>([]);
	const [pricing, setPricing] = useState<SessionPricing | undefined>();
	// The per-chat model control state (model-picker writes via PUT; the
	// record is the source of truth, lifted here so the stats bar re-renders).
	// The dock's reserved tail height (DockOverlay reports it; the spacer at
	// the end of the transcript renders it). Lives here because the spacer is
	// inside the scroller while the dock overlays OUTSIDE it — two parents.
	// Approximate the short composer before hydration; the first measure
	// replaces it with the visible block and its fade.
	const [dockReserve, setDockReserve] = useState(112 + DOCK_FADE_PX);
	const [dockExitFloor, setDockExitFloor] = useState(0);
	const transcriptColumnRef = useRef<HTMLDivElement>(null);
	const dockSpacerRef = useRef<HTMLDivElement>(null);
	// A committed gesture couples this spacer to the actual painted dock.
	// Avoid rerendering the entire chat (and racing a browser scroll clamp)
	// for every animation frame. The settled height is still React state.
	const reportDockFrame = useCallback((height: number) => {
		if (dockSpacerRef.current) dockSpacerRef.current.style.height = `${height}px`;
	}, []);
	const reportDockReserve = useCallback((height: number, exitFloor?: number) => {
		reportDockFrame(height);
		setDockReserve(height);
		if (exitFloor !== undefined) setDockExitFloor(floor => Math.max(floor, exitFloor));
	}, [reportDockFrame]);
	const reclaimDockExit = (!localStream && !turnInFlight) || status === "error";
	// Release without moving the viewport as soon as growth, scrolling, or
	// a resize makes it safe. At settle, only a learner actually at the
	// bottom should move with the remainder of an undersized reply's floor.
	useIsoLayoutEffect(() => {
		const column = transcriptColumnRef.current;
		const content = column?.parentElement;
		if (!dockExitFloor || !transcriptElement || !column || !content) return;
		const clearFloor = () => setDockExitFloor(0);
		let animation: Animation | undefined;
		const cancelReclaim = () => {
			if (!animation) return;
			animation.onfinish = null;
			animation.cancel();
			animation = undefined;
		};
		const bottomTolerance = 2; // The library targets scrollHeight - clientHeight - 1.
		const updateFloor = () => {
			const { scrollTop, scrollHeight, clientHeight } = transcriptElement;
			const viewportEnd = Math.ceil(scrollTop + clientHeight);
			const naturalHeight = column.getBoundingClientRect().height + dockReserve;
			// Use physical distance, not stick-to-bottom's near-bottom zone.
			const reading = reclaimDockExit && scrollHeight - viewportEnd > bottomTolerance;
			if (reading) {
				cancelReclaim();
				// The library can reattach on a shrink near the bottom. Keep it
				// from following our own floor adjustment over the reader's input.
				scrollContextRef.current?.stopScroll();
			}
			if (scrollTop <= 0 || naturalHeight >= viewportEnd) { clearFloor(); return; }
			if (!reclaimDockExit) return;
			if (reading) {
				// Leave a few pixels beyond the reader so trimming the floor
				// can't masquerade as the learner returning to the bottom.
				const retainedFloor = viewportEnd + bottomTolerance + 1;
				if (retainedFloor < dockExitFloor) setDockExitFloor(retainedFloor);
				return;
			}
			if (animation) return;
			if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { clearFloor(); return; }
			animation = content.animate([
				{ minHeight: `${dockExitFloor}px` },
				{ minHeight: `${Math.max(clientHeight, naturalHeight)}px` },
			], { duration: 120, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", fill: "forwards" });
			animation.onfinish = clearFloor;
		};
		const observer = new ResizeObserver(updateFloor);
		observer.observe(column);
		observer.observe(transcriptElement);
		if (reclaimDockExit) observer.observe(content);
		transcriptElement.addEventListener("scroll", updateFloor, { passive: true });
		updateFloor();
		return () => {
			observer.disconnect();
			transcriptElement.removeEventListener("scroll", updateFloor);
			cancelReclaim();
		};
	}, [dockExitFloor, dockReserve, reclaimDockExit, transcriptElement]);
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
			// transient blip: stats stay on the last known figures
		} finally {
			if (statsRequest.current === request) statsRequest.current = null;
		}
	}, [readStats]);
	useEffect(() => {
		void syncTurns();
		return () => statsRequest.current?.abort();
	}, [syncTurns]);
	// After the learner's own turn ends the log has a fresh entry — and the
	// Post-turn settle (the SLIMMED watch — push-architecture S3,
	// 2026-10-02): our own stream just ended. Two instant LOCAL actions
	// only — the turns-only refetch lands the log entry while the server's
	// persist/endTurn lags by milliseconds, and the coverage ring re-reads
	// (this turn's messages just joined the uncovered mass). The ADOPTION
	// LOOP and the HANDOFF WATCH that lived here are RETIRED: a
	// server-initiated turn (the probe→teach handoff, a job wake, another
	// tab) is now ANNOUNCED on the events channel — the turn-started
	// subscription (below the jobs poll) attaches to it live. No polling
	// window can expire; the freeze class is gone.
	const prevStatusRef = useRef(status);
	useEffect(() => {
		const transitioned = prevStatusRef.current !== "ready" && status === "ready";
		// Every path (the old early-return skipped this on the transition
		// branch — the re-fire-on-dep-churn wart, fixed S3).
		prevStatusRef.current = status;
		if (!transitioned) return;
		// immediate: turns-only refetch — the stats bar updates even while
		// the server's persist/endTurn lags the client by milliseconds
		void syncTurns();
		// The coverage ring re-reads at turn settle too (extraction-UX
		// redesign, 2026-09-24); the ring's own running-poll handles runs.
		setCoverageTick((t) => t + 1);
		// CANONIZATION (fix B, the duplicate-previous-message bug, 2026-10-02):
		// turn-settled for OUR OWN turn arrives while the stream is still open
		// (endTurn emits from onFinish before the response terminates, so the
		// SSE frame reliably beats [DONE]) — the handler below cannot sync
		// there, it flags instead, and THIS flip consumes the flag: the record
		// reflects durable truth (a failed settlement retains its notice,
		// not its unsaved reply), so replacing the view absorbs the tail's
		// streamed c_-id copies into base under their server ids. Without
		// this the tail kept those copies forever and the next send's
		// steer-adoption window rendered them a second time. The wake handoff
		// cannot be missed by this sync: the wake fires only after the idle
		// gates + grace (≥750ms past this flip), so its turn-started event
		// lands at an idle, already-canonical view and attaches normally.
		if (settleAnnouncedRef.current) {
			settleAnnouncedRef.current = false;
			void syncFromServer();
		}
		// (The extraction-discovery nudges that lived here died at S5: the
		// pipeline announces every phase on the events channel.)
	}, [status, syncTurns, syncFromServer]);

	// A stream that died MID-FLIGHT (network): the runner decoupled the turn
	// from its view, so the server turn runs ON behind the error banner —
	// re-enter the in-flight watch (the 1500ms fallback poll adopts at
	// settle) instead of leaving the session blind until the next send's
	// 409 merge-retry heals it. One record check per error transition.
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
				/* transient — the banner stands; the next send's merge-retry heals */
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [status, readRecord, syncFromServer]);

	// ── Central job observability (contracts.ts "THE ASYNC PROTOCOL" §4) ──
	// ONE fetch of /api/jobs drives every job surface (transcript dispatch
	// cards, the sub-agents panel) and re-syncs the transcript exactly once
	// when a job settles. PUSH (architecture S4, 2026-10-02): the store
	// announces every job write on the events channel; the interval poll and
	// its pollMs/jobPartCount gating are RETIRED. The view fetches once on
	// mount, once per jobs-changed announcement (trailing-debounced — a
	// sub-agent run writes activity-line bursts; 250ms coalesces them at or
	// below the old 1s poll cadence), and once on channel resync.
	//
	// A settle no longer implies the record is complete: CONTINUATION
	// COALESCING flips the job done at claim time — while the learner's own
	// answer turn is still streaming (and a settle can race a second job's
	// wake turn). Syncing mid-turn would swap in a stale snapshot
	// mid-stream, which breaks the SDK's in-place continuation merge
	// (duplicate message ids). So: a settle during a busy turn defers the
	// sync; the next idle fetch adopts the finished record.
	const [jobs, setJobs] = useState<DispatchJobStatus[]>(() => initialJobs ?? []);
	const dispatchReturns = useMemo(() => savedDispatchReturns(canonicalMessages), [canonicalMessages]);
	const localStreamRef = useRef(false);
	localStreamRef.current = localStream;
	const jobStatusRef = useRef<Map<string, string>>(new Map());
	// A settle seen during a busy turn — the sync is owed, not dropped.
	const pendingSyncRef = useRef(false);
	// (The dispatch nudge effect that lived here — refreshActivity per new
	// dispatch tool part — died at S5: the store announces jobs-changed at
	// the dispatch write; the dock subscribes.)
	// First-fetch guard (the old first-tick guard): the initial read adopts
	// existing history (jobs recorded before mount) without nudging — a
	// nudge is only owed for a running job the feed hasn't seen THIS session.
	const firstFetchRef = useRef(true);
	// The trailing debounce for jobs-changed announcements (one timer), and
	// the ref the timer fires through (a stale closure must never fetch an
	// old chatId).
	const fetchDebounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const fetchJobsRef = useRef<() => void>(() => {});
	const fetchJobs = useCallback(async () => {
		try {
			const res = await fetch(`/api/jobs?chatId=${encodeURIComponent(chatId)}`);
			if (!res.ok) return;
			const data = (await res.json()) as { jobs?: DispatchJobStatus[]; turnInFlight?: boolean };
			const list = data.jobs ?? [];
			for (const j of list) {
				const prev = jobStatusRef.current.get(j.id);
				if (prev === "running" && j.status !== "running") {
					// A settle — the blob leaves the dock via the store's jobs-changed
					// announce at this very write (S5); this handler owns the RECORD.
					// The record is only guaranteed complete when no turn is in
					// flight — locally or server-side (a coalesced settle fires
					// mid-turn by design), so the FULL sync waits for idle.
					// Ground rule (2026-09-15): delivered content shows
					// immediately anyway — adopt append-only NOW; the idle
					// sync still settles the record properly.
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
			// (Wake-turn adoption that lived here — the turnInFlight attach
			// line — died at S3: turn-started on the events channel owns
			// discovery now. turnInFlight is STILL READ above: the settle
			// logic's idle check needs it.)
		} catch {
			/* transient fetch failure — the next jobs-changed announcement re-fetches */
		}
	}, [chatId, syncFromServer, adoptAppendOnly]);
	fetchJobsRef.current = () => void fetchJobs();
	// Mount + chat switch: the IMMEDIATE (non-debounced) initial read. The
	// firstFetch guard resets with the old rule — true only when this
	// session has never seen a job (a chat switch keeps the map: job ids
	// are unique per chat, and a newly-seen running job may still nudge).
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

	// ── Server-initiated turn discovery (push-architecture S3, 2026-10-02) ──
	// Every turn THIS chat runs is announced on the events channel — the
	// probe→teach handoff, a job wake, another tab's send, the
	// missed-on-mount case. This replaces the retired watch loop and the
	// 1500ms fallback record poll: discovery is no longer a polling window
	// that can expire. Handlers read REFS, not closure state — events fire
	// between renders, and a ref holds the live value at event time.
	const statusRef = useRef(status);
	statusRef.current = status;
	/** Fix B (2026-10-02): turn-settled arrived for OUR OWN turn — the
	 * record is durable (endTurn fires only after persistTurn); the ready
	 * flip consumes this flag to canonize the view onto the record. See the
	 * settle effect and the turn-settled handler below. */
	const settleAnnouncedRef = useRef(false);
	useServerEvent("turn-started", (p) => {
		// Known non-issue: beginTurn emits before registerTurn in the same
		// synchronous request flow; a GET /stream inside that sub-ms window
		// gets a settled response — unwinnable by a network round-trip,
		// self-healing via the eventual turn-settled. Do not engineer around.
		if (p.chatId !== chatId) return;
		if (localStreamRef.current) return; // our OWN turn — the 409-race guard
		if (turnInFlightRef.current) return; // already attached
		attachToRunningTurn();
	});
	useServerEvent("turn-settled", (p) => {
		if (p.chatId !== chatId) return;
		if (localStreamRef.current) {
			// Our own [DONE] path owns the BUSY settle — but not a no-op (fix B,
			// 2026-10-02): the event is the record-durable guarantee (endTurn
			// fires only after persistTurn), and it reliably beats [DONE] here
			// (endTurn emits from onFinish before the response terminates). Flag
			// it; the ready flip consumes the flag and canonizes the view onto
			// the record. (If [DONE] somehow won this race instead, this branch
			// didn't run and the fully-idle branch below already synced.)
			settleAnnouncedRef.current = true;
			return;
		}
		if (turnInFlightRef.current) {
			// The attached stream's terminal frame owns the normal settle —
			// syncing HERE would swap a stale snapshot mid-stream (the
			// continuation-coalescing law, see the jobs poll above). Only
			// the error case heals: the attached stream died, and the settle
			// says persistTurn has made the record durable truth.
			if (statusRef.current === "error") {
				setTurnInFlight(false);
				clearError();
				void syncFromServer();
			}
			return;
		}
		// Fully idle — a turn we never saw (every window missed): adopt now.
		void syncFromServer();
	});
	useServerEvent("compaction-changed", (p) => {
		// The settle-kick's background summary: while it runs, sends gate
		// (the next turn's server-side ensureCompacted awaits it anyway —
		// this only keeps the affordance honest). On finish, record-changed
		// (emitted by the compaction write itself) carries the marker in.
		if (p.chatId !== chatId) return;
		setCompacting(p.running);
	});
	useServerEvent("record-changed", (p) => {
		// The silent dismissal write (A2, 2026-10-03): no turn ever ran, so
		// only the record moved. Other tabs and post-error windows adopt;
		// our OWN dismissal already rendered its optimistic append — syncing
		// here too is harmless (the adoption law swaps local ids for the
		// server's). Busy states ignore it: a running turn owns the view,
		// and the write is 409-guarded against exactly that anyway.
		if (p.chatId !== chatId) return;
		if (localStreamRef.current || turnInFlightRef.current) return;
		void syncFromServer();
	});

	const onSend = () => {
		if (!isShownOnPage(sessionFindScopeRef.current, controller) || submissionRunner.occupied) return;
		if (openingDraftRef.current !== null) {
			deliverOpeningPrompt(textRef.current.trim(), { captureNative: true, imageDraft: composerImageDraft, captureImages: composerClipboard.capture });
			return;
		}
		void prepareText(undefined, undefined, undefined, composerClipboard.capture);
	};

	/* STEER VS SEND (owner arc 2026-10-03): a send while a turn runs steers
	 * it — the quiet queue + the live agent's steering rail; the turn's own
	 * stream lands the card when pi drains it. The branch is BUSY, not
	 * turnInFlight: the own-stream case CLEARS turnInFlight (the local
	 * dedup, chat.tsx ~370), so branching there swallowed Enter entirely
	 * during our own turn (owner live report, fixed same day). busy covers
	 * own stream AND foreign/wake turns — both have a live agent by the
	 * time the send's POST resolved, so the steer lands. Idle takes the
	 * plain send; a raced settle 409s and falls back to exactly that. */

	const expectedViewOccurrence = pendingPlugin?.occurrence ?? unreadablePlugin?.occurrence
		?? (pending ? { messageId: pending.messageId, contentIndex: pending.contentIndex, toolCallId: pending.toolCallId, toolName: pending.tool } : undefined) ?? activeProblemOccurrence;
	const actionContext = () => surfaceTarget ? createPluginSessionActionContext({ placement: "top-bar", surface: "session", sessionId: chatId, kind: shape, sessionKindId: kind, surfaceTarget }, () => {
		if (!submissionMounted.current || submissionLive.current.surfaceTarget !== surfaceTarget) throw new Error("This session view is no longer active.");
		return {
			sessionId: chatId, kind: shape, sessionKindId: kind, title: titleText,
			messages: nativeMessages, transcript: messages, status, reconciliation, busy, compacting,
			phase: shape === "teaching" ? phases.at(-1) ?? "probe" : shape, contextTokens,
			queuedSteers: visibleQueuedSteers(steerQueue, nativeMessages), composer: { text: textRef.current },
			input: readViewInput(expectedViewOccurrence ?? undefined, !!unreadablePlugin, inputViewReader.current, () => textTarget()!),
		};
	}) : undefined;
	const captureActionContext = () => {
		if (!submissionMounted.current || !surfaceTarget || !findSurfaceBoundary(surfaceTarget)) return;
		const captured = actionContext();
		if (captured) void captured.view; // Detach once at invocation, not after plugin awaits.
		return captured;
	};

	panelContextReader.current = captureActionContext;
	usePluginShortcutPage(`/chat/${encodeURIComponent(chatId)}`, captureActionContext);

	const canonicalSourceIds = useMemo(() => new Set(canonicalMessages.map(message => message.id)), [canonicalMessages]);
	const transcriptIds = useMemo(() => transcriptEntryIdentity(canonicalMessages), [canonicalMessages]);
	const structurePanel = useSessionStructurePanel(shape === "teaching" ? surfaceTarget : undefined);
	const structureButtonRef = useRef<HTMLButtonElement>(null);
	const openStructure = structurePanel.open;
	useEffect(() => {
		const shortcut = kbdEventForChat("open-session-structure");
		const onShortcut = (event: Event) => {
			const opener = structureButtonRef.current;
			if (opener && !opener.disabled && isShownOnPage(opener, controller) && openStructure(opener, true)) event.preventDefault();
		};
		window.addEventListener(shortcut, onShortcut);
		return () => window.removeEventListener(shortcut, onShortcut);
	}, [controller, openStructure]);
	const [structureFilters, setStructureFilters] = useSessionStructureFilters(chatId);
	const structureOpen = structurePanel.root !== null;
	const overviewId = useCallback((source: LhViewMessage | LhViewPart) => structureOpen ? transcriptIds.entry(source, "overview") : undefined, [structureOpen, transcriptIds]);
	const followStructure = useCallback((destination: OverviewDestination) => {
		const context = scrollContextRef.current;
		const transcript = context?.scrollRef.current;
		if (!context || !transcript) return;
		let target = resolveOverviewTarget(transcript, destination);
		if (!target && (renderFrom > 0 || gap)) {
			// The outline covers the full session. Mount its exact occurrence
			// before jumping, without expanding unrelated earlier rows.
			let unit = -1;
			for (const [index, row] of messages.entries()) {
				const part = row.parts.findIndex(p => overviewId(p) === destination.id);
				if (part < 0 && overviewId(row) !== destination.id) continue;
				unit = unitForPart(layout, index, Math.max(0, part));
				break;
			}
			if (unit < 0) return;
			cancelPendingAnchor();
			flushSync(() => revealMessage(unit));
			target = resolveOverviewTarget(transcript, destination);
		}
		if (target) jumpToSessionTarget(target, transcript, context, ignoreScrollEventAt);
	}, [messages, layout, overviewId, renderFrom, gap, cancelPendingAnchor, revealMessage, ignoreScrollEventAt]);
	const transcriptPluginActions = useMemo((): TranscriptPluginActionScope | undefined => {
		if (!pluginManager || !surfaceTarget) return;
		const actions = pluginSnapshot.plugins.flatMap(plugin => plugin.phase === "active" && plugin.info.enabled
			? (plugin.transcriptEntryActions ?? []).map(registration => ({ registration, fallbackIcon: plugin.info.manifest?.icon })) : []);
		actions.sort((a, b) => a.registration.key < b.registration.key ? -1 : a.registration.key > b.registration.key ? 1 : 0);
		return actions.length ? { manager: pluginManager, surfaceTarget, sessionId: chatId, actions } : undefined;
	}, [pluginManager, surfaceTarget, chatId, pluginSnapshot.plugins]);
	const describeEntry = (source: LhViewMessage | LhViewPart, kind: PluginTranscriptEntry["kind"], facet: string,
		streaming = false, author?: PluginTranscriptEntry["author"]): TranscriptEntryDescriptor | undefined => {
		const id = transcriptPluginActions && transcriptIds.entry(source, facet);
		return id ? { id, kind, streaming, author } : undefined;
	};

	const renderAssistantPart = (part: LhViewPart, key: TranscriptEntry["key"]): TranscriptEntry[] => {
		const streaming = part.state === "input-streaming" || (part.id !== undefined && part.id === activeMarkdownPartId);
		const entry = (node: ReactNode, kind: TranscriptEntryKind, actionKind?: PluginTranscriptEntry["kind"], before?: TranscriptEntry | null): TranscriptEntry[] => {
			const item = { key, kind, node, rail: actionKind !== undefined, descriptor: actionKind
				? describeEntry(part, actionKind, "part", streaming, actionKind === "message" ? "tutor" : undefined) : undefined,
				overviewId: kind === "prose" || actionKind === "question" ? overviewId(part) : undefined };
			return before ? [{ ...before, rail: true, descriptor: describeEntry(part, "thinking", "reading", false, "learner") }, item] : [item];
		};
		const questionAnchor = (): TranscriptEntry[] => {
			const id = part.state === "input-available" ? overviewId(part) : undefined;
			// Pending questions live in the dock; their original place in the
			// transcript is still a destination, without adding spacing or UI.
			return id ? [{ key: `question-anchor:${key}`, kind: "anchor", node: <span data-session-overview-entry={id} data-transcript-anchor="" /> }] : [];
		};
		if (part.pluginConclusion) return entry(<PluginPracticeConclusion statement={part.pluginConclusion.statement} data={selectedPracticeHistory?.accepted.find(candidate => candidate.resultMessageIndex === part.pluginConclusion?.resultMessageIndex)} chatId={chatId} />, "block", "problem");
		if (part.type === "data-selected-practice-dismissed") return entry(<div className="px-1 text-sm text-muted-foreground/70">{part.text}</div>, "block", "problem");
		if (part.type === "tool-selected-practice-unavailable") return part.state === "input-streaming" ? [] : entry(<p role="status" className="px-1 text-sm text-muted-foreground">Practice action unavailable</p>, "block");
		if (part.pluginProblem || part.selectedProblem) return entry(<ProblemCard part={{ ...part, state: part.state ?? "input-available", toolCallId: part.toolCallId ?? "" }} />, "block", "problem");
		if (part.pluginQuestion) {
			const shownInDock = part.pluginQuestion.status === "posed" && part.pluginQuestion.snapshot.questionId === pendingPlugin?.questionId;
			const presentation = pluginQuestionTranscript(part, shownInDock);
			if (presentation.kind === "hidden") return questionAnchor();
			const kind = presentation.kind === "status" && !presentation.unavailable ? "transient" : "block";
			const reading = presentation.kind === "answered"
				? readingThinkingEntry(key, presentation.answer.readingThinking, presentation.answer.images?.readingThinking) : null;
			const rendered = entry(<PluginQuestionPart part={part} chatId={chatId} shownInDock={shownInDock} />, kind, kind === "transient" ? undefined : "question", reading);
			return kind === "transient" ? [...questionAnchor(), ...rendered] : rendered;
		}
		if (part.state === "output-error" && part.type.startsWith("tool-") && part.errorText !== "Operation aborted") {
			return entry(<TranscriptNote align="center" testId="tool-retry">Retrying…</TranscriptNote>, "work", "notice");
		}
		switch (part.type) {
			case "text": {
				const sourceId = textPartMessageId(part.id);
				const jumpId = sourceTextJumpId(part, sourceTextParts);
				const blank = !part.text?.trim();
				return entry(
					<div id={jumpId ? messageAnchorId(jumpId) : undefined} data-source-message-id={sourceId ?? undefined} className="lh-source-passage" data-transcript-anchor={blank ? "" : undefined}
						data-transcript-entry-text={blank ? undefined : ""}>
						{!blank && <MessageResponse streaming={streaming}>{part.text}</MessageResponse>}
					</div>, blank ? "anchor" : "prose", blank ? undefined : "message",
				);
			}
			case "data-plan-block":
				// A frozen snapshot — rendered as carried, never re-derived.
				return entry(<PlanBlock data={part.data as PlanBlockData} onOpen={openPlan} />, "block", "plan");
			case "tool-quiz":
			case "tool-probe":
			case "tool-ask_user_question":
			case "tool-explain":
			case "tool-recall": {
				const malformed = !busy && malformedQuestions.find(call => call.messageId === part.sourceMessageId && call.contentIndex === part.sourceContentIndex && call.toolCallId === part.toolCallId);
				if (malformed) return entry(<MalformedQuestion disabled={pluginReadOnly || !!pending || compacting}
					reason={pluginReadOnly ? kindUnavailable : pending ? "Answer or discard the remaining question first." : undefined}
					onRetry={() => {
						if (!canStartModelWork()) return;
						draftRef.current = null;
						void send({ type: "retry-question", messageId: malformed.messageId, contentIndex: malformed.contentIndex, toolCallId: malformed.toolCallId });
					}} />, "block", "question");
				// Pending/streaming questions live in the dock.
				if (part.state !== "output-available") return questionAnchor();
				const answer = part.output as QuestionAnswerData;
				// Native records omit a blank channel; plugin records distinguish
				// a defined empty channel from an absent one.
				const reading = answer.dismissed ? null : readingThinkingEntry(key, answer.readingThinking || undefined, answer.images?.readingThinking);
				return entry(<AnsweredCard answer={answer} input={part.input} toolCallId={part.toolCallId} toolName={part.type.slice(5)} />, "block", "question", reading);
			}
			default: {
				const tool = part.type.startsWith("tool-") ? transcriptToolPresentation(part) : undefined;
				return tool?.visibility ? entry(<ToolPartRenderer part={part} />, tool.visibility, tool.entryKind) : [];
			}
		}
	};

	const renderAssistantEntries = (m: LhViewMessage, teach: number | null, liveTail: boolean, groupKey: string, start: number, end: number): TranscriptEntry[] => {
		const side = sideEntries.get(m.id);
		const entries: TranscriptEntry[] = [];
		const teachingCut = (source: LhViewMessage | LhViewPart): TranscriptEntry => ({ key: "teach", kind: "cut", node: <PhaseDivider phase="teach" />,
			rail: true, descriptor: describeEntry(source, "notice", "teaching") });
		if (teach === -1 && start === 0) entries.push(teachingCut(m));
		let thoughts: { key: TranscriptEntry["key"]; stepKey?: TranscriptEntry["key"]; text: string; streaming: boolean; part: LhViewPart }[] = [];
		let anchors: TranscriptEntry[] = [];
		let sourceId: string | undefined;
		let sourceStepKey: TranscriptEntry["key"] | undefined;
		let thoughtFromThisTurn = false;
		const flushThinking = (atTail = false) => {
			const first = thoughts[0];
			if (!first) return;
			const segments = thoughts.filter(({ text }) => text.trim());
			// Hold the working cue between adjacent live steps, not over old
			// history. Only the arriving segment uses streaming Markdown.
			const working = thoughts.some(({ streaming }) => streaming) || (atTail && liveTail && thoughtFromThisTurn);
			if (segments.length || working) entries.push({
				// The empty live cue and the first real token share a disclosure
				// for this step, even though only the real part has plugin provenance.
				key: `thought:${first.stepKey ?? first.key}`, kind: "work", provisional: !segments.length, rail: true,
				descriptor: segments[0] && describeEntry(segments[0].part, "thinking", "reasoning", working, "tutor"),
				node: <Reasoning isStreaming={working}>
					<ReasoningTrigger onPinnedCollapse={returnToThinkingStart} />
					<ReasoningContent>{segments}</ReasoningContent>
				</Reasoning>,
			});
			entries.push(...anchors);
			thoughts = [];
			anchors = [];
			thoughtFromThisTurn = false;
		};
		const add = (entry: TranscriptEntry) => {
			if (entry.kind === "anchor" && thoughts.length) anchors.push(entry);
			else {
				flushThinking();
				entries.push(entry);
			}
		};

		let segmentStart = 0;
		const attachSide = (segment: string) => {
			const visible = entries.slice(segmentStart);
			const host = visible.findLast(entry => entry.kind === "prose") ?? visible.findLast(entry => entry.kind === "block");
			if (host) host.actions = renderSideAction(segment);
			// A pending question may have no prose or card in the transcript.
			// Keep its action at its own anchor, not on the previous segment.
			else {
				const id = `${dockActionPrefix}-dock-action-${encodeURIComponent(JSON.stringify([groupKey, segment]))}`;
				entries.push({ key: `side:${segment}`, kind: "attached", dockOnlyAction: {
					id, open: (element) => openSideThread({ sourceMessageId: segment, anchor: { kind: "element", element } }),
				}, node: <div className="relative" data-transcript-anchor="">
					<TranscriptEntryActions atAnchor>{renderSideAction(segment, id)}</TranscriptEntryActions>
				</div> });
			}
			segmentStart = entries.length;
		};

		for (let pi = start; pi < end; pi++) {
			const part = m.parts[pi]!;
			if (part.type === "step-start") {
				sourceId = part.sourceMessageId;
				sourceStepKey = transcriptIds.part(part) ?? pi;
				// Structural anchors do not split a reasoning run. The side
				// control and Teaching cut keep their native segment positions.
				const segment = pi === start && start > 0 ? undefined : side?.get(pi);
				if (segment || teach === pi) flushThinking();
				if (sourceId && !sourceTextParts.has(sourceId)) add({ key: `anchor:${sourceStepKey}`, kind: "anchor", node: <span id={messageAnchorId(sourceId)} data-transcript-anchor="" /> });
				if (segment) attachSide(segment);
				if (teach === pi) add(teachingCut(part));
				continue;
			}
			if (part.type === "reasoning") {
				// A jump to a later step inside a collapsed run lands at its
				// disclosure, not at an invisible target inside the content.
				entries.push(...anchors);
				anchors = [];
				thoughts.push({ key: transcriptIds.part(part) ?? part.id ?? pi, stepKey: sourceStepKey, part, text: part.text ?? "", streaming: part.id !== undefined && part.id === activeMarkdownPartId });
				thoughtFromThisTurn ||= sourceId !== undefined && !canonicalSourceIds.has(sourceId);
				continue;
			}
			for (const entry of renderAssistantPart(part, transcriptIds.part(part) ?? part.id ?? pi)) add(entry);
		}
		flushThinking(true);
		const tailSegment = side?.get(end);
		if (tailSegment) attachSide(tailSegment);
		return entries;
	};

	const renderTranscriptMessage = (m: LhViewMessage, index: number | undefined, unit?: number, teach: number | null = null): TranscriptGroup => {
		const mi = index ?? -1;
		const groupKey = transcriptIds.group(m, mi);
		const bounds = unit === undefined ? undefined : layout.units[unit];
		const start = bounds?.start ?? 0, end = bounds?.end ?? m.parts.length;
		const key = start ? `step:${JSON.stringify([groupKey, transcriptIds.part(m.parts[start]!) ?? start])}` : groupKey;
		const older = mi < newestTurnFrom ? "" : undefined;
		if (m.role !== "user") {
			// Teaching first begins at the node-tagged quiz's provider step,
			// not above the earlier PlanBlock if both are in the same group.
			return {
				key, actionRail: m.role === "assistant", entries: renderAssistantEntries(m, teach, status === "streaming" && mi === messages.length - 1 && end === m.parts.length, groupKey, start, end),
				wrap: (nodes, visible) => <Message from="assistant" className="lh-transcript-flow lh-transcript-assistant" data-transcript-row={visible ? "" : undefined}
					data-older-transcript-row={visible ? older : undefined} data-transcript-anchor={visible ? undefined : ""}>
					{/* Clip, not hidden: a hidden row is a scroll container and would pin an open Thinking toggle in place. */}
					<MessageContent className={`lh-transcript-flow w-full ${visible ? "overflow-clip" : "overflow-visible"}`} data-transcript-anchor={visible ? undefined : ""}>{nodes}</MessageContent>
				</Message>,
			};
		}
		const single = (kind: TranscriptEntryKind, node: ReactNode, actionKind: PluginTranscriptEntry["kind"], author?: PluginTranscriptEntry["author"]): TranscriptGroup => ({
			key, entries: [{ key, kind, node, rail: true, descriptor: index === undefined ? undefined : describeEntry(m, actionKind, "row", false, author),
				overviewId: kind === "learner" || actionKind === "artifact" ? overviewId(m) : undefined }],
		});
		if (isSubagentSteer(m)) {
			const presentation = describeSubagentSteer(m);
			return single(presentation.kind,
				<SubagentSteerCard message={m} presentation={presentation} pageTarget={surfaceTarget} demoSourcePending={index === undefined}
					restoreDemo={restoredDemos.has(m.id)} onDemoOpen={reportDemoOpen} />, presentation.data ? "artifact" : "notice");
		}
		if (shape !== "free" && m.parts.some(part => part.type === "data-probe-handoff")) return single("cut", <PhaseDivider phase="plan" />, "notice");
		// User-role system markers are not learner prose or empty bubbles.
		if (m.parts.length && m.parts.every(part => part.type.startsWith("data-"))) {
			return { key, entries: m.parts.flatMap((part, pi): TranscriptEntry[] => {
				let node: ReactNode;
				let flowKind: TranscriptEntryKind = "block";
				let actionKind: PluginTranscriptEntry["kind"];
				let author: PluginTranscriptEntry["author"];
				switch (part.type) {
					case "data-graph-context": node = <GraphContextCard data={part.data as GraphContextData} />; actionKind = "other"; break;
					case "data-compaction":
						node = <CompactionMomentDivider data={part.data as CompactionDividerData} />; flowKind = "work"; actionKind = "notice"; break;
					case "data-compaction-cut":
						node = <CompactionCutDivider data={part.data as CompactionDividerData} />; flowKind = "cut"; actionKind = "notice"; break;
					case "data-selected-plugin-problem-submission": {
						const source = transcriptViewSource(part);
						const occurrence = source?.message.lhPracticeAttempt;
						const attempt = source && selectedPracticeHistory?.admittedAttempts.get(source.messageIndex);
						const exact = attempt && occurrence && attempt.messageId === source?.message.id && samePluginQuestionOccurrence(attempt.pose.occurrence, occurrence) ? attempt : undefined;
						node = <PluginProblemSubmitted data={exact?.data} snapshot={exact?.pose.snapshot ?? null} chatId={chatId} />;
						actionKind = "problem"; author = "learner"; break;
					}
					case "data-plugin-problem-submission": {
						const submitted = readPluginProblemSubmission(part.data);
						node = <PluginProblemSubmitted data={part.data} snapshot={submitted ? pluginProblemById(nativeMessages, submitted.problemId) : null} chatId={chatId} />;
						actionKind = "problem"; author = "learner"; break;
					}
					case "data-practice-thinking": node = <ThinkingCard data={part.data as PracticeThinkingData} />; actionKind = "thinking"; author = "learner"; break;
					case "data-practice-next": node = <div data-testid="practice-next-line" className="flex items-center justify-center gap-1.5 font-ui text-xs font-medium uppercase tracking-wide text-muted-foreground">
						<ArrowRightIcon className="size-3" /> Next problem
					</div>; actionKind = "notice"; break;
					default: return [];
				}
				return [{ key: pi, kind: flowKind, node, rail: true, descriptor: describeEntry(m, actionKind, part.id ?? part.type, false, author) }];
			}) };
		}
		// Preserve the learner's rail and literal text, not tutor Markdown.
		const learnerText = m.parts.filter(part => part.type === "text").map(part => part.text).join("\n");
		const learnerImages = m.parts.filter(part => part.type === "image");
		const learner = single("learner", <div data-testid="user-message" data-learner-passage="" data-transcript-row="" data-older-transcript-row={older}
			className={cn(transcriptLearnerSurfaceClass, "w-full py-1 pl-[14px] pr-4 font-ui text-xs")}>
			<div className="font-medium uppercase tracking-wide text-muted-foreground">You</div>
			<div className="lh-prose whitespace-pre-wrap text-foreground" data-transcript-entry-text="">
				<PathText text={learnerText} />
			</div>
			<SubmittedImages images={learnerImages.map(part => ({ type: "image" as const, data: part.data as string, mimeType: part.mimeType as string }))} />
		</div>, "message", "learner");
		if (!learnerText.trim() && !learnerImages.length) learner.entries[0]!.descriptor = undefined;
		return learner;
	};

	const groups: TranscriptGroup[] = [];
	let startMarker = false, gapMarker = false, gapButton = false;
	for (const row of visibleRows) {
		const { message, index } = row;
		if (index === undefined) { groups.push(renderTranscriptMessage(message, index)); continue; }
		const keep = retainDemoRow(row, restoredDemos);
		const end = layout.offsets[index + 1]!;
		const teach = transcriptTeachingCut(message, index, phases);
		for (let unit = keep ? layout.offsets[index]! : Math.max(renderFrom, layout.offsets[index]!); unit < end; unit++) {
			if (renderFrom > 0 && unit >= renderFrom && !startMarker) {
				startMarker = true;
				// An older live demo may appear before the contiguous window.
				groups.push({ key: "history:window-start", entries: [{ key: "start", kind: "anchor", node:
					<span ref={historyStart} aria-hidden="true" className="h-0" data-transcript-anchor="" /> }] });
			}
			if (gap && unit >= gap.start && !gapMarker) {
				gapMarker = true;
				// A running demo may sit between the insertion point and the button.
				groups.push({ key: "history:gap-start", entries: [{ key: "start", kind: "anchor", node:
					<span ref={historyGapStart} aria-hidden="true" className="h-0" data-transcript-anchor="" /> }] });
			}
			if (gap && unit >= gap.start && unit < gap.end && !keep) continue;
			if (gap && unit >= gap.end && !gapButton) {
				gapButton = true;
				groups.push({ key: "history:following", entries: [{ key: "load", kind: "cut", node:
					<button ref={loadFollowingButton} type="button" onClick={loadFollowingFromButton} onFocus={rememberLoadFocus} data-history-load="" data-session-find-exclude="" className="self-center rounded-sm px-2 py-1 font-ui text-xs text-muted-foreground hover:text-foreground focus-visible:outline-primary">
						Load following messages
					</button> }] });
			}
			groups.push({ ...renderTranscriptMessage(message, index, unit, teach), historyUnit: unit });
		}
	}

	const transcriptTail: TranscriptEntry[] = [];
	if (totalCount === 0 && !busy) transcriptTail.push({ key: "empty", kind: "block", node: <ConversationEmptyState
		title="New session" description="The teacher will open by probing what you already know." /> });
	// These cues use the spacing of reasoning but may disappear without
	// leaving a row, so neither can commit a rule.
	if (compacting) transcriptTail.push({ key: "compacting", kind: "work", provisional: true, node: <TranscriptWorkingNote label="Compacting context" /> });
	if (status === "submitted" || turnInFlight) transcriptTail.push({ key: "working", kind: "work", provisional: true, node: <PendingTurnIndicator evaluating={evaluating} /> });
	if (openingError) transcriptTail.push({ key: "opening-error", kind: "block", node: <p role="alert" className="text-sm text-destructive">{openingError}</p> });
	if (error) transcriptTail.push({ key: "error", kind: "block", node: (
		<div className="flex items-center justify-between gap-3 rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm">
			<span>Something went wrong: {error.message}</span>
			{retryable && <Button variant="outline" size="xs" data-testid="retry-failed-turn" onClick={retryFailedTurn}>Retry</Button>}
		</div>
	) });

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
				openTikz: tikz => setFigureFocus({ tikz }),
			}}
		>
		<JobsContext.Provider value={jobs}>
		<SavedDispatchReturnsContext.Provider value={dispatchReturns}>
		<CitationActionsContext.Provider value={citationActions}>
		{/* The session surface: the transcript column (header + scroller) and
		    the plan-tree panel as full-height SIBLINGS — the panel spans top to
		    bottom exactly like the left sidebar, and the header spans from
		    the left sidebar's edge to the panel's edge. The
		    dock overlays the column bottom (outside the scroller); a spacer in
		    the transcript reserves its height. data-session-surface scopes the
		    session's reading rules (keep inline code/math whole when they fit, globals.css). */}
		<div ref={pageFrameRef} data-page-frame="" data-session-surface="" className="flex h-dvh min-w-0">
			<div data-lh-panel="main" className="relative flex min-w-0 flex-1 flex-col">
				{/* The top bar is its own block (owner, top-fade round 4): in flow
				    above the scroller on the plain page background — no gradient. Its
				    bottom outline (border-b border-border) matches the one that
				    separates the left sidebar — same width, same color (owner, r5).
				    h-15 (60px), not py-2: the toggle (a size-9 icon button) renders
				    only while the sidebar is CLOSED — an auto-height row would
				    collapse when it disappears and shift the header contents up.
				    60px is an ALIGNMENT, not just a size: it equals the sidebar's
				    LH wordmark band, so the header's border-b continues that
				    band's bottom edge as one line across the app (owner, round 6). */}
				<TopBar
					companionReveal={<RightPanelRevealButton target={surfaceTarget} />}
					// While renaming the bar is NOT a drag surface: app-region:drag
					// would eat the mousedown, so click-to-escape (below) could
					// never fire. Rename mode is interactive mode (owner ask) —
					// TopBar's one escape hatch.
					drag={!renaming}
					onMouseDown={(e) => {
						// Escape hitbox: any mousedown outside the input itself blurs
						// it, running the existing onBlur commit path. The input
						// shrinks to fit; clicking anywhere else in the bar exits
						// rename mode (owner ask).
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
									// stopPropagation claims the Esc (keyboard wave A):
									// closing rename must not also abort a turn.
									else if (e.key === "Escape") {
										controller?.claimEscape(e);
										e.stopPropagation();
										setRenaming(false);
									}
								}}
								onBlur={() => void commitRename(titleDraft)}
								spellCheck={false}
								data-plugin-chrome-title
								aria-label="Session title"
								title="Rename this session"
								className="lh-no-drag min-w-[8ch] max-w-[70%] shrink-0 bg-transparent font-title text-3xl tracking-tight caret-current outline-none [field-sizing:content]"
							/>
							{/* flex-1 spacer during rename too, so the chips stay at
							    the right edge; clicks here commit via the header
							    mousedown handler. */}
							<div className="min-w-4 flex-1" aria-hidden="true" />
						</>
					) : (
					<>
						<Hint
							// F2 renames (registry) — surfaced on the hover.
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
							data-plugin-chrome-title
							className="lh-no-drag -mx-1.5 min-w-4 shrink cursor-text truncate rounded-md px-1.5 text-left font-title text-3xl tracking-tight transition-colors hover:bg-accent"
						>
							{titleText}
							</button>
						</Hint>
							{/* flex-1 spacer: keeps the chips at the right edge AND stays a
							    drag surface (no carve-out) — the freed bar is grippable. */}
							<div className="min-w-4 flex-1" aria-hidden="true" />
					</>
					)}
					{/* The plan chip gives access to the full-DAG popup at every width;
					    the marginalia is the wide-screen glance view. */}
					{planTree && (
						<Hint label={planOpen ? "Close the plan" : "Open the full plan"} side="bottom">
							<button
								type="button"
								data-testid="plan-chip"
								aria-expanded={planOpen}
								onClick={(e) => {
									blurAfterPointerClick(e);
									if (planOpen) closePlan(); else openPlan();
								}}
								className={cn(
									"lh-no-drag flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium uppercase tracking-wide transition-colors",
									planOpen
										? "border-border bg-accent text-foreground"
										: "border-border/80 text-muted-foreground hover:border-border hover:text-foreground",
								)}
							>
								<WaypointsIcon className="size-3.5 text-primary" aria-hidden />
								Plan
							</button>
						</Hint>
					)}
					{shape === "teaching" && (
						<Hint label="Open session structure" side="bottom">
							<button ref={structureButtonRef} type="button" data-testid="session-structure-chip" aria-label="Session structure" aria-expanded={structurePanel.shown}
								disabled={!surfaceTarget} onClick={event => structurePanel.open(event.currentTarget)}
								className={cn("lh-no-drag flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium uppercase tracking-wide transition-colors disabled:cursor-default",
									structurePanel.shown ? "border-border bg-accent text-foreground" : "border-border/80 text-muted-foreground hover:border-border hover:text-foreground")}>
								<ListTreeIcon className="size-3.5 text-primary" aria-hidden />
								Structure
							</button>
						</Hint>
					)}
					<TopBarRecordingSign />
					{/* The extraction ring (owner-locked redesign, 2026-09-24): fills
					    with uncovered vs the chunk threshold, pulses while a run is in
					    flight, vanishes when the graph is off. Click → the exact
					    numbers. A session without a record has no coverage ring. */}
					{hasRecord && <CoverageRing chatId={chatId} refreshKey={coverageTick} />}
					<SessionKindTag kind={kind} initialAppearance={initialKindAppearance} />
					<PluginSessionTopBarActions readContext={actionContext} captureContext={captureActionContext} refreshRef={refreshPluginActions} />
				</TopBar>

				<SessionFind scopeRef={sessionFindScopeRef} scrollContextRef={scrollContextRef} history={{ renderFrom, gapStart: gap?.start, loadMore: loadOlder, begin: beginFind, finish: closeFindHistory, loadButton: loadOlderButton, followingButton: loadFollowingButton, restoreLoadFocus }} />
				<div ref={sessionFindScopeRef} data-page-main-body="" className="lh-chat-session-layout relative flex min-h-0 flex-1">
				<Conversation className="h-full min-w-0 flex-1" initial="instant" contextRef={scrollContextRef}>
					<SessionMessageNavigation onMissingTarget={revealSourceMessage} onJumpScroll={ignoreScrollEventAt} />
					<TranscriptElementReporter onElement={setTranscriptElement} />
					{/* Keep the sticky Thinking heading above copy buttons but behind the dock. */}
					<ConversationContent scrollClassName="relative isolate" className="min-h-full gap-0 p-0" style={dockExitFloor ? { minHeight: `max(100%, ${dockExitFloor}px)` } : undefined}>
						<div ref={transcriptColumnRef} data-session-find-root="" data-session-find-transcript="" className={`${COLUMN} lh-transcript-flow flex ${dockExitFloor ? "flex-none" : "flex-1"} flex-col pt-4`}>
							{renderFrom > 0 && (
								<button ref={loadOlderButton} type="button" onClick={loadOlderFromButton} onFocus={rememberLoadFocus} data-history-load="" data-session-find-exclude=""
									className="self-center rounded-sm px-2 py-1 font-ui text-xs text-muted-foreground hover:text-foreground focus-visible:outline-primary">
									Load earlier messages
								</button>
							)}
							{renderTranscriptFlow([...groups, { key: "session-tail:", entries: transcriptTail }], transcriptPluginActions)}
						</div>

						{/* The dock's reserved tail (DockOverlay reports its height):
						    keeps at-rest transcript content scrolling fully clear of
						    the overlay — the flow-space replacement for the old
						    sticky dock. Zero only pre-measurement (the first layout
						    effect reports before paint). */}
						<div ref={dockSpacerRef} aria-hidden data-testid="dock-spacer" style={{ height: dockReserve }} />
				</ConversationContent>
				{/* The dock: an overlay sibling of the scroller (the
				    use-stick-to-bottom pattern). The scroll-down button lives
				    INSIDE the overlay now (owner refinement round, 2026-09-24):
				    anchored to the dock block's top edge, so it rides every
				    height morph (typing, a question growing the band, the
				    fold) and NEVER overlaps the composer. */}
				<DockOverlay
					statsPortalHostRef={sessionFindScopeRef}
					viewReader={inputViewReader}
					viewTargets={surfaceTarget ? { text: textTarget()!, answer: builtinTarget, thinking: thinkingTarget(), pluginQuestion: pluginQuestionTarget(), pluginProblem: pluginProblemTarget() } : undefined}
					pending={pending}
					onPrepareBuiltin={prepareBuiltin}
					answerImageDraft={pending ? questionImageDraft(pending.key) : undefined}
					practiceDraftKey={activeProblemOccurrence ? nativeSubmissionDraftKey(nativeMessages, activeProblemOccurrence) : undefined}
					onBuiltinPendingInput={question => { const target = builtinTarget(question); return !!target && !!pluginManager?.hasPendingSubmissionInput(target); }}
					onPrepareThinking={prepareThinking}
					pendingThinkingInput={pendingThinkingInput}
					onPreparePluginQuestion={preparePluginQuestion}
					preparing={submissionRunner.occupied}
					preparationStatus={<>
						{(pluginOwnsDock || pending || activeProblem) && readOnlyNotice}
						{preparationError && <p role="alert" className="px-4 py-2 text-sm text-destructive">{preparationError}</p>}
					</>}
					pluginQuestion={pendingPlugin}
					pluginDraft={pendingPlugin ? pluginQuestionDraft(pendingPlugin) : undefined}
					pluginDismissOnly={pluginDismissOnly}
					pluginAvailable={pluginAnswerAvailable}
					pluginReadOnly={pluginReadOnly}
					pluginReady={!pluginReadOnly && !busy && !compacting && reconciliation === "ready"}
					onPluginMicAvailable={setPluginMicAvailable}
					onPluginSend={send}
					onPluginDismiss={async () => {
						if (!canStartModelWork()) return;
						if (pendingPlugin) await dismissPluginQuestion(pendingPlugin.occurrence, pendingPlugin.questionId);
						else if (unreadablePlugin) await dismissPluginQuestion(unreadablePlugin.occurrence, unreadablePlugin.annotation.status === "unreadable" ? unreadablePlugin.annotation.identity?.questionId : undefined);
					}}
					unreadablePlugin={!!unreadablePlugin}
					unavailableOccurrence={unreadablePlugin?.occurrence}
					reconciliation={reconciliation}
					onRetrySync={() => { void reconcile(); }}
					initialQuestionDraft={pending ? questionDraft(pending.key)?.form : undefined}
					onSaveQuestionDraft={(form) => { if (pending) saveQuestionDraft(pending.key, { form }); }}
					workingRef={workingRef}
					practice={activeProblem}
					pluginPractice={activeProblem?.pluginProblem && activeProblemOccurrence ? {
						snapshot: activeProblem.pluginProblem, occurrence: activeProblemOccurrence, chatId, draft: pluginProblemDraft(activeProblem.pluginProblem),
						available: pluginProblemAvailability?.problemId === activeProblem.pluginProblem.problemId && pluginProblemAvailability.status === "available",
						ready: !pluginReadOnly && !busy && !compacting && reconciliation === "ready", reconciliation: activeProblemOf(canonicalMessages)?.pluginProblem?.problemId === activeProblem.pluginProblem.problemId ? reconciliation : "syncing",
						prepareSubmission: preparePluginProblem, send, preparing: submissionRunner.occupied, compactionRunning: compacting, onEscape: dictation.cancel,
					} : undefined}
					compactionRunning={compacting}
					onSubmitThinking={submitThinking}
					chatId={chatId}
					onModelChange={recordSelectedModel}
					plan={hasPlan ? <PlanMarginalia messages={messages} /> : undefined}
					onOpenPlan={openPlan}
					requiresReveal={requiresReveal}
					readingThinking={readingThinkingSeed.value}
					readingThinkingRevision={readingThinkingSeed.revision}
					onReadingThinking={(value) => { applyReadingThinking(value); if (pendingPlugin) pluginQuestionDraft(pendingPlugin).readingThinking = value; }}
					phase={phases.at(-1) ?? "probe"}
					turns={turns}
					contextTokens={contextTokens}
					cliContextWindow={cliContextWindowOf(nativeMessages)}
					pricing={pricing}
					onReserve={reportDockReserve}
					onReserveFrame={reportDockFrame}
					dictationSlot={<DictationBar dictation={dictation} disabled={pluginOwnsDock && (pluginDismissOnly || !pluginMicAvailable)} />}
					dictationNotice={<DictationNotice {...dictation} />}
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
					composer={readOnlyNotice ?? (
						<ChatSessionComposer
							// Stop aborts ANY in-flight turn (stream-reattach wave): the
							// square renders while a reattached/wake turn runs too — the
							// abort channel kills it server-side; stop() alone would
							// only detach our view.
							busy={busy}
							value={textRef.current}
							pendingInput={pendingTextInput}
							clipboard={composerClipboard}
							revision={composerDraftRevision}
							onChange={recordComposerText}
							inputRef={composerInputRef}
							onSend={onSend}
							onStop={abortInFlightTurn}
							sendAllowed={sendAllowed}
							dictationActive={dictation.active}
							onEscape={dictation.active ? dictation.cancel : undefined}
							// The pause affordance (owner round 16): the placeholder
							// IS the hint — empty state, exactly where Enter-on-empty
							// applies.
							nextProblem={nextReady}
							onNext={sendNext}
							placeholder={nextReady ? "Ask anything, or press Enter for the next one." : shape === "free" ? "Ask anything…" : undefined}
						/>
					)}
					onSubmitAnswer={(output) => {
						if (!pending || !canStartModelWork()) return;
						// THE ANSWER IS THE QUESTION CALL'S TOOL RESULT (fork 1, owner
						// 2026-09-26): one input event, one turn — the hook appends
						// the optimistic graded result (the AnsweredCard shows at
						// once) and the server's write-ahead persists it before the
						// turn; the teacher's reaction streams below it. Dismissals
						// ride the same callback (QuestionAnswerData.dismissed). The
						// reading-thinking draft rides along (owner 2026-10-03) — the
						// check answer is its only carrier.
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

				{sideThread.state?.mode === "popover" && (
					<SideThreadPopover
						{...popoverProps}
						state={sideThread.state}
						chatId={chatId}
						draft={sideThread.draftFor(sideThread.state.threadId)}
						readDraft={sideThread.draftFor.bind(null, sideThread.state.threadId)}
						dictation={sideDictationFor(sideThread.state.threadId)}
						onDraftChange={sideThread.saveDraft.bind(null, sideThread.state.threadId)}
						composer={sideComposer}
						dockAnchor={sideDockAnchor}
						readOnlyReason={kindUnavailable}
						onAsk={(text, retry) => sideThread.ask(text, retry, sideThread.state!.threadId)}
						onStop={sideThread.stop}
						onExpand={expandSideThread}
						onFloat={floatSideThread}
						onClose={closeSideThread}
						onCurrentStep={goToCurrentSideStep}
					/>
				)}

				{/* The session-scoped focuses (chrome-melt wave, 2026-09-19): mounted
				    INSIDE the session area — absolute inset-0 siblings of the scroller,
				    so they own the area below the drag bar, right of the sidebar, and
				    the top bar stays sharp + draggable while a focus is open. */}
				<SurfaceRegion target={surfaceTarget}>
				{mermaidFocus !== null && (
					<MermaidOverlay chart={mermaidFocus} onClose={() => setMermaidFocus(null)} />
				)}
				{figureFocus !== null && (
					<MermaidOverlay
						key={"tikz" in figureFocus ? `tikz-${figureFocus.tikz.instance}` : undefined}
						{...figureFocus}
						onClose={() => setFigureFocus(current => current === figureFocus ? null : current)}
					/>
				)}
				{planOpen && (surfaceTarget
					? <SessionPlanPopup pageTarget={surfaceTarget} restored={planRestored} messages={messages} onClose={closePlan} nodeLink={planNodeLink} onFollowNode={followPlanNode} onDockChange={onPlanDockChange} />
					: <PlanPopup messages={messages} onClose={closePlan} nodeLink={planNodeLink} onFollowNode={followPlanNode} />)}
				<SelectionToolbar viewport={transcriptElement} pageTarget={surfaceTarget} actions={selectionActions} />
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
				</SurfaceRegion>
				<AbortTurnDialog mode={abortAsk} onClose={closeAbortAsk} onConfirm={confirmAbort} busy={busy} />
				</div>
			</div>
			<RightPanelRegion regionRef={rightPanelRef} onNativeClose={closeSideThread} onNativeFloat={floatSideThread} nativeTarget={surfaceTarget}
				nativeThread={sideThread.state?.mode === "panel" ? { threadId: sideThread.state.threadId, segmentId: sideThread.state.segmentId } : undefined}
				nativeRestored={sideThread.state?.restored} native={sideThread.state?.mode === "panel" && (
				<SideThreadPanel>
					<SideThreadBody
						key={sideThread.state.threadId}
						state={sideThread.state}
						chatId={chatId}
						draft={sideThread.draftFor(sideThread.state.threadId)}
						readDraft={sideThread.draftFor.bind(null, sideThread.state.threadId)}
						dictation={sideDictationFor(sideThread.state.threadId)}
						onDraftChange={sideThread.saveDraft.bind(null, sideThread.state.threadId)}
						readOnlyReason={kindUnavailable}
						onAsk={(text, retry) => sideThread.ask(text, retry, sideThread.state!.threadId)}
						onStop={sideThread.stop}
						onExpand={expandSideThread}
						onFloat={floatSideThread}
						onClose={closeSideThread}
						onCurrentStep={goToCurrentSideStep}
					/>
				</SideThreadPanel>
			)} />
			{structurePanel.root && createPortal(<SessionStructureTab visible={structurePanel.shown} messages={messages} sideEntries={sideEntries}
				phaseTimeline={phases} overviewId={overviewId} plan={planTree} filters={structureFilters}
				onFilters={setStructureFilters} onJump={followStructure} />, structurePanel.root)}
		</div>
		</CitationActionsContext.Provider>
		</SavedDispatchReturnsContext.Provider>
		</JobsContext.Provider>
		</SessionMermaidContext.Provider>
		{/* The BYOK setup flow (owner, 2026-09-22): one mount serves the
		    persistent CTA, the refused-send interception, and the job cards'
		    deep-link. Save keeps the draft in the composer — it never sends
		    (owner ruling 2026-10-09); Esc also keeps it (the dialog is
		    closable by design — the gate is the server, not this modal). */}
		<SetupDialog
			open={setupOpen}
			returnFocusFallback={composerInputRef.current ?? undefined}
			onClose={() => setSetupOpen(false)}
			onDone={() => {
				setSetupOpen(false);
				// Save only saves (owner ruling 2026-10-09): the draft went
				// home into the composer at refusal time and STAYS there —
				// the learner sends it themselves.
			}}
		/>
		</ChatActionsContext.Provider>
	);
}

/**
 * The floating blob: ONE persistent shell, OVERLAID at the bottom of the
 * column (absolute — a sibling of the scroller, the use-stick-to-bottom
 * pattern; it replaced the old in-flow sticky dock, which died of the
 * fold-latency problem below). Contents swap between the chat composer and
 * the question dock; shell height morphs between variants (WAAPI, quick). A
 * spacer at the end of the transcript (rendered by ChatView from onReserve
 * reports) holds the dock's flow-space, so at-rest content scrolls fully
 * clear of the overlay.
 *
 * The spacer tracks the currently visible dock. Folding can cause the
 * browser to clamp scrollTop to a new, smaller maximum; this moves upward,
 * not toward the end. Only a return toward the end reopens the form.
 *
 * A second distinct upward scroll at the edge folds to a slim bar; a second
 * downward scroll back at the bottom reopens it. Clicking is direct. The form
 * stays MOUNTED while collapsed (hidden, not unmounted) so a half-made
 * selection survives.
 */
/**
 * How a teach-phase question arrives (owner ruling, 2026-09-25): collapsed
 * behind the reveal button when it follows the composer — the learner
 * reads the teaching first — but OPEN when it follows another question
 * (a queued parallel check): the reading already happened, so there is
 * nothing left to wait for and the scroll height it already had is the
 * honest height.
 */
/** The layered-Esc ruling (owner, 2026-10-04): an open overlay claims Esc —
 *  closing itself — before the abort chain may open its confirm. A mermaid
 *  focus, the plan popup, or the setup dialog over a pending question must
 *  close the OVERLAY, never dismiss the question underneath. Priority is
 *  stacking order: the abort confirm (topmost, claims via its own dialog),
 *  then the session overlays (mermaid paints above plan — later in DOM),
 *  then setup (self-closing — the gate only must not fire), then the
 *  2026-10-02 abort chain proper (question before turn). */
export type EscAbortTarget = "side-thread" | "mermaid" | "plan" | "setup" | "question" | "problem" | "turn" | null;
	/**
 * Does the opening topic still owe its first send? The topic is the
 * server's ?prompt= or the sessionStorage stash. The gate is "no real
 * conversation yet" (no user/assistant message) — NOT emptiness: a
 * session started with map picks carries a graph-context MARKER as
 * message[0], and that scaffolding must never swallow the first send
 * (owner report, 2026-10-04: the turn went dead behind it — the old
 * `length === 0` check saw the marker and refused to fire).
 */
export function initialPromptOwed(messages: readonly { role: string }[], prompt: string | undefined, hasImages = false): boolean {
	if (!prompt && !hasImages) return false;
	return !messages.some((m) => m.role === "user" || m.role === "assistant");
}

export function escAbortTarget(s: {
	abortAsk: boolean;
	/** An open side thread (#16, F11): Esc closes (and commits) it before
	 *  anything else on the ladder. */
	sideThread?: boolean;
	mermaidFocus: boolean;
	planOpen: boolean;
	setupOpen: boolean;
	pending: boolean;
	/** An active practice problem (practice sessions, 2026-10-04): Esc
	 *  opens the discard confirm — below a pending question (the two
	 *  never coexist, but the layering stays strict), above the turn
	 *  abort (a live turn can be running BEHIND an idle problem only in
	 *  teaching sessions — practice problems end their pose turns). */
	problem: boolean;
	busy: boolean;
}): EscAbortTarget {
	if (s.abortAsk) return null; // the popup's own Esc — claimed by the dialog
	if (s.sideThread) return "side-thread";
	if (s.mermaidFocus) return "mermaid";
	if (s.planOpen) return "plan";
	if (s.setupOpen) return "setup";
	if (s.pending) return "question";
	if (s.problem) return "problem";
	if (s.busy) return "turn";
	return null;
}

export function revealArrival(wasQuestion: boolean): { expanded: boolean; revealed: boolean } {
	return wasQuestion ? { expanded: true, revealed: true } : { expanded: false, revealed: false };
}

/**
 * A PROBE question's arrival state (flicker round, 2026-09-26): open iff
 * the learner is at the bottom following along; scrolled up in history →
 * arrive as the collapsed bar (owner ruling: "it should just remain
 * closed"). Decided DURING RENDER like the teach seam above — the old
 * after-paint effect painted one stale-open frame first (the box "opened
 * and immediately closed" when scrolled up). Pure for tests.
 */
export function probeArrivalExpanded(isAtBottom: boolean): boolean {
	return isAtBottom;
}

/**
 * The geometry-mute's growth rule (flicker round, 2026-09-26): a reserve
 * GROWTH while a question is pending is the dock stretching (the dictation
 * flush landing many lines at once) — the spacer lands in that commit, the
 * smooth catch-up lags by exactly the growth, and that lag is our own
 * motion, not the learner leaving, so the fold machine ignores scroll
 * events for the mute window after (reproduced d≈152 > COLLAPSE_DIST).
 * Shrinks never stamp — that path self-muted the at-bottom re-expand and
 * left the box stuck collapsed (resize round, verified live). Pure for
 * tests.
 */
export function shouldStampGeometryMute(nextH: number, prevH: number, pending: boolean): boolean {
	return pending && nextH > prevH + 1;
}

/** Reports the transcript's scroll element once StickToBottom attaches it
 *  (its ref lands after first render, like SessionMessageNavigation's). */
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

/** Host-only composition/test seam; never part of the plugin SDK. */
export function DockOverlay({
	viewReader, viewTargets, unavailableOccurrence, statsPortalHostRef,
	pending,
	onPrepareBuiltin, onBuiltinPendingInput, onPrepareThinking, pendingThinkingInput, onPreparePluginQuestion, preparing, preparationStatus,
	answerImageDraft, practiceDraftKey,
	pluginQuestion, pluginDraft, pluginAvailable, pluginDismissOnly, pluginReadOnly, pluginReady, onPluginMicAvailable, onPluginSend, onPluginDismiss, unreadablePlugin, reconciliation, onRetrySync,
	initialQuestionDraft,
	onSaveQuestionDraft,
	workingRef,
	practice, pluginPractice,
	compactionRunning,
	onSubmitThinking,
	requiresReveal,
	readingThinking,
	readingThinkingRevision,
	onReadingThinking,
	phase,
	turns,
	contextTokens,
	cliContextWindow,
	pricing,
	composer,
	onSubmitAnswer,
	chatId,
	onModelChange,
	onReserve,
	onReserveFrame,
	plan,
	onOpenPlan,
	dictationSlot,
	dictationNotice,
	dictationCancel,
	setupCta,
	queuedSteers,
}: {
	viewReader?: SessionInputViewReader;
	viewTargets?: SessionViewTargets;
	unavailableOccurrence?: import("@/src/core").PluginSubmissionOccurrence;
	/** The local session body, outside the transcript's clipping container. */
	statsPortalHostRef?: React.RefObject<HTMLElement | null>;
	pending: ReturnType<typeof pendingQuestionOf>;
	onPrepareBuiltin: PrepareBuiltinSubmission;
	answerImageDraft?: ClipboardImageDraft;
	practiceDraftKey?: string;
	onBuiltinPendingInput: (question: QuestionData) => boolean;
	onPrepareThinking: PrepareThinkingSubmission;
	pendingThinkingInput: boolean;
	onPreparePluginQuestion: PreparePluginQuestionSubmission;
	preparing: boolean;
	preparationStatus: React.ReactNode;
	pluginQuestion?: PluginSavedQuestionSnapshot;
	pluginDraft?: PluginQuestionDraft;
	pluginAvailable: boolean;
	pluginDismissOnly?: boolean;
	pluginReadOnly?: boolean;
	pluginReady: boolean;
	onPluginMicAvailable(available: boolean): void;
	onPluginSend(input: ChatInput): Promise<boolean>;
	onPluginDismiss(): Promise<void>;
	unreadablePlugin: boolean;
	reconciliation: "ready" | "syncing" | "failed";
	onRetrySync(): void;
	initialQuestionDraft?: QuestionFormDraft;
	onSaveQuestionDraft: (draft: QuestionFormDraft) => void;
	/** The dock's current unsubmitted working, for the side thread. */
	workingRef?: { current: string };
	/** Compaction running for this chat (round 14) — the docks' submit
	 *  affordance gate (the server's registry is the real one). */
	compactionRunning: boolean;
	/** The ACTIVE practice problem (practice sessions, 2026-10-04):
	 *  {toolCallId, input} — dock ownership exactly like a pending
	 *  question (the composer is replaced); null in teaching sessions. */
	practice: { toolCallId: string; input: unknown } | null;
	pluginPractice?: Omit<PluginProblemDockProps, "expanded" | "onExpand">;
	/** (commit, text) — the practice dock's two submit lanes. */
	onSubmitThinking: (text: string) => void;
	/** Teach-phase pending question: arrives collapsed behind the reveal button (W5). */
	requiresReveal: boolean;
	/** The reading-thinking draft (owner 2026-10-03) — owned by ChatView so
	 *  the submit + dismissal seams (outside this overlay) can merge it. */
	readingThinking: string;
	readingThinkingRevision: number;
	onReadingThinking: (v: string) => void;
	/** Session phase at the pending question — scales the thinking field. */
	phase: Phase3;
	/** The session's usage log — the stats bar beneath the composer folds it. */
	turns: TurnUsage[];
	contextTokens: number | null;
	cliContextWindow: ReturnType<typeof cliContextWindowOf>;
	pricing?: SessionPricing;
	composer: React.ReactNode;
	onSubmitAnswer: (output: QuestionAnswerData) => void;
	/** The model control's pass-through (the stats bar hosts it). */
	chatId: string;
	onModelChange: (model: string | undefined) => void;
	/** Reports the dock's settled height (block + gradient), and on a
	 *  shrinking exit from a docked question/problem, the current viewport's
	 *  lower edge in transcript coordinates. */
	onReserve: (height: number, exitFloor?: number) => void;
	onReserveFrame: (height: number) => void;
	/** The plan marginalia's content (the bare diagram) — rendered only
	 *  while a question owns the band. Null until a plan exists. */
	plan?: React.ReactNode;
	/** Opens the full-DAG popup (the marginalia + chip share it). */
	onOpenPlan: () => void;
	/** The dictation strip (STT wave): rendered in the stats bar's middle
	 *  slot — the mic button + live meter (components/dictation.tsx). */
	dictationSlot?: React.ReactNode;
	dictationNotice?: React.ReactNode;
	/** Esc in a pending question's field stops dictation (the strip is the
	 *  stats bar's; the stop belongs to the page-owned hook, threaded down). */
	dictationCancel?: () => void;
	/** The queued-steer indicator's lines (composer steering, 2026-10-03):
	 *  already filtered by visibleQueuedSteers — only undrained steers. */
	queuedSteers: QueuedSteerLine[];
	/** The persistent setup CTA (BYOK, owner 2026-09-22): the same pill
	 *  home and /chat/new carry, above the composer while slots are unset. */
	setupCta?: React.ReactNode;
}) {
	const controller = useOptionalInteractionLayers();
	const { isAtBottom, scrollToBottom, scrollRef, stopScroll, state: stickyScroll } = useStickToBottomContext();
	// Render-fresh bottom state (flicker round): the arrival block below reads
	// it DURING RENDER — the same value the after-paint effect used to read a
	// frame too late. Assigned per render like the other refs below.
	const atBottomRef = useRef(isAtBottom);
	atBottomRef.current = isAtBottom;
	// Teach-phase mount (session reload with a pending check): the dock starts
	// as the collapsed invitation too — the check must not pop open on reload.
	const [expanded, setExpanded] = useState(!requiresReveal);
	// Reveal state (W5): false until the learner clicks the invitation. While
	// false, the scroll machine must NOT auto-expand at the bottom — the
	// learner reads the teaching first and opens the check when ready. Once
	// revealed, the normal collapse machine rules apply untouched.
	const [revealed, setRevealed] = useState(false);
	const revealPending = requiresReveal && !revealed;

	const pendingId = pluginQuestion ? pluginQuestionOccurrenceKey(pluginQuestion.occurrence) : unreadablePlugin ? "unreadable-plugin-question" : pending?.key ?? null;
	const readingInputRef = useRef<HTMLDivElement>(null);
	const ownsDock = !!pending || !!pluginQuestion || unreadablePlugin || !!practice;
	const initialPendingRef = useRef(pendingId);
	// Stable reader objects with `changed` from the start (React's development
	// server renderer seals useRef objects, so assigning `changed` onto refs
	// threw under next dev). `changed` forwards to the latest parent reader.
	const parentViewReader = useRef(viewReader);
	parentViewReader.current = viewReader;
	const [nativeViewReader] = useState<ViewReaderRef<NativeQuestionViewState>>(() => ({ current: null, changed: () => parentViewReader.current?.changed?.() }));
	const [practiceViewReader] = useState<ViewReaderRef<string>>(() => ({ current: null, changed: () => parentViewReader.current?.changed?.() }));
	const [customViewReader] = useState<ViewReaderRef<{ available: boolean }>>(() => ({ current: null, changed: () => parentViewReader.current?.changed?.() }));

	// Teach-question ARRIVAL state, applied during render — BEFORE the
	// first paint (owner, scroll-honesty round 2026-09-25). Until now the
	// stale expanded=true left by the previous question painted one frame
	// of the OPEN question: the dock measured itself tall, permanently
	// reserved that height, and the collapse after the paint could never
	// give it back (fold immunity) — so a collapsed teach question scrolled
	// the transcript as if it had opened. Resetting here means the paint
	// measures the bar, the reserve keeps the composer's height, and the
	// only motion is the teaching text itself.
	const prevPendingIdRef = useRef(pendingId);
	if (pendingId !== prevPendingIdRef.current) {
		const wasQuestion = prevPendingIdRef.current !== null;
		prevPendingIdRef.current = pendingId;
		if (pendingId && requiresReveal) {
			const arrival = revealArrival(wasQuestion);
			setExpanded(arrival.expanded);
			setRevealed(arrival.revealed);
		} else if (pendingId) {
			// Probe arrival (flicker round): open iff following at the bottom.
			// Painted in THIS render — no stale-open frame, no after-paint flip.
			setExpanded(probeArrivalExpanded(atBottomRef.current));
		}
	}

	// New question MID-SESSION (flicker round): the open/closed state itself
	// is decided DURING RENDER above; this effect only owns the reveal
	// scroll for the at-bottom arrival — and now under the SAME fold
	// suppression the teach reveal uses (the arrival's growth used to
	// out-run the scroll catch-up, the position machine read the lag as the
	// learner leaving, and the dock flashed open → bar → open; reproduced
	// frame-by-frame 2026-09-26, d peaked ~405px). On session mount the dock
	// starts in its initial state — no scroll, no morph.
	useEffect(() => {
		if (!pendingId || pendingId === initialPendingRef.current) return;
		if (!requiresReveal && atBottomRef.current) void suppressFoldDuringReveal();
		// fire only when a NEW question lands
	}, [pendingId]);

	// ── Fold machine (position, not velocity — owner, scroll round 1) ──
	// Separate thresholds keep trackpad drift from chattering. A resize or the
	// folded spacer shrinking is not a request to return to the dock.
	const expandedRef = useRef(expanded);
	expandedRef.current = expanded;
	// Dock ownership (the fold machine and the arrival
	// states): a pending question OR an active practice problem — either
	// replaces the composer and owns the band.
	const pendingRef = useRef(ownsDock);
	pendingRef.current = ownsDock;
	const requiresRevealRef = useRef(requiresReveal);
	requiresRevealRef.current = requiresReveal;
	const revealedRef = useRef(revealed);
	revealedRef.current = revealed;

	const blockRef = useRef<HTMLDivElement>(null);
	const dockRef = useRef<HTMLDivElement>(null);
	const viewportRef = useRef<HTMLDivElement>(null);
	const bodyRef = useRef<HTMLDivElement>(null);
	const shellRef = useRef<HTMLDivElement>(null);
	const statusRef = useRef<HTMLDivElement>(null);
	const contentRef = useRef<HTMLDivElement>(null);
	const mode = pluginQuestion ? `plugin-question:${pendingId}` : unreadablePlugin ? "unreadable-plugin-question" : pending
		? `question:${pending.key}`
		: practice
			? `practice:${pluginPractice?.snapshot.problemId ?? practiceDraftKey ?? practice.toolCallId}`
			: "chat";

	useLayoutEffect(() => {
		if (!viewReader || !viewTargets) return;
		const read = (): PluginSessionViewInput => {
			if (pluginQuestion && pluginDraft && viewTargets.pluginQuestion) {
				const common = { ...viewTargets.pluginQuestion, expanded, revealed: !revealPending, available: customViewReader.current?.().available ?? false, draft: pluginDraft };
				return pluginQuestion.protocolVersion === 3 ? { ...common, type: "selected-plugin-question-answer", input: pluginQuestion.input } : { ...common, input: pluginQuestion.input };
			}
			if (unreadablePlugin) return { type: "unavailable", ...(unavailableOccurrence ? { occurrence: unavailableOccurrence } : {}), expanded, revealed: !revealPending };
			if (pending) {
				const state = nativeViewReader.current?.();
				const target = state && state.question.id === pending.toolCallId ? viewTargets.answer(state.question) : undefined;
				return target && state ? { ...target, expanded, revealed: !revealPending, available: true, draft: { ...state.draft, readingThinking } }
					: { type: "unavailable", occurrence: { messageId: pending.messageId, contentIndex: pending.contentIndex, toolCallId: pending.toolCallId, toolName: pending.tool }, expanded, revealed: !revealPending };
			}
			if (pluginPractice && viewTargets.pluginProblem) {
				const common = { ...viewTargets.pluginProblem, expanded, available: customViewReader.current?.().available ?? false, draft: pluginPractice.draft };
				return pluginPractice.snapshot.protocolVersion === 2 ? { ...common, type: "selected-plugin-problem-submission", input: pluginPractice.snapshot.input } : { ...common, input: pluginPractice.snapshot.input };
			}
			if (practice && viewTargets.thinking) return { ...viewTargets.thinking, expanded, draft: { thinking: practiceViewReader.current?.() ?? "" } };
			return viewTargets.text;
		};
		viewReader.current = read;
		return () => { if (viewReader.current === read) viewReader.current = null; };
	});
	const unavailableViewKey = unavailableOccurrence ? pluginQuestionOccurrenceKey(unavailableOccurrence) : "";
	useLayoutEffect(() => { viewReader?.changed?.(); }, [viewReader, mode, expanded, revealPending, readingThinking, unavailableViewKey]);

	// The plan marginalia's flank width (owner, plan-placement round): from
	// the DOCK container's right edge to the block's right edge — the bare
	// diagram's canvas. Tracked LIVE by a ResizeObserver on the block
	// (owner, resize round): every geometry change — window resize, sidebar
	// toggle, scrollbar appearance, the box's own rewrap — reports the real
	// width instantly, so the fade floor never lags behind reality (the old
	// render-time measurement went stale during drag-resizes and the mount
	// decision popped late).
	const [blockW, setBlockW] = useState(0);
	// The root font size: the dock's rem geometry in px.
	const [rem, setRem] = useState(16);
	const [dockPadding, setDockPadding] = useState<number>();
	const blockWRef = useRef(0);
	// Part A of the same round (the resize mute): any block size change
	// stamps this — the fold machine ignores scroll events for a beat after,
	// because a resize/rewrap re-clamps scrollTop and emits PHANTOM scroll
	// events mid-transient (the box flickered to the bar and back).
	// Width changes stamp HERE (column resizes); height growth stamps at
	// the OFFER (see offer below) — the spacer growing is the phantom-scroll
	// source, not the field stretching. SHRINKS never stamp anywhere: the
	// fold's own morph shrinks the block and gives back the reserve, and
	// stamping that self-mutes the at-bottom re-expand — the box got stuck
	// collapsed (resize round).
	const geometryAtRef = useRef(0);
	useIsoLayoutEffect(() => {
		const block = blockRef.current, dock = dockRef.current;
		if (!block || !dock) return;
		const measure = () => {
			setRem(rootRem(block.ownerDocument));
			// Use the same padding the container query picked for the shell.
			const { paddingLeft, paddingRight } = getComputedStyle(dock);
			const padding = parseFloat(paddingLeft) + parseFloat(paddingRight);
			setDockPadding(Number.isFinite(padding) ? padding : undefined);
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
		// Padding can change the content box even if the outer width doesn't.
		ro.observe(dock);
		return () => ro.disconnect();
	}, []);

	// Native questions solve their own layout; a plugin editor can instead
	// offer one content-width hint. Neither path takes typing state as an input.
	const { appearance } = useAppearance();
	const adaptive = appearance.adaptiveQuestions && !!pending && !pluginQuestion && !unreadablePlugin;
	const { snapshot: plugins } = usePlugins();
	const questionSource = pluginQuestion && pluginDraft ? pluginQuestion : undefined;
	const problemSource = !questionSource && !unreadablePlugin && !pending ? pluginPractice?.snapshot : undefined;
	const questionRegistration = questionSource && plugins.questionRenderers?.find(entry => questionRendererMatches(questionSource, entry));
	const problemRegistration = problemSource && plugins.problemRenderers?.find(entry => problemRendererMatches(problemSource, entry));
	const pluginOccurrence = questionSource?.occurrence ?? (problemSource ? pluginPractice?.occurrence : undefined);
	const pluginWidthKey = pluginOccurrence ? pluginQuestionOccurrenceKey(pluginOccurrence) : undefined;
	// Reject the previous offer during render, even before its editor cleanup.
	// The registration object also identifies the live frontend activation.
	const widthOwner = useMemo(() => ({}), [chatId, mode, pluginWidthKey, questionRegistration, problemRegistration]);
	const [pluginWidth, setPluginWidth] = useState<{ owner: object; width: number } | null>(null);
	const reportPluginWidth = useCallback((width: number | undefined) => {
		setPluginWidth(previous => width === undefined
			? (previous?.owner === widthOwner ? null : previous)
			: { owner: widthOwner, width });
	}, [widthOwner]);
	const widthPreference = { adapt: appearance.adaptiveQuestions, report: reportPluginWidth };
	// Cap optional widening. A compact dock already fills the available
	// block, and its real padding determines the solver's content width.
	const containerMax = dockContainerMax(blockW, rem, appearance.transcriptMaxWidth);
	const fontKey = layoutFontKey(appearance);
	const geometry = questionCardGeometry(rem, dockPadding);
	const DOCK_W = geometry.container;
	const layoutRequest = useMemo(
		() => (adaptive && blockW > 0
			? { available: Math.max(containerMax - geometry.chrome, 0), base: geometry.base, floor: geometry.floor, key: fontKey }
			: null),
		[adaptive, blockW, containerMax, fontKey, geometry.chrome, geometry.base, geometry.floor],
	);
	const [questionLayout, setQuestionLayout] = useState<QuestionLayout | null>(null);
	const nativeW = adaptive && questionLayout ? questionLayout.width + geometry.chrome : 0;
	const pluginAvailableForWidth = questionSource ? pluginAvailable : problemSource && pluginPractice?.available;
	// Both plugin docks inset the plugin content with px-4, inside the outer
	// dock's own gutters and card borders. Cap extra widening, not the base.
	const pluginW = widthPreference.adapt && pluginAvailableForWidth && pluginWidth?.owner === widthOwner
		? Math.min(containerMax, pluginWidth.width + geometry.chrome + 2 * rem) : 0;
	const preferredW = Math.max(nativeW, pluginW);
	const adaptedW = expanded && !revealPending && preferredW > DOCK_W ? preferredW : null;
	const dockW = Math.min(adaptedW ?? DOCK_W, blockW || Infinity);
	const flankW = Math.round(blockW / 2 - dockW / 2 - 2 * MARGIN_GAP);
	const widthMorphRef = useRef<ReturnType<typeof createDockWidthMorph> | null>(null);
	if (!widthMorphRef.current) widthMorphRef.current = createDockWidthMorph();
	useIsoLayoutEffect(() => () => widthMorphRef.current?.dispose(), []);

	// Reserve the visible overlay, not the tallest form seen so far. The
	// submit handoff may still temporarily protect an existing reading position.
	const reserveRef = useRef(0);
	const previousOwner = useRef(ownsDock);
	const measuringExit = useRef(false);
	useIsoLayoutEffect(() => {
		measuringExit.current = previousOwner.current && !ownsDock;
		previousOwner.current = ownsDock;
	}, [ownsDock]);
	const offer = useCallback((blockH: number) => {
		const next = blockH + (blockRef.current?.previousElementSibling?.getBoundingClientRect().height ?? 0);
		const prev = reserveRef.current;
		if (Math.abs(next - prev) < 0.5 && !measuringExit.current) return;
		const scroll = measuringExit.current && next < prev ? scrollRef.current : null;
		const exitFloor = scroll && scroll.scrollTop > 0 ? Math.ceil(scroll.scrollTop + scroll.clientHeight) : undefined;
		measuringExit.current = false;
		// Stamp growth at the source, including child-only field resizes, so
		// stick-to-bottom's catch-up is not mistaken for the learner leaving.
		if (shouldStampGeometryMute(next, prev, pendingRef.current)) geometryAtRef.current = Date.now();
		reserveRef.current = next;
		onReserve(next, exitFloor);
	}, [onReserve, scrollRef]);

	// The overlay must not paint over the scroller's scrollbar (owner, scroll
	// round 2): the scroller reserves symmetric gutters (scrollbar-gutter:
	// stable both-edges). Inset both sides of the dock by that same width
	// to center it alongside the transcript, including on classic platforms.
	// Budget the whole solid dock, leaving only its question area flexible.
	// The hook measures natural, visible content before the morph/reserve
	// effect below. Short windows scroll the reading/question/answer body;
	// the stats/model toolbar remains outside that overflow viewport.
	const [sbInset, setSbInset] = useState(0);
	const previousColumnHeight = useRef(0);
	const reportScrollbarInset = useCallback((inset: number) => {
		setSbInset(inset);
		const scroller = scrollRef.current;
		if (scroller && previousColumnHeight.current !== scroller.clientHeight) {
			previousColumnHeight.current = scroller.clientHeight;
			geometryAtRef.current = Date.now();
		}
		const column = scroller?.querySelector<HTMLElement>(".lh-transcript-column");
		if (!scroller || !column) return;
		// If a cap leaves space outside the column, center in its padding
		// alone. Otherwise include the native allowance in the right margin.
		const margin = column.offsetWidth >= scroller.clientWidth ? inset : 0;
		column.style.setProperty("--lh-transcript-native-margin", `${margin}px`);
		column.toggleAttribute("data-native-margin", margin > 0);
	}, [scrollRef]);
	const stateKey = dockStateKey(mode, ownsDock, expanded);
	const heightMorphRef = useRef<ReturnType<typeof createDockMorph> | null>(null);
	if (!heightMorphRef.current) heightMorphRef.current = createDockMorph();
	const transcriptLayout = useRef<{ element: HTMLElement; width: number; top: number; end: number; escaped: boolean } | null>(null);
	const readTranscriptLayout = useCallback((measureWidth: boolean) => {
		const element = scrollRef.current;
		if (!element) { transcriptLayout.current = null; return; }
		const width = element.clientWidth;
		const before = transcriptLayout.current;
		const widthChanged = before?.element === element && before.width !== width;
		// Scroll and content resize may arrive first. Only the dock layout
		// callback consumes width-change evidence; other callers refresh the
		// snapshot at the same width (including content growth without scroll).
		if (!measureWidth && widthChanged) return;
		const end = transcriptScrollEnd(element);
		const top = element.scrollTop;
		if (before && widthChanged && Math.abs(before.end - before.top) <= TRANSCRIPT_TAIL_TOLERANCE
			&& Math.abs(top - before.top) <= 0.5 && (!stickyScroll.escapedFromLock || before.escaped)
			&& end - top > TRANSCRIPT_TAIL_TOLERANCE) {
			// Rewrapping is not reply growth. Stay at the physical tail before
			// paint without restarting or cancelling the library's stream spring.
			stickyScroll.scrollTop = end;
		}
		transcriptLayout.current = { element, width, end, top: element.scrollTop, escaped: stickyScroll.escapedFromLock };
	}, [scrollRef, stickyScroll]);
	const onDockLayout = useCallback(() => {
		readTranscriptLayout(true);
		heightMorphRef.current?.retarget(stateKey);
	}, [readTranscriptLayout, stateKey]);
	useIsoLayoutEffect(() => () => heightMorphRef.current?.dispose(), []);
	// Mid-width-morph block heights are not settled; the morph's finish
	// offers the natural height instead (measureBlock below).
	const foldingGeometryRef = useRef<string | null>(null);
	const offerSettled = useCallback((blockH: number) => {
		if (foldingGeometryRef.current !== mode && !widthMorphRef.current?.animating()) offer(blockH);
	}, [offer, mode]);
	useDockHeight({
		scrollRef, blockRef, viewportRef, bodyRef, shellRef, statusRef, contentRef,
		// The two-column row replaces the question scroll area as the
		// height-variable region: reconnect the observers when it swaps.
		expanded: ownsDock && expanded, mode: `${mode}:${questionLayout?.kind ?? "default"}`, onScrollbarInset: reportScrollbarInset, onHeight: offerSettled,
		onLayout: onDockLayout,
	});

	// GROWTH MUTE (owner round, 2026-10-05 — the generation churn): during a
	// live turn the transcript content grows and stick-to-bottom chases it;
	// the transient distance-from-bottom used to read as the learner
	// leaving, folding the dock open↔bar ("disappear and appear again").
	// A ResizeObserver on the scroller's content stamps the SAME mute the
	// dock's own resizes use — growth frames can never fold. Shrinks stamp
	// nothing (the fold's own morph shrinks the reserve; muting that would
	// self-mute the at-bottom re-expand).
	const growthAtRef = useRef(0);
	useEffect(() => {
		const el = scrollRef.current;
		const content = el?.firstElementChild as HTMLElement | null | undefined;
		if (!el || !content) return;
		let prevH = content.getBoundingClientRect().height;
		const ro = new ResizeObserver(() => {
			readTranscriptLayout(false);
			const h = content.getBoundingClientRect().height;
			if (h > prevH + 0.5) growthAtRef.current = Date.now();
			prevH = h;
		});
		ro.observe(content);
		return () => ro.disconnect();
	}, [readTranscriptLayout, scrollRef]);

	// Explicit expand (bar click): the smooth scroll to the bottom takes
	// hundreds of ms, during which the position is still legitimately inside
	// the collapse zone — the machine would instantly re-collapse the dock
	// (open → snap shut → reopen at the bottom, the flicker). Suppress the
	// collapse branch until the reveal scroll settles or is interrupted.
	// (Flicker round, 2026-09-26: extracted — the probe arrival at the
	// bottom is the SAME motion class and needs the same cover; the owner's
	// phrasing: the arrival's open and its scroll-to-bottom "should be the
	// same kind of motion".)
	const expandIntentRef = useRef(false);
	const intentTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
	const prepareDockRevealRef = useRef<(opening: boolean) => void>(() => {});
	const suppressFoldDuringReveal = (explicitOpening = false) => {
		prepareDockRevealRef.current(explicitOpening);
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
	const expandDock = () => {
		setExpanded(true);
		void suppressFoldDuringReveal(true);
	};
	const expandAndReveal = () => {
		setRevealed(true); // the teach-check invitation was accepted (W5)
		expandDock();
	};
	const expandAndRevealRef = useRef(expandAndReveal);
	expandAndRevealRef.current = expandAndReveal;
	// ENTER OPENS THE WAITING CHECK (owner, keyboard round 2026-10-06):
	// while a question waits with the dock CLOSED — behind its reveal
	// invitation or collapsed by scroll — Enter is never dead. Any live
	// dictation FINISHES FIRST (the flush lands in the reading-thinking
	// field, its live claim — the nothing-gets-lost law), then the check
	// opens. The reading-thinking field opens from inside.
	useEnterSubmits(() => {
		void finishDictation().then(() => {
			expandAndRevealRef.current();
		}, () => {});
	}, blockRef, { rank: "open", modified: true, enabled: (!!pending || !!pluginQuestion || unreadablePlugin) && !expanded });

	useEffect(() => {
		const el = scrollRef.current;
		const root = blockRef.current;
		const overlay = root?.parentElement;
		const transcript = el?.firstElementChild;
		if (!el || !root || !overlay || !transcript) return;
		const distance = () => el.scrollHeight - el.clientHeight - el.scrollTop;
		const atEdge = () => distance() < EXPAND_DIST;
		const canPull = () => pendingRef.current && expandedRef.current && (distance() <= DOCK_COLLAPSE_DIST || atBottomRef.current);
		const physicallyAtEnd = () => distance() <= 2;
		const canReveal = () => !expandedRef.current && pendingRef.current && (!requiresRevealRef.current || revealedRef.current);
		const gate = createDockGestureGate();
		// A second edge gesture protects a scrollable dock from folding while
		// it is being read. A short dock folds directly, and reopening is
		// always direct after a native arrival has released the scrollport.
		const voteToFold = (input: ReturnType<typeof gate.touch>, owner: object, boundary: HTMLElement) =>
			(boundary === overlay && owner !== el || hasDockScrollbar(root))
				? gate.visit(input, "fold", owner, true) : gate.commit(input);
		const innerWheel = createDockInnerWheel();
		const returnIntent = createDockReturnIntent();
		// The spacer follows the actual animated geometry. The committing
		// gesture is consumed; no wheel/touch surplus is saved or replayed.
		let transfer: {
			opening: boolean; expectedTop: number;
			committed: boolean; cancelled: boolean; revealRequested: boolean;
		} | null = null;
		// Keep the edge stationary while geometry changes. Direct navigation
		// can release the transcript, but never forward a dock-edge gesture.
		const ownsTransitionEdge = (boundary: HTMLElement) => !!transfer && (boundary === overlay || !transfer.cancelled);
		let transferFrame = 0;
		const maxScrollTop = () => Math.max(0, el.scrollHeight - el.clientHeight);
		// Native clamping of our previous write is expected. An actual
		// different position (Find, link navigation, scrollbar or other
		// external movement) owns the viewport, not our stale gesture.
		const departed = (motion: NonNullable<typeof transfer>) =>
			Math.abs(el.scrollTop - Math.min(motion.expectedTop, maxScrollTop())) > 2;
		const clearTransfer = () => {
			cancelAnimationFrame(transferFrame);
			transferFrame = 0;
			if (transfer?.opening && !transfer.revealRequested) expandIntentRef.current = false;
			transfer = null;
			if (foldingGeometryRef.current === mode) foldingGeometryRef.current = null;
		};
		const cancelTransferForNavigation = () => {
			// Geometry must finish even when a reversal or explicit navigation
			// cancels the old scroll intent.
			if (transfer) transfer.cancelled = true;
		};
		const finishTransfer = () => {
			transferFrame = 0;
			const current = transfer;
			if (!current) return;
			if (current.opening) {
				if (!expandedRef.current && !current.committed) {
					transferFrame = requestAnimationFrame(finishTransfer);
					return;
				}
				if (departed(current)) current.cancelled = true;
				current.committed = true;
				const animating = widthMorphRef.current?.animating() || shellRef.current?.getAnimations().some(animation => animation.playState === "running" || animation.pending);
				onReserveFrame(overlay.getBoundingClientRect().height);
				// Follow the expanding dock at the real bottom, never an old
				// queued scroll distance. Independent navigation takes over.
				if (!current.cancelled) {
					el.scrollTop = maxScrollTop();
					current.expectedTop = el.scrollTop;
				}
				if (!animating) {
					foldingGeometryRef.current = null;
					offer(root.getBoundingClientRect().height);
					// An explicit reveal owns its own scroll-to-bottom promise.
					if (!current.revealRequested) expandIntentRef.current = false;
					clearTransfer();
				} else transferFrame = requestAnimationFrame(finishTransfer);
				return;
			}
			if (expandedRef.current && !current.committed && !current.revealRequested) {
				// External navigation can take over before React commits
				// the fold. It must not release the geometry latch:
				// the still-pending close needs its first animated reserve.
				transferFrame = requestAnimationFrame(finishTransfer);
				return;
			}
			if (expandedRef.current || departed(current)) current.cancelled = true;
			if (!expandedRef.current) current.committed = true;
			const animating = widthMorphRef.current?.animating() || shellRef.current?.getAnimations().some(animation => animation.playState === "running" || animation.pending);
			const actualHeight = overlay.getBoundingClientRect().height;
			if (foldingGeometryRef.current === mode) {
				onReserveFrame(actualHeight);
				if (!animating) {
					foldingGeometryRef.current = null;
					offer(root.getBoundingClientRect().height);
				}
			}
			if (!animating) {
				clearTransfer();
				return;
			}
			transferFrame = requestAnimationFrame(finishTransfer);
		};
		const beginTransfer = (opening: boolean, explicitReveal = false) => {
			foldingGeometryRef.current = mode;
			// A clicked/keyboard reveal shares the painted reserve, NOT the
			// gesture's bottom-anchor writes. Its normal reveal scroll owns those.
			transfer = { opening, expectedTop: el.scrollTop, committed: false,
				cancelled: explicitReveal, revealRequested: explicitReveal };
			if (!transferFrame) transferFrame = requestAnimationFrame(finishTransfer);
		};
		const fold = () => {
			beginTransfer(false);
			clearTimeout(intentTimerRef.current);
			expandIntentRef.current = false;
			stopScroll();
			setExpanded(false);
		};
		const unfold = () => {
			beginTransfer(true);
			clearTimeout(intentTimerRef.current);
			expandIntentRef.current = true;
			setRevealed(true);
			setExpanded(true);
		};
		const touchGesture = dockTouchGesture();
		let contact: ReturnType<typeof gate.touch> | null = null;
		let touchHeld = false;
		let touchInner = false;
		let touchMoved = false;
		let touchDirection = 0;
		const endTouch = () => {
			if (!touchMoved) gate.disarm(); // a tap is not the first half of a scroll
			touchGesture.reset();
			contact = null;
			touchHeld = touchInner = touchMoved = false;
			touchDirection = 0;
			returnIntent.endTouch(performance.now());
		};
		// A native pan can end with touchcancel. Drop its edge votes, but
		// keep native-scroll ownership for the final alignment/inertial events.
		const cancelTouch = () => { endTouch(); gate.reset(); innerWheel.reset(); returnIntent.reset(); };
		const resetInputGesture = () => { cancelTouch(); nativeScrollAt = -Infinity; };
		const resetGesture = () => { resetInputGesture(); cancelTransferForNavigation(); };
		const onPointerDown = (event: PointerEvent) => {
			// A second physical touch starts with pointerdown *before* touchstart.
			// Do not lose the completed first swipe; a tap/cancel resets on exit.
			if (event.pointerType === "touch") return;
			resetInputGesture();
			// Focusing the newly revealed input does not navigate the transcript.
			if (event.currentTarget !== overlay || !transfer?.opening) cancelTransferForNavigation();
		};
		prepareDockRevealRef.current = explicitOpening => {
			resetGesture();
			if (explicitOpening && !expandedRef.current) beginTransfer(true, true);
			// A genuine reveal can supersede an uncommitted fold.
			else if (transfer) transfer.revealRequested = true;
		};
		const reopenAtEdge = () => {
			if ((!transfer || transfer.cancelled) && !expandedRef.current && pendingRef.current && atEdge()
				&& (!requiresRevealRef.current || revealedRef.current)) expandAndRevealRef.current();
		};
		let lastTop = el.scrollTop;
		// Native wheel/touch scroll and its inertial scroll events are not
		// scrollbar/keyboard navigation. Keep the position fallback separate.
		let nativeScrollAt = -Infinity;
		const onScroll = () => {
			readTranscriptLayout(false);
			const returning = el.scrollTop > lastTop;
			const leaving = el.scrollTop < lastTop;
			lastTop = el.scrollTop;
			if (!pendingRef.current) return;
			const now = performance.now();
			const analog = now - nativeScrollAt < DOCK_WHEEL_IDLE_MS || contact !== null && touchMoved;
			if (analog && (returning || leaving)) nativeScrollAt = now;
			const nativeReturn = !expandedRef.current && returning && returnIntent.scroll(now);
			if (transfer && !transfer.cancelled) {
				if (!departed(transfer)) return;
				transfer.cancelled = true;
			}
			if (Date.now() - geometryAtRef.current < 400 || Date.now() - growthAtRef.current < 400) return;
			if (analog || nativeReturn) return;
			if (leaving) gate.disarm();
			if (expandedRef.current) {
				if (distance() > DOCK_COLLAPSE_DIST && !expandIntentRef.current && !atBottomRef.current) setExpanded(false);
			} else if (returning) reopenAtEdge();
		};
		const consumeWheel = (event: WheelEvent) => {
			if (!event.cancelable) return;
			event.preventDefault();
			// The stick-to-bottom listener ignores defaultPrevented. A held
			// edge gesture must not unlock following or scroll the background.
			if (event.target === el) event.stopImmediatePropagation();
			else event.stopPropagation();
		};
		const onWheel = (event: WheelEvent, boundary: HTMLElement) => {
			const now = performance.now();
			if (event.ctrlKey || event.shiftKey || event.altKey || event.metaKey || event.defaultPrevented) {
				gate.disarm(); innerWheel.reset(); returnIntent.reset();
				return true;
			}
			const target = dockEventTarget(event);
			// Gecko can choose legacy pixel units if deltaY is read before
			// deltaMode. Capture the native unit before testing the axes.
			const sample = { deltaMode: event.deltaMode, deltaY: event.deltaY,
				momentum: "momentum" in event && event.momentum === true };
			const vertical = verticalDockWheel(event);
			if (!vertical) {
				// A sideways packet can finish a pixel of native alignment.
				// Don't count it as a vote or extend the interval between notches.
				if (boundary === el && event.deltaY !== 0) nativeScrollAt = now;
				if (boundary === el && event.deltaY > 0 && distance() > 0 && canReveal()) {
					// When this mixed-axis packet lands on the end, a vertical
					// continuation still belongs to the same native approach.
					returnIntent.wheel(gate.wheel(event.timeStamp, "open", sample), true, now);
				}
				return true;
			}
			const up = event.deltaY < 0;
			const input = gate.wheel(event.timeStamp, up ? "fold" : "open", sample);
			if (gate.consumed(input)) { consumeWheel(event); return true; }
			const inside = canScrollInside(target, boundary, event.deltaY);
			const owner = dockScrollOwner(target, boundary) ?? el;
			if (innerWheel.owns(input, inside)) {
				// A code block (or other nested transcript scroller) also owns
				// its whole native approach; its tail is not a fresh edge input.
				if (boundary !== overlay) { nativeScrollAt = now; gate.disarm(); return false; }
				// Native arrival (including a final packet that lands precisely
				// on top) is gesture one. Contain its momentum at that edge.
				if (up && pendingRef.current && expandedRef.current) gate.visit(input, "fold", owner, false);
				else gate.disarm();
				if (!inside) consumeWheel(event);
				return true;
			}
			if (!pendingRef.current) return false;
			if (ownsTransitionEdge(boundary)) { consumeWheel(event); return true; }
			if (!up) {
				if (!canReveal()) { gate.disarm(); return false; }
				// scrollHeight/clientHeight round, scrollTop doesn't: a scaled
				// viewport can report a positive distance even at its hard stop.
				const native = returnIntent.wheel(input, !physicallyAtEnd() || !!transfer, now);
				if (native || transfer) {
					nativeScrollAt = now;
					return !event.cancelable && boundary === overlay;
				}
				// An uncancelable last pixel can still align natively. Don't let
				// its scroll event take the separate keyboard/scrollbar reveal path.
				if (!event.cancelable) { nativeScrollAt = now; returnIntent.nativeScroll(now); }
				consumeWheel(event);
				if (gate.commit(input)) unfold();
				return true;
			}
			returnIntent.reset();
			const atDock = boundary === overlay && expandedRef.current;
			if (!event.cancelable || transfer || (!canPull() && !atDock)) {
				// Chromium can keep sending non-cancelable wheel events after
				// native inner scrolling. At a *contained* top edge the native
				// action cannot scroll the transcript: a new impulse can finish
				// the armed pair. Never do this over the scrollable transcript.
				if (!event.cancelable && !transfer && atDock && owner !== el
					&& /^(contain|none)$/.test(getComputedStyle(owner).overscrollBehaviorY)) {
					if (gate.finish(input, "fold", owner)) fold();
				} else if (event.cancelable || !atDock) gate.disarm();
				nativeScrollAt = now;
				return !event.cancelable && boundary === overlay;
			}
			consumeWheel(event);
			if (voteToFold(input, owner, boundary)) fold();
			return true;
		};
		// Nested controls see their wheel first; consumed edge gestures do
		// not bubble to the transcript's stick-to-bottom handler.
		const onTranscriptWheel = (event: WheelEvent) => { onWheel(event, el); };
		const onBareScrollportWheel = (event: WheelEvent) => {
			if (event.target === el) onWheel(event, el);
		};
		const onDockWheel = (event: WheelEvent) => {
			if (!onWheel(event, overlay)) forwardDockWheel(event, root, el);
		};
		const onKey = (event: KeyboardEvent) => {
			resetInputGesture();
			if (isDockScrollKey(event, "up") && !canScrollInside(dockEventTarget(event), el, -1)) {
				cancelTransferForNavigation();
				if (canPull() && event.cancelable) { event.preventDefault(); fold(); }
			} else if (isDockScrollKey(event) && !canScrollInside(dockEventTarget(event), el, 1)) {
				cancelTransferForNavigation();
				reopenAtEdge();
			}
		};
		const onTouchStart = (event: TouchEvent) => {
			if (event.touches.length !== 1 || event.defaultPrevented) { resetInputGesture(); return; }
			contact = gate.touch();
			touchHeld = touchInner = touchMoved = false;
			touchDirection = 0;
			returnIntent.startTouch(!physicallyAtEnd() || !!transfer);
			touchGesture.start(event);
		};
		const moveTouch = (event: TouchEvent, boundary: HTMLElement) => {
			const motion = touchGesture.move(event);
			if (!motion || !contact) { resetInputGesture(); return; }
			const delta = motion.deltaY;
			const now = performance.now();
			if (!motion.vertical || !delta) {
				if (touchHeld && event.cancelable) event.preventDefault();
				else if (boundary === el) {
					// A sideways pan can still move the last pixel vertically.
					// That native scroll is not a scrollbar reveal or an edge vote.
					nativeScrollAt = now;
					if (canReveal() && distance() > 0) returnIntent.touch(true, now);
				}
				return;
			}
			touchMoved = true;
			const direction = Math.sign(delta);
			const up = direction < 0;
			if (touchDirection && touchDirection !== direction) gate.disarm();
			touchDirection = direction;
			if (gate.consumed(contact)) { if (event.cancelable) event.preventDefault(); return; }
			const target = dockEventTarget(event);
			const inside = canScrollInside(target, boundary, delta);
			const owner = dockScrollOwner(target, boundary) ?? el;
			if (!touchHeld && (inside || touchInner)) {
				touchInner = true; // never convert a native inner pan into a second vote
				if (boundary === overlay && up && pendingRef.current && expandedRef.current) gate.visit(contact, "fold", owner, false);
				else gate.disarm();
				return;
			}
			if (!pendingRef.current) return;
			if (ownsTransitionEdge(boundary)) {
				if (event.cancelable) { event.preventDefault(); touchHeld = true; }
				return;
			}
			if (up && expandedRef.current && (canPull() || boundary === overlay) && !transfer) {
				if (!event.cancelable) return;
				event.preventDefault(); touchHeld = true;
				if (voteToFold(contact, owner, boundary)) fold();
			} else if (!up && canReveal()) {
				if (returnIntent.touch(!physicallyAtEnd() || !!transfer || !event.cancelable, now) || transfer) {
					nativeScrollAt = now;
					return;
				}
				event.preventDefault(); touchHeld = true;
				if (gate.commit(contact)) unfold();
			} else {
				gate.disarm();
				if (touchHeld && event.cancelable) event.preventDefault();
				else nativeScrollAt = now;
			}
		};
		const onTouchMove = (event: TouchEvent) => moveTouch(event, el);
		const onDockTouchMove = (event: TouchEvent) => moveTouch(event, overlay);
		const listeners = new AbortController();
		const passive = { passive: true, signal: listeners.signal };
		const active = { passive: false, signal: listeners.signal };
		// Keep the width-reflow snapshot current in composer mode as well.
		el.addEventListener("scroll", onScroll, passive);
		// Normal chat has no dock to fold. Leave its transcript scrolling
		// native instead of installing blocking wheel/touchmove handlers.
		if (!pendingRef.current) {
			overlay.addEventListener("wheel", onDockWheel, active);
			return () => { listeners.abort(); resetGesture(); clearTransfer(); prepareDockRevealRef.current = () => {}; };
		}
		transcript.addEventListener("wheel", onTranscriptWheel as EventListener, active);
		el.addEventListener("wheel", onBareScrollportWheel, { ...active, capture: true });
		el.addEventListener("keydown", onKey, active);
		for (const region of [el, overlay]) {
			region.addEventListener("touchstart", onTouchStart, passive);
			region.addEventListener("touchmove", region === el ? onTouchMove : onDockTouchMove, active);
			region.addEventListener("touchend", endTouch, passive);
			region.addEventListener("touchcancel", cancelTouch, passive);
			region.addEventListener("pointerdown", onPointerDown, passive);
		}
		// Editing in the sibling dock interrupts a pending wheel pair. Capture
		// input as well as keydown for IME/paste, without claiming either event.
		overlay.addEventListener("keydown", gate.disarm, { ...passive, capture: true });
		overlay.addEventListener("input", gate.disarm, { ...passive, capture: true });
		overlay.addEventListener("wheel", onDockWheel, active);
		window.addEventListener("blur", resetGesture, passive);
		document.addEventListener("visibilitychange", resetGesture, passive);
		return () => { listeners.abort(); resetGesture(); clearTransfer(); prepareDockRevealRef.current = () => {}; };
	}, [readTranscriptLayout, scrollRef, stopScroll, chatId, mode, onReserveFrame, offer]);

	// The settled block height (gradient excluded), offered to the spacer.
	// Only ever called with NATURAL heights — never the animated mid-morph
	// value (the iso effect's getAnimations guard wraps every call).
	const measureBlock = () => {
		const b = blockRef.current;
		if (b && foldingGeometryRef.current !== mode) offer(b.getBoundingClientRect().height);
	};

	// The opening variant of a session appears instantly — the fade/rise is
	// reserved for mid-session transitions.
	const initialModeRef = useRef(mode);

	// Height morph: animate the shell from its previous height to its new one
	// whenever the variant (chat ↔ question ↔ collapsed bar) changes. Typing
	// growth keeps the same stateKey and is NOT animated.
	// The fold's CONTENT fade (owner round, 2026-10-05): the shell height
	// morphs, but the bar↔form content used to hard-swap. A WAAPI fade/rise
	// on the toggle — no remount, so the question form's state survives.
	const prevExpandedForFadeRef = useRef(expanded);
	useIsoLayoutEffect(() => {
		if (prevExpandedForFadeRef.current === expanded) return;
		prevExpandedForFadeRef.current = expanded;
		if (reduceDockMotion()) return;
		contentRef.current?.animate(
			[{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "translateY(0)" }],
			{ duration: 160, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
		);
	}, [expanded, mode]);
	// The height-morph key (components/dock-state-key.ts): the expanded
	// term (the fold) belongs to EVERY docked variant — question AND
	// practice (owner fix, 2026-10-06). Typing growth keeps the key and
	// never animates; the fold/unfold morphs like teaching always has.
	useIsoLayoutEffect(() => {
		const el = shellRef.current;
		if (!el) return;
		// The private controller owns only this shell's height animation. Late
		// child layout can retarget an opening over its remaining original time;
		// closing and ordinary typing retain their existing behavior.
		heightMorphRef.current?.layout(el, stateKey, ownsDock && expanded, measureBlock, reduceDockMotion() ? 0 : undefined);
	});
	// The width morph (adaptive question layout): AFTER the height morph has
	// measured its natural target at the final width; same duration/easing.
	useIsoLayoutEffect(() => {
		const el = dockRef.current;
		if (el) widthMorphRef.current?.layout(el, adaptedW ?? DOCK_W, measureBlock, reduceDockMotion() ? 0 : undefined);
	});

	return (
		<div className="lh-chat-dock-overlay pointer-events-none absolute bottom-0" style={{ "--lh-dock-scrollbar-inset": `${sbInset}px` } as CSSProperties}>
			<div data-dock-fade="" style={{ height: DOCK_FADE_PX }} className="relative bg-gradient-to-t from-background via-background/85 to-transparent">
				{/* Ride the block's live top edge without being clipped by the
				    whole-dock scroll viewport in a very short window. */}
				<ConversationScrollButton className="pointer-events-auto bottom-0 mb-2" onClick={() => {
					if (ownsDock && !expanded && (!requiresReveal || revealed)) expandAndReveal();
					else void scrollToBottom();
				}} />
			</div>
			<div ref={blockRef} className="relative bg-background pb-5">
				<div data-dictation-scope="" ref={dockRef} data-dock-width={adaptedW ?? undefined} className={DOCK} style={adaptedW ? { maxWidth: adaptedW } : undefined}>
					<div ref={viewportRef} data-dock-viewport="" className="pointer-events-auto">
					<div ref={bodyRef}>
					{dictationNotice}
					{setupCta}
					{reconciliation === "failed" && <div role="alert" className="mb-2 rounded-2xl border bg-card px-4 py-3 text-sm">Could not sync the saved session. <Button type="button" variant="ghost" onClick={onRetrySync}>Retry syncing</Button></div>}
					{/* The queued-steer indicator (owner spec 2026-10-03): quiet
					    one-liners above the shell - right-aligned to where its corner
					    rounding starts, truncated, no background, no container. A
					    line dies when its card lands (visibleQueuedSteers). */}
					<QueuedSteersBody steers={queuedSteers} />
					{/* The reading-thinking field (owner 2026-10-03): mounted while a
					    teach-phase check waits — the same cue that collapses it. It
					    claims dictated speech until the learner reveals the check
					    (the dock reclaims then). Rides the check answer on submit. */}
					{(pending || pluginQuestion) && requiresReveal && (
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
											}, () => {});
										}
									: undefined
							}
							claim={revealPending}
						/>
					)}
					<div ref={shellRef} data-attachment-composer="" className="pointer-events-auto overflow-hidden rounded-2xl border bg-card shadow-lg">
						{mode.startsWith("practice:") && <div ref={statusRef} className="flow-root">{preparationStatus}</div>}
						{/* Include descendant margins (notably practice thinking's
						    bottom margin) in the natural content measurement. */}
						<div
							ref={contentRef}
							key={mode}
							className={mode === initialModeRef.current ? "flow-root" : "flow-root dock-variant"}
						>
							{!mode.startsWith("practice:") && preparationStatus}
							{pluginQuestion && pluginDraft ? (
								<PluginQuestionDockContent viewReader={customViewReader} widthPreference={widthPreference} registration={questionRegistration} snapshot={pluginQuestion} chatId={chatId} draft={pluginDraft} expanded={expanded} reveal={revealPending} onExpand={expandAndReveal} ready={pluginReady} available={pluginAvailable} dismissOnly={pluginDismissOnly} readOnly={pluginReadOnly} reconciliation={reconciliation} readingRef={readingInputRef} onMicAvailable={onPluginMicAvailable} send={onPluginSend} dismiss={onPluginDismiss} prepareSubmission={onPreparePluginQuestion} />
							) : unreadablePlugin ? (
								<div className="px-4 py-3">
									{reconciliation === "syncing" && <p role="status" className="text-sm text-muted-foreground">Preparing question…</p>}
									{reconciliation === "ready" && <><p role="status" className="text-sm text-muted-foreground">Question unavailable</p><Button type="button" variant="ghost" disabled={!pluginReady} onClick={() => { void finishDictation().then(onPluginDismiss, () => {}); }}>Dismiss question</Button></>}
								</div>
							) : pending ? (
								<QuestionDock
									viewReader={nativeViewReader}
									toolName={pending.tool as "quiz" | "probe" | "ask_user_question" | "explain" | "recall"}
									toolCallId={pending.toolCallId}
									input={pending.input as never}
									expanded={expanded}
									reveal={revealPending}
									phase={phase}
									onExpand={expandAndReveal}
									onSubmit={onSubmitAnswer}
									onPrepareSubmission={onPrepareBuiltin}
									imageDraft={answerImageDraft}
									hasPendingInput={onBuiltinPendingInput}
									preparing={preparing || pluginReadOnly}
									initialDraft={initialQuestionDraft}
									onSaveDraft={onSaveQuestionDraft}
									workingRef={workingRef}
									onEscape={dictationCancel}
									dictationClaim={!revealPending}
									compactionRunning={compactionRunning}
									layoutRequest={layoutRequest}
									onLayout={setQuestionLayout}
								/>
							) : pluginPractice ? (
								<PluginProblemDockContent {...pluginPractice} viewReader={customViewReader} widthPreference={widthPreference} registration={problemRegistration} expanded={expanded} onExpand={expandDock} />
							) : practice ? (
								<PracticeDock
									viewReader={practiceViewReader}
									problemCallId={practice.toolCallId}
									input={practice.input as { statement: string }}
									expanded={expanded}
									onExpand={expandDock}
									onSubmit={onSubmitThinking}
									onPrepareSubmission={onPrepareThinking}
									hasPendingInput={pendingThinkingInput}
									preparing={preparing || pluginReadOnly}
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
					{/* The stats row: beneath the composer/question shell, not
					    flush to the screen bottom — static height, outside the
					    morphing shell so it never joins a height animation. */}
					<StatsBar
						portalHostRef={statsPortalHostRef}
						turns={turns}
						contextTokens={contextTokens}
						cliContextWindow={cliContextWindow}
						pricing={pricing}
						dictationSlot={dictationSlot}
						chatId={chatId}
						onModelChange={onModelChange}
					/>

				</div>
				{/* The plan marginalia (owner, plan-placement round): the bare
				    diagram in the band's right flank — boundaless, meet-fitted, part
				    of the lesson's page rather than a floating widget. Mounted only
				    while a question owns the band (its reserved height is the canvas);
				    folding the dock fades + blurs it out of existence, so reading
				    the transcript in full wipes the margin clean. Click → popup.
				    Width (owner, resize round): the box shrinks continuously with
				    the flank; below MARGIN_MIN_W it FADES (never pops away — no
				    mid-question unmount), and widening past the floor fades it
				    back in. Stop its left edge at right-4 when the flank runs
				    out, so the button and its hidden SVG probe stay in the log. */}
				{(pending || pluginQuestion) && plan && (
					<Hint label="Open the full plan" side="bottom">
<button
						type="button"
						data-testid="plan-marginalia"
						onClick={onOpenPlan}
						style={{ left: `min(50% + ${dockW / 2 + MARGIN_GAP}px, 100% - var(--spacing) * 4)` }}
						className={`absolute bottom-5 right-4 top-0 cursor-pointer transition-[filter,opacity] duration-300 ease-out ${
							expanded && flankW >= MARGIN_MIN_W
								? "pointer-events-auto opacity-100 blur-0"
								: "pointer-events-none opacity-0 blur-md"
						}`}
					>
						{plan}
					</button>
</Hint>
				)}
			</div>
		</div>
	);
}
