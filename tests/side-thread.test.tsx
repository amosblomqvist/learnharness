import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { createSideQuestionActions, SideThreadBody, SideThreadPopover, sideThreadPlaceholder, type SideThreadHandlers } from "../components/side-thread.tsx";
import type { SideThreadState } from "../components/use-side-thread.ts";

const state: SideThreadState = { threadId: "side_lesson", segmentId: "lesson", messages: [
	{ id: "question", role: "user", text: "Why?", quotes: ["Selected words"], at: "2026-11-05T00:00:01Z" },
	{ id: "answer", role: "assistant", text: "Because it is continuous.", at: "2026-11-05T00:00:02Z" },
], answering: false, streamText: "", mode: "popover", anchor: { kind: "composer" } };
const handlers = { onAsk: async () => true, onStop() {}, onExpand() {}, onFloat() {}, onClose() {} };
const render = (s = state, dictation?: SideThreadHandlers["dictation"], onCurrentStep?: () => void) => parseHTML(`<html><body>${renderToStaticMarkup(<SideThreadBody state={s} dictation={dictation} onCurrentStep={onCurrentStep} {...handlers} />)}</body></html>`).document;

describe("floating/docked raw side conversation", () => {
	it("shows raw questions and replies, with no summary, tutor toggle, or delete action", () => {
		const doc = render();
		assert.equal(doc.querySelector('[data-testid="side-learner-message"]')!.textContent, "Selected wordsWhy?");
		assert.match(doc.querySelector('[data-testid="side-helper-message"]')!.textContent!, /Because it is continuous/);
		assert.equal(doc.querySelector('[data-testid="side-context-status"]'), null);
		assert.ok(doc.querySelector('[data-testid="side-learner-message"]')!.classList.contains("max-w-[70%]"));
		assert.ok(doc.querySelector('[data-testid="side-learner-message"]')!.classList.contains("ml-auto"));
		assert.equal(doc.querySelector('[data-testid="side-helper-message"]')!.classList.contains("bg-muted"), false);
		assert.ok(doc.querySelector('[aria-label="Send side question"]')!.classList.contains("bg-primary"));
		assert.ok(doc.querySelector('[title="Pin to side"] svg.lucide-pin'));
		assert.ok(doc.querySelector('[aria-label="Close side conversation"]'));
		assert.ok(doc.querySelector('[aria-label="Dock side conversation"]'));
		assert.equal(doc.querySelector('[data-testid="side-note"]'), null);
		assert.doesNotMatch(doc.body.textContent!, /Tell tutor|Send to tutor|Delete/);
	});
	it("keeps an old conversation editable without adding a context-status line", () => {
		const doc = render(state, undefined, () => {});
		assert.equal(doc.querySelector('[data-testid="side-context-status"]'), null);
		assert.equal(doc.querySelector('textarea')!.hasAttribute("disabled"), false);
		assert.equal(doc.querySelector('[data-testid="side-current-step"]')!.textContent?.trim(), "Go to current step");
		assert.equal(render().querySelector('[data-testid="side-current-step"]'), null, "current conversations need no navigation row");
	});
	it("offers Stop while streaming, never blocks the main answer, and preserves draft editing", () => {
		const doc = render({ ...state, answering: true, streamText: "Partial helper reply" });
		assert.match(doc.querySelector('[data-testid="side-streaming-answer"]')!.textContent!, /Partial helper reply/);
		assert.ok(doc.querySelector('[aria-label="Stop side answer"]'));
		assert.equal(doc.querySelector('textarea')!.hasAttribute("disabled"), false);
	});
	it("repairs only the arriving helper reply, not finished or stopped history", () => {
		const text = "a **bold";
		const reply = { id: "partial", role: "assistant" as const, text, at: "" };
		const live = render({ ...state, messages: [...state.messages, reply], answering: true, streamText: text });
		assert.equal(live.querySelector('[data-testid="side-streaming-answer"] strong')?.textContent, "bold");
		assert.equal(live.querySelectorAll('[data-testid="side-helper-message"] strong').length, 0);
		assert.equal([...live.querySelectorAll('[data-testid="side-helper-message"]')].at(-1)?.textContent, text);
		const stopped = render({ ...state, messages: [...state.messages, { ...reply, stopped: true }] });
		assert.equal(stopped.querySelector('[data-testid="side-streaming-answer"]'), null);
		assert.equal(stopped.querySelectorAll('[data-testid="side-helper-message"] strong').length, 0);
		assert.ok(stopped.body.textContent?.includes(text));
	});
	it("can return a docked conversation to its floating window", () => {
		const doc = render({ ...state, mode: "panel" });
		assert.ok(doc.querySelector('[aria-label="Float side conversation"]'));
		assert.ok(doc.querySelector('[title="Unpin to float"] svg.lucide-pin-off'));
	});
	it("places the side microphone inside the input and uses the error token while recording", () => {
		const dictation = { phase: "idle" as const, active: false, blocked: false, error: null, toggle() {}, finish: async () => {} };
		const idle = render(state, dictation);
		assert.ok(idle.querySelector("textarea")!.parentElement!.querySelector('[aria-label="Start side dictation"]'));
		const active = render(state, { ...dictation, phase: "recording", active: true });
		assert.equal(active.querySelector('[data-testid="side-dictation-toggle"]')!.getAttribute("aria-pressed"), "true");
		assert.ok(active.querySelector('[data-testid="side-dictation-toggle"]')!.classList.contains("text-error"));
	});
	it("keeps failed partial replies and offers an explicit retry", () => {
		const doc = render({ ...state, messages: [...state.messages, { id: "failed", role: "assistant", text: "Partial…", error: "Request failed", at: "" }] });
		assert.match(doc.body.textContent!, /Partial…/);
		assert.match(doc.querySelector('[role="alert"]')!.textContent!, /Request failed/);
		assert.ok(Array.from(doc.querySelectorAll("button")).some((button) => button.textContent === "Retry answer"));
	});
	it("uses short contextual placeholders without a create-new-thread limit", () => {
		assert.equal(sideThreadPlaceholder({ ...state, messages: [] }), "Ask a side question…");
		assert.equal(sideThreadPlaceholder(state), "Ask a follow-up…");
		assert.equal(sideThreadPlaceholder({ ...state, pendingPassage: { text: "Quote", sourceMessageId: "lesson" } }), "Ask about this passage…");
	});
});

