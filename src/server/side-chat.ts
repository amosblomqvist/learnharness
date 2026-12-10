/** Combined side-question service: #487's durable, server-owned lifecycle
 * behind #451's floating companion. One thread per explanation/check segment.
 * Every main request captures new raw activity across all threads. Delivery
 * is append-only; a live helper never delays the teacher. */
import { randomUUID } from "node:crypto";
import { emit } from "../core/events.ts";
import type { ChatRecord, SideChatMessage, SideChatThread } from "../core/contracts.ts";
import type { ChatStore } from "../core/ports.ts";
import { failedOutputCallIds, newMessageId, userFacingTextOf } from "../core/native-messages.ts";
import {
	newSideQuestion, newSideThread, sideSegmentId, sideChatLessonDocument,
	sideChatModelTurns, sideInitialContext, sideThreadAwaitsAnswer, type SideAskInput,
} from "../core/side-chat.ts";
import { collectCitations } from "../core/citations.ts";
import { COMPACTION_RESERVE_TOKENS } from "../core/compaction.ts";
import { resolveSideQuestionSpec } from "../core/settings-resolution.ts";
import { modelsNotConfigured, providerKeyMissing as providerKeyMissingEnvelope } from "../core/settings.ts";
import { piEngineForSpec, type PiEngine } from "../agent/models.ts";
import { isSubscriptionProvider } from "../agent/subscription-connections.ts";
import { ANTIGRAVITY_PROVIDER } from "../core/contracts/antigravity.ts";
import { usageWasAdmitted } from "../agent/subscription-request-cycle.ts";
import { composeSideChatInstructions, sideNativeMessages, streamSideAnswer } from "../agent/side-chat.ts";
import { closeLiveAcpSession, commitLiveAcpSession, verifyAcpResumePrefix, type RunAcpBinary } from "../agent/antigravity/acp-agent.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { projectNativePoseMessages } from "./antigravity-pose.ts";
import { providerKeyPresent } from "./keys.ts";
import { refreshConnectionCatalog } from "./model-catalog.ts";
import { awaitCompaction } from "./compaction.ts";

export type SideStreamEvent =
	| { type: "thread"; thread: SideChatThread }
	| { type: "text"; text: string }
	| { type: "done"; thread: SideChatThread }
	| { type: "error"; error: string };
type SideEngine = PiEngine & { sideUsageAdmitted?: () => boolean };
type CachedSideEngine = SideEngine | "metadata-unavailable" | null;
const NATIVE_SIDE_UNSYNCHRONIZED = "This Antigravity side answer is saved, but its native continuation is not synchronized. This thread cannot be continued with Antigravity.";
const NATIVE_SIDE_METADATA_UNAVAILABLE = "Antigravity model metadata is not available yet. Refresh the model catalog and reload this side conversation to check whether it can be resumed.";
export interface SideChatDeps {
	chatStore: ChatStore;
	engineFor: (record: ChatRecord) => Promise<SideEngine | Response>;
	/** Pure cached resolution for read projections; never probes a provider. */
	cachedEngineFor?: (record: ChatRecord) => CachedSideEngine;
	instructions: () => string;
	beforeAsk?: (chatId: string) => Promise<void>;
	/** Host-only offline transport fixture. */
	runAcp?: RunAcpBinary;
}
interface SideRun {
	controller: AbortController;
	text: string;
	answerId: string;
	model: string;
	updatedAt: string;
	operationId?: string;
	listeners: Set<(event: SideStreamEvent) => void>;
	settled: Promise<void>;
}
export interface SideChatService {
	list(chatId: string): { threads: SideChatThread[]; answering: Record<string, string> } | null;
	projectThreads(record: ChatRecord): SideChatThread[];
	ask(chatId: string, input: SideAskInput): Promise<Response>;
	watch(chatId: string, threadId: string): Response;
	/** Pure snapshot, including current streamed text. The caller publishes
	 * new deltas at model-request boundaries, without waiting for a helper. */
	snapshot(chatId: string): SideChatThread[];
	setOpen(chatId: string, threadId: string, open: boolean): SideChatThread | "unknown-chat" | "unknown-thread";
	stop(chatId: string, threadId: string): boolean;
	stopAll(chatId: string): void;
	settled(chatId: string, threadId: string): Promise<void>;
}
const runKey = (chatId: string, threadId: string) => `${chatId}\u0000${threadId}`;
const encoder = new TextEncoder();
const nativeSideOwner = (chatId: string, thread: SideChatThread) => JSON.stringify(["side-thread", chatId, thread.id, thread.createdAt, thread.anchor]);

