import React, { act, useLayoutEffect } from "react";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { parseHTML } from "linkedom";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { collectCitations, type LhMessage, type SideChatThread } from "../src/core/index.ts";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { useSideThread, type SideThreadIdentity, type SideThreadRestoreHistory, type SideThreadRestoreResult } from "../components/use-side-thread.ts";

test("a delayed GET cannot rewind newer streamed text; selected quote retains its actual native source", async () => {
	const { document, window } = parseHTML("<html><body><div id='root'></div></body></html>");
	const callbacks = new Map<string, (raw: string) => void>();
	const source: NotifySource = { close() {}, onOpen() {}, onEvent(name, cb) { callbacks.set(name, cb); } };
	let writer!: ReadableStreamDefaultController<Uint8Array>;
	const stream = new ReadableStream<Uint8Array>({ start(controller) { writer = controller; } });
	const frame = (value: unknown) => writer.enqueue(new TextEncoder().encode(`${JSON.stringify(value)}\n`));
	let getCount = 0; let requestBody: Record<string, unknown> | undefined;
	let release!: (response: Response) => void;
	const delayed = new Promise<Response>((resolve) => { release = resolve; });
	const fakeFetch: typeof fetch = async (_url, options) => {
		if (options?.method === "POST") { requestBody = JSON.parse(String(options.body)); return new Response(stream); }
		return ++getCount === 1 ? Response.json({ threads: [], answering: {} }) : delayed;
	};
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({ React, document, window, fetch: fakeFetch, IS_REACT_ACT_ENVIRONMENT: true })) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const messages: LhMessage[] = [
		{ ...fauxAssistantMessage([fauxToolCall("read", { path: "synthetic.md" }, { id: "read" })], { stopReason: "toolUse" }), id: "work" },
		{ id: "read_result", role: "toolResult", toolCallId: "read", toolName: "read", content: [{ type: "text", text: "Synthetic" }], isError: false, timestamp: 1 },
		{ ...fauxAssistantMessage("Quoted actual prose."), id: "lesson" },
	];
	const thread: SideChatThread = { id: "side_work", anchor: { messageId: "work", partId: "work-t0", blockIndex: 0, blockText: "Segment" }, open: true, createdAt: "2026-11-06T00:00:00Z",
		messages: [{ id: "ask", role: "user", text: "Clarify", at: "2026-11-06T00:00:00Z" }] };
	let side!: ReturnType<typeof useSideThread>;
	function Harness() { side = useSideThread("chat_test", messages); return null; }
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	try {
		await act(async () => root.render(<ServerEventsProvider connect={() => source}><Harness /></ServerEventsProvider>));
		await act(async () => side.open({ anchor: { kind: "composer" }, passage: { text: "Quoted actual prose.", sourceMessageId: "lesson", selector: { start: 0, end: 20, prefix: "", suffix: "" } } }));
		assert.equal(side.state!.segmentId, "work");
		const randomUUID = Object.getOwnPropertyDescriptor(globalThis.crypto, "randomUUID");
		Object.defineProperty(globalThis.crypto, "randomUUID", { value: undefined, configurable: true });
		try {
			await act(async () => { assert.equal(await side.ask("Clarify"), true); });
		} finally {
			if (randomUUID) Object.defineProperty(globalThis.crypto, "randomUUID", randomUUID);
			else Reflect.deleteProperty(globalThis.crypto, "randomUUID");
		}
		assert.match(String(requestBody!.requestId), /^ask_[0-9a-f]{32}$/);
		const citation = collectCitations((requestBody!.quoteCitations as string[])[0]!)[0]!.citation;
		assert.equal(citation.messageId, "lesson"); assert.equal(citation.start, 0); assert.equal(citation.end, 20);
		await act(async () => { frame({ type: "thread", thread }); frame({ type: "text", text: "Older partial" }); });
		await act(async () => callbacks.get("side-chats-changed")!(JSON.stringify({ chatId: "chat_test" })));
		assert.equal(getCount, 2);
		await act(async () => frame({ type: "text", text: "New streamed tail" }));
		await act(async () => release(Response.json({ threads: [thread], answering: { side_work: "Older partial" } })));
		assert.equal(side.state!.streamText, "New streamed tail"); assert.equal(side.state!.answering, true);
		side.saveDraft(thread.id, "Saved old-step draft");
		messages.push({ id: "answer", role: "user", content: "Main answer", timestamp: 2 }, { ...fauxAssistantMessage("A new explanation"), id: "next" });
		await act(async () => side.expand());
		assert.equal(side.currentSegmentId, "next");
		assert.equal(side.state!.threadId, thread.id, "lesson progression never silently switches the open conversation");
		await act(async () => side.open({ sourceMessageId: side.currentSegmentId!, anchor: { kind: "composer" } }));
		assert.equal(side.state!.threadId, "side_next"); assert.equal(side.state!.mode, "panel");
		assert.equal(side.draftFor(thread.id), "Saved old-step draft"); assert.equal(side.draftFor("side_next"), "");
		await act(async () => { frame({ type: "text", text: "OLD THREAD AFTER NAVIGATION" }); frame({ type: "done", thread }); writer.close(); });
		assert.equal(side.state!.streamText, ""); assert.deepEqual(side.state!.messages, []);
	} finally {
		await act(async () => root.unmount());
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	}
});

