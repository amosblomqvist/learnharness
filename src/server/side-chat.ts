/** Combined side-question service: #487's durable, server-owned lifecycle
 * behind #451's floating companion. One thread per explanation/check segment.
 * Every main request captures new raw activity across all threads. Delivery
 * is append-only; a live helper never delays the teacher. */
import { createHash, randomUUID } from "node:crypto";
import type { ImageContent } from "@earendil-works/pi-ai";
import { emit } from "../core/events.ts";
import type { ChatRecord, ImageSnapshot, SideChatMessage, SideChatThread } from "../core/contracts.ts";
import type { ChatStore } from "../core/ports.ts";
import { embedLearnerImage } from "../core/learner-image-svg.ts";
import { failedOutputCallIds, newMessageId, userFacingTextOf } from "../core/native-messages.ts";
import {
	newSideQuestion, newSideThread, sideSegmentId, sideSegmentImageRefs, sideChatLessonDocument,
	sideChatModelTurns, sideThreadAwaitsAnswer, type SideAskInput, type SideSegmentImageRef,
} from "../core/side-chat.ts";
import { collectCitations } from "../core/citations.ts";
import { COMPACTION_RESERVE_TOKENS } from "../core/compaction.ts";
import { resolveSideQuestionSpec } from "../core/settings-resolution.ts";
import { modelsNotConfigured, providerKeyMissing as providerKeyMissingEnvelope } from "../core/settings.ts";
import { detectSupportedImageMimeType, processImage, type ModelImageResizeOptions } from "../agent/image-processing/index.ts";
import { piEngineForSpec, type PiEngine } from "../agent/models.ts";
import { isSubscriptionProvider } from "../agent/subscription-connections.ts";
import { ANTIGRAVITY_PROVIDER } from "../core/contracts/antigravity.ts";
import { usageWasAdmitted } from "../agent/subscription-request-cycle.ts";
import { composeSideChatInstructions, nativeSideLessonHandoff, sideNativeMessages, streamSideAnswer, type SideAnswerResult } from "../agent/side-chat.ts";
import { closeLiveAcpSession, commitLiveAcpSession, verifyAcpResumePrefix, type RunAcpBinary } from "../agent/antigravity/acp-agent.ts";
import { realHeadless } from "../agent/subagents/headless.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { projectNativePoseMessages } from "./antigravity-pose.ts";
import { providerKeyPresent } from "./keys.ts";
import { refreshConnectionCatalog } from "./model-catalog.ts";
import { awaitCompaction } from "./compaction.ts";
import { chatDeletionReserved, deletionPendingResponse } from "./chat-deletion-reservation.ts";
import { resolveChatSessionKind, sessionKindStillCurrent, sessionKindUnavailableResponse } from "./session-kinds.ts";

export type SideStreamEvent =
	| { type: "thread"; thread: SideChatThread }
	| { type: "text"; text: string }
	| { type: "done"; thread: SideChatThread }
	| { type: "error"; error: string };
type SideEngine = PiEngine & {
	sideUsageAdmitted?: () => boolean;
	refuseSession?: (current: ChatRecord) => Response | undefined;
};
type CachedSideEngine = SideEngine | "metadata-unavailable" | null;

export interface SideChatDeps {
	chatStore: ChatStore;
	engineFor: (record: ChatRecord) => Promise<SideEngine | Response>;
	/** Pure cached resolution for read projections; never probes a provider. */
	cachedEngineFor?: (record: ChatRecord) => CachedSideEngine;
	instructions: () => string;
	beforeAsk?: (chatId: string) => Promise<void>;
	resolveSegmentImages?: (
		refs: readonly SideSegmentImageRef[],
		snapshots: ReadonlyMap<string, ImageSnapshot>,
		resizeOptions?: ModelImageResizeOptions,
		signal?: AbortSignal,
	) => Promise<ImageContent[]>;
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
	/** Canonical delivery snapshot, including current streamed text. Never
	 * includes UI-only continuation availability: the caller publishes raw
	 * answer status and new deltas into the main transcript/model context. */
	snapshot(chatId: string): SideChatThread[];
	setOpen(chatId: string, threadId: string, open: boolean): SideChatThread | "unknown-chat" | "unknown-thread";
	stop(chatId: string, threadId: string): boolean;
	stopAll(chatId: string): void;
	settled(chatId: string, threadId: string): Promise<void>;
}
const runKey = (chatId: string, threadId: string) => `${chatId}\u0000${threadId}`;
const encoder = new TextEncoder();
const INLINE_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

