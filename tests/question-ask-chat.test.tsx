import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { Chat } from "../components/chat.tsx";
import { KeyboardShortcuts } from "../components/keyboard-shortcuts.tsx";
import { useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";
import type { LhMessage } from "../src/core/native-messages.ts";
import { collectCitations, type QuestionAssistEntry } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";
import { installSelectionStub, type StubSelectionSpec } from "./helpers/selection-stub.ts";

// The ask box and the hints through the production Chat → DockOverlay →
// QuestionDock path (plan 6): placement, Mod+J, Enter/Esc, the aside POST
// and the Hint round trip.

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const assistant = (id: string, content: unknown[]): LhMessage => ({ id, role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", timestamp: 1, stopReason: "toolUse", usage, content } as unknown as LhMessage);
const quiz = (extra: Record<string, unknown> = {}) => ({
	type: "check", nodeId: "n1", question: "Which way does the current flow?",
	options: [{ label: "Clockwise", value: "cw" }, { label: "Counter-clockwise", value: "ccw" }], correctAnswer: "cw", explanation: "Fixture", ...extra,
});
/** A teaching-phase session (probe concluded, a tagged check posed and saved). */
function teaching(question: { name: string; arguments: unknown } = { name: "quiz", arguments: quiz() }, lessonId = "lesson"): LhMessage[] {
	return [
		assistant("probe", [{ type: "toolCall", id: "pd", name: "probe_done", arguments: {} }]),
		{ id: "probe-result", role: "toolResult", toolCallId: "pd", toolName: "probe_done", content: [{ type: "text", text: "ok" }], details: { ok: true }, isError: false, timestamp: 1 } as unknown as LhMessage,
		assistant(lessonId, [{ type: "text", text: "Lesson prose about current." }, { type: "toolCall", id: "q1", ...question }]),
	];
}

interface Fixture {
	document: Document; controller: () => InteractionLayersController; posts: { url: string; body: unknown }[];
	/** Select text (null: none) and report it to the selection toolbars. */
	select(spec: StubSelectionSpec | null): Promise<void>;
	close(): Promise<void>;
}
let open: Fixture | undefined;
afterEach(async () => { await open?.close(); open = undefined; });

async function mount(messages: LhMessage[], opts: { kind?: "teach" | "intake"; inFlight?: boolean; compacting?: boolean; respond?: (url: string, body: unknown) => Response | Promise<Response | undefined> | undefined } = {}): Promise<Fixture> {
	let controller!: InteractionLayersController;
	function Session() {
		controller = useInteractionLayers();
		return <><KeyboardShortcuts /><Chat chatId="one" title="Synthetic lesson" kind={opts.kind ?? "teach"} initialMessages={messages} initiallyInFlight={opts.inFlight} initiallyCompacting={opts.compacting} /></>;
	}
	let selection!: ReturnType<typeof installSelectionStub>;
	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	const posts: { url: string; body: unknown }[] = [];
	const fixture = await mountPluginChrome({ activate() {} }, <Session />, {
		pathname: "/chat/one",
		prepareDom(dom) {
			const prototype = dom.window.HTMLElement.prototype;
			const saved = [[dom.window, "location"], [dom.window, "localStorage"], [prototype, "getAnimations"], [prototype, "animate"], [prototype, "offsetWidth"]]
				.map(([object, key]) => ({ object: object as object, key: key as string, descriptor: Object.getOwnPropertyDescriptor(object, key as string) }));
			const values = new Map<string, string>();
			Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/one") });
			Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
			Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
			Object.defineProperty(prototype, "animate", { configurable: true, value: () => ({ cancel() {}, finish() {}, addEventListener() {}, finished: Promise.resolve(), onfinish: null }) });
			Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
			const scrollIntoView = Object.getOwnPropertyDescriptor(prototype, "scrollIntoView");
			Object.defineProperty(prototype, "scrollIntoView", { configurable: true, value() {} });
			// The selection toolbars measure scroll clips: nothing here clips.
			// Tailwind's `invisible` (the hidden card form behind its bar) is
			// computed, so Tab and focus skip it as in the browser.
			const style = dom.window.getComputedStyle as unknown as (element: Element) => Record<string, unknown>;
			const unclipped = (element: Element) => ({
				...style(element), overflowX: "visible", overflowY: "visible",
				...(element.classList?.contains("invisible") ? { visibility: "hidden" } : {}),
			});
			Object.assign(globalThis, { getComputedStyle: unclipped });
			Object.assign(dom.window, { getComputedStyle: unclipped });
			selection = installSelectionStub(dom.window as unknown as Window & typeof globalThis, dom.document as unknown as Document);
			return () => {
				selection.restore();
				if (scrollIntoView) Object.defineProperty(prototype, "scrollIntoView", scrollIntoView); else Reflect.deleteProperty(prototype, "scrollIntoView");
				for (const { object, key, descriptor } of saved) { if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key); }
			};
		},
		fetch: async (input, init) => {
			const url = String(input);
			const body = typeof init?.body === "string" ? JSON.parse(init.body) as unknown : undefined;
			if (init?.method === "POST") posts.push({ url, body });
			const custom = await opts.respond?.(url, body);
			if (custom) return custom;
			if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
			if (url === "/api/settings") return Response.json({});
			if (url === "/api/chats/one") return Response.json({ id: "one", messages });
			if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
			if (url.startsWith("/api/chats/one/question-assist")) return Response.json({ entries: [] });
			if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: false });
			return Response.json({}, { status: 404 });
		},
	});
	open = {
		document: fixture.document, controller: () => controller, posts,
		async select(spec) { selection.select(spec); await selection.show(async () => { await settle(); await settle(); }); },
		async close() {
			await fixture.close();
			if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver); else Reflect.deleteProperty(globalThis, "ResizeObserver");
		},
	};
	return open;
}

