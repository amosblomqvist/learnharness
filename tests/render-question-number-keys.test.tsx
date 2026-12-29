import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { QuestionDock, questionCardStandIn } from "../components/question-dock.tsx";
import type { QuestionAnswerData } from "../src/core/question-core.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { React, window: dom.window, document: dom.document, Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
dom.window.HTMLElement.prototype.scrollIntoView = () => {};
// linkedom has no focus model: record focus() calls so tests can assert where focus lands.
let focused: Element | null = null;
Object.defineProperty(dom.document, "activeElement", { configurable: true, get: () => focused ?? dom.document.body });
Object.defineProperty(dom.window.HTMLElement.prototype, "focus", { configurable: true, writable: true, value(this: Element) { focused = this; } });
Object.defineProperty(dom.window.HTMLElement.prototype, "blur", { configurable: true, writable: true, value(this: Element) { if (focused === this) focused = null; } });

async function exercise(toolName: "quiz" | "ask_user_question", multiSelect: boolean, run: (host: HTMLElement, key: (key: string, target?: HTMLElement, extra?: object) => Promise<Event>, submissions: QuestionAnswerData[]) => Promise<void>) {
	const host = document.createElement("div"); document.body.append(host);
	focused = null;
	const root = createRoot(host); const submissions: QuestionAnswerData[] = [];
	try {
		await act(async () => root.render(<QuestionDock toolName={toolName} toolCallId="number-keys" input={{ question: "Choose", options: [{ label: "Alpha", value: "a" }, { label: "Beta", value: "b" }], correctAnswer: "a", explanation: "A", multiSelect }} expanded dictationClaim={false} onExpand={() => {}} onSubmit={answer => { submissions.push(answer); }} />));
		const key = async (key: string, target: HTMLElement = document.body, extra: object = {}) => {
			const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.assign(event, { key, ...extra });
			await act(async () => target.dispatchEvent(event));
			return event;
		};
		await run(host, key, submissions);
	} finally { await act(async () => root.unmount()); host.remove(); }
}
const row = (host: HTMLElement, index: number) => host.querySelector<HTMLElement>(`[data-kbdrow="${index}"]`)!;

test("number keys select quiz rows without visible hints and leave submission for Enter", async () => {
	await exercise("quiz", false, async (host, key, submissions) => {
		assert.equal(host.querySelectorAll("[data-kbdrow] kbd").length, 0, "no hints on options or I don't know");
		await key("2"); assert.equal(row(host, 1).getAttribute("aria-checked"), "true"); assert.equal(submissions.length, 0);
		await key("ArrowUp"); await key(" "); assert.equal(row(host, 0).getAttribute("aria-checked"), "true");
		await key("3"); assert.equal(row(host, 2).getAttribute("aria-pressed"), "true"); assert.equal(submissions.length, 0);
		await key("2"); assert.equal(submissions.length, 0);
		await key("Enter");
		assert.equal(submissions.length, 1);
		const [answer] = submissions;
		assert.ok(answer);
		assert.equal(answer.dontKnow, false);
		const label = row(host, 1).lastElementChild?.textContent;
		assert.deepEqual(answer.answers, [{ index: 2, label, value: label === "Alpha" ? "a" : "b" }]);
	});
});

test("number keys toggle multi-select rows and Other without visible hints", async () => {
	await exercise("ask_user_question", true, async (host, key) => {
		assert.equal(host.querySelectorAll("[data-kbdrow] kbd").length, 0, "no hints on options or Other");
		await key("1"); await key("2"); assert.equal(row(host, 0).getAttribute("aria-checked"), "true"); assert.equal(row(host, 1).getAttribute("aria-checked"), "true");
		await key("1"); assert.equal(row(host, 0).getAttribute("aria-checked"), "false");
		await key("3"); assert.equal(row(host, 2).getAttribute("aria-checked"), "true");
		await key("ArrowUp"); await key(" "); assert.equal(row(host, 1).getAttribute("aria-checked"), "false");
	});
});