async function defaultResolveSegmentImages(
	refs: readonly SideSegmentImageRef[],
	snapshots: ReadonlyMap<string, ImageSnapshot>,
	resizeOptions?: ModelImageResizeOptions,
	signal?: AbortSignal,
): Promise<ImageContent[]> {
	const images: ImageContent[] = [];
	for (const ref of refs) {
		if (signal?.aborted) return [];
		try {
			if (ref.kind === "snapshot") {
				const snap = snapshots.get(ref.snapshotId);
				if (!snap || typeof snap.data !== "string" || !snap.data) continue;
				const bytes = Buffer.from(snap.data, "base64");
				const detected = detectSupportedImageMimeType(bytes);
				if (!detected) continue;
				const processed = await processImage(bytes, detected, { resizeOptions });
				if (signal?.aborted) return [];
				if (processed.ok && INLINE_IMAGE_MIMES.has(processed.mimeType)) {
					images.push({ type: "image", data: processed.data, mimeType: processed.mimeType });
				}
			} else {
				const hasImage = Boolean(ref.snapshotId);
				let svg = ref.svg;
				if (ref.snapshotId) {
					const snap = snapshots.get(ref.snapshotId);
					if (!snap || typeof snap.data !== "string" || !snap.data) continue;
					const bytes = Buffer.from(snap.data, "base64");
					const detected = detectSupportedImageMimeType(bytes);
					if (detected !== "image/png" && detected !== "image/jpeg") continue;
					svg = embedLearnerImage(ref.svg, { ...snap, mimeType: detected });
				} else if (embedLearnerImage(ref.svg, { mimeType: "image/png", data: "", width: 1, height: 1 }) !== ref.svg) {
					continue;
				}
				const png = await realHeadless.renderSvg(svg, hasImage ? { nativeOnly: true } : undefined);
				if (signal?.aborted) return [];
				const processed = await processImage(png, "image/png", { resizeOptions });
				if (signal?.aborted) return [];
				if (processed.ok && INLINE_IMAGE_MIMES.has(processed.mimeType)) {
					images.push({ type: "image", data: processed.data, mimeType: processed.mimeType });
				}
			}
		} catch {
			// Fail-silent per image: skip corrupt snapshots or unrenderable SVGs.
		}
	}
	return images;
}

const NATIVE_SIDE_SETTLEMENT_ERROR = "This Antigravity side answer is saved, but its native continuation is not synchronized.";
const nativeSideOwner = (chatId: string, thread: SideChatThread) => JSON.stringify(["side-thread", chatId, thread.id, thread.createdAt, thread.anchor]);
// Bind the exact saved tail (and its prefix), not a reusable answer id or
// a missing reference. Ignore open/closed state, which isn't the occurrence.
const sideSettlementOccurrence = (record: ChatRecord, thread: SideChatThread) => createHash("sha256")
	.update(JSON.stringify([record.createdAt, nativeSideOwner(record.id, thread), thread.messages])).digest("hex");
function withNativeSideSettlementError(thread: SideChatThread): SideChatThread {
	return { ...thread, messages: [...thread.messages.slice(0, -1), { ...thread.messages.at(-1)!, error: NATIVE_SIDE_SETTLEMENT_ERROR }] };
}

function cachedNativeSideEngine(record: ChatRecord): CachedSideEngine {
	const spec = resolveSideQuestionSpec(record.settings, stores.settingsStore.readSettings());
	if (spec?.provider !== ANTIGRAVITY_PROVIDER) return null;
	try { return piEngineForSpec(spec); }
	catch { return "metadata-unavailable"; }
}

