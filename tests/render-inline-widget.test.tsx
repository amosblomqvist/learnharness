/**
 * Inline widgets, frontend (plan D5/D8/D10): the widget-spec dispatch in
 * MarkdownCode, the card states, the iframe document and the view's
 * widgetSource. Static HTML via react-dom/server (effects never run, so a
 * dispatched widget stays at its pending skeleton) + linkedom. The response
 * ordering tests mount InlineWidget with react-dom/client and a stubbed fetch.
 */

import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { createNotifyHub, ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { MessageResponse } from "../components/ai-elements/message.tsx";
import { buildFrameSrcDoc, clampHeight, FRAME_BRIDGE_SCRIPT, reduceFrameBridgeState, INITIAL_FRAME_BRIDGE_STATE } from "../components/artifacts/frame-bridge.ts";
import {
	ChatWidgetsContext,
	InlineWidget,
	resolveWidgetFence,
	WidgetCard,
	WIDGET_HEIGHT_BOUNDS,
	WidgetSourceContext,
	widgetThemeCss,
} from "../components/widgets/inline-widget.tsx";
import { createWidgetService } from "../src/server/widgets.ts";
import { numberWidgetFences, parseWidgetSegments, MAX_WIDGET_RETRIES, projectView, widgetId, type LhMessage, type WidgetRecord } from "../src/core/index.ts";

const render = (node: React.ReactNode) => renderMarkup(<InteractionLayersProvider>{node}</InteractionLayersProvider>);
const doc = (html: string) => parseHTML(`<!doctype html><html><body>${html}</body></html>`).document;

const SPEC = '{"title":"Binary search","description":"Halve the range each step"}';
const FENCE = "```widget-spec\n" + SPEC + "\n```";
const THEME = widgetThemeCss((property) => ({ "--background": "#141414", "--lh-accent": "#8d8d8d", "color-scheme": "dark" })[property] ?? "x");

function inChat(text: string) {
	return (
		<ChatWidgetsContext.Provider value={{ chatId: "c1", records: new Map() }}>
			<WidgetSourceContext.Provider value={{ messageTimestamp: 1, fenceOffset: 0, text }}>
				<MessageResponse>{numberWidgetFences(text)}</MessageResponse>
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

	it("only parser-recognised fences are numbered; identical specs stay distinct", () => {
		const text = `${FENCE}\n\n\`\`\`widget-spec extra\n{}\n\`\`\`\n\n${FENCE}\n\n\`\`\`widget-spec\n{"title":"B"}`;
		const openers = numberWidgetFences(text).split("\n").filter((line) => line.startsWith("```widget-spec"));
		assert.deepEqual(openers, ["```widget-spec lh-widget=0", "```widget-spec extra", "```widget-spec lh-widget=1", "```widget-spec lh-widget=2"]);
		assert.equal(resolveWidgetFence(text, "lh-widget=0")?.index, 0);
		assert.equal(resolveWidgetFence(text, "lh-widget=1")?.index, 1, "the second identical body is the second widget");
		assert.equal(resolveWidgetFence(text, "lh-widget=2")?.closed, false);
		assert.equal(resolveWidgetFence(text, "extra"), null);
		assert.equal(resolveWidgetFence(text, ""), null);
		assert.equal(resolveWidgetFence(text, "lh-widget=3"), null);
	});

	it("each rendered duplicate fence mounts its own widget", () => {
		const html = render(inChat(`${FENCE}\n\nbetween\n\n${FENCE}`));
		assert.equal(doc(html).querySelectorAll('[data-testid="widget-building"]').length, 2);
		assert.doesNotMatch(html, /data-testid="md-code"/);
	});
});

/** Mount one InlineWidget; every fetch waits for the test to answer it. */
async function mount(closed: boolean, run: (ctx: {
	html: () => string;
	close: () => Promise<void>;
	changed: () => Promise<void>;
	answer: (index: number, response: Response) => Promise<void>;
	requests: () => number;
	id: WidgetRecord["id"];
	click: (testId: string) => Promise<void>;
	/** Deliver a runtime error from the widget's iframe. */
	crash: (message: string) => Promise<void>;
}) => Promise<void>) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const pending: Array<(response: Response) => void> = [];
	const globals = globalThis as Record<string, unknown>;
	const stubs = {
		window: Object.assign(dom.window, { matchMedia: () => ({ addEventListener() {}, removeEventListener() {} }) }),
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		MutationObserver: dom.window.MutationObserver,
		getComputedStyle: () => ({ getPropertyValue: () => "" }),
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: () => new Promise<Response>((resolve) => pending.push(resolve)),
	};
	const previous = new Map(Object.keys(stubs).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(stubs)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	const { createRoot } = await import("react-dom/client");
	const host = dom.document.getElementById("root")!;
	const root = createRoot(host);
	let emit: (data: string) => void = () => {};
	const connect = (): NotifySource => ({
		close() {},
		onOpen() {},
		onEvent(name, cb) { if (name === "widget-changed") emit = cb; },
	});
	const chat = { chatId: "c1", records: new Map<string, WidgetRecord>() };
	const id = await widgetId({ chatId: "c1", messageTimestamp: 1, index: 0, specText: SPEC });
	const tick = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
	const show = (isClosed: boolean) => act(async () => root.render(
		<ServerEventsProvider connect={connect}>
			<InteractionLayersProvider>
				<InlineWidget chat={chat} source={{ messageTimestamp: 1, fenceOffset: 0 }} fence={{ kind: "widget", index: 0, specText: SPEC, closed: isClosed }} fallback={<p>raw fence</p>} />
			</InteractionLayersProvider>
		</ServerEventsProvider>,
	));
	try {
		await show(closed);
		await tick();
		await run({
			html: () => host.innerHTML,
			close: async () => { await show(true); await tick(); },
			changed: async () => { await act(async () => emit(JSON.stringify({ chatId: "c1", widgetId: id }))); await tick(); },
			answer: async (index, response) => { await act(async () => pending[index]!(response)); await tick(); },
			requests: () => pending.length,
			id,
			click: async (testId) => {
				const button = host.querySelector(`[data-testid="${testId}"]`)!;
				const propsKey = Object.keys(button).find((key) => key.startsWith("__reactProps"))!;
				const props = (button as unknown as Record<string, { onClick: (e: unknown) => void }>)[propsKey]!;
				await act(async () => props.onClick({ detail: 0, currentTarget: button }));
				await tick();
			},
			crash: async (message) => {
				const frame = host.querySelector("iframe")!;
				const source = {};
				Object.defineProperty(frame, "contentWindow", { configurable: true, value: source });
				await act(async () => {
					const event = new dom.window.Event("message");
					Object.assign(event, { source, data: { type: "demo-error", message } });
					dom.window.dispatchEvent(event);
				});
				await tick();
			},
		});
	} finally {
		await act(async () => root.unmount());
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
	}
}

describe("widget response ordering", () => {
	const record = (id: WidgetRecord["id"]): WidgetRecord => ({ id, specText: SPEC, status: "failed", kind: "build", error: "from the server", failedAt: "2026-01-01" });
	const notFound = () => Response.json({ error: "Not found" }, { status: 404 });

	it("a stale 404 arriving after a newer record does not replace it", async () => {
		await mount(true, async ({ html, changed, answer, requests, id }) => {
			await changed();
			assert.equal(requests(), 2);
			await answer(1, Response.json(record(id)));
			assert.match(html(), /from the server/);
			await answer(0, notFound());
			assert.match(html(), /from the server/);
			assert.doesNotMatch(html(), /raw fence/);
			await changed();
			await answer(2, notFound());
			assert.match(html(), /from the server/, "even a current 404 keeps a known record");
		});
	});

	it("a 404 for a freshly closed fence keeps the skeleton", async () => {
		await mount(false, async ({ html, close, answer, requests }) => {
			assert.equal(requests(), 0);
			await close();
			await answer(0, notFound());
			assert.match(html(), /widget-building/);
			assert.doesNotMatch(html(), /raw fence/);
		});
	});

	it("a 404 for a fence settled at mount falls back to the code block until a record appears", async () => {
		await mount(true, async ({ html, changed, answer, id }) => {
			await answer(0, notFound());
			assert.match(html(), /raw fence/);
			await changed();
			await answer(1, Response.json(record(id)));
			assert.match(html(), /from the server/);
		});
	});
});

describe("widget actions", () => {
	const failed = (id: WidgetRecord["id"], extra: { kind?: "build" | "invalid_spec"; retries?: number } = {}): WidgetRecord => ({ id, specText: SPEC, status: "failed", kind: "build", error: "nope", failedAt: "2026-01-01", ...extra });

	it("a ready widget whose repair is refused (429) stays ready with a notice", async () => {
		await mount(true, async ({ html, answer, click, crash, id }) => {
			await answer(0, Response.json({ id, specText: SPEC, status: "ready", html: "<p>works</p>", builtAt: "2026-01-01", repairs: 0 }));
			await crash("boom");
			await click("widget-fix");
			assert.match(html(), /widget-building/);
			await answer(1, Response.json({ error: "builder busy, retry later" }, { status: 429 }));
			assert.match(html(), /data-testid="widget-iframe"/);
			assert.match(html(), /widget-action-error/);
			assert.match(html(), /builder busy, retry later/);
			assert.doesNotMatch(html(), /widget-failed/);
		});
	});

	it("Retry is hidden for an invalid spec and at the retry cap", async () => {
		for (const extra of [{ kind: "invalid_spec" }, { retries: MAX_WIDGET_RETRIES }] as const) {
			await mount(true, async ({ html, answer, id }) => {
				await answer(0, Response.json(failed(id, extra)));
				assert.match(html(), /widget-failed/);
				assert.doesNotMatch(html(), /widget-retry/);
			});
		}
	});

	it("a retries-exhausted 429 keeps the failed card and removes Retry", async () => {
		await mount(true, async ({ html, answer, click, id }) => {
			await answer(0, Response.json(failed(id)));
			await click("widget-retry");
			await answer(1, Response.json({ error: "This widget has used all 5 retries" }, { status: 429 }));
			assert.match(html(), /nope/);
			assert.match(html(), /used all 5 retries/);
			assert.doesNotMatch(html(), /widget-retry/);
		});
	});
});

describe("widget card", () => {
	it("ready: sandbox is exactly allow-scripts; srcDoc carries the theme tokens and the bridge", () => {
		const html = render(<WidgetCard state={{ kind: "ready", title: "Binary search", html: "<!doctype html><html><head><title>t</title></head><body><p>hi</p></body></html>" }} themeCss={THEME} />);
		const iframe = doc(html).querySelector('[data-testid="widget-iframe"]');
		assert.ok(iframe);
		assert.equal(iframe.getAttribute("sandbox"), "allow-scripts");
		assert.equal(iframe.getAttribute("scrolling"), "no", "inline iframe grows with its content; no inner scrollbar");
		const srcDoc = iframe.getAttribute("srcDoc") ?? ""; // react-dom/server keeps the prop's casing
		assert.ok(srcDoc.includes("<head><style>:root{--bg:#141414;"), "tokens right after <head>");
		assert.ok(srcDoc.includes("--accent:#8d8d8d"));
		assert.ok(srcDoc.includes("color-scheme:dark"));
		assert.ok(srcDoc.includes(`${FRAME_BRIDGE_SCRIPT}</body>`), "bridge before </body>");
		assert.match(html, /data-testid="widget-fullscreen"/);
		const wrapper = doc(html).querySelector('[data-testid="widget"]');
		assert.ok(wrapper);
		assert.doesNotMatch(wrapper.className, /\b(border|bg-card|rounded-xl|p-4)\b/, "ready widget has no card chrome");
		assert.ok(!wrapper.textContent?.includes("Binary search"), "spec title is not rendered inline");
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

	it("failed: an invalid spec keeps the spec toggle and explains why there is no Retry", () => {
		const d = doc(render(<WidgetCard state={{ kind: "failed", error: "Invalid JSON", specText: SPEC, invalidSpec: true }} themeCss={THEME} />));
		assert.equal(d.querySelector('[data-testid="widget-retry"]'), null);
		assert.equal(d.querySelector('[data-testid="widget-invalid-spec"]')?.textContent, "This visualization can’t be rebuilt.");
		assert.ok(d.querySelector('[data-testid="widget-spec-toggle"]'));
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

	it("without <head> the style never precedes the doctype", () => {
		assert.equal(buildFrameSrcDoc("<!DOCTYPE html><p>b</p>", "S"), `<!DOCTYPE html><style>S</style><p>b</p>${FRAME_BRIDGE_SCRIPT}`);
		assert.equal(buildFrameSrcDoc('<!doctype html>\n<html lang="en"><body>b</body></html>', "S"), `<!doctype html>\n<html lang="en"><style>S</style><body>b${FRAME_BRIDGE_SCRIPT}</body></html>`);
		assert.equal(buildFrameSrcDoc("<!-- w -->\n<!doctype html><p>b</p>", "S"), `<!-- w -->\n<!doctype html><style>S</style><p>b</p>${FRAME_BRIDGE_SCRIPT}`);
		assert.equal(buildFrameSrcDoc("<html><body>b</body></html>", "S"), `<html><style>S</style><body>b${FRAME_BRIDGE_SCRIPT}</body></html>`);
	});

	it("widget heights clamp to 180–4000", () => {
		assert.equal(clampHeight(40, WIDGET_HEIGHT_BOUNDS), 180);
		assert.equal(clampHeight(512.4, WIDGET_HEIGHT_BOUNDS), 512);
		assert.equal(clampHeight(5000, WIDGET_HEIGHT_BOUNDS), 4000);
		assert.equal(reduceFrameBridgeState(INITIAL_FRAME_BRIDGE_STATE, { type: "demo-resize", height: 5000 }, WIDGET_HEIGHT_BOUNDS).height, 4000);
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

describe("client and server widget ids", () => {
	it("agree for text + send_to_user + text fences", async () => {
		const content = [
			{ type: "text", text: `a\n\n${FENCE}\n\n${FENCE}` },
			{ type: "toolCall", id: "s1", name: "send_to_user", arguments: { message: FENCE } },
			{ type: "text", text: `b\n\n${FENCE}` },
		];
		const message = { id: "a1", role: "assistant", timestamp: 42, stopReason: "stop", content } as unknown as LhMessage;
		const stored: string[] = [];
		const service = createWidgetService({
			chatStore: {
				getWidget: () => null,
				putWidget: (_chatId, widget) => stored.push(widget.id) > 0,
				listWidgets: () => [],
			},
			build: async () => ({ ok: true, html: "<p></p>" }),
		});
		service.observe("c1", { type: "message_end", message: message as never });
		await service.idle();

		const clientIds: string[] = [];
		for (const part of projectView([message])[0]!.parts) {
			if (part.type !== "text" || !part.widgetSource) continue;
			const { messageTimestamp, fenceOffset } = part.widgetSource;
			for (const segment of parseWidgetSegments(part.text ?? "")) {
				if (segment.kind !== "widget") continue;
				clientIds.push(await widgetId({ chatId: "c1", messageTimestamp, index: fenceOffset + segment.index, specText: segment.specText }));
			}
		}
		assert.equal(new Set(clientIds).size, 4);
		assert.deepEqual([...new Set(stored)].sort(), [...clientIds].sort());
	});
});