test("Other inserts a newline on Shift+Enter and sends the multiline answer on Enter", async () => {
	await exercise("ask_user_question", false, async (host, key, submissions) => {
		const other = host.querySelector<HTMLElement>('[data-testid="other-option"]')!;
		const editor = other.querySelector<HTMLElement>('[role="textbox"]')!;
		Object.defineProperty(editor, "isContentEditable", { value: true });
		assert.equal(editor.getAttribute("aria-multiline"), "true");
		editor.focus();
		const pasteText = (text: string) => {
			const event = new dom.window.Event("paste", { bubbles: true, cancelable: true });
			Object.assign(event, { clipboardData: { getData: (type: string) => type === "text/plain" ? text : "" } });
			return act(async () => editor.dispatchEvent(event));
		};
		await pasteText("My answer");
		assert.equal((await key("Enter", editor, { shiftKey: true })).defaultPrevented, false);
		// linkedom doesn't synthesize beforeinput from an unclaimed keydown.
		await act(async () => {
			const lineBreak = new dom.window.Event("beforeinput", { bubbles: true, cancelable: true });
			Object.assign(lineBreak, { inputType: "insertLineBreak" });
			editor.dispatchEvent(lineBreak);
		});
		assert.equal(editor.textContent, "My answer\n");
		assert.equal(submissions.length, 0, "Shift+Enter edits instead of submitting");
		const rest = `${"A".repeat(200)}\nends here`;
		await pasteText(rest);
		const value = `My answer\n${rest}`;
		assert.equal(editor.textContent, value, "pasting more text preserves hard breaks");
		assert.equal(other.getAttribute("aria-checked"), "true");
		assert.equal((await key("Escape", editor)).defaultPrevented, true);
		assert.notEqual(document.activeElement, editor);
		assert.equal(other.getAttribute("aria-checked"), "true", "Escape leaves Other selected");
		assert.equal(submissions.length, 0);
		editor.focus();
		for (const modifiers of [{}, { metaKey: true }, { ctrlKey: true }, { shiftKey: true, metaKey: true }, { shiftKey: true, ctrlKey: true }]) {
			const previousCount: number = submissions.length;
			assert.equal((await key("Enter", editor, modifiers)).defaultPrevented, true);
			assert.equal(submissions.length, previousCount + 1);
			assert.equal(submissions.at(-1)?.other, value);
			assert.deepEqual(submissions.at(-1)?.answers, []);
		}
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
		for (const extra of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }, { keyCode: 229 }]) {
			assert.equal((await key("1", document.body, extra)).defaultPrevented, false, JSON.stringify(extra));
			assert.equal(row(host, 0).getAttribute("aria-checked"), "false", JSON.stringify(extra));
		}
		assert.equal((await key("9")).defaultPrevented, false);
		assert.equal((await key("9", document.body, { repeat: true })).defaultPrevented, false, "out-of-range repeats stay unclaimed");
		const input = document.createElement("input");
		const range = document.createElement("input"); range.type = "range";
		const select = document.createElement("select");
		for (const control of [input, select]) {
			host.append(control); control.focus();
			assert.equal((await key("1", control)).defaultPrevented, false, control.tagName);
			assert.equal(row(host, 0).getAttribute("aria-checked"), "false");
			control.remove();
		}
		const leaf = document.createElement("button"); host.append(leaf);
		leaf.addEventListener("keydown", e => e.preventDefault());
		assert.equal((await key("1", leaf)).defaultPrevented, true);
		assert.equal(row(host, 0).getAttribute("aria-checked"), "false", "a leaf's claim prevents digit selection");
		leaf.remove();
		const dialog = document.createElement("div"); dialog.setAttribute("role", "dialog"); document.body.append(dialog);
		try { await key("1", dialog); assert.equal(row(host, 0).getAttribute("aria-checked"), "false", "dialog"); } finally { dialog.remove(); }
		assert.equal(row(host, 0).getAttribute("aria-checked"), "false"); assert.equal(row(host, 1).getAttribute("aria-checked"), "false"); assert.equal(row(host, 2).getAttribute("aria-pressed"), "false");
		// A slider is not a text field: it keeps its arrows, not digits.
		host.append(range); range.focus();
		assert.equal((await key("1", range)).defaultPrevented, true);
		assert.equal(row(host, 0).getAttribute("aria-checked"), "true");
		range.remove();
	});
});

test("a digit still selects the unnumbered Other row and focuses its input", async () => {
	await exercise("ask_user_question", false, async (host, key) => {
		assert.equal(host.querySelectorAll("[data-kbdrow] kbd").length, 0, "no hints on single-select ask rows");
		await key("3");
		const input = row(host, 2).querySelector<HTMLElement>("[data-file-path-input]")!;
		Object.defineProperty(input, "isContentEditable", { value: true });
		assert.equal(row(host, 2).getAttribute("aria-checked"), "true");
		assert.ok(document.activeElement === input, "digit selection focuses the Other input");
		await key(" ", input);
		assert.equal(row(host, 2).getAttribute("aria-checked"), "true", "Space in the field keeps the Other row selected");
	});
});

