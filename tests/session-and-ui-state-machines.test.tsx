import React, { act, type ReactNode } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { SessionModel } from "../components/session-core.ts";
import {
	finishDictation,
	useDictation,
	usePluginQuestionDictationTarget,
	type Dictation,
} from "../components/dictation.tsx";
import { ActivitySection, type ActivityFeed } from "../components/activity-dock.tsx";
import { GraphView, nextGraphStatusState } from "../components/graph-view.tsx";
import { Chat } from "../components/chat.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { PluginsProvider, createPluginWindowOwner } from "../components/plugins.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import {
	activeProblemOf,
	dismissedAnswer,
	newUserMessage,
	pendingPluginQuestionOf,
	pendingQuestionOf,
	type LhMessage,
	type PluginQuestionSnapshot,
} from "../src/core/index.ts";
import { installModalDom } from "./modal-dom.ts";
import { pluginInfo } from "./helpers/plugin-chrome.tsx";

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((done, fail) => {
		resolve = done;
		reject = fail;
	});
	return { promise, resolve, reject };
}

function sse(...events: unknown[]): string {
	return events.map((e) => (e === "[DONE]" ? "data: [DONE]\n\n" : `data: ${JSON.stringify(e)}\n\n`)).join("");
}

function controlledStream() {
	let controller!: ReadableStreamDefaultController<Uint8Array>;
	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		start(c) {
			controller = c;
		},
	});
	return {
		response: new Response(stream, { status: 200 }),
		emit(...events: unknown[]) {
			controller.enqueue(encoder.encode(sse(...events)));
		},
		close() {
			controller.close();
		},
		error(err: unknown) {
			controller.error(err);
		},
	};
}

function fakeNotifySource() {
	const events = new Map<string, Set<(data: string) => void>>();
	const opens = new Set<() => void>();
	const src: NotifySource & {
		push(name: string, payload: unknown): void;
		open(): void;
	} = {
		close() {},
		onOpen(cb) {
			opens.add(cb);
		},
		onEvent(name, cb) {
			const set = events.get(name) ?? new Set();
			events.set(name, set);
			set.add(cb);
		},
		push(name, payload) {
			for (const cb of events.get(name) ?? []) cb(JSON.stringify(payload));
		},
		open() {
			for (const cb of opens) cb();
		},
	};
	return src;
}

const pluginSnapshot: PluginQuestionSnapshot = {
	protocolVersion: 2,
	requiresGrading: true,
	pluginId: "fixture",
	typeId: "code",
	label: "Code",
	variant: "probe",
	questionId: "q1",
	contractVersion: 1,
	occurrence: { messageId: "a1", contentIndex: 0, toolCallId: "call-1", toolName: "plugin_code" },
	input: { question: "Solve this", payload: {} },
	questionSchema: { type: "object" },
	answerSchema: { type: "string" },
	showThinking: true,
	requiresAnswerRefinement: false,
};

function pluginQuestionMessages(saved = pluginSnapshot): LhMessage[] {
	return [
		{
			id: saved.occurrence.messageId,
			role: "assistant",
			content: [{ type: "toolCall", id: saved.occurrence.toolCallId, name: saved.occurrence.toolName, arguments: saved.input }],
			stopReason: "toolUse",
			timestamp: 1,
			lhQuestions: { "0": saved },
		} as unknown as LhMessage,
	];
}

const nativeQuizMessage: LhMessage = {
	id: "a_quiz",
	role: "assistant",
	api: "openai-completions",
	provider: "fixture",
	model: "fixture",
	timestamp: 1,
	stopReason: "toolUse",
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	content: [
		{ type: "text", text: "Quick check:" },
		{
			type: "toolCall",
			id: "quiz-1",
			name: "quiz",
			arguments: {
				question: "What is 2+2?",
				options: [{ label: "4" }, { label: "5" }],
				correctAnswer: "4",
				explanation: "Basic arithmetic.",
			},
		},
	],
} as unknown as LhMessage;

const practiceProblemMessage: LhMessage = {
	id: "a_prob",
	role: "assistant",
	api: "openai-completions",
	provider: "fixture",
	model: "fixture",
	timestamp: 1,
	stopReason: "toolUse",
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	content: [
		{
			type: "toolCall",
			id: "prob-1",
			name: "problem",
			arguments: { statement: "Prove n + 0 = n.", mode: "recall" },
		},
	],
} as unknown as LhMessage;

const practiceProblemMessages: LhMessage[] = [
	practiceProblemMessage,
	{
		id: "tr_prob",
		role: "toolResult",
		toolCallId: "prob-1",
		toolName: "problem",
		content: [{ type: "text", text: "Problem posed." }],
		details: { ok: true },
		isError: false,
		timestamp: 1,
	} as unknown as LhMessage,
];

async function mountChatHarness(
	element: ReactNode,
	opts: {
		pathname: string;
		fetch: typeof globalThis.fetch;
		events?: ReturnType<typeof fakeNotifySource>;
	},
) {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	const source = opts.events ?? fakeNotifySource();
	const storage = new Map<string, string>();
	const globals = {
		window: dom.window,
		self: dom.window,
		document: dom.document,
		innerWidth: 900,
		innerHeight: 700,
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		HTMLInputElement: dom.window.HTMLInputElement,
		HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
		MutationObserver: dom.window.MutationObserver,
		CustomEvent: dom.window.CustomEvent,
		ResizeObserver: class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
		DOMRect: class {
			constructor(public x = 0, public y = 0, public width = 0, public height = 0) {}
			get left() { return this.x; }
			get right() { return this.x + this.width; }
			get top() { return this.y; }
			get bottom() { return this.y + this.height; }
		},
		location: new URL(`http://fixture${opts.pathname}`),
		localStorage: {
			getItem: (k: string) => storage.get(k) ?? null,
			setItem: (k: string, v: string) => storage.set(k, v),
			removeItem: (k: string) => storage.delete(k),
		},
		getComputedStyle: () => ({
			columnGap: "4",
			paddingLeft: "12",
			paddingRight: "12",
			flexGrow: "0",
			minWidth: "16",
			marginLeft: "0",
			marginRight: "0",
			getPropertyValue: () => "",
			display: "block",
			visibility: "visible",
		}),
		requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
		cancelAnimationFrame: (h: ReturnType<typeof setTimeout>) => clearTimeout(h),
		fetch: opts.fetch,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
	for (const [k, v] of Object.entries(globals)) Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
	const restoreModalDom = installModalDom(dom);
	Object.assign(globalThis, { getComputedStyle: globals.getComputedStyle });
	Object.assign(dom.window, { getComputedStyle: globals.getComputedStyle });
	Object.defineProperty(dom.window, "innerWidth", { configurable: true, value: 900, writable: true });
	Object.defineProperty(dom.window, "innerHeight", { configurable: true, value: 700, writable: true });
	Object.defineProperty(dom.window.HTMLElement.prototype, "getAnimations", { configurable: true, value: () => [] });
	Object.defineProperty(dom.window.HTMLElement.prototype, "animate", { configurable: true, value: () => ({ cancel() {}, finished: Promise.resolve() }) });
	dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
		return { top: 0, bottom: 36, left: 0, right: 80, width: 80, height: 36, x: 0, y: 0, toJSON() {} };
	};
	const owner = createPluginWindowOwner({
		fetch: async () => Response.json({ plugins: [pluginInfo()], directory: "/in-memory-plugins" }),
		importModule: async () => ({ activate() {} }),
		pathname: () => opts.pathname,
		navigate() {},
	});
	window.__lhPluginWindow = owner;
	const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	const root = createRoot(dom.document.querySelector("#root")!);
	await act(async () => {
		root.render(
			<InteractionLayersProvider>
				<AppRouterContext.Provider value={router}>
					<PathnameContext.Provider value={opts.pathname}>
						<ServerEventsProvider connect={() => source}>
							<PluginsProvider>{element}</PluginsProvider>
						</ServerEventsProvider>
					</PathnameContext.Provider>
				</AppRouterContext.Provider>
			</InteractionLayersProvider>,
		);
	});
	return {
		dom,
		document: dom.document,
		source,
		async close() {
			await act(async () => { root.unmount(); });
			await new Promise((r) => setTimeout(r, 5));
			restoreModalDom();
			for (const [k, desc] of saved) {
				if (desc) Object.defineProperty(globalThis, k, desc);
				else Reflect.deleteProperty(globalThis, k);
			}
		},
	};
}

