/**
 * Generated session names (#305): one small background call to the Cheap
 * model, started with the first message or by Regenerate. A failure keeps
 * the current name, and a rename made while the model works always wins.
 */
import type { Usage } from "@earendil-works/pi-ai";
import { setTimeout as delay } from "node:timers/promises";
import { parseSessionName, REGENERATE_NAME_PROMPT, SESSION_NAME_PROMPT, sessionNameContext } from "../core/session-name.ts";
import { emit } from "../core/events.ts";
import type { CallUsage } from "../core/contracts.ts";
import type { ChatStore } from "../core/ports.ts";
import type { PiEngine } from "../agent/models.ts";
import { runSubagent } from "../agent/subagents/pi-run.ts";
import { chatDeletionReserved } from "./chat-deletion-reservation.ts";

/** A reason the learner can act on, safe to show as it is. */
export class SessionNameError extends Error {}

export type SessionNameKind = "initial" | "regenerate";
export type SessionNameResult = { ok: true; title: string } | { ok: false; error: string };

/** Ties the call to a plugin session's live registration. */
export interface SessionNameAuthority {
	assertDispatch?: () => void;
	signal?: AbortSignal;
}

export interface SessionNamerDeps {
	chatStore: Pick<ChatStore, "getChat" | "saveGeneratedTitle" | "appendTurnUsage">;
	/** The naming engine, or a SessionNameError that says why there is none. */
	engine: (authority: SessionNameAuthority) => Promise<PiEngine>;
	/** Injectable model call (tests). */
	generate?: typeof generateName;
	retryDelayMs?: number;
}

const POLICY = {
	initial: { attempts: 3, timeoutMs: 45_000 },
	regenerate: { attempts: 1, timeoutMs: 120_000 },
} as const satisfies Record<SessionNameKind, { attempts: number; timeoutMs: number }>;

// On globalThis because each route compiles to its own module instance.
const host = globalThis as typeof globalThis & { __lhSessionNaming?: Set<string> };
const running = host.__lhSessionNaming ??= new Set();

export function sessionNaming(chatId: string): boolean {
	return running.has(chatId);
}

async function generateName(engine: PiEngine, systemPrompt: string, prompt: string, signal: AbortSignal, onUsage: (usage: Usage) => void): Promise<string | null> {
	const { text, newMessages } = await runSubagent([], {
		role: "sessionName", engine, prompt, systemPrompt, maxTurns: 1, abortSignal: signal, onUsage,
	});
	const cutOff = newMessages.some((message) => message.role === "assistant" && message.stopReason === "length");
	return cutOff ? null : parseSessionName(text);
}

/** Name one session. Never throws; returns the name the session ends up with. */
export async function nameSession(deps: SessionNamerDeps, chatId: string, kind: SessionNameKind, authority: SessionNameAuthority = {}): Promise<SessionNameResult> {
	if (running.has(chatId)) return { ok: false, error: "This session is already being named." };
	const record = deps.chatStore.getChat(chatId);
	if (!record) return { ok: false, error: "This session no longer exists." };
	if (kind === "initial" && record.titleRenamed) return { ok: true, title: record.title };
	const context = sessionNameContext(record);
	if (!context) return { ok: false, error: "This session has no messages to name it from yet." };
	const prompt = kind === "regenerate" ? `CURRENT NAME:\n${record.title}\n\n${context}` : context;

	const systemPrompt = kind === "regenerate" ? REGENERATE_NAME_PROMPT : SESSION_NAME_PROMPT;
	const { attempts, timeoutMs } = POLICY[kind];
	const signal = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(authority.signal ? [authority.signal] : [])]);
	const steps: CallUsage[] = [];
	let engine: PiEngine | undefined;
	running.add(chatId);
	emit("chats-changed", {});
	try {
		engine = await deps.engine(authority);
		for (let attempt = 1; ; attempt++) {
			try {
				const name = await (deps.generate ?? generateName)(engine, systemPrompt, prompt, signal, (usage) => steps.push({
					inputTokens: usage.input,
					outputTokens: usage.output,
					cacheReadTokens: usage.cacheRead,
					cacheWriteTokens: usage.cacheWrite,
					cacheWrite1hTokens: usage.cacheWrite1h ?? 0,
					reasoningTokens: usage.reasoning ?? 0,
				}));
				if (!name) throw new Error("The reply was not usable as a name");
				authority.assertDispatch?.();
				if (chatDeletionReserved(chatId)) return { ok: false, error: "This session is being deleted." };
				const title = deps.chatStore.saveGeneratedTitle(chatId, name, record.title);
				return title === null ? { ok: false, error: "This session no longer exists." } : { ok: true, title };
			} catch (error) {
				if (attempt >= attempts || signal.aborted) throw error;
				await delay((deps.retryDelayMs ?? 2_000) * attempt, undefined, { signal });
			}
		}
	} catch (error) {
		if (error instanceof SessionNameError) return { ok: false, error: error.message };
		console.error(`[chat ${chatId}] naming failed:`, error);
		return { ok: false, error: "The Cheap model could not name this session. Try again." };
	} finally {
		running.delete(chatId);
		if (engine && steps.length) recordUsage(deps, chatId, engine, steps);
		emit("chats-changed", {});
	}
}

function recordUsage(deps: SessionNamerDeps, chatId: string, engine: PiEngine, steps: CallUsage[]): void {
	const messages = deps.chatStore.getChat(chatId)?.messages;
	if (!messages) return; // deleted meanwhile
	const id = crypto.randomUUID();
	try {
		deps.chatStore.appendTurnUsage(chatId, {
			id,
			messageId: messages.find((message) => message.role === "user")?.id ?? id,
			at: new Date().toISOString(),
			model: `${engine.model.provider}:${engine.model.id}`,
			steps,
			purpose: "session-name",
		});
	} catch (error) {
		console.error(`[chat ${chatId}] naming usage could not be saved:`, error);
	}
}
