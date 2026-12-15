import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { UserMessage } from "../components/user-message.tsx";
import { installModalDom } from "./modal-dom.ts";

Object.assign(globalThis, { React });

async function mounted(run: (tools: {
	render(props?: Partial<Parameters<typeof UserMessage>[0]>): Promise<void>;
	find(testId: string): Element | null;
	fire(testId: string, handler: string, event?: Record<string, unknown>): Promise<void>;
	calls: string[];
}) => Promise<void>, failure: string | null = null) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({ window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const restore = installModalDom(dom);
	Object.assign(dom.window.HTMLElement.prototype, { setSelectionRange() {} });
	const root = createRoot(document.getElementById("root")!);
	const calls: string[] = [];
	const actions = {
		edit: async (text: string) => { calls.push(`edit:${text}`); return failure; },
		remove: async () => { calls.push("remove"); return failure; },
	};
	const find = (testId: string) => document.querySelector(`[data-testid="${testId}"]`);
	try {
		await run({
			calls, find,
			render: (props) => act(async () => root.render(<UserMessage text="old text" images={[]} older={false} hasFollowing actions={actions} {...props} />)),
			fire: (testId, handler, event = {}) => act(async () => {
				const element = find(testId)!;
				const key = Object.keys(element).find((name) => name.startsWith("__reactProps"))!;
				const props = (element as unknown as Record<string, Record<string, (event: unknown) => void>>)[key]!;
				props[handler]!({ preventDefault() {}, stopPropagation() {}, nativeEvent: {}, ...event });
			}),
		});
	} finally {
		await act(async () => root.unmount());
		restore();
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
}

test("Enter sends the edited text, Shift+Enter does not, and Escape cancels", () => mounted(async ({ render, find, fire, calls }) => {
	await render();
	await fire("edit-message", "onClick");
	await fire("edit-message-input", "onChange", { target: { value: " new text " } });
	assert.match(find("user-message")!.textContent!, /Later messages will be replaced/);
	await fire("edit-message-input", "onKeyDown", { key: "Enter", shiftKey: true });
	assert.deepEqual(calls, []);
	await fire("edit-message-input", "onKeyDown", { key: "Escape" });
	assert.equal(find("edit-message-input") === null, true);
	await fire("edit-message", "onClick");
	await fire("edit-message-input", "onChange", { target: { value: " new text " } });
	await fire("edit-message-input", "onKeyDown", { key: "Enter" });
	assert.deepEqual(calls, ["edit:new text"]);
	assert.equal(find("edit-message-input") === null, true);
}));

test("a refused edit keeps the editor open with the reason", () => mounted(async ({ render, find, fire }) => {
	await render();
	await fire("edit-message", "onClick");
	await fire("edit-message-input", "onKeyDown", { key: "Enter" });
	assert.equal(find("edit-message-input") === null, false);
	assert.equal(document.querySelector('[role="alert"]')!.textContent, "No key");
}, "No key"));

test("delete needs a second press and disarms on blur", () => mounted(async ({ render, find, fire, calls }) => {
	await render();
	await fire("delete-message", "onClick");
	assert.equal(find("delete-message")!.getAttribute("aria-label"), "Confirm delete. Later messages are deleted too.");
	await fire("delete-message", "onBlur");
	await fire("delete-message", "onClick");
	assert.deepEqual(calls, []);
	await fire("delete-message", "onClick");
	assert.deepEqual(calls, ["remove"]);
}));

test("no controls while locked or without actions; an open editor survives the lock but cannot send", () => mounted(async ({ render, find, fire, calls }) => {
	await render({ actions: undefined });
	assert.equal(find("edit-message") === null, true);
	await render({ locked: true });
	assert.equal(find("delete-message") === null, true);
	await render();
	await fire("edit-message", "onClick");
	await render({ locked: true });
	await fire("edit-message-input", "onKeyDown", { key: "Enter" });
	assert.equal(find("edit-message-input") === null, false);
	assert.deepEqual(calls, []);
}));