// ─── FE-1: SessionModel.stop() during reconcile + !record stranding ─────────

describe("FE-1: SessionModel stop() during reconcile() never strands syncing", () => {
	it("stop() while consumeStream is inside reconcile() starts a fresh background reconcile() and settles ready", async () => {
		const firstRead = deferred<Response>();
		const secondRead = deferred<Response>();
		const firstReadStarted = deferred<void>();
		const signals: Array<AbortSignal | undefined> = [];
		let reads = 0;
		const canonical: LhMessage[] = [newUserMessage("hello")];

		const model = new SessionModel({
			chatId: "chat_fe1",
			initialMessages: [],
			fetch: async (url, init) => {
				if (String(url).endsWith("/stream")) {
					return new Response(
						sse(
							{ type: "message_start", message: { role: "assistant", content: [{ type: "text", text: "hi" }] } },
							{ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "hi" }], stopReason: "stop" } },
							"[DONE]",
						),
					);
				}
				assert.equal(String(url), "/api/chats/chat_fe1");
				signals.push(init?.signal ?? undefined);
				if (++reads === 1) {
					firstReadStarted.resolve();
					return firstRead.promise;
				}
				return secondRead.promise;
			},
		});

		const streaming = model.resumeStream(false);
		await firstReadStarted.promise;
		assert.equal(model.getState().reconciliation, "syncing");
		assert.equal(model.readyRef, false);

		// Clicking Stop mid-reconcile detaches the stream AND starts a fresh reconcile under the new generation.
		model.stop();
		assert.equal(signals[0]?.aborted, true, "detached reconciliation GET is aborted");
		assert.equal(reads, 2, "stop() kicked off a fresh background reconcile()");
		assert.equal(model.status, "ready");
		assert.equal(model.getState().reconciliation, "syncing");

		// Old read resolving late must be ignored and must not clear the new reconciliation.
		firstRead.resolve(Response.json({ messages: [] }));
		await streaming;
		assert.equal(model.getState().reconciliation, "syncing");

		// Background reconcile settles cleanly to "ready" with readyRef === true.
		secondRead.resolve(Response.json({ messages: canonical }));
		await model.reconcile();
		assert.equal(model.getState().reconciliation, "ready");
		assert.equal(model.readyRef, true);
		assert.deepEqual(model.getState().canonicalMessages, canonical);
	});

	it("stop() during reconcile() transitions to 'failed' (retryable) on genuine failure instead of wedging 'syncing'", async () => {
		const firstRead = deferred<Response>();
		const secondRead = deferred<Response>();
		const firstStarted = deferred<void>();
		let reads = 0;

		const model = new SessionModel({
			chatId: "chat_fe1_fail",
			initialMessages: [],
			fetch: async (url) => {
				if (String(url).endsWith("/stream")) return new Response(sse("[DONE]"));
				reads++;
				if (reads === 1) {
					firstStarted.resolve();
					return firstRead.promise;
				}
				if (reads === 2) return secondRead.promise;
				return Response.json({ messages: [newUserMessage("recovered")] });
			},
		});

		const streaming = model.resumeStream(false);
		await firstStarted.promise;
		model.stop();
		firstRead.resolve(Response.json({ messages: [] }));
		await streaming;

		// Genuine failure on the fresh background reconcile exposes Retry syncing ("failed").
		secondRead.reject(new Error("offline"));
		await new Promise((r) => setTimeout(r, 10));
		assert.equal(model.getState().reconciliation, "failed");
		assert.equal(model.readyRef, false);

		// Explicit retry succeeds cleanly.
		assert.equal(await model.reconcile(), true);
		assert.equal(model.getState().reconciliation, "ready");
		assert.equal(model.readyRef, true);
	});

	it("reconcile() cannot strand 'syncing' when readRecord() returns undefined with canonicalAcknowledged < requiredTicket", async () => {
		const post = deferred<Response>();
		const model = new SessionModel({
			chatId: "chat_fe1_undef",
			initialMessages: [],
			fetch: async (url) => {
				if (String(url) === "/api/chat") return post.promise;
				return Response.json({ messages: [newUserMessage("saved")] });
			},
		});

		// Image-bearing POST sets imagePostOwner, causing readRecord({ adoption: "replace" }) to return undefined.
		const sending = model.send({
			type: "text",
			text: "with image",
			images: [{ type: "image", mimeType: "image/png", data: "AAAA" }],
		});
		const reconciled = await model.reconcile();
		assert.equal(reconciled, false);
		assert.equal(model.getState().reconciliation, "failed", "must settle to failed rather than stranding syncing");
		assert.equal(model.readyRef, false);

		model.stop();
		post.resolve(new Response("aborted", { status: 500 }));
		await sending;
	});

	it("resumeStream() failure after superseding syncing reconcile() moves to 'failed' instead of stranding 'syncing'", async () => {
		const oldRead = deferred<Response>();
		const model = new SessionModel({
			chatId: "chat_fe1_resume_fail",
			initialMessages: pluginQuestionMessages(),
			fetch: async (url) => {
				if (String(url).endsWith("/stream")) return new Response("stream unavailable", { status: 503 });
				return oldRead.promise;
			},
		});

		const oldReconcile = model.reconcile();
		await model.resumeStream(false);
		assert.equal(model.status, "error");
		assert.equal(model.getState().reconciliation, "failed");
		oldRead.resolve(Response.json({ messages: pluginQuestionMessages() }));
		assert.equal(await oldReconcile, false);
	});

	it("R1: stop({ reconcileOnSync: false }) aborts in-flight reconcile without opening a new GET", async () => {
		const inFlightRead = deferred<Response>();
		const readStarted = deferred<void>();
		const signals: Array<AbortSignal | undefined> = [];
		let reads = 0;

		const model = new SessionModel({
			chatId: "chat_r1_model",
			initialMessages: pluginQuestionMessages(),
			fetch: async (url, init) => {
				assert.equal(String(url), "/api/chats/chat_r1_model");
				signals.push(init?.signal ?? undefined);
				reads++;
				if (reads === 1) {
					readStarted.resolve();
					return inFlightRead.promise;
				}
				return Response.json({ messages: pluginQuestionMessages() });
			},
		});

		const reconciling = model.reconcile();
		await readStarted.promise;
		assert.equal(model.getState().reconciliation, "syncing");

		model.stop({ reconcileOnSync: false });
		assert.equal(signals[0]?.aborted, true, "in-flight reconciliation GET must be aborted");
		assert.equal(reads, 1, "unmount-style stop({ reconcileOnSync: false }) must NOT open a new GET /api/chats/:id");
		assert.equal(model.status, "ready");

		inFlightRead.resolve(Response.json({ messages: pluginQuestionMessages() }));
		assert.equal(await reconciling, false);
		assert.equal(reads, 1, "no follow-up GET after aborted read settles");
	});

	it("R1: unmounting Chat while syncing aborts in-flight reconcile GET and opens zero replacement GETs", async () => {
		const inFlightRead = deferred<Response>();
		const readStarted = deferred<void>();
		const reconcileSignals: AbortSignal[] = [];
		let reconcileReads = 0;
		let totalChatReads = 0;

		const h = await mountChatHarness(
			<Chat chatId="r1_unmount" title="R1" initialMessages={pluginQuestionMessages()} />,
			{
				pathname: "/chat/r1_unmount",
				fetch: async (input, init) => {
					const url = String(input);
					if (url === "/api/chats/r1_unmount") {
						totalChatReads++;
						if (init?.signal) {
							reconcileReads++;
							reconcileSignals.push(init.signal);
							if (reconcileReads === 1) {
								readStarted.resolve();
								return inFlightRead.promise;
							}
						}
						return Response.json({ messages: pluginQuestionMessages(), turnInFlight: false });
					}
					if (url === "/api/chats/r1_unmount?view=stats") return Response.json({ turns: [] });
					if (url === "/api/chats/r1_unmount/side-chats") return Response.json({ threads: [], answering: {} });
					if (url === "/api/jobs?chatId=r1_unmount") return Response.json({ jobs: [], turnInFlight: false });
					if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
					if (url === "/api/settings") return Response.json({ settings: { version: 1 } });
					return Response.json({});
				},
			},
		);

		await readStarted.promise;
		assert.equal(reconcileReads, 1);
		assert.equal(reconcileSignals[0]?.aborted, false);
		const readsBeforeClose = totalChatReads;

		await h.close();
		assert.equal(reconcileSignals[0]?.aborted, true, "unmount must abort the in-flight GET /api/chats/:id");
		assert.equal(reconcileReads, 1, "Connection Diet A: unmount cleanup must NOT open a replacement reconcile GET /api/chats/:id");
		assert.equal(totalChatReads, readsBeforeClose, "unmount cleanup must NOT open any replacement GET /api/chats/:id");
		inFlightRead.resolve(Response.json({ messages: pluginQuestionMessages(), turnInFlight: false }));
	});
});