test("reopening the same segment during an in-flight first POST or active stream preserves the stream, clears connection only on termination, and never strands answering", async () => {
	const { document, window } = parseHTML("<html><body><div id='root'></div></body></html>");
	const source: NotifySource = { close() {}, onOpen() {}, onEvent() {} };
	let writer!: ReadableStreamDefaultController<Uint8Array>;
	const stream = new ReadableStream<Uint8Array>({ start(controller) { writer = controller; } });
	const frame = (value: unknown) => writer.enqueue(new TextEncoder().encode(`${JSON.stringify(value)}\n`));
	let releasePost!: (response: Response) => void;
	let postSignal: AbortSignal | undefined;
	let attachCalls = 0;
	const fakeFetch: typeof fetch = async (input, options) => {
		const url = String(input);
		if (options?.method === "POST") {
			postSignal = options.signal ?? undefined;
			return new Promise<Response>((resolve, reject) => {
				releasePost = resolve;
				options.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
			});
		}
		if (url.endsWith("/side-chats/side_work")) {
			attachCalls++;
			const attachStream = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(new TextEncoder().encode(`${JSON.stringify({ type: "done", thread })}\n`));
					controller.close();
				},
			});
			return new Response(attachStream);
		}
		return Response.json({ threads: [], answering: {} });
	};
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({ React, document, window, fetch: fakeFetch, IS_REACT_ACT_ENVIRONMENT: true })) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const messages: LhMessage[] = [
		{ ...fauxAssistantMessage("First explanation."), id: "work" },
	];
	const thread: SideChatThread = {
		id: "side_work",
		anchor: { messageId: "work", partId: "work-t0", blockIndex: 0, blockText: "Segment" },
		open: true,
		createdAt: "2026-11-06T00:00:00Z",
		messages: [
			{ id: "u1", role: "user", text: "Why?", at: "2026-11-06T00:00:00Z" },
			{ id: "a1", role: "assistant", text: "Because.", at: "2026-11-06T00:00:01Z" },
		],
	};
	let side!: ReturnType<typeof useSideThread>;
	function Harness() { side = useSideThread("chat_p04", messages); return null; }
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	try {
		await act(async () => root.render(<ServerEventsProvider connect={() => source}><Harness /></ServerEventsProvider>));
		await act(async () => { side.open({ anchor: { kind: "composer" }, sourceMessageId: "work" }); });
		let askPromise!: Promise<boolean>;
		await act(async () => { askPromise = side.ask("Why?"); });
		assert.equal(side.state!.answering, true);
		assert.ok(postSignal);

		// 1. Re-open same segment while first POST is still pending (before adopt) -> must keep stream alive
		const nonceBefore = side.state!.focusNonce!;
		await act(async () => {
			side.open({
				anchor: { kind: "composer" },
				sourceMessageId: "work",
				passage: { text: "Quote A", sourceMessageId: "work" },
				draft: "Follow-up",
			});
		});
		assert.equal(postSignal!.aborted, false, "same-segment open during pending POST must not abort the active request");
		assert.equal(side.state!.answering, true);
		assert.equal(side.state!.pendingPassage?.text, "Quote A");
		assert.equal(side.draftFor("side_work"), "Follow-up");
		assert.equal(side.state!.focusNonce, nonceBefore + 1);

		// 2. Resolve POST so ask() returns true while consume() is still streaming (not yet adopted!)
		await act(async () => {
			releasePost(new Response(stream));
			assert.equal(await askPromise, true);
		});
		// Re-open same segment AFTER ask() early return while consume() is still streaming!
		await act(async () => {
			side.open({
				anchor: { kind: "composer" },
				sourceMessageId: "work",
				passage: { text: "Quote B", sourceMessageId: "work" },
			});
		});
		assert.equal(postSignal!.aborted, false, "ask() early return must not clear connection.current while consume() is active");
		assert.equal(side.state!.pendingPassage?.text, "Quote B");

		await act(async () => { frame({ type: "text", text: "Still streaming" }); });
		assert.equal(side.state!.streamText, "Still streaming");
		assert.equal(side.state!.answering, true);

		// 3. Finish stream -> connection clears via .finally, so a later open() re-attaches cleanly
		await act(async () => { frame({ type: "done", thread }); writer.close(); });
		assert.equal(side.state!.answering, false);
		assert.equal(side.state!.messages.length, 2);
		assert.equal(attachCalls, 0);

		await act(async () => { side.open({ anchor: { kind: "composer" }, sourceMessageId: "work" }); });
		assert.equal(attachCalls, 1, "once stream terminates, reopening an existing thread must re-attach");
	} finally {
		await act(async () => root.unmount());
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	}
});

