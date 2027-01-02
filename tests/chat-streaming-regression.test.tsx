import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";
import type { LhMessage } from "../src/core/native-messages.ts";

// Install browser globals BEFORE importing any UI modules: dock-height.ts binds
// useIsoLayoutEffect from `typeof window === "undefined"` at module load time.
const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
Object.defineProperty(dom.document, "compatMode", { value: "CSS1Compat" });

let bcrCalls = 0;
let dockBcrCalls = 0;
let offsetWidthCalls = 0;
let columnOffsetWidthCalls = 0;
let countingLayout = false;
let countColumnOffsetWidth = false;
let bcrOverride: ((el: HTMLElement) => { width: number; height: number; top: number; left: number; right: number; bottom: number; x: number; y: number; toJSON(): void } | null) | null = null;

function isInDock(el: Element | null): boolean {
	try {
		return Boolean(el?.closest?.(".lh-chat-dock-overlay, [data-attachment-composer], [data-dock-viewport]"));
	} catch {
		return false;
	}
}

class TestResizeObserver {
	static instances: TestResizeObserver[] = [];
	elements = new Set<Element>();
	disconnected = false;
	constructor(readonly callback: ResizeObserverCallback) {
		TestResizeObserver.instances.push(this);
	}
	observe(el: Element) { this.elements.add(el); }
	unobserve(el: Element) { this.elements.delete(el); }
	disconnect() {
		this.disconnected = true;
		this.elements.clear();
	}
	fire() {
		if (!this.disconnected) this.callback([{ contentRect: { width: 800, height: 100 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
	}
}

const origGetComputedStyle = (el: Element) => {
	const h = el as HTMLElement;
	const style = h?.style;
	return {
		paddingLeft: "16px",
		paddingRight: "16px",
		paddingTop: h?.hasAttribute?.("data-dock-scroll-area") ? "12px" : "8px",
		paddingBottom: "0px",
		marginTop: "0px",
		marginBottom: "0px",
		borderLeftWidth: "0px",
		borderRightWidth: "0px",
		borderTopWidth: h?.dataset?.part === "shell" ? "1px" : "0px",
		borderBottomWidth: h?.dataset?.part === "shell" ? "1px" : "0px",
		overflowX: "visible",
		overflowY: style?.overflowY || (h?.classList?.contains?.("overflow-y-auto") ? "auto" : "visible"),
		width: style?.width ?? "800px",
		height: style?.height ?? "100px",
		lineHeight: "20px",
		fontSize: "16px",
		display: "block",
		animationName: "none",
		getPropertyValue: (k: string) => style?.getPropertyValue?.(k) ?? "",
	};
};

let activeEl: Element = dom.document.body;
Object.defineProperty(dom.document, "activeElement", { configurable: true, get: () => activeEl });
const selection = {
	anchorNode: null as Node | null,
	anchorOffset: 0,
	focusNode: null as Node | null,
	focusOffset: 0,
	rangeCount: 0,
	isCollapsed: true,
	setBaseAndExtent(a: Node, ao: number, f: Node, fo: number) {
		Object.assign(this, { anchorNode: a, anchorOffset: ao, focusNode: f, focusOffset: fo });
	},
	removeAllRanges() {},
	addRange() {},
	getRangeAt() { return null; },
};
Object.assign(dom.document, {
	getSelection: () => selection,
	oninput: null,
	fonts: { status: "loaded", ready: Promise.resolve(), addEventListener() {}, removeEventListener() {} },
});

dom.window.HTMLElement.prototype.focus = function () { activeEl = this; };
dom.window.HTMLElement.prototype.animate = function () {
	return { finish() {}, cancel() {}, finished: Promise.resolve(), onfinish: null, playState: "finished" } as unknown as Animation;
};
dom.window.HTMLElement.prototype.getAnimations = function () { return []; };
dom.window.HTMLElement.prototype.scrollIntoView = function () {};
Object.defineProperty(dom.window.HTMLElement.prototype, "getBoundingClientRect", {
	configurable: true,
	value(this: HTMLElement) {
		const custom = bcrOverride?.(this);
		if (custom) return custom;
		if (countingLayout) {
			bcrCalls++;
			if (isInDock(this)) dockBcrCalls++;
		}
		return { width: 800, height: 100, top: 0, left: 0, right: 800, bottom: 100, x: 0, y: 0, toJSON() {} };
	},
});
Object.defineProperty(dom.window.HTMLElement.prototype, "offsetWidth", {
	configurable: true,
	get(this: HTMLElement) {
		if (countingLayout) offsetWidthCalls++;
		if (countColumnOffsetWidth && this.classList?.contains?.("lh-transcript-column")) columnOffsetWidthCalls++;
		return Number(this.dataset?.mockOffsetWidth ?? 800);
	},
});
Object.defineProperty(dom.window.HTMLElement.prototype, "clientWidth", {
	configurable: true,
	get(this: HTMLElement) { return Number(this.dataset?.mockClientWidth ?? 800); },
});
Object.defineProperty(dom.window.HTMLElement.prototype, "clientHeight", {
	configurable: true,
	get(this: HTMLElement) { return Number(this.dataset?.mockClientHeight ?? 720); },
});
Object.defineProperty(dom.window.HTMLElement.prototype, "scrollHeight", {
	configurable: true,
	get(this: HTMLElement) { return Number(this.dataset?.mockScrollHeight ?? 1200); },
});

const localStorageMap = new Map<string, string>();
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	SVGElement: dom.window.SVGElement ?? dom.window.Element,
	Node: dom.window.Node,
	Text: dom.window.Text,
	Event: dom.window.Event,
	CustomEvent: dom.window.CustomEvent,
	MouseEvent: dom.window.MouseEvent ?? dom.window.Event,
	MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
	ResizeObserver: TestResizeObserver,
	IntersectionObserver: class { observe() {} disconnect() {} unobserve() {} takeRecords() { return []; } },
	EventSource: class {
		onopen: (() => void) | null = null;
		onerror: (() => void) | null = null;
		addEventListener() {}
		removeEventListener() {}
		close() {}
	},
	matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
	getComputedStyle: origGetComputedStyle,
	requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0),
	cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
	localStorage: {
		getItem: (k: string) => localStorageMap.get(k) ?? null,
		setItem: (k: string, v: string) => { localStorageMap.set(k, v); },
		removeItem: (k: string) => { localStorageMap.delete(k); },
		clear: () => { localStorageMap.clear(); },
	},
	IS_REACT_ACT_ENVIRONMENT: true,
});
Object.assign(dom.window, {
	getComputedStyle: origGetComputedStyle,
	matchMedia: globalThis.matchMedia,
	ResizeObserver: TestResizeObserver,
	IntersectionObserver: globalThis.IntersectionObserver,
	MutationObserver: globalThis.MutationObserver,
	localStorage: globalThis.localStorage,
	requestAnimationFrame: globalThis.requestAnimationFrame,
	cancelAnimationFrame: globalThis.cancelAnimationFrame,
	location: { hash: "", pathname: "/chat/regression", search: "", href: "http://127.0.0.1/chat/regression", origin: "http://127.0.0.1" },
	history: { replaceState() {}, pushState() {}, back() {}, forward() {} },
});
(globalThis as Record<string, unknown>).location = dom.window.location;
(globalThis as Record<string, unknown>).history = dom.window.history;

const ReactMod = await import("react");
const React = ReactMod.default ?? ReactMod;
const { act, useCallback, useRef, useState } = React;
(globalThis as Record<string, unknown>).React = React;
const { createRoot } = await import("react-dom/client");
const { StickToBottom } = await import("use-stick-to-bottom");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime.js");
const { PathnameContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");

// Import only symbols that already exist on base b16cd2b8 so this file runs on
// both base and HEAD without missing-export SyntaxErrors.
const { SessionModel } = await import("../components/session-core.ts");
const { projectView } = await import("../src/core/view.ts");
const { isOwnedImmutableData } = await import("../src/core/immutable-data.ts");
const { newAnswerResult } = await import("../src/core/native-messages.ts");
const { buildAnswer, normalizeOptions, resolveCorrect } = await import("../src/core/question-core.ts");
const { Reasoning, ReasoningContent } = await import("../components/ai-elements/reasoning.tsx");
const { useDockHeight } = await import("../components/dock-height.ts");
const { Chat, DockOverlay } = await import("../components/chat.tsx");
const { ActivityProvider } = await import("../components/activity-dock.tsx");
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
const { PluginsProvider } = await import("../components/plugins.tsx");
const { ServerEventsProvider } = await import("../components/server-events.tsx");
const { AppearanceProvider } = await import("../components/settings/appearance.tsx");
const { SettingsDialogProvider } = await import("../components/settings/settings-dialog.tsx");
const { SidebarProvider } = await import("../components/sidebar.tsx");
const { DEFAULT_THEME } = await import("../src/core/themes.ts");

const USAGE = {
	input: 100,
	output: 120,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 220,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const makeUser = (id: string, content: string, timestamp: number): LhMessage =>
	({ id, role: "user", content, timestamp }) as unknown as LhMessage;

const makeAssistant = (id: string, content: unknown[], stopReason = "stop", timestamp = 2): LhMessage =>
	({
		id,
		role: "assistant",
		api: "openai-completions",
		provider: "openai",
		model: "gpt-4.1",
		stopReason,
		timestamp,
		usage: USAGE,
		content,
	}) as unknown as LhMessage;

function makeQuizAnswer(question: string) {
	const opts = normalizeOptions([{ label: "O(1)" }, { label: "O(n)" }]);
	const qd = {
		id: "q",
		kind: "quiz" as const,
		mode: "single-select" as const,
		question,
		options: opts,
		correctIndices: resolveCorrect("O(1)", opts).indices,
		explanation: "Direct lookup.",
		createdAt: "2026-12-01T00:00:00.000Z",
	};
	return buildAnswer(qd, { values: ["O(1)"], confidence: 80 });
}

function buildTurns(turnCount: number): LhMessage[] {
	const msgs: LhMessage[] = [];
	for (let t = 0; t < turnCount; t++) {
		const ts = 1000 + t * 10;
		msgs.push(makeUser(`u_${t}`, `Turn ${t}: explain hashing step ${t}.`, ts));
		if (t === 0) {
			const callId = `tc_q_${t}`;
			const question = `Quiz ${t}: average hash lookup?`;
			msgs.push(makeAssistant(`a_${t}`, [
				{ type: "thinking", thinking: `Checking step ${t}.` },
				{ type: "text", text: `Section ${t}: hash mapping computes $h(k) \\bmod m$.` },
				{
					type: "toolCall",
					id: callId,
					name: "quiz",
					arguments: {
						question,
						options: [{ label: "O(1)" }, { label: "O(n)" }],
						correctAnswer: "O(1)",
						explanation: "Direct lookup.",
					},
				},
			], "toolUse", ts + 1));
			msgs.push({ ...newAnswerResult(callId, "quiz", makeQuizAnswer(question)), id: `qr_${t}`, timestamp: ts + 2 } as unknown as LhMessage);
		} else {
			msgs.push(makeAssistant(`a_${t}`, [
				{ type: "thinking", thinking: `Thinking through turn ${t}.` },
				{ type: "text", text: `Turn ${t}: expected chain length stays $E[L] = \\alpha$.` },
			], "stop", ts + 1));
		}
	}
	return msgs;
}

const roots: { root: Root; host: HTMLElement }[] = [];

async function mount(element: React.ReactElement) {
	const host = dom.document.createElement("div") as unknown as HTMLElement;
	dom.document.body.append(host);
	const root = createRoot(host);
	roots.push({ root, host });
	await act(async () => { root.render(element); });
	return host;
}

afterEach(async () => {
	countingLayout = false;
	countColumnOffsetWidth = false;
	bcrOverride = null;
	bcrCalls = 0;
	dockBcrCalls = 0;
	offsetWidthCalls = 0;
	columnOffsetWidthCalls = 0;
	TestResizeObserver.instances.length = 0;
	for (const { root, host } of roots.splice(0)) {
		await act(async () => { root.unmount(); });
		host.remove();
	}
});

describe("chat streaming regressions (base-runnable)", () => {
	it("SessionModel preserves historical view message identities across streaming chunks", () => {
		const initialMessages = buildTurns(10);
		const model = new SessionModel({ chatId: "reg_stream", initialMessages });
		const internal = model as unknown as {
			statusValue: string;
			executions: Map<string, unknown>;
			streamingIds: Set<string>;
		};
		const streamMsgBase = {
			role: "assistant",
			api: "openai-completions",
			provider: "openai",
			model: "gpt-4.1",
			stopReason: "stop",
			timestamp: 99999,
			usage: USAGE,
		};

		internal.statusValue = "streaming";
		model.applyWireEvent({ type: "message_start", message: { ...streamMsgBase, content: [] } });
		let prevView = model.getState("openai:gpt-4.1").messages;
		let prose = "";

		for (let i = 0; i < 10; i++) {
			prose += `Chunk ${i} flows cleanly. `;
			model.applyWireEvent({
				type: "message_update",
				message: { ...streamMsgBase, content: [{ type: "text", text: prose }] },
			});
			const st = model.getState("openai:gpt-4.1");
			assert.equal(isOwnedImmutableData(st.nativeMessages), true);
			const live = { executions: internal.executions, inFlight: true, streamingIds: internal.streamingIds } as Parameters<typeof projectView>[1];
			assert.deepEqual(st.messages, projectView(st.nativeMessages, live, false));
			const historicalCount = Math.min(prevView.length, st.messages.length) - 1;
			assert.ok(historicalCount > 0);
			for (let idx = 0; idx < historicalCount; idx++) {
				assert.equal(st.messages[idx], prevView[idx], `historical message ${idx} rebuilt on chunk ${i}`);
			}
			prevView = st.messages;
		}
	});

	it("ReasoningContent skips re-rendering for fresh structurally identical segment arrays", async () => {
		let mapCalls = 0;
		let renders = 0;
		let bump!: () => void;
		let updateText!: (next: string) => void;

		function Harness() {
			renders++;
			const [, setTick] = useState(0);
			const [text, setText] = useState("Initial reasoning $x^2$");
			bump = () => setTick((n) => n + 1);
			updateText = setText;
			const segments = [{ key: "r0", text, streaming: false }];
			const origMap = segments.map.bind(segments);
			// areReasoningContentPropsEqual loops by index; only rendering ReasoningContent calls .map().
			segments.map = ((...args: Parameters<typeof origMap>) => {
				mapCalls++;
				return origMap(...args);
			}) as typeof segments.map;
			return (
				<Reasoning open isStreaming={false}>
					<ReasoningContent>{segments}</ReasoningContent>
				</Reasoning>
			);
		}

		const host = await mount(<Harness />);
		assert.equal(renders, 1);
		assert.equal(mapCalls, 1);
		assert.match(host.textContent ?? "", /Initial reasoning/);

		await act(async () => { bump(); });
		assert.equal(renders, 2);
		assert.equal(mapCalls, 1, "expected ReasoningContent to skip re-rendering identical segments");

		await act(async () => { updateText("Updated reasoning with more text $y^2$"); });
		assert.equal(renders, 3);
		assert.equal(mapCalls, 2, "expected ReasoningContent to re-render when segment text changes");
		assert.match(host.textContent ?? "", /Updated reasoning/);
	});

	it("useDockHeight skips redundant style clears while disabled and clears once on true -> false", async () => {
		const dockProps = new Set(["--dock-max-h", "--dock-thinking-max-h", "max-height", "overflow-y"]);
		const styleProto = Object.getPrototypeOf(dom.document.createElement("div").style) as {
			removeProperty(prop: string): string;
		};
		const origRemove = styleProto.removeProperty;
		let removeCalls = 0;
		styleProto.removeProperty = function (this: CSSStyleDeclaration, prop: string) {
			if (dockProps.has(prop)) removeCalls++;
			return origRemove.call(this, prop);
		};

		const sizes: Record<string, number> = {
			column: 700,
			block: 862,
			viewport: 802,
			body: 802,
			shell: 802,
			status: 0,
			content: 800,
			question: 600,
		};
		bcrOverride = (el) => {
			const part = el.hasAttribute("data-dock-scroll-area") ? "question" : el.dataset.part;
			if (part && part in sizes) {
				const h = sizes[part]!;
				return { height: h, width: 700, x: 0, y: 0, top: 0, left: 0, bottom: h, right: 700, toJSON() {} };
			}
			return null;
		};

		const ignoreHeight = () => {};
		const ignoreInset = () => {};
		let setEnabled!: (next: boolean) => void;
		let bump!: () => void;

		function Harness() {
			const [enabled, updateEnabled] = useState(false);
			const [, setTick] = useState(0);
			setEnabled = updateEnabled;
			bump = () => setTick((n) => n + 1);

			const scrollRef = useRef<HTMLDivElement>(null);
			const blockRef = useRef<HTMLDivElement>(null);
			const viewportRef = useRef<HTMLDivElement>(null);
			const bodyRef = useRef<HTMLDivElement>(null);
			const shellRef = useRef<HTMLDivElement>(null);
			const statusRef = useRef<HTMLDivElement>(null);
			const contentRef = useRef<HTMLDivElement>(null);

			useDockHeight({
				scrollRef,
				blockRef,
				viewportRef,
				bodyRef,
				shellRef,
				statusRef,
				contentRef,
				expanded: true,
				enabled,
				mode: "question:q1",
				onScrollbarInset: ignoreInset,
				onHeight: ignoreHeight,
			});

			return (
				<>
					<div ref={scrollRef} data-part="column" data-mock-client-height="700" data-mock-client-width="680" data-mock-offset-width="700" />
					<div ref={blockRef} data-part="block">
						<div ref={viewportRef} data-part="viewport">
							<div ref={bodyRef} data-part="body">
								<div ref={shellRef} data-part="shell">
									<div ref={statusRef} data-part="status" />
									<div ref={contentRef} data-part="content">
										<div data-dock-scroll-area="" />
									</div>
								</div>
							</div>
						</div>
					</div>
				</>
			);
		}

		try {
			const host = await mount(<Harness />);
			const block = host.querySelector<HTMLElement>('[data-part="block"]')!;
			const shell = host.querySelector<HTMLElement>('[data-part="shell"]')!;

			assert.equal(removeCalls, 0, "disabled mount must not call removeProperty when constraints were never applied");

			await act(async () => { bump(); });
			assert.equal(removeCalls, 0, "disabled re-render must not call removeProperty when constraints were never applied");

			await act(async () => { setEnabled(true); });
			assert.equal(block.style.getPropertyValue("--dock-max-h"), "406px");
			const beforeDisable = removeCalls;

			await act(async () => { setEnabled(false); });
			assert.equal(removeCalls, beforeDisable + 5, "enabled true -> false must clear all 5 constraint properties once");
			assert.equal(block.style.getPropertyValue("--dock-max-h"), "");
			assert.equal(shell.style.maxHeight, "");

			await act(async () => { bump(); });
			assert.equal(removeCalls, beforeDisable + 5, "subsequent disabled re-render must skip redundant clears");
		} finally {
			styleProto.removeProperty = origRemove;
		}
	});

	it("Chat skips dock layout reads while streaming pure-text chunks", async () => {
		const initialMessages = buildTurns(6);
		let streamController!: ReadableStreamDefaultController<Uint8Array>;
		const encoder = new TextEncoder();
		const streamBody = new ReadableStream<Uint8Array>({
			start(c) { streamController = c; },
		});
		const origFetch = globalThis.fetch;
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/stream")) {
				return new Response(streamBody, { status: 200, headers: { "Content-Type": "text/event-stream" } });
			}
			if (url.includes("/api/models")) {
				return Response.json({ models: [], defaults: null, rolePins: {}, slots: { strong: null, cheap: null, vision: null }, providers: [] });
			}
			if (url.includes("/api/activity")) {
				return Response.json({ jobs: [], pluginWorkers: [], extractions: [], graphRevision: 1 });
			}
			if (url.includes("/api/plugins")) {
				return Response.json({ plugins: [] });
			}
			if (url.includes("/api/themes")) {
				return Response.json({ themes: [], activeId: "default" });
			}
			if (url.includes("/api/subscriptions")) {
				return Response.json({ subscriptions: [] });
			}
			if (url.includes("/api/chats/reg_chat")) {
				return Response.json({
					id: "reg_chat",
					title: "Regression Chat",
					messages: initialMessages,
					turns: [],
					pricing: { totalCostUsd: 0, byModel: [] },
					turnInFlight: true,
					turnError: null,
					compacting: false,
					coverage: { coveredCount: 0, totalMessages: initialMessages.length, uncoveredTokens: 0, thresholdTokens: 1000, running: false, lastError: null, lastFoldedAt: null },
				});
			}
			return Response.json({});
		}) as typeof fetch;

		const router = { bfcacheId: "reg", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };

		try {
			const host = await mount(
				<AppRouterContext.Provider value={router}>
					<PathnameContext.Provider value="/chat/reg_chat">
						<ServerEventsProvider>
							<PluginsProvider>
								<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}>
									<SidebarProvider>
										<ActivityProvider>
											<InteractionLayersProvider>
												<SettingsDialogProvider>
													<Chat
														chatId="reg_chat"
														title="Regression Chat"
														kind="teach"
														initialMessages={initialMessages}
														initialJobs={[]}
														initialConfigured={false}
														initiallyInFlight={true}
													/>
												</SettingsDialogProvider>
											</InteractionLayersProvider>
										</ActivityProvider>
									</SidebarProvider>
								</AppearanceProvider>
							</PluginsProvider>
						</ServerEventsProvider>
					</PathnameContext.Provider>
				</AppRouterContext.Provider>,
			);

			await act(async () => { await new Promise((r) => setTimeout(r, 40)); });

			const streamMsgBase = {
				role: "assistant",
				api: "openai-completions",
				provider: "openai",
				model: "gpt-4.1",
				stopReason: "stop",
				timestamp: 99999,
				usage: USAGE,
			};
			const emit = (obj: Record<string, unknown>) => {
				streamController.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
			};

			await act(async () => {
				emit({ type: "message_start", message: { ...streamMsgBase, content: [] } });
				await new Promise((r) => setTimeout(r, 10));
			});

			bcrCalls = 0;
			dockBcrCalls = 0;
			offsetWidthCalls = 0;
			countingLayout = true;

			let text = "";
			for (let i = 0; i < 10; i++) {
				text += `Chunk ${i} flows smoothly. `;
				await act(async () => {
					emit({ type: "message_update", message: { ...streamMsgBase, content: [{ type: "text", text }] } });
					await new Promise((r) => setTimeout(r, 0));
				});
			}
			countingLayout = false;

			assert.equal(dockBcrCalls, 0, "pure-text streaming must not call getBoundingClientRect inside the dock");
			assert.equal(offsetWidthCalls, 0, "pure-text streaming must not read offsetWidth");
			assert.equal(host.textContent?.includes("Chunk 9 flows smoothly.") ?? false, true);
			assert.ok(host.querySelectorAll('[data-testid="answered-card"]').length >= 1);

			streamController.enqueue(encoder.encode("data: [DONE]\n\n"));
			streamController.close();
			await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
		} finally {
			countingLayout = false;
			globalThis.fetch = origFetch;
		}
	});