// ─── FE-2: postInputEvent 409 retry loop cancellation ───────────────────────

describe("FE-2: postInputEvent 409 retry loop terminates immediately on stop/supersession", () => {
	it("stop() during the 409 wait delay aborts immediately with zero zombie re-POSTs", async () => {
		let posts = 0;
		let polls = 0;
		let accepted = 0;
		const firstPostDone = deferred<void>();
		const model = new SessionModel({
			chatId: "chat_fe2_delay",
			initialMessages: [],
			pollMs: 5_000,
			waitMaxMs: 30_000,
			fetch: async (url, init) => {
				if (String(url) === "/api/chat") {
					posts++;
					if (posts === 1) {
						assert.equal(init?.signal, undefined, "initial POST remains un-aborted for StrictMode handoff");
						queueMicrotask(() => firstPostDone.resolve());
						return new Response("busy", { status: 409 });
					}
					return Response.json({ ok: true });
				}
				if (String(url).startsWith("/api/jobs")) {
					polls++;
					return Response.json({ turnInFlight: false });
				}
				throw new Error(`unexpected fetch: ${url}`);
			},
		});

		const startedAt = Date.now();
		const sending = model.send({ type: "text", text: "cancel me" }, () => { accepted++; }, undefined, undefined, undefined, { opening: false });
		await firstPostDone.promise;
		await new Promise((r) => setTimeout(r, 5));
		model.stop();
		const result = await sending;
		const elapsed = Date.now() - startedAt;

		assert.equal(result, false);
		assert.ok(elapsed < 1000, `stop() must cancel 5000ms retry delay immediately, took ${elapsed}ms`);
		assert.equal(posts, 1, "no zombie re-POST after stop()");
		assert.equal(polls, 0, "no /api/jobs poll after stop()");
		assert.equal(accepted, 0);
		assert.equal(model.status, "ready");
		assert.equal(model.getState().error, null);
	});

	it("stop() while /api/jobs poll is in flight prevents zombie re-POST when poll resolves", async () => {
		let posts = 0;
		const jobsPoll = deferred<Response>();
		const pollStarted = deferred<void>();
		let pollSignal: AbortSignal | undefined;

		const model = new SessionModel({
			chatId: "chat_fe2_poll",
			initialMessages: [],
			pollMs: 1,
			waitMaxMs: 30_000,
			fetch: async (url, init) => {
				if (String(url) === "/api/chat") {
					posts++;
					return new Response("busy", { status: 409 });
				}
				if (String(url).startsWith("/api/jobs")) {
					pollSignal = init?.signal ?? undefined;
					pollStarted.resolve();
					return jobsPoll.promise;
				}
				throw new Error(`unexpected fetch: ${url}`);
			},
		});

		const sending = model.send({ type: "text", text: "cancel during poll" }, undefined, undefined, undefined, undefined, { opening: false });
		await pollStarted.promise;
		model.stop();
		assert.equal(pollSignal?.aborted, true, "/api/jobs poll receives abort signal");
		jobsPoll.resolve(Response.json({ turnInFlight: false }));
		assert.equal(await sending, false);
		assert.equal(posts, 1, "zero zombie re-POST after /api/jobs resolves post-stop");
	});
});

// ─── FE-3: useDictation sticky appendFailureRef ─────────────────────────────

