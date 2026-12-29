"use client";

/** #451's single floating/docked companion, backed by #487's durable service.
 * Closing detaches a view; messages are already saved, and returning can
 * subscribe to a still-running answer. No close-time commits or tutor notes. */
import { useCallback, useEffect, useRef, useState } from "react";
import { randomHex, serializeCitation, sideSegmentId, SIDE_QUOTE_MAX_CHARS, SIDE_QUESTION_MAX_CHARS, type PluginOpenSideChatOptions, type LhMessage, type TextSelector, type SideChatMessage, type SideChatThread } from "@/src/core";
import { useServerEvent, useServerResync } from "./server-events";
import type { FloatingFrame } from "./floating-window-geometry";
import { sessionKindRefusal, type SessionKindAdmission } from "./session-kind-admission";

export type SideThreadAnchor = { kind: "range"; range: Range } | { kind: "element"; element: HTMLElement } | { kind: "composer" };
export interface SidePassage { text: string; sourceMessageId: string; selector?: Omit<TextSelector, "text"> }
export interface SideThreadOpenArgs {
	anchor: SideThreadAnchor;
	passage?: SidePassage;
	draft?: string;
	sourceMessageId?: string;
	questionCallId?: string;
}
export interface SideThreadState {
	threadId: string;
	segmentId: string;
	messages: SideChatMessage[];
	answering: boolean;
	streamText: string;
	pendingPassage?: SidePassage;
	mode: "popover" | "panel";
	anchor: SideThreadAnchor;
	focusNonce?: number;
	error?: string;
	failedQuestion?: string;
	/** Restoring layout is not a learner focus request. */
	restored?: boolean;
	initialFrame?: FloatingFrame;
}
export interface SideThreadIdentity { threadId: string; segmentId: string }
export type SideThreadRestoreResult = "restored" | "missing" | "failed" | "expired";
export interface SideThreadRestoreHistory {
	canonicalMessages: readonly LhMessage[];
	/** Whether absence from canonical history is definitive, not provisional. */
	historyReady: boolean;
}

/** Validate and normalize plugin `ctx.app.openSideChat` options before touching dictation or state.
 * Resolves `sideSegmentId` first, trims `quote` before clamping to `SIDE_QUOTE_MAX_CHARS`,
 * drops blank quotes, clamps `draft` to `SIDE_QUESTION_MAX_CHARS`, and falls back detached anchors to composer. */
export function buildPluginSideChatOpenArgs(
	messages: readonly LhMessage[],
	options?: PluginOpenSideChatOptions,
): SideThreadOpenArgs | null {
	let sourceMessageId: string | undefined;
	if (options?.sourceMessageId !== undefined) {
		if (typeof options.sourceMessageId !== "string" || !options.sourceMessageId.trim()) return null;
		sourceMessageId = options.sourceMessageId.trim();
	}
	const segmentId = sideSegmentId(messages, sourceMessageId);
	if (!segmentId) return null;
	let passage: SidePassage | undefined;
	if (typeof options?.quote === "string") {
		const trimmed = options.quote.trim();
		if (trimmed.length > 0) {
			const clamped = trimmed.slice(0, SIDE_QUOTE_MAX_CHARS).trim();
			if (clamped.length > 0) {
				passage = { text: clamped, sourceMessageId: sourceMessageId ?? segmentId };
			}
		}
	}
	const draft = typeof options?.draft === "string"
		? options.draft.slice(0, SIDE_QUESTION_MAX_CHARS)
		: undefined;
	const candidate = options?.anchor;
	const connected = !!candidate && typeof candidate === "object" && "nodeType" in candidate && candidate.nodeType === 1 && candidate.isConnected === true;
	const anchor: SideThreadAnchor = connected ? { kind: "element", element: candidate } : { kind: "composer" };
	return {
		anchor,
		sourceMessageId: sourceMessageId ?? segmentId,
		...(passage ? { passage } : {}),
		...(draft !== undefined ? { draft } : {}),
	};
}
export type SideThreadAction =
	| { type: "open"; segmentId: string; anchor: SideThreadAnchor; passage?: SidePassage; thread?: SideChatThread; resetAnswering?: boolean; mode?: "popover" | "panel" }
	| { type: "restore"; identity: SideThreadIdentity; mode?: SideThreadState["mode"]; frame?: FloatingFrame; thread?: SideChatThread; streamText?: string }
	| { type: "snapshot"; thread: SideChatThread; answering?: boolean; text?: string }
	| { type: "start"; threadId: string }
	| { type: "accepted"; threadId: string }
	| { type: "refused"; threadId: string }
	| { type: "text"; threadId: string; text: string }
	| { type: "error"; threadId: string; error: string; question?: string }
	| { type: "done"; thread: SideChatThread }
	| { type: "mode"; mode: "popover" | "panel" }
	| { type: "close" };
