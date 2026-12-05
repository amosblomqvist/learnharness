/**
 * Inline widgets, frontend (plan D5/D8/D10): the widget-spec dispatch in
 * MarkdownCode, the card states, the iframe document and the view's
 * widgetSource. Static HTML via react-dom/server (effects never run, so a
 * dispatched widget stays at its pending skeleton) + linkedom.
 */

import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { MessageResponse } from "../components/ai-elements/message.tsx";
import { buildFrameSrcDoc, clampHeight, FRAME_BRIDGE_SCRIPT, reduceFrameBridgeState, INITIAL_FRAME_BRIDGE_STATE } from "../components/artifacts/frame-bridge.ts";
import {
	ChatWidgetsContext,
	resolveWidgetFence,
	WidgetCard,
	WIDGET_HEIGHT_BOUNDS,
	WidgetSourceContext,
	widgetThemeCss,
} from "../components/widgets/inline-widget.tsx";
import { projectView, type LhMessage } from "../src/core/index.ts";

const render = (node: React.ReactNode) => renderMarkup(<InteractionLayersProvider>{node}</InteractionLayersProvider>);
const doc = (html: string) => parseHTML(`<!doctype html><html><body>${html}</body></html>`).document;

const SPEC = '{"title":"Binary search","description":"Halve the range each step"}';
const FENCE = "```widget-spec\n" + SPEC + "\n```";
const THEME = widgetThemeCss((property) => ({ "--background": "#141414", "--lh-accent": "#8d8d8d", "color-scheme": "dark" })[property] ?? "x");

function inChat(text: string) {
	return (
		<ChatWidgetsContext.Provider value={{ chatId: "c1", records: new Map() }}>
			<WidgetSourceContext.Provider value={{ messageTimestamp: 1, fenceOffset: 0, text }}>
				<MessageResponse>{text}</MessageResponse>
			</WidgetSourceContext.Provider>
		</ChatWidgetsContext.Provider>
	);
}

describe("widget-spec dispatch", () => {
	it("a closed fence in chat text renders the widget (pending → building skeleton)", () => {
		const text = `Look:\n\n${FENCE}\n\nThen more prose.`;
		const html = render(inChat(text));
		assert.match(html, /data-testid="widget-building"/);
		assert.match(html, /Building visualization…/);
		assert.match(html, /Binary search/, "the parsable title shows");
		assert.doesNotMatch(html, /data-testid="md-code"/);
	});

	it("a still-open fence renders the skeleton with its partial title", () => {
		const text = 'Look:\n\n```widget-spec\n{"title":"Binary search","desc';
		const html = render(inChat(text));
		assert.match(html, /data-testid="widget-building"/);
		assert.match(html, /Binary search/);
	});

	it("outside a chat's assistant text the fence stays a code block", () => {
		const html = render(<MessageResponse>{FENCE}</MessageResponse>);
		assert.match(html, /data-testid="md-code"/);
		assert.doesNotMatch(html, /widget-building/);
		const noSource = render(
			<ChatWidgetsContext.Provider value={{ chatId: "c1", records: new Map() }}>
				<MessageResponse>{FENCE}</MessageResponse>
			</ChatWidgetsContext.Provider>,
		);
		assert.match(noSource, /data-testid="md-code"/, "side chats and other markdown in the chat page carry no widget source");
	});

	it("resolveWidgetFence decides widget-ness from the parser", () => {
		const text = `${FENCE}\n\n\`\`\`widget-spec extra\n{}\n\`\`\`\n\n\`\`\`widget-spec\n{"title":"B"}`;
		assert.equal(resolveWidgetFence(text, SPEC + "\n", false)?.index, 0);
		assert.equal(resolveWidgetFence(text, "{}", false), null, "an info string other than exactly widget-spec is code");
		assert.equal(resolveWidgetFence(text, '{"title":"B"}', false)?.index, 1, "the open trailing fence, matched by body");
		assert.equal(resolveWidgetFence(text, '{"title":"B', true)?.index, 1, "an incomplete block falls back to the open trailing fence");
		assert.equal(resolveWidgetFence(FENCE, '{"ti', true), null, "no open fence to stream into");
	});
});

