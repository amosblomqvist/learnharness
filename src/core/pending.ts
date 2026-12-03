// Scans over grouped client view messages; scans over the native record live in native-messages.ts.
interface UIMessage {
	role?: string;
	parts: Array<Record<string, unknown> & { type: string }>;
}

function isToolUIPart(part: UIMessage["parts"][number]): boolean {
	return part.type.startsWith("tool-") && typeof part.toolCallId === "string";
}

export interface PendingToolCall {
	toolCallId: string;
	tool: string;
	/** Lets the composer pick note vs answer mode. */
	input: unknown;
}

/** Client-only identity (the view may group several native assistants); never persisted or sent in an answer. */
export interface PendingQuestion extends PendingToolCall {
	messageId: string;
	contentIndex: number;
	/** Stable across live and persisted stamps; reused call ids also include their native occurrence. */
	key: string;
}

/** Render in the question dock and gate the composer. */
export const QUESTION_TOOLS = [
	"quiz",
	"probe",
	"ask_user_question",
	"explain",
	"recall",
] as const;

/** Shared by the dock and the dismissal path so they never disagree on a tool's kind. */
export function toolQuestionKind(tool: string): "quiz" | "ask" | "explain" {
	return tool === "quiz" || tool === "probe" ? "quiz" : tool === "explain" || tool === "recall" ? "explain" : "ask";
}

// Only job tools are toggleable: turning off quiz/ask, filesystem, plan tools or probe_done would break
// assessment or leave the prober unable to finish.
export const TOGGLEABLE_TOOLS = ["research", "demo", "visual", "pdf"] as const;

/** `explain: true` switches quizzing to free recall and drops the MC quiz; `quiz` itself is never writable. */
export const WRITABLE_TOOL_KEYS = [...TOGGLEABLE_TOOLS, "explain"] as const;

/** Absent means enabled; an explicit `false` removes the tool, whatever its name. */
export type EnabledTools = Partial<Record<string, boolean>>;

export function filterEnabledTools<T>(tools: Record<string, T>, enabled?: EnabledTools): Record<string, T> {
	if (!enabled) return tools;
	const out: Record<string, T> = {};
	for (const [name, tool] of Object.entries(tools)) {
		if (enabled[name] === false) continue;
		out[name] = tool;
	}
	return out;
}

// Newest message first but parts forward, so parallel question calls are answered in the order asked.
function findPending(messages: UIMessage[], names: readonly string[], authority?: string | PendingQuestion): PendingToolCall | null {
	for (let m = messages.length - 1; m >= 0; m--) {
		const msg = messages[m]!;
		for (let p = 0; p < msg.parts.length; p++) {
			const part = msg.parts[p]!;
			if (isToolUIPart(part) && part.state === "input-available") {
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

/** View messages lose native assistant boundaries, so native callers pass the exact occurrence and never fall
 *  back to an older question. null means no native pending question; undefined is for view-only callers. */
export function findPendingToolCall(messages: UIMessage[], authority: PendingQuestion | null): PendingQuestion | null;
export function findPendingToolCall(messages: UIMessage[], authority?: string | null): PendingToolCall | null;
export function findPendingToolCall(messages: UIMessage[], authority?: string | PendingQuestion | null): PendingToolCall | null {
	if (authority === null) return null;
	return findPending(messages, QUESTION_TOOLS, authority);
}

const ACTIVITY_LABELS: Record<string, string> = {
	read: "Reading a file…",
	ls: "Listing a directory…",
	find: "Finding files…",
	grep: "Searching file contents…",
	research: "Dispatching research…",
	demo: "Building a demo…",
	visual: "Making a visual…",
	pdf: "Reading a PDF…",
	plan_init: "Drawing up the plan…",
	probe_done: "Concluding the assessment…",
};

export function toolActivityLabel(tool: string): string {
	if ((QUESTION_TOOLS as readonly string[]).includes(tool)) return "Writing a question…";
	return ACTIVITY_LABELS[tool] ?? "Working…";
}