test("stream disconnect, HTTP error, fetch rejection, and cross-thread open clear connection after error handling without stranding answering", async () => {
	const { document, window } = parseHTML("<html><body><div id='root'></div></body></html>");
	const source: NotifySource = { close() {}, onOpen() {}, onEvent() {} };
	let mode: "disconnect" | "http-error" | "network-error" | "hang" = "disconnect";
	let hangSignal: AbortSignal | undefined;
	const fakeFetch: typeof fetch = async (_input, options) => {
		if (options?.method === "POST") {
			if (mode === "disconnect") {
				const broken = new ReadableStream<Uint8Array>({
					start(controller) { controller.close(); },
				});
				return new Response(broken);
			}
			if (mode === "http-error") {
				return Response.json({ error: "Server rejected" }, { status: 500 });
			}
			if (mode === "network-error") {
				throw new Error("Network offline");
			}
			hangSignal = options.signal ?? undefined;
			return new Promise<Response>((_resolve, reject) => {
				options.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
			});
		}
		return Response.json({ threads: [], answering: {} });
	};
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({ React, document, window, fetch: fakeFetch, IS_REACT_ACT_ENVIRONMENT: true })) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const messages: LhMessage[] = [
		{ ...fauxAssistantMessage("Step 1."), id: "seg1" },
		{ id: "u1", role: "user", content: "Next", timestamp: 2 },
		{ ...fauxAssistantMessage("Step 2."), id: "seg2" },
	];
	let side!: ReturnType<typeof useSideThread>;
	function Harness() { side = useSideThread("chat_p04_err", messages); return null; }
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	try {
		await act(async () => root.render(<ServerEventsProvider connect={() => source}><Harness /></ServerEventsProvider>));
		await act(async () => { side.open({ anchor: { kind: "composer" }, sourceMessageId: "seg1" }); });

		// 1. Stream disconnects without done -> .catch must STILL see matching token and dispatch error, then .finally clears connection
		mode = "disconnect";
		await act(async () => { assert.equal(await side.ask("Q1"), true); });
		await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
		assert.equal(side.state!.answering, false);
		assert.match(side.state!.error ?? "", /disconnected/i);

		// 2. HTTP 500 -> dispatches error with failedQuestion and clears connection
		mode = "http-error";
		await act(async () => { assert.equal(await side.ask("Q2"), false); });
		assert.equal(side.state!.answering, false);
		assert.equal(side.state!.error, "Server rejected");
		assert.equal(side.state!.failedQuestion, "Q2");

		// 3. Fetch rejection -> dispatches error with failedQuestion and clears connection
		mode = "network-error";
		await act(async () => { assert.equal(await side.ask("Q3"), false); });
		assert.equal(side.state!.answering, false);
		assert.equal(side.state!.error, "Network offline");
		assert.equal(side.state!.failedQuestion, "Q3");

		// 4. Cross-thread open during in-flight POST aborts old request and opens new segment cleanly
		mode = "hang";
		await act(async () => { void side.ask("Q4"); });
		assert.equal(side.state!.answering, true);
		assert.ok(hangSignal);
		await act(async () => { side.open({ anchor: { kind: "composer" }, sourceMessageId: "seg2" }); });
		assert.equal(hangSignal!.aborted, true, "switching to another segment must abort the old stream");
		assert.equal(side.state!.threadId, "side_seg2");
		assert.equal(side.state!.answering, false);
	} finally {
		await act(async () => root.unmount());
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	}
});

