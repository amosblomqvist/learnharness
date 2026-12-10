import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { it } from "node:test";
const require = createRequire(import.meta.url);
const { expansionWidth, expandAppWindow } = require("../electron/window-expansion.cjs");

it("preserves the legacy no-argument sidebar floor at every zoom", () => {
	assert.equal(expansionWidth(640, undefined, 2, 800, 928), 928);
	assert.equal(expansionWidth(1200, undefined, .75, 900, 928), 1200);
});
it("widens a companion request in CSS pixels, rounds up, caps to the display and never shrinks", () => {
	assert.equal(expansionWidth(640, 565, 2, 1440, 928), 1130);
	assert.equal(expansionWidth(640, 968, .75, 1440, 928), 726);
	assert.equal(expansionWidth(640, 565.1, 1.25, 1440, 928), 707);
	assert.equal(expansionWidth(640, 565, 2, 1024, 928), 1024);
	assert.equal(expansionWidth(1280, 565, 2, 1024, 928), 1280);
	assert.equal(expansionWidth(640, Number.MAX_VALUE, 2, 1024, 928), 1024);
});
it("only an app-owned window's exact main-frame app origin may request expansion", () => {
	const origin = "http://127.0.0.1:3210";
	const initial = { x: 30, y: 40, width: 640, height: 600 };
	const mainFrame = { url: `${origin}/chat` };
	const contents = { mainFrame, getZoomFactor: () => 2 };
	const changes: Array<typeof initial> = [];
	const win = { getBounds: () => initial, webContents: contents, setBounds: (bounds: typeof initial) => changes.push(bounds) };
	const deps = { BrowserWindow: { fromWebContents: (sender: unknown) => sender === contents ? win : null }, screen: { getDisplayMatching: (bounds: typeof initial) => { assert.equal(bounds, initial); return { workArea: { width: 1024 } }; } }, trustedAppWindows: new Set([win]), origin, sidebarThreshold: 928 };
	const event = { sender: contents, senderFrame: mainFrame };
	expandAppWindow({ sender: {}, senderFrame: mainFrame }, 565, deps);
	expandAppWindow({ sender: contents, senderFrame: { url: mainFrame.url } }, 565, deps);
	mainFrame.url = "https://example.invalid/chat"; expandAppWindow(event, 565, deps); mainFrame.url = `${origin}/chat`;
	deps.trustedAppWindows.clear(); expandAppWindow(event, 565, deps); deps.trustedAppWindows.add(win);
	assert.deepEqual(changes, []);
	expandAppWindow(event, undefined, deps);
	expandAppWindow(event, 565, deps);
	assert.deepEqual(changes, [{ ...initial, width: 928 }, { ...initial, width: 1024 }]);
	const main = readFileSync(new URL("../electron/main.cjs", import.meta.url), "utf8");
	assert.match(main, /ipcMain\.on\("lh:expand-window", \(event, minimumCssWidth\) => expandAppWindow\(event, minimumCssWidth, \{\s*BrowserWindow, screen, trustedAppWindows, origin: new URL\(url\)\.origin,/);
});
it("rejects invalid renderer width arguments and invalid geometry", () => {
	for (const value of [null, "565", {}, [], NaN, Infinity, -1, 0]) assert.equal(expansionWidth(640, value, 2, 1440, 928), 640);
	assert.equal(expansionWidth(640, 565, NaN, 1440, 928), 640);
	assert.equal(expansionWidth(640, 565, 2, NaN, 928), 640);
});