describe("side entry points", () => {
	it("has one quiet selection Ask action, independent of whether a companion is already open", () => {
		const actions = createSideQuestionActions({ open() {} });
		assert.deepEqual(actions.map((action) => action.label), ["Ask"]);
		assert.equal(actions[0]!.visible({ messageId: "lesson", range: render().createRange(), selector: { text: "Words", start: 0, end: 5, prefix: "", suffix: "" } }), true);
	});
});

describe("SideThreadPopover resize handles and overflow", () => {
	it("keeps overflow-visible, zIndex 60, body as first child, and border-straddling -1.5 resize handles", () => {
		const doc = parseHTML(`<html><body>${renderToStaticMarkup(
			<SideThreadPopover state={state} chatId="chat_1" composer={() => null} {...handlers} />,
		)}</body></html>`).document;
		const popover = doc.querySelector<HTMLElement>('[data-testid="side-thread-popover"]')!;
		assert.ok(popover, "popover must render");
		const classes = popover.getAttribute("class")!.split(/\s+/);
		assert.ok(classes.includes("overflow-visible"), `expected overflow-visible in: ${classes.join(" ")}`);
		assert.ok(!classes.includes("overflow-hidden"), `must not contain overflow-hidden in: ${classes.join(" ")}`);
		assert.equal(popover.style.zIndex, "60");
		assert.equal(popover.firstElementChild?.getAttribute("data-testid"), "side-thread");

		const handles = Array.from(popover.querySelectorAll<HTMLElement>("[data-side-resize]"));
		assert.equal(handles.length, 8);
		const byEdge = new Map(handles.map((el) => [el.getAttribute("data-side-resize")!, el.getAttribute("class")!.split(/\s+/)]));
		const forbidden = new Set(["top-0", "bottom-0", "left-0", "right-0"]);
		for (const [edge, tokens] of byEdge) {
			for (const token of tokens) {
				assert.ok(!forbidden.has(token), `handle ${edge} must not use ${token}`);
			}
			assert.ok(tokens.some((t) => t.endsWith("-1.5")), `handle ${edge} must use -1.5 border-straddling offset: ${tokens.join(" ")}`);
		}
		assert.ok(byEdge.get("n")!.includes("inset-x-1.5") && byEdge.get("n")!.includes("-top-1.5"));
		assert.ok(byEdge.get("s")!.includes("inset-x-1.5") && byEdge.get("s")!.includes("-bottom-1.5"));
		assert.ok(byEdge.get("w")!.includes("inset-y-1.5") && byEdge.get("w")!.includes("-left-1.5"));
		assert.ok(byEdge.get("e")!.includes("inset-y-1.5") && byEdge.get("e")!.includes("-right-1.5"));
		assert.ok(byEdge.get("nw")!.includes("-left-1.5") && byEdge.get("nw")!.includes("-top-1.5"));
		assert.ok(byEdge.get("ne")!.includes("-right-1.5") && byEdge.get("ne")!.includes("-top-1.5"));
		assert.ok(byEdge.get("sw")!.includes("-bottom-1.5") && byEdge.get("sw")!.includes("-left-1.5"));
		assert.ok(byEdge.get("se")!.includes("-bottom-1.5") && byEdge.get("se")!.includes("-right-1.5"));
	});
});