describe("FE-3: useDictation appendFailureRef never permanently locks out idle finish()", () => {
	class MockSocket extends EventTarget {
		static CONNECTING = 0;
		static OPEN = 1;
		static all: MockSocket[] = [];
		readyState = MockSocket.CONNECTING;
		constructor(readonly url: string, readonly protocols: string[]) {
			super();
			MockSocket.all.push(this);
		}
		send() {}
		close() { this.readyState = 3; }
		open() { this.readyState = MockSocket.OPEN; this.dispatchEvent(new Event("open")); }
		end() { this.close(); this.dispatchEvent(Object.assign(new Event("close"), { code: 1000 })); }
		final(text: string) {
			this.dispatchEvent(Object.assign(new Event("message"), {
				data: JSON.stringify({ type: "Results", is_final: true, channel: { alternatives: [{ transcript: text }] } }),
			}));
		}
	}
	class MockAudioGraph {
		state = "running";
		destination = {};
		audioWorklet = { addModule: async () => {} };
		createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
	}
	class MockWorklet { port = {}; connect() {} disconnect() {} }

	async function mountDictationFixture() {
		const dom = parseHTML("<html><body><div id='root'></div></body></html>");
		MockSocket.all = [];
		const previous = new Map<string, PropertyDescriptor | undefined>();
		for (const [k, v] of Object.entries({
			window: dom.window,
			document: dom.document,
			CustomEvent: dom.window.CustomEvent,
			WebSocket: MockSocket,
			AudioContext: MockAudioGraph,
			AudioWorkletNode: MockWorklet,
			navigator: {
				userAgent: "",
				platform: "",
				mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) },
			},
			fetch: async (url: string) => {
				if (url === "/api/stt/token") return Response.json({ token: "test-token" });
				return Response.json({ settings: { version: 1, dictation: { language: "en" } }, dictationEngine: "deepgram" });
			},
			IS_REACT_ACT_ENVIRONMENT: true,
		})) {
			previous.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
			Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
		}

		let primary!: Dictation;
		let claimed = true;
		let pluginAppendImpl: (text: string) => void | Promise<void> = async () => {
			throw new Error("Plugin lease revoked");
		};
		const stablePluginAppend = (text: string) => pluginAppendImpl(text);
		function Harness() {
			primary = useDictation({ append() {} });
			usePluginQuestionDictationTarget(stablePluginAppend, claimed);
			return <div />;
		}

		const root = createRoot(dom.document.querySelector("#root")!);
		const render = async () => {
			await act(async () => { root.render(<Harness />); });
		};
		await render();
		await act(async () => { notifySettingsSaved("dictation"); });

		return {
			get primary() { return primary; },
			setClaimed(v: boolean) { claimed = v; },
			setPluginAppend(fn: (text: string) => void | Promise<void>) { pluginAppendImpl = fn; },
			render,
			async close() {
				await act(async () => { root.unmount(); });
				for (const [k, d] of previous) {
					if (d) Object.defineProperty(globalThis, k, d);
					else Reflect.deleteProperty(globalThis, k);
				}
			},
		};
	}

	it("consumes appendFailureRef on first idle finish() and clears on clearError() so subsequent sends never lock out", async () => {
		const f = await mountDictationFixture();
		try {
			await act(async () => { f.primary.toggle(); });
			const socket = MockSocket.all[0];
			assert.ok(socket, `socket should open; phase=${f.primary.phase} error=${f.primary.error}`);
			await act(async () => { socket.open(); socket.final("spoken"); socket.end(); });
			assert.equal(f.primary.phase, "idle");
			assert.equal(f.primary.error, "Plugin lease revoked");

			// First idle finish reports the undelivered failure once and clears it.
			await assert.rejects(finishDictation(), /Plugin lease revoked/);
			// Subsequent finish() calls MUST resolve — never permanently locked out.
			await assert.doesNotReject(finishDictation());

			// Trigger again, then verify clearError() immediately clears appendFailureRef before any finish().
			await act(async () => { f.primary.toggle(); });
			const socket2 = MockSocket.all[1]!;
			await act(async () => { socket2.open(); socket2.final("again"); socket2.end(); });
			await act(async () => { f.primary.clearError(); });
			await assert.doesNotReject(finishDictation());
		} finally {
			await f.close();
		}
	});

	it("unmounting/changing the plugin question destination immediately invalidates historical appendFailureRef", async () => {
		const f = await mountDictationFixture();
		try {
			await act(async () => { f.primary.toggle(); });
			const socket = MockSocket.all[0];
			assert.ok(socket, `socket should open; phase=${f.primary.phase} error=${f.primary.error}`);
			await act(async () => { socket.open(); socket.final("spoken"); socket.end(); });
			assert.equal(f.primary.phase, "idle");

			// Destination unmounts (question dismissed or moved to composer).
			f.setClaimed(false);
			await f.render();
			// Very first finishDictation() must succeed immediately with zero rejection!
			await assert.doesNotReject(finishDictation());
		} finally {
			await f.close();
		}
	});
});

// ─── FE-4 & FE-9: confirmAbort order, error-state dismiss & rollback ────────