function cachedNativeSideEngine(record: ChatRecord): CachedSideEngine {
	const spec = resolveSideQuestionSpec(record.settings, stores.settingsStore.readSettings());
	if (spec?.provider !== ANTIGRAVITY_PROVIDER) return null;
	try { return piEngineForSpec(spec); }
	catch { return "metadata-unavailable"; }
}

export function createSideChatService(deps: SideChatDeps): SideChatService {
	const runs = new Map<string, SideRun>();
	const nativeNamespace = randomUUID();
	const announce = (chatId: string) => emit("side-chats-changed", { chatId });
	function projectThread(record: ChatRecord, thread: SideChatThread): SideChatThread {
		if (runs.has(runKey(record.id, thread.id))) return thread;
		const index = thread.messages.findLastIndex(message => message.role === "assistant");
		const last = thread.messages[index];
		if (last?.role !== "assistant" || !last.model?.startsWith(`${ANTIGRAVITY_PROVIDER}:`) || last.error !== undefined || last.stopped) return thread;
		const engine = (deps.cachedEngineFor ?? cachedNativeSideEngine)(record);
		if (!engine || engine !== "metadata-unavailable" && engine.model.provider !== ANTIGRAVITY_PROVIDER) return thread; // another selected provider may read historical text
		const reference = deps.chatStore.getSideAntigravityResume(record.id, thread.id);
		const completePrefix = reference && reference.messageCount > index && reference.messageCount <= thread.messages.length;
		const error = !completePrefix ? NATIVE_SIDE_UNSYNCHRONIZED : engine === "metadata-unavailable" ? NATIVE_SIDE_METADATA_UNAVAILABLE
			: last.model !== `${engine.model.provider}:${engine.model.id}` || !verifyAcpResumePrefix({ owner: nativeSideOwner(record.id, thread), reference,
				messages: sideNativeMessages(thread.messages.slice(0, reference.messageCount), engine), modelId: engine.model.id, thinkingLevel: engine.level ?? "off" }) ? NATIVE_SIDE_UNSYNCHRONIZED : undefined;
		return error ? { ...thread, messages: thread.messages.map((message, at) => at === index ? { ...message, error } : message) } : thread;
	}
	function projectThreads(record: ChatRecord): SideChatThread[] {
		return (record.sideChats ?? []).map(thread => projectThread(record, thread));
	}
	function selectionStillCurrent(record: ChatRecord, engine: SideEngine): boolean {
		if (!deps.cachedEngineFor) return true; // injected transport's own selection gate
		const selected = deps.cachedEngineFor(record);
		return !!selected && selected !== "metadata-unavailable" && selected.model.provider === ANTIGRAVITY_PROVIDER && selected.model.id === engine.model.id && selected.level === engine.level;
	}
	function markNativeSideUnsynchronized(chatId: string, thread: SideChatThread, answerId: string): SideChatThread {
		const unavailable = { ...thread, messages: thread.messages.map(message => message.id === answerId ? { ...message, error: NATIVE_SIDE_UNSYNCHRONIZED } : message) };
		try { deps.chatStore.saveSideAntigravityResume(chatId, thread, deps.chatStore.getSideAntigravityResume(chatId, thread.id), undefined, unavailable.messages); }
		catch (error) { console.error(`[chat ${chatId}] could not save native side continuation error`, error); }
		// The live terminal view must fail even if the write failed; the
		// read-only projection covers this same gap after a crash/reload.
		return unavailable;
	}

	function list(chatId: string) {
		const record = deps.chatStore.getChat(chatId);
		if (!record) return null;
		const answering: Record<string, string> = {};
		for (const thread of record.sideChats ?? []) {
			const run = runs.get(runKey(chatId, thread.id));
			if (run) answering[thread.id] = run.text;
		}
		return { threads: projectThreads(record), answering };
	}

	function responseFor(chatId: string, thread: SideChatThread, run?: SideRun): Response {
		let detach = () => {};
		const body = new ReadableStream<Uint8Array>({
			start(stream) {
				let closed = false;
				const write = (event: SideStreamEvent) => {
					if (!closed) { try { stream.enqueue(encoder.encode(`${JSON.stringify(event)}\n`)); } catch { closed = true; } }
				};
				const close = () => {
					if (closed) return;
					closed = true;
					try { stream.close(); } catch { /* detached view */ }
				};
				const listener = (event: SideStreamEvent) => {
					write(event);
					if (event.type === "done" || event.type === "error") { run?.listeners.delete(listener); close(); }
				};
				write({ type: "thread", thread });
				if (!run) { write({ type: "done", thread }); close(); return; }
				write({ type: "text", text: run.text });
				run.listeners.add(listener);
				detach = () => { closed = true; run.listeners.delete(listener); };
				void run.settled.then(() => {
					if (closed) return;
					const record = deps.chatStore.getChat(chatId);
					const latest = record && projectThreads(record).find((entry) => entry.id === thread.id && entry.createdAt === thread.createdAt && JSON.stringify(entry.anchor) === JSON.stringify(thread.anchor));
					write(latest ? { type: "done", thread: latest } : { type: "error", error: "The session is gone." });
					run.listeners.delete(listener);
					close();
				});
			},
			cancel() { detach(); }, // closing/reloading a view does not kill the call
		});
		return new Response(body, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache, no-transform" } });
	}

	function watch(chatId: string, threadId: string): Response {
		const record = deps.chatStore.getChat(chatId);
		if (!record) return Response.json({ error: "Unknown chat" }, { status: 404 });
		const thread = projectThreads(record).find((entry) => entry.id === threadId);
		return thread ? responseFor(chatId, thread, runs.get(runKey(chatId, threadId))) : Response.json({ error: "Unknown side conversation" }, { status: 404 });
	}

	async function ask(chatId: string, input: SideAskInput): Promise<Response> {
		await deps.beforeAsk?.(chatId);
		const initial = deps.chatStore.getChat(chatId);
		if (!initial) return Response.json({ error: "Unknown chat" }, { status: 404 });
		const engine = await deps.engineFor(initial);
		if (engine instanceof Response) return engine;
		// No awaits between reading, deduplicating, saving and registration.
		const record = deps.chatStore.getChat(chatId);
		if (!record) return Response.json({ error: "Unknown chat" }, { status: 404 });
		const threads = record.sideChats ?? [];
		let target = input.threadId ? threads.find((thread) => thread.id === input.threadId) : undefined;
		if (input.threadId && !target) return Response.json({ error: "Unknown side conversation" }, { status: 404 });
		if (!target && input.anchor) {
			const segment = sideSegmentId(record.messages, input.anchor.messageId);
			if (!segment) return Response.json({ error: "The source is not a teaching segment in this session" }, { status: 400 });
			target = threads.find((thread) => thread.anchor.messageId === segment) ?? newSideThread({
				...input.anchor, messageId: segment, partId: `${segment}-t0`, blockIndex: 0,
				// The client chooses a segment, not what the tutor allegedly said.
				blockText: userFacingTextOf(record.messages.find((message) => message.id === segment && message.role === "assistant")?.content ?? [], failedOutputCallIds(record.messages)).join("\n\n").slice(0, 4_000) || "This teaching segment and its associated question.",
			});
		}
		if (!target) return Response.json({ error: "A teaching segment or threadId is required" }, { status: 400 });
		if (input.quoteCitations) {
			if (input.quoteCitations.length !== input.quotes.length) return Response.json({ error: "Quote sources do not match the passages" }, { status: 400 });
			for (const [index, link] of input.quoteCitations.entries()) {
				const citations = collectCitations(link);
				const citation = citations[0]?.citation;
				const source = citation && record.messages.find((message) => message.id === citation.messageId && message.role === "assistant");
				if (citations.length !== 1 || citations[0]!.source !== link || !citation || citation.chatId !== chatId || citation.text.trim() !== input.quotes[index] || !source || sideSegmentId(record.messages, source.id) !== target.anchor.messageId) {
					return Response.json({ error: "The quoted source is not in this teaching segment" }, { status: 400 });
				}
			}
		}
		const key = runKey(chatId, target.id);
		const active = runs.get(key);
		if (input.requestId && (active?.operationId === input.requestId || target.messages.some((message) => message.id === input.requestId || message.requestId === input.requestId))) {
			return responseFor(chatId, projectThread(record, target), active);
		}
		if (active) return Response.json({ error: "This side conversation is still being answered" }, { status: 409 });

		let thread = target;
		let modelThread = target;
		if (input.retry) {
			const last = target.messages.at(-1);
			if (last?.role === "assistant" && last.error !== undefined) {
				// Keep failed evidence in durable/UI history; omit only from this retry request.
				modelThread = { ...target, messages: target.messages.slice(0, target.messages.findLastIndex((message) => message.role === "user") + 1) };
			} else if (!sideThreadAwaitsAnswer(target)) return Response.json({ error: "Nothing to retry" }, { status: 409 });
		} else {
			const question = newSideQuestion(input.text, input.quotes);
			if (input.quoteCitations?.length) question.quoteCitations = [...input.quoteCitations];
			if (input.requestId) question.id = input.requestId;
			thread = { ...target, open: true, messages: [...target.messages, question] };
			modelThread = thread;
		}
		const native = engine.model.provider === ANTIGRAVITY_PROVIDER;
		const reference = deps.chatStore.getSideAntigravityResume(chatId, thread.id);
		// The native thread owns past lesson context. Do not even construct
		// a replay turn list for the native continuation route.
		const lesson = !native || !reference ? sideChatLessonDocument(projectNativePoseMessages(record)) : "";
		const turns = native ? [] : sideChatModelTurns(modelThread, lesson);
		if (native) {
			const delta = modelThread.messages.slice(reference?.messageCount ?? 0);
			const referenceMatches = reference && verifyAcpResumePrefix({ owner: nativeSideOwner(chatId, thread), reference,
				messages: sideNativeMessages(modelThread.messages.slice(0, reference.messageCount), engine), modelId: engine.model.id, thinkingLevel: engine.level ?? "off" });
			if (!reference ? modelThread.messages.length !== 1 || modelThread.messages[0]?.role !== "user" :
				!referenceMatches || delta.filter(message => message.role === "user").length !== 1 || delta.some(message => message.role === "assistant" && message.error === undefined && !message.stopped)) {
				return Response.json({ error: "Antigravity needs one new question and a synchronized native side thread for follow-ups. Retry a pending question or select another model." }, { status: 409 });
			}
		}
		if (!native && input.working?.trim()) turns[turns.length - 1]!.text += `\n\nLearner's current working (not submitted):\n${input.working.trim()}`;
		const instructions = deps.instructions();
		const estimatedTokens = Math.ceil((instructions.length + turns.reduce((sum, turn) => sum + turn.text.length, 0)) / 4);
		// A fresh native task has no session-reported capacity yet; its
		// catalogue placeholder is not a context measurement.
		if (engine.model.provider !== ANTIGRAVITY_PROVIDER && engine.model.contextWindow > 0 && estimatedTokens > Math.max(1, engine.model.contextWindow - Math.min(COMPACTION_RESERVE_TOKENS, engine.model.maxTokens))) {
			return Response.json({ error: "This side conversation and lesson exceed the selected model's context window. Select a model with a larger context window." }, { status: 400 });
		}
		const stored = deps.chatStore.updateSideChats(chatId, (current) => current.some((entry) => entry.id === thread.id)
			? current.map((entry) => entry.id === thread.id ? thread : entry) : [...current, thread]);
		if (!stored) return Response.json({ error: "Unknown chat" }, { status: 404 });
		if (!native && reference) deps.chatStore.saveSideAntigravityResume(chatId, thread, reference);
		const nativeKey = JSON.stringify(["side-thread", nativeNamespace, chatId, thread.id]);
		const nativeOwner = nativeSideOwner(chatId, thread);
		const run: SideRun = {
			controller: new AbortController(), text: "", answerId: newMessageId(), updatedAt: new Date().toISOString(),
			model: `${engine.model.provider}:${engine.model.id}`, operationId: input.requestId,
			listeners: new Set(), settled: Promise.resolve(),
		};
		runs.set(key, run);
		const broadcast = (event: SideStreamEvent) => {
			for (const listener of [...run.listeners]) { try { listener(event); } catch { /* detached view */ } }
		};
		announce(chatId);
		run.settled = (async () => {
			let settledThread: SideChatThread | undefined;
			try {
				const result = await streamSideAnswer({ engine, instructions, turns, signal: run.controller.signal, chatId, runId: run.answerId, runAcp: deps.runAcp,
					...(native ? { nativeThread: {
						messages: modelThread.messages, answerId: run.answerId,
						options: { chatId: nativeKey, resumeOwner: nativeOwner, resume: reference,
							invalidateResume: () => deps.chatStore.saveSideAntigravityResume(chatId, thread, reference),
							sidePromptContext: { ...(!reference ? { before: sideInitialContext(thread, lesson) } : {}), ...(input.working?.trim() ? { after: `Learner's current working (not submitted):\n${input.working.trim()}` } : {}) },
						},
						prepare: async () => {
							const current = deps.chatStore.getChat(chatId);
							if (!current) throw new Error("The session is gone.");
							const selected = await deps.engineFor(current);
							if (selected instanceof Response || selected.model.provider !== engine.model.provider || selected.model.id !== engine.model.id || selected.level !== engine.level) throw new Error("Native side model selection changed before dispatch");
						},
					} } : {}),
					onText: (text) => { run.text = text; run.updatedAt = new Date().toISOString(); broadcast({ type: "text", text }); },
				});
				const at = result.nativeAnswerAt ?? new Date().toISOString();
				const answer: SideChatMessage = {
					id: run.answerId, role: "assistant", text: result.text, at, model: run.model, requestId: input.requestId,
					...(result.outcome === "aborted" ? { stopped: true } : {}),
					...(result.outcome === "error" ? { error: result.errorMessage ?? "The model call failed." } : {}),
				};
				deps.chatStore.updateSideChats(chatId, (current) => current.map((entry) => {
					if (entry.id !== thread.id || native && (entry.createdAt !== thread.createdAt || JSON.stringify(entry.anchor) !== JSON.stringify(thread.anchor) || JSON.stringify(entry.messages) !== JSON.stringify(thread.messages))) return entry;
					settledThread = { ...entry, messages: [...entry.messages, answer] };
					return settledThread;
				}));
				if (result.usage && usageWasAdmitted(result.usage) && engine.sideUsageAdmitted?.() !== false) {
					try {
						deps.chatStore.appendTurnUsage(chatId, { id: run.answerId, messageId: answer.id, at, model: run.model, steps: [{
							inputTokens: result.usage.input, outputTokens: result.usage.output, cacheReadTokens: result.usage.cacheRead,
							cacheWriteTokens: result.usage.cacheWrite, cacheWrite1hTokens: result.usage.cacheWrite1h ?? 0,
							reasoningTokens: result.usage.reasoning ?? 0,
						}] });
					} catch { /* deleted session has no usage destination */ }
				}
				if (native && settledThread && result.outcome === "done") {
					const current = deps.chatStore.getChat(chatId);
					const unchanged = current && selectionStillCurrent(current, engine) && current.createdAt === record.createdAt && JSON.stringify(current.settings) === JSON.stringify(record.settings) && JSON.stringify(current.messages.slice(0, record.messages.length)) === JSON.stringify(record.messages) && !current.messages.slice(record.messages.length).some(message => message.role === "custom" && message.customType === "compaction");
					let published = false;
					try {
						const synchronized = unchanged ? commitLiveAcpSession(nativeKey, sideNativeMessages(settledThread.messages, engine)) : undefined;
						if (synchronized) {
							deps.chatStore.saveSideAntigravityResume(chatId, settledThread, undefined, synchronized);
							const saved = deps.chatStore.getSideAntigravityResume(chatId, settledThread.id);
							published = verifyAcpResumePrefix({ owner: nativeOwner, reference: saved, messages: sideNativeMessages(settledThread.messages, engine), modelId: engine.model.id, thinkingLevel: engine.level ?? "off" });
						}
					} catch (error) { console.error(`[chat ${chatId}] could not publish native side reference`, error); }
					if (!published) {
						// The genuine answer text and usage already landed. Replace
						// only this precise occurrence with a terminal continuation
						// error, clearing any uncertain ref in the same atomic write.
						settledThread = markNativeSideUnsynchronized(chatId, settledThread, answer.id);
					}
				}
			} catch (error) {
				console.error(`[chat ${chatId}] side answer failed to save:`, error);
				broadcast({ type: "error", error: "The side answer could not be saved." });
			} finally {
				if (native) await closeLiveAcpSession(nativeKey);
				runs.delete(key);
				const finalParent = native ? deps.chatStore.getChat(chatId) : null;
				const current = finalParent?.sideChats?.find(entry => entry.id === thread.id);
				const actualLast = current?.messages.at(-1), localLast = settledThread?.messages.at(-1);
				let terminal = !native ? settledThread : undefined;
				if (native && settledThread && current && current.createdAt === thread.createdAt && JSON.stringify(current.anchor) === JSON.stringify(thread.anchor) && current.messages.length === settledThread.messages.length && JSON.stringify(current.messages.slice(0, -1)) === JSON.stringify(settledThread.messages.slice(0, -1)) && actualLast?.id === run.answerId && actualLast.text === localLast?.text && actualLast.at === localLast.at) {
					// A settings/rewrite can invalidate the just-published ref
					// during the final awaited retirement. Check again before
					// emitting a successful-looking terminal view.
					if (actualLast.error !== undefined || actualLast.stopped) terminal = current;
					else {
						if (!localLast.error && !localLast.stopped && (!finalParent || !selectionStillCurrent(finalParent, engine) || !verifyAcpResumePrefix({ owner: nativeOwner, reference: deps.chatStore.getSideAntigravityResume(chatId, current.id), messages: sideNativeMessages(current.messages, engine), modelId: engine.model.id, thinkingLevel: engine.level ?? "off" }))) {
							settledThread = markNativeSideUnsynchronized(chatId, current, run.answerId);
						}
						terminal = { ...settledThread, open: current.open };
					}
				}
				announce(chatId);
				emit("record-changed", { chatId });
				if (terminal) broadcast({ type: "done", thread: terminal });
				else if (native) broadcast({ type: "error", error: "The side conversation changed or was removed." });
				run.listeners.clear();
			}
		})();
		return responseFor(chatId, thread, run);
	}

	function snapshot(chatId: string): SideChatThread[] {
		const record = deps.chatStore.getChat(chatId);
		return (record ? projectThreads(record) : []).map((thread) => {
			const run = runs.get(runKey(chatId, thread.id));
			const messages = run ? [...thread.messages, {
				id: run.answerId, role: "assistant" as const, text: run.text, at: run.updatedAt, model: run.model, pending: true,
			}] : [...thread.messages];
			return { ...thread, messages };
		});
	}
	function setOpen(chatId: string, threadId: string, open: boolean) {
		let found: SideChatThread | undefined;
		const stored = deps.chatStore.updateSideChats(chatId, (current) => current.map((thread) => {
			if (thread.id !== threadId) return thread;
			found = { ...thread, open }; return found;
		}));
		if (!stored) return "unknown-chat" as const;
		if (!found) return "unknown-thread" as const;
		announce(chatId);
		const record = deps.chatStore.getChat(chatId);
		return record ? projectThread(record, found) : "unknown-chat";
	}
	function stop(chatId: string, threadId: string): boolean {
		const run = runs.get(runKey(chatId, threadId));
		if (!run) return false;
		run.controller.abort(); return true;
	}
	function stopAll(chatId: string): void {
		for (const [key, run] of runs) if (key.startsWith(`${chatId}\u0000`)) run.controller.abort();
	}
	return { list, projectThreads, ask, watch, snapshot, setOpen, stop, stopAll,
		settled: (chatId, threadId) => runs.get(runKey(chatId, threadId))?.settled ?? Promise.resolve() };
}

async function productionEngineFor(record: ChatRecord): Promise<SideEngine | Response> {
	const spec = resolveSideQuestionSpec(record.settings, stores.settingsStore.readSettings());
	if (!spec) return Response.json(modelsNotConfigured(["strong"]), { status: 503 });
	if (isSubscriptionProvider(spec.provider) || spec.provider === ANTIGRAVITY_PROVIDER) await refreshConnectionCatalog(spec.provider);
	if (!providerKeyPresent(spec.provider)) return Response.json(providerKeyMissingEnvelope(spec.provider, ["strong"]), { status: 503 });
	try {
		let denied = false;
		const engine = piEngineForSpec(spec, false, { captured() {}, beforeDispatch() {}, noDispatch() { denied = true; } },
			() => stores.settingsStore.readSettings()?.models?.strong?.cacheRetention);
		return { ...engine, sideUsageAdmitted: () => !denied };
	} catch { return Response.json({ error: "The selected model is unavailable." }, { status: 503 }); }
}
interface SideChatGlobal { __lhSideChatService?: SideChatService }
export const sideChats: SideChatService = ((globalThis as typeof globalThis & SideChatGlobal).__lhSideChatService ??= createSideChatService({
	chatStore: stores.chatStore, engineFor: productionEngineFor, cachedEngineFor: cachedNativeSideEngine, beforeAsk: awaitCompaction,
	instructions: () => composeSideChatInstructions(effectiveSettings().agent.prompts),
}));
