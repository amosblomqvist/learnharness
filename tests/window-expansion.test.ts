import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { panelChromeMinimum, panelExpansionTarget, panelMinimumFrame } from "../components/right-panel-state";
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
	assert.equal(expansionWidth(640, 565, 2, 1440, 928, 624), 1146, "native frame inset is additional to the requested viewport");
	assert.equal(expansionWidth(640, 565, 2, 1024, 928, 624), 1024, "cap is still on outer bounds");
	assert.equal(expansionWidth(1280, 565, 2, 1024, 928), 1280);
	assert.equal(expansionWidth(640, Number.MAX_VALUE, 2, 1024, 928), 1024);
});
it("only an app-owned window's exact main-frame app origin may request expansion", () => {
	const origin = "http://127.0.0.1:3210";
	const initial = { x: 30, y: 40, width: 640, height: 600 };
	const mainFrame = { url: `${origin}/chat` };
	const contents = { mainFrame, getZoomFactor: () => 2 };
	const changes: Array<typeof initial> = [];
	const win = { getBounds: () => initial, getContentBounds: () => ({ ...initial, width: 632 }), webContents: contents, setBounds: (bounds: typeof initial) => changes.push(bounds) };
	const deps = { BrowserWindow: { fromWebContents: (sender: unknown) => sender === contents ? win : null }, screen: { getDisplayMatching: (bounds: typeof initial) => { assert.equal(bounds, initial); return { workArea: { width: 1024 } }; } }, trustedAppWindows: new Set([win]), origin, sidebarThreshold: 928 };
	const event = { sender: contents, senderFrame: mainFrame };
	expandAppWindow({ sender: {}, senderFrame: mainFrame }, 565, deps);
	expandAppWindow({ sender: contents, senderFrame: { url: mainFrame.url } }, 565, deps);
	mainFrame.url = "https://example.invalid/chat"; expandAppWindow(event, 565, deps); mainFrame.url = `${origin}/chat`;
	deps.trustedAppWindows.clear(); expandAppWindow(event, 565, deps); deps.trustedAppWindows.add(win);
	assert.deepEqual(changes, []);
	expandAppWindow(event, undefined, deps);
	expandAppWindow(event, 400, deps);
	expandAppWindow(event, 565, deps);
	assert.deepEqual(changes, [{ ...initial, width: 928 }, { ...initial, width: 808 }, { ...initial, width: 1024 }]);
	const main = readFileSync(new URL("../electron/main.cjs", import.meta.url), "utf8");
	assert.match(main, /ipcMain\.on\("lh:expand-window", \(event, minimumCssWidth\) => expandAppWindow\(event, minimumCssWidth, \{\s*BrowserWindow, screen, trustedAppWindows, origin: new URL\(url\)\.origin,/);
});
it("one reveal survives real WCO and client/frame rerounding at fractional desktop zoom", () => {
	const min = (overlay: number) => panelMinimumFrame(panelChromeMinimum(overlay, 16));
	// Exact Windows artefact: old CSS request 587 became 881 DIP, but a
	// 1-DIP overlay drift raised the minimum past the resulting frame 587.
	const oldTarget = Math.ceil(panelMinimumFrame(90.65625 + 11 * 16));
	assert.equal(expansionWidth(640, oldTarget, 1.5, 1024, 928), 881);
	assert.ok(587 < panelMinimumFrame(91.32292175292969 + 11 * 16));
	// The same drift matters with the revised persistent header minimum.
	assert.equal(Math.ceil(min(90.65625)), 635);
	assert.ok(635 < min(91.32292175292969) + 1);
	for (const zoom of [1.25, 1.5, 1.75]) {
		const overlay = zoom === 1.5 ? 90.65625 : 137 / zoom;
		const measuredOutside = 1; // viewport and frame measurements need not round identically
		const target = panelExpansionTarget(min(overlay), measuredOutside, true, 288, 928);
		const nativeWidth = expansionWidth(640, target, zoom, 1200, 928, 624);
		// Round the resulting client width down, allow a one-DIP changed
		// inset, and a further one-CSS-pixel frame/viewport discrepancy.
		const resultingFrame = Math.floor((nativeWidth - 17) / zoom) - 2;
		assert.ok(resultingFrame >= min(overlay + 1 / zoom), `at zoom ${zoom}, ${resultingFrame} fits rerounded minimum`);
	}
	// The request margin must not change the actual visibility threshold.
	assert.equal(min(68), 612);
	assert.equal(min(137), 681, '640 DIP at zoom 1 now correctly suppresses the wider persistent header');
	const capped = expansionWidth(640, panelExpansionTarget(min(68), 0, true, 288, 928), 2, 1024, 928);
	assert.equal(capped, 1024); assert.ok(capped / 2 < min(68), "impossible display remains suppressed by actual geometry");
	assert.equal(panelExpansionTarget(640, 288, true, 288, 928), 932);
	assert.equal(panelExpansionTarget(923, 0, true, 288, 928), 1215, "margin and native ceil account for returning sidebar");
});
it("rejects invalid renderer width arguments and invalid geometry", () => {
	for (const value of [null, "565", {}, [], NaN, Infinity, -1, 0]) assert.equal(expansionWidth(640, value, 2, 1440, 928), 640);
	assert.equal(expansionWidth(640, 565, NaN, 1440, 928), 640);
	assert.equal(expansionWidth(640, 565, 2, NaN, 928), 640);
});
