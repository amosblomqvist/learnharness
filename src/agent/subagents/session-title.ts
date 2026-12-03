import { randomUUID } from "node:crypto";
import type { PiEngine } from "../models.ts";
import { runSubagent } from "./pi-run.ts";
import { callUsageSteps } from "../../core/fallback-usage.ts";
import { citationsToReadableText } from "../../core/citations.ts";
import { TITLE_MAX_CHARS, titleFromPrompt } from "../../core/contracts/graph.ts";
import type { CallUsage, ChatKind, ChatRecord } from "../../core/contracts/chat.ts";
import { emit } from "../../core/events.ts";
import { memoryTokens } from "../../core/memory.ts";
import { failedOutputCallIds, recapTextBlocks, sendToUserText, SEND_TO_USER_TOOL, type LhMessage } from "../../core/native-messages.ts";
import type { ChatStore } from "../../core/ports.ts";

/**
 * THE SESSION TITLE: after a session's first turn settles, one short call on
 * the cheap slot names the session from what has been said, replacing the
 * learner's first message as the title. "Regenerate title" runs the same call
 * on demand for any session.
 *
 * The call is a zero-tool one-shot. It sees the learner's messages, the
 * tutor's prose and the ARGUMENTS of the tutor's tool calls, never tool
 * results. It writes through a compare-and-set against the title it started
 * from, so a rename by hand during the run wins, and an automatic run only
 * ever replaces a title that is still the first message. Its cost is
 * recorded on the session, like a side answer's.
 *
 * Layering: this module imports nothing from src/server. The production
 * engine is injected by src/server/session-title.ts.
 */

export const SESSION_TITLE_INSTRUCTIONS = `You name sessions in a learning app. You are given the start of one session: the learner's messages, the tutor's prose, and the arguments of the tutor's tool calls (the questions it posed, the documents it opened, the plan it drafted). Tool results are not shown.

Reply with the title only: one line, nothing else.

- Name what the session is about as a short noun phrase: the subject and the specific topic, chapter or skill. Prefer the concrete topic the conversation reveals over the learner's literal request.
- Write the title in the language the learner writes in.
- Keep it short: at most 16 characters in Chinese or Japanese, at most 6 words in other languages.
- Keep a course, textbook or document name the learner uses when it identifies the topic.
- No quotation marks, no trailing punctuation, no emoji, and no filler such as "Learning", "Session on", "讲解" or "学习".
- Never include names, file paths, credentials or other personal details.
- In an interview about the learner's own background and goals, name it as such.
- If the topic is still unclear, name what the learner asked for as closely as the conversation allows.`;

/** What the model reads: about this many tokens, the first 3,000 and the last 1,000 when the session is longer. */
export const TITLE_INPUT_BUDGET_TOKENS = 4000;
const TITLE_HEAD_TOKENS = 3000;
const TITLE_TAIL_TOKENS = 1000;
/** A tool call's arguments are cut here; the tutor's own prose is never cut except by the overall budget. */
export const TITLE_TOOL_ARGS_MAX_CHARS = 1000;
/** Failed automatic attempts per session (this app run) before it stops trying. */
export const TITLE_AUTO_MAX_FAILURES = 3;
const OMITTED_LINE = "[… earlier conversation omitted …]";

// ─── the input ───────────────────────────────────────────────────────────────

/** Learner text only: a picture contributes nothing, and never its base64. */
function learnerText(content: unknown): string {
	if (typeof content === "string") return citationsToReadableText(content);
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content as Array<string | { type?: string; text?: unknown }>) {
		if (typeof block === "string") parts.push(citationsToReadableText(block));
		else if (block?.type === "text" && typeof block.text === "string") parts.push(citationsToReadableText(block.text));
	}
	return parts.join("\n");
}

function toolArguments(args: unknown): string {
	let json: string;
	try { json = JSON.stringify(args) ?? ""; } catch { json = ""; }
	return json.length > TITLE_TOOL_ARGS_MAX_CHARS ? `${json.slice(0, TITLE_TOOL_ARGS_MAX_CHARS)}…` : json;
}

