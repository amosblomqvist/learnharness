/**
 * PROMPT EDITOR tests (components/prompt-editor.tsx, issue #1637): the inline
 * editor for a sent learner prompt. Covers the pencil gate (the pure
 * affordance fold), the draft prefill, cancel/unchanged/empty disabling, the
 * destructive confirmation (only when the fingerprint reports a tail, with
 * its exact copy), direct save without a tail, the keyboard claims
 * (Enter saves, Shift+Enter adds a line, Ctrl/Cmd+Enter, Esc, IME
 * composition), the 200k limit, and rejection keeping the editor open with
 * the server's message so it can retry.
 */
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { PromptEditor, promptDraftText, promptEditAffordance } from "../components/prompt-editor";
import { PROMPT_EDIT_MAX_CHARS, promptEditFingerprint } from "../src/core/prompt-edit.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { projectView, type LhViewMessage } from "../src/core/view.ts";

function user(content: string, id = "u1"): LhMessage {
	return { id, role: "user", content, timestamp: 1 } as LhMessage;
}

function assistant(id = "a1"): LhMessage {
	return { ...fauxAssistantMessage("reply"), id } as LhMessage;
}

/** A real fingerprint (never a hand-built literal): it stays valid when the
 *  parallel contract adds fields such as the tail hash. */
function fingerprint(tail = 0) {
	const messages = [user("first draft"), ...Array.from({ length: tail }, (_, i) => assistant(`a${i + 1}`))];
	const value = promptEditFingerprint(messages, "u1");
	assert.ok(value);
	return value;
}

const dom = parseHTML("<html><body></body></html>");
const globals = globalThis as Record<string, unknown>;
const previous = new Map<string, PropertyDescriptor | undefined>();
let createRoot: typeof import("react-dom/client").createRoot;
let root: Root;
let host: HTMLElement;