const lesson = { ...fauxAssistantMessage("Old explanation"), id: "lesson" };
const next = { ...fauxAssistantMessage("New explanation"), id: "next" };
const recordMessages: LhMessage[] = [lesson, { id: "main_answer", role: "user", content: "Understood", timestamp: 1 }, next];
const blankIdentity = { threadId: "side_lesson", segmentId: "lesson" };
const savedThread: SideChatThread = { id: "legacy_lesson", anchor: { messageId: "lesson", partId: "lesson-t0", blockIndex: 0, blockText: "Old explanation" },
	open: true, createdAt: "2026-11-06T00:00:00Z", messages: [{ id: "ask", role: "user", text: "Why?", at: "2026-11-06T00:00:01Z" }] };
const savedIdentity = { threadId: savedThread.id, segmentId: "lesson" };
const listed = (threads: SideChatThread[] = [], answering: Record<string, string> = {}) => Response.json({ threads, answering });
const deferred = <T,>() => {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => { resolve = done; });
	return { promise, resolve };
};
const ndjson = (...events: unknown[]) => new Response(events.map((event) => JSON.stringify(event)).join("\n") + "\n");

async function restoreFixture(t: TestContext, initialList: Response | Promise<Response> = listed(), restoreOnMount?: SideThreadIdentity) {
	const { document, window } = parseHTML("<html><body><div id='root'></div></body></html>");
	const callbacks = new Map<string, (raw: string) => void>();
	const source: NotifySource = { close() {}, onOpen() {}, onEvent(name, cb) { callbacks.set(name, cb); } };
	const connect = () => source;
	let nextList: () => Response | Promise<Response> = () => initialList;
	let nextAttach: () => Response | Promise<Response> = () => ndjson({ type: "done", thread: savedThread });
	const requests: { url: string; options?: RequestInit }[] = [];
	const fakeFetch: typeof fetch = async (url, options) => {
		requests.push({ url: String(url), options });
		assert.notEqual(options?.method, "POST", "a restore or detach must not write the record");
		return String(url).endsWith("/side-chats") ? nextList() : nextAttach();
	};
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({ React, document, window, fetch: fakeFetch, IS_REACT_ACT_ENVIRONMENT: true })) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	let side!: ReturnType<typeof useSideThread>;
	let chatId = "chat_test";
	let messages: readonly LhMessage[] = recordMessages;
	let history: SideThreadRestoreHistory = { canonicalMessages: recordMessages, historyReady: true };
	let mountRestore: Promise<SideThreadRestoreResult> | undefined;
	function Harness() {
		side = useSideThread(chatId, messages, undefined, history);
		const restorePanel = side.restorePanel;
		useLayoutEffect(() => {
			if (restoreOnMount) mountRestore = restorePanel(restoreOnMount, new AbortController().signal);
		}, [restorePanel]);
		return null;
	}
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	const render = () => act(async () => root.render(<ServerEventsProvider connect={connect}><Harness /></ServerEventsProvider>));
	t.after(async () => {
		await act(async () => root.unmount());
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	});
	await render();
	// Each following list is explicitly provided, never a stale mount response.
	nextList = () => listed();
	return { get side() { return side; }, mountRestore, requests,
		list: (read: typeof nextList) => { nextList = read; }, attach: (read: typeof nextAttach) => { nextAttach = read; },
		notify: () => act(async () => callbacks.get("side-chats-changed")!(JSON.stringify({ chatId }))),
		setChat: async (id: string) => { chatId = id; await render(); },
		setHistory: async (native: readonly LhMessage[], canonical: readonly LhMessage[], historyReady: boolean) => {
			messages = native; history = { canonicalMessages: canonical, historyReady }; await render();
		},
		restore: async (identity: SideThreadIdentity, signal = new AbortController().signal) => {
			let result!: SideThreadRestoreResult;
			await act(async () => { result = await side.restorePanel(identity, signal); }); return result;
		},
	};
}

