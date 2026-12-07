import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { QuestionDock } from "../components/question-dock.tsx";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { React, window: dom.window, document: dom.document, Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
dom.window.HTMLElement.prototype.scrollIntoView = () => {};

async function exercise(toolName: "quiz" | "ask_user_question", multiSelect: boolean, run: (host: HTMLElement, key: (key: string, target?: HTMLElement, extra?: object) => Promise<void>, submits: () => number) => Promise<void>) {
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host); let submitted = 0;
	try {
		await act(async () => root.render(<QuestionDock toolName={toolName} toolCallId="number-keys" input={{ question: "Choose", options: [{ label: "Alpha", value: "a" }, { label: "Beta", value: "b" }], correctAnswer: "a", explanation: "A", multiSelect }} expanded dictationClaim={false} onExpand={() => {}} onSubmit={() => { submitted++; }} />));
		const key = async (key: string, target: HTMLElement = document.body, extra: object = {}) => {
			const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.assign(event, { key, ...extra });
			await act(async () => target.dispatchEvent(event));
		};
		await run(host, key, () => submitted);
	} finally { await act(async () => root.unmount()); host.remove(); }
}
const row = (host: HTMLElement, index: number) => host.querySelector<HTMLElement>(`[data-kbdrow="${index}"]`)!;

test("number keys select the displayed radio row, highlight it and leave submission for Enter", async () => {
	await exercise("quiz", false, async (host, key, submits) => {
		assert.equal(row(host, 0).querySelector("kbd")?.textContent, "1");
		await key("2"); assert.equal(row(host, 1).getAttribute("aria-checked"), "true"); assert.equal(submits(), 0);
		await key("ArrowUp"); await key(" "); assert.equal(row(host, 0).getAttribute("aria-checked"), "true");
		await key("3"); assert.equal(row(host, 2).getAttribute("aria-pressed"), "true"); assert.equal(submits(), 0);
	});
});

test("number keys toggle multi-select rows and Other", async () => {
	await exercise("ask_user_question", true, async (host, key) => {
		await key("1"); await key("2"); assert.equal(row(host, 0).getAttribute("aria-checked"), "true"); assert.equal(row(host, 1).getAttribute("aria-checked"), "true");
		await key("1"); assert.equal(row(host, 0).getAttribute("aria-checked"), "false");
		await key("3"); assert.equal(row(host, 2).getAttribute("aria-checked"), "true");
		await key("ArrowUp"); await key(" "); assert.equal(row(host, 1).getAttribute("aria-checked"), "false");
	});
});

test("typing, modifiers, composition, out-of-range keys and foreground dialogs leave selection alone", async () => {
	await exercise("quiz", false, async (host, key) => {
		const editor = host.querySelector<HTMLElement>('[data-testid="thinking-field"] [data-file-path-input]')!;
		// linkedom does not implement contentEditable; browsers expose this property.
		Object.defineProperty(editor, "isContentEditable", { value: true });
		await key("1", editor); assert.equal(row(host, 0).getAttribute("aria-checked"), "false", "typing key");
		await act(async () => { editor.textContent = "1"; editor.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
		assert.equal(editor.textContent, "1");
		for (const extra of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }]) { await key("1", document.body, extra); assert.equal(row(host, 0).getAttribute("aria-checked"), "false", JSON.stringify(extra)); }
		await key("9");
		const dialog = document.createElement("div"); dialog.setAttribute("role", "dialog"); document.body.append(dialog);
		try { await key("1", dialog); assert.equal(row(host, 0).getAttribute("aria-checked"), "false", "dialog"); } finally { dialog.remove(); }
		assert.equal(row(host, 0).getAttribute("aria-checked"), "false"); assert.equal(row(host, 1).getAttribute("aria-checked"), "false"); assert.equal(row(host, 2).getAttribute("aria-pressed"), "false");
	});
});