export function createSideChatService(deps: SideChatDeps): SideChatService {
	const runs = new Map<string, SideRun>();
	// At most one process-local notice per thread, only for the current tail.
	const unsavedSettlementErrors = new Map<string, Map<string, string>>();
	const nativeNamespace = randomUUID();
	const announce = (chatId: string) => emit("side-chats-changed", { chatId });
	function read(chatId: string): ChatRecord | null {
		const record = deps.chatStore.getChat(chatId);
		if (!record) unsavedSettlementErrors.delete(chatId);
		return record;
	}
	function clearSettlementError(chatId: string, threadId: string): void {
		const failures = unsavedSettlementErrors.get(chatId);
		if (failures?.delete(threadId) && !failures.size) unsavedSettlementErrors.delete(chatId);
	}
	function projectThreads(record: ChatRecord): SideChatThread[] {
		const threads = record.sideChats ?? [];
		const failures = unsavedSettlementErrors.get(record.id);
		if (!failures) return threads;
		const matched = new Set<string>();
		const projected = threads.map(thread => {
			const occurrence = failures.get(thread.id);
			if (!occurrence || sideSettlementOccurrence(record, thread) !== occurrence) return thread;
			matched.add(thread.id);
			return withNativeSideSettlementError(thread);
		});
		for (const threadId of failures.keys()) if (!matched.has(threadId)) clearSettlementError(record.id, threadId);
		return projected;
	}
	function selectionStillCurrent(record: ChatRecord, engine: SideEngine): boolean {
		if (!deps.cachedEngineFor) return true; // injected transport's own selection gate
		const selected = deps.cachedEngineFor(record);
		return !!selected && selected !== "metadata-unavailable" && selected.model.provider === ANTIGRAVITY_PROVIDER && selected.model.id === engine.model.id && selected.level === engine.level;
	}
	function saveNativeSideSettlementError(chatId: string, thread: SideChatThread, unavailable: SideChatThread): boolean {
		try {
			deps.chatStore.saveSideAntigravityResume(chatId, thread, deps.chatStore.getSideAntigravityResume(chatId, thread.id), undefined, unavailable.messages);
			return true;
		} catch (error) {
			console.error(`[chat ${chatId}] could not save native side continuation error`, error);
			return false;
		}
	}

	function list(chatId: string) {
		const record = read(chatId);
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
					const record = read(chatId);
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
		const record = read(chatId);
		if (!record) return Response.json({ error: "Unknown chat" }, { status: 404 });
		const thread = projectThreads(record).find((entry) => entry.id === threadId);
		return thread ? responseFor(chatId, thread, runs.get(runKey(chatId, threadId))) : Response.json({ error: "Unknown side conversation" }, { status: 404 });
	}

	async function ask(chatId: string, input: SideAskInput): Promise<Response> {
		if (chatDeletionReserved(chatId)) return deletionPendingResponse();
		await deps.beforeAsk?.(chatId);
		if (chatDeletionReserved(chatId)) return deletionPendingResponse();
		const initial = read(chatId);
		if (!initial) return Response.json({ error: "Unknown chat" }, { status: 404 });
		const engine = await deps.engineFor(initial);
		if (chatDeletionReserved(chatId)) return deletionPendingResponse();
		if (engine instanceof Response) return engine;
		// No awaits between reading, deduplicating, saving and registration.
		const record = read(chatId);
		if (!record) return Response.json({ error: "Unknown chat" }, { status: 404 });
		const refusal = engine.refuseSession?.(record);
		if (refusal) return refusal;
		const threads = record.sideChats ?? [];
		const publicThreads = projectThreads(record);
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
		const publicTarget = publicThreads.find(entry => entry.id === target.id) ?? target;
		const key = runKey(chatId, target.id);
		const active = runs.get(key);
		if (input.requestId && (active?.operationId === input.requestId || target.messages.some((message) => message.id === input.requestId || message.requestId === input.requestId))) {
			return responseFor(chatId, publicTarget, active);
		}
		if (active) return Response.json({ error: "This side conversation is still being answered" }, { status: 409 });

		let thread = target;
		let modelThread = target;
		if (input.retry) {
			const last = publicTarget.messages.at(-1);
			if (last?.role === "assistant" && last.error !== undefined) {
				if (publicTarget !== target) {
					// Repair the exact terminal status before reanswering. A
					// UI-only error cannot authorize omitting otherwise saved
					// successful text from the native retry's canonical input.
					if (!saveNativeSideSettlementError(chatId, target, publicTarget)) return Response.json({ error: "Could not save the previous side answer's failure. Try again when storage is available." }, { status: 503 });
					clearSettlementError(chatId, target.id);
					thread = publicTarget;
				}
				// Keep failed evidence in durable/UI history; omit only from this retry request.
				modelThread = { ...thread, messages: thread.messages.slice(0, thread.messages.findLastIndex((message) => message.role === "user") + 1) };
			} else if (!sideThreadAwaitsAnswer(target)) return Response.json({ error: "Nothing to retry" }, { status: 409 });
		} else {
			const question = newSideQuestion(input.text, input.quotes);
			if (input.quoteCitations?.length) question.quoteCitations = [...input.quoteCitations];
			if (input.requestId) question.id = input.requestId;
			thread = { ...target, open: true, messages: [...target.messages, question] };
			modelThread = thread;
		}
		const native = engine.model.provider === ANTIGRAVITY_PROVIDER;
		const writeOptions = native ? { nativeSettlement: true } : undefined;
		const reference = native ? deps.chatStore.getSideAntigravityResume(chatId, thread.id) : undefined;
		const inputStart = thread.messages.findLastIndex(message => message.role === "user");
		if (native && inputStart < 0) return Response.json({ error: "No side question to answer" }, { status: 409 });
		const projected = projectNativePoseMessages(record);
		const segmentId = sideSegmentId(projected, target.anchor.messageId) ?? target.anchor.messageId;
		const imageRefs = sideSegmentImageRefs(projected, segmentId);
		const capturedSnapshots = new Map<string, ImageSnapshot>();
		if (record.imageSnapshots) {
			for (const ref of imageRefs) {
				const sid = ref.snapshotId;
				if (sid && Object.hasOwn(record.imageSnapshots, sid)) {
					const snap = record.imageSnapshots[sid];
					if (snap) capturedSnapshots.set(sid, { ...snap });
				}
			}
		}
		const turns = native ? [] : sideChatModelTurns(modelThread, sideChatLessonDocument(projected));
		const working = input.working?.trim();
		const workingContext = working ? `Learner's current working (not submitted):\n${working}` : undefined;
		if (!native && workingContext) turns[turns.length - 1]!.text += `\n\n${workingContext}`;
		const instructions = deps.instructions();
		const estimatedTokens = Math.ceil((instructions.length + turns.reduce((sum, turn) => sum + turn.text.length, 0)) / 4);
		// A fresh native task has no session-reported capacity yet; its
		// catalogue placeholder is not a context measurement.
		if (engine.model.provider !== ANTIGRAVITY_PROVIDER && engine.model.contextWindow > 0 && estimatedTokens > Math.max(1, engine.model.contextWindow - Math.min(COMPACTION_RESERVE_TOKENS, engine.model.maxTokens))) {
			return Response.json({ error: "This side conversation and lesson exceed the selected model's context window. Select a model with a larger context window." }, { status: 400 });
		}
		const stored = deps.chatStore.updateSideChats(chatId, (current) => current.some((entry) => entry.id === thread.id)
			? current.map((entry) => entry.id === thread.id ? thread : entry) : [...current, thread], writeOptions);
		if (!stored) return Response.json({ error: "Unknown chat" }, { status: 404 });
		clearSettlementError(chatId, thread.id);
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
			let nativePublished = false;
			try {
				const resolveImages = async (): Promise<ImageContent[]> => {
					if (!engine.model.input.includes("image") || !imageRefs.length || run.controller.signal.aborted) return [];
					try {
						return await (deps.resolveSegmentImages ?? defaultResolveSegmentImages)(
							imageRefs, capturedSnapshots, engine.model.inputLimits?.images?.resize, run.controller.signal,
						);
					} catch {
						return [];
					}
				};
				if (!native) {
					const images = await resolveImages();
					if (images.length && turns[0]?.role === "user") turns[0].images = images;
				}
				const result: SideAnswerResult = run.controller.signal.aborted
					? { text: "", outcome: "aborted" }
					: await streamSideAnswer({
						engine, instructions, turns, signal: run.controller.signal, chatId, runId: run.answerId, runAcp: deps.runAcp,
						...(native ? { nativeThread: {
							messages: thread.messages, answerId: run.answerId,
							options: { chatId: nativeKey, resumeOwner: nativeOwner, resume: reference,
								invalidateResume: () => deps.chatStore.saveSideAntigravityResume(chatId, thread, reference),
								historyHandoff: { inputStart },
								sidePromptContext: {
									freshLesson: () => nativeSideLessonHandoff(projected, thread, inputStart === 0),
									freshImages: resolveImages,
									after: workingContext,
								},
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
				}), writeOptions);
				if (result.usage && usageWasAdmitted(result.usage) && engine.sideUsageAdmitted?.() !== false) {
					try {
						deps.chatStore.appendTurnUsage(chatId, { id: run.answerId, messageId: answer.id, at, model: run.model, steps: [{
							inputTokens: result.usage.input, outputTokens: result.usage.output, cacheReadTokens: result.usage.cacheRead,
							cacheWriteTokens: result.usage.cacheWrite, cacheWrite1hTokens: result.usage.cacheWrite1h ?? 0,
							reasoningTokens: result.usage.reasoning ?? 0,
						}] }, writeOptions);
					} catch { /* deleted session has no usage destination */ }
				}
				if (native && settledThread && result.outcome === "done") {
					const current = deps.chatStore.getChat(chatId);
					const unchanged = current && selectionStillCurrent(current, engine) && current.createdAt === record.createdAt && JSON.stringify(current.settings) === JSON.stringify(record.settings) && JSON.stringify(current.messages.slice(0, record.messages.length)) === JSON.stringify(record.messages) && !current.messages.slice(record.messages.length).some(message => message.role === "custom" && message.customType === "compaction");
					try {
						const synchronized = unchanged ? commitLiveAcpSession(nativeKey, sideNativeMessages(settledThread.messages, engine)) : undefined;
						if (synchronized) {
							deps.chatStore.saveSideAntigravityResume(chatId, settledThread, undefined, synchronized);
							const saved = deps.chatStore.getSideAntigravityResume(chatId, settledThread.id);
							nativePublished = verifyAcpResumePrefix({ owner: nativeOwner, reference: saved, messages: sideNativeMessages(settledThread.messages, engine), modelId: engine.model.id, thinkingLevel: engine.level ?? "off" });
						}
					} catch (error) { console.error(`[chat ${chatId}] could not publish native side reference`, error); }
				}
			} catch (error) {
				console.error(`[chat ${chatId}] side answer failed to save:`, error);
				broadcast({ type: "error", error: "The side answer could not be saved." });
			} finally {
				if (native) await closeLiveAcpSession(nativeKey);
				runs.delete(key);
				const finalParent = native ? read(chatId) : null;
				const current = finalParent?.sideChats?.find(entry => entry.id === thread.id);
				const actualLast = current?.messages.at(-1);
				let terminal = !native ? settledThread : undefined;
				if (finalParent && finalParent.createdAt === record.createdAt && settledThread && current && nativeSideOwner(chatId, current) === nativeOwner && actualLast?.id === run.answerId && JSON.stringify(current.messages) === JSON.stringify(settledThread.messages)) {
					terminal = current;
					// A settings/rewrite can invalidate a published ref during
					// retirement. Preserve the actual answer even if settling
					// its terminal error, atomically with the ref, also fails.
					if (actualLast.error === undefined && !actualLast.stopped && (!nativePublished || !selectionStillCurrent(finalParent, engine) || !verifyAcpResumePrefix({ owner: nativeOwner, reference: deps.chatStore.getSideAntigravityResume(chatId, current.id), messages: sideNativeMessages(current.messages, engine), modelId: engine.model.id, thinkingLevel: engine.level ?? "off" }))) {
						terminal = withNativeSideSettlementError(current);
						if (!saveNativeSideSettlementError(chatId, current, terminal)) {
							const failures = unsavedSettlementErrors.get(chatId) ?? new Map<string, string>();
							failures.set(current.id, sideSettlementOccurrence(finalParent, current));
							unsavedSettlementErrors.set(chatId, failures);
						}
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
		return (record?.sideChats ?? []).map((thread) => {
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
		if (!stored) {
			unsavedSettlementErrors.delete(chatId);
			return "unknown-chat" as const;
		}
		if (!found) {
			clearSettlementError(chatId, threadId);
			return "unknown-thread" as const;
		}
		const record = unsavedSettlementErrors.has(chatId) ? read(chatId) : null;
		announce(chatId);
		return (record && projectThreads(record).find(thread => thread.id === threadId)) ?? found;
	}
	function stop(chatId: string, threadId: string): boolean {
		const run = runs.get(runKey(chatId, threadId));
		if (!run) return false;
		run.controller.abort(); return true;
	}
	function stopAll(chatId: string): void {
		unsavedSettlementErrors.delete(chatId);
		for (const [key, run] of runs) if (key.startsWith(`${chatId}\u0000`)) run.controller.abort();
	}
	return { list, projectThreads, ask, watch, snapshot, setOpen, stop, stopAll,
		settled: (chatId, threadId) => runs.get(runKey(chatId, threadId))?.settled ?? Promise.resolve() };
}

async function productionEngineFor(record: ChatRecord): Promise<SideEngine | Response> {
	// Read-only sessions (stage B, owner P5): an unavailable plugin session
	// kind refuses side questions too — they are model work in the session.
	const sessionKind = await resolveChatSessionKind(record);
	if (sessionKind.status === "unavailable") return sessionKindUnavailableResponse(sessionKind);
	const available = (current: ChatRecord | null) => sessionKindStillCurrent(sessionKind, record, current);
	const spec = resolveSideQuestionSpec(record.settings, stores.settingsStore.readSettings());
	if (!spec) return Response.json(modelsNotConfigured(["strong"]), { status: 503 });
	if (isSubscriptionProvider(spec.provider) || spec.provider === ANTIGRAVITY_PROVIDER) await refreshConnectionCatalog(spec.provider);
	if (!providerKeyPresent(spec.provider)) return Response.json(providerKeyMissingEnvelope(spec.provider, ["strong"]), { status: 503 });
	try {
		let denied = false;
		const pluginKind = sessionKind.status === "plugin" ? sessionKind : null;
		const engine = piEngineForSpec(spec, false, { captured() {}, beforeDispatch() {
			if (pluginKind && !available(stores.chatStore.getChat(record.id))) throw new Error("The saved session binding is no longer available.");
		}, noDispatch() { denied = true; } }, () => stores.settingsStore.readSettings()?.models?.strong?.cacheRetention);
		return { ...engine, sideUsageAdmitted: () => !denied,
			...(pluginKind ? { refuseSession: (current: ChatRecord) => available(current) ? undefined : sessionKindUnavailableResponse(pluginKind) } : {}),
		};
	} catch { return Response.json({ error: "The selected model is unavailable." }, { status: 503 }); }
}
interface SideChatGlobal { __lhSideChatService?: SideChatService }
export const sideChats: SideChatService = ((globalThis as typeof globalThis & SideChatGlobal).__lhSideChatService ??= createSideChatService({
	chatStore: stores.chatStore, engineFor: productionEngineFor, cachedEngineFor: cachedNativeSideEngine, beforeAsk: awaitCompaction,
	instructions: () => composeSideChatInstructions(effectiveSettings().agent.prompts),
}));