const q = <T extends Element = HTMLElement>(f: Fixture, selector: string) => f.document.querySelector<T & HTMLElement>(selector);
const box = (f: Fixture) => q(f, "[data-testid='question-ask-box'] [data-file-path-input]");
async function key(f: Fixture, target: HTMLElement, key: string, extra: Record<string, unknown> = {}) {
	const event = new window.Event("keydown", { bubbles: true, cancelable: true });
	Object.assign(event, { key, ...extra });
	await act(async () => { f.controller().captureKeyDown(event as KeyboardEvent); target.dispatchEvent(event); });
	return event;
}
async function type(target: HTMLElement, text: string) {
	await act(async () => { target.textContent = text; target.dispatchEvent(new window.Event("input", { bubbles: true })); });
}
async function click(target: HTMLElement) {
	await act(async () => { target.dispatchEvent(new window.Event("click", { bubbles: true })); });
}
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });

it("the ask box is the dock's last row under a builtin question, even behind the reveal; Mod+J focuses it", async () => {
	const f = await mount(teaching());
	assert.ok(q(f, "[data-testid='teach-check-reveal']"), "the teach check waits behind its invitation");
	assert.ok(box(f), "the box shows under the invitation too");
	const row = q(f, "[data-testid='question-ask-box']")!;
	assert.ok(row.closest("[data-attachment-composer]"), "inside the dock shell, so it rides the height morph");
	const shell = row.closest("[data-attachment-composer]")!;
	const content = [...shell.children].find((child) => child.contains(row));
	assert.ok(content?.contains(q(f, "[data-testid='teach-check-reveal']")), "in the shell's measured content, with the question (dock-height counts it)");
	const reveal = q(f, "[data-testid='teach-check-reveal']")!;
	assert.ok(reveal.compareDocumentPosition(row) & 4, "under the question (its last row)");
	const hint = q<HTMLButtonElement>(f, "[data-testid='question-hint-button']")!;
	assert.ok(hint, "a teach-phase check takes hints");
	assert.equal(hint.disabled, true, "Hint waits until the card is open");
	const event = await key(f, f.document.body as HTMLElement, "j", { code: "KeyJ", ctrlKey: true });
	assert.equal(event.defaultPrevented, true);
	assert.equal(f.document.activeElement, box(f), "Mod+J focuses the ask box, never the side helper");
	assert.equal(q(f, "[data-testid='side-thread-popover']"), null);
});

it("Esc in the box is claimed (no dismiss dialog); Enter with text pauses the question as a question-aside", async () => {
	let release!: (response: Response) => void;
	const f = await mount(teaching(), { respond: (url) => url === "/api/chat" ? new Promise<Response>((resolve) => { release = resolve; }) : undefined });
	await act(async () => { box(f)!.focus(); });
	const esc = await key(f, box(f)!, "Escape");
	assert.equal(esc.defaultPrevented, true);
	assert.equal(q(f, "[data-testid='abort-turn-dialog']"), null, "Esc never reaches the dismiss confirmation");
	await type(box(f)!, "Why clockwise at all?");
	const enter = await key(f, box(f)!, "Enter");
	assert.equal(enter.defaultPrevented, true);
	await settle();
	const aside = f.posts.find((post) => post.url === "/api/chat");
	assert.ok(aside, "the aside was posted");
	const input = (aside.body as { input: Record<string, unknown> }).input;
	assert.equal(input.type, "question-aside");
	assert.equal(input.toolCallId, "q1");
	assert.equal(input.text, "Why clockwise at all?");
	assert.equal(input.opened, false, "the check was still behind its invitation");
	assert.equal(box(f), null, "the paused question leaves the dock at once");
	assert.match(f.document.body.textContent!, /paused: you asked the teacher/);
	await act(async () => { release(new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })); });
	await settle();
});

it("Hint: opening the card enables it; the box text rides as the request, clears, and the hint lists in the card", async () => {
	const entry: QuestionAssistEntry = { id: "qa_1", requestId: "r", toolCallId: "q1", messageId: "lesson", tool: "quiz", op: "hint", at: "2026-01-01T00:00:00.000Z", model: "cheap:fixture", request: "Where do I start?", hint: "Look at the sign of the source." };
	let fail = false;
	const f = await mount(teaching(), { respond: (url, body) => url === "/api/chats/one/question-assist" && body
		? (fail ? Response.json({ error: "No hint could be produced." }, { status: 502 }) : Response.json({ entry })) : undefined });
	await click(q(f, "[data-testid='teach-check-reveal']")!);
	const hint = q<HTMLButtonElement>(f, "[data-testid='question-hint-button']")!;
	assert.equal(hint.disabled, false, "open and saved: Hint is live");
	await type(box(f)!, "Where do I start?");
	await click(hint);
	await settle();
	const post = f.posts.find((p) => p.url === "/api/chats/one/question-assist")!;
	const sent = post.body as Record<string, unknown>;
	assert.equal(sent.op, "hint");
	assert.equal(sent.toolCallId, "q1");
	assert.equal(sent.request, "Where do I start?");
	assert.equal(typeof sent.requestId, "string");
	assert.match(q(f, "[data-testid='question-hints']")!.textContent!, /Hint 1.*Where do I start\?.*Look at the sign of the source\./s);
	assert.equal(box(f)!.textContent, "", "the words went with the hint");
	fail = true;
	await click(q(f, "[data-testid='question-hint-button']")!);
	await settle();
	assert.equal(q(f, "[data-testid='question-hint-error']")!.textContent, "Hint unavailable — try again");
	assert.equal(f.posts.filter((p) => p.url === "/api/chat").length, 0, "a hint never starts a turn");
});