describe("FE-4 & FE-9: dismissQuestion / dismissProblem recovery, confirmAbort order, and failure rollback", () => {
	it("FE-4: SessionModel allows dismissQuestion and dismissProblem from status='error' when reconciliation='ready'", async () => {
		const dismissPosts: unknown[] = [];
		const qModel = new SessionModel({
			chatId: "chat_fe4_q",
			initialMessages: [nativeQuizMessage],
			fetch: async (url, init) => {
				if (String(url) === "/api/chat") throw new Error("network down");
				if (String(url).endsWith("/dismiss")) {
					dismissPosts.push(JSON.parse(String(init?.body)));
					return Response.json({ ok: true });
				}
				return Response.json({ messages: [nativeQuizMessage], turnInFlight: false });
			},
		});

		await qModel.send({ type: "answer", toolCallId: "quiz-1", answer: dismissedAnswer("quiz", "What is 2+2?") });
		assert.equal(qModel.status, "error");
		assert.equal(qModel.readyRef, false);

		await qModel.dismissQuestion("quiz-1", dismissedAnswer("quiz", "What is 2+2?"));
		assert.equal(dismissPosts.length, 1, "dismissQuestion must not silently no-op from error state");
		assert.equal(qModel.status, "ready");
		assert.equal(qModel.getState().error, null);

		const pModel = new SessionModel({
			chatId: "chat_fe4_p",
			initialMessages: practiceProblemMessages,
			fetch: async (url, init) => {
				if (String(url) === "/api/chat") throw new Error("network down");
				if (String(url).endsWith("/dismiss")) {
					dismissPosts.push(JSON.parse(String(init?.body)));
					return Response.json({ ok: true });
				}
				return Response.json({ messages: practiceProblemMessages, turnInFlight: false });
			},
		});
		await pModel.send({ type: "thinking", problemCallId: "prob-1", text: "my work" });
		assert.equal(pModel.status, "error");
		await pModel.dismissProblem("prob-1");
		assert.equal(dismissPosts.length, 2, "dismissProblem must not silently no-op from error state");
		assert.equal(pModel.status, "ready");
		assert.equal(pModel.getState().error, null);
	});

	it("FE-4: Chat confirmAbort() during an active streaming practice turn aborts/stops BEFORE posting /dismiss", async () => {
		const wire = controlledStream();
		const requestOrder: string[] = [];
		const h = await mountChatHarness(
			<Chat
				chatId="one"
				title="Practice"
				kind="practice"
				initialMessages={practiceProblemMessages}
				initiallyInFlight={true}
			/>,
			{
				pathname: "/chat/one",
				fetch: async (input, init) => {
					const url = String(input);
					if (url === "/api/chats/one/stream") return wire.response;
					if (url === "/api/activity/abort") {
						requestOrder.push("abort");
						return Response.json({ ok: true });
					}
					if (url === "/api/chats/one/dismiss") {
						requestOrder.push("dismiss");
						assert.deepEqual(JSON.parse(String(init?.body)), { input: { type: "dismiss-problem", problemCallId: "prob-1" } });
						return Response.json({ ok: true, parked: true }, { status: 202 });
					}
					if (url === "/api/chats/one?view=stats") return Response.json({ turns: [] });
					if (url === "/api/chats/one") return Response.json({ messages: practiceProblemMessages, turnInFlight: true });
					if (url === "/api/chats/one/side-chats") return Response.json({ threads: [], answering: {} });
					if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: true });
					if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
					if (url === "/api/settings") return Response.json({ settings: { version: 1 } });
					return Response.json({});
				},
			},
		);

		try {
			// Push a streaming frame so localStream === true and status === "streaming".
			await act(async () => {
				wire.emit({ type: "message_start", message: { role: "assistant", content: [{ type: "text", text: "Let me check..." }] } });
			});
			// Trigger Esc abort dialog for active practice problem while streaming.
			await act(async () => {
				window.dispatchEvent(new h.dom.window.CustomEvent("lh:kbd-abort-turn"));
			});
			const confirmBtn = Array.from(h.document.querySelectorAll("button")).find((b) =>
				/discard|dismiss|stop|yes/i.test(b.textContent ?? "") && b.getAttribute("data-testid") !== "abort-cancel",
			);
			// Find the dialog's primary destructive/confirm button (AlertDialogAction).
			const dialogButtons = Array.from(h.document.querySelectorAll('[role="alertdialog"] button, [data-slot="alert-dialog-action"]'));
			const action = dialogButtons.at(-1) ?? confirmBtn;
			assert.ok(action, "abort confirmation dialog button rendered");
			await act(async () => {
				action.dispatchEvent(new h.dom.window.Event("click", { bubbles: true }));
			});
			assert.deepEqual(requestOrder, ["abort", "dismiss"], "abortInFlightTurn()/stop() must run before dismissProblem() so POST /dismiss is actually sent");
		} finally {
			wire.close();
			await h.close();
		}
	});

	it("FE-9: failed dismissQuestion() and dismissProblem() remove optimistic tail entries and reconcile via readRecord()", async () => {
		let qReads = 0;
		const qModel = new SessionModel({
			chatId: "chat_fe9_q",
			initialMessages: [nativeQuizMessage],
			fetch: async (url) => {
				if (String(url).endsWith("/dismiss")) return new Response("Server error", { status: 500 });
				qReads++;
				return Response.json({ messages: [nativeQuizMessage], turnInFlight: false });
			},
		});
		await qModel.dismissQuestion("quiz-1", dismissedAnswer("quiz", "What is 2+2?"));
		assert.equal(qModel.getState().error?.message, "The dismissal failed (500).");
		assert.ok(pendingQuestionOf(qModel.getState().nativeMessages), "question remains pending after failed dismiss");
		assert.equal(qModel.getState().nativeMessages.some((m) => m.role === "toolResult"), false, "optimistic toolResult removed from tail");
		assert.equal(qReads, 1, "reconciled via readRecord() on failure");

		let pReads = 0;
		const pModel = new SessionModel({
			chatId: "chat_fe9_p",
			initialMessages: practiceProblemMessages,
			fetch: async (url) => {
				if (String(url).endsWith("/dismiss")) throw new TypeError("offline");
				pReads++;
				return Response.json({ messages: practiceProblemMessages, turnInFlight: false });
			},
		});
		await pModel.dismissProblem("prob-1");
		assert.equal(pModel.getState().error?.message, "offline");
		assert.ok(activeProblemOf(pModel.getState().nativeMessages), "problem remains active after failed dismiss");
		assert.equal(pModel.getState().nativeMessages.some((m) => m.role === "custom"), false, "optimistic problem-dismissed marker removed");
		assert.equal(pReads, 1, "reconciled via readRecord() on failure");
	});
});

// ─── FE-5: SessionModel.dismissPluginQuestion() fencing & 400/202 reattach ──

