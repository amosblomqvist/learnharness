import assert from "node:assert/strict";
import { test } from "node:test";
import { attachPinchZoom } from "../components/pinch-zoom.ts";

test("two fingers zoom around their midpoint, one finger never does", () => {
	const el = new EventTarget() as unknown as HTMLElement;
	el.getBoundingClientRect = () => ({ left: 10, top: 20 }) as DOMRect;
	const calls: unknown[] = [];
	const off = attachPinchZoom(el, {
		start: () => calls.push("start"),
		zoom: (factor, anchor) => calls.push([factor, anchor]),
		end: () => calls.push("end"),
	});
	const fire = (type: string, ...points: [number, number][]) => {
		const event = new Event(type, { cancelable: true });
		Object.assign(event, { touches: points.map(([clientX, clientY]) => ({ clientX, clientY })) });
		el.dispatchEvent(event);
		return event;
	};
	fire("touchstart", [0, 0]);
	assert.equal(fire("touchmove", [50, 0]).defaultPrevented, false);
	fire("touchstart", [100, 100], [200, 100]);
	assert.equal(fire("touchmove", [50, 100], [250, 100]).defaultPrevented, true);
	fire("touchend", [50, 100]);
	fire("touchmove", [0, 0], [500, 0]);
	assert.deepEqual(calls, ["start", [2, { x: 140, y: 80 }], "end"]);
	off();
	fire("touchstart", [0, 0], [1, 1]);
	assert.equal(calls.length, 3);
});
