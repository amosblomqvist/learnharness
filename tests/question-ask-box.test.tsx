import React, { act, useCallback, useState } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { QuestionAskBox } from "../components/question-ask-box.tsx";
import { QuestionHints, HINT_LIST_SCROLL_AFTER } from "../components/question-hints.tsx";
import { HINT_REQUEST_TOO_LONG, HINT_UNAVAILABLE, hintableQuestion, hintErrorText, useQuestionAssist, type QuestionAssistApi, type QuestionAssistView } from "../components/use-question-assist.ts";
import {
	AskTeacherPopover, askMessageWithQuote, createAskTeacherAction, selectionAskBlocked,
	ASK_BROKEN_QUESTION_FIRST, ASK_OPEN_QUESTION_FIRST, type AskTarget,
} from "../components/ask-teacher-popover.tsx";
import { CitationCommentEditor } from "../components/citation-comment-editor.tsx";
import { appendToPrimaryInput, useDictationTarget } from "../components/dictation.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { collectCitations, HINT_REQUEST_MAX, HINT_WORKING_MAX, type QuestionAssistEntry } from "../src/core/index.ts";
import type { QuestionHintRequest, QuestionHintResult } from "../components/session-core.ts";
import { installModalDom } from "./modal-dom.ts";
import { LABEL_DRAG_MIN_PX } from "../components/option-label-select.ts";