test("restores an exact existing earlier conversation with a fresh list and attaches its ongoing answer", async (t) => {
	const f = await restoreFixture(t, listed([{ ...savedThread, messages: [] }]));
	let writer!: ReadableStreamDefaultController<Uint8Array>;
	const stream = new ReadableStream<Uint8Array>({ start(controller) { writer = controller; } });
	const frame = (event: unknown) => writer.enqueue(new TextEncoder().encode(`${JSON.stringify(event)}\n`));
	f.list(() => listed([savedThread], { [savedThread.id]: "Fresh partial" }));
	f.attach(() => new Response(stream));
	assert.equal(await f.restore(savedIdentity), "restored");
	assert.deepEqual(f.requests.map((request) => request.url), [
		"/api/chats/chat_test/side-chats", "/api/chats/chat_test/side-chats", `/api/chats/chat_test/side-chats/${savedThread.id}`,
	]);
	assert.equal(f.side.currentSegmentId, "next");
	assert.equal(f.side.state?.threadId, savedThread.id);
	assert.equal(f.side.state?.mode, "panel");
	assert.deepEqual(f.side.state?.anchor, { kind: "composer" });
	assert.equal(f.side.state?.restored, true);
	assert.deepEqual(f.side.state?.messages, savedThread.messages);
	assert.equal(f.side.state?.streamText, "Fresh partial");
	assert.equal(f.side.state?.answering, true);
	await act(async () => frame({ type: "text", text: "Live tail" }));
	assert.equal(f.side.state?.streamText, "Live tail");
	const staleList = deferred<Response>();
	f.list(() => staleList.promise);
	await f.notify();
	await act(async () => f.side.leave());
	assert.equal(f.requests[2]!.options?.signal?.aborted, true);
	assert.equal(f.side.state, null);
	const staleThread = { ...savedThread, messages: [] };
	await act(async () => {
		frame({ type: "done", thread: staleThread }); writer.close();
		staleList.resolve(listed([staleThread]));
	});
	assert.equal(f.side.state, null);
	assert.deepEqual(f.side.threads, [savedThread], "both late stream and snapshot stay detached");
});

