import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { overflowXRef } from "../components/overflow-x-ref.ts";

it("fades only the sides with hidden content, rechecking on scroll, resize and child changes", async () => {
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
	let left = 0;
	Object.defineProperty(el, "clientWidth", { get: () => 100 });
	Object.defineProperty(el, "scrollWidth", { get: () => width });
	Object.defineProperty(el, "scrollLeft", { get: () => left });
	const flush = () => new Promise((done) => setTimeout(done, 0));
	const fade = () => [el.getAttribute("data-fade-start"), el.getAttribute("data-fade-end")];
	const scrollTo = (x: number) => { left = x; el.dispatchEvent(new window.Event("scroll")); };

	const cleanup = overflowXRef(el)!;
	assert.deepEqual(fade(), [null, null]);

	width = 300;
	el.append(window.document.createElement("span"));
	await flush();
	assert.deepEqual(fade(), [null, "true"]);

	scrollTo(100);
	assert.deepEqual(fade(), ["true", "true"]);

	scrollTo(200);
	assert.deepEqual(fade(), ["true", null]);

	scrollTo(0);
	width = 100;
	resize();
	assert.deepEqual(fade(), [null, null]);

	await flush(); // linkedom also reports attribute writes; browsers do not
	cleanup();
	width = 300;
	resize();
	scrollTo(100);
	el.append(window.document.createElement("span"));
	await flush();
	assert.deepEqual(fade(), [null, null]);
});
