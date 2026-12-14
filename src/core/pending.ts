/**
 * Wave D: these scans read VIEW messages (core/view.ts LhViewMessage — the
 * client's grouped transcript). The part shapes are the same vocabulary the
 * pre-Wave-D client dialect used; a tool part is structural: `tool-` prefix +
 * toolCallId. The server-side record scans (danglingQuestionOf over native
 * LhMessage[]) live in native-messages.ts.
 */
import { translateEn, type Translate } from "./i18n.ts";

interface UIMessage {
	role?: string;
	parts: Array<Record<string, unknown> & { type: string }>;
}

function isToolUIPart(part: UIMessage["parts"][number]): boolean {
	return part.type.startsWith("tool-") && typeof part.toolCallId === "string";
}

/**
 * The pending-question gate: an unanswered QUESTION tool part (quiz/ask)
 * blocks the composer — one question at a time, mirroring the teacher's
 * prompt contract. Derived client state; the server enforces nothing.
 *
 * Scan order: MESSAGES newest-first (a later turn's live question supersedes
 * an older dangling one), but PARTS forward within a message — the model's
 * FIRST unanswered question is the dock subject. Parallel question calls
 * (pi executes them in one batch) are thus answered in the same order they
 * were asked, saved, and rendered as cards; a backward part scan reversed
 * that order (the live modal-realism observation).
 *
 * Job tool parts (research/demo/visual) never pend client-side — the async
 * protocol resolves them server-side with an immediate ack (see
 * contracts/jobs.ts "THE ASYNC PROTOCOL"), so job tools are NOT returned
 * here. This file carries only the question gate and the shared scan helper.
 */
export interface PendingToolCall {
	toolCallId: string;
	tool: string;
	/** Tool input (quiz/ask args) — lets the composer pick note vs answer mode. */
	input: unknown;
}

/** Client-only identity: projection may group several native assistants.
 * Never persisted or sent as part of an answer event. */
export interface PendingQuestion extends PendingToolCall {
	messageId: string;
	contentIndex: number;
	/** Unique call ids stay stable across live → persisted message stamps.
	 * Reused ids include their native occurrence instead. */
	key: string;
}

/** Tools that render in the question dock and gate the composer. The
 * probe-phase names join their teach twins; old records keep teach names. */
export const QUESTION_TOOLS = [
	"quiz",
	"probe",
	"ask_user_question",
	"explain",
	"recall",
] as const;

/** Tool pairs swapped one-for-one by the quizzing mechanic (`agent.tools.explain`):
 *  teacher (`quiz` ↔ `explain`) and prober (`probe` ↔ `recall`). */
export const QUIZ_MECHANIC_PAIRS = [
	["quiz", "explain"],
	["probe", "recall"],
] as const;

/** The tool→kind map (the dock's own fold, named once — the dismissal
 *  path and the dock must never disagree on what a tool is). The probe
 *  names fold onto their teach kinds — the dock is kind-driven. */
export function toolQuestionKind(tool: string): "quiz" | "ask" | "explain" {
	return tool === "quiz" || tool === "probe" ? "quiz" : tool === "explain" || tool === "recall" ? "explain" : "ask";
}

/** Tools fulfilled by background sub-agent jobs (W2/W6). */
export const JOB_TOOLS = ["research", "demo", "visual"] as const;

// ─── Tool availability (2026-09 settings seam) ─────────────────────────────

/** The tools a user may toggle off in settings — THE DEFINITIVE LIST
 *  (adjudicated 2026-09-19, P2 reconciliation: the sub-agent JOB tools
 *  only — research/demo/visual/pdf). Deliberately NOT toggleable, ever:
 *  quiz + ask_user_question (the prober's flow is graded-quiz brackets →
 *  probe_done; quiz-off would collapse the assessment and teaching
 *  doctrine is built on graded verification — the wedge danger), the
 *  learner-filesystem set (user-decided 2026-09, sources v1: always-on),
 *  plan tools, and probe_done (it is how the phase ENDS — a prober that
 *  can never conclude is a lockout).
 *  The write side validates against this list (settings-body.ts: unknown
 *  key = 400 with the supported list); the read-side sanitizer stays
 *  lenient for forward-compat. The names are the MODEL-FACING tool names
 *  (research, not researcher; pdf is the PDF-reader dispatch, sources v0
 *  2026-09). */
export const TOGGLEABLE_TOOLS = ["research", "demo", "visual", "pdf"] as const;

export const QUERY_SESSIONS_TOOL = "query_sessions";

/** Writable agent.tools keys: the job toggles, the main-session memory
 * switch, and the quizzing-mechanics switch (`explain: true` arms free
 * recall). `quiz` itself stays mechanics-managed, not individually writable. */
export const WRITABLE_TOOL_KEYS = [...TOGGLEABLE_TOOLS, "explain", QUERY_SESSIONS_TOOL] as const;