test("restores the exact older blank dock without resurrecting its unsent passage or DOM anchor", async (t) => {
	const f = await restoreFixture(t);
	const stateOf = () => f.side.state;
	const anchor = { kind: "element" as const, element: document.createElement("div") };
	await act(async () => {
		f.side.open({ anchor, passage: { text: "Selected text", sourceMessageId: "lesson" } });
		f.side.expand();
		f.side.saveDraft(blankIdentity.threadId, "In-memory only");
	});
	assert.equal(stateOf()?.pendingPassage?.text, "Selected text");
	await act(async () => f.side.leave());
	assert.equal(stateOf(), null);
	assert.equal(await f.restore(blankIdentity), "restored");
	assert.deepEqual(stateOf(), { ...blankIdentity, messages: [], answering: false, streamText: "", mode: "panel", restored: true, anchor: { kind: "composer" } });
	assert.equal(f.side.draftFor(blankIdentity.threadId), "In-memory only", "navigation does not erase the existing draft map");
	assert.equal(f.requests.length, 2, "blank restoration creates no server thread or attach");
	await act(async () => f.side.float());
	assert.equal(stateOf()?.restored, undefined);
	await act(async () => f.side.leave());
	assert.equal(stateOf(), null, "page cleanup also detaches the floating companion");
	const frame = { x: 10, y: 30, width: 420, height: 240 };
	await act(async () => assert.equal(await f.side.restoreFloating(blankIdentity, new AbortController().signal, frame), "restored"));
	assert.deepEqual(stateOf(), { ...blankIdentity, messages: [], answering: false, streamText: "", mode: "popover", restored: true,
		anchor: { kind: "composer" }, initialFrame: frame });
	await act(async () => f.side.open({ sourceMessageId: "next", anchor: { kind: "composer" } }));
	assert.equal(stateOf()?.threadId, "side_next"); assert.equal(stateOf()?.mode, "popover");
});

test("only a definitive fresh list and exact canonical segment can prune an unrestorable identity", async (t) => {
	const f = await restoreFixture(t, listed([savedThread]));
	f.list(() => listed());
	assert.equal(await f.restore(savedIdentity), "missing", "do not substitute cached threads or the current step");
	f.list(() => listed([savedThread]));
	assert.equal(await f.restore({ ...savedIdentity, segmentId: "next" }), "missing", "anchor mismatch");
	assert.equal(await f.restore(blankIdentity), "missing", "do not substitute another ID for the same segment");
	f.list(() => listed());
	assert.equal(await f.restore({ threadId: "side_missing", segmentId: "missing" }), "missing");
	await f.setHistory(recordMessages, [lesson], false);
	assert.equal(await f.restore({ threadId: "side_next", segmentId: "next" }), "failed", "provisional segment is not a permanent negative");
	assert.equal(await f.restore({ threadId: "side_missing", segmentId: "missing" }), "failed", "incomplete canonical history is not a permanent negative");
	await f.setHistory(recordMessages, [lesson], true);
	assert.equal(await f.restore({ threadId: "side_next", segmentId: "next" }), "failed", "still visible only provisionally");
	f.list(() => new Response("unavailable", { status: 503 }));
	assert.equal(await f.restore(blankIdentity), "failed");
	f.list(() => Response.json({ threads: [], answering: null }));
	assert.equal(await f.restore(blankIdentity), "failed");
	f.list(() => Promise.reject(new Error("offline")));
	assert.equal(await f.restore(blankIdentity), "failed");
	assert.equal(f.side.state, null);
});

