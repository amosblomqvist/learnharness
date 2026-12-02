import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { after, it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { ROUTE_ENTRANCE_MS, RouteEntrance } from "../components/route-entrance.tsx";

const dom = parseHTML("<!doctype html><html><body></body></html>");
const saved = { window: globalThis.window, document: globalThis.document, getComputedStyle: globalThis.getComputedStyle };
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	getComputedStyle: () => ({ getPropertyValue: (name: string) => (name === "--jlt-ease-out" ? " cubic-bezier(0.23, 1, 0.32, 1)" : "") }),
	IS_REACT_ACT_ENVIRONMENT: true,
});
after(() => Object.assign(globalThis, saved));

type Call = { keyframes: unknown; options: unknown; cancelled: boolean };
const calls: Call[] = [];
(dom.window.HTMLElement.prototype as unknown as { animate: unknown }).animate = function (keyframes: unknown, options: unknown) {
	const call: Call = { keyframes, options, cancelled: false };
	calls.push(call);
	return { cancel: () => { call.cancelled = true; } };
};

it("fades the page in on every path change, never on the first load or a repeat", async () => {
	const host = dom.document.createElement("div");
	dom.document.body.appendChild(host);
	const root = createRoot(host as unknown as HTMLElement);
	const render = (pathname: string) => act(async () => { root.render(<RouteEntrance pathname={pathname}><p>page</p></RouteEntrance>); });

	await render("/videos/new");
	assert.equal(calls.length, 0, "the first load doesn't fade");

	await render("/graph");
	assert.equal(calls.length, 1);
	assert.deepEqual(calls[0]!.keyframes, { opacity: [0, 1] }, "opacity only: no transform to trap fixed popovers");
	assert.deepEqual(calls[0]!.options, { duration: ROUTE_ENTRANCE_MS, easing: "cubic-bezier(0.23, 1, 0.32, 1)" });

	await render("/graph");
	assert.equal(calls.length, 1, "a re-render on the same page doesn't replay it");

	await render("/chat/b");
	assert.equal(calls.length, 2, "lesson to lesson fades too");
	assert.equal(calls[0]!.cancelled, true, "a quick second switch restarts the fade");

	assert.equal(host.textContent, "page", "the page stays mounted");
	await act(async () => { root.unmount(); });
});