let root: Root | undefined;
let cleanup: (() => void) | undefined;
function fixture() {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	Object.assign(dom.window, { getSelection: () => ({ anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0, rangeCount: 0 }) });
	const globals = {
		React, window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
		MutationObserver: dom.window.MutationObserver, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
		ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	const restoreModalDom = installModalDom(dom);
	root = createRoot(dom.document.getElementById("root")!);
	cleanup = () => {
		restoreModalDom();
		for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
	};
	const render = (node: React.ReactNode) => act(async () => root!.render(<InteractionLayersProvider>{node}</InteractionLayersProvider>));
	const event = async (target: EventTarget, type: string, extra: Record<string, unknown> = {}) => {
		const e = Object.assign(new dom.window.Event(type, { bubbles: true, cancelable: true }), extra);
		await act(async () => { target.dispatchEvent(e); });
		return e;
	};
	return { dom, render, event };
}
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; cleanup?.(); cleanup = undefined; });
const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid='${id}']`)!;
const field = () => document.querySelector<HTMLElement>("[data-testid='question-ask-box'] [data-file-path-input]")!;

const baseBox = {
	value: "", revision: 0, onChange() {}, canHint: true, hintEnabled: true, hintPending: false,
	askDisabledReason: null, onAsk() {}, onHint() {},
} satisfies React.ComponentProps<typeof QuestionAskBox>;

describe("QuestionAskBox", () => {
	it("owns dictation only while focused; the card's field takes it back on blur", async () => {
		const f = fixture();
		const card: string[] = [];
		let box = "";
		function Host() {
			const [focused, setFocused] = useState(false);
			// The card claims while the box does not (DockOverlay's negated claim).
			useDictationTarget(useCallback((text: string) => { card.push(text); }, []), !focused);
			return <QuestionAskBox {...baseBox} onChange={(v) => { box = v; }} onFocusChange={setFocused} />;
		}
		await f.render(<Host />);
		await act(async () => { appendToPrimaryInput("for the card"); });
		assert.deepEqual(card, ["for the card"]);
		await act(async () => { field().focus(); });
		await act(async () => { appendToPrimaryInput("into the box"); });
		assert.equal(box, "into the box");
		await f.event(field(), "focusout");
		await act(async () => { appendToPrimaryInput("card again"); });
		assert.deepEqual(card, ["for the card", "card again"]);
	});

	it("pressing Ask keeps focus in the box, so a dictated tail lands in the text that is sent", async () => {
		const f = fixture();
		let sent: string | null = null;
		function Host() {
			const [text, setText] = useState("");
			const ref = React.useRef(text);
			return <QuestionAskBox {...baseBox} value="Why" onChange={(v) => { ref.current = v; setText(v); }} onAsk={() => { sent = ref.current; }} />;
		}
		await f.render(<Host />);
		await act(async () => { field().focus(); });
		const down = await f.event(get("question-ask-button"), "pointerdown");
		const mouse = await f.event(get("question-ask-button"), "mousedown");
		assert.equal(down.defaultPrevented && mouse.defaultPrevented, true, "no blur, no lost claim");
		assert.equal(document.activeElement, field());
		await act(async () => { appendToPrimaryInput("does it flow?"); });
		await f.event(get("question-ask-button"), "click");
		assert.equal(sent, "Why does it flow?");
	});

	it("Hint works with an empty box; Ask needs words", async () => {
		const f = fixture();
		let hints = 0, asks = 0;
		await f.render(<QuestionAskBox {...baseBox} onHint={() => { hints++; }} onAsk={() => { asks++; }} />);
		assert.equal(get("question-hint-button").hasAttribute("disabled"), false);
		assert.ok(get("question-ask-button").hasAttribute("disabled"));
		await f.event(get("question-hint-button"), "click");
		assert.equal(hints, 1);
		assert.equal(asks, 0);
		assert.equal(field().getAttribute("aria-label"), "Ask the teacher about this question");
		assert.match(get("question-ask-box").textContent!, /Ask teacher/);
	});

	it("a new revision replaces the draft; only a focus token that changes while mounted takes focus", async () => {
		const f = fixture();
		await f.render(<QuestionAskBox {...baseBox} value="first" revision={1} focusToken={3} />);
		assert.equal(field().textContent, "first");
		assert.notEqual(document.activeElement, field(), "mounting never steals focus");
		await f.render(<QuestionAskBox {...baseBox} value="moved in" revision={2} focusToken={4} />);
		assert.equal(field().textContent, "moved in");
		assert.equal(document.activeElement, field());
	});
});

const entry = (over: Partial<QuestionAssistEntry> = {}): QuestionAssistEntry => ({
	id: "qa_1", requestId: "r1", toolCallId: "q1", messageId: "m1", tool: "quiz", op: "hint", at: "2026-01-01T00:00:01.000Z", model: "cheap:x", hint: "Look at the sign.", ...over,
});

describe("QuestionHints", () => {
	const doc = (node: React.ReactNode) => parseHTML(`<html><body>${renderToStaticMarkup(node)}</body></html>`).document;
	it("renders nothing with nothing to say", () => {
		assert.equal(renderToStaticMarkup(<QuestionHints hints={[]} pending={false} error={null} />), "");
	});
	it("numbers hints, quotes what each was aimed at, and scrolls after three", () => {
		const three = [entry(), entry({ id: "qa_2", focus: { text: "the feedback term", part: "question" } }), entry({ id: "qa_3", request: "Where do I start?" })];
		const d = doc(<QuestionHints hints={three} pending={false} error={null} />);
		assert.deepEqual([...d.querySelectorAll("[data-testid='question-hint'] > div:first-child")].map((n) => n.textContent), ["Hint 1", "Hint 2", "Hint 3"]);
		assert.deepEqual([...d.querySelectorAll("[data-testid='question-hint-about']")].map((n) => n.textContent), ["“the feedback term”", "Where do I start?"]);
		assert.equal(d.querySelector("[data-testid='question-hints-list']")!.hasAttribute("data-scrolls"), false);
		const four = [...three, entry({ id: "qa_4" })];
		assert.equal(HINT_LIST_SCROLL_AFTER, 3);
		assert.ok(doc(<QuestionHints hints={four} pending={false} error={null} />).querySelector("[data-testid='question-hints-list'][data-scrolls]"));
	});
	it("shows the request in flight, then the error, with Retry only when offered", () => {
		assert.match(doc(<QuestionHints hints={[]} pending error={null} />).body.textContent!, /Getting a hint…/);
		const failed = doc(<QuestionHints hints={[]} pending={false} error={HINT_UNAVAILABLE} />);
		assert.equal(failed.querySelector("[data-testid='question-hint-error']")!.textContent, "Hint unavailable — try again");
		assert.equal(failed.querySelector("[data-testid='question-hint-retry']"), null);
		const retry = doc(<QuestionHints hints={[]} pending={false} error={HINT_UNAVAILABLE} onRetry={() => {}} />);
		assert.equal(retry.querySelector("[data-testid='question-hint-retry']")!.textContent, "Retry");
		assert.equal(doc(<QuestionHints hints={[]} pending error={HINT_UNAVAILABLE} onRetry={() => {}} />).querySelector("[data-testid='question-hint-retry']"), null, "not while a request runs");
	});
});

describe("hint eligibility and errors", () => {
	it("matches the server: checks in the teaching phase, never predictions, probes, recall or ask_user_question", () => {
		assert.equal(hintableQuestion("quiz", { type: "check" }, "teach"), true);
		assert.equal(hintableQuestion("explain", {}, "teach"), true);
		assert.equal(hintableQuestion("quiz", { type: "predict" }, "teach"), false);
		assert.equal(hintableQuestion("explain", { type: "predict" }, "teach"), false);
		assert.equal(hintableQuestion("quiz", { type: "check" }, "probe"), false);
		assert.equal(hintableQuestion("probe", {}, "teach"), false);
		assert.equal(hintableQuestion("recall", {}, "teach"), false);
		assert.equal(hintableQuestion("ask_user_question", {}, "teach"), false);
	});
	it("a leak-guard or model failure, a busy helper or the network read as the retry; a refused setup names itself", () => {
		assert.equal(hintErrorText({ ok: false, status: 502, error: "No hint could be produced." }), HINT_UNAVAILABLE);
		assert.equal(hintErrorText({ ok: false, status: 409, error: "busy", code: "assist-busy" }), HINT_UNAVAILABLE);
		assert.equal(hintErrorText({ ok: false, status: 0, error: "Failed to fetch" }), HINT_UNAVAILABLE);
		assert.equal(hintErrorText({ ok: false, status: 503, error: "Choose a cheap model first." }), "Choose a cheap model first.");
		assert.equal(hintErrorText({ ok: false, status: 400, error: "Hints are offered in the teaching phase only." }), "Hints are offered in the teaching phase only.");
	});
});

describe("useQuestionAssist", () => {
	function api(saved: QuestionAssistEntry[], answer: (req: QuestionHintRequest) => Promise<QuestionHintResult>) {
		const calls = { fetches: 0, fed: [] as (readonly QuestionAssistEntry[])[], requests: [] as QuestionHintRequest[] };
		const value: QuestionAssistApi = {
			async fetchQuestionAssists() { calls.fetches++; return saved; },
			setQuestionAssists(entries) { calls.fed.push(entries); },
			requestQuestionHint(req) { calls.requests.push(req); return answer(req); },
		};
		return { value, calls };
	}
	async function mountHook(a: QuestionAssistApi, target: { toolCallId: string; messageId: string } | null) {
		const f = fixture();
		const view: { current: QuestionAssistView | null } = { current: null };
		function Probe({ t }: { t: typeof target }) { view.current = useQuestionAssist("chat", a, t); return null; }
		await f.render(<Probe t={target} />);
		return { view, rerender: (t: typeof target) => f.render(<Probe t={t} />) };
	}

	it("reads this call's saved hints (oldest first), never another call's or message's, nor grades", async () => {
		const saved = [
			entry({ id: "b", at: "2026-01-01T00:00:02.000Z", hint: "Second." }),
			entry({ id: "a", at: "2026-01-01T00:00:01.000Z", hint: "First." }),
			entry({ id: "other-call", toolCallId: "q2" }),
			entry({ id: "older-message", messageId: "m0" }),
			entry({ id: "grade", op: "grade", hint: undefined }),
		];
		const { value } = api(saved, async () => ({ ok: false, status: 0, error: "x" }));
		const { view } = await mountHook(value, { toolCallId: "q1", messageId: "m1" });
		assert.deepEqual(view.current!.hints.map((h) => h.id), ["a", "b"]);
	});

	it("a hint is added and fed to the session; a 502 shows the retry; a closed question re-reads instead", async () => {
		let next: QuestionHintResult = { ok: true, entry: entry({ id: "new", request: "why?" }) };
		const { value, calls } = api([], async () => next);
		const { view } = await mountHook(value, { toolCallId: "q1", messageId: "m1" });
		let ok = false;
		await act(async () => { ok = await view.current!.requestHint({ request: "why?", working: "I think…" }); });
		assert.equal(ok, true);
		assert.equal(calls.requests[0]!.toolCallId, "q1");
		assert.equal(calls.requests[0]!.request, "why?");
		assert.equal(calls.requests[0]!.working, "I think…");
		assert.match(calls.requests[0]!.requestId, /^qh_/);
		assert.deepEqual(view.current!.hints.map((h) => h.id), ["new"]);
		assert.deepEqual(calls.fed.at(-1)!.map((h) => h.id), ["new"]);
		next = { ok: false, status: 502, error: "No hint could be produced." };
		await act(async () => { await view.current!.requestHint({}); });
		assert.equal(view.current!.hintError, HINT_UNAVAILABLE);
		assert.equal(view.current!.pendingHint, false);
		const fetchesBefore = calls.fetches;
		next = { ok: false, status: 409, error: "gone", code: "question-not-pending" };
		await act(async () => { await view.current!.requestHint({}); });
		assert.equal(view.current!.hintError, null, "nothing to retry: the question is no longer open");
		assert.ok(calls.fetches > fetchesBefore);
	});

	it("keeps a request within the server's limits: a too-long request is his to shorten, long working sends its latest part", async () => {
		const { value, calls } = api([], async () => ({ ok: true, entry: entry({ id: "new" }) }));
		const { view } = await mountHook(value, { toolCallId: "q1", messageId: "m1" });
		let ok = true;
		await act(async () => { ok = await view.current!.requestHint({ request: "x".repeat(HINT_REQUEST_MAX + 1) }); });
		assert.equal(ok, false);
		assert.equal(calls.requests.length, 0, "never sent (the server would answer 'request is too long.')");
		assert.equal(view.current!.hintError, HINT_REQUEST_TOO_LONG);
		assert.equal(HINT_REQUEST_TOO_LONG, "Hint requests can contain up to 2,000 characters.");
		const working = `${"a".repeat(HINT_WORKING_MAX)}tail`;
		await act(async () => { ok = await view.current!.requestHint({ request: "x".repeat(HINT_REQUEST_MAX), working }); });
		assert.equal(ok, true);
		assert.equal(calls.requests[0]!.working!.length, HINT_WORKING_MAX);
		assert.ok(calls.requests[0]!.working!.endsWith("tail"), "the latest of his working goes");
		assert.equal(view.current!.hintError, null);
	});

	it("a hint that returns after the question changed is dropped (the server keeps what it keeps)", async () => {
		let release!: (result: QuestionHintResult) => void;
		const { value } = api([], () => new Promise((resolve) => { release = resolve; }));
		const { view, rerender } = await mountHook(value, { toolCallId: "q1", messageId: "m1" });
		let pending!: Promise<boolean>;
		await act(async () => { pending = view.current!.requestHint({}); });
		assert.equal(view.current!.pendingHint, true);
		await rerender({ toolCallId: "q2", messageId: "m2" });
		let ok = true;
		await act(async () => { release({ ok: true, entry: entry({ id: "late" }) }); ok = await pending; });
		assert.equal(ok, false);
		assert.deepEqual(view.current!.hints, []);
		assert.equal(view.current!.pendingHint, false);
	});
});

describe("selection Ask", () => {
	const capture = (text: string) => ({ messageId: "lesson", range: { cloneRange() { return this; } } as unknown as Range, selector: { text, start: 4, end: 4 + text.length, prefix: "The ", suffix: " flows" } });

	it("is always the main teacher: shown with Cite's length rule, disabled while something else owns the dock", () => {
		let blocked: string | null = null;
		let opened: AskTarget | null = null;
		const action = createAskTeacherAction({ chatId: "chat", availability: { blocked: () => blocked }, open: (t) => { opened = t; } });
		assert.equal(action.label, "Ask");
		assert.equal(action.ariaLabel, "Ask the teacher about this selection");
		assert.equal(action.visible(capture("current")), true);
		assert.equal(action.disabledLabel!(capture("x".repeat(8_001))), "Shorten selection");
		assert.equal(action.disabledLabel!(capture("current")), null);
		blocked = ASK_OPEN_QUESTION_FIRST;
		assert.equal(action.disabledLabel!(capture("current")), "Answer the open question first");
		assert.equal(action.onSelect(capture("current")), true);
		assert.deepEqual({ ...opened!.citation }, { version: 1, chatId: "chat", messageId: "lesson", text: "current", start: 4, end: 11, prefix: "The ", suffix: " flows" });
	});

	it("routes by what owns the dock", () => {
		const page = { otherDockOwner: false, builtinPending: false, askBox: false, malformedSibling: false };
		assert.equal(selectionAskBlocked(page), null, "nothing open: a plain message with the quote");
		assert.equal(selectionAskBlocked({ ...page, builtinPending: true, askBox: true }), null, "an aside on the open question");
		assert.equal(selectionAskBlocked({ ...page, otherDockOwner: true }), ASK_OPEN_QUESTION_FIRST, "plugin question or practice problem");
		assert.equal(selectionAskBlocked({ ...page, builtinPending: true }), ASK_OPEN_QUESTION_FIRST, "an intake question has no box");
		assert.equal(selectionAskBlocked({ ...page, builtinPending: true, askBox: true, malformedSibling: true }), ASK_BROKEN_QUESTION_FIRST);
	});

	it("sends the quote's citation link, then his words", () => {
		const citation = { version: 1 as const, chatId: "chat", messageId: "lesson", text: "current", start: 4, end: 11, prefix: "The ", suffix: " flows" };
		const message = askMessageWithQuote(citation, "  why this way?  ");
		assert.ok(message.endsWith(" why this way?"));
		const [found] = collectCitations(message);
		assert.equal(found?.citation.text, "current");
	});

	it("reuses Cite's field: Send needs words and says why it is off", () => {
		const html = renderToStaticMarkup(<CitationCommentEditor initial="" requireText blocked="Wait for the teacher to finish"
			copy={{ label: "Ask", description: "d", placeholder: "Ask the teacher about this…", save: "Send", tooLong: "t", shorten: "s" }}
			onDraftChange={() => {}} onSave={() => {}} onCancel={() => {}} />);
		const d = parseHTML(`<html><body>${html}</body></html>`).document;
		assert.equal(d.querySelector("textarea")!.getAttribute("placeholder"), "Ask the teacher about this…");
		assert.equal(d.querySelector("[data-testid='comment-editor-save']")!.textContent, "Send");
		assert.ok(d.querySelector("[data-testid='comment-editor-save']")!.hasAttribute("disabled"));
		assert.equal(d.querySelector("[data-testid='comment-editor-blocked']")!.textContent, "Wait for the teacher to finish");
	});

	it("the popover: Enter sends his words and closes on acceptance; Esc closes and discards", async () => {
		const f = fixture();
		const anchor = document.createElement("p"); anchor.textContent = "The current flows"; document.body.append(anchor);
		const range = { commonAncestorContainer: anchor, getClientRects: () => [], getBoundingClientRect: () => ({ top: 0, bottom: 10, left: 0, right: 10, width: 10, height: 10 }) } as unknown as Range;
		const target: AskTarget = { citation: { version: 1, chatId: "chat", messageId: "lesson", text: "current", start: 4, end: 11, prefix: "The ", suffix: " flows" }, range };
		const sent: string[] = [];
		let closes = 0;
		const popover = (blocked: string | null) => <AskTeacherPopover target={target} blocked={blocked} onSend={(q) => { sent.push(q); return true; }} onClose={() => { closes++; }} />;
		await f.render(popover(null));
		assert.equal(get("ask-teacher-quote").textContent, "current");
		const area = document.querySelector<HTMLTextAreaElement>("[data-testid='ask-teacher-popover'] textarea")!;
		assert.equal(area.getAttribute("aria-label"), "Ask the teacher about this selection");
		await f.event(area, "keydown", { key: "Enter" });
		assert.deepEqual(sent, [], "an empty question sends nothing");
		await act(async () => {
			Object.getOwnPropertyDescriptor(f.dom.window.HTMLTextAreaElement.prototype, "value")!.set!.call(area, "why this way?");
			area.dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
			// React's input polyfill (active under linkedom) reads the change on a key event.
			area.dispatchEvent(new f.dom.window.Event("keyup", { bubbles: true }));
		});
		await f.event(area, "keydown", { key: "Enter" });
		assert.deepEqual(sent, ["why this way?"]);
		assert.equal(closes, 1);
		await f.event(area, "keydown", { key: "Escape" });
		assert.equal(closes, 2, "Esc closes; what was typed is gone with the popover");
		assert.deepEqual(sent, ["why this way?"]);
		await f.event(area, "pointerdown");
		assert.equal(closes, 2, "a press inside keeps it open");
		await f.event(anchor, "pointerdown");
		assert.equal(closes, 3, "a click away discards it, like Esc");
	});
});

describe("QuestionDock highlight sources (highlight-to-hint)", () => {
	const quizInput = { question: "Which way?", details: "A loop with one source.", options: [{ label: "Clockwise", value: "cw" }, { label: "Counter", value: "ccw" }], correctAnswer: "cw", explanation: "x" };
	async function dock(f: ReturnType<typeof fixture>, onQuestionRoot?: (element: HTMLElement | null) => void, multiSelect = false) {
		const { QuestionDock } = await import("../components/question-dock.tsx");
		await f.render(<QuestionDock toolName="quiz" toolCallId="q" input={{ ...quizInput, ...(multiSelect ? { multiSelect: true, correctAnswer: ["cw"] } : {}) } as never} expanded onExpand={() => {}} onSubmit={() => {}} dictationClaim={false} onQuestionRoot={onQuestionRoot} />);
	}
	const checked = () => [...document.querySelectorAll("[role='radio'], [role='checkbox']")].map((row) => row.getAttribute("aria-checked"));

	it("marks the stem and details always; option labels only for a card the hint toolbar watches", async () => {
		const f = fixture();
		await dock(f);
		assert.equal(document.querySelector("[data-question-source='question']")?.getAttribute("data-question-source-part"), "question");
		assert.ok(document.querySelector("[data-question-source='context']"));
		assert.equal(document.querySelector("[data-question-source^='option:']"), null, "unwatched: option labels stay plain button text");
		let rootElement: HTMLElement | null = null;
		await dock(f, (element) => { rootElement = element; });
		assert.ok(rootElement, "the card reports its root (the toolbar's viewport)");
		const labels = [...document.querySelectorAll("[data-question-source^='option:']")];
		assert.deepEqual(labels.map((label) => label.getAttribute("data-question-source")).sort(), ["option:ccw", "option:cw"], "one source per option, by value");
		assert.ok(labels.every((label) => label.getAttribute("data-question-source-part") === "option" && label.className.includes("select-text")));
	});

	/** The window's selection, as Chrome reports it at each step of a press. */
	function selectionStub(f: ReturnType<typeof fixture>) {
		let current: { node: Node; from: number; to: number } | null = null;
		let cleared = 0;
		Object.assign(f.dom.window, {
			getSelection: () => current
				? { isCollapsed: false, rangeCount: 1, anchorNode: current.node, anchorOffset: current.from, focusNode: current.node, focusOffset: current.to, toString: () => (current!.node.textContent ?? "").slice(current!.from, current!.to), removeAllRanges: () => { current = null; cleared++; } }
				: { isCollapsed: true, rangeCount: 0, anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0, toString: () => "", removeAllRanges: () => { cleared++; } },
		});
		return { select(node: Node | null, from = 0, to = 0) { current = node ? { node, from, to } : null; }, get cleared() { return cleared; } };
	}

	it("a drag that selects label text does not toggle the option; a plain click, a double click and a keyboard press do", async () => {
		const f = fixture();
		await dock(f, () => {}, true);
		const label = document.querySelector<HTMLElement>("[data-question-source^='option:']")!;
		const row = label.closest<HTMLElement>("[role='checkbox']")!;
		const text = label.querySelector("p")?.firstChild ?? label.firstChild!;
		const selection = selectionStub(f);
		const press = async (from: { x: number }, to: { x: number }, selectAt: [number, number] | null, detail = 1) => {
			await f.event(label, "pointerdown", { button: 0, clientX: from.x, clientY: 10 });
			selection.select(selectAt && text, ...(selectAt ?? [0, 0]));
			await f.event(label, "click", { detail, clientX: to.x, clientY: 10 });
		};
		await press({ x: 10 }, { x: 60 }, [0, 5]);
		assert.deepEqual(checked(), ["false", "false"], "the drag selected 'Clock'; the row kept its state");
		selection.select(null);
		await press({ x: 10 }, { x: 10 }, null);
		assert.equal(row.getAttribute("aria-checked"), "true", "a plain click still picks the option");
		await press({ x: 10 }, { x: 60 }, [0, 5], 2);
		assert.equal(row.getAttribute("aria-checked"), "false", "the second click of a double click toggles as before");
		await f.event(label, "click", { detail: 0 });
		assert.equal(row.getAttribute("aria-checked"), "true", "keyboard activation (detail 0) toggles even with label text selected");
	});

	it("a click into a selection already there picks the option (Chrome keeps it through that click)", async () => {
		const f = fixture();
		await dock(f, () => {}, true);
		const label = document.querySelector<HTMLElement>("[data-question-source^='option:']")!;
		const row = label.closest<HTMLElement>("[role='checkbox']")!;
		const text = label.querySelector("p")?.firstChild ?? label.firstChild!;
		const selection = selectionStub(f);
		selection.select(text, 0, 5);
		await f.event(label, "pointerdown", { button: 0, clientX: 20, clientY: 10 });
		await f.event(label, "click", { detail: 1, clientX: 20, clientY: 10 });
		assert.equal(row.getAttribute("aria-checked"), "true", "the selection was not this press's doing");
	});

	it("a selection elsewhere when the press began does not hide a new drag in the label", async () => {
		const f = fixture();
		await dock(f, () => {}, true);
		const label = document.querySelector<HTMLElement>("[data-question-source^='option:']")!;
		const stem = document.querySelector("[data-question-source='question'] p")?.firstChild ?? document.querySelector("[data-question-source='question']")!.firstChild!;
		const text = label.querySelector("p")?.firstChild ?? label.firstChild!;
		const selection = selectionStub(f);
		selection.select(stem, 0, 5);
		await f.event(label, "pointerdown", { button: 0, clientX: 10, clientY: 10 });
		selection.select(text, 0, 5);
		await f.event(label, "click", { detail: 1, clientX: 50, clientY: 10 });
		assert.deepEqual(checked(), ["false", "false"]);
	});

	it("a press that wobbles onto one character is a click: the option toggles and the stray character is let go", async () => {
		const f = fixture();
		await dock(f, () => {}, true);
		const label = document.querySelector<HTMLElement>("[data-question-source^='option:']")!;
		const row = label.closest<HTMLElement>("[role='checkbox']")!;
		const text = label.querySelector("p")?.firstChild ?? label.firstChild!;
		const selection = selectionStub(f);
		await f.event(label, "pointerdown", { button: 0, clientX: 20, clientY: 10 });
		selection.select(text, 2, 3);
		await f.event(label, "click", { detail: 1, clientX: 24, clientY: 10 });
		assert.equal(row.getAttribute("aria-checked"), "true");
		assert.equal(selection.cleared, 1, "no Hint is offered on an accidental character");
		await f.event(label, "pointerdown", { button: 0, clientX: 20, clientY: 10 });
		selection.select(text, 2, 3);
		await f.event(label, "click", { detail: 1, clientX: 20 + LABEL_DRAG_MIN_PX, clientY: 10 });
		assert.equal(row.getAttribute("aria-checked"), "true", "a deliberate drag over one character keeps the row as it was");
	});
});