test("aborted and superseded restorations cannot reopen a dock after learner actions or page departure", async (t) => {
	const f = await restoreFixture(t);
	for (const invalidate of ["abort", "open", "close", "leave", "newer", "chat"] as const) {
		await act(async () => f.side.close());
		const late = deferred<Response>();
		const controller = new AbortController();
		f.list(() => late.promise);
		let attempt!: Promise<SideThreadRestoreResult>;
		await act(async () => { attempt = f.side.restorePanel(savedIdentity, controller.signal); });
		const read = f.requests.at(-1)!;
		if (invalidate === "abort") controller.abort();
		if (invalidate === "open") await act(async () => f.side.open({ anchor: { kind: "composer" }, sourceMessageId: "next" }));
		if (invalidate === "close") await act(async () => f.side.close());
		if (invalidate === "leave") await act(async () => f.side.leave());
		if (invalidate === "newer") {
			f.list(() => listed());
			assert.equal(await f.restore(blankIdentity), "restored");
		}
		if (invalidate === "chat") { f.list(() => listed()); await f.setChat("chat_other"); }
		assert.equal(read.options?.signal?.aborted, true, invalidate);
		await act(async () => { late.resolve(listed([savedThread])); assert.equal(await attempt, "expired", invalidate); });
		assert.equal(f.side.state?.threadId, invalidate === "open" ? "side_next" : invalidate === "newer" ? blankIdentity.threadId : undefined, invalidate);
		assert.deepEqual(f.side.threads, [], invalidate);
	}
	assert.ok(f.requests.every((request) => request.url.endsWith("/side-chats")), "no obsolete restoration reaches attach");
});

test("layout-effect restore wins against passive mount reads and queues a trailing notification refresh", async (t) => {
	const pending = deferred<Response>();
	const f = await restoreFixture(t, pending.promise, savedIdentity);
	assert.equal(f.requests.length, 1, "passive mount read must not supersede the exact restore");
	await f.notify();
	await f.notify();
	assert.equal(f.requests.length, 1, "notifications coalesce while the restore owns its fresh read");
	const fresh = { ...savedThread, messages: [...savedThread.messages, { id: "answer", role: "assistant" as const, text: "Finished", at: "" }] };
	f.attach(() => ndjson({ type: "done", thread: fresh }));
	f.list(() => listed([fresh]));
	await act(async () => { pending.resolve(listed([savedThread])); assert.equal(await f.mountRestore, "restored"); });
	assert.equal(f.side.state?.threadId, savedThread.id);
	assert.deepEqual(f.side.state?.messages, fresh.messages);
	assert.deepEqual(f.requests.map((request) => request.url), [
		"/api/chats/chat_test/side-chats", `/api/chats/chat_test/side-chats/${savedThread.id}`, "/api/chats/chat_test/side-chats",
	]);
});

test("restore also wins if the ordinary mount read is already outstanding", async (t) => {
	const pending = deferred<Response>();
	const f = await restoreFixture(t, pending.promise);
	f.list(() => listed([savedThread]));
	assert.equal(await f.restore(savedIdentity), "restored");
	await act(async () => pending.resolve(listed([])));
	assert.deepEqual(f.side.threads, [savedThread]);
	assert.equal(f.side.state?.threadId, savedThread.id);
});

test("page cleanup detaches a successfully admitted dock even before React commits it", async (t) => {
	const f = await restoreFixture(t);
	const lateAttach = deferred<Response>();
	f.list(() => listed([savedThread]));
	f.attach(() => lateAttach.promise);
	await act(async () => {
		assert.equal(await f.side.restorePanel(savedIdentity, new AbortController().signal), "restored");
		f.side.leave();
	});
	assert.equal(f.side.state, null);
	assert.equal(f.requests.at(-1)!.options?.signal?.aborted, true);
	const newer = { ...savedThread, messages: [] };
	await act(async () => lateAttach.resolve(ndjson({ type: "done", thread: newer })));
	assert.equal(f.side.state, null);
	assert.deepEqual(f.side.threads, [savedThread]);
});