/** The labeled text of one message, or null when it contributes nothing. */
function titleSegment(message: LhMessage, failedOutputs: ReadonlySet<string>, recapIndexes?: ReadonlySet<number>): string | null {
	const role = (message as { role?: string }).role;
	if (role === "user") {
		const text = learnerText((message as { content: unknown }).content).trim();
		return text ? `[LEARNER] ${text}` : null;
	}
	if (role === "custom") {
		// The learner's own submissions in a practice session. Every other
		// marker (map picks, steers, handoffs, compaction, side questions) is
		// not the learner's words or the tutor's.
		const marker = message as { customType?: string; content?: unknown };
		if (marker.customType !== "practice-thinking" && marker.customType !== "plugin-problem-submission") return null;
		const text = learnerText(marker.content).trim();
		return text ? `[LEARNER] ${text}` : null;
	}
	if (role === "assistant") {
		const blocks: string[] = [];
		for (const [index, block] of (message as unknown as { content: Array<{ type: string; [key: string]: unknown }> }).content.entries()) {
			if (block.type === "text") {
				// A folded recap of already-delivered prose is thinking, not tutor prose.
				if (recapIndexes?.has(index)) continue;
				if (typeof block.text === "string" && block.text.trim()) blocks.push(block.text.trim());
			} else if (block.type === "toolCall") {
				if (typeof block.id === "string" && failedOutputs.has(block.id)) continue;
				if (block.name === SEND_TO_USER_TOOL) {
					// What the tutor said to the learner: prose, not a tool call.
					const prose = sendToUserText(block);
					if (prose) blocks.push(prose.trim());
				} else {
					const args = toolArguments(block.arguments);
					blocks.push(args && args !== "{}" ? `(tool call ${String(block.name)}: ${args})` : `(tool call ${String(block.name)})`);
				}
			}
			// thinking blocks are the model's private scratch
		}
		return blocks.length > 0 ? `[TUTOR] ${blocks.join("\n")}` : null;
	}
	return null; // tool results
}

/** The longest prefix (or suffix) of `text` that fits `tokens`. */
function clipToTokens(text: string, tokens: number, from: "start" | "end"): string {
	let low = 0;
	let high = text.length;
	const slice = (n: number) => (from === "start" ? text.slice(0, n) : text.slice(text.length - n));
	while (low < high) {
		const mid = Math.ceil((low + high) / 2);
		if (memoryTokens(slice(mid)) <= tokens) low = mid; else high = mid - 1;
	}
	return slice(low);
}

/**
 * The session as the title model reads it. Windowed to `budgetTokens` (the
 * first three quarters and the last quarter, with an omission line between)
 * when it is longer; a first turn normally fits whole. `lastMessageId` is the
 * last message that contributed text (the usage entry's provenance), or null
 * when none did.
 */
export function serializeForTitle(
	messages: readonly LhMessage[],
	opts: { budgetTokens?: number } = {},
): { text: string; lastMessageId: string | null } {
	const budget = opts.budgetTokens ?? TITLE_INPUT_BUDGET_TOKENS;
	const failedOutputs = failedOutputCallIds(messages);
	const recap = recapTextBlocks(messages, failedOutputs);
	const segments: Array<{ id: string; text: string }> = [];
	for (const message of messages) {
		const text = titleSegment(message, failedOutputs, recap.get(message.id));
		if (text) segments.push({ id: message.id, text });
	}
	const lastMessageId = segments.at(-1)?.id ?? null;
	if (segments.reduce((sum, segment) => sum + memoryTokens(segment.text), 0) <= budget) {
		return { text: segments.map((segment) => segment.text).join("\n\n"), lastMessageId };
	}
	const headBudget = Math.round(budget * (TITLE_HEAD_TOKENS / TITLE_INPUT_BUDGET_TOKENS));
	const tailBudget = budget - headBudget;
	const head: string[] = [];
	let used = 0;
	let headEnd = 0; // segments [0, headEnd) are whole in the head
	// A segment cut by the head budget keeps its start in the head; the tail
	// may still take its end, so a huge last message is not lost.
	let cut: { index: number; headChars: number } | null = null;
	for (; headEnd < segments.length; headEnd++) {
		const text = segments[headEnd]!.text;
		const tokens = memoryTokens(text);
		if (used + tokens <= headBudget) { head.push(text); used += tokens; continue; }
		const room = headBudget - used;
		if (room > 0) {
			const kept = clipToTokens(text, room, "start");
			head.push(`${kept}…`);
			cut = { index: headEnd, headChars: kept.length };
		}
		break;
	}
	const tail: string[] = [];
	used = 0;
	for (let i = segments.length - 1; i >= headEnd; i--) {
		// The cut segment contributes only what the head did not show.
		const text = cut && i === cut.index ? segments[i]!.text.slice(cut.headChars) : segments[i]!.text;
		if (!text) break;
		const tokens = memoryTokens(text);
		if (used + tokens <= tailBudget) { tail.unshift(text); used += tokens; continue; }
		const room = tailBudget - used;
		if (room > 0) tail.unshift(`…${clipToTokens(text, room, "end")}`);
		break;
	}
	return { text: [...head, OMITTED_LINE, ...tail].join("\n\n"), lastMessageId };
}

