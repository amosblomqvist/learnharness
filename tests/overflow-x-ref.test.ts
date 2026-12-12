import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { overflowXRef } from "../components/overflow-x-ref.ts";

it("marks the scroller only while its content overflows, rechecking on resize and child changes", async () => {
	const { window } = parseHTML("<html><body><div></div></body></html>");
	let resize = () => {};
	let disconnected = false;
	Object.assign(globalThis, {
		MutationObserver: window.MutationObserver,
		ResizeObserver: class {
			constructor(cb: () => void) { resize = () => { if (!disconnected) cb(); }; }
			observe() {}
			disconnect() { disconnected = true; }
		},
	});
	const el = window.document.querySelector("div")!;
	let width = 100;
	Object.defineProperty(el, "clientWidth", { get: () => 100 });
	Object.defineProperty(el, "scrollWidth", { get: () => width });
	const flush = () => new Promise((done) => setTimeout(done, 0));

	const cleanup = overflowXRef(el)!;
	assert.equal(el.getAttribute("data-overflow-x"), null);

	width = 200;
	el.append(window.document.createElement("span"));
	await flush();
	assert.equal(el.getAttribute("data-overflow-x"), "true");

	width = 100;
	resize();
	assert.equal(el.getAttribute("data-overflow-x"), null);

	await flush(); // linkedom also reports the attribute write above; browsers do not
	cleanup();
	width = 200;
	resize();
	el.append(window.document.createElement("span"));
	await flush();
	assert.equal(el.getAttribute("data-overflow-x"), null);
});
