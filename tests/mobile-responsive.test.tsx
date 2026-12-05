/**
 * Narrow-viewport / mobile web responsiveness regression tests.
 * Pins viewport metadata, CSS custom variants, dropdown horizontal clamping,
 * and mobile responsive markup across app chrome without altering ≥ 640px desktop classes.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { renderToStaticMarkup as renderStatic } from "react-dom/server";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { clampMenuHorizontal } from "../components/menu-shell.tsx";
import { SettingsDialogBody } from "../components/settings/settings-dialog.tsx";
import { SideThreadPanel } from "../components/side-thread.tsx";
import { MOBILE_SIDEBAR_BREAKPOINT } from "../components/sidebar.tsx";
import { StatsBar } from "../components/stats-bar.tsx";
import { TopBar } from "../components/top-bar.tsx";
import { PracticeDock } from "../components/practice-dock.tsx";

function render(node: React.ReactNode) {
	return parseHTML(
		`<html><body>${renderStatic(<InteractionLayersProvider>{node}</InteractionLayersProvider>)}</body></html>`,
	).document;
}

describe("mobile platform plumbing", () => {
	it("declares viewport-fit=cover and interactiveWidget in app/layout.tsx", () => {
		const layout = readFileSync(new URL("../app/layout.tsx", import.meta.url), "utf8");
		assert.match(layout, /export const viewport:\s*Viewport\s*=/);
		assert.match(layout, /viewportFit:\s*"cover"/);
		assert.match(layout, /interactiveWidget:\s*"resizes-content"/);
	});

	it("declares narrow (< 40rem) and coarse pointer variants in app/globals.css", () => {
		const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
		assert.match(css, /@custom-variant narrow \(@media \(width < 40rem\)\);/);
		assert.match(css, /@custom-variant coarse \(@media \(pointer: coarse\)\);/);
		assert.equal(MOBILE_SIDEBAR_BREAKPOINT, 640);
	});
});

describe("clampMenuHorizontal", () => {
	it("keeps desktop menus aligned to their anchor when they fit", () => {
		const style = clampMenuHorizontal({ right: 20, bottom: 48 }, 352, 1280);
		assert.equal(style.right, 20);
		assert.equal(style.maxWidth, 1264);
	});

	it("clamps a wide right-aligned menu inside a 375px phone viewport", () => {
		// Anchor near left edge: right = 300 would push a 352px menu off the left edge.
		const style = clampMenuHorizontal({ right: 300, bottom: 48 }, 352, 375);
		assert.equal(style.maxWidth, 359);
		assert.equal(style.right, 15); // 375 - 352 - 8
	});

	it("clamps a wide left-aligned menu inside a 320px viewport without overflowing right", () => {
		const style = clampMenuHorizontal({ left: 140, top: 80 }, 352, 320);
		assert.equal(style.maxWidth, 304);
		assert.equal(style.left, 8);
	});
});

describe("responsive chrome markup (desktop intact + narrow/coarse overrides)", () => {
	it("SettingsDialog stacks nav horizontally and goes full-screen below 640px while keeping desktop width classes", () => {
		const doc = render(<SettingsDialogBody onClose={() => {}} />);
		const dialog = doc.querySelector('[data-testid="settings-dialog"]')!;
		const nav = doc.querySelector('[data-testid="settings-nav"]')!;
		assert.ok(dialog.classList.contains("w-[920px]"));
		assert.ok(dialog.classList.contains("narrow:w-screen"));
		assert.ok(dialog.classList.contains("narrow:h-dvh"));
		assert.ok(nav.classList.contains("w-48"));
		assert.ok(nav.classList.contains("narrow:w-full"));
		assert.ok(nav.classList.contains("narrow:flex-row"));
	});

	it("SideThreadPanel becomes a full-screen sheet below 640px while keeping w-[22rem] on desktop", () => {
		const doc = render(<SideThreadPanel><p>Side</p></SideThreadPanel>);
		const panel = doc.querySelector('[data-testid="side-thread-panel"]')!;
		assert.ok(panel.classList.contains("w-[22rem]"));
		assert.ok(panel.classList.contains("narrow:fixed"));
		assert.ok(panel.classList.contains("narrow:w-screen"));
	});

	it("StatsBar wraps gracefully on narrow screens and TopBar clears top safe area", () => {
		const statsDoc = render(<StatsBar turns={[]} />);
		const bar = statsDoc.querySelector('[data-testid="stats-bar"]')!;
		assert.ok(bar.classList.contains("narrow:flex-wrap"));

		const topBarDoc = render(<TopBar><span>Title</span></TopBar>);
		const header = topBarDoc.querySelector("header")!;
		assert.ok(header.classList.contains("h-15"));
		assert.ok(header.classList.contains("narrow:px-2.5"));
	});

	it("PracticeDock hides keyboard shortcut hints on coarse pointers unless compacting", () => {
		const normalDoc = render(
			<PracticeDock problemCallId="p1" input={{ statement: "Solve x + 1 = 2" }} expanded onExpand={() => {}} onSubmit={() => {}} />,
		);
		const normalHint = [...normalDoc.querySelectorAll("span")].find((el) => el.textContent?.includes("submits"));
		assert.ok(normalHint?.classList.contains("coarse:hidden"));

		const compactDoc = render(
			<PracticeDock problemCallId="p1" input={{ statement: "Solve x + 1 = 2" }} expanded compactionRunning onExpand={() => {}} onSubmit={() => {}} />,
		);
		const compactHint = [...compactDoc.querySelectorAll("span")].find((el) => el.textContent?.includes("compacting"));
		assert.ok(compactHint && !compactHint.classList.contains("coarse:hidden"));
	});
});