const KIND_LINE: Record<ChatKind, string> = {
	teach: "teaching session",
	practice: "practice session",
	intake: "interview about the learner's background and goals",
};

export function sessionTitlePrompt(kind: ChatKind | undefined, transcript: string): string {
	return `Session kind: ${KIND_LINE[kind ?? "teach"]}\n\nThe session so far:\n\n${transcript}`;
}

// ─── the output ──────────────────────────────────────────────────────────────

const WRAPPING_QUOTES: ReadonlyArray<readonly [string, string]> = [['"', '"'], ["'", "'"], ["“", "”"], ["‘", "’"], ["「", "」"], ["『", "』"]];
const TRAILING_PUNCTUATION = /[。.!！?？;；,，、:：]+$/u;

/** The model's reply as a title, or null when nothing usable is left. */
export function sanitizeGeneratedTitle(raw: string): string | null {
	let title = raw.split(/\r?\n/).map((line) => line.trim()).find((line) => line.length > 0) ?? "";
	title = title.replace(/^(?:title|标题)\s*[:：]\s*/iu, "");
	for (let guard = 0; guard < 4; guard++) {
		const before = title;
		const pair = WRAPPING_QUOTES.find(([open, close]) => title.length >= 2 && title.startsWith(open) && title.endsWith(close));
		if (pair) title = title.slice(pair[0].length, title.length - pair[1].length);
		title = title.replace(/\s+/g, " ").trim().replace(TRAILING_PUNCTUATION, "").trim();
		if (title === before) break;
	}
	if (!title) return null;
	return title.length > TITLE_MAX_CHARS ? titleFromPrompt(title) : title;
}

// ─── the runner ──────────────────────────────────────────────────────────────

/** The engine a run is given, or why it is refused (the server's role-engine shape). */
export type TitleEngineResult =
	| { ok: true; engine: PiEngine; modelId: string; usageAdmitted: () => boolean }
	| { ok: false; status: 503; body: unknown };

export type SessionTitleOutcome =
	| { status: "written"; title: string }
	| { status: "skipped"; reason: "not-eligible" | "empty-input" }
	| { status: "refused"; refusal: { status: 503; body: unknown } }
	| { status: "unusable" }
	| { status: "superseded" }
	| { status: "gone" };

export interface SessionTitleDeps {
	chatStore: Pick<ChatStore, "getChat" | "setGeneratedTitle" | "appendTurnUsage">;
	engineFor: (purpose: "foreground" | "background") => Promise<TitleEngineResult>;
	now?: () => string;
}

export interface SessionTitler {
	/** Name the session now. "auto" runs only while the title is still the
	 *  learner's first message, and stops after repeated failures; "manual"
	 *  (Regenerate title) runs for any session. One run per session: a second
	 *  call while one is going joins it and gets its outcome. Provider failures
	 *  throw; a cancelled run throws an AbortError. */
	run(chatId: string, mode: "auto" | "manual"): Promise<SessionTitleOutcome>;
}

interface TitleRun { controller: AbortController; mode: "auto" | "manual"; done: Promise<SessionTitleOutcome> }
interface SessionTitleGlobal {
	__lhSessionTitleRuns?: Map<string, TitleRun>;
	__lhSessionTitleFailures?: Map<string, number>;
}
/** Shared across module instances (Next compiles each route entry separately). */
const runs = (): Map<string, TitleRun> => ((globalThis as typeof globalThis & SessionTitleGlobal).__lhSessionTitleRuns ??= new Map());
const failures = (): Map<string, number> => ((globalThis as typeof globalThis & SessionTitleGlobal).__lhSessionTitleFailures ??= new Map());