test("holding a digit or Space does not toggle the row again on auto-repeat", async () => {
	await exercise("ask_user_question", true, async (host, key) => {
		await key("2"); assert.equal(row(host, 1).getAttribute("aria-checked"), "true");
		for (let i = 0; i < 3; i++) await key("2", document.body, { repeat: true });
		assert.equal(row(host, 1).getAttribute("aria-checked"), "true", "digit repeats are ignored");
		for (let i = 0; i < 3; i++) await key(" ", document.body, { repeat: true });
		assert.equal(row(host, 1).getAttribute("aria-checked"), "true", "Space repeats are ignored");
		await key("2"); assert.equal(row(host, 1).getAttribute("aria-checked"), "false", "a fresh press still toggles");
	});
});

test("holding a digit or Space that focuses Other does not type the shortcut into it", async () => {
	for (const [shortcut, code] of [["3", "Digit3"], [" ", "Space"]] as const) {
		await exercise("ask_user_question", false, async (host, key) => {
			if (shortcut === " ") await key("ArrowUp"); // walk to Other
			await key(shortcut, document.body, { code });
			const input = row(host, 2).querySelector<HTMLElement>("[data-file-path-input]")!;
			Object.defineProperty(input, "isContentEditable", { value: true });
			assert.equal(row(host, 2).getAttribute("aria-checked"), "true");
			assert.equal(document.activeElement, input);
			assert.equal((await key(shortcut, input, { code, repeat: true })).defaultPrevented, true, "held shortcut retargets the focused input");
			assert.equal((await key("4", input, { code: "Digit4" })).defaultPrevented, false);
			assert.equal((await key("4", input, { code: "Digit4", repeat: true })).defaultPrevented, false, "unrelated typing remains native");
			assert.equal((await key(shortcut, input, { code, repeat: true, ctrlKey: true })).defaultPrevented, false);
			assert.equal((await key(shortcut, input, { code, repeat: true, isComposing: true })).defaultPrevented, false);
			// Space exercises normal release, the digit exercises a missed keyup.
			if (shortcut === " ") {
				const release = new dom.window.Event("keyup", { bubbles: true });
				Object.assign(release, { key: shortcut, code });
				await act(async () => input.dispatchEvent(release));
			}
			assert.equal((await key(shortcut, input, { code })).defaultPrevented, false, "a fresh press belongs to typing");
			assert.equal((await key(shortcut, input, { code, repeat: true })).defaultPrevented, false, "repeated typing remains native");
		});
	}
});

test("a digit moves DOM focus to the row it walks to, and deselecting Other leaves focus alone", async () => {
	await exercise("quiz", false, async (host, key) => {
		row(host, 0).focus();
		await key("3", row(host, 0));
		assert.equal(row(host, 2).getAttribute("aria-pressed"), "true");
		assert.ok(document.activeElement === row(host, 2), "focus follows the digit, as ArrowDown does");
	});
	await exercise("ask_user_question", false, async (host, key) => {
		await key("3");
		assert.equal(row(host, 2).getAttribute("aria-checked"), "true");
		row(host, 0).focus();
		await key("3", row(host, 0));
		assert.equal(row(host, 2).getAttribute("aria-checked"), "false", "the digit deselects Other");
		assert.ok(document.activeElement === row(host, 0), "deselecting Other does not drop focus into the field");
	});
});

for (const [kind, multiSelect] of [["quiz", false], ["ask", false], ["ask", true]] as const) {
	test(`the ${multiSelect ? "multi-select " : ""}${kind} layout probe measures rows without number hints`, () => {
		const html = (markup: string) => { const el = document.createElement("div"); el.innerHTML = markup; return el; };
		const stand = questionCardStandIn(document as unknown as Document, {
			label: "Check", kind, multiSelect, question: html("<p>Q</p>"), context: null,
			options: [html("<p>A</p>"), html("<p>B</p>")],
		});
		assert.equal(stand.options.firstElementChild!.children.length, 3, "still measures both options and the trailing row");
		assert.equal(stand.options.querySelectorAll("kbd").length, 0, "matches the unnumbered live rows");
	});
}