describe("FE-5: dismissPluginQuestion() ownership fencing and live-turn reattach on 400/202", () => {
	it("superseded dismissPluginQuestion() cannot clobber a newer live stream's status, tail, or error", async () => {
		const dismissResponse = deferred<Response>();
		const wire = controlledStream();
		const messages = pluginQuestionMessages();
		let dismissSignal: AbortSignal | undefined;

		const model = new SessionModel({
			chatId: "chat_fe5_fence",
			initialMessages: messages,
			fetch: async (url, init) => {
				if (String(url).endsWith("/dismiss")) {
					dismissSignal = init?.signal ?? undefined;
					return dismissResponse.promise;
				}
				if (String(url).endsWith("/stream")) return wire.response;
				return Response.json({ messages, pluginQuestionAvailability: { questionId: "q1", status: "available" } });
			},
		});
		await model.reconcile();

		const oldDismiss = model.dismissPluginQuestion(pluginSnapshot.occurrence, "q1");
		assert.equal(model.status, "submitted");

		// Supersede with a live reattach stream.
		const live = model.resumeStream(false);
		assert.equal(dismissSignal?.aborted, true, "superseded dismissal AbortController was aborted");
		wire.emit({ type: "message_start", message: { role: "assistant", content: [{ type: "text", text: "live chunk" }] } });
		await new Promise((r) => setTimeout(r, 10));
		assert.equal(model.status, "streaming");

		// Delayed old dismissal resolves 200 — must NOT reconcile/wipe tail or flip status to ready!
		dismissResponse.resolve(Response.json({ ok: true }));
		await oldDismiss;
		assert.equal(model.status, "streaming", "superseded dismissal finally must not overwrite live stream status");
		assert.equal(model.getState().error, null);
		assert.ok(model.getState().nativeMessages.some((m) => m.id.startsWith("c_")), "live stream tail intact");

		wire.emit("[DONE]");
		wire.close();
		await live;
		assert.equal(model.status, "ready");
	});

	for (const statusCode of [400, 202] as const) {
		it(`HTTP ${statusCode} with committed answer + turnInFlight=true reattaches via resumeStream(false) instead of stranding`, async () => {
			const pending = pluginQuestionMessages();
			const answered: LhMessage[] = [
				...pending,
				{
					id: "tr_1",
					role: "toolResult",
					toolCallId: pluginSnapshot.occurrence.toolCallId,
					toolName: pluginSnapshot.occurrence.toolName,
					lhQuestionOccurrence: pluginSnapshot.occurrence,
					content: [{ type: "text", text: "Graded answer" }],
					details: {
						kind: "plugin-question",
						questionId: pluginSnapshot.questionId,
						pluginId: pluginSnapshot.pluginId,
						typeId: pluginSnapshot.typeId,
						contractVersion: pluginSnapshot.contractVersion,
						answer: "return 42;",
						answeredAt: "2026-12-25T12:00:00Z",
						grading: { result: { passed: true } },
					},
					isError: false,
					timestamp: 2,
				} as unknown as LhMessage,
			];
			const settled: LhMessage[] = [
				...answered,
				{ id: "a2", role: "assistant", content: [{ type: "text", text: "Teacher reply!" }], stopReason: "stop", timestamp: 3 } as unknown as LhMessage,
			];
			let streamAttached = 0;
			let recordCalls = 0;

			const model = new SessionModel({
				chatId: `chat_fe5_${statusCode}`,
				initialMessages: pending,
				fetch: async (url) => {
					if (String(url).endsWith("/dismiss")) {
						return Response.json(statusCode === 202 ? { ok: true, parked: true } : { error: "Already answered" }, { status: statusCode });
					}
					if (String(url).endsWith("/stream")) {
						streamAttached++;
						return new Response(
							sse(
								{ type: "message_start", message: { role: "assistant", content: [{ type: "text", text: "Teacher reply!" }] } },
								{ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Teacher reply!" }], stopReason: "stop" } },
								"[DONE]",
							),
						);
					}
					recordCalls++;
					if (recordCalls === 1) return Response.json({ messages: pending, pluginQuestionAvailability: { questionId: "q1", status: "available" } });
					if (recordCalls === 2) return Response.json({ messages: answered, turnInFlight: true });
					return Response.json({ messages: settled, turnInFlight: false });
				},
			});
			await model.reconcile();
			await model.dismissPluginQuestion(pluginSnapshot.occurrence, "q1");

			assert.equal(streamAttached, 1, `HTTP ${statusCode} with turnInFlight=true must reattach stream`);
			assert.equal(model.status, "ready");
			assert.equal(model.getState().error, null);
			assert.equal(pendingPluginQuestionOf(model.getState().canonicalMessages), undefined, "no longer stranded on stale question dock");
			assert.equal(model.getState().canonicalMessages.at(-1)?.id, "a2");
		});
	}
});

// ─── FE-6: Chat post-error readRecord vs turn-settled SSE race ──────────────

describe("FE-6: post-error readRecord({ adoption: 'none' }) vs turn-settled never strands turnInFlight=true", () => {
	it("pre-settle probe resolving after turn-settled SSE cannot strand turnInFlight=true", async () => {
		const source = fakeNotifySource();
		const wire = controlledStream();
		const probeGate = deferred<void>();
		const syncGate = deferred<void>();
		const probeStarted = deferred<void>();
		const syncStarted = deferred<void>();
		let streamBroken = false;
		let postErrorGets = 0;

		const settledMessages: LhMessage[] = [
			newUserMessage("hello"),
			{
				id: "a_done",
				role: "assistant",
				api: "openai-completions",
				provider: "fixture",
				model: "fixture",
				content: [{ type: "text", text: "Completed reply." }],
				stopReason: "stop",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				timestamp: 2,
			} as unknown as LhMessage,
		];

		const h = await mountChatHarness(
			<Chat chatId="one" title="Test" initialMessages={[newUserMessage("hello")]} initiallyInFlight={true} />,
			{
				pathname: "/chat/one",
				events: source,
				fetch: async (input) => {
					const url = String(input);
					if (url === "/api/chats/one/stream") {
						if (!streamBroken) return wire.response;
						return new Response("stream broken", { status: 503 });
					}
					if (url === "/api/chats/one") {
						if (!streamBroken) return Response.json({ messages: [newUserMessage("hello")], turnInFlight: true });
						postErrorGets++;
						if (postErrorGets === 1) {
							// Replay recovery read fails so resumeStream enters status="error".
							return new Response("offline", { status: 503 });
						}
						if (postErrorGets === 2) {
							// Post-error readRecord({ adoption: "none" }) probe.
							probeStarted.resolve();
							await probeGate.promise;
							return Response.json({ messages: [newUserMessage("hello")], turnInFlight: true });
						}
						// syncFromServer() after turn-settled SSE.
						syncStarted.resolve();
						await syncGate.promise;
						return Response.json({ messages: settledMessages, turnInFlight: false });
					}
					if (url === "/api/chats/one?view=stats") return Response.json({ turns: [] });
					if (url === "/api/chats/one/side-chats") return Response.json({ threads: [], answering: {} });
					if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: false });
					if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
					if (url === "/api/settings") return Response.json({ settings: { version: 1 } });
					return Response.json({});
				},
			},
		);

		try {
			// Enter streaming cleanly so mount-time effects settle first and turnInFlight clears.
			await act(async () => {
				wire.emit({ type: "message_start", message: { role: "assistant", content: [{ type: "text", text: "partial" }] } });
			});
			// Now drop the stream -> recovery fails -> status transitions to "error" -> fires post-error probe!
			streamBroken = true;
			await act(async () => {
				wire.close();
			});
			await probeStarted.promise;

			// turn-settled SSE arrives BEFORE probe resolves, kicking off syncFromServer().
			await act(async () => {
				source.push("turn-settled", { chatId: "one" });
			});
			await syncStarted.promise;

			// Pre-settle probe (turnInFlight: true) resolves BEFORE syncFromServer() (turnInFlight: false)!
			await act(async () => { probeGate.resolve(); });
			// Then syncFromServer() resolves with settled truth!
			await act(async () => { syncGate.resolve(); });

			// Working note ("Thinking") must NOT be stranded!
			assert.equal(h.document.body.textContent?.includes("Thinking"), false, "turnInFlight must not be stranded true after turn-settled");
			assert.ok(h.document.body.textContent?.includes("Completed reply."), "settled reply adopted");
		} finally {
			await h.close();
		}
	});

	it("R3: syncFromServer() resolving with turnInFlight=true while a local stream is active never strands turnInFlight=true", async () => {
		const source = fakeNotifySource();
		const wire = controlledStream();
		const syncRecordGate = deferred<void>();
		const syncRecordStarted = deferred<void>();
		let recordCalls = 0;
		const settledMessages: LhMessage[] = [
			newUserMessage("hello"),
			{
				id: "a_r3_done",
				role: "assistant",
				api: "openai-completions",
				provider: "fixture",
				model: "fixture",
				content: [{ type: "text", text: "Done." }],
				stopReason: "stop",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				timestamp: 2,
			} as unknown as LhMessage,
		];

		const h = await mountChatHarness(
			<Chat chatId="r3" title="R3" initialMessages={[newUserMessage("hello")]} />,
			{
				pathname: "/chat/r3",
				events: source,
				fetch: async (input) => {
					const url = String(input);
					if (url === "/api/chats/r3/stream") return wire.response;
					if (url === "/api/chats/r3") {
						recordCalls++;
						if (recordCalls === 1) {
							syncRecordStarted.resolve();
							await syncRecordGate.promise;
							return Response.json({ messages: [newUserMessage("hello")], turnInFlight: true });
						}
						return Response.json({ messages: settledMessages, turnInFlight: false });
					}
					if (url === "/api/chats/r3?view=stats") return Response.json({ turns: [] });
					if (url === "/api/chats/r3/side-chats") return Response.json({ threads: [], answering: {} });
					if (url === "/api/jobs?chatId=r3") return Response.json({ jobs: [], turnInFlight: false });
					if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
					if (url === "/api/settings") return Response.json({ settings: { version: 1 } });
					return Response.json({});
				},
			},
		);

		try {
			// 1. Kick off syncFromServer() via SSE while idle (GET /api/chats/r3 stays pending).
			await act(async () => {
				source.push("turn-settled", { chatId: "r3" });
			});
			await syncRecordStarted.promise;

			// 2. While syncFromServer() is in flight, a local stream attaches and streams chunks.
			await act(async () => {
				source.push("turn-started", { chatId: "r3" });
			});
			await act(async () => {
				wire.emit({ type: "message_start", message: { role: "assistant", content: [{ type: "text", text: "Done." }] } });
			});

			// 3. Earlier syncFromServer() resolves with turnInFlight: true while localStreamRef.current === true.
			await act(async () => {
				syncRecordGate.resolve();
			});

			// 4. Local stream finishes cleanly; turnInFlight must NOT be stranded true.
			await act(async () => {
				wire.emit(
					{ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Done." }], stopReason: "stop" } },
					"[DONE]",
				);
				wire.close();
			});

			assert.equal(h.document.body.textContent?.includes("Thinking"), false, "R3: turnInFlight must not be stranded true after local stream settles");
			assert.ok(h.document.body.textContent?.includes("Done."), "settled reply rendered");
		} finally {
			try { wire.close(); } catch { /* already closed */ }
			await h.close();
		}
	});
});