/** Cancel a session's title run, if any (session deletion). */
export function abortSessionTitle(chatId: string): boolean {
	const run = runs().get(chatId);
	failures().delete(chatId);
	if (!run) return false;
	run.controller.abort();
	return true;
}

/** Failed automatic attempts so far in this app run. */
export function sessionTitleFailures(chatId: string): number {
	return failures().get(chatId) ?? 0;
}

/** Whether an automatic run may start for this record now. */
export function autoTitleEligible(record: Pick<ChatRecord, "titleSource">, failedAttempts: number): boolean {
	return record.titleSource === "prompt" && failedAttempts < TITLE_AUTO_MAX_FAILURES;
}

const isAbort = (error: unknown) => (error as { name?: string } | null)?.name === "AbortError";

export function createSessionTitler(deps: SessionTitleDeps): SessionTitler {
	const now = deps.now ?? (() => new Date().toISOString());

	async function execute(chatId: string, mode: "auto" | "manual", signal: AbortSignal): Promise<SessionTitleOutcome> {
		const record = deps.chatStore.getChat(chatId);
		if (!record) return { status: "gone" };
		if (mode === "auto" && !autoTitleEligible(record, sessionTitleFailures(chatId))) return { status: "skipped", reason: "not-eligible" };
		const input = serializeForTitle(record.messages);
		if (!input.lastMessageId) return { status: "skipped", reason: "empty-input" };
		const expected = { title: record.title, titleSource: record.titleSource };
		const resolved = await deps.engineFor(mode === "auto" ? "background" : "foreground");
		if (!resolved.ok) return { status: "refused", refusal: { status: resolved.status, body: resolved.body } };
		const countFailure = () => {
			if (mode === "auto") failures().set(chatId, sessionTitleFailures(chatId) + 1);
		};
		const steps: CallUsage[] = [];
		try {
			let text: string;
			try {
				({ text } = await runSubagent([], {
					role: "sessionTitle",
					engine: resolved.engine,
					systemPrompt: SESSION_TITLE_INSTRUCTIONS,
					prompt: sessionTitlePrompt(record.kind, input.text),
					maxTurns: 1,
					abortSignal: signal,
					chatId,
					// Regenerate is the learner waiting: it does not queue behind background work.
					bypassWorkerRequestAdmission: mode === "manual",
					onUsage: (usage) => steps.push(...callUsageSteps(usage, resolved.modelId)),
				}));
			} catch (error) {
				if (!isAbort(error)) countFailure();
				throw error;
			}
			const title = sanitizeGeneratedTitle(text);
			if (!title) {
				countFailure();
				return { status: "unusable" };
			}
			const written = deps.chatStore.setGeneratedTitle(chatId, title, expected);
			if (written.status === "written") failures().delete(chatId);
			return written.status === "written" ? { status: "written", title } : { status: written.status };
		} finally {
			// Money was spent whether or not a title came of it.
			if (steps.length > 0 && resolved.usageAdmitted()) {
				try {
					deps.chatStore.appendTurnUsage(chatId, {
						id: `title_${randomUUID()}`,
						kind: "title",
						messageId: input.lastMessageId,
						at: now(),
						model: resolved.modelId,
						steps,
					});
					emit("record-changed", { chatId }); // an open chat refreshes its cost
				} catch { /* the session was deleted: no usage destination */ }
			}
		}
	}

	const titler: SessionTitler = {
		run(chatId, mode) {
			const registry = runs();
			const active = registry.get(chatId);
			if (active) {
				if (mode === "manual" && active.mode === "auto") {
					// Join it (no double spend), but an automatic run may have been
					// refused where a manual one is allowed: then run it properly.
					return active.done.then((outcome) => (outcome.status === "refused" || outcome.status === "skipped" ? titler.run(chatId, "manual") : outcome));
				}
				return active.done;
			}
			const controller = new AbortController();
			const done = execute(chatId, mode, controller.signal).finally(() => {
				if (registry.get(chatId)?.controller === controller) registry.delete(chatId);
			});
			registry.set(chatId, { controller, mode, done });
			return done;
		},
	};
	return titler;
}