const SIDE_THREAD_MODE_KEY = "lh:side-thread-mode";
/** The last explicit Pin/Unpin choice survives closing the companion. */
function preferredSideThreadMode(): "popover" | "panel" | undefined {
	try { const mode = globalThis.localStorage?.getItem(SIDE_THREAD_MODE_KEY); return mode === "panel" || mode === "popover" ? mode : undefined; }
	catch { return undefined; }
}
function rememberSideThreadMode(mode: "popover" | "panel") {
	try { globalThis.localStorage?.setItem(SIDE_THREAD_MODE_KEY, mode); } catch { /* storage unavailable */ }
}
export function sideThreadReducer(state: SideThreadState | null, action: SideThreadAction): SideThreadState | null {
	if (action.type === "close") return null;
	if (action.type === "restore") return {
		threadId: action.identity.threadId, segmentId: action.identity.segmentId, messages: action.thread?.messages ?? [], answering: action.streamText !== undefined,
		streamText: action.streamText ?? "", mode: action.mode ?? "panel", anchor: { kind: "composer" }, restored: true,
		...(action.mode === "popover" && action.frame ? { initialFrame: action.frame } : {}),
	};
	if (action.type === "open") {
		const threadId = action.thread?.id ?? `side_${action.segmentId}`;
		const focusNonce = (state?.focusNonce ?? 0) + 1;
		if (state?.threadId === threadId) {
			return {
				...state,
				restored: undefined,
				...(action.passage ? { pendingPassage: action.passage } : {}),
				...(action.resetAnswering ? { answering: false, streamText: "" } : {}),
				focusNonce,
			};
		}
		return { threadId, segmentId: action.segmentId, messages: action.thread?.messages ?? [], answering: false, streamText: "",
			mode: state?.mode ?? action.mode ?? "popover", anchor: action.anchor, pendingPassage: action.passage, focusNonce };
	}
	if (!state) return state;
	if (action.type === "mode") return { ...state, mode: action.mode, restored: undefined, initialFrame: undefined };
	const threadId = "thread" in action ? action.thread.id : action.threadId;
	if (threadId !== state.threadId) return state;
	if ((action.type === "snapshot" || action.type === "done") && action.thread.anchor.messageId !== state.segmentId) return state;
	if (action.type === "snapshot" || action.type === "done") return {
		...state, messages: action.thread.messages,
		...(action.type === "done" || (action.type === "snapshot" && action.answering === false && action.thread.messages.at(-1)?.role === "assistant") ? { error: undefined } : {}),
		...(action.type === "done" ? { answering: false, streamText: "" } : {
			...(action.answering !== undefined ? { answering: action.answering } : {}),
			...(action.text !== undefined ? { streamText: action.text } : {}),
		}),
	};
	if (action.type === "start") return { ...state, answering: true, streamText: "", error: undefined, failedQuestion: undefined };
	if (action.type === "accepted") return { ...state, pendingPassage: undefined };
	if (action.type === "refused") return { ...state, answering: false };
	if (action.type === "text") return { ...state, answering: true, streamText: action.text };
	return { ...state, answering: false, error: action.error, failedQuestion: action.question };
}