	it("DockOverlay skips re-measuring on stable parent renders, skips column.offsetWidth at inset 0, and reapplies margin on column replacement", async () => {
		const origFetch = globalThis.fetch;
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/api/models")) {
				return Response.json({ providers: [], models: [], slots: { strong: null, cheap: null, vision: null }, defaults: null, rolePins: {} });
			}
			if (url.includes("/api/activity")) {
				return Response.json({ jobs: [], pluginWorkers: [], extractions: [], graphRevision: 1 });
			}
			if (url.includes("/api/plugins")) {
				return Response.json({ plugins: [] });
			}
			if (url.includes("/api/themes")) {
				return Response.json({ themes: [], activeId: "default" });
			}
			if (url.includes("/api/subscriptions")) {
				return Response.json({ subscriptions: [] });
			}
			return Response.json({});
		}) as typeof fetch;

		const noop = () => {};
		const refuse = async () => false;
		const dismiss = async () => {};
		const pendingInput = () => false;
		const emptySteers: never[] = [];
		const emptyTurns: never[] = [];
		let bump!: () => void;

		const router = { bfcacheId: "reg-dock", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
		const composer = <div data-testid="stable-composer" />;

		function DockParent() {
			const [, setTick] = useState(0);
			bump = useCallback(() => setTick((n) => n + 1), []);
			return (
				<DockOverlay
					pending={null}
					onPrepareBuiltin={refuse}
					onBuiltinPendingInput={pendingInput}
					onPrepareThinking={refuse}
					pendingThinkingInput={false}
					onPreparePluginQuestion={refuse}
					preparing={false}
					preparationStatus={null}
					pluginAvailable={false}
					pluginReady={false}
					onPluginMicAvailable={noop}
					onPluginSend={refuse}
					onPluginDismiss={dismiss}
					unreadablePlugin={false}
					reconciliation="ready"
					onRetrySync={noop}
					onSaveQuestionDraft={noop}
					practice={null}
					compactionRunning={false}
					onSubmitThinking={noop}
					requiresReveal={false}
					readingThinking=""
					readingThinkingRevision={0}
					onReadingThinking={noop}
					phase="probe"
					turns={emptyTurns}
					contextTokens={null}
					cliContextWindow={null}
					composer={composer}
					onSubmitAnswer={noop}
					chatId="reg_dock"
					onModelChange={noop}
					onReserve={noop}
					onOpenPlan={noop}
					queuedSteers={emptySteers}
				/>
			);
		}

		function Harness() {
			return (
				<AppRouterContext.Provider value={router}>
					<PathnameContext.Provider value="/chat/reg_dock">
						<ServerEventsProvider>
							<PluginsProvider>
								<AppearanceProvider initialTheme={DEFAULT_THEME} initialAppearance={undefined}>
									<SidebarProvider>
										<ActivityProvider>
											<InteractionLayersProvider>
												<SettingsDialogProvider>
													<StickToBottom initial={false}>
														<StickToBottom.Content>
															<div className="lh-transcript-column" data-mock-offset-width="800" />
														</StickToBottom.Content>
														<DockParent />
													</StickToBottom>
												</SettingsDialogProvider>
											</InteractionLayersProvider>
										</ActivityProvider>
									</SidebarProvider>
								</AppearanceProvider>
							</PluginsProvider>
						</ServerEventsProvider>
					</PathnameContext.Provider>
				</AppRouterContext.Provider>
			);
		}

		try {
			const host = await mount(<Harness />);
			const column = host.querySelector<HTMLElement>(".lh-transcript-column")!;
			assert.ok(column, "expected .lh-transcript-column in DOM");

			// Find the exact scrollRef element observed by useDockHeight's ResizeObserver.
			const dockEl = host.querySelector<HTMLElement>("[data-dock-viewport]");
			const dockRo = TestResizeObserver.instances.find((ro) => dockEl && ro.elements.has(dockEl));
			assert.ok(dockRo, "expected useDockHeight ResizeObserver");
			let scroller: HTMLElement | null = column.parentElement;
			while (scroller && !dockRo.elements.has(scroller)) {
				scroller = scroller.parentElement;
			}
			assert.ok(scroller, "expected scroll container observed by useDockHeight ResizeObserver");

			// Part A: stable parent re-render must bail out of DockOverlay memo boundary.
			bcrCalls = 0;
			dockBcrCalls = 0;
			offsetWidthCalls = 0;
			countingLayout = true;
			await act(async () => { bump(); });
			countingLayout = false;
			assert.equal(dockBcrCalls, 0, "DockOverlay must skip dock getBoundingClientRect on stable parent re-render");
			assert.equal(offsetWidthCalls, 0, "DockOverlay must skip offsetWidth reads on stable parent re-render");

			// Part B: inset === 0 skips column.offsetWidth read.
			scroller.dataset.mockOffsetWidth = "800";
			scroller.dataset.mockClientWidth = "800";
			column.dataset.mockOffsetWidth = "800";
			columnOffsetWidthCalls = 0;
			countColumnOffsetWidth = true;
			await act(async () => {
				for (const ro of TestResizeObserver.instances) ro.fire();
			});
			countColumnOffsetWidth = false;
			assert.equal(columnOffsetWidthCalls, 0, "reportScrollbarInset must skip column.offsetWidth when inset is 0");

			// Part C: replacing .lh-transcript-column reapplies margin even when inset stays identical.
			scroller.dataset.mockOffsetWidth = "820";
			scroller.dataset.mockClientWidth = "800";
			await act(async () => {
				for (const ro of TestResizeObserver.instances) ro.fire();
			});
			assert.equal(column.style.getPropertyValue("--lh-transcript-native-margin"), "10px");
			assert.equal(column.hasAttribute("data-native-margin"), true);

			const replacement = dom.document.createElement("div") as unknown as HTMLElement;
			replacement.className = "lh-transcript-column";
			replacement.dataset.mockOffsetWidth = "800";
			column.replaceWith(replacement);

			await act(async () => {
				for (const ro of TestResizeObserver.instances) ro.fire();
			});
			assert.equal(replacement.style.getPropertyValue("--lh-transcript-native-margin"), "10px");
			assert.equal(replacement.hasAttribute("data-native-margin"), true);
		} finally {
			countingLayout = false;
			countColumnOffsetWidth = false;
			globalThis.fetch = origFetch;
		}
	});
});