before(async () => {
	for (const [key, value] of Object.entries({
		window: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
		Event: dom.window.Event,
		IS_REACT_ACT_ENVIRONMENT: true,
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	// React prefers the legacy change polyfill when the document lacks an
	// oninput slot; linkedom has none, and the polyfill needs attachEvent.
	// Giving the document the slot selects the ordinary input-event path.
	(dom.document as unknown as { oninput: unknown }).oninput = null;
	({ createRoot } = await import("react-dom/client"));
});

after(() => {
	for (const [key, descriptor] of previous) {
		if (descriptor) Object.defineProperty(globalThis, key, descriptor);
		else delete globals[key];
	}
});

beforeEach(() => {
	host = dom.document.createElement("div");
	dom.document.body.append(host);
	root = createRoot(host);
});

afterEach(async () => {
	await act(async () => root.unmount());
	host.remove();
});

async function render(element: ReactElement): Promise<void> {
	await act(async () => root.render(element));
}

/** Flush the microtask a save promise settles on. */
async function settle(): Promise<void> {
	await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

function element(testid: string): HTMLElement {
	const found = dom.document.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
	assert.ok(found, testid);
	return found;
}

function absent(testid: string): void {
	assert.equal(dom.document.querySelector(`[data-testid="${testid}"]`), null, `${testid} is absent`);
}

function click(target: HTMLElement): void {
	act(() => { target.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
}

/** React's controlled-input path: the native setter bypasses React's value
 *  tracker, then the bubbling input event carries the change. */
function type(value: string): void {
	const input = element("prompt-edit-input") as HTMLTextAreaElement;
	const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")?.set;
	act(() => {
		if (setter) setter.call(input, value);
		else input.value = value;
		input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
}

function keydown(target: HTMLElement, key: string, modifiers: {
	ctrlKey?: boolean;
	metaKey?: boolean;
	shiftKey?: boolean;
	isComposing?: boolean;
	keyCode?: number;
} = {}): Event {
	const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
	Object.assign(event, { key, ...modifiers });
	act(() => { target.dispatchEvent(event); });
	return event;
}

function saveButton(): HTMLButtonElement {
	return element("prompt-edit-save") as HTMLButtonElement;
}

describe("prompt editor seams", () => {
	it("joins the message's text parts for the draft, ignoring images", () => {
		const message: LhViewMessage = {
			id: "u1",
			role: "user",
			parts: [
				{ type: "text", text: "one" },
				{ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
				{ type: "text", text: "two" },
			],
		};
		assert.equal(promptDraftText(message), "one\ntwo");
	});

	it("the view fingerprints ordinary learner prompts only (the pencil's data gate)", () => {
		const marker = { id: "m1", role: "custom", customType: "compaction", content: "", display: false, details: {}, timestamp: 2 } as LhMessage;
		const view = projectView([user("hello"), assistant("a1"), marker]);
		const prompt = view.find((m) => m.id === "u1");
		assert.ok(prompt?.promptEditFingerprint);
		assert.equal(prompt.promptEditFingerprint.tailLength, 2);
		for (const row of view) {
			if (row.id === "u1") continue;
			assert.equal(row.promptEditFingerprint, undefined, `${row.id} is not an editable prompt`);
		}
	});

	it("offers the pencil only for a fingerprinted prompt with no live work", () => {
		const fp = fingerprint(1);
		assert.equal(promptEditAffordance({ fingerprint: fp, busy: false, compacting: false, status: "ready" }), fp);
		assert.equal(promptEditAffordance({ fingerprint: fp, busy: false, compacting: false, status: "error" }), fp);
		assert.equal(promptEditAffordance({ fingerprint: undefined, busy: false, compacting: false, status: "ready" }), undefined);
		assert.equal(promptEditAffordance({ fingerprint: fp, busy: true, compacting: false, status: "ready" }), undefined);
		assert.equal(promptEditAffordance({ fingerprint: fp, busy: false, compacting: true, status: "ready" }), undefined);
		assert.equal(promptEditAffordance({ fingerprint: fp, busy: false, compacting: false, status: "submitted" }), undefined);
		assert.equal(promptEditAffordance({ fingerprint: fp, busy: false, compacting: false, status: "streaming" }), undefined);
	});
});

describe("PromptEditor", () => {
	it("prefills the draft and cancels without saving", async () => {
		let cancels = 0;
		let saves = 0;
		await render(createElement(PromptEditor, {
			initialText: "first draft",
			fingerprint: fingerprint(0),
			onCancel: () => { cancels++; },
			onSave: async () => { saves++; },
		}));
		// Linkedom's textarea value mirrors its text content, and React seeds
		// the initial prefill as defaultValue; later edits land in .value.
		assert.equal((element("prompt-edit-input") as HTMLTextAreaElement & { defaultValue?: string }).defaultValue, "first draft");
		click(element("prompt-edit-cancel"));
		assert.equal(cancels, 1);
		assert.equal(saves, 0);
	});

	it("disables Save while the draft is unchanged, empty or over the limit", async () => {
		await render(createElement(PromptEditor, {
			initialText: "first draft",
			fingerprint: fingerprint(0),
			onCancel: () => {},
			onSave: async () => {},
		}));
		assert.equal(saveButton().disabled, true, "unchanged");
		type("first draft");
		assert.equal(saveButton().disabled, true, "still unchanged");
		type("   ");
		assert.equal(saveButton().disabled, true, "whitespace is empty");
		type("x".repeat(PROMPT_EDIT_MAX_CHARS + 1));
		assert.equal(saveButton().disabled, true, "over the limit");
		type("x".repeat(PROMPT_EDIT_MAX_CHARS));
		assert.equal(saveButton().disabled, false, "at the limit");
		type("second draft");
		assert.equal(saveButton().disabled, false);
	});

	it("saves directly when the fingerprint reports no tail", async () => {
		const saves: string[] = [];
		await render(createElement(PromptEditor, {
			initialText: "first draft",
			fingerprint: fingerprint(0),
			onCancel: () => {},
			onSave: async (text: string) => { saves.push(text); },
		}));
		type("second draft");
		click(saveButton());
		await settle();
		assert.deepEqual(saves, ["second draft"]);
		absent("prompt-edit-confirm");
	});

	it("confirms first when later messages would be discarded, with the exact copy", async () => {
		const saves: string[] = [];
		await render(createElement(PromptEditor, {
			initialText: "first draft",
			fingerprint: fingerprint(2),
			onCancel: () => {},
			onSave: async (text: string) => { saves.push(text); },
		}));
		type("corrected draft");
		click(saveButton());
		assert.deepEqual(saves, [], "nothing saved before the confirmation");
		assert.equal(element("prompt-edit-confirm-text").textContent,
			"Replace this prompt and discard 2 later message(s)? This cannot be undone.");
		// Backing out of the confirmation keeps the draft and saves nothing.
		click(element("prompt-edit-confirm-cancel"));
		absent("prompt-edit-confirm");
		assert.equal((element("prompt-edit-input") as HTMLTextAreaElement).value, "corrected draft");
		assert.deepEqual(saves, []);
		// The second attempt confirms.
		click(saveButton());
		click(element("prompt-edit-confirm"));
		await settle();
		assert.deepEqual(saves, ["corrected draft"]);
	});

	it("uses the fingerprint's own tail count in the confirmation", async () => {
		await render(createElement(PromptEditor, {
			initialText: "first draft",
			fingerprint: fingerprint(1),
			onCancel: () => {},
			onSave: async () => {},
		}));
		type("corrected draft");
		click(saveButton());
		assert.equal(element("prompt-edit-confirm-text").textContent,
			"Replace this prompt and discard 1 later message(s)? This cannot be undone.");
	});

	it("Enter saves the draft and Shift+Enter does not", async () => {
		const saves: string[] = [];
		await render(createElement(PromptEditor, {
			initialText: "first draft",
			fingerprint: fingerprint(0),
			onCancel: () => {},
			onSave: async (text: string) => { saves.push(text); },
		}));
		type("via enter");
		const enter = keydown(element("prompt-edit-input"), "Enter");
		await settle();
		assert.equal(enter.defaultPrevented, true, "Enter is claimed for the save");
		assert.deepEqual(saves, ["via enter"]);
		type("via shift+enter");
		const shift = keydown(element("prompt-edit-input"), "Enter", { shiftKey: true });
		await settle();
		assert.equal(shift.defaultPrevented, false, "Shift+Enter keeps the textarea's newline");
		assert.deepEqual(saves, ["via enter"], "Shift+Enter never saves");
	});

	it("ignores Enter while an IME composition is active", async () => {
		const saves: string[] = [];
		await render(createElement(PromptEditor, {
			initialText: "first draft",
			fingerprint: fingerprint(0),
			onCancel: () => {},
			onSave: async (text: string) => { saves.push(text); },
		}));
		type("nihao");
		const composing = keydown(element("prompt-edit-input"), "Enter", { isComposing: true });
		await settle();
		assert.equal(composing.defaultPrevented, false, "the composing Enter belongs to the IME");
		const legacy = keydown(element("prompt-edit-input"), "Enter", { keyCode: 229 });
		await settle();
		assert.equal(legacy.defaultPrevented, false, "keyCode 229 is the legacy IME signal");
		assert.deepEqual(saves, []);
	});

	it("Ctrl+Enter and Cmd+Enter save the draft", async () => {
		const saves: string[] = [];
		await render(createElement(PromptEditor, {
			initialText: "first draft",
			fingerprint: fingerprint(0),
			onCancel: () => {},
			onSave: async (text: string) => { saves.push(text); },
		}));
		type("via ctrl");
		const ctrl = keydown(element("prompt-edit-input"), "Enter", { ctrlKey: true });
		await settle();
		assert.equal(ctrl.defaultPrevented, true);
		type("via meta");
		keydown(element("prompt-edit-input"), "Enter", { metaKey: true });
		await settle();
		assert.deepEqual(saves, ["via ctrl", "via meta"]);
	});

	it("Esc cancels the editor (and a pending confirmation first)", async () => {
		let cancels = 0;
		await render(createElement(PromptEditor, {
			initialText: "first draft",
			fingerprint: fingerprint(2),
			onCancel: () => { cancels++; },
			onSave: async () => {},
		}));
		type("corrected draft");
		click(saveButton());
		const first = keydown(element("prompt-edit-input"), "Escape");
		assert.equal(first.defaultPrevented, true, "Esc is claimed, never chained into the abort shortcut");
		assert.equal(cancels, 0, "the confirmation closes first");
		absent("prompt-edit-confirm");
		keydown(element("prompt-edit-input"), "Escape");
		assert.equal(cancels, 1);
	});

	it("keeps the editor open with the server's error and retries", async () => {
		let attempts = 0;
		await render(createElement(PromptEditor, {
			initialText: "first draft",
			fingerprint: fingerprint(0),
			onCancel: () => {},
			onSave: async () => {
				attempts++;
				if (attempts === 1) throw new Error("This prompt changed since you opened the editor.");
			},
		}));
		type("corrected draft");
		click(saveButton());
		await settle();
		assert.equal(attempts, 1);
		assert.ok(element("prompt-edit-input"), "the editor stays mounted");
		assert.equal(element("prompt-edit-error").getAttribute("role"), "alert");
		assert.equal(element("prompt-edit-error").textContent, "This prompt changed since you opened the editor.");
		click(saveButton());
		await settle();
		assert.equal(attempts, 2, "the same draft can be retried");
	});

	it("disables its controls while a save is in flight", async () => {
		const pending = Promise.withResolvers<void>();
		await render(createElement(PromptEditor, {
			initialText: "first draft",
			fingerprint: fingerprint(0),
			onCancel: () => {},
			onSave: () => pending.promise,
		}));
		type("second draft");
		click(saveButton());
		assert.equal(saveButton().disabled, true);
		assert.equal((element("prompt-edit-input") as HTMLTextAreaElement).disabled, true);
		pending.resolve();
		await settle();
		assert.equal(saveButton().disabled, false, "the draft is still unsaved in the test's mounted editor");
	});
});