it("a numeric check through Chat: the helper grades first, then the answer goes with the verdict and his thinking", async () => {
	const numeric = { type: "check", nodeId: "n1", format: "numeric", question: "What is the divider output?", correctAnswer: "V = 5/3", finalAnswer: "1.67 V" };
	const graded: QuestionAssistEntry = { id: "qa_g", requestId: "r", toolCallId: "q1", messageId: "lesson", tool: "explain", op: "grade", at: "2026-01-01T00:00:00.000Z", model: "cheap:fixture", answer: { text: "1.7 V" }, grade: { correct: true, feedback: "Within 1%." } };
	const f = await mount(teaching({ name: "explain", arguments: numeric }), { respond: (url, body) => {
		if (url === "/api/chats/one/question-assist" && body) return Response.json({ correct: true, final: true, feedback: "Within 1%.", model: "cheap:fixture", entry: graded });
		if (url === "/api/chat") return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
		return undefined;
	} });
	await click(q(f, "[data-testid='teach-check-reveal']")!);
	assert.match(q(f, "[data-question-part]")!.textContent!, /^Numeric/);
	await type(q(f, "[data-testid='numeric-answer-field'] [data-file-path-input]")!, "1.7 V");
	await type(q(f, "[data-testid='thinking-field'] [data-file-path-input]")!, "five over three");
	await act(async () => { q(f, "[data-testid='question-dock'] form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
	await settle(); await settle();
	const check = f.posts.find((p) => p.url === "/api/chats/one/question-assist")!.body as Record<string, unknown>;
	assert.equal(check.op, "grade");
	assert.deepEqual(check.answer, { text: "1.7 V" });
	assert.equal(check.thinking, "five over three");
	const answer = (f.posts.find((p) => p.url === "/api/chat")!.body as { input: { type: string; answer: Record<string, unknown> } }).input;
	assert.equal(answer.type, "answer");
	assert.equal(answer.answer.correct, true);
	assert.equal(answer.answer.text, "1.7 V");
	assert.equal(answer.answer.thinking, "five over three");
	assert.deepEqual(answer.answer.assist, { grade: { correct: true, feedback: "Within 1%.", model: "cheap:fixture" } });
});

it("a challenge through Chat: Challenge problem invitation; a miss is an attempt in the card and no answer is sent; hints run out at two", async () => {
	const challenge = quiz({ type: "challenge" });
	const missed = (n: number, value: string): QuestionAssistEntry => ({ id: `qa_${n}`, requestId: `r${n}`, toolCallId: "q1", messageId: "lesson", tool: "quiz", op: "grade", at: `2026-01-01T00:00:0${n}.000Z`, model: "cheap:fixture", answer: { answers: [{ index: 1, label: value, value }] }, grade: { correct: false, feedback: "" }, attempt: true, hint: `Nudge ${n}.` });
	const saved: QuestionAssistEntry[] = [];
	const f = await mount(teaching({ name: "quiz", arguments: challenge }), { respond: (url, body) => {
		if (url === "/api/chats/one/question-assist" && body) {
			const entry = missed(saved.length + 1, "ccw");
			saved.push(entry);
			return Response.json({ correct: false, final: false, entry });
		}
		if (url.startsWith("/api/chats/one/question-assist")) return Response.json({ entries: saved });
		return undefined;
	} });
	assert.match(q(f, "[data-testid='teach-check-reveal']")!.textContent!, /Challenge problem/);
	await click(q(f, "[data-testid='teach-check-reveal']")!);
	const option = (label: string) => [...f.document.querySelectorAll<HTMLButtonElement>("[role='radio']")].find((b) => b.textContent?.includes(label))!;
	await click(option("Counter-clockwise"));
	await act(async () => { q(f, "[data-testid='question-dock'] form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
	await settle(); await settle();
	assert.equal(f.posts.filter((p) => p.url === "/api/chat").length, 0, "a miss is not submitted");
	assert.match(q(f, "[data-testid='challenge-attempt']")!.textContent!, /Attempt 1/);
	assert.match(q(f, "[data-testid='challenge-attempt-hint']")!.textContent!, /Nudge 1\./);
	assert.equal(f.document.querySelector("[role='radio'][aria-checked='true']"), null);
	assert.equal(q<HTMLButtonElement>(f, "[data-testid='question-hint-button']")!.disabled, false, "one hint left");
	await click(option("Counter-clockwise"));
	await act(async () => { q(f, "[data-testid='question-dock'] form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
	await settle(); await settle();
	assert.equal(f.document.querySelectorAll("[data-testid='challenge-attempt']").length, 2);
	assert.equal(q<HTMLButtonElement>(f, "[data-testid='question-hint-button']")!.disabled, true, "two hints shown: Hint is spent");
	assert.ok(q(f, "[data-testid='show-answer']"));
});

it("no Hint on a prediction; still Ask teacher", async () => {
	const f = await mount(teaching({ name: "quiz", arguments: quiz({ type: "predict" }) }));
	assert.ok(box(f));
	assert.equal(q(f, "[data-testid='question-hint-button']"), null);
	assert.ok(q(f, "[data-testid='question-ask-button']"));
});

it("ask_user_question gets the box without Hint", async () => {
	const f = await mount(teaching({ name: "ask_user_question", arguments: { question: "Which topic first?", options: [{ label: "Op-amps", value: "op" }, { label: "Filters", value: "f" }] } }));
	assert.ok(box(f));
	assert.equal(q(f, "[data-testid='question-hint-button']"), null);
});

it("an intake session shows no ask box", async () => {
	const f = await mount([assistant("intake", [{ type: "toolCall", id: "a1", name: "ask_user_question", arguments: { question: "What do you study?", options: [{ label: "Physics", value: "p" }, { label: "Maths", value: "m" }] } }])], { kind: "intake" });
	assert.ok(q(f, "[data-testid='question-dock']") ?? q(f, "[data-testid='question-dock-bar']"), "the question itself is up");
	assert.equal(q(f, "[data-testid='question-ask-box']"), null);
});

it("words typed in the composer while the question streamed in move into the box, which takes focus (6.10)", async () => {
	const encoder = new TextEncoder();
	let wire!: ReadableStreamDefaultController<Uint8Array>;
	const stream = new ReadableStream<Uint8Array>({ start(controller) { wire = controller; } });
	const settled = teaching().slice(0, 2);
	const f = await mount(settled, {
		inFlight: true,
		respond: (url) => url === "/api/chats/one/stream" ? new Response(stream, { headers: { "content-type": "text/event-stream" } }) : undefined,
	});
	const event = async (value: unknown) => { await act(async () => { wire.enqueue(encoder.encode(`data: ${JSON.stringify(value)}\n\n`)); }); await settle(); };
	await settle();
	const composer = q(f, "[data-testid='composer'] [data-file-path-input]")!;
	assert.ok(composer, "the composer is up while the teacher writes");
	await act(async () => { composer.focus(); });
	await type(composer, "Does the sign matter here?");
	const { id: _id, ...live } = teaching()[2]! as LhMessage & { id: string };
	await event({ type: "message_start", message: live });
	await event({ type: "message_end", message: live });
	await event({ type: "tool_execution_end", toolCallId: "q1", toolName: "quiz", isError: false, result: { content: [{ type: "text", text: "Question posed" }], details: null } });
	assert.ok(box(f), "the live question is up with its box");
	assert.equal(box(f)!.textContent, "Does the sign matter here?");
	assert.equal(f.document.activeElement, box(f));
	const ask = q<HTMLButtonElement>(f, "[data-testid='question-ask-button']")!;
	assert.equal(ask.disabled, true, "the posing turn has not saved the question yet");
	assert.match(q(f, "[data-testid='question-ask-box']")!.textContent!, /Wait for the teacher to finish/);
	await click(q(f, "[data-testid='teach-check-reveal']")!);
	assert.equal(q<HTMLButtonElement>(f, "[data-testid='question-hint-button']")!.disabled, true, "open, but not saved yet: the server could not see it");
	await act(async () => { wire.enqueue(encoder.encode("data: [DONE]\n\n")); wire.close(); });
	await settle();
});

it("a composer steer that loses the race to the question lands once in the box, focused (stage-1 fallback)", async () => {
	const encoder = new TextEncoder();
	let wire!: ReadableStreamDefaultController<Uint8Array>;
	const stream = new ReadableStream<Uint8Array>({ start(controller) { wire = controller; } });
	let refuse!: (response: Response) => void;
	const f = await mount(teaching().slice(0, 2), {
		inFlight: true,
		respond: (url) => url === "/api/chats/one/stream" ? new Response(stream, { headers: { "content-type": "text/event-stream" } })
			: url === "/api/chats/one/steer" ? new Promise<Response>((resolve) => { refuse = resolve; }) : undefined,
	});
	const event = async (value: unknown) => { await act(async () => { wire.enqueue(encoder.encode(`data: ${JSON.stringify(value)}\n\n`)); }); await settle(); };
	await settle();
	const composer = q(f, "[data-testid='composer'] [data-file-path-input]")!;
	await act(async () => { composer.focus(); });
	await type(composer, "Is it the sign?");
	await key(f, composer, "Enter");
	await settle();
	assert.ok(f.posts.some((p) => p.url === "/api/chats/one/steer"), "sent as a steer while the teacher writes");
	const { id: _id, ...live } = teaching()[2]! as LhMessage & { id: string };
	await event({ type: "message_start", message: live });
	await event({ type: "message_end", message: live });
	await event({ type: "tool_execution_end", toolCallId: "q1", toolName: "quiz", isError: false, result: { content: [{ type: "text", text: "Question posed" }], details: null } });
	assert.equal(box(f)!.textContent, "", "a send on its way is not moved");
	await act(async () => { refuse(new Response("busy", { status: 409 })); });
	await settle();
	assert.equal(box(f)!.textContent, "Is it the sign?", "the refused steer is in the box, once");
	assert.equal(f.document.activeElement, box(f));
	assert.equal(f.posts.filter((p) => p.url === "/api/chat").length, 0, "never posted as plain text");
	await act(async () => { wire.enqueue(encoder.encode("data: [DONE]\n\n")); wire.close(); });
	await settle();
});

it("a refused pause gives everything back: the box text, the picked option and the thinking", async () => {
	const f = await mount(teaching(), { respond: (url) => url === "/api/chat" ? new Response("Retry or discard the broken question first.", { status: 400 }) : undefined });
	await click(q(f, "[data-testid='teach-check-reveal']")!);
	await click(q(f, "[role='radio']")!);
	const picked = q(f, "[role='radio'][aria-checked='true']")!.textContent;
	await type(q(f, "[data-testid='thinking-field'] [data-file-path-input]")!, "My half-formed idea");
	await type(box(f)!, "Is the sign a trick?");
	await key(f, box(f)!, "Enter");
	await settle();
	assert.ok(f.posts.some((p) => p.url === "/api/chat"), "the pause was tried");
	assert.equal(box(f)!.textContent, "Is the sign a trick?");
	assert.equal(q(f, "[role='radio'][aria-checked='true']")?.textContent, picked);
	assert.equal(q(f, "[data-testid='thinking-field'] [data-file-path-input]")!.textContent, "My half-formed idea");
});

it("Tab reaches the box after the reading field (the card waits behind its invitation)", async () => {
	const f = await mount(teaching());
	const reading = q(f, "[data-testid='reading-thinking-field'] [data-file-path-input]")!;
	assert.ok(reading);
	await act(async () => { reading.focus(); });
	for (let i = 0; i < 4 && f.document.activeElement !== box(f); i++) {
		await key(f, f.document.activeElement as HTMLElement, "Tab");
	}
	assert.equal(f.document.activeElement, box(f), "the box is in the page's Tab cycle");
	await key(f, box(f)!, "Tab");
	assert.notEqual(f.document.activeElement, box(f), "Tab leaves the box (no row machine claims it there)");
});

it("an identical re-pose after the aside comes back as he left it: open, the same option (by value), his thinking", async () => {
	const { questionAsideAppends } = await import("../src/core/question-assist.ts");
	const before = teaching();
	const repose = assistant("repose", [{ type: "text", text: "Good question — the sign is the convention. Try it again." }, { type: "toolCall", id: "q2", name: "quiz", arguments: quiz() }]);
	let after: LhMessage[] | null = null;
	const f = await mount(before, {
		respond: (url, body) => {
			if (url === "/api/chats/one" && after) return Response.json({ id: "one", messages: after });
			if (url !== "/api/chat") return undefined;
			const input = (body as { input: { toolCallId: string; text: string; opened: boolean } }).input;
			after = [...before, ...questionAsideAppends({ messages: before }, { type: "question-aside", ...input }), repose];
			const { id: _id, ...live } = repose as LhMessage & { id: string };
			const events = [
				{ type: "message_start", message: live }, { type: "message_end", message: live },
				{ type: "tool_execution_end", toolCallId: "q2", toolName: "quiz", isError: false, result: { content: [{ type: "text", text: "Question posed" }], details: null } },
			];
			return new Response(`${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("")}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
		},
	});
	await click(q(f, "[data-testid='teach-check-reveal']")!);
	const rows = () => [...f.document.querySelectorAll<HTMLElement>("[role='radio']")];
	const pick = rows().find((row) => row.textContent!.includes("Counter-clockwise"))!;
	await click(pick);
	await type(q(f, "[data-testid='thinking-field'] [data-file-path-input]")!, "Opposite, I guess");
	await type(box(f)!, "Why is clockwise positive?");
	await key(f, box(f)!, "Enter");
	await settle(); await settle();
	assert.ok(after, "the aside ran");
	assert.equal(q(f, "[data-testid='teach-check-reveal']"), null, "he had opened it: it returns open");
	const selected = q(f, "[role='radio'][aria-checked='true']");
	assert.ok(selected?.textContent!.includes("Counter-clockwise"), "the same option, whatever its letter now");
	assert.equal(q(f, "[data-testid='thinking-field'] [data-file-path-input]")!.textContent, "Opposite, I guess");
	assert.equal(box(f)!.textContent, "", "the box starts empty on the re-posed question");
});

// ─── highlighting, Mod+J, routing, Tab and restores ─────────────────────────

/** The first text node under `root` whose text includes `needle`. */
function textNode(root: Element | null, needle: string): Text {
	const walk = (node: Node): Text | null => {
		if (node.nodeType === 3 && (node as Text).data.includes(needle)) return node as Text;
		for (const child of Array.from(node.childNodes)) { const found = walk(child); if (found) return found; }
		return null;
	};
	const found = root ? walk(root) : null;
	assert.ok(found, `text "${needle}"`);
	return found;
}
const selectWord = (node: Text, word: string): StubSelectionSpec => {
	const at = node.data.indexOf(word);
	return { start: node, startOffset: at, end: node, endOffset: at + word.length, covered: [node] };
};
const toolbarButton = (f: Fixture, label: string) => [...f.document.querySelectorAll<HTMLButtonElement>("[data-testid='selection-toolbar'] button")].find((button) => button.textContent === label);
const prose = () => q(open!, "[data-source-message-id='lesson']");
/** A lesson with nothing open: the probe done, then plain teaching prose. */
const lessonOnly = (): LhMessage[] => [...teaching().slice(0, 2), { ...assistant("lesson", [{ type: "text", text: "Lesson prose about current." }]), stopReason: "stop" } as unknown as LhMessage];
const withKeys = (url: string) => url === "/api/models" ? Response.json({ providers: [{ id: "fixture", keyPresent: true }], models: [], slots: {} }) : undefined;
async function typeArea(area: HTMLTextAreaElement, text: string) {
	await act(async () => {
		Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(area, text);
		area.dispatchEvent(new window.Event("input", { bubbles: true }));
		// React's input polyfill (active under linkedom) reads the change on a key event.
		area.dispatchEvent(new window.Event("keyup", { bubbles: true }));
	});
}
const bodyOf = (f: Fixture, url: string, index = 0) => f.posts.filter((post) => post.url === url)[index]?.body as Record<string, unknown> | undefined;

it("highlighting the question or an option offers Hint aimed at that part: focus goes, the box text stays, Retry sends it again", async () => {
	let n = 0;
	let fail = true;
	const f = await mount(teaching(), {
		respond: (url, body) => {
			if (url !== "/api/chats/one/question-assist" || !body) return undefined;
			if (fail) { fail = false; return Response.json({ error: "No hint could be produced." }, { status: 502 }); }
			const focus = (body as { focus: QuestionAssistEntry["focus"] }).focus;
			n++;
			const entry: QuestionAssistEntry = { id: `qa_${n}`, requestId: `r${n}`, toolCallId: "q1", messageId: "lesson", tool: "quiz", op: "hint", at: `2026-01-01T00:00:0${n}.000Z`, model: "cheap:fixture", focus, hint: `About the ${focus!.part}.` };
			return Response.json({ entry });
		},
	});
	const stem = () => textNode(q(f, "[data-question-source='question']"), "Which way");
	await f.select(selectWord(stem(), "current"));
	assert.equal(toolbarButton(f, "Hint"), undefined, "behind the reveal the card offers no Hint");
	await click(q(f, "[data-testid='teach-check-reveal']")!);
	await type(box(f)!, "my own words");
	await f.select(selectWord(stem(), "current"));
	await click(toolbarButton(f, "Hint")!);
	await settle();
	const first = bodyOf(f, "/api/chats/one/question-assist")!;
	assert.deepEqual(first.focus, { text: "current", part: "question" });
	assert.equal("request" in first, false, "the box text is not the request of a highlight hint");
	assert.equal(box(f)!.textContent, "my own words", "and stays in the box");
	assert.equal(q(f, "[data-testid='question-hint-error']")!.textContent, "Hint unavailable — try again");
	await click(q(f, "[data-testid='question-hint-retry']")!);
	await settle();
	assert.deepEqual(bodyOf(f, "/api/chats/one/question-assist", 1)!.focus, { text: "current", part: "question" }, "Retry asks about the same part");
	assert.match(q(f, "[data-testid='question-hints']")!.textContent!, /Hint 1.*“current”.*About the question\./s);
	assert.equal(q(f, "[data-testid='question-hint-retry']"), null);
	const counter = textNode(q(f, "[data-question-source='option:ccw']"), "Counter");
	await f.select(selectWord(counter, "Counter"));
	await click(toolbarButton(f, "Hint")!);
	await settle();
	const option = bodyOf(f, "/api/chats/one/question-assist", 2)!;
	assert.deepEqual(option.focus, { text: "Counter", part: "option" });
	assert.equal(f.document.querySelectorAll("[role='radio'][aria-checked='true']").length, 0, "highlighting an option does not pick it");
	assert.equal(box(f)!.textContent, "my own words");
	assert.equal(f.posts.filter((p) => p.url === "/api/chat").length, 0);
});

it("no Hint toolbar on a prediction or on ask_user_question, even with the card open", async () => {
	const cases = [
		{ question: { name: "quiz", arguments: quiz({ type: "predict" }) }, stem: "Which way" },
		{ question: { name: "ask_user_question", arguments: { question: "Which topic first?", options: [{ label: "Op-amps", value: "op" }, { label: "Filters", value: "f" }] } }, stem: "Which topic" },
	];
	for (const { question, stem } of cases) {
		const f = await mount(teaching(question));
		const reveal = q(f, "[data-testid='teach-check-reveal']");
		if (reveal) await click(reveal);
		const node = textNode(q(f, "[data-question-source='question']"), stem);
		assert.equal(node.parentElement!.closest(".invisible"), null, `${question.name}: the card is open`);
		await f.select(selectWord(node, "Which"));
		assert.equal(q(f, "[data-testid='selection-toolbar']"), null, `${question.name}: no Hint on the card`);
		assert.equal(q(f, "[data-question-source^='option:']"), null, `${question.name}: option labels stay plain button text`);
		await f.close(); open = undefined;
	}
});

it("Mod+J with nothing open focuses the composer and never opens the side helper", async () => {
	const f = await mount(lessonOnly());
	await settle();
	assert.equal(box(f), null);
	const event = await key(f, f.document.body as HTMLElement, "j", { code: "KeyJ", ctrlKey: true });
	assert.equal(event.defaultPrevented, true);
	const composer = q(f, "[data-testid='composer'] [data-file-path-input]");
	assert.ok(composer);
	assert.equal(f.document.activeElement, composer);
	assert.equal(q(f, "[data-testid='side-thread-popover']"), null);
});

it("selection Ask with a question open pauses it with the quote; a refused pause gives the box back its own words", async () => {
	const f = await mount(teaching(), { respond: (url) => url === "/api/chat" ? new Response("Refused.", { status: 400 }) : undefined });
	await type(box(f)!, "my box draft");
	await f.select(selectWord(textNode(prose(), "Lesson prose"), "current"));
	assert.ok(toolbarButton(f, "Cite") && toolbarButton(f, "Ask"), "the prose toolbar: Cite and Ask");
	await click(toolbarButton(f, "Ask")!);
	const area = q<HTMLTextAreaElement>(f, "[data-testid='ask-teacher-popover'] textarea")!;
	assert.ok(area, "Ask opens the small popover");
	await typeArea(area, "why this way?");
	await key(f, area, "Enter");
	await settle();
	const input = bodyOf(f, "/api/chat")!.input as Record<string, unknown>;
	assert.equal(input.type, "question-aside");
	assert.equal(input.toolCallId, "q1");
	const [cited] = collectCitations(String(input.text));
	assert.equal(cited?.citation.text, "current");
	assert.equal(cited?.citation.messageId, "lesson");
	assert.ok(String(input.text).endsWith(" why this way?"));
	assert.equal(box(f)!.textContent, "my box draft", "the box's own words, not the popover's");
	assert.ok(q(f, "[data-testid='ask-teacher-popover']"), "a refused send keeps the popover open");
});

it("selection Ask with nothing open sends a normal message with the quote", async () => {
	const f = await mount(lessonOnly(), { respond: (url) => withKeys(url) ?? (url === "/api/chat" ? new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } }) : undefined) });
	await settle();
	await f.select(selectWord(textNode(prose(), "Lesson prose"), "current"));
	await click(toolbarButton(f, "Ask")!);
	const area = q<HTMLTextAreaElement>(f, "[data-testid='ask-teacher-popover'] textarea")!;
	await typeArea(area, "why?");
	await key(f, area, "Enter");
	await settle(); await settle();
	const input = bodyOf(f, "/api/chat")!.input as Record<string, unknown>;
	assert.equal(input.type, "text");
	assert.equal(collectCitations(String(input.text))[0]?.citation.text, "current");
	assert.ok(String(input.text).endsWith(" why?"));
	assert.equal(q(f, "[data-testid='ask-teacher-popover']"), null, "accepted: the popover closes");
});

it("selection Ask names why it can't send: an intake question owns the dock; compaction holds a plain message", async () => {
	const intake = await mount([assistant("lesson", [{ type: "text", text: "Lesson prose about current." }, { type: "toolCall", id: "a1", name: "ask_user_question", arguments: { question: "What do you study?", options: [{ label: "Physics", value: "p" }, { label: "Maths", value: "m" }] } }])], { kind: "intake" });
	await intake.select(selectWord(textNode(prose(), "Lesson prose"), "current"));
	const blocked = toolbarButton(intake, "Answer the open question first");
	assert.ok(blocked?.disabled, "Ask is shown disabled with the reason");
	await intake.close(); open = undefined;
	const f = await mount(lessonOnly(), { compacting: true, respond: withKeys });
	await settle();
	await f.select(selectWord(textNode(prose(), "Lesson prose"), "current"));
	await click(toolbarButton(f, "Ask")!);
	await typeArea(q<HTMLTextAreaElement>(f, "[data-testid='ask-teacher-popover'] textarea")!, "why?");
	assert.equal(q(f, "[data-testid='comment-editor-blocked']")?.textContent, "compacting session…");
	assert.ok(q(f, "[data-testid='comment-editor-save']")!.hasAttribute("disabled"));
});

it("a malformed sibling in the batch: Ask teacher waits for the broken question to be retried or discarded", async () => {
	const messages = teaching();
	const lesson = messages[2] as unknown as { content: unknown[] };
	lesson.content.push({ type: "toolCall", id: "q2", name: "quiz", arguments: { nonsense: true } });
	const f = await mount(messages);
	assert.ok(box(f), "the open question keeps its box");
	await type(box(f)!, "Why?");
	assert.match(q(f, "[data-testid='question-ask-box']")!.textContent!, /Retry or discard the broken question first/);
	assert.equal(q<HTMLButtonElement>(f, "[data-testid='question-ask-button']")!.disabled, true);
});

it("while the session compacts, Ask teacher waits and says so; Hint (no turn) does not", async () => {
	const f = await mount(teaching(), { compacting: true });
	await click(q(f, "[data-testid='teach-check-reveal']")!);
	await type(box(f)!, "Why?");
	assert.match(q(f, "[data-testid='question-ask-box']")!.textContent!, /compacting session…/);
	assert.equal(q<HTMLButtonElement>(f, "[data-testid='question-ask-button']")!.disabled, true);
	await key(f, box(f)!, "Enter");
	assert.equal(f.posts.filter((p) => p.url === "/api/chat").length, 0);
	assert.equal(q<HTMLButtonElement>(f, "[data-testid='question-hint-button']")!.disabled, false);
});

it("Cite never lands in the ask box: it goes to the card's field he used last", async () => {
	const { INSERT_CITATION_EVENT } = await import("../components/path-input.tsx");
	const f = await mount(teaching());
	await click(q(f, "[data-testid='teach-check-reveal']")!);
	const thinking = q(f, "[data-testid='thinking-field'] [data-file-path-input]")!;
	await act(async () => { thinking.focus(); });
	await act(async () => { box(f)!.focus(); });
	// Where Cite sends its chip (the insertion itself needs a real caret API).
	const landed: string[] = [];
	for (const [name, field] of [["thinking", thinking], ["box", box(f)!]] as const) {
		const dispatch = field.dispatchEvent.bind(field);
		field.dispatchEvent = (event: Event) => { if (event.type !== INSERT_CITATION_EVENT) return dispatch(event); landed.push(name); return true; };
	}
	await f.select(selectWord(textNode(prose(), "Lesson prose"), "current"));
	await click(toolbarButton(f, "Cite")!);
	assert.deepEqual(landed, ["thinking"]);
});

/** Where focus goes on each Tab from `start`. */
async function tabs(f: Fixture, start: HTMLElement, count: number): Promise<string[]> {
	const name = (element: Element | null) =>
		element === box(f) ? "box"
		: element?.closest("[data-testid='reading-thinking-field']") ? "reading"
		: element?.hasAttribute("data-kbdrow") ? "row"
		: element?.closest("[data-testid='thinking-field']") ? "thinking"
		: element?.closest("[data-testid='question-dock']") ? "answer"
		: element?.closest("[data-testid='composer']") ? "composer"
		: element?.tagName ?? "none";
	await act(async () => { start.focus(); });
	const seen: string[] = [];
	for (let i = 0; i < count; i++) {
		await key(f, f.document.activeElement as HTMLElement, "Tab");
		seen.push(name(f.document.activeElement));
	}
	return seen;
}

it("Tab order: reading field → box behind the reveal; answer field → box → reading field on a text question", async () => {
	const f = await mount(teaching());
	assert.deepEqual(await tabs(f, q(f, "[data-testid='reading-thinking-field'] [data-file-path-input]")!, 2), ["box", "reading"]);
	await f.close(); open = undefined;
	const explain = await mount(teaching({ name: "explain", arguments: { type: "check", nodeId: "n1", question: "Explain why the current flows clockwise.", correctAnswer: "The source polarity.", explanation: "x" } }));
	await click(q(explain, "[data-testid='teach-check-reveal']")!);
	const answer = q(explain, "[data-testid='question-dock'] [data-file-path-input]")!;
	assert.ok(answer);
	assert.deepEqual(await tabs(explain, answer, 3), ["box", "reading", "answer"]);
});

it("Tab order: an open select question keeps its rows ↔ thinking toggle, so Tab never reaches the box (Mod+J does)", async () => {
	const f = await mount(teaching());
	await click(q(f, "[data-testid='teach-check-reveal']")!);
	assert.deepEqual(await tabs(f, q(f, "[data-testid='thinking-field'] [data-file-path-input]")!, 4), ["row", "thinking", "row", "thinking"]);
});

/** The server side of an aside followed by `repose` (streamed, then saved). */
function reposeAfterAside(before: LhMessage[], repose: LhMessage) {
	const state: { after: LhMessage[] | null; input: Record<string, unknown> | null } = { after: null, input: null };
	const respond = async (url: string, body: unknown) => {
		if (url === "/api/chats/one" && state.after) return Response.json({ id: "one", messages: state.after });
		if (url !== "/api/chat") return undefined;
		const { questionAsideAppends } = await import("../src/core/question-assist.ts");
		const input = (body as { input: { toolCallId: string; text: string; opened: boolean } }).input;
		state.input = input as unknown as Record<string, unknown>;
		state.after = [...before, ...questionAsideAppends({ messages: before }, { type: "question-aside", ...input }), repose];
		const { id: _id, ...live } = repose as LhMessage & { id: string };
		const events = [
			{ type: "message_start", message: live }, { type: "message_end", message: live },
			{ type: "tool_execution_end", toolCallId: "q2", toolName: "quiz", isError: false, result: { content: [{ type: "text", text: "Question posed" }], details: null } },
		];
		return new Response(`${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("")}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
	};
	return { state, respond };
}
async function raiseConfidence(f: Fixture): Promise<string> {
	const before = q(f, "[data-testid='confidence-value']")!.textContent;
	const slider = q(f, "[data-testid='confidence-slider']")!;
	await act(async () => { slider.focus(); });
	await key(f, slider, "ArrowRight");
	await key(f, slider, "ArrowRight");
	const after = q(f, "[data-testid='confidence-value']")!.textContent!;
	assert.notEqual(after, before, "the confidence moved");
	return after;
}

it("confidence survives a refused pause and an identical re-pose", async () => {
	const refused = await mount(teaching(), { respond: (url) => url === "/api/chat" ? new Response("Refused.", { status: 400 }) : undefined });
	await click(q(refused, "[data-testid='teach-check-reveal']")!);
	await click(q(refused, "[role='radio']")!);
	const set = await raiseConfidence(refused);
	await type(box(refused)!, "Is the sign a trick?");
	await key(refused, box(refused)!, "Enter");
	await settle();
	assert.equal(q(refused, "[data-testid='confidence-value']")!.textContent, set, "after the refusal");
	await refused.close(); open = undefined;
	const before = teaching();
	const server = reposeAfterAside(before, assistant("repose", [{ type: "text", text: "Try it again." }, { type: "toolCall", id: "q2", name: "quiz", arguments: quiz() }]));
	const f = await mount(before, { respond: server.respond });
	await click(q(f, "[data-testid='teach-check-reveal']")!);
	await click(q(f, "[role='radio']")!);
	const chosen = await raiseConfidence(f);
	await type(box(f)!, "Why?");
	await key(f, box(f)!, "Enter");
	await settle(); await settle();
	assert.ok(server.state.after, "the aside ran");
	assert.equal(q(f, "[data-testid='confidence-value']")!.textContent, chosen, "on the re-posed question");
});

it("an identical re-pose of a question asked about before it was opened keeps its invitation and the reading notes", async () => {
	const before = teaching();
	const server = reposeAfterAside(before, assistant("repose", [{ type: "text", text: "Here is why." }, { type: "toolCall", id: "q2", name: "quiz", arguments: quiz() }]));
	const f = await mount(before, { respond: server.respond });
	await type(q(f, "[data-testid='reading-thinking-field'] [data-file-path-input]")!, "My reading note");
	await type(box(f)!, "Why?");
	await key(f, box(f)!, "Enter");
	await settle(); await settle();
	assert.equal(server.state.input?.opened, false);
	assert.equal(server.state.input?.readingThinking, "My reading note");
	assert.ok(q(f, "[data-testid='teach-check-reveal']"), "it comes back behind its invitation");
	assert.equal(q(f, "[data-testid='reading-thinking-field'] [data-file-path-input]")!.textContent, "My reading note");
});
