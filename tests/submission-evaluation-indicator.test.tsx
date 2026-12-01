import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PendingTurnIndicator } from "../components/chat.tsx";
import { SessionModel } from "../components/session-core.ts";

(globalThis as Record<string, unknown>).React = React;
const deferred = <T,>() => {
	let resolve!: (value: T) => void, reject!: (error: Error) => void;
	const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
	return { promise, resolve, reject };
};

test("ordinary text submission keeps the existing Thinking placeholder", async () => {
	const post = deferred<Response>();
	const model = new SessionModel({ chatId: "ordinary", initialMessages: [], fetch: async () => post.promise });
	const sending = model.send({ type: "text", text: "hello" });
	assert.equal(model.status, "submitted");
	post.resolve(new Response("Refused", { status: 400 })); await sending;
});

test("pending indicator renders one unchanged spinner with Thinking visible and accessible labels", () => {
	const html = renderToStaticMarkup(<PendingTurnIndicator />);
	assert.equal((html.match(/data-testid="braille-spinner"/g) ?? []).length, 1);
	assert.match(html, /aria-label="Thinking"/);
	assert.ok(html.includes("THINKING…"));
});
