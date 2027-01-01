import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { it } from "node:test";
const { initialWindowSize } = createRequire(import.meta.url)("../electron/window-size.cjs");
const display = (width: number, height: number) => ({ workArea: { width, height } });

it("keeps the default size where it leaves room", () => {
	assert.deepEqual(initialWindowSize([display(1920, 1080)]), { width: 1440, height: 900 });
});
it("never covers a display, including the smallest of several", () => {
	assert.deepEqual(initialWindowSize([display(1440, 900)]), { width: 1296, height: 810 });
	assert.deepEqual(initialWindowSize([display(2560, 1440), display(1440, 900)]), { width: 1296, height: 810 });
});