interface SideThreadList { threads: SideChatThread[]; answering: Record<string, string> }
async function readThreads(chatId: string, signal?: AbortSignal): Promise<SideThreadList> {
	const response = await fetch(`/api/chats/${chatId}/side-chats`, { cache: "no-store", signal });
	if (!response.ok) throw new Error("The side conversations could not be read.");
	const payload = await response.json() as SideThreadList;
	if (!Array.isArray(payload?.threads) || !payload.answering || typeof payload.answering !== "object" || Array.isArray(payload.answering) ||
		Object.values(payload.answering).some((text) => typeof text !== "string") ||
		payload.threads.some((thread) => typeof thread?.id !== "string" || !thread.id || typeof thread.anchor?.messageId !== "string" || !Array.isArray(thread.messages))) {
		throw new Error("Invalid side conversation list.");
	}
	return payload;
}

export function useSideThread(chatId: string, messages: readonly LhMessage[], getWorking?: () => string, restoreHistory?: SideThreadRestoreHistory, kindAdmission?: SessionKindAdmission) {
	const [state, setState] = useState<SideThreadState | null>(null);
	const [threads, setThreads] = useState<SideChatThread[]>([]);
	const stateRef = useRef(state);
	// Logical view changes are synchronous: page departure or a user action
	// may follow restoration before React has committed the new dock.
	const dispatch = useCallback((action: SideThreadAction) => {
		stateRef.current = sideThreadReducer(stateRef.current, action);
		setState(stateRef.current);
	}, []);
	const getState = useCallback(() => stateRef.current, []);
	const chatRef = useRef(chatId); chatRef.current = chatId;
	const messagesRef = useRef(messages); messagesRef.current = messages;
	const historyRef = useRef(restoreHistory); historyRef.current = restoreHistory;
	const threadsRef = useRef(threads);
	const replaceThreads = useCallback((next: SideChatThread[]) => { threadsRef.current = next; setThreads(next); }, []);
	const workingRef = useRef(getWorking); workingRef.current = getWorking;
	const connection = useRef<{ controller: AbortController; token: number; threadId: string } | null>(null);
	const releaseConnection = useCallback((token: number) => {
		if (connection.current?.token === token) connection.current = null;
	}, []);
	const serial = useRef(0);
	const revision = useRef(0);
	const refreshSerial = useRef(0);
	const restoreAttempt = useRef<AbortController | null>(null);
	const refreshDeferred = useRef(false);
	const invalidateRestore = useCallback(() => {
		restoreAttempt.current?.abort(); restoreAttempt.current = null;
	}, []);
	const detach = useCallback(() => {
		serial.current++;
		connection.current?.controller.abort(); connection.current = null;
	}, []);
	const uncertain = useRef<{ segmentId: string; text: string; quote?: string; requestId: string } | null>(null);
	const drafts = useRef(new Map<string, string>());
	const [, syncExternalDraft] = useState(0);
	const draftFor = useCallback((threadId: string) => drafts.current.get(threadId) ?? "", []);
	const saveDraft = useCallback((threadId: string, text: string, notify = false) => {
		drafts.current.set(threadId, text);
		if (notify) syncExternalDraft((revision) => revision + 1);
	}, []);
	const adopt = useCallback((thread: SideChatThread) => {
		revision.current++;
		const current = threadsRef.current;
		replaceThreads(current.some((entry) => entry.id === thread.id)
			? current.map((entry) => entry.id === thread.id ? thread : entry) : [...current, thread]);
	}, [replaceThreads]);
	const refresh = useCallback(async () => {
		if (chatRef.current !== chatId) return;
		// Chat may restore from its layout effect before this hook's passive
		// mount read. The exact restore owns its read; keep notifications for
		// one trailing refresh rather than superseding that admission.
		if (restoreAttempt.current) { refreshDeferred.current = true; return; }
		refreshDeferred.current = false;
		const request = ++refreshSerial.current;
		const before = revision.current;
		const view = serial.current;
		const previousThreadId = stateRef.current?.threadId;
		try {
			const payload = await readThreads(chatId);
			if (chatRef.current !== chatId || request !== refreshSerial.current || before !== revision.current) return;
			replaceThreads(payload.threads);
			const current = stateRef.current;
			// A list requested before the first explicit open may supply its
			// durable history. A previous attachment of the SAME thread may not.
			if (view !== serial.current && previousThreadId === current?.threadId) return;
			const thread = current && payload.threads.find((entry) => entry.id === current.threadId && entry.anchor.messageId === current.segmentId);
			if (thread) dispatch({ type: "snapshot", thread,
				answering: Object.hasOwn(payload.answering, thread.id), text: payload.answering[thread.id] ?? "" });
		} catch { /* a later change/resync retries a detached view's read */ }
	}, [chatId, dispatch, replaceThreads]);
	const cancelRestore = useCallback(() => {
		invalidateRestore();
		if (refreshDeferred.current) void refresh();
	}, [invalidateRestore, refresh]);
	useEffect(() => { void refresh(); return () => { invalidateRestore(); refreshDeferred.current = false; refreshSerial.current++; detach(); }; }, [refresh, invalidateRestore, detach]);
	useServerEvent("side-chats-changed", (event) => { if (event.chatId === chatId) void refresh(); });
	useServerEvent("record-changed", (event) => { if (event.chatId === chatId) void refresh(); });
	useServerResync(() => { void refresh(); });

	const currentConnection = useCallback((token: number) => chatRef.current === chatId && token === connection.current?.token && !connection.current.controller.signal.aborted, [chatId]);
	const consume = useCallback(async (response: Response, threadId: string, segmentId: string, token: number) => {
		if (!currentConnection(token)) { await response.body?.cancel(); return; }
		if (!response.ok) {
			const body = await response.json().catch(() => null) as { error?: string | { message?: string } } | null;
			throw new Error(typeof body?.error === "string" ? body.error : body?.error?.message ?? "The side conversation could not be reached.");
		}
		const reader = response.body?.getReader();
		if (!reader) throw new Error("The side answer had no response stream.");
		const decoder = new TextDecoder(); let buffer = ""; let terminal = false;
		const apply = (line: string) => {
			if (!line.trim() || !currentConnection(token)) return;
			const event = JSON.parse(line) as { type: string; thread?: SideChatThread; text?: string; error?: string };
			if (event.type === "done" || event.type === "error") terminal = true;
			if (event.thread) {
				if (event.thread.id !== threadId || event.thread.anchor.messageId !== segmentId) throw new Error("The side conversation no longer matches this teaching segment.");
				adopt(event.thread);
				dispatch({ type: event.type === "done" ? "done" : "snapshot", thread: event.thread });
				uncertain.current = null;
			} else if (event.type === "text") {
				revision.current++; // an older GET must not rewind a newer stream tail
				dispatch({ type: "text", threadId, text: event.text ?? "" });
			}
			else if (event.type === "error") throw new Error(event.error ?? "The side answer failed.");
		};
		try {
			for (;;) {
				const { value, done } = await reader.read();
				if (!currentConnection(token)) { await reader.cancel(); return; }
				if (done) { buffer += decoder.decode(); if (buffer.trim()) apply(buffer); break; }
				buffer += decoder.decode(value, { stream: true });
				let newline: number;
				while ((newline = buffer.indexOf("\n")) >= 0) { apply(buffer.slice(0, newline)); buffer = buffer.slice(newline + 1); }
			}
			if (!terminal && currentConnection(token)) throw new Error("The side answer disconnected. Reopen the conversation to reconnect.");
		} finally { reader.releaseLock(); }
	}, [adopt, currentConnection, dispatch]);

	const attach = useCallback((thread: SideChatThread) => {
		detach();
		const controller = new AbortController(); const token = serial.current;
		connection.current = { controller, token, threadId: thread.id };
		void fetch(`/api/chats/${chatId}/side-chats/${thread.id}`, { cache: "no-store", signal: controller.signal })
			.then((response) => consume(response, thread.id, thread.anchor.messageId, token))
			.catch((error) => { if (currentConnection(token)) dispatch({ type: "error", threadId: thread.id, error: String(error.message ?? error) }); })
			.finally(() => releaseConnection(token));
	}, [chatId, consume, currentConnection, detach, dispatch, releaseConnection]);
	const restore = useCallback(async (identity: SideThreadIdentity, signal: AbortSignal, mode: SideThreadState["mode"], frame?: FloatingFrame): Promise<SideThreadRestoreResult> => {
		if (signal.aborted || chatRef.current !== chatId) return "expired";
		invalidateRestore();
		const attempt = new AbortController();
		restoreAttempt.current = attempt;
		const abort = () => { if (restoreAttempt.current === attempt) cancelRestore(); };
		signal.addEventListener("abort", abort, { once: true });
		const expired = () => attempt.signal.aborted || restoreAttempt.current !== attempt || chatRef.current !== chatId;
		const request = refreshSerial.current;
		const before = revision.current;
		try {
			const payload = await readThreads(chatId, attempt.signal);
			if (expired()) return "expired";
			// A later side read/adoption may know more; never restore (or prune)
			// based on an obsolete list.
			if (request !== refreshSerial.current || before !== revision.current) return "failed";
			const { threadId, segmentId } = identity;
			if (!threadId || !segmentId) return "missing";
			const thread = payload.threads.find((entry) => entry.id === threadId);
			if (thread) {
				if (thread.anchor.messageId !== segmentId) return "missing";
			} else {
				// A blank companion has no durable thread yet. Reconstruct it only for
				// the exact saved segment head, never another thread for that segment.
				if (threadId !== `side_${segmentId}` || payload.threads.some((entry) => entry.anchor.messageId === segmentId)) return "missing";
				const history = historyRef.current;
				if (sideSegmentId(history?.canonicalMessages ?? messagesRef.current, segmentId) !== segmentId) {
					return history?.historyReady === false || sideSegmentId(messagesRef.current, segmentId) === segmentId ? "failed" : "missing";
				}
			}
			refreshSerial.current++;
			replaceThreads(payload.threads);
			dispatch({ type: "restore", identity, mode, frame, thread,
				streamText: thread && Object.hasOwn(payload.answering, threadId) ? payload.answering[threadId] : undefined });
			if (thread) attach(thread); else detach();
			return "restored";
		} catch { return expired() ? "expired" : "failed"; }
		finally {
			signal.removeEventListener("abort", abort);
			if (restoreAttempt.current === attempt) {
				restoreAttempt.current = null;
				if (refreshDeferred.current) void refresh();
			}
		}
	}, [chatId, attach, cancelRestore, detach, dispatch, invalidateRestore, refresh, replaceThreads]);
	const restorePanel = useCallback((identity: SideThreadIdentity, signal: AbortSignal) => restore(identity, signal, "panel"), [restore]);
	const restoreFloating = useCallback((identity: SideThreadIdentity, signal: AbortSignal, frame?: FloatingFrame) => restore(identity, signal, "popover", frame), [restore]);
	const open = useCallback(({ anchor, passage, draft, sourceMessageId, questionCallId }: SideThreadOpenArgs): SideThreadState | null => {
		const source = sourceMessageId ?? passage?.sourceMessageId ?? (questionCallId ? messagesRef.current.find((message) => message.role === "assistant" &&
			message.content.some((block) => block.type === "toolCall" && block.id === questionCallId))?.id : undefined);
		const segmentId = sideSegmentId(messagesRef.current, source);
		if (!segmentId) return null;
		cancelRestore();
		const thread = threadsRef.current.find((entry) => entry.anchor.messageId === segmentId);
		const threadId = thread?.id ?? `side_${segmentId}`;
		if (draft !== undefined) saveDraft(threadId, draft.slice(0, SIDE_QUESTION_MAX_CHARS), true);
		const keepLiveStream = stateRef.current?.threadId === threadId && connection.current?.threadId === threadId;
		dispatch({ type: "open", segmentId, anchor, passage, thread, mode: preferredSideThreadMode(), ...(!keepLiveStream && !thread ? { resetAnswering: true } : {}) });
		if (keepLiveStream) return stateRef.current;
		if (thread) attach(thread);
		else detach();
		return stateRef.current;
	}, [attach, cancelRestore, detach, dispatch, saveDraft]);
	const close = useCallback((expectedThreadId?: string) => {
		if (expectedThreadId && stateRef.current?.threadId !== expectedThreadId) return;
		cancelRestore(); detach();
		dispatch({ type: "close" });
	}, [cancelRestore, detach, dispatch]);
	const leave = useCallback(() => {
		if (stateRef.current) {
			refreshSerial.current++;
			detach(); dispatch({ type: "close" });
		}
		cancelRestore();
	}, [cancelRestore, detach, dispatch]);
	const changeMode = useCallback((mode: SideThreadState["mode"]) => {
		cancelRestore(); rememberSideThreadMode(mode); dispatch({ type: "mode", mode });
	}, [cancelRestore, dispatch]);
	const ask = useCallback(async (text: string, retry = false, expectedThreadId?: string): Promise<boolean> => {
		const current = stateRef.current;
		if (kindAdmission?.readOnlyReason() != null || !current || (expectedThreadId && expectedThreadId !== current.threadId) || current.answering || (!text.trim() && !retry)) return false;
		const existing = threadsRef.current.some((thread) => thread.id === current.threadId);
		const working = current.segmentId === sideSegmentId(messagesRef.current) ? workingRef.current?.() : undefined;
		cancelRestore();
		const passage = current.pendingPassage;
		const quote = passage ? serializeCitation({ version: 1, chatId, messageId: passage.sourceMessageId, text: passage.text,
			...(passage.selector ?? { start: 0, end: passage.text.length, prefix: "", suffix: "" }) }) : undefined;
		const previous = uncertain.current;
		const requestId = previous?.segmentId === current.segmentId && previous.text === text && previous.quote === quote
			? previous.requestId : `ask_${randomHex(16)}`;
		uncertain.current = { segmentId: current.segmentId, text, quote, requestId };
		detach();
		const controller = new AbortController(); const token = serial.current;
		connection.current = { controller, token, threadId: current.threadId };
		revision.current++;
		dispatch({ type: "start", threadId: current.threadId });
		try {
			const refused = kindAdmission?.beginPost();
			const response = await fetch(`/api/chats/${chatId}/side-chats`, {
				method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
				body: JSON.stringify({ ...(existing ? { threadId: current.threadId } : { anchor: {
					messageId: current.segmentId, partId: `${current.segmentId}-t0`, blockIndex: 0, blockText: "This teaching segment and its question.",
				} }), text, quotes: passage ? [passage.text] : [], ...(quote ? { quoteCitations: [quote] } : {}), requestId, ...(retry ? { retry: true, threadId: current.threadId } : {}), ...(working ? { working } : {}) }),
			});
			if (!response.ok) {
				const reason = refused && response.status === 409 ? await sessionKindRefusal(response) : null;
				if (refused && reason !== null) {
					await response.body?.cancel().catch(() => {});
					if (currentConnection(token)) dispatch({ type: "refused", threadId: current.threadId });
					refused(reason);
				} else await consume(response, current.threadId, current.segmentId, token);
				releaseConnection(token);
				return false;
			}
			// Accepted and durable before streaming: the UI can clear its draft,
			// but a detached request must never clear a newer view's passage.
			if (currentConnection(token)) dispatch({ type: "accepted", threadId: current.threadId });
			void consume(response, current.threadId, current.segmentId, token).catch((error) => {
				if (currentConnection(token)) {
					dispatch({ type: "error", threadId: current.threadId, error: String(error.message ?? error) }); void refresh();
				}
			}).finally(() => releaseConnection(token));
			return true;
		} catch (error) {
			if (currentConnection(token)) dispatch({ type: "error", threadId: current.threadId, error: String((error as Error).message ?? error), question: text });
			releaseConnection(token);
			return false;
		}
	}, [chatId, cancelRestore, consume, currentConnection, detach, dispatch, refresh, kindAdmission, releaseConnection]);
	const stop = useCallback(() => {
		const current = stateRef.current;
		if (current) void fetch(`/api/chats/${chatId}/side-chats/${current.threadId}/stop`, { method: "POST" }).catch(() => {});
	}, [chatId]);
	const expand = useCallback(() => changeMode("panel"), [changeMode]);
	const float = useCallback(() => changeMode("popover"), [changeMode]);
	return { state, getState, threads, open, close, restorePanel, restoreFloating, leave, ask, stop, draftFor, saveDraft, currentSegmentId: sideSegmentId(messages),
		expand, float,
		hasHistory: (sourceMessageId: string) => {
			const segmentId = sideSegmentId(messages, sourceMessageId);
			return threads.some((thread) => thread.anchor.messageId === segmentId && thread.messages.length > 0);
		},
	};
}