// ─── FE-7: ActivitySection retryable failed abort + startedAt keying ────────

describe("FE-7: ActivitySection keeps failed aborts retryable and isolates deterministic IDs by startedAt", () => {
	const NOW = Date.parse("2026-12-25T12:00:00Z");

	it("failed abort stays enabled for retry, and a new extraction run with the same id is never poisoned", async () => {
		const dom = parseHTML("<html><body><div id='root'></div></body></html>");
		const calls: unknown[] = [];
		let attempt = 0;
		const globals = {
			window: dom.window,
			self: dom.window,
			document: dom.document,
			HTMLElement: dom.window.HTMLElement,
			Element: dom.window.Element,
			Node: dom.window.Node,
			MutationObserver: dom.window.MutationObserver,
			IS_REACT_ACT_ENVIRONMENT: true,
			fetch: async (url: RequestInfo | URL, init?: RequestInit) => {
				assert.equal(url, "/api/activity/abort");
				calls.push(JSON.parse(String(init?.body)));
				attempt++;
				if (attempt === 1) return new Response("fail", { status: 500 });
				return Response.json({ ok: true });
			},
		};
		const saved = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
		for (const [k, v] of Object.entries(globals)) Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
		const root = createRoot(dom.document.querySelector("#root")!);

		const run1: ActivityFeed = {
			jobs: [],
			extractions: [{ id: "chat_same", chatId: "chat_same", title: "Notes", phase: "extracting", startedAt: NOW }],
		};
		const run2: ActivityFeed = {
			jobs: [],
			extractions: [{ id: "chat_same", chatId: "chat_same", title: "Notes", phase: "extracting", startedAt: NOW + 5_000 }],
		};

		try {
			await act(async () => { root.render(<ActivitySection feed={run1} />); });
			const face = dom.document.querySelector("button[aria-expanded]")!;
			await act(async () => { face.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });

			const stopBtn = () => dom.document.querySelector<HTMLButtonElement>("[data-testid='activity-abort']")!;
			// Attempt 1 fails (500) -> state becomes "failed", button MUST remain enabled so learner can retry!
			await act(async () => { stopBtn().dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
			assert.equal(calls.length, 1);
			assert.equal(stopBtn().disabled, false, "failed abort button must stay enabled for retry");
			assert.match(dom.document.querySelector("[data-testid='activity-blob-detail']")!.textContent!, /Abort failed — try again/);

			// Attempt 2 retries and succeeds (200) -> pending "Stopping…".
			await act(async () => { stopBtn().dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
			assert.equal(calls.length, 2, "retry click fired a second POST /api/activity/abort");
			assert.equal(stopBtn().disabled, true, "pending abort disables duplicate clicks");
			assert.match(dom.document.querySelector("[data-testid='activity-blob-detail']")!.textContent!, /Stopping…/);

			// A later run for the SAME deterministic chatId (newer startedAt) must start clean, NOT poisoned in "Stopping…"!
			await act(async () => { root.render(<ActivitySection feed={run2} />); });
			assert.equal(stopBtn().disabled, false, "new extraction run with same id must not inherit old Stopping state");
			assert.doesNotMatch(dom.document.querySelector("[data-testid='activity-blob-detail']")!.textContent!, /Stopping…/);

			// Even if the row vanishes and reappears with the exact same startedAt, pruning cleared the old entry!
			await act(async () => { root.render(<ActivitySection feed={{ jobs: [], extractions: [] }} />); });
			await act(async () => { root.render(<ActivitySection feed={run1} />); });
			assert.equal(stopBtn().disabled, false, "pruned vanished row does not poison reappearing row");
		} finally {
			await act(async () => { root.unmount(); });
			for (const [k, d] of saved) {
				if (d) Object.defineProperty(globalThis, k, d);
				else Reflect.deleteProperty(globalThis, k);
			}
		}
	});
});

// ─── FE-11: GraphView.readPipelineStatus & Chat.fetchJobs fencing ───────────

describe("FE-11: GraphView.readPipelineStatus and Chat.fetchJobs fence out-of-order responses", () => {
	it("nextGraphStatusState enforces monotonic graphRevision and detects disappeared runs", () => {
		const s0 = { rowIds: new Set<string>(), lastRevision: null as number | null };
		const r1 = nextGraphStatusState(s0, {
			runs: [{ id: "run-1", chatId: "c1", title: "Session 1", phase: "extracting", startedAt: 1 }],
			graphRevision: 10,
		});
		assert.equal(r1.stale, false);
		assert.equal(r1.shouldRefresh, false);
		assert.equal(r1.next.lastRevision, 10);

		// Regressive revision (9 < 10) must be rejected as stale!
		const regressive = nextGraphStatusState(r1.next, { runs: [], graphRevision: 9 });
		assert.equal(regressive.stale, true);
		assert.equal(regressive.shouldRefresh, false);
		assert.equal(regressive.next.lastRevision, 10);
		assert.deepEqual([...regressive.next.rowIds], ["run-1"]);

		// Advancing revision (11 > 10) with run disappearing triggers refresh.
		const r2 = nextGraphStatusState(r1.next, { runs: [], graphRevision: 11 });
		assert.equal(r2.stale, false);
		assert.equal(r2.shouldRefresh, true);
		assert.equal(r2.next.lastRevision, 11);
	});

	it("GraphView.readPipelineStatus aborts superseded fetches and ignores late stale 'running' responses", async () => {
		const dom = parseHTML("<html><body><div id='root'></div></body></html>");
		const source = fakeNotifySource();
		const status1 = deferred<Response>();
		const status2 = deferred<Response>();
		const signals: Array<AbortSignal | undefined> = [];
		let statusCalls = 0;

		const emptySnapshot = {
			nodes: [], propositions: [], edges: [], logicalEdges: [], impLinks: [], chains: [],
			sessions: {}, fileSources: {}, nodeSessions: {}, clusters: [],
		};
		const globals = {
			window: dom.window,
			document: dom.document,
			HTMLElement: dom.window.HTMLElement,
			Element: dom.window.Element,
			Node: dom.window.Node,
			IS_REACT_ACT_ENVIRONMENT: true,
			fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				if (url === "/api/graph/status") {
					signals.push(init?.signal ?? undefined);
					return ++statusCalls === 1 ? status1.promise : status2.promise;
				}
				if (url === "/api/graph") return Response.json(emptySnapshot);
				if (url === "/api/graph/render-settings") return Response.json({});
				if (url === "/api/graph/costs") return Response.json(null);
				if (url === "/api/graph/sources") return new Response(null, { status: 503 });
				throw new Error(`Unexpected fetch: ${url}`);
			},
		};
		const saved = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
		for (const [k, v] of Object.entries(globals)) Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
		const root = createRoot(dom.document.getElementById("root")!);

		try {
			await act(async () => {
				root.render(
					<InteractionLayersProvider>
						<ServerEventsProvider connect={() => source}>
							<GraphView />
						</ServerEventsProvider>
					</InteractionLayersProvider>,
				);
			});
			assert.equal(statusCalls, 1);

			// Resync fires Request #2 while Request #1 is still pending.
			await act(async () => { source.open(); });
			assert.equal(statusCalls, 2);
			assert.equal(signals[0]?.aborted, true, "superseded /api/graph/status request was aborted");

			// Request #2 resolves first with empty runs (extraction finished).
			await act(async () => { status2.resolve(Response.json({ runs: [], graphRevision: 5 })); });
			// Request #1 resolves late with stale running extraction pill.
			await act(async () => {
				status1.resolve(Response.json({
					runs: [{ id: "stale-run", chatId: "c1", title: "Stale Session", phase: "extracting", startedAt: 1 }],
					graphRevision: 4,
				}));
			});

			assert.equal(dom.document.body.textContent?.includes("Stale Session"), false, "stale out-of-order /api/graph/status must not resurrect finished spinner");
		} finally {
			await act(async () => { root.unmount(); });
			for (const [k, d] of saved) {
				if (d) Object.defineProperty(globalThis, k, d);
				else Reflect.deleteProperty(globalThis, k);
			}
		}
	});

	it("Chat.fetchJobs aborts superseded requests and ignores late out-of-order 'running' job responses", async () => {
		const source = fakeNotifySource();
		const jobs1 = deferred<Response>();
		const jobs2 = deferred<Response>();
		const jobSignals: Array<AbortSignal | undefined> = [];
		let jobCalls = 0;

		const dispatchMessage: LhMessage = {
			id: "a_disp",
			role: "assistant",
			api: "openai-completions",
			provider: "fixture",
			model: "fixture",
			timestamp: 1,
			stopReason: "toolUse",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			content: [{ type: "toolCall", id: "tc-1", name: "research", arguments: { prompt: "look up X" } }],
		} as unknown as LhMessage;
		const dispatchResult: LhMessage = {
			id: "tr_disp",
			role: "toolResult",
			toolCallId: "tc-1",
			toolName: "research",
			content: [{ type: "text", text: "Dispatched (job job-1)" }],
			details: { jobId: "job-1", kind: "research" },
			isError: false,
			timestamp: 2,
		} as unknown as LhMessage;

		const h = await mountChatHarness(
			<Chat chatId="one" title="Jobs" initialMessages={[dispatchMessage, dispatchResult]} />,
			{
				pathname: "/chat/one",
				events: source,
				fetch: async (input, init) => {
					const url = String(input);
					if (url === "/api/jobs?chatId=one") {
						jobSignals.push(init?.signal ?? undefined);
						return ++jobCalls === 1 ? jobs1.promise : jobs2.promise;
					}
					if (url === "/api/chats/one?view=stats") return Response.json({ turns: [] });
					if (url === "/api/chats/one") return Response.json({ messages: [dispatchMessage, dispatchResult], turnInFlight: false });
					if (url === "/api/chats/one/side-chats") return Response.json({ threads: [], answering: {} });
					if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
					if (url === "/api/settings") return Response.json({ settings: { version: 1 } });
					return Response.json({});
				},
			},
		);

		try {
			assert.equal(jobCalls, 1);
			// Resync fires a newer fetchJobs() while the initial one is pending.
			await act(async () => { source.open(); });
			assert.equal(jobCalls, 2);
			assert.equal(jobSignals[0]?.aborted, true, "superseded /api/jobs request was aborted");

			// Newer response resolves with job "done".
			await act(async () => {
				jobs2.resolve(Response.json({
					jobs: [{ id: "job-1", toolCallId: "tc-1", kind: "research", status: "done", activity: "Finished research", createdAt: "2026-01-01T00:00:00Z" }],
					turnInFlight: false,
				}));
			});
			// Older response resolves late with job still "running".
			await act(async () => {
				jobs1.resolve(Response.json({
					jobs: [{ id: "job-1", toolCallId: "tc-1", kind: "research", status: "running", activity: "STALE_SPINNER_ACTIVITY", createdAt: "2026-01-01T00:00:00Z" }],
					turnInFlight: false,
				}));
			});

			assert.equal(h.document.body.textContent?.includes("STALE_SPINNER_ACTIVITY"), false, "stale /api/jobs response must not resurrect running spinner");
		} finally {
			await h.close();
		}
	});
});

// ─── FE-12: SessionModel.send() explicit opening?: boolean option ───────────

describe("FE-12: SessionModel.send() uses explicit opening flag instead of inferring from onAccepted", () => {
	it("stopped ordinary text send with onAccepted + { opening: false } is NOT misclassified as detachedOpening", async () => {
		const post = deferred<Response>();
		let accepted = 0;
		const model = new SessionModel({
			chatId: "chat_fe12_ordinary",
			initialMessages: [newUserMessage("earlier")],
			fetch: async () => post.promise,
		});

		const sending = model.send(
			{ type: "text", text: "mid-session message" },
			() => { accepted++; },
			undefined,
			undefined,
			undefined,
			{ opening: false },
		);
		model.stop();
		post.resolve(new Response(JSON.stringify({ code: "models_not_configured", missing: ["strong"] }), { status: 503 }));
		assert.equal(await sending, false);
		assert.equal(accepted, 0);
		assert.equal(model.status, "ready", "stopped mid-session send must NOT flip stopped session into error/setup recovery");
		assert.equal(model.getState().error, null);
	});

	it("stopped opening send with { opening: true } still removes its failed optimistic bubble and surfaces error", async () => {
		const post = deferred<Response>();
		const envelope = JSON.stringify({ code: "models_not_configured", missing: ["strong"] });
		const model = new SessionModel({
			chatId: "chat_fe12_opening",
			initialMessages: [],
			fetch: async () => post.promise,
		});

		const sending = model.send(
			{ type: "text", text: "first prompt" },
			undefined,
			undefined,
			undefined,
			undefined,
			{ opening: true },
		);
		model.stop();
		post.resolve(new Response(envelope, { status: 503 }));
		assert.equal(await sending, false);
		assert.equal(model.status, "error");
		assert.equal(model.getState().error?.message, envelope);
		assert.equal(model.getState().nativeMessages.length, 0);
	});
});