/** The resolved settings → factory seam shape (Platform wires chat-handler
 *  to pass this through from the settings record; storage and defaults are
 *  Platform's lane). JSON-native: a partial record keyed by tool name.
 *  Absent key / undefined = enabled — old records behave exactly as today.
 *  Any explicit `false` removes that tool from the registry, whatever its
 *  name — the machinery stays generic for future toggleables. */
export type EnabledTools = Partial<Record<string, boolean>>;

/** Drop every tool the resolved settings mark as disabled. The single
 *  filtering site every factory shares (prober/teacher). */
export function filterEnabledTools<T>(tools: Record<string, T>, enabled?: EnabledTools): Record<string, T> {
	if (!enabled) return tools;
	const out: Record<string, T> = {};
	for (const [name, tool] of Object.entries(tools)) {
		if (enabled[name] === false) continue;
		out[name] = tool;
	}
	return out;
}

function findPending(messages: UIMessage[], names: readonly string[], authority?: string | PendingQuestion): PendingToolCall | null {
	for (let m = messages.length - 1; m >= 0; m--) {
		const msg = messages[m]!;
		for (let p = 0; p < msg.parts.length; p++) {
			const part = msg.parts[p]!;
			if (isToolUIPart(part) && !part.pluginQuestion && part.state === "input-available") {
				const tool = part.type.slice("tool-".length);
				if (!names.includes(tool)) continue;
				if (typeof authority === "object") {
					if (part.toolCallId !== authority.toolCallId || tool !== authority.tool ||
						part.sourceMessageId !== authority.messageId || part.sourceContentIndex !== authority.contentIndex) continue;
					return authority;
				}
				if (authority === undefined || part.toolCallId === authority) {
					return { toolCallId: part.toolCallId as string, tool, input: part.input };
				}
			}
		}
	}
	return null;
}

/** Grouped view messages lose native assistant boundaries. Native callers
 * supply the exact occurrence, not just an id: its OWN part must have cleared
 * validation. Never fall back to an older available question.
 * null means no native pending question; undefined keeps view-only callers.
 * The string overload is retained for view-only/id-filter consumers. */
export function findPendingToolCall(messages: UIMessage[], authority: PendingQuestion | null): PendingQuestion | null;
export function findPendingToolCall(messages: UIMessage[], authority?: string | null): PendingToolCall | null;
export function findPendingToolCall(messages: UIMessage[], authority?: string | PendingQuestion | null): PendingToolCall | null {
	if (authority === null) return null;
	return findPending(messages, QUESTION_TOOLS, authority);
}

// ─── Turn activity label (2026-09-19, the “Writing a question…” fix) ──────

/**
 * The transcript's turn-activity shimmer text: what the teacher is
 * doing RIGHT NOW. A tool part sits in `input-streaming` for its whole
 * execution (the bridge defers `tool-input-available` to
 * tool_execution_end — the invalid-input gate for the question dock), so
 * keying the old “Writing a question…” shimmer on ANY streaming tool
 * part mislabeled minutes-long local greps as question-writing. The label
 * now names the actual activity; chat.tsx gates it on `!pending` and
 * renders it as the quiet transcript shimmer.
 */
/** The tool names that carry a dedicated activity label in the catalog
 *  (`toolActivity.*`); every other tool falls back to `toolActivity.working`.
 *  The EN values are verbatim mirrors of the pre-i18n labels — pinned by
 *  stream-activity.test.ts and render-live-tool-card.test.tsx. */
const ACTIVITY_TOOLS = new Set([
	"read",
	"ls",
	"find",
	"grep",
	"research",
	"demo",
	"visual",
	"pdf",
	"plan_init",
	"probe_done",
]);

/** The activity label for ONE running tool (owner, streaming round
 *  2026-10-01): the live tool-input card carries it inline — spinner +
 *  shimmered label on the card itself, replacing the retired transcript
 *  bottom line. Question tools are excluded here: their input-streaming
 *  part renders in the dock, never a live card. The optional translate
 *  seam (the subscription-stream precedent) keeps the bare call on the
 *  EN catalog — byte-identical to the pre-i18n labels. */
export function toolActivityLabel(tool: string, translate: Translate = translateEn): string {
	if ((QUESTION_TOOLS as readonly string[]).includes(tool)) return translate("toolActivity.question");
	return translate(ACTIVITY_TOOLS.has(tool) ? `toolActivity.${tool}` : "toolActivity.working");
}

export function streamingToolActivity(messages: UIMessage[], translate: Translate = translateEn): string | null {
	const last = messages.at(-1);
	if (!last || last.role !== "assistant") return null;
	for (const part of last.parts) {
		if (isToolUIPart(part) && part.state === "input-streaming") {
			return toolActivityLabel(part.type.slice("tool-".length), translate);
		}
	}
	return null;
}