describe("widget card", () => {
	it("ready: sandbox is exactly allow-scripts; srcDoc carries the theme tokens and the bridge", () => {
		const html = render(<WidgetCard state={{ kind: "ready", title: "Binary search", html: "<!doctype html><html><head><title>t</title></head><body><p>hi</p></body></html>" }} themeCss={THEME} />);
		const iframe = doc(html).querySelector('[data-testid="widget-iframe"]');
		assert.ok(iframe);
		assert.equal(iframe.getAttribute("sandbox"), "allow-scripts");
		assert.equal(iframe.getAttribute("scrolling"), null, "content taller than the clamp scrolls inside");
		const srcDoc = iframe.getAttribute("srcDoc") ?? ""; // react-dom/server keeps the prop's casing
		assert.ok(srcDoc.includes("<head><style>:root{--bg:#141414;"), "tokens right after <head>");
		assert.ok(srcDoc.includes("--accent:#8d8d8d"));
		assert.ok(srcDoc.includes("color-scheme:dark"));
		assert.ok(srcDoc.includes(`${FRAME_BRIDGE_SCRIPT}</body>`), "bridge before </body>");
		assert.match(html, /data-testid="widget-fullscreen"/);
		assert.doesNotMatch(html, /invert/i, "no invert toggle (D5)");
	});

	it("failed: error card with Retry and the raw spec toggle", () => {
		const html = render(<WidgetCard state={{ kind: "failed", title: "Binary search", error: "Invalid widget spec: description: Required", specText: SPEC }} themeCss={THEME} onRetry={() => {}} />);
		const d = doc(html);
		assert.match(d.querySelector('[data-testid="widget-error"]')?.textContent ?? "", /description: Required/);
		const retry = d.querySelector('[data-testid="widget-retry"]');
		assert.ok(retry?.classList.contains("lh-pill"), "Retry is a house pill");
		assert.equal(d.querySelector('[data-testid="widget-spec-toggle"]')?.getAttribute("aria-expanded"), "false");
		assert.equal(d.querySelector("iframe"), null);
	});

	it("widgetThemeCss maps app tokens to widget tokens and strips breakouts", () => {
		const css = widgetThemeCss((property) => (property === "--foreground" ? "#fff}</style><script>" : property === "--font-prose" ? '"Source Sans 3", sans-serif' : ""));
		assert.ok(css.startsWith(":root{--bg:;"));
		assert.ok(css.includes("--text:#fff/stylescript"));
		assert.ok(css.includes('--font-sans:"Source Sans 3", sans-serif'));
		for (const token of ["--bg", "--surface", "--text", "--text-muted", "--accent", "--border", "--success", "--error", "--warning", "--font-sans", "--font-mono"]) {
			assert.ok(css.includes(`${token}:`), token);
		}
		assert.ok(!css.includes("color-scheme"), "no scheme when the app sets none");
	});
});

describe("frame document + height", () => {
	it("injects the style after <head> or prepends it; the bridge before </body> or appends it", () => {
		assert.equal(buildFrameSrcDoc('<html><head lang="x"><title>t</title></head><body>b</body></html>', "S"), `<html><head lang="x"><style>S</style><title>t</title></head><body>b${FRAME_BRIDGE_SCRIPT}</body></html>`);
		assert.equal(buildFrameSrcDoc("<div>b</div>", "S"), `<style>S</style><div>b</div>${FRAME_BRIDGE_SCRIPT}`);
		assert.equal(buildFrameSrcDoc("<header>h</header>", "S"), `<style>S</style><header>h</header>${FRAME_BRIDGE_SCRIPT}`, "<header> is not <head>");
		assert.equal(buildFrameSrcDoc("<div>b</div>"), `<div>b</div>${FRAME_BRIDGE_SCRIPT}`, "no style without one");
	});

	it("widget heights clamp to 180–900", () => {
		assert.equal(clampHeight(40, WIDGET_HEIGHT_BOUNDS), 180);
		assert.equal(clampHeight(512.4, WIDGET_HEIGHT_BOUNDS), 512);
		assert.equal(clampHeight(5000, WIDGET_HEIGHT_BOUNDS), 900);
		assert.equal(reduceFrameBridgeState(INITIAL_FRAME_BRIDGE_STATE, { type: "demo-resize", height: 2000 }, WIDGET_HEIGHT_BOUNDS).height, 900);
	});
});

describe("view widgetSource", () => {
	it("stamps text parts holding widget fences with the timestamp and the message-wide fence offset", () => {
		const assistant = {
			id: "a1",
			role: "assistant",
			timestamp: 42,
			stopReason: "stop",
			content: [
				{ type: "text", text: `one\n\n${FENCE}` },
				{ type: "text", text: "plain prose" },
				{ type: "toolCall", id: "s1", name: "send_to_user", arguments: { message: `${FENCE}\n\n${FENCE}` } },
			],
		} as unknown as LhMessage;
		const texts = projectView([assistant])[0]!.parts.filter((part) => part.type === "text");
		assert.deepEqual(texts.map((part) => part.widgetSource), [
			{ messageTimestamp: 42, fenceOffset: 0 },
			undefined,
			{ messageTimestamp: 42, fenceOffset: 1 },
		]);
	});
});
