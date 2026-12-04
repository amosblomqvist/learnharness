/**
 * The teaching assistant in the browser: the render-failure reporter
 * (components/render-failure-report.tsx: one report per block, batched) and
 * the card (components/artifacts/assistant-check-card.tsx: what each state
 * says and which buttons it offers). Static render, no DOM.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { AssistantCheckCard, sendableFindings } from "../components/artifacts/assistant-check-card.tsx";
import { createRenderFailureReporter } from "../components/render-failure-report.tsx";
import type { AssistantCheckView, RenderFailure } from "../src/core/index.ts";

const tikz: RenderFailure = { kind: "code-block", language: "tikz", source: "\\draw (0,0);", error: "TeX compilation failed." };
const display = { category: "render" as const, summary: "电路图没有显示。", detail: "给标签加花括号。" };
const mistake = { category: "content" as const, summary: "公式符号错了。", detail: "应为负号。" };
const check = (extra: Partial<AssistantCheckView>): AssistantCheckView => ({ id: "ac_1", messageId: "a1", at: "2026-12-04T10:00:00.000Z", findings: [display], ...extra });

function card(view: AssistantCheckView, opts: { questionOpen?: boolean; blocked?: string | null } = {}) {
	const html = renderToStaticMarkup(
		<AssistantCheckCard check={view} questionOpen={opts.questionOpen ?? false} blocked={opts.blocked ?? null} onRedoNow={() => undefined} onSend={() => undefined} onDismiss={() => undefined} />,
	);
	const { document } = parseHTML(`<main>${html}</main>`);
	const text = (testid: string) => document.querySelector(`[data-testid="${testid}"]`)?.textContent ?? null;
	const has = (testid: string) => document.querySelector(`[data-testid="${testid}"]`) !== null;
	return { document, text, has };
}

describe("the render-failure reporter", () => {
	it("reports a block once however often it re-renders, and sends reports made together as one request", async () => {
		const posts: Array<{ chatId: string; failures: RenderFailure[] }> = [];
		const report = createRenderFailureReporter("chat_1", { post: async (chatId, failures) => { posts.push({ chatId, failures }); }, delayMs: 5 });
		report(tikz);
		report({ ...tikz, error: "the same block, failing again" });
		report({ kind: "math", source: "\\frac{a}{", error: "ParseError: Unexpected end of input" });
		assert.equal(posts.length, 0, "batched, not sent per failure");
		await new Promise((resolve) => setTimeout(resolve, 40));
		assert.deepEqual(posts, [{ chatId: "chat_1", failures: [tikz, { kind: "math", source: "\\frac{a}{", error: "ParseError: Unexpected end of input" }] }]);
		report(tikz);
		await new Promise((resolve) => setTimeout(resolve, 40));
		assert.equal(posts.length, 1, "already reported on this page");
	});

	it("the same source in another message is another occurrence and is reported too", async () => {
		const posts: RenderFailure[][] = [];
		const report = createRenderFailureReporter("chat_1", { post: async (_chatId, failures) => { posts.push(failures); }, delayMs: 1 });
		report({ ...tikz, messageId: "msg_a" });
		report({ ...tikz, messageId: "msg_a" });
		report({ ...tikz, messageId: "msg_b" });
		await new Promise((resolve) => setTimeout(resolve, 30));
		assert.deepEqual(posts.flat().map((failure) => failure.messageId), ["msg_a", "msg_b"]);
	});

	it("drops what the route would refuse, trims a long error, and survives a failed request", async () => {
		const posts: RenderFailure[][] = [];
		const report = createRenderFailureReporter("chat_1", { post: async (_chatId, failures) => { posts.push(failures); throw new Error("offline"); }, delayMs: 1 });
		report({ ...tikz, source: "  " });
		report({ ...tikz, source: "x".repeat(20_001) });
		report({ ...tikz, error: " " });
		report({ ...tikz, source: "\\draw (1,1);", error: "e".repeat(5000) });
		await new Promise((resolve) => setTimeout(resolve, 30));
		assert.equal(posts.length, 1);
		assert.equal(posts[0]!.length, 1);
		assert.equal(posts[0]![0]!.error.length, 2000);
	});

	it("splits more than twenty failures across requests", async () => {
		const posts: RenderFailure[][] = [];
		const report = createRenderFailureReporter("chat_1", { post: async (_chatId, failures) => { posts.push(failures); }, delayMs: 1 });
		for (let i = 0; i < 23; i++) report({ ...tikz, source: `\\draw (${i},0);` });
		await new Promise((resolve) => setTimeout(resolve, 30));
		assert.deepEqual(posts.map((batch) => batch.length), [20, 3]);
	});
});

describe("the teaching assistant's card", () => {
	it("a queued repair says the teacher will redo it, and cannot be dismissed", () => {
		const view = card(check({ repair: "queued" }));
		assert.equal(view.text("assistant-check-status"), "The teacher will redo this.");
		assert.equal(view.has("assistant-check-redo"), false, "nothing holds the teacher back: no button needed");
		assert.equal(view.has("assistant-check-dismiss"), false);
		assert.equal(view.has("assistant-check-send"), false, "the teacher is told automatically");
		assert.ok(view.document.querySelector("main")!.textContent!.includes("电路图没有显示。"));
	});

	it("while a question is open the queued repair waits for it, and Redo now offers to pause the question", () => {
		const view = card(check({ repair: "queued" }), { questionOpen: true });
		assert.equal(view.text("assistant-check-status"), "The teacher will redo this once the open question is answered or skipped.");
		assert.equal(view.text("assistant-check-redo"), "Redo now");
		assert.equal(view.document.querySelector("[data-testid='assistant-check-redo']")!.hasAttribute("disabled"), false);
	});

	it("a delivered repair reads as done and can be dismissed", () => {
		const view = card(check({ repair: "delivered" }), { questionOpen: true });
		assert.equal(view.text("assistant-check-status"), "The teacher was asked to redo this.");
		assert.equal(view.has("assistant-check-redo"), false);
		assert.equal(view.text("assistant-check-dismiss"), "Dismiss");
	});

	it("past the repair limit, or with automatic turns off, the display findings are the learner's to send", () => {
		const limit = card(check({ manual: "limit" }));
		assert.equal(limit.text("assistant-check-status"), "Still not displaying after 2 automatic attempts.");
		assert.equal(limit.text("assistant-check-send"), "Send to teacher");
		assert.equal(card(check({ manual: "background-off" })).text("assistant-check-status"), "Automatic fixes are off for this connection.");
		assert.deepEqual(sendableFindings(check({ manual: "limit", findings: [display, mistake] })), [display, mistake]);
	});

	it("a content finding is shown as a possible mistake with Send to teacher; only content is sent while a repair is automatic", () => {
		const view = card(check({ findings: [mistake] }));
		assert.equal(view.has("assistant-check-display"), false);
		assert.ok(view.text("assistant-check-content")!.includes("Possible mistake"));
		assert.ok(view.text("assistant-check-content")!.includes("公式符号错了。"));
		assert.equal(view.text("assistant-check-send"), "Send to teacher");
		assert.equal(view.text("assistant-check-dismiss"), "Dismiss");
		assert.deepEqual(sendableFindings(check({ repair: "queued", findings: [display, mistake] })), [mistake]);
	});

	it("once sent, the button gives way to a note", () => {
		const view = card(check({ findings: [mistake], sentAt: "2026-12-04T10:05:00.000Z" }));
		assert.equal(view.has("assistant-check-send"), false);
		assert.equal(view.text("assistant-check-sent"), "Sent to teacher");
	});

	it("when nothing can be sent right now the buttons are disabled and the reason is written out", () => {
		const view = card(check({ findings: [mistake] }), { blocked: "Finish the current problem first." });
		assert.equal(view.document.querySelector("[data-testid='assistant-check-send']")!.hasAttribute("disabled"), true);
		assert.equal(view.text("assistant-check-blocked"), "Finish the current problem first.");
		const redo = card(check({ repair: "queued" }), { questionOpen: true, blocked: "wait for the teacher…" });
		assert.equal(redo.document.querySelector("[data-testid='assistant-check-redo']")!.hasAttribute("disabled"), true);
		assert.equal(card(check({ repair: "delivered" }), { blocked: "compacting session…" }).has("assistant-check-blocked"), false, "nothing to send: no reason to show");
	});
});
