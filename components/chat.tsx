"use client";

import { createContext, Fragment, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { usePathname } from "next/navigation";
import { useChatSession } from "@/components/session";
import { usePlugins } from "./plugins";
import { PluginSubmissionRunner, SubmissionModelEpoch, type SubmissionAttempt } from "./plugin-submission-runner";
import { submissionImages, type BuiltinSubmissionCapture, type PrepareBuiltinSubmission, type PrepareThinkingSubmission, type PreparePluginQuestionSubmission, type PreparePluginProblemSubmission } from "./plugin-submission-adapters";
import { SubmittedImages } from "./submitted-images";
import { usePageSurfaceBoundary, SurfaceRegion } from "./plugin-surfaces";
import { findSurfaceBoundary } from "./plugin-surface-targets";
import { scheduleOpeningSubmission } from "./plugin-submission-opening";
import { activeProblemOccurrenceOf, buildAnswer, toClientQuestion, type PluginSubmission, type PluginSubmissionTarget, type QuestionData } from "@/src/core";
import { validatePluginBuiltinSubmissionAnswer } from "@/src/core";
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
import { Message, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import { PathText } from "@/components/file-path-chip";
import { Reasoning, ReasoningContent, ReasoningTrigger } from "@/components/ai-elements/reasoning";
import { Shimmer } from "@/components/ai-elements/shimmer";
import { BrailleSpinner } from "@/components/braille-spinner";
import { ToolPartRenderer } from "@/components/plugin-renderers";
import { Separator } from "@/components/ui/separator";
import { AnsweredCard } from "@/components/answered-card";
import { MalformedQuestion } from "@/components/malformed-question";
import { SubagentSteerCard } from "@/components/artifacts/steer-card";
import { ChatSessionComposer } from "@/components/composer";
import { useEnterSubmits } from "@/components/enter-submits";
import { blurAfterPointerClick } from "@/components/focus-hygiene";
import { dockStateKey } from "@/components/dock-state-key";
import { clearOpeningPrompt, readOpeningPromptEntry, stashOpeningPrompt, OPENING_PROMPT_FAILURE } from "@/components/opening-prompt";
import { forwardDockWheel, scrollSheet, useDockHeight } from "@/components/dock-height";
import { createDockMorph, createDockWidthMorph } from "@/components/dock-morph";
import { useAppearance } from "@/components/settings/appearance";
import { dockContainerMax, layoutFontKey, questionCardGeometry, rootRem, type QuestionLayout } from "@/components/question-layout";
import { QueuedSteersBody, type QueuedSteerLine } from "@/components/queued-steers";
import { DictationBar, finishDictation, joinDictation, useDictation, type Dictation } from "@/components/dictation";
import { useFieldCycle } from "@/components/field-cycle";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { JobsContext } from "@/components/jobs-context";
import { StatsBar } from "@/components/stats-bar";
import { useServerEvent, useServerResync } from "@/components/server-events";
import {
	isProviderKeyRefusal,
	firstSourceTextParts,
	cliContextWindowOf,
	messageAnchorId,
	sideEntryPoints,
	sideSegmentId,
	textPartMessageId,
	kbdEventForAction as kbdEventForChat,
	DISCLOSURE_KINDS,
	DISCLOSURES,
	type ChatInput,
	type ChatSettings,
	type LhMessage,
	type LhViewMessage,
	type ModelSlotName,
} from "@/src/core";
import { PlanBlock, PlanPopup, latestTree } from "@/components/plan-block";
import { PlanMarginalia, planExists } from "@/components/plan-window";
import { MermaidOverlay, SessionMermaidContext, type SessionImage } from "@/components/session-overlay";
import { AbortTurnDialog, type AbortMode } from "@/components/abort-turn-dialog";
import { ArrowRightIcon, ChevronRightIcon, DumbbellIcon, MessageCircleQuestionIcon, MicIcon, SquareIcon, WaypointsIcon } from "lucide-react";
import type { PlanBlockData } from "@/src/core";
import { QuestionDock } from "@/components/question-dock";
import { PluginQuestionDock } from "./plugin-question-dock";
import { PluginQuestionPart } from "./plugin-question-part";
import { pluginQuestionKeySuppressed, composingQuestionKey } from "./plugin-question-keys";
import { capturePluginQuestionDismissal, confirmPluginQuestionDismissal, type PluginQuestionDismissalTarget } from "./plugin-question-dismissal";
import { pendingPluginQuestionOf, pluginQuestionCallsOf } from "@/src/core";
import { pluginQuestionOccurrenceKey, type PluginQuestionSnapshot } from "@/src/core";
import type { PluginQuestionDraft } from "./session-core";
import { ColumnTrack, boardColumnWidth, boardFits, columnAtRightEnd, columnStickTarget, groupMessagesIntoColumns } from "@/components/column-track";
import { SessionFind } from "@/components/session-find";
import { SessionMessageNavigation } from "@/components/session-navigation";
import { SelectionToolbar } from "@/components/selection-toolbar";
import { createCiteAction, type CitationEditTarget } from "@/components/citation-actions";
import { CitationActionsContext, type CitationActions } from "@/components/citation-chip";
import { CitationCommentPopover } from "@/components/citation-comment-popover";
import { revealCitationSource } from "@/components/citation-source";
import { createSideQuestionActions, SideThreadBody, SideThreadPanel, SideThreadPopover } from "@/components/side-thread";
import { useSideThread, type SideThreadOpenArgs } from "@/components/use-side-thread";
import { useRouter } from "next/navigation";
import { PracticeDock } from "@/components/practice-dock";
import { PluginProblemDock, type PluginProblemDockProps } from "./plugin-problem-dock";
import { practiceProblemForCall } from "@/src/core";
import { PluginProblemSubmitted } from "./plugin-problem-submitted";
import { readPluginProblemSubmission, pluginProblemById } from "@/src/core";
import { ThinkingCard, ProblemCard, type PracticeThinkingData } from "@/components/practice-cards";
import { GraphContextCard, type GraphContextData } from "@/components/graph-context-card";
import { TopBar } from "@/components/top-bar";
import { PluginSessionTopBarActions } from "@/components/plugin-chrome";
import { usePluginShortcutPage } from "@/components/plugin-shortcuts";
import { createPluginSessionActionContext, type PluginSessionViewInput } from "@/src/core";
import type { SessionInputViewReader, SessionViewTargets, NativeQuestionViewState, ViewReaderRef } from "./session-view-readers";
import type { JobRecord, Phase3, QuestionAnswerData, QuestionFormDraft, TurnUsage, SessionPricing } from "@/src/core";
import { isSubagentSteer, isProbeHandoff, newestLearnerTurnFrom } from "./transcript-rows";
import { PhaseChip, PhaseDivider } from "@/components/phase-divider";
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
const COLUMN = "lh-transcript-column mx-auto w-full px-6";

const DOCK = "mx-auto w-full max-w-[46rem] px-4";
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
// Gradient band height above the dock shell — included in the reserved tail.
const GRADIENT_H = 96;
/* Distance over which the dock and plan-flank backgrounds fade from transparent
 * to `--background` (owner, 2026-11-29: "top of background stop abruptly just add
 * a grad there", then "extend grad reach"). */
const TOP_FADE = "8rem";
/* Raises the opaque `--background` frontier above the dock's top edge so the
 * gradient sits higher over the transcript (owner, 2026-11-29: "move opaque frontier up"). */
const OPAQUE_LIFT = TOP_FADE;
// Fold thresholds (owner, scroll round 1, tuned round 3): pixel distance
// from the bottom — position, not velocity. Leave the bottom → the box
// folds (visual only); reach it again → it re-opens. 96 (was 64, owner
// round 3) tolerates a small peek upward without folding; the dead band
// vs EXPAND_DIST absorbs trackpad drift.
const COLLAPSE_DIST = 96;
const EXPAND_DIST = 16;
// A fold the learner asked for holds for this long. Folding at the bottom
// re-clamps the transcript, that clamp arrives as a scroll event with the
// distance already at zero, and the auto-expand fired on it: the sheet dropped
// and popped straight back up. Same 2s window `expandIntentRef` uses, in the
// other direction.
const FOLD_INTENT_MS = 2000;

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

/** A wake-pipeline steer message: user-role delivery whose metadata marks it
 * as a sub-agent result — rendered as an artifact card, never a bubble. */
/** The quiet system line (custom-message scheme rendering): centered, muted,
 *  small — the transcript's voice for events that are not speech (wake
 *  scaffolding). */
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

/** One immediate optimistic placeholder; only its wording changes during
 * host-managed submission evaluation. The spinner keeps its identity. */
export function PendingTurnIndicator({ evaluating }: { evaluating: boolean }) {
	return (
		<span className="flex items-center gap-2 font-ui text-xs font-medium uppercase tracking-wide text-muted-foreground">
			<BrailleSpinner label={evaluating ? "Evaluating" : "Thinking"} />
			<Shimmer duration={1}>{evaluating ? "EVALUATING…" : "THINKING…"}</Shimmer>
		</span>
	);
}

/** Duration (ms) of each half of a layout transition (`data-testid="layout-fade"`,
 *  `duration-500`); the tree swap executes at the midpoint of the dissolve. */
const FADE_OUT_MS = 500;
const FADE_IN_MS = 500;
/** Idle delay (ms) after the last resize event before a deferred layout flip runs.
 *  140ms bridges dropped frames during a 60Hz pointer drag without feeling sluggish
 *  on release (portable DOM substitute for Electron's native `resized` event). */
const RESIZE_SETTLE_MS = 140;

/* Is a question card open in the dock? The board's pan lock and the
* jump-to-latest disc both read it, and nothing else does.
*
* It is a module-level store rather than state above the board (2026-12-02):
* the board is the expensive subtree — every column re-renders markdown and the
* multicol repaginates — so flipping this on the same wheel notch that folds the
* sheet froze the pan that follows it (measured: 450-650ms main-thread blocks at
* 61 columns and 365 message bodies). A subscriber outside the render path keeps
* that gesture at frame rate. */
const boardQuestionOpen = (() => {
	let value = false;
	const listeners = new Set<() => void>();
	return {
		get: () => value,
		set(next: boolean) {
			if (next === value) return;
			value = next;
			for (const listener of [...listeners]) listener();
		},
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
	};
})();

export function Chat({
	chatId,
	title,
	initialMessages,
	initialError,
	initialPrompt,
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
	/** The session kind (practice sessions, owner 2026-10-04): practice
	 *  renders no phase chip (no probe→teach arc applies) and a Practice
	 *  tag rides the header instead. */
	kind?: "teach" | "practice";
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

	// THE SESSION HOOK (Wave D, owner-approved 2026-09-26): the app-owned
	// replacement for useChat + the AI-SDK transport. The record is native
	// history; the VIEW (grouped, golden-master) is derived client-side
	// (core/view.ts projectView); sends are ONE explicit input event each
	// ({chatId, input} — the stash indirection died with the SDK), and the
	// turn stream is the VERBATIM AgentEvent passthrough the server emits.
	const { canonicalMessages, reconciliation, reconcile, pluginQuestionAvailability, pluginQuestionDraft, pluginProblemAvailability, pluginProblemDraft, dismissPluginQuestion, readRecord, readStats, messages, nativeMessages, hasConfirmedConversation, contextTokens, send, continueIfOwed, steer, steerQueue, submitAnswer, dismissQuestion, dismissProblem, questionDraft, saveQuestionDraft, status, evaluating, error, stop, clearError, resumeStream, setReattachSettled } =
		useChatSession({ chatId, initialMessages, initialError, initiallyInFlight });

	const controller = useOptionalInteractionLayers();
	const sessionFindScopeRef = useRef<HTMLDivElement | null>(null);
	const pathname = usePathname();
	const surfaceTarget = usePageSurfaceBoundary({ active: pathname === `/chat/${encodeURIComponent(chatId)}`, viewKey: chatId, bodyRef: sessionFindScopeRef });
	const { manager: pluginManager } = usePlugins();
	const [, submissionChanged] = useState(0);
	const [preparationError, setPreparationError] = useState<string>();
	const [submissionRunner] = useState(() => new PluginSubmissionRunner(() => submissionChanged(n => n + 1)));
	const [submissionModel] = useState(() => new SubmissionModelEpoch());
	const submissionMounted = useRef(true);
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
	const runSubmission = async (target: PluginSubmissionTarget, capture: () => PluginSubmission | Promise<PluginSubmission>, current: () => boolean, deliver: (prepared: PluginSubmission, attempt: SubmissionAttempt) => Promise<boolean>): Promise<boolean> => {
		const modelRevision = submissionModel.capture();
		const attempt = submissionRunner.begin(target, pluginManager?.captureSubmissionInterceptors() ?? [], () => submissionMounted.current && submissionModel.isCurrent(modelRevision) && submissionLive.current.surfaceTarget === target.surfaceTarget && !!findSurfaceBoundary(target.surfaceTarget) && current());
		if (!attempt) return false;
		setPreparationError(undefined);
		try {
			const input = await attempt.finalize(async () => { await finishDictation(); return capture(); });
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
	const textTarget = (): Extract<PluginSubmissionTarget, { type: "text" }> | undefined => surfaceTarget ? { type: "text", sessionId: chatId, sessionKind: kind === "practice" ? "practice" : "teaching", surfaceTarget, channels: ["content"] } : undefined;
	const scrollContextRef = useRef<StickToBottomContext | null>(null);
	const sourceTextParts = useMemo(() => firstSourceTextParts(messages), [messages]);
	const newestTurnFrom = newestLearnerTurnFrom(messages);
	const sideEntries = useMemo(() => sideEntryPoints(nativeMessages, messages), [nativeMessages, messages]);
	// Layout is derived from window width and Transcript width (`--lh-column-width`),
	// never chosen manually: board mode (`components/column-track.tsx`) activates
	// once the window fits >= 2.5 columns; otherwise the single vertical column is used.
	const { appearance } = useAppearance();
	const columnGroups = useMemo(() => groupMessagesIntoColumns(messages), [messages]);
	// `null` before first measurement defaults to board mode so wide windows do not flash vertical.
	const [trackFits, setTrackFits] = useState<boolean | null>(null);
	// Resolved board column width in px (`boardColumnWidth`); `null` uses the CSS fallback.
	const [columnWidthPx, setColumnWidthPx] = useState<number | null>(null);
	const columnsMode = trackFits !== false;
	/* The card that just arrived, settling into its column (owner, 2026-11-29:
	   "a fast not jarring animation showing the question card answered snap to
	   the board or move to its position"). It does not fly across the screen —
	   the board pans right at the same moment, and two motions at once read as a
	   glitch. Instead the answered card lands where it belongs and dissolves
	   there in 500ms (app/globals.css .lh-answer-settle), while the dock folds away
	   underneath it. Only in column mode: the vertical column has no snap to
	/* Newly submitted answer card dissolving into its column (owner, 2026-11-29:
	   "a fast not jarring animation showing the question card answered snap to
	   the board or move to its position"). Opacity-only (`globals.css .lh-answer-settle`,
	   500ms) so it does not compete with the track panning right; column mode only. */
	const [settlingAnswer, setSettlingAnswer] = useState<string | null>(null);
	const answeredIds: string[] = messages
		.flatMap(m => m.parts)
		.map(part => (part.state === "output-available" && part.type.startsWith("tool-") && part.toolCallId ? part.toolCallId : null))
		.filter((id): id is string => typeof id === "string" && id.length > 0);
	const answeredKey = answeredIds.join("|");
	const answeredRef = useRef<Set<string>>(new Set(answeredIds));
	useEffect(() => {
		const known = answeredRef.current;
		const fresh = answeredIds.filter(id => !known.has(id));
		answeredRef.current = new Set(answeredIds);
		if (!columnsMode || fresh.length === 0) return;
		const newest = fresh[fresh.length - 1];
		if (!newest) return;
		setSettlingAnswer(newest);
		// Longer than the animation itself (app/globals.css: 500ms). Dropping the
		// class early would cut the fade off in the middle and snap the card to
		// full opacity — the animation only has to be present while it runs.
		const done = setTimeout(() => setSettlingAnswer(current => (current === newest ? null : current)), 700);
		return () => clearTimeout(done);
			// Keyed on `answeredKey` (a string) because `answeredIds` is a fresh array each render.
	}, [answeredKey, columnsMode]);

	// Latest layout decision (`true` = board, `false` = vertical) used to detect actual flips.
	const fitRef = useRef<boolean | null>(null);
	const firstFitRef = useRef(true);
	/* The layout swap dissolves rather than cuts (owner, 2026-11-29: "changing
	   layout should have a have everything fading (fade out fade in)"): the two
	   trees share no nodes, so the area fades out, is replaced, and fades back
	   in. Set on every decision change and cleared after the beat; the first
	   render is skipped so opening

	/* ONE global fade (owner, 2026-11-29: "simplify, to global fade not per
	   element"). The tree fades down, is replaced, and fades back in — no scrim,
	   no per-element waves, and the fade in starts in the same frame the new tree
	   is on screen.
	   It goes fully out and fully back in; the only way to make the swap itself
	/* Global dissolve across layout switches (owner, 2026-11-29: "changing layout
	   should have everything fading (fade out fade in)" / "simplify, to global fade
	   not per element"). Fades an opaque overlay in ("out"), swaps the tree at the
	   midpoint, then fades the overlay out ("in"). */
	const [layoutPhase, setLayoutPhase] = useState<"idle" | "out" | "in">("idle");
	// Timer IDs for the two halves of a transition (`out` = midpoint swap, `done` = fade-in end).
	const layoutBeatRef = useRef<{ out?: number; done?: number }>({});
	/* A flip is DEFERRED while the window edge is moving (owner + oracle,
	   2026-11-29). Blink commits the whole document's layer tree at once, so
	   mounting the board's ~7000px multicol surface mid-drag — fragmentation plus
	   rasterising the cull strip — holds the new tree until the GPU is done, and
	   the compositor keeps presenting the PREVIOUS frame pinned at the old window
	   width. That is what froze the top bar's chips: not their geometry (which was
	   always the window's, hence every measurement agreeing) but the pixels of a
	   whole stale frame. So while the edge moves, the current layout stays and
	/* Defer layout flips while the window edge is actively moving (owner + oracle,
	   2026-11-29): Blink commits the document's layer tree atomically, so mounting
	   a wide multi-column surface mid-drag stalls rasterization and leaves top-bar
	   chrome frozen on a previous-width frame. While dragging, keep the active
	   layout and update only its measure until `settle` fires. */
	const pendingFlipRef = useRef<{ next: boolean; columnWidth: number | null } | null>(null);
	/* Is a flip already paid for and waiting/drawing? While it is, the applied
	   state deliberately lags the latched decision, so a later measurement must
	   not "helpfully" switch the tree — that is what cancelled the fade in one
	   direction (owner, 2026-11-29: "works for column -> vertical but not the other
	/* Guards against non-flipping measure updates overriding the tree while a
	   fade beat is in progress (owner, 2026-11-29: "works for column -> vertical
	   but not the other way around"). */
	const beatInFlightRef = useRef(false);
	const resizingRef = useRef(false);
	const resizeIdleRef = useRef<number | undefined>(undefined);
	const startLayoutBeat = useCallback((apply: () => void) => {
		const beat = layoutBeatRef.current;
		beatInFlightRef.current = true;
		window.clearTimeout(beat.out);
		window.clearTimeout(beat.done);
		setLayoutPhase("out");
		beat.out = window.setTimeout(() => {
			// Deliberately NOT guarded on resizingRef (oracle suggested it; it broke
			// the switch outright). macOS keeps emitting resize events through the
			// window animation, so the guard was true at the swap on every flip and
			// threw the decision away instead of deferring it — the layout simply
			// never changed. The deferral that matters is the one in measure(); once
			// a beat has started the decision is already settled.
			apply();
			setLayoutPhase("in");
			// Outlive the CSS fade in (FADE_IN_MS), or the class is pulled
			// mid-dissolve and the layout snaps to full opacity.
			beat.done = window.setTimeout(() => {
				beatInFlightRef.current = false;
				setLayoutPhase("idle");
						// Outlive `FADE_IN_MS` so the overlay class is not cleared mid-dissolve.
			}, FADE_IN_MS + 400);
		}, FADE_OUT_MS);
	}, []);
	useEffect(() => () => {
		window.clearTimeout(layoutBeatRef.current.out);
		window.clearTimeout(layoutBeatRef.current.done);
		window.clearTimeout(resizeIdleRef.current);
	}, []);
	const widthRef = useRef(0);
	const columnRef = useRef(0);
	useLayoutEffect(() => {
			const host = sessionFindScopeRef.current;
		if (!host) return;
		const measure = () => {
			// Measure the window (`documentElement.clientWidth`), not the session pane,
			// so opening the sidebar or plan panel never flips layouts (owner,
			// 2026-11-28: "it counts to what the visible area is, it shouldn't").
			const width = Math.round(host.ownerDocument.documentElement.clientWidth);
			const rem = Number.parseFloat(getComputedStyle(host.ownerDocument.documentElement).fontSize) || 16;
			// Read `appearance.transcriptMaxWidth` directly because settings changes do
			// not trigger a window or host resize.
			const columnWidth = boardColumnWidth(appearance.transcriptMaxWidth, rem);
			const measured = columnWidth ?? 0;
			// Either input changing re-decides: the setting, or the area.
			if (width === widthRef.current && Math.round(measured) === columnRef.current) return;
			widthRef.current = width;
			columnRef.current = Math.round(measured);
			const padding = 4 * rem;
			// Board activates when `Full` is unset and the window holds >= 2.5 columns (owner, 2026-11-28).
			const next = columnWidth !== null && boardFits(width, columnWidth, padding);
			const previous = fitRef.current;
			fitRef.current = next;
			// Only play the fade beat when switching modes, not on same-mode resizes
			// (owner, 2026-11-29: "shouldnt play every time desktop is resized but only
			// when switching from vertical to column and vice versa").
			const flips = previous !== null && previous !== next;
			if (firstFitRef.current || !flips) {
				const first = firstFitRef.current;
				firstFitRef.current = false;
								// While a beat is in flight or pending, update only the measure so the
								// tree does not swap before the fade completes.
				if (!first && (beatInFlightRef.current || pendingFlipRef.current)) {
					startTransition(() => setColumnWidthPx(columnWidth === null ? null : Math.round(columnWidth)));
					return;
				}
				startTransition(() => {
					setColumnWidthPx(columnWidth === null ? null : Math.round(columnWidth));
					setTrackFits(next);
				});
				return;
			}
						// Commit synchronously at the beat's midpoint: wrapping this in `startTransition`
						// allowed React to defer the swap past the fade-in (owner, 2026-11-29:
						// "we lost fade in/out though").
			const apply = () => {
				flushSync(() => {
					setColumnWidthPx(columnWidth === null ? null : Math.round(columnWidth));
					setTrackFits(next);
				});
			};
						// While dragging, stash the flip for `settle()` once the edge stops moving.
			if (resizingRef.current) {
				pendingFlipRef.current = { next, columnWidth: columnWidth === null ? null : Math.round(columnWidth) };
				return;
			}
			startLayoutBeat(apply);
		};
		measure();
		// A panel opening resizes the host and a window resize does too; measure()
		// returns early when the window width and the setting are unchanged.
		/* ONE settle path (owner, 2026-11-29: "still not animating"). The window's
		   resize event and the observer's callback both mean "the edge is moving",
		   and each used to schedule its own timer — the observer's only cleared the
		   flag, so it overwrote the timer that was meant to apply the deferred flip
				/* Single shared settle timer for both `window.resize` and `ResizeObserver`
				   (owner, 2026-11-29: "still not animating"). Separate timers previously let
				   the observer overwrite the resize settle callback and drop `pendingFlipRef`. */
		const settle = () => {
			resizingRef.current = false;
			const pending = pendingFlipRef.current;
			if (!pending) return;
			pendingFlipRef.current = null;
			// The edge has stopped: now the switch can be paid for and seen.
			startLayoutBeat(() => {
				flushSync(() => {
					setColumnWidthPx(pending.columnWidth);
					setTrackFits(pending.next);
				});
			});
		};
		const noteResize = () => {
			resizingRef.current = true;
			window.clearTimeout(resizeIdleRef.current);
			resizeIdleRef.current = window.setTimeout(settle, RESIZE_SETTLE_MS);
		};
		const onResize = () => {
			noteResize();
			measure();
		};
		window.addEventListener("resize", onResize);
		if (typeof ResizeObserver === "undefined") return () => window.removeEventListener("resize", onResize);
				// Call `noteResize()` unconditionally rather than gating on window width:
				// macOS emits trailing resize events during window animations, and gating
				// starved the settle timer.
		const observer = new ResizeObserver(() => {
			// Any entry means the area is moving. Guarding this on the window width
			// (an oracle suggestion) starved the settle path — macOS keeps emitting
			// resize events through the window animation, and the flip was lost.
			noteResize();
			measure();
		});
		observer.observe(host);
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", onResize);
			window.clearTimeout(resizeIdleRef.current);
			resizingRef.current = false;
		};
	}, [appearance.transcriptMaxWidth]);


	// The reattach settled terminal → the sync-and-continue seam (below).
	setReattachSettled(() => reattachSettledRef.current());

	// A turn running server-side, attached to no live view of ours (navigate
	// away mid-turn, or a wake turn discovered mid-session): the reattach
	// stream is the primary channel (resumeStream — the same rendering path
	// as a live turn); this flag is the FALLBACK liveness source — it gates
	// the composer, shows the pre-first-chunk shimmer, and drives the 1500ms
	// record poll that adopts at settle if the stream can't attach.
	const [turnInFlight, setTurnInFlight] = useState(initiallyInFlight ?? false);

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
			if (!isInteractionScopeEligible(sessionFindScopeRef.current, controller)) return;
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
	const pluginDismissal = useRef({ canonicalMessages, reconciliation, stop, dismissPluginQuestion });
	pluginDismissal.current = { canonicalMessages, reconciliation, stop, dismissPluginQuestion };
	const closeAbortAsk = useCallback(() => { pluginAbortTarget.current = null; setAbortAsk(null); }, []);
	useEffect(() => {
		const onAbort = () => {
			if (!isInteractionScopeEligible(sessionFindScopeRef.current, controller)) return;
			const pluginQuestion = capturePluginQuestionDismissal(pluginDismissal.current.canonicalMessages);
			const target = escAbortTarget({
				abortAsk: abortAskRef.current !== null,
				sideThread: sideThreadOpenRef.current,
				mermaidFocus: mermaidFocusRef.current !== null || figureFocusRef.current !== null,
				planOpen: planOpenRef.current,
				setupOpen: setupOpenRef.current,
				pending: pendingRef.current !== null || pluginQuestion !== null,
				problem: activeProblemRef.current !== null,
				busy: busyRef.current,
			});
			if (target === "side-thread") closeSideThreadRef.current();
			else if (target === "question") { pluginAbortTarget.current = pluginQuestion; setAbortAsk("question"); }
			else if (target === "problem") setAbortAsk("problem");
			else if (target === "turn") setAbortAsk("turn");
			else if (target === "mermaid") setMermaidFocus(null);
			else if (target === "plan") setPlanOpen(false);
			// setup closes itself; null = nothing to do — both claimed.
		};
		window.addEventListener("lh:kbd-abort-turn", onAbort);
		return () => window.removeEventListener("lh:kbd-abort-turn", onAbort);
	}, [controller]);
	const confirmAbort = useCallback(
		(mode: AbortMode) => {
			const pluginQuestion = pluginAbortTarget.current;
			closeAbortAsk();
			if (mode === "question" && pluginQuestion) {
				confirmPluginQuestionDismissal(pluginQuestion, pluginDismissal.current);
				return;
			}
			if (mode === "turn") {
				abortInFlightTurn();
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
				return;
			}
			// The practice discard (owner, 2026-10-04): ask-style — the
			// silent marker route; the conclude synthesis rides the user's
			// next input. The composer returns immediately. Mid-turn the
			// discard also kills the running turn (same park + settle law).
			const problem = activeProblemRef.current;
			if (problem) {
				void dismissProblem(problem.toolCallId);
				if (busyRef.current) abortInFlightTurn();
			}
		},
		[abortInFlightTurn, dismissQuestion, dismissProblem, closeAbortAsk],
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
		if (!turnInFlight) continueIfOwed(initialMessages);
		// mount-only by design (turnInFlight read at initial value)
	}, []);

	const pendingPlugin = pendingPluginQuestionOf(canonicalMessages);
	const unreadablePlugin = pluginQuestionCallsOf(canonicalMessages).find(call => call.status === "unreadable");
	const pluginOwnsDock = !!pendingPlugin || !!unreadablePlugin;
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
	const activeProblem = activeProblemOf(nativeMessages);
	const activeProblemOccurrence = activeProblemOccurrenceOf(nativeMessages);
	const activeProblemRef = useRef(activeProblem);
	activeProblemRef.current = activeProblem;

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
			if (!problem) return;
			void send({ type: "thinking", problemCallId: problem.toolCallId, text });
		},
		[send],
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
	const requiresReveal = pendingPlugin ? pendingPlugin.variant === "teach" && pendingPlugin.input.type === "check" : pending !== null && questionNeedsReveal(pending.tool, pending.input, phaseAt3(messages));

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
	const phases = useMemo(() => phaseTimeline(messages), [messages]);

	const [composerDraftRevision, setComposerDraftRevision] = useState(0);
	/* The composer draft ref is synchronous, so sends and dictation flushes
	 * read the latest text without a parent render per input event. Explicit
	 * resets still bump a revision so the local field can sync. */
	const textRef = useRef("");
	const composerEditRevision = useRef(0);
	const applyText = useCallback((v: string) => {
		textRef.current = v; composerEditRevision.current++;
		setComposerDraftRevision((revision) => revision + 1);
	}, []);
	const recordComposerText = useCallback((v: string) => {
		textRef.current = v; composerEditRevision.current++;
	}, []);
	// Saved slot completeness is live, but the session's selected route
	// comes from its own ordinary model control, never today's Strong pin.
	const { catalog, configured, zeroKeys } = useModelSetup(initialConfigured);
	const catalogRef = useRef(catalog);
	catalogRef.current = catalog;
	const [selectedModel, setSelectedModel] = useState<string | undefined>();
	const recordSelectedModel = useCallback((model: string | undefined) => { submissionModel.observe(model); setSelectedModel(model); }, [submissionModel]);
	const [setupOpen, setSetupOpen] = useState(false);
	/** The last explicitly-sent draft (composer send): the
	 *  refusal flow restores it into the composer, where it waits for the
	 *  learner to re-send (Save never auto-sends, owner 2026-10-09).
	 *  Auto-continuations (probe answers) never set it — their refusal
	 *  opens recovery with no replay. */
	const draftRef = useRef<string | null>(null);
	const openingDraftRef = useRef<string | null>(null);
	const [openingError, setOpeningError] = useState(false);
	const openingMountedRef = useRef(false);
	useEffect(() => {
		openingMountedRef.current = true;
		return () => { openingMountedRef.current = false; };
	}, []);

	const builtinTarget = (question: QuestionData): Extract<PluginSubmissionTarget, { type: "answer" }> | undefined => {
		if (!surfaceTarget || !pending) return;
		return { type: "answer", sessionId: chatId, sessionKind: kind === "practice" ? "practice" : "teaching", surfaceTarget,
			channels: ["answer", "thinking", ...(requiresReveal ? ["readingThinking" as const] : [])],
			question: { ...toClientQuestion(question), occurrence: { messageId: pending.messageId, contentIndex: pending.contentIndex, toolCallId: pending.toolCallId, toolName: pending.tool }, ...(question.questionType ? { questionType: question.questionType } : {}) },
		};
	};
	const prepareBuiltin: PrepareBuiltinSubmission = ({ question, capture, isCurrent }: BuiltinSubmissionCapture) => {
		const target = builtinTarget(question), original = pending;
		if (!target || !original || busyRef.current || compacting) return;
		void runSubmission(target, () => {
			const raw = capture();
			saveQuestionDraft(original.key, { readingThinking: readingThinkingRef.current });
			return { type: "answer", answer: {
				...(raw.dontKnow !== undefined ? { dontKnow: raw.dontKnow } : {}), ...(raw.values !== undefined ? { values: raw.values } : {}),
				...(raw.other !== undefined ? { other: raw.other } : {}), ...(raw.text !== undefined ? { text: raw.text } : {}),
				...(raw.confidence !== undefined ? { confidence: raw.confidence } : {}), images: [],
			}, thinking: { text: raw.thinking ?? "", images: [] }, readingThinking: { text: requiresReveal ? readingThinkingRef.current : "", images: [] } };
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
			attempt.deliver();
			return send({ type: "answer", toolCallId: original.toolCallId, occurrence: target.question.occurrence, answer: { ...answer, ...(images ? { images } : {}) } }, attempt.accepted, original.key, attempt.refused);
		});
	};
	const thinkingTarget = (): Extract<PluginSubmissionTarget, { type: "thinking" }> | undefined => {
		const occurrence = activeProblemOccurrenceOf(nativeMessages);
		if (!surfaceTarget || !activeProblem || activeProblem.pluginProblem || !occurrence) return;
		return { type: "thinking", sessionId: chatId, sessionKind: kind === "practice" ? "practice" : "teaching", surfaceTarget, channels: ["content"], problem: { occurrence, statement: (activeProblem.input as { statement: string }).statement } };
	};
	const prepareThinking: PrepareThinkingSubmission = (capture, clear) => {
		const target = thinkingTarget();
		if (!target || busyRef.current || compacting) return;
		let captured = "";
		void runSubmission(target, () => ({ type: "thinking", content: { text: captured = capture(), images: [] } }), () => !busyRef.current && JSON.stringify(activeProblemOccurrenceOf(submissionLive.current.nativeMessages)) === JSON.stringify(target.problem.occurrence), async (prepared, attempt) => {
			if (prepared.type !== "thinking") return false;
			if (!prepared.content.text.trim() && !prepared.content.images.length) throw new Error("Thinking text or images are required. Your input has been kept.");
			attempt.deliver();
			return send({ type: "thinking", problemCallId: target.problem.occurrence.toolCallId, occurrence: target.problem.occurrence, text: prepared.content.text, ...(prepared.content.images.length ? { images: prepared.content.images.map(image => ({ ...image })) } : {}) }, () => { clear(captured); attempt.accepted(); }, undefined, attempt.refused);
		});
	};
	const pluginProblemTarget = (): Extract<PluginSubmissionTarget, { type: "plugin-problem-submission" }> | undefined => {
		const original = activeProblem?.pluginProblem, occurrence = activeProblemOccurrence;
		if (!surfaceTarget || !original || !occurrence) return;
		return { type: "plugin-problem-submission", sessionId: chatId, sessionKind: "practice", surfaceTarget,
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
		return { type: "plugin-question-answer", sessionId: chatId, sessionKind: kind === "practice" ? "practice" : "teaching", surfaceTarget,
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
	const prepareText = (supplied?: string, openingAccepted?: () => void, beforePost?: (captured: string) => boolean) => {
		const target = textTarget();
		if (!target || pendingRef.current || pluginOwnsDock || activeProblemRef.current || compacting) return Promise.resolve(false);
		if (!busyRef.current && zeroKeys) { setSetupOpen(true); return Promise.resolve(false); }
		if (!busyRef.current && selectedModelUnavailable(catalog, selectedModel)) { openModelPicker(); return Promise.resolve(false); }
		let captured = "", capturedRevision = 0;
		return runSubmission(target, () => { capturedRevision = composerEditRevision.current; return { type: "text", content: { text: captured = supplied ?? textRef.current.trim(), images: [] } }; }, () => submissionLive.current.ready && !pendingQuestionOf(submissionLive.current.nativeMessages) && !pendingPluginQuestionOf(submissionLive.current.nativeMessages) && !activeProblemOf(submissionLive.current.nativeMessages), async (prepared, attempt) => {
			if (prepared.type !== "text") return false;
			if (!prepared.content.text.trim() && !prepared.content.images.length) throw new Error("Message text or images are required. Your input has been kept.");
			if (beforePost && !beforePost(captured)) { attempt.cancel(); return false; }
			draftRef.current = captured;
			const accepted = () => { if (composerEditRevision.current === capturedRevision && textRef.current.trim() === captured) applyText(""); openingAccepted?.(); attempt.accepted(); };
			attempt.deliver();
			if (busyRef.current) return steer(prepared.content.text, prepared.content.images, accepted, attempt.refused);
			return send({ type: "text", text: prepared.content.text, ...(prepared.content.images.length ? { images: prepared.content.images.map(image => ({ ...image })) } : {}) }, accepted, undefined, attempt.refused);
		});
	};

	const deliverOpeningPrompt = (prompt: string, captureNative = false) => {
		let submitted = prompt;
		openingDraftRef.current = prompt;
		// Persist uncertainty BEFORE the POST: another mount must restore,
		// not race the still-arriving request. No storage means no auto-send.
		if (!stashOpeningPrompt(chatId, prompt, true)) {
			applyText(prompt);
			setOpeningError(true);
			return;
		}
		setOpeningError(false);
		draftRef.current = prompt; // The existing 503 flow must restore it too.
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

	const sentInitial = useRef(false);
	useEffect(() => {
		if (sentInitial.current || !surfaceTarget) return;
		return scheduleOpeningSubmission(
			() => !sentInitial.current && submissionMounted.current && submissionLive.current.surfaceTarget === surfaceTarget && !!findSurfaceBoundary(surfaceTarget),
			() => {
				sentInitial.current = true;
				const entry = readOpeningPromptEntry(chatId);
				const prompt = initialPrompt || entry?.text; // Legacy links still work.
				if (!initialPromptOwed(initialMessages, prompt)) {
					if (initialMessages.some(m => m.role === "user" || m.role === "assistant")) clearOpeningPrompt(chatId);
					return;
				}
				openingDraftRef.current = prompt!;
				if (entry?.attempted || initiallyInFlight) {
					applyText(prompt!); // Interrupted start: the learner explicitly resends.
					return;
				}
				deliverOpeningPrompt(prompt!);
			},
		);
	}, [chatId, initialPrompt, initialMessages, initiallyInFlight, surfaceTarget, deliverOpeningPrompt, applyText]);

	useEffect(() => {
		if (!hasConfirmedConversation) return;
		clearOpeningPrompt(chatId);
		// A later canonical read may confirm a lost acknowledgment. Clear
		// only the unchanged recovered draft, never the learner's newer work.
		const opening = openingDraftRef.current;
		if (opening !== null && textRef.current === opening) applyText("");
		if (draftRef.current === opening) draftRef.current = null;
		openingDraftRef.current = null;
		setOpeningError(false);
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
		disabled: pluginOwnsDock && !pluginMicAvailable,
	});
	const dictation: Dictation = { ...recording,
		phase: recording.destinationId === "main" ? recording.phase : "idle",
		active: recording.destinationId === "main" && recording.active,
		error: recording.destinationId === "main" ? recording.error : null,
		blocked: recording.destinationId !== "main" && recording.active,
	};
	/* When a dictation run ends, the bare composer takes focus (owner
	 * 2026-10-01) — the hands are already on the keyboard from the stop.
	 * Falling edge of `active` only (idle→idle never focuses), and ONLY the
	 * composer: with a question pending the Composer is unmounted, the ref
	 * is null, and the thinking field is left alone by design. */
	const dictationWasActiveRef = useRef(false);
	const composerInputRef = useRef<HTMLDivElement>(null);

	// CITE (2026-10-31): selected tutor text → a citation chip in the
	// composer, then its comment popover. The transcript's scroll element
	// arrives late (StickToBottom attaches it), so it is reported up.
	const [transcriptElement, setTranscriptElement] = useState<HTMLElement | null>(null);
	/* The board's right end — "latest" — tracked here because the jump-to-latest
	   disc lives at the window's edge, outside the track (owner, 2026-11-29:
	   "jump to latest should be moved to right side middle edge replaced by black
	/* Tracks whether the board is scrolled to its rightmost pane so the
	   window-level jump-to-latest control knows when more content lies to the right
	   (owner, 2026-11-29: "jump to latest should be moved to right side middle edge
	   replaced by black circle with white arrow pointing right"). */
	const [boardAtEnd, setBoardAtEnd] = useState(true);
	useEffect(() => {
		if (!columnsMode || !transcriptElement) return;
		const track = transcriptElement;
		const onScroll = () => setBoardAtEnd(columnAtRightEnd(track));
		onScroll();
		track.addEventListener("scroll", onScroll, { passive: true });
		return () => track.removeEventListener("scroll", onScroll);
	}, [columnsMode, transcriptElement]);
	/* The arrow hides like the dock (owner, 2026-11-29: "hide arrow same way as
	   dock, so hovering mouse close by brings it up"): it is painted only while
	   the pointer is at the middle of the right edge, and stays mounted so it can
	/* Expands the right-edge dot into the jump-to-latest circle when the pointer
	   nears the middle of the right edge (owner, 2026-11-29: "hide arrow same way
	   as dock, so hovering mouse close by brings it up"). */
	const [arrowNear, setArrowNear] = useState(false);
	useEffect(() => {
		if (!columnsMode) return;
		const onMove = (event: MouseEvent) => setArrowNear(
			event.clientX >= window.innerWidth - 240 && Math.abs(event.clientY - window.innerHeight / 2) <= 240,
		);
		window.addEventListener("mousemove", onMove, { passive: true });
		return () => window.removeEventListener("mousemove", onMove);
	}, [columnsMode]);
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
	});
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
	const selectionActions = useMemo(() => [citeAction, ...sideActions], [citeAction, sideActions]);
	const router = useRouter();
	const transcriptElementRef = useRef<HTMLElement | null>(null);
	transcriptElementRef.current = transcriptElement;
	const citationActions = useMemo<CitationActions>(() => ({
		editComment: (citation, source) => setCitationEdit({ citation, link: source.link, start: source.start, host: source.host, input: source.host.closest<HTMLElement>("[data-file-path-input]") ?? undefined }),
		openSource: (citation) => {
			const context = scrollContextRef.current;
			revealCitationSource({
				transcript: transcriptElementRef.current,
				scroll: context ? { scrollRef: context.scrollRef, stopScroll: context.stopScroll } : null,
				citation,
				currentChatId: chatId,
				navigate: (href) => router.push(href),
			});
		},
	}), [chatId, router]);
	useEffect(() => {
		if (dictation.active) {
			dictationWasActiveRef.current = true;
		} else if (dictationWasActiveRef.current) {
			dictationWasActiveRef.current = false;
			// Do not steal focus from a helper or a newer interaction owner.
			if (!document.activeElement?.closest('[data-testid="side-thread"]') && isInteractionScopeEligible(composerInputRef.current, controller)) composerInputRef.current!.focus();
		}
	}, [dictation.active, controller]);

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
	const retryable = !pluginOwnsDock && (status === "ready" || status === "error") && !busy && !compacting && endsInFailedTurn(nativeMessages);
	const retryFailedTurn = () => retryFailedResponse(send, draftRef);
	const sendAllowed = !pluginOwnsDock && reconciliation === "ready" && !pending && !activeProblem && !compacting && !submissionRunner.occupied;
	const pendingTextTarget = textTarget();
	const pendingTextInput = !!pendingTextTarget && !!pluginManager?.hasPendingSubmissionInput(pendingTextTarget);
	const pendingThinkingTarget = thinkingTarget();
	const pendingThinkingInput = !!pendingThinkingTarget && !!pluginManager?.hasPendingSubmissionInput(pendingThinkingTarget);

	/* THE PRACTICE PAUSE (owner round 16): between problems — practice
	 * kind, nothing active, nothing in flight, and at least one problem
	 * has ever been posed (the fresh session's opening turn is owed, not
	 * the move-on). Enter-on-empty and the Next chip both key on it. */
	const nextReady =
		kind === "practice" &&
		!pending &&
		!pluginOwnsDock &&
		!activeProblem &&
		!compacting &&
		!busy &&
		nativeMessages.some(
			(m) => m.role === "assistant" && m.content.some(
					(b, contentIndex) => b.type === "toolCall" && !!practiceProblemForCall(nativeMessages, { messageId: m.id, contentIndex, toolCallId: b.id, toolName: b.name }),
				),
		);
	const sendNext = useCallback(() => {
		if (!nextReady || submissionRunner.occupied) return;
		if (pendingTextInput) { void prepareText(); return; }
		void send({ type: "next" });
	}, [nextReady, send, submissionRunner, pendingTextInput]);

	/* ENTER FROM ANYWHERE (owner round 16 refinement, 2026-10-06 —
	 * keyboard-first): the move-on must not require composer focus. The
	 * window-level Enter (typing surfaces and buttons excluded — a
	 * focused composer/button keeps its own lane, so no double fire)
	 * fires the signal from body focus, a scroll, anywhere. sendNext
	 * self-guards on nextReady, so the listener is inert outside the
	 * pause — the dock-mounted listeners are gone by then (docks unmount
	 * when nothing is active; the two never overlap). */
	useEnterSubmits(sendNext, sessionFindScopeRef);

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
		continueIfOwed(record.messages);
	}, [readRecord, continueIfOwed]);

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

	// The live plan popup (wave 4): opened by any transcript plan block, the
	// top-bar plan chip, and the dock band's marginalia.
	const [planOpen, setPlanOpen] = useState(false);
	// Real plan presence — gates the marginalia's clickable flank. A JSX
	// element is always truthy; gating on the node alone mounted a phantom
	// (invisible, clickable) button in the bottom-right whenever a question
	// was pending with no plan yet (owner report, UI round 2026-10-01).
	const hasPlan = useMemo(() => planExists(messages), [messages]);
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
	const [figureFocus, setFigureFocus] = useState<{ svg: string; inverted: boolean } | { image: SessionImage } | null>(null);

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
	const setupOpenRef = useRef(setupOpen);
	setupOpenRef.current = setupOpen;
	// The session's live plan (drives the top-bar chip; the marginalia
	// derives its own from the same transcript).
	const planTree = useMemo(() => latestTree(messages), [messages]);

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
	// 208 ≈ gradient(96) + composer block(~112): the SSR/pre-hydration
	// guess so the static paint has a sane tail. The first layout effect
	// replaces it with the measured truth before paint.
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
	const [jobs, setJobs] = useState<JobRecord[]>([]);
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
			const data = (await res.json()) as { jobs?: JobRecord[]; turnInFlight?: boolean };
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
		if (!isInteractionScopeEligible(sessionFindScopeRef.current, controller) || submissionRunner.occupied) return;
		if (openingDraftRef.current !== null) { deliverOpeningPrompt(textRef.current.trim(), true); return; }
		void prepareText();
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

	const readViewInput = (): PluginSessionViewInput => {
		const expected = pendingPlugin?.occurrence ?? unreadablePlugin?.occurrence
			?? (pending ? { messageId: pending.messageId, contentIndex: pending.contentIndex, toolCallId: pending.toolCallId, toolName: pending.tool } : undefined) ?? activeProblemOccurrence;
		if (!expected && !unreadablePlugin) return textTarget()!;
		const current = inputViewReader.current?.();
		const occurrence = current?.type === "answer" || current?.type === "plugin-question-answer" ? current.question.occurrence
			: current?.type === "thinking" || current?.type === "plugin-problem-submission" ? current.problem.occurrence : current?.type === "unavailable" ? current.occurrence : undefined;
		if (current && current.type !== "text" && expected && occurrence && pluginQuestionOccurrenceKey(expected) === pluginQuestionOccurrenceKey(occurrence)) return current;
		return { type: "unavailable", ...(expected ? { occurrence: expected } : {}), expanded: false, revealed: false };
	};
	const actionContext = () => surfaceTarget ? createPluginSessionActionContext({ placement: "top-bar", surface: "session", sessionId: chatId, kind: kind === "practice" ? "practice" : "teaching", surfaceTarget }, () => {
		if (!submissionMounted.current || submissionLive.current.surfaceTarget !== surfaceTarget) throw new Error("This session view is no longer active.");
		return {
			sessionId: chatId, kind: kind === "practice" ? "practice" : "teaching", title: titleText,
			messages: nativeMessages, transcript: messages, status, reconciliation, busy, compacting,
			phase: kind === "practice" ? "practice" : phases.at(-1) ?? "probe", contextTokens,
			queuedSteers: visibleQueuedSteers(steerQueue, nativeMessages), composer: { text: textRef.current },
			input: readViewInput(),
		};
	}) : undefined;
	const captureActionContext = () => {
		if (!submissionMounted.current || !surfaceTarget || !findSurfaceBoundary(surfaceTarget)) return;
		const captured = actionContext();
		if (captured) void captured.view; // Detach once at invocation, not after plugin awaits.
		return captured;
	};

	usePluginShortcutPage(`/chat/${encodeURIComponent(chatId)}`, captureActionContext);


	// Shared transcript pieces: vertical mode renders rows inside `Conversation`
	// with a flow-space tail spacer; board mode groups the same rows into panes
	// inside `ColumnTrack` with `DockOverlay` floating outside the track.
	const transcriptEmpty = (
		<ConversationEmptyState
			title="New session"
			description="The teacher will open by probing what you already know."
		/>
	);
	// Live turn status and errors appended to the end of the transcript (or newest board pane).
	const transcriptTail = (
		<>
			{/* THE placeholder, ACTION-gated (owner, optimistic round 3, 2026-10-02):
			    spinner + shimmered Thinking… from the instant of any action that
			    produces tokens — send, answer, session start, reattach (status flips
			    to submitted SYNCHRONOUSLY with the action) — until the turn's first
			    APPLIED event, where the stream takes over with the same look: an
			    arrived-but-empty message renders the thinking ROW (view.ts projects
			    one empty reasoning part), so submitted ⟺ placeholder and streaming ⟺
			    a rendered row, mutually exclusive by construction. Protocol events
			    (agent_start) apply nothing and release nothing — the placeholder
			    covers the whole provider-connect gap. Optional plugin grading/
			    processing uses EVALUATING… until its POST acknowledges; this changes
			    only the wording, never the action or stream gates. turnInFlight: the
			    same state entered by external discovery (wake) / the poll fallback.
			    Never collapsible itself. */}
			{/* Compaction (owner round 15): the same register as the thinking
			    placeholder — a visible session-wide state while the summarizer holds
			    the model gate. Mutually exclusive with the THINKING placeholder by
			    construction (the gate sits BEFORE beginTurn; the settle kick runs
			    after endTurn). */}
			{compacting && (
				<span className="flex items-center gap-2 font-ui text-xs font-medium uppercase tracking-wide text-muted-foreground">
					<BrailleSpinner label="Compacting context" />
					<Shimmer duration={1}>COMPACTING CONTEXT…</Shimmer>
				</span>
			)}
			{(status === "submitted" || turnInFlight) && (
				<PendingTurnIndicator evaluating={evaluating} />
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
		</>
	);
	// One row renderer for both layouts: the vertical column renders the rows in
	// order, column mode renders the same rows inside panes.
	const renderTranscriptRow = (m: LhViewMessage, mi: number) => (
		m.role === "user" && isSubagentSteer(m) ? (
			// Sub-agent delivery (wake-pipeline steer): NO message bubble — the
			// artifact card sits in the transcript column directly, full width
			// and centered like the teacher's artifacts (contracts.ts "THE ASYNC
			// PROTOCOL" §4). Key fallback: legacy transcripts (pre id-hygiene)
			// can still hold empty ids — the index keeps keys unique for them.
			<SubagentSteerCard key={m.id || `m-${mi}`} message={m} />
		) : isProbeHandoff(m) ? (
		// The probe→teach handoff wake (custom-message scheme): the
		// PLANNING DIVIDER IS the seam (owner ruling 2026-09-26 — it
		// replaced the "Preparing your plan…" system line; the marker
		// renders in the right spot by record construction, so the old
		// fold-based divider — which floated to the transcript top once
		// Wave D grouping merged the whole probe into one giant
		// assistant group — is gone). Never a user bubble: the wake is
		// scaffolding; the model-facing instruction lives in the adapter.
		<PhaseDivider key={m.id || `m-${mi}`} phase="plan" />
		) : m.role === "user" && m.parts.length > 0 && m.parts.every((p) => p.type.startsWith("data-")) ? (
		// Marker cards (custom messages, 2026-10-04): user-side
		// scaffolding — the graph-context pick, the practice
		// thinking trace — render as cards in the transcript
		// column directly, NO chat bubble (the subagent-steer
		// precedent). The user branch below renders text only;
		// without this hoist a data-only message read as an
		// EMPTY bubble (owner report, 2026-10-04).
		<Fragment key={m.id || `m-${mi}`}>
			{m.parts.map((part, pi) => {
				switch (part.type) {
					case "data-graph-context":
						return <GraphContextCard key={pi} data={part.data as GraphContextData} />;
					case "data-compaction":
						return <CompactionMomentDivider key={pi} data={part.data as CompactionDividerData} />;
					case "data-compaction-cut":
						return <CompactionCutDivider key={pi} data={part.data as CompactionDividerData} />;
					case "data-plugin-problem-submission": {
						const submitted = readPluginProblemSubmission(part.data);
						return <PluginProblemSubmitted key={pi} data={part.data} snapshot={submitted ? pluginProblemById(nativeMessages, submitted.problemId) : null} chatId={chatId} />;
					}
					case "data-practice-thinking":
						return <ThinkingCard key={pi} data={part.data as PracticeThinkingData} />;
					case "data-practice-next":
						// The learner's move-on signal (owner round 16): a compact
						// centered mono-caps line — chrome, the dismissal register.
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
			{/* THE INFERRED TEACH SEAM (owner ruling 2026-09-26, the verdict
			death): teaching begins where the FIRST nodeId-tagged quiz is
			posed — the fold (phaseTimeline, the same derivation the phase chip
			reads) flips to teach exactly AT this assistant group. STEP-LEVEL
			since owner round 8 (2026-10-05 — the stacked-dividers bug): the
			plan presentation often lives in the SAME message, an earlier
			provider step than the quiz call, and the old message-level seam
			drew this divider before the plan too (Planning and Teaching
			stacked back-to-back, nothing between). teachStepIndex finds the
			step boundary governing the flip call: -1 = the message's first
			step → prepend before the whole block (this branch); a later
			index → the divider renders AT that part boundary in the loop
			below (replacing the plain step hairline — a labeled phase rule
			supersedes it). The boundary check (this index flips, the
			previous didn't) still guarantees exactly ONE divider per session.
			PREPENDED, never a replacement branch: the teach group is a real
			message with content — a replacement ternary swallowed the entire
			first lesson block (the Lacan session, 2026-09-27). */}
			{m.role === "assistant" &&
			mi > 0 &&
			phases[mi] === "teach" &&
			phases[mi - 1] !== "teach" &&
			teachStepIndex(m.parts) === -1 ? (
				<PhaseDivider key={`teach-${m.id || `m-${mi}`}`} phase="teach" />
			) : null}
			{m.role === "user" ? (
				/* THE DOCUMENT ROW (owner round, 2026-10-05): no right-aligned
				    bubble — the transcript reads as a document. User text is a
				    full-width quote block: muted "You" label, muted rail,
				    FULL-opacity text (learner words are content, not whisper).
				    Distinguished from user thinking at a glance: thinking is
				    collapsed + 50% italic; this is upright and present.
				    User text renders plain — the model's LaTeX pipeline is not
				    applied to learner-authored text ($ stays $, no surprises).
				    Rendered WITHOUT the Message wrapper — that is the bubble. */
					<div
				data-testid="user-message"
				data-older-transcript-row={mi < newestTurnFrom ? "" : undefined}
				/* THE DOCUMENT, ALL-IN (owner rounds two+three, 2026-10-07):
				    no chat side — the user message is a full-width card-color
				    BAND, the IDENTICAL geometry as the thinking rows: 5px band
				    padding, the left gap matches it, the rail fills the 3ch
				    inset (the band is the authorship mark against the agent's
				    transparent prose). The "You" label stays — one register
				    with the thinking labels. */
				className="my-2 w-full border-l-[calc(3ch-14px)] border-muted-foreground/30 bg-card py-1 pl-[14px] pr-4 font-ui text-xs"
			>
						{/* The rail GROUPS (owner round 4, 2026-10-05): the YOU heading
						    sits INSIDE the rail, same mono-xs register and same 1ch
						    rail as the thinking rows — one quote geometry. */}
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
						if (part.pluginProblem) return <ProblemCard key={pi} part={{ ...part, state: part.state ?? "input-available", toolCallId: part.toolCallId ?? "" }} />;
						if (part.pluginQuestion) return <PluginQuestionPart key={pi} part={part} chatId={chatId} />;
						const isLastPart = mi === messages.length - 1 && pi === m.parts.length - 1;
						// The step boundary where teaching begins (round 8): when
						// the teach flip happens in a LATER step, its PhaseDivider
						// replaces this boundary's plain hairline.
						const teachBoundary =
							m.role === "assistant" &&
							mi > 0 &&
							phases[mi] === "teach" &&
							phases[mi - 1] !== "teach" &&
							teachStepIndex(m.parts) === pi;
						// A tool call that errored BACK TO THE AGENT (validation
						// failure, malformed args) is invisible work — the agent
						// reads the error and retries. Owner ruling 2026-09-26:
						// surface the retry loop as one quiet line, any tool,
						// instead of silence (question tools used to render null,
						// so a flailing quiz loop read as a stall). Aborts are
						// terminal — nothing retries — so they stay silent.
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
										<MessageResponse>{part.text}</MessageResponse>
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
								return <Fragment key={`step-${pi}`}>
									{renderSideEntry(sideEntries.get(m.id)?.get(pi))}
									{teachBoundary ? <PhaseDivider phase="teach" /> : pi > 0 ? <Separator className="my-3" /> : null}
								</Fragment>;
															// Frozen plan snapshot rendered as carried (never re-derived).
															// Board panes show the compact card; the full DAG opens in the popup.
							case "data-plan-block":
								// The plan in the chat (wave 4): a frozen snapshot
								// block — rendered as carried, never re-derived. In the
								// column layout a pane shows only the compact card; its
								// diagram belongs to the centered popup.
								return (
									<PlanBlock
										key={pi}
										data={part.data as PlanBlockData}
										onOpen={() => setPlanOpen(true)}
										compact={columnsMode}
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
								// Pending/streaming questions live in the dock, not the
								// transcript; answered ones render as graded records.
								if (part.state === "output-available") {
									return (
										<AnsweredCard key={pi} answer={part.output as QuestionAnswerData} input={part.input} toolCallId={part.toolCallId} className={part.toolCallId && part.toolCallId === settlingAnswer ? "lh-answer-settle" : undefined} />
									);
								}
								return null;
							}
							default: {
								// Built-in presentation stays authoritative; plugin renderers
								// extend only the generic native-tool fallback slot.
								if (part.type.startsWith("tool-")) return <ToolPartRenderer key={pi} part={part} />;
								return null;
							}
						}
					})}
				</MessageContent>
				{m.role === "assistant" && renderSideEntry(sideEntries.get(m.id)?.get(m.parts.length))}
			</Message>
			)}
		</Fragment>
		)
	);
	// Shared floating dock for both layouts; plan marginalia flanks open questions in both modes.
	const dockOverlay = (
		<DockOverlay
			/* Floating plate in both layouts (owner, 2026-11-29: "it has gradient
			   everywhere at bottom and locks scrolling. this should be changed to
			   behave like question dock") so a pending question never locks scrolling
			   across the whole window width. */
			overBoard
			onExpandedChange={boardQuestionOpen.set}
			atBoardEnd={boardAtEnd}
			hideWhenAway={columnsMode}
			viewReader={inputViewReader}
			viewTargets={surfaceTarget ? { text: textTarget()!, answer: builtinTarget, thinking: thinkingTarget(), pluginQuestion: pluginQuestionTarget(), pluginProblem: pluginProblemTarget() } : undefined}
			pending={pending}
			onPrepareBuiltin={prepareBuiltin}
			onBuiltinPendingInput={question => { const target = builtinTarget(question); return !!target && !!pluginManager?.hasPendingSubmissionInput(target); }}
			onPrepareThinking={prepareThinking}
			pendingThinkingInput={pendingThinkingInput}
			onPreparePluginQuestion={preparePluginQuestion}
			preparing={submissionRunner.occupied}
			preparationStatus={<>
				{preparationError && <p role="alert" className="px-4 py-2 text-sm text-destructive">{preparationError}</p>}
			</>}
			pluginQuestion={pendingPlugin}
			pluginDraft={pendingPlugin ? pluginQuestionDraft(pendingPlugin) : undefined}
			pluginAvailable={!!pendingPlugin && pluginQuestionAvailability?.questionId === pendingPlugin.questionId && pluginQuestionAvailability.status === "available"}
			pluginReady={!busy && !compacting && reconciliation === "ready"}
			onPluginMicAvailable={setPluginMicAvailable}
			onPluginSend={send}
			onPluginDismiss={() => pendingPlugin ? dismissPluginQuestion(pendingPlugin.occurrence, pendingPlugin.questionId) : unreadablePlugin ? dismissPluginQuestion(unreadablePlugin.occurrence, unreadablePlugin.annotation.status === "unreadable" ? unreadablePlugin.annotation.identity?.questionId : undefined) : Promise.resolve()}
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
				ready: !busy && !compacting && reconciliation === "ready", reconciliation: activeProblemOf(canonicalMessages)?.pluginProblem?.problemId === activeProblem.pluginProblem.problemId ? reconciliation : "syncing",
				prepareSubmission: preparePluginProblem, send, preparing: submissionRunner.occupied, compactionRunning: compacting, onEscape: dictation.cancel,
			} : undefined}
			compactionRunning={compacting}
			onSubmitThinking={submitThinking}
			chatId={chatId}
			onModelChange={recordSelectedModel}
			/* The plan in the dock's flank, to the right of the shell, in BOTH
			   layouts (owner, 2026-11-29: "display plan to the right of question just
			   like vertical layout"): the board now draws the dock with the vertical
			   geometry, so the flank it already knows how to place is the right
			/* Render plan marginalia to the right of the dock in both layouts
			               (owner, 2026-11-29: "display plan to the right of question just like
			               vertical layout"). */
			plan={hasPlan ? <PlanMarginalia messages={messages} /> : undefined}
			onOpenPlan={() => setPlanOpen(true)}
			requiresReveal={requiresReveal}
			readingThinking={readingThinkingSeed.value}
			readingThinkingRevision={readingThinkingSeed.revision}
			onReadingThinking={(value) => { applyReadingThinking(value); if (pendingPlugin) pluginQuestionDraft(pendingPlugin).readingThinking = value; }}
			phase={phases.at(-1) ?? "probe"}
			turns={turns}
			contextTokens={contextTokens}
			cliContextWindow={cliContextWindowOf(nativeMessages)}
			pricing={pricing}
			onReserve={setDockReserve}
			dictationSlot={<DictationBar dictation={dictation} disabled={pluginOwnsDock && !pluginMicAvailable} />}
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
					// Stop aborts ANY in-flight turn (stream-reattach wave): the
					// square renders while a reattached/wake turn runs too — the
					// abort channel kills it server-side; stop() alone would
					// only detach our view.
					busy={busy}
					value={textRef.current}
					pendingInput={pendingTextInput}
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
					placeholder={nextReady ? "Ask anything, or press Enter for the next one." : undefined}
				/>
			}
			onSubmitAnswer={(output) => {
				if (!pending) return;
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
	);

	// Provides the `StickToBottomContext` (`scrollRef`, `isAtBottom`) expected by
	// `DockOverlay` when mounted outside `Conversation` in board mode.
	const columnDock = (
		<Conversation className="h-full w-full" role="region" aria-label="Composer" initial="instant">
			{(context) => (
				<>
					<div ref={context.scrollRef} aria-hidden="true" className="h-full w-full overflow-y-auto" />
					{dockOverlay}
				</>
			)}
		</Conversation>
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
		{/* The session surface: the transcript column (header + scroller) and
		    the plan-tree panel as full-height SIBLINGS — the panel spans top to
		    bottom exactly like the left sidebar, and the header (name + phase
		    chip) spans from the left sidebar's edge to the panel's edge. The
		    dock overlays the column bottom (outside the scroller); a spacer in
		    the transcript reserves its height. data-session-surface scopes the
		    session's reading rules (no-wrap inline code/math, globals.css). */}
		<div data-session-surface="" className="flex h-dvh">
			<div className="flex min-w-0 flex-1 flex-col">
				{/* The top bar is its own block (owner, top-fade round 4): in flow
				    above the scroller on the plain page background — no gradient. Its
				    bottom outline (border-b border-border) matches the one that
				    separates the left sidebar — same width, same color (owner, r5).
				    h-15 (60px), not py-2: the toggle (a size-9 icon button) renders
				    only while the sidebar is CLOSED — an auto-height row would
				    collapse when it disappears and slide the title + chip up.
				    60px is an ALIGNMENT, not just a size: it equals the sidebar's
				    LH wordmark band, so the header's border-b continues that
				    band's bottom edge as one line across the app (owner, round 6). */}
				<TopBar
					// While renaming the bar is NOT a drag surface: app-region:drag
					// would eat the mousedown, so click-to-escape (below) could
					// never fire. Rename mode is interactive mode (owner ask) —
					// TopBar's one escape hatch.
					drag={!renaming}
					onMouseDown={(e) => {
						// Escape hitbox: any mousedown outside the input itself blurs
						// it, running the existing onBlur commit path. The input is
						// shrink-to-fit (field-sizing), so the rest of the bar is
						// this spacer + inert chips — all click-to-exit (owner ask).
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
					{/* The plan chip (owner, plan-placement round): session-level
					    structure beside the phase chip — access to the full-DAG popup
					    at every width; the marginalia is the wide-screen glance view. */}
					{planTree && (
						<Hint label={planOpen ? "Close the plan" : "Open the full plan"} side="bottom">
							<button
								type="button"
								data-testid="plan-chip"
								aria-expanded={planOpen}
								onClick={(e) => {
									blurAfterPointerClick(e);
									setPlanOpen((open) => !open);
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
					{/* The extraction ring (owner-locked redesign, 2026-09-24): fills
					    with uncovered vs the chunk threshold, pulses while a run is in
					    flight, vanishes when the graph is off. Click → the exact
					    numbers. Before the phase label — the chips cluster right. */}
					{/* Practice (owner, 2026-10-04): the coverage ring hides —
				    practice never extracts, so an ever-filling ring with no
				    run behind it would lie. */}
					{kind !== "practice" && <CoverageRing chatId={chatId} refreshKey={coverageTick} />}
					{/* Practice sessions: no phase arc — a quiet Practice tag
					    instead of the phase chip. */}
					{kind === "practice" ? (
						<span
							data-testid="phase-chip"
							data-phase="practice"
							aria-hidden="true"
							className="pointer-events-none flex shrink-0 select-none items-center gap-1 text-xs font-medium uppercase tracking-wide text-muted-foreground"
						>
							<DumbbellIcon className="size-3" />
							Practice
						</span>
					) : (
						<PhaseChip phase={phases.at(-1) ?? "probe"} />
					)}
					<PluginSessionTopBarActions readContext={actionContext} captureContext={captureActionContext} refreshRef={refreshPluginActions} />
				</TopBar>

				<SessionFind scopeRef={sessionFindScopeRef} scrollContextRef={scrollContextRef} />
				<div ref={sessionFindScopeRef} className="relative flex min-h-0 flex-1">
				{/* Opaque overlay dissolving to `--background`. It is a sheet over the
				    area, not the content's own opacity, so only the sheet is animated. */}
				<div
					aria-hidden="true"
					data-testid="layout-fade"
					className={cn(
						"absolute inset-0 z-40 bg-background transition-opacity ease-out",
						layoutPhase === "out" ? "pointer-events-auto opacity-100 duration-500" : layoutPhase === "in" ? "pointer-events-none opacity-0 duration-500" : "pointer-events-none opacity-0",
					)}
				/>
				{columnsMode ? (
					<>
						<ColumnTrack
							/* Board renders transcript history only — no reserved dock or plan column
							                               (owner, 2026-11-29: "drop custom pill, spacing columns and custom
							                               animations" then "remove plan column"). */
							groups={columnGroups}
							columnWidthPx={columnWidthPx ?? undefined}
							onTrackElement={setTranscriptElement}
							lock={boardQuestionOpen}
							/* The board's document is the history and nothing else: no
							   reserved column, no plan column, no spacer block (owner,
							   2026-11-29: "drop custom pill, spacing columns and custom
							   animations" then "remove plan column"). */
							tail={<>
								{messages.length === 0 && !busy && transcriptEmpty}
								{transcriptTail}
							</>}
							renderGroup={(group) => group.messages.map((m, i) => renderTranscriptRow(m, group.startIndex + i))}
						/>
						{/* No fade across the bottom of the board (owner, 2026-11-29:
						    "there is still a gradient at bottom of page everywhere
						    horizontally, not needed"): the dock paints its own square, and
						    the columns run clean to the edge beside it. */}
						{/* Jump to latest (owner, 2026-11-29): a black disc with a white
						   arrow at the middle of the right edge — the board's forward
						   direction — shown only while there is more board to the right.
						   It lands on the same target the track itself sticks to. */}
						{/* Always mounted, whatever the board's end says (owner, 2026-11-29:
						    the dot "should fade instant of instantly vanish"). Unmounted, it
						    disappeared in one frame the moment the track reached its right
						    end; mounted with opacity, it dissolves on the same 300ms curve
						    as its own morph, so arriving at the latest is a state change
						    rather than a pop. Hidden-at-the-end keeps the resting size and
						    pointer-inert, so it costs nothing and cannot take a click. */}
						<BoardJumpLatest boardAtEnd={boardAtEnd} arrowNear={arrowNear} transcriptElement={transcriptElement} />
						{/* The floating dock layer: inert everywhere except on the dock
						    itself (DockOverlay is pointer-events-none at its root), so
						    the board still pans and its cards still take clicks. */}
						<div data-testid="column-dock-layer" className="pointer-events-none absolute inset-0 z-10">
							{columnDock}
						</div>
					</>
				) : (
				<Conversation className="h-full min-w-0 flex-1" initial="instant" contextRef={scrollContextRef}>
					<SessionMessageNavigation />
					<TranscriptElementReporter onElement={setTranscriptElement} />
					<ConversationContent className="min-h-full gap-0 p-0">
						<div data-session-find-root="" className={`${COLUMN} flex flex-1 flex-col gap-4 pt-4`}>
							{messages.length === 0 && !busy && transcriptEmpty}

							{messages.map((m, mi) => renderTranscriptRow(m, mi))}

							{transcriptTail}
						</div>

						{/* The dock's reserved tail (DockOverlay reports its height):
						    keeps at-rest transcript content scrolling fully clear of
						    the overlay — the flow-space replacement for the old
						    sticky dock. Zero only pre-measurement (the first layout
						    effect reports before paint). */}
						<div aria-hidden data-testid="dock-spacer" style={{ height: dockReserve }} />
				</ConversationContent>
				{dockOverlay}
				</Conversation>
				)}
				{sideThread.state?.mode === "panel" && (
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

				{sideThread.state?.mode === "popover" && (
					<SideThreadPopover
						state={sideThread.state}
						chatId={chatId}
						draft={sideThread.draftFor(sideThread.state.threadId)}
						readDraft={sideThread.draftFor.bind(null, sideThread.state.threadId)}
						dictation={sideDictationFor(sideThread.state.threadId)}
						onDraftChange={sideThread.saveDraft.bind(null, sideThread.state.threadId)}
						composer={() => composerInputRef.current}
						onAsk={(text, retry) => sideThread.ask(text, retry, sideThread.state!.threadId)}
						onStop={sideThread.stop}
						onExpand={sideThread.expand}
						onFloat={sideThread.float}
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
				</SurfaceRegion>
				<AbortTurnDialog mode={abortAsk} onClose={closeAbortAsk} onConfirm={confirmAbort} busy={busy} />
				</div>
			</div>
		</div>
		</CitationActionsContext.Provider>
		</JobsContext.Provider>
		</SessionMermaidContext.Provider>
		{/* The BYOK setup flow (owner, 2026-09-22): one mount serves the
		    persistent CTA, the refused-send interception, and the job cards'
		    deep-link. Save keeps the draft in the composer — it never sends
		    (owner ruling 2026-10-09); Esc also keeps it (the dialog is
		    closable by design — the gate is the server, not this modal). */}
		<SetupDialog
			open={setupOpen}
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
 * Why an overlay (owner, scroll round 1): an in-flow dock IS scroll geometry
 * — folding it shrinks the scroll content, so the fold had to wait until the
 * learner was a full dock-height past the bottom (any closer and the browser
 * clamp pinned them back, re-expanding the box: the oscillation). Decoupled
 * from the flow, the fold is VISUAL ONLY: it fires as soon as the learner
 * leaves the bottom, and the reserved tail only ever GROWS while a question
 * is open (a shrinking tail would reintroduce the clamp).
 *
 * Collapse: scroll up past COLLAPSE_DIST and the dock folds into a slim bar;
 * click it (or scroll back to the bottom) to re-expand. The question form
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
export function initialPromptOwed(messages: readonly { role: string }[], prompt: string | undefined): boolean {
	if (!prompt) return false;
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

/** The dock wrapper's painted offset, read BEFORE an animation is cancelled.
 *  A reversal mid-slide (the pointer reaching the bottom edge while the sheet
 *  leaves) has to continue from where the sheet actually is, not from the next
 *  state's nominal start. The dock's own animations only ever write pixels, so
 *  there is no percentage to resolve here. */
function paintedDockOffset(el: HTMLElement) {
	const cs = getComputedStyle(el);
	const y = Number.parseFloat(cs.translate.split(" ")[1] ?? "0");
	const opacity = Number.parseFloat(cs.opacity);
	return { y: Number.isFinite(y) ? y : 0, opacity: Number.isFinite(opacity) ? opacity : 1 };
}

export function DockOverlay({
	viewReader, viewTargets, unavailableOccurrence,
	pending,
	onPrepareBuiltin, onBuiltinPendingInput, onPrepareThinking, pendingThinkingInput, onPreparePluginQuestion, preparing, preparationStatus,
	pluginQuestion, pluginDraft, pluginAvailable, pluginReady, onPluginMicAvailable, onPluginSend, onPluginDismiss, unreadablePlugin, reconciliation, onRetrySync,
	initialQuestionDraft,
	onSaveQuestionDraft,
	onExpandedChange,
	hideWhenAway,
	atBoardEnd,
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
	plan,
	onOpenPlan,
	dictationSlot,
	dictationCancel,
	setupCta,
	queuedSteers,
	overBoard,
}: {
	/** Enables the full-width elevated background plate and top fade when a
	     *  question is expanded over the transcript (owner, 2026-11-29). */
	overBoard?: boolean;
	viewReader?: SessionInputViewReader;
	viewTargets?: SessionViewTargets;
	unavailableOccurrence?: import("@/src/core").PluginSubmissionOccurrence;
	pending: ReturnType<typeof pendingQuestionOf>;
	onPrepareBuiltin: PrepareBuiltinSubmission;
	onBuiltinPendingInput: (question: QuestionData) => boolean;
	onPrepareThinking: PrepareThinkingSubmission;
	pendingThinkingInput: boolean;
	onPreparePluginQuestion: PreparePluginQuestionSubmission;
	preparing: boolean;
	preparationStatus: React.ReactNode;
	pluginQuestion?: PluginQuestionSnapshot;
	pluginDraft?: PluginQuestionDraft;
	pluginAvailable: boolean;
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
	/** Auto-hide the dock when idle in board mode, revealing on bottom-edge hover
	     *  or focus (owner, 2026-11-29: "can you dynamically hide it like macos dock").
	     *  Disabled in vertical mode where the composer anchors the bottom of the page. */
	hideWhenAway?: boolean;
	/** The board is sitting at its right end (jump-to-latest target). Arriving
	     *  there pulls a collapsed question back up (owner, 2026-12-01), and that
	     *  is the only thing that opens it besides the learner's own wheel. */
	atBoardEnd?: boolean;
	/** Reports whether an active question/problem is currently expanded so board
	     *  mode can lock horizontal panning and hide jump-to-latest (owner, 2026-11-29:
	     *  "scrolling horizontally shouldnt be a thing when viewing question (expanded
	     *  fully) and arrow shouldnt show up there either"). */
	onExpandedChange?: (expanded: boolean) => void;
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
	/** Reports the dock's settled height (block + gradient) — ChatView's
	 *  dockReserve state feeds the transcript's spacer from it. */
	onReserve: (h: number) => void;
	/** Plan marginalia rendered in the right flank while a question is open; `undefined` until a plan exists. */
	plan?: React.ReactNode;
	/** Opens the full-DAG popup (the marginalia + chip share it). */
	onOpenPlan: () => void;
	/** The dictation strip (STT wave): rendered in the stats bar's middle
	 *  slot — the mic button + live meter (components/dictation.tsx). */
	dictationSlot?: React.ReactNode;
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
	const { isAtBottom, scrollToBottom, scrollRef } = useStickToBottomContext();
	// Render-fresh bottom state (flicker round): the arrival block below reads
	// it DURING RENDER — the same value the after-paint effect used to read a
	// frame too late. Assigned per render like the other refs below.
	const atBottomRef = useRef(isAtBottom);
	atBottomRef.current = isAtBottom;
	// Teach-phase mount (session reload with a pending check): the dock starts
	// as the collapsed invitation too — the check must not pop open on reload.
	const [expanded, setExpanded] = useState(!requiresReveal);
	// The exit keeps the EXPANDED card mounted (owner + oracle, 2026-12-02). A
	// fold to `hidden` used to swap the rendered content to the collapsed bar on
	// frame 0 — React unmounted the options, slider and field — while the shell
	// was still 300-470px tall, so the learner watched a giant empty beige box
	// with a stranded one-line header, and the bar's own fade-in fought the
	// wrapper's fade-out. `renderedExpanded` is what the CONTENT and the geometry
	// read; `expanded` stays the learner's intent (input handling, the machine,
	// the board lock). The latch clears when the exit animation finishes, or
	// immediately if something interrupts it.
	const [exitingExpanded, setExitingExpanded] = useState(false);
	const [nearEdge, setNearEdge] = useState(true);
	const [focusInside, setFocusInside] = useState(false);
	// The dock's ONE visual state (owner + oracle review, 2026-12-02). The
	// upstream dock had a single axis — `expanded` — and one engine: WAAPI, from
	// layout effects. Board mode added a second axis (`dockAway`) driven by a CSS
	// transition, then two timers (`folding`, 260ms; `parked`, cleared on
	// `mousemove`) whose only job was to stop a percentage translate from riding
	// a shrinking height. Two engines on nested elements is what made the fold
	// look like a cut and then like a cut followed by a separate slide, and a
	// missed event left a latch disagreeing with `expanded`.
	//
	// So: derive ONE state on render, and animate it with ONE controller below.
	//   expanded  a question card or the composer owns the dock
	//   collapsed the fold's bar, at rest
	//   hidden    the bar below the window edge (the macOS-style auto-hide)
	// `expanded` is the whole of the first term, not `ownsDock && expanded`,
	// because the composer between turns is expanded too and must not slide away.
	const visualState: "expanded" | "collapsed" | "hidden" = expanded
		? "expanded"
		: hideWhenAway && !nearEdge && !focusInside
			? "hidden"
			: "collapsed";
	// `prevVisualStateRef` still holds the last COMMITTED state while this render
	// runs, so the fold's own commit already knows it is an exit. Doing this in
	// the controller's layout effect instead left one commit rendering the bar:
	// the height morph saw the collapsed key and snapped 474 -> 97, then the latch
	// re-render animated it back. That was the flash of empty box.
	const prevVisualStateRef = useRef(visualState);
	const beganExit = prevVisualStateRef.current === "expanded" && visualState === "hidden";
	const renderedExpanded = expanded || exitingExpanded || beganExit;
	// Reveal state (W5): false until the learner clicks the invitation. While
	// false, the scroll machine must NOT auto-expand at the bottom — the
	// learner reads the teaching first and opens the check when ready. Once
	// revealed, the normal collapse machine rules apply untouched.
	const [revealed, setRevealed] = useState(false);
	const revealPending = requiresReveal && !revealed;

	const pendingId = pluginQuestion ? pluginQuestionOccurrenceKey(pluginQuestion.occurrence) : unreadablePlugin ? "unreadable-plugin-question" : pending?.key ?? null;
	const readingInputRef = useRef<HTMLDivElement>(null);
	const ownsDock = !!pending || !!pluginQuestion || unreadablePlugin || !!practice;
	// Only a QUESTION owning the dock counts as "open" (owner, 2026-11-29): the
	// dock also sits expanded between an answer and the next question, and while
	// an answer is failing (no credits, say) — no question, no reading surface,
	// so the board behind it must stay pannable and the dot must keep offering
	// the way forward.
	useEffect(() => {
		// Only report open when a question or problem actually owns the dock so an
		// expanded composer between turns does not lock board scrolling.
		onExpandedChange?.(expanded && ownsDock);
	}, [expanded, ownsDock, onExpandedChange]);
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
	// The dock is an overlay: folding is visual-only and scroll geometry never
	// moves, so the thresholds can hug the bottom. Leave it → fold; reach it
	// again → re-open. The dead band keeps trackpad drift from chattering.
	const expandedRef = useRef(expanded);
	expandedRef.current = expanded;
	// Dock ownership (the fold machine, the reserve immunity, the arrival
	// states): a pending question OR an active practice problem — either
	// replaces the composer and owns the band.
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
	const mode = pluginQuestion ? `plugin-question:${pendingId}` : unreadablePlugin ? "unreadable-plugin-question" : pending
		? `question:${pending.key}`
		: practice
			? `practice:${pluginPractice?.snapshot.problemId ?? practice.toolCallId}`
			: "chat";

	useLayoutEffect(() => {
		if (!viewReader || !viewTargets) return;
		const read = (): PluginSessionViewInput => {
			if (pluginQuestion && pluginDraft && viewTargets.pluginQuestion) return { ...viewTargets.pluginQuestion, input: pluginQuestion.input, expanded, revealed: !revealPending,
				available: customViewReader.current?.().available ?? false, draft: pluginDraft };
			if (unreadablePlugin) return { type: "unavailable", ...(unavailableOccurrence ? { occurrence: unavailableOccurrence } : {}), expanded, revealed: !revealPending };
			if (pending) {
				const state = nativeViewReader.current?.();
				const target = state && state.question.id === pending.toolCallId ? viewTargets.answer(state.question) : undefined;
				return target && state ? { ...target, expanded, revealed: !revealPending, available: true, draft: { ...state.draft, readingThinking } }
					: { type: "unavailable", occurrence: { messageId: pending.messageId, contentIndex: pending.contentIndex, toolCallId: pending.toolCallId, toolName: pending.tool }, expanded, revealed: !revealPending };
			}
			if (pluginPractice && viewTargets.pluginProblem) return { ...viewTargets.pluginProblem, input: pluginPractice.snapshot.input, expanded,
				available: customViewReader.current?.().available ?? false, draft: pluginPractice.draft };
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

	// ADAPT QUESTION LAYOUT (Appearance; owner-approved plan): while a NATIVE
	// question is expanded, the whole bottom region takes the width the
	// question card solved for (components/question-layout.ts), capped at the
	// transcript width. Folded bars, reveal invitations, plugin questions,
	// practice and the composer keep the default 46rem. The request carries
	// only geometry/font inputs — never typing state (#674).
	const { appearance } = useAppearance();
	const adaptive = appearance.adaptiveQuestions && !!pending && !pluginQuestion && !unreadablePlugin;
	// Full: the card's shell may line up with the transcript's text column
	// (dockContainerMax: block - 1rem); a set width caps it there.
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
	const adaptedW = adaptive && renderedExpanded && !revealPending && questionLayout && questionLayout.width + geometry.chrome > DOCK_W
		? questionLayout.width + geometry.chrome
		: null;
	const dockW = Math.min(adaptedW ?? DOCK_W, blockW || Infinity);
	const flankW = Math.round(blockW / 2 - dockW / 2 - 2 * MARGIN_GAP);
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

	// The overlay must not paint over the scroller's scrollbar (owner, scroll
	// round 2): the scroller reserves symmetric gutters (scrollbar-gutter:
	// stable both-edges), so inset the overlay's right edge by the gutter —
	// zero on macOS overlay scrollbars, the real width on classic platforms.
	// Budget the whole solid dock, leaving only its question area flexible.
	// The hook measures natural, visible content before the morph/reserve
	// effect below. Short windows scroll the reading/question/answer body;
	// the stats/model toolbar remains outside that overflow viewport.
	const [sbInset, setSbInset] = useState(0);
	const stateKey = dockStateKey(mode, ownsDock, renderedExpanded);
	const heightMorphRef = useRef<ReturnType<typeof createDockMorph> | null>(null);
	if (!heightMorphRef.current) heightMorphRef.current = createDockMorph();
	const retargetOpening = useCallback(() => heightMorphRef.current?.retarget(stateKey), [stateKey]);
	useIsoLayoutEffect(() => () => heightMorphRef.current?.dispose(), []);
	// Mid-width-morph block heights are not settled; the morph's finish
	// offers the natural height instead (measureBlock below).
	const offerSettled = useCallback((blockH: number) => {
		if (!widthMorphRef.current?.animating()) offer(blockH);
	}, [offer]);
	useDockHeight({
		scrollRef, blockRef, viewportRef, bodyRef, shellRef, contentRef,
		// The two-column row replaces the question scroll area as the
		// height-variable region: reconnect the observers when it swaps.
		expanded: renderedExpanded, enabled: ownsDock, mode: `${mode}:${questionLayout?.kind ?? "default"}`, onScrollbarInset: setSbInset, onHeight: offerSettled,
		onLayout: retargetOpening,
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
			const h = content.getBoundingClientRect().height;
			if (h > prevH + 0.5) growthAtRef.current = Date.now();
			prevH = Math.max(prevH, h);
		});
		ro.observe(content);
		return () => ro.disconnect();
	}, [scrollRef]);

	// Auto-hide the dock when idle in board mode and reveal when the pointer
	// approaches the bottom-center edge (owner, 2026-11-29: "can you dynamically
	// hide it like macos dock ? so if mouse near bottom middle it shows up ?").
	// `nearEdge` itself is declared with `expanded`: the visual state is derived on
	// render and everything above reads it.
	/* Keyboard focus is a second reason to stay (oracle review, 2026-11-29): the
	   dock used to slide away with the composer still in the tab order, so Tab
	   moved focus into a box nobody could see. While anything inside is focused,
	/* Keep the dock visible whenever a descendant holds keyboard focus so Tab
	   navigation never moves focus off-screen (oracle review, 2026-11-29).
	   `focusInside` is declared with `expanded`, above the visual state. */
	useEffect(() => {
		if (!hideWhenAway) return;
		const root = blockRef.current;
		if (!root) return;
		const onFocusIn = () => setFocusInside(true);
		const onFocusOut = (event: FocusEvent) => {
			const next = event.relatedTarget as Node | null;
			setFocusInside(!!next && root.contains(next));
		};
		root.addEventListener("focusin", onFocusIn);
		root.addEventListener("focusout", onFocusOut);
		return () => {
			root.removeEventListener("focusin", onFocusIn);
			root.removeEventListener("focusout", onFocusOut);
		};
	}, [hideWhenAway]);

	const dockAway = visualState === "hidden";
	const dockAwayRef = useRef(dockAway);
	dockAwayRef.current = dockAway;

	// The wrapper's translate/opacity is the ONLY thing that moves the dock out of
	// the window, and it moves in pixels, never a percentage of a box that is
	// animating at the same time. Durations follow the upstream morph (the fold
	// itself stays the 120ms height morph + 160ms content fade): the exit is a
	// touch longer than the morph so one motion covers it, and the arrival longer
	// again so it reads as the sheet rising into place.
	const outerRef = useRef<HTMLDivElement>(null);
	const exitTokenRef = useRef(0);
	useIsoLayoutEffect(() => {
		const outer = outerRef.current;
		if (!outer) return;
		const previous = prevVisualStateRef.current;
		prevVisualStateRef.current = visualState;
		// The vertical layout keeps the upstream machine untouched: no second
		// axis, nothing to translate.
		if (!hideWhenAway || previous === visualState) return;
		// Leaving the window: keep the expanded card rendered for the whole slide,
		// and let the content swap to the bar once it is offscreen.
		const exitToken = ++exitTokenRef.current;
		const exiting = previous === "expanded" && visualState === "hidden";
		setExitingExpanded(exiting);
		const reduced = typeof window.matchMedia === "function"
			&& window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		// Read the painted offset first: cancelling drops a `forwards` fill, so a
		// mid-flight reversal would snap before the new animation starts.
		const from = paintedDockOffset(outer);
		for (const animation of outer.getAnimations()) animation.cancel();
		// Hiding means clearing the wrapper's own box, in pixels, whatever its
		// height is at this instant.
		const toY = visualState === "hidden" ? outer.offsetHeight : 0;
		const toOpacity = visualState === "hidden" ? 0 : 1;
		const duration = reduced ? 0 : visualState === "expanded" ? 200 : visualState === "hidden" ? 180 : 160;
		outer.style.translate = "";
		outer.style.opacity = "";
		if (duration === 0) {
			outer.style.translate = `0 ${toY}px`;
			outer.style.opacity = String(toOpacity);
			setExitingExpanded(false);
			return;
		}
		const easing = "cubic-bezier(0.2, 0.8, 0.2, 1)";
		const slide = outer.animate(
			[{ translate: `0 ${from.y}px` }, { translate: `0 ${toY}px` }],
			{ duration, easing, fill: "forwards" },
		);
		if (exiting) {
			void slide.finished.then(() => {
				// Only the exit that is still current may swap the content; an
				// interruption has already cleared the latch.
				if (exitTokenRef.current === exitToken) setExitingExpanded(false);
			}).catch(() => {});
		}
		if (visualState === "hidden") {
			// The exit holds its opacity for the first 40% and fades over the tail
			// (owner + oracle, 2026-12-02: comparing the vertical and board collapses
			// at 33ms steps showed the board card "effectively vanishes in 33ms" while
			// the vertical shell contracts at full opacity). The ease-out above is
			// right for the MOTION — a fast first snap reads as a crisp contraction —
			// but it is wrong for the DISAPPEARANCE: on opacity it burned ~70% of the
			// fade in frame 1, erasing the card before the eye could track the shrink
			// or the slide. Same engine, same layout effect; the two properties simply
			// stop sharing one curve.
			outer.animate(
				[
					{ opacity: from.opacity, offset: 0 },
					{ opacity: from.opacity, offset: 0.4 },
					{ opacity: toOpacity, offset: 1 },
				],
				{ duration, easing: "ease-in", fill: "forwards" },
			);
			return;
		}
		outer.animate(
			[{ opacity: from.opacity }, { opacity: toOpacity }],
			{ duration, easing, fill: "forwards" },
		);
	}, [visualState, hideWhenAway]);

	useEffect(() => {
		if (!hideWhenAway) return;
		const onMove = (event: MouseEvent) => {
			// Two boxes, not one (owner, 2026-11-29, in full: "cursor close to edge
			// dock shows up, as long as cursor can interact with ANY parts of dock
			// dock stays visible").
			//
			// APPEAR: close to the bottom edge of the window, at the middle — an edge
			// gesture like a macOS dock.
			//
			// STAY: on any part of the dock — the card, the answers, the thinking
			// field, the stats row, and the plan in its flank, which stands outside
			// the dock's own column.
			const live = dockRef.current?.getBoundingClientRect();
						// Reveal near bottom-center edge; stay visible while the pointer is within
						// `STAY_MARGIN` of the dock or its plan marginalia flank (owner, 2026-11-29:
						// "cursor close to edge dock shows up, as long as cursor can interact with
						// ANY parts of dock dock stays visible").
			const atEdge = event.clientY >= window.innerHeight - 24
				&& Math.abs(event.clientX - window.innerWidth / 2) <= (live ? live.width : DOCK_W) / 2;
			// The stay box is the dock plus a margin (owner, 2026-11-29: "dock
			// disappears when cursor far away from dock with some margin"), so moving
			// between the card and its flank, or just off an edge, does not drop it.
			const STAY_MARGIN = 48;
			const parts = [
				dockRef.current,
				blockRef.current?.querySelector('[data-testid="plan-marginalia"]') ?? null,
			];
			const onDock = parts.some(part => {
				const box = part?.getBoundingClientRect();
				return !!box && box.width > 0 && box.height > 0
					&& event.clientX >= box.left - STAY_MARGIN && event.clientX <= box.right + STAY_MARGIN
					&& event.clientY >= box.top - STAY_MARGIN && event.clientY <= box.bottom + STAY_MARGIN;
			});
			// The boxes alone decide: a fold no longer needs a park, because the
			// wrapper's slide is derived from this state, not sequenced by a timer.
			setNearEdge(atEdge || onDock);
		};
		window.addEventListener("mousemove", onMove, { passive: true });
		return () => window.removeEventListener("mousemove", onMove);
	}, [hideWhenAway]);


	useEffect(() => {
		const root = blockRef.current;
		const el = scrollRef.current;
		if (!root) return;
		const onWheel = (e: WheelEvent) => {
						// Scrolling down over a collapsed question bar expands it (owner,
						// 2026-11-29: "scrolling down while mouse is hovering dock answer field
						// should expand it").
			if (hideWhenAway && ownsDock && !expanded && e.deltaY > 0) {
				const box = dockRef.current?.getBoundingClientRect();
				const onDockField = !!box && e.clientX >= box.left && e.clientX <= box.right
					&& e.clientY >= box.top && e.clientY <= box.bottom;
				if (onDockField) {
					e.preventDefault();
					expandAndRevealRef.current();
					return;
				}
			}
						// Scrolling up once any nested question scroller reaches its top collapses
						// the sheet back to the bar so the board can be browsed (owner,
						// 2026-11-29: "i want to scroll up to get back to history").
			if (hideWhenAway && ownsDock && expanded && e.deltaY < 0) {
				let roomLeft = false;
				for (let n = e.target as HTMLElement | null; n && n !== root; n = n.parentElement) {
					if (!(n instanceof HTMLElement) || !/^(auto|scroll)$/.test(getComputedStyle(n).overflowY)) continue;
					if (n.scrollHeight - n.clientHeight < 2) continue;
					if (n.scrollTop > 0.5) {
						roomLeft = true;
						break;
					}
				}
				if (!roomLeft) {
					e.preventDefault();
					foldFromGesture();
					return;
				}
			}
			if (el) forwardDockWheel(e, root, el);
		};
		root.addEventListener("wheel", onWheel, { passive: false });
		return () => root.removeEventListener("wheel", onWheel);
	}, [scrollRef, hideWhenAway, ownsDock, expanded]);

	// The sheet owns the whole gesture while it is up (owner, 2026-12-01): the
	// pointer on the board, in the empty space beside it or on the plan flank
	// scrolls the question exactly as it would over the card, because that is
	// where the learner's attention is. Captured on the window so the board's
	// own wheel handler never sees the event; the dock's inner handler keeps
	// plain in-card gestures (it owns everything inside `blockRef`).
	useEffect(() => {
		const root = blockRef.current;
		// Board only (`hideWhenAway` is the board flag): in the vertical column the
		// document is the transcript, so a click anywhere would fold the sheet the
		// learner is reading.
		if (!root || !ownsDock || !hideWhenAway) return;
		// A popup over the sheet (plan, side thread, a dialog) keeps its own wheel
		// and clicks; the sheet only claims what is behind it.
		const onPopup = (target: EventTarget | null) =>
			target instanceof Element && !!target.closest('[role="dialog"], [data-testid="plan-marginalia"]');
		const onWheel = (event: WheelEvent) => {
			if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
			const target = event.target as Node | null;
			if (target && root.contains(target)) return;
			if (onPopup(target)) return;
			// Horizontal gestures stay with the board (e.g. a trackpad swipe).
			if (event.deltaY === 0) return;
			const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? root.clientHeight : 1);
			if (!expanded) {
				// The board's end is its floor: a forward wheel there has nothing left
				// to move, so it pulls the question up instead. Nothing about it is
				// remembered between ticks, which is why one fling cannot open and shut
				// the sheet in a flash.
				if (delta <= 0 || !atBoardEndRef.current || revealPendingRef.current) return;
				event.preventDefault();
				event.stopPropagation();
				expandAndRevealRef.current();
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			// Downwards the question owns the wheel to its own end and stops there:
			// it never folds on a downward gesture, so a downward gesture can never
			// toggle the sheet.
			if (scrollSheet(root, delta)) return;
			// Upwards is the way out. Past the question's top the sheet folds and the
			// rest of the gesture goes back to the history behind it, the same way the
			// vertical dock folds when the learner scrolls up from the bottom. Folding
			// is therefore always an upward intention, never a by-product of reaching
			// an end.
			if (delta >= 0) return;
			// The same call the dock's own wheel handler runs: one fold, one state
			// change, no sequencing.
			foldFromGesture();
		};
		// A pointer-down on the board folds the sheet too (owner, 2026-12-01:
		// "if clicking the board whern question is expanded should collapse").
		const onPointerDown = (event: PointerEvent) => {
			if (!expanded || event.button !== 0) return;
			const target = event.target as Node | null;
			if (!target || root.contains(target) || onPopup(target)) return;
			foldFromGesture();
		};
		window.addEventListener("wheel", onWheel, { passive: false, capture: true });
		window.addEventListener("pointerdown", onPointerDown, { capture: true });
		return () => {
			window.removeEventListener("wheel", onWheel, { capture: true });
			window.removeEventListener("pointerdown", onPointerDown, { capture: true });
		};
	}, [ownsDock, expanded, hideWhenAway]);

	// Esc leaves an expanded sheet too (board round): the same way out as the
	// collapse button. A field keeps its own Esc (dictation cancel), so only
	// presses outside a typing surface collapse.
	useEffect(() => {
				// Escape outside a text input collapses an expanded question/problem sheet.
		if (!ownsDock || !expanded || mode === "chat") return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			const target = event.target as HTMLElement | null;
			if (target && (target.tagName === "TEXTAREA" || target.isContentEditable || (target.tagName === "INPUT" && (target as HTMLInputElement).type !== "range"))) return;
			foldFromGesture();
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [ownsDock, expanded, mode]);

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
	// When the learner folded the sheet: the auto-expand must not undo it while
	// the fold's own re-clamp is still landing.
	const foldIntentRef = useRef(0);
	const stampFoldIntent = () => {
		foldIntentRef.current = Date.now();
	};
	// A fold asked for by a gesture (a wheel anywhere over the sheet, a click on
	// the board, Escape) LEAVES the dock (owner + oracle, 2026-12-02). `nearEdge`
	// is only refreshed on `mousemove`, and it was last read against the 474px
	// expanded card — so a fold with the pointer over an answer option collapsed
	// to the bar at full opacity (expanded -> collapsed) and then slid away when
	// the next mouse move re-read the now 97px bar (collapsed -> hidden): two
	// beats. Clearing it here makes the exit one motion from the same commit. The
	// bar comes back the ordinary way, when the pointer next reaches it.
	const foldFromGesture = () => {
		stampFoldIntent();
		setNearEdge(false);
		setExpanded(false);
	};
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
		setRevealed(true); // the teach-check invitation was accepted (W5)
		setExpanded(true);
		void suppressFoldDuringReveal();
	};
	const expandAndRevealRef = useRef(expandAndReveal);
	expandAndRevealRef.current = expandAndReveal;
	// Reaching the end of the board pulls the question up from the dock (owner,
	// 2026-12-01: "it should be position based, currently pressing the arrow
	// which takes user to end of chat doesnt pull the question up"). Position,
	// not gesture: the jump-to-latest arrow opens the sheet exactly like panning
	// there by hand. Only the ARRIVAL counts, so a sheet folded at the end stays
	// folded until the learner leaves the end and comes back.
	const wasAtBoardEndRef = useRef(atBoardEnd);
	const atBoardEndRef = useRef(atBoardEnd);
	atBoardEndRef.current = atBoardEnd;
	const revealPendingRef = useRef(revealPending);
	revealPendingRef.current = revealPending;
	useEffect(() => {
		const arrived = !!atBoardEnd && !wasAtBoardEndRef.current;
		wasAtBoardEndRef.current = atBoardEnd;
		if (!arrived || !ownsDock || expanded || revealPending) return;
		expandAndRevealRef.current();
	}, [atBoardEnd, ownsDock, expanded, revealPending]);
	// ENTER OPENS THE WAITING CHECK (owner, keyboard round 2026-10-06):
	// while a question waits with the dock CLOSED — behind its reveal
	// invitation or collapsed by scroll — Enter is never dead. Any live
	// dictation FINISHES FIRST (the flush lands in the reading-thinking
	// field, its live claim — the nothing-gets-lost law), then the check
	// opens. A typing surface or a focused button owns its own Enter (the
	// reading-thinking field opens from INSIDE when the check is closed;
	// a focused button activates natively) — this listener claims only
	// the dead case: plain focus with Enter doing nothing.
	useEffect(() => {
		if ((!pending && !pluginQuestion && !unreadablePlugin) || expanded) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key !== "Enter" || e.altKey || e.defaultPrevented || pluginQuestionKeySuppressed(e) || composingQuestionKey(e) || !isInteractionScopeEligible(blockRef.current, controller)) return;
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
	}, [pending, pluginQuestion, unreadablePlugin, expanded, controller]);

	useEffect(() => {
		const el = scrollRef.current;
		if (!el) return;
		const onScroll = () => {
			if (!pendingRef.current) return;
			// Resize mute (owner, resize round): a geometry change re-clamps
			// scrollTop and the browser emits the clamp as a scroll event —
			// reading the transient position folded the box to the bar for a
			// flicker. Real scrolling resumes after the brief mute window.
			if (Date.now() - geometryAtRef.current < 400) return;
			// Growth mute (owner round, 2026-10-05): the transcript growing
			// under a live turn is not the learner leaving.
			if (Date.now() - growthAtRef.current < 400) return;
			const d = el.scrollHeight - el.clientHeight - el.scrollTop;
			if (expandedRef.current) {
				// INTENT-GATED FOLD (owner ruling, 2026-10-05): distance alone
				// folded on stick-to-bottom's catch-up transients; a real fold
				// needs the distance AND stick-to-bottom agreeing the learner
				// left the bottom.
				if (d > COLLAPSE_DIST && !expandIntentRef.current && !atBottomRef.current) setExpanded(false);
			} else if (d < EXPAND_DIST && Date.now() - foldIntentRef.current > FOLD_INTENT_MS) {
				// Teach checks stay collapsed until the learner opens them (W5): the
				// at-bottom auto-expand would pop the form over the teaching.
				if (requiresRevealRef.current && !revealedRef.current) return;
				setExpanded(true);
				void scrollToBottom();
			}
		};
		el.addEventListener("scroll", onScroll, { passive: true });
		return () => el.removeEventListener("scroll", onScroll);
	}, [scrollRef, scrollToBottom]);

	// The settled block height (gradient excluded), offered to the spacer.
	// Only ever called with NATURAL heights — never the animated mid-morph
	// value (the iso effect's getAnimations guard wraps every call).
	const measureBlock = () => {
		const b = blockRef.current;
		if (b) offer(b.getBoundingClientRect().height);
	};

	// The pending question, one mounted form, so its draft, dictation claim and
	// state survive wherever the dock is shown.
	const boardQuestionCard = pending ? (
					<QuestionDock
						viewReader={nativeViewReader}
						toolName={pending.tool as "quiz" | "probe" | "ask_user_question" | "explain" | "recall"}
						toolCallId={pending.toolCallId}
						input={pending.input as never}
						expanded={renderedExpanded}
						reveal={revealPending}
						phase={phase}
						onExpand={expandAndReveal}
						onSubmit={onSubmitAnswer}
						onPrepareSubmission={onPrepareBuiltin}
						hasPendingInput={onBuiltinPendingInput}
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
	) : null;

	// The opening variant of a session appears instantly — the fade/rise is
	// reserved for mid-session transitions.
	const initialModeRef = useRef(mode);

	// Height morph: animate the shell from its previous height to its new one
	// whenever the variant (chat ↔ question ↔ collapsed bar) changes. Typing
	// growth keeps the same stateKey and is NOT animated.
	// The fold's CONTENT fade (owner round, 2026-10-05): the shell height
	// morphs, but the bar↔form content used to hard-swap. A WAAPI fade/rise
	// on the toggle — no remount, so the question form's state survives.
	const prevExpandedForFadeRef = useRef(renderedExpanded);
	useIsoLayoutEffect(() => {
		if (prevExpandedForFadeRef.current === renderedExpanded) return;
		prevExpandedForFadeRef.current = renderedExpanded;
		contentRef.current?.animate(
			[{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "translateY(0)" }],
			{ duration: 160, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
		);
	}, [renderedExpanded]);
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
		// Offscreen (the tail of an exit): no height may animate — the swap from
		// the expanded card to the bar happens behind an opacity-0 wrapper.
		if (visualState === "hidden") {
			heightMorphRef.current?.snap(el, stateKey, measureBlock);
			return;
		}
		heightMorphRef.current?.layout(el, stateKey, ownsDock && renderedExpanded, measureBlock);
	});
	// The width morph (adaptive question layout): AFTER the height morph has
	// measured its natural target at the final width; same duration/easing.
	useIsoLayoutEffect(() => {
		const el = dockRef.current;
		if (el) widthMorphRef.current?.layout(el, adaptedW ?? DOCK_W, measureBlock);
	});

	return (
		/* Over the board the dock sits at the middle of the RIGHT edge, not across
		   the bottom (owner, 2026-11-29: "should be middle right of screen"): it
		   comes out of the pill, on the pill's edge. Vertical mode keeps the
		   bottom band and its scrollbar inset. */
		<>
		<div
			/* ONE layout for the board and the vertical transcript alike (owner,
			   2026-11-29: "use exact same layount as vertical for the shell question
			   and dock. so bottom center, drop custom pill, spacing columns and
			   custom animations"): the dock sits across the bottom of the window on
			   its band, wherever it is shown. */
			ref={outerRef}
			/* No `transition-*` and no `translate-y-full opacity-0` here (owner +
			   oracle review, 2026-12-02): a CSS transition starts from a style-recalc
			   timestamp, so a heavy React commit ate the first frames of it, and a
			   percentage translate resolved against a box whose height was animating
			   at the same time. The controller above owns translate/opacity in
			   pixels, post-commit, like the height morph. */
			className="pointer-events-none absolute inset-x-0 bottom-0"
			style={{ right: sbInset }}
		>
			<div
				ref={blockRef}
				/* The block paints the page colour only when a QUESTION holds the dock
				   and is open. The ordinary state — before a session starts, between
				   turns, after a send that did not land — is the same plate at the
				   bottom centre as everything else, exactly the layout the animated
				   dock uses (owner, 2026-11-29: "the background still covers the entire
				   width of window though. so just make sure layout is the same as the
				   state we animated and perfected"). It used to key off "expanded" alone,
				   which is true for every expanded dock, so a full-width sheet appeared
				   in states that have no question in them. */
				className={cn("relative pb-5", renderedExpanded && ownsDock && "bg-background")}
				/* The white stops abruptly at the top otherwise (owner, 2026-11-29: "top
				   of background stop abruptly just add a grad there"): the block's own
				   background starts transparent and reaches the page colour within the
				   first 4rem, so it rises out of the history instead of starting on a
				   line. The content is untouched — only the background is a gradient. */
				/* Only a QUESTION paints the block solid, not merely an expanded dock
				   (owner, 2026-11-29): the ordinary state — before a session starts,
				   between turns, after a send that did not go through — is not an
				   error and must not look like one. It is the same plate at the
				   bottom centre as everything else; a full-width sheet of page colour
				   with a fade above it belongs to a question taking the screen. */
				style={overBoard && renderedExpanded && ownsDock ? { background: "var(--background)" } : undefined}
			>
				{/* The fade lives ABOVE the block so the opaque frontier sits OPAQUE_LIFT
				   higher up the page than the block's own top edge ("move opaque frontier
				   up"). Its lower half is solid over the block's solid top: one surface. */}
				{overBoard && renderedExpanded && ownsDock && (
					<div
						aria-hidden="true"
						className="pointer-events-none absolute inset-x-0 mx-auto w-full"
						style={{
							top: `calc(-1 * (${OPAQUE_LIFT} + ${TOP_FADE}))`,
							height: `calc(${OPAQUE_LIFT} + ${TOP_FADE})`,
							background: `linear-gradient(to bottom, transparent, var(--background) ${TOP_FADE})`,
						}}
					/>
				)}
				{/* The dock's own plate (owner, 2026-11-29: "opaque background should be
				   exactly the size of the entire shell / dock (compacted), then radiate
				   outwards with gradient"): the opaque rectangle is the dock's exact
				   box — the cards and the stats row, no wider — and everything outside
				   it is a glow of the same colour fading to nothing, so the history
				   comes out of the plate instead of being sliced by it. */}
				<div
					aria-hidden="true"
					/* Over the board the plate leaves WITH the content (owner, 2026-12-02:
					   "when scrolling fast the background of card stays displayed for then
					   disappears instead of it happening at once with the text animated").
					   The shell's height morph keeps running, but a page-coloured rectangle
					   and its glow must not outlive the card they belong to: in the vertical
					   layout the same surface is invisible (page colour over the page) and
					   the transcript simply reflows behind it, which is the effect wanted
					   here — nothing rectangular left to watch shrinking. So in board mode
					   the plate fades on the content's own 160ms curve instead of riding the
					   morph down, and the collapsed bar keeps it (vertical unchanged). */
					className={cn(
						"pointer-events-none absolute inset-0 mx-auto w-full rounded-2xl bg-background",
						overBoard && !renderedExpanded && "opacity-0",
						/* In the tail of the exit, not in frame 1 (same reasoning as the
						   wrapper's opacity: the backdrop must stay while the card contracts,
						   and go as it leaves). */
						overBoard && "transition-opacity delay-100 duration-100 ease-in motion-reduce:transition-none",
					)}
					style={{
						maxWidth: (adaptedW ?? DOCK_W) - 32,
						boxShadow: "0 0 48px 24px var(--background)",
					}}
				/>
	
				<div
					ref={dockRef}
					data-dock-width={adaptedW ?? undefined}
					/* Same seat as the vertical layout, over the board too (owner,
					   2026-11-29: "shell is in bottom left corner. adjust"): centred at
					   its measure, not pinned to the left edge of the window. */
					className={cn("relative", DOCK)}
					style={adaptedW ? { maxWidth: adaptedW } : undefined}
				>
					<div ref={viewportRef} data-dock-viewport="" className="pointer-events-auto">
					<div ref={bodyRef}>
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
											});
										}
									: undefined
							}
							claim={revealPending}
						/>
					)}
					<div ref={shellRef} data-attachment-composer="" className={cn(
						"pointer-events-auto relative overflow-hidden rounded-2xl border bg-card shadow-lg transition-opacity duration-150",
					)}>
						{preparationStatus}
						{/* Include descendant margins (notably practice thinking's
						    bottom margin) in the natural content measurement. */}
						<div
							ref={contentRef}
							key={mode}
							className={mode === initialModeRef.current ? "flow-root" : "flow-root dock-variant"}
						>
							{pluginQuestion && pluginDraft ? (
								<PluginQuestionDock viewReader={customViewReader} snapshot={pluginQuestion} chatId={chatId} draft={pluginDraft} expanded={renderedExpanded} reveal={revealPending} onExpand={expandAndReveal} ready={pluginReady} available={pluginAvailable} reconciliation={reconciliation} readingRef={readingInputRef} onMicAvailable={onPluginMicAvailable} send={onPluginSend} dismiss={onPluginDismiss} prepareSubmission={onPreparePluginQuestion} />
							) : unreadablePlugin ? (
								<div className="px-4 py-3">
									{reconciliation === "syncing" && <p role="status" className="text-sm text-muted-foreground">Preparing question…</p>}
									{reconciliation === "ready" && <><p role="status" className="text-sm text-muted-foreground">Question unavailable</p><Button type="button" variant="ghost" disabled={!pluginReady} onClick={() => { void finishDictation().then(onPluginDismiss); }}>Dismiss question</Button></>}
								</div>
							) : pending ? (
								boardQuestionCard
							) : pluginPractice ? (
								<PluginProblemDock {...pluginPractice} viewReader={customViewReader} expanded={renderedExpanded} onExpand={() => { setExpanded(true); void suppressFoldDuringReveal(); }} />
							) : practice ? (
								<PracticeDock
									viewReader={practiceViewReader}
									problemCallId={practice.toolCallId}
									input={practice.input as { statement: string }}
									expanded={renderedExpanded}
									onExpand={() => {
										setExpanded(true);
										void suppressFoldDuringReveal();
									}}
									onSubmit={onSubmitThinking}
									onPrepareSubmission={onPrepareThinking}
									hasPendingInput={pendingThinkingInput}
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
					{/* The stats row: beneath the composer/question shell, not
					    flush to the screen bottom — static height, outside the
					    morphing shell so it never joins a height animation. */}
					<StatsBar
						turns={turns}
						contextTokens={contextTokens}
						cliContextWindow={cliContextWindow}
						pricing={pricing}
						dictationSlot={dictationSlot}
						chatId={chatId}
						onModelChange={onModelChange}
					/>
					{/* The scroll-down disc (moved here from the Conversation,
					    owner refinement round 2026-09-24): anchored to the BLOCK's
					    top edge — above the composer shell AND the stats row, in
					    the gradient's transparent band — so it never overlaps
					    any dock element. Because the anchor is the block itself
					    (not the scroller's bottom), it rides every height change
					    LIVE: typing growth, a pending question expanding the
					    band, the 180ms fold morph. pointer-events-auto: the
					    overlay is none by default. The isAtBottom/scrollToBottom
					    context still reaches it — DockOverlay is a Conversation
					    child. */}
					{/* The scroll-down disc is gone from the BOARD's bottom (owner,
					   2026-11-29: "remove jump to latest at bottom of screen please. why
					   is it still there??"): the board's latest is a column to the RIGHT
					   and its control stands at the right edge, so a second one at the
					   bottom only competed with the dock. The vertical transcript has no
					   right edge to offer, so it keeps the disc (oracle review, 2026-11-29:
					   dropping it there removed the only way back down). */}
					{!hideWhenAway && (
						<ConversationScrollButton className="pointer-events-auto bottom-full mb-2" />
					)}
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
				    back in. */}
				{(pending || pluginQuestion) && plan && (
					<Hint label="Open the full plan" side="bottom">
<button
						type="button"
						data-testid="plan-marginalia"
						onClick={onOpenPlan}
						style={{
							left: `calc(50% + ${dockW / 2 + MARGIN_GAP}px)`,
							/* Opaque, or the history reads through the plan (owner, 2026-11-29:
							   "top of plan is seethrough I can see text of history overlaping in
							   plan"), and faded in at the top the same way the dock is, so the
							   two flanks meet the page alike. */
							background: "var(--background)",
						}}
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
				{/* The same lifted fade over the plan flank, so its white also begins higher
				   than its own top edge (owner, 2026-11-29: "move opaque frontier up"). It
				   fades with the flank, so at rest it disappears with it. */}
				{(pending || pluginQuestion) && plan && (
					<div
						aria-hidden="true"
						className={`pointer-events-none absolute right-4 transition-opacity duration-300 ease-out ${
							expanded && flankW >= MARGIN_MIN_W ? "opacity-100" : "opacity-0"
						}`}
						style={{
							left: `calc(50% + ${dockW / 2 + MARGIN_GAP}px)`,
							top: `calc(-1 * (${OPAQUE_LIFT} + ${TOP_FADE}))`,
							height: `calc(${OPAQUE_LIFT} + ${TOP_FADE})`,
							background: `linear-gradient(to bottom, transparent, var(--background) ${TOP_FADE})`,
						}}
					/>
				)}
			</div>
		</div>
		{/* The handle: one quiet bar at the bottom edge, there only while the dock
		    is away (owner, 2026-11-29: "add a handle, a simple bar"). A hidden dock
		    with nothing on screen has no sign it exists; a bar reads as the edge of
		    something that opens. It sits OUTSIDE the band so the band's own hide
		    does not take it with it, and it stays pointer-inert: the bottom-edge
		    hover that calls the dock back is the band's job, so the bar never
		    swallows a wheel gesture or a click. */}
		<div
			aria-hidden="true"
			className={cn(
				"pointer-events-none absolute inset-x-0 bottom-2 z-20 flex justify-center transition-opacity duration-300 ease-out",
				dockAway ? "opacity-100" : "opacity-0",
			)}
		>
			{/* The bar is part of the dock's motion, not a static mark beside it
			    (owner, 2026-11-29: "could we have the handle interact with the dock
			    so it feels cohesive ... currently it's static and the dock fades from
			    bottom but no animation"). It rides up and spreads as the dock rises:
			    translate-y and scale-x on the SAME 300ms ease-out curve the dock's own
			    hide uses, so the two are one gesture — the dock unfolds out of the
			    bar, and folds back into it. Transform and opacity only: no layout,
			    so nothing here can fight the dock's own geometry or its hover box. */}
			<div
				className={cn(
					"h-1 w-40 origin-bottom rounded-full bg-foreground/25 transition-[translate,scale,opacity] duration-300 ease-out motion-reduce:transition-none",
					dockAway ? "translate-y-0 scale-x-100 opacity-100" : "-translate-y-6 scale-x-[2.6] opacity-0",
				)}
			/>
		</div>
		</>
	);
}

/* The jump-to-latest disc (owner, 2026-11-29: "jump to latest should be moved to
 * right side middle edge replaced by black circle with white arrow pointing
 * right"). Its own component so the board's question-open flag can hide it
 * without re-rendering the transcript: it subscribes instead of taking state. */
function BoardJumpLatest({
	boardAtEnd,
	arrowNear,
	transcriptElement,
}: {
	boardAtEnd: boolean;
	arrowNear: boolean;
	transcriptElement: HTMLElement | null;
}) {
	const questionOpen = useSyncExternalStore(boardQuestionOpen.subscribe, boardQuestionOpen.get, boardQuestionOpen.get);
	return (
		<button
			type="button"
			/* Jump-to-latest control at the middle of the right edge (owner,
			                            2026-11-29: "jump to latest should be moved to right side middle edge
			                            replaced by black circle with white arrow pointing right"). Kept
			                            mounted so opacity dissolves smoothly when reaching the right end. */
			data-testid="board-jump-latest"
			aria-label="Jump to the latest"
			title="Jump to the latest"
			/* Reachable without a mouse (oracle review, 2026-11-29): gating
			   this on `arrowNear` (a mousemove-only flag) made the control
			   invisible to keyboard and screen-reader users, and could put
			   aria-hidden on a focused element. It is now present whenever
			/* Gated only on `boardAtEnd || questionOpen` (not mouse-only `arrowNear`)
			                               so keyboard and screen-reader users can discover and focus it
			                               (oracle review, 2026-11-29). */
			aria-hidden={boardAtEnd || questionOpen}
			tabIndex={boardAtEnd || questionOpen ? -1 : 0}
			onClick={() => transcriptElement?.scrollTo({ left: columnStickTarget(transcriptElement), behavior: "smooth" })}
			/* Rests as a subtle dot (`size-3 opacity-25`) and morphs into the 40px
			   disc with arrow on pointer proximity or `:focus-visible` (owner,
			   2026-11-29: "a thick black dot that expands (morph) into the circle on hover"). */
			className={cn(
				"group absolute top-1/2 right-4 z-20 flex -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-foreground text-background shadow-lg transition-[opacity,translate,width,height] duration-300 ease-out motion-reduce:transition-none",
				boardAtEnd || questionOpen
					? "pointer-events-none size-3 translate-x-0 opacity-0"
					: arrowNear
						? "pointer-events-auto size-10 translate-x-0 opacity-100"
						: "pointer-events-auto size-3 translate-x-0 opacity-25 focus-visible:size-10 focus-visible:opacity-100",
			)}
		>
			<ArrowRightIcon className={cn("size-4 transition-opacity duration-300 ease-out", arrowNear && !boardAtEnd && !questionOpen ? "opacity-100" : "opacity-0 group-focus-visible:opacity-100")} />
		</button>
	);
}
