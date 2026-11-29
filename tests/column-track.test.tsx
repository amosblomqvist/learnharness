/**
 * Hybrid column layout (column-layout wave, T4): the tracker's grouping
 * grammar, its stick-to-right controller, and the two layouts chat.tsx
 * renders — vertical keeps today's Conversation tree untouched, "columns"
 * pans the turns while the dock floats over the board's bottom edge.
 */

import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToString } from "react-dom/server";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import {
	COLUMN_MIN_WIDTH,
	COLUMN_FIT_RATIO,
	COLUMN_JUMP_SELECTOR,
	ColumnTrack,
	crossesColumnBottom,
	jumpTarget,
	leftBehind,
	boardColumnWidth,
	boardFits,
	columnAtRightEnd,
	columnStickTarget,
	columnTrackSignature,
	groupMessagesIntoColumns,
	scrollbarAxisAt,
	verticalScrollerAt,
	type ColumnGroup,
} from "../components/column-track.tsx";
import { Chat } from "../components/chat.tsx";
import { ActivityProvider } from "../components/activity-dock.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { PluginsProvider } from "../components/plugins.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { SidebarProvider } from "../components/sidebar.tsx";
import { DEFAULT_THEME } from "../src/core/themes.ts";
import type { AppearanceSettings } from "../src/core/settings.ts";
import type { LhViewMessage } from "../src/core/view.ts";

const user = (id: string, text = "why is the sky blue"): LhViewMessage => ({ id, role: "user", parts: [{ type: "text", text }] });
const assistant = (id: string, text = "Rayleigh scattering."): LhViewMessage => ({ id, role: "assistant", parts: [{ type: "text", text }] });
const steer = (id: string): LhViewMessage => ({ id, role: "user", parts: [{ type: "text", text: "sub-agent finished" }], metadata: { subagentResult: { summary: "done" } } });
const handoff = (id: string): LhViewMessage => ({ id, role: "user", parts: [{ type: "data-probe-handoff", data: {} }] });
const marker = (id: string): LhViewMessage => ({ id, role: "user", parts: [{ type: "data-graph-context", data: { nodes: [] } }] });
const groupKeys = (groups: ColumnGroup[]) => groups.map((group) => group.key);
const groupSizes = (groups: ColumnGroup[]) => groups.map((group) => group.messages.length);

describe("groupMessagesIntoColumns — one pane per exchange", () => {
	it("an empty transcript has no panes", () => {
		assert.deepEqual(groupMessagesIntoColumns([]), []);
	});

	it("each learner message opens a pane that keeps the teacher's replies", () => {
		const messages = [user("u1"), assistant("a1"), assistant("a2"), user("u2"), assistant("a3")];
		const groups = groupMessagesIntoColumns(messages);
		assert.deepEqual(groupKeys(groups), ["u1", "u2"]);
		assert.deepEqual(groupSizes(groups), [3, 2]);
		// startIndex stays the transcript's position: rows read phase/streaming
		// state from absolute indices.
		assert.deepEqual(groups.map((group) => group.startIndex), [0, 3]);
		assert.deepEqual(groups[1]!.messages.map((message) => message.id), ["u2", "a3"]);
	});

	it("a transcript that opens with the teacher (or a marker card) still gets a pane", () => {
		assert.deepEqual(groupKeys(groupMessagesIntoColumns([assistant("a1")])), ["a1"]);
		const groups = groupMessagesIntoColumns([marker("m1"), user("u1"), assistant("a1")]);
		assert.deepEqual(groupKeys(groups), ["m1", "u1"]);
		assert.deepEqual(groupSizes(groups), [1, 2]);
	});

	it("marker cards between turns stay in the exchange they follow", () => {
		const groups = groupMessagesIntoColumns([user("u1"), assistant("a1"), marker("m1"), user("u2")]);
		assert.deepEqual(groupKeys(groups), ["u1", "u2"]);
		assert.deepEqual(groupSizes(groups), [3, 1]);
	});

	it("a sub-agent steer delivery is a pane of its own — it is not a learner turn", () => {
		const groups = groupMessagesIntoColumns([user("u1"), assistant("a1"), steer("s1"), assistant("a2")]);
		assert.deepEqual(groupKeys(groups), ["u1", "s1"]);
		assert.deepEqual(groupSizes(groups), [2, 2]);
		assert.deepEqual(groups[1]!.messages.map((message) => message.id), ["s1", "a2"]);
	});

	it("the probe→teach handoff card is a pane of its own too", () => {
		const groups = groupMessagesIntoColumns([user("p1"), assistant("a1"), handoff("h1"), user("u1"), assistant("a2")]);
		assert.deepEqual(groupKeys(groups), ["p1", "h1", "u1"]);
		assert.deepEqual(groupSizes(groups), [2, 1, 2]);
		assert.equal(groups[1]!.startIndex, 2);
	});

	it("legacy transcripts with empty ids still key every pane uniquely", () => {
		const groups = groupMessagesIntoColumns([{ ...user("u1"), id: "" }, { ...user("u2"), id: "" }]);
		assert.deepEqual(groupKeys(groups), ["col-0", "col-1"]);
	});
});

describe("stick-to-right — pure controller state", () => {
	it("the target is the right end of the track", () => {
		assert.equal(columnStickTarget({ scrollWidth: 1200, clientWidth: 800 }), 400);
		assert.equal(columnStickTarget({ scrollWidth: 700, clientWidth: 800 }), 0, "a track narrower than its viewport has no pan");
	});

	it("following holds at the right end and stops when panned into history", () => {
		const track = (scrollLeft: number) => ({ scrollLeft, scrollWidth: 1200, clientWidth: 800 });
		assert.equal(columnAtRightEnd(track(400)), true);
		assert.equal(columnAtRightEnd(track(40)), false, "an older pane is being read");
		assert.equal(columnAtRightEnd(track(380)), true, "within the stick slack: still following");
		assert.equal(columnAtRightEnd(track(0)), false);
	});

	it("the signature changes for a new pane, a new message and streamed text", () => {
		const first = groupMessagesIntoColumns([user("u1"), assistant("a1", "Ray")]);
		const streamed = groupMessagesIntoColumns([user("u1"), assistant("a1", "Rayleigh")]);
		const nextTurn = groupMessagesIntoColumns([user("u1"), assistant("a1", "Ray"), user("u2")]);
		const untouched = groupMessagesIntoColumns([user("u1"), assistant("a1", "Ray")]);
		assert.notEqual(columnTrackSignature(first), columnTrackSignature(streamed));
		assert.notEqual(columnTrackSignature(first), columnTrackSignature(nextTurn));
		assert.equal(columnTrackSignature(first), columnTrackSignature(untouched), "same content, same signal — no re-pin");
		assert.equal(columnTrackSignature([]), "0");
	});
});

/** A linkedom document with the browser globals the client render needs, and
 *  the undo for it (the repo's component-test pattern). */
function installDom() {
	const dom = parseHTML(`<!doctype html><html><body><div id="root"></div></body></html>`);
	const previous = new Map<string, PropertyDescriptor | undefined>();
	const globals = globalThis as Record<string, unknown>;
	for (const [key, value] of Object.entries({
		window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		IS_REACT_ACT_ENVIRONMENT: true,
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	return {
		document: dom.document,
		window: dom.window,
		restore() {
			for (const [key, descriptor] of previous) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else delete globals[key];
			}
		},
	};
}

/** linkedom has no layout: the track's metrics are the synthetic geometry the
 *  controller reads (scrollWidth 1200 in an 800 viewport → 400 px of pan). */
function setTrackMetrics(track: Element, width: number, viewport: number) {
	const metrics = { scrollLeft: 0 };
	Object.defineProperty(track, "scrollWidth", { configurable: true, get: () => width });
	Object.defineProperty(track, "clientWidth", { configurable: true, get: () => viewport });
	Object.defineProperty(track, "scrollLeft", {
		configurable: true,
		get: () => metrics.scrollLeft,
		set: (value: number) => { metrics.scrollLeft = value; },
	});
	return metrics;
}

describe("ColumnTrack — panes, reserve and the horizontal follow", () => {
	it("renders the exchanges left to right; the tail rides the newest pane and the dock's height is reserved", async () => {
		const dom = installDom();
		try {
			const { createRoot } = await import("react-dom/client");
			const root = createRoot(dom.document.getElementById("root")!);
			try {
				const groups = groupMessagesIntoColumns([user("u1"), assistant("a1"), user("u2"), assistant("a2")]);
				await act(async () => root.render(
					<ColumnTrack
						groups={groups}
						tail={<span data-testid="tail" />}
						renderGroup={(group) => <div data-testid="row">{group.key}</div>}
					/>,
				));
				const panes = [...dom.document.querySelectorAll('[data-testid="column-pane"]')];
				assert.equal(panes.length, 2, "one pane per exchange");
				assert.deepEqual(panes.map((pane) => pane.querySelector('[data-testid="row"]')!.textContent), ["u1", "u2"]);
				// The dock is not a pane of the track any more: it floats over the
				// board's bottom edge, and its height is reserved inside the track so
				// no column's last lines end up underneath it.
				assert.equal(dom.document.querySelector('[data-testid="column-dock-pane"]'), null);
				assert.equal(dom.document.querySelector('[data-testid="column-dock-layer"]'), null, "the layer belongs to chat.tsx");
				// The newest turn's live tail sits at the bottom of the newest pane.
				assert.equal(panes[1]!.querySelector('[data-testid="tail"]') !== null, true);
				assert.equal(panes[0]!.querySelector('[data-testid="tail"]'), null);
				// Every pane is its own session-find root.
				assert.equal(panes[0]!.hasAttribute("data-session-find-root"), true);
			} finally {
				await act(async () => root.unmount());
			}
		} finally {
			dom.restore();
		}
	});

	it("pins to the right end on new content and pauses when scrolled into history", async () => {
		const dom = installDom();
		try {
			const { createRoot } = await import("react-dom/client");
			const root = createRoot(dom.document.getElementById("root")!);
			try {
				const render = async (groups: ColumnGroup[]) => act(async () => root.render(
					<ColumnTrack groups={groups} renderGroup={() => <div data-testid="row" />} />,
				));
				await render(groupMessagesIntoColumns([user("u1"), assistant("a1")]));
				const track = dom.document.querySelector('[data-testid="column-track"]')!;
				const metrics = setTrackMetrics(track, 1200, 800);
				assert.equal(dom.document.querySelector('[data-testid="column-jump-latest"]'), null, "no pill: the way back lives at the right edge");
				assert.equal(dom.document.querySelector('button'), null, "the track adds no button of its own");

				// A new turn (and any streamed text in it) pins the track to its right end.
				await render(groupMessagesIntoColumns([user("u1"), assistant("a1"), user("u2"), assistant("a2")]));
				assert.equal(metrics.scrollLeft, 400);
				await render(groupMessagesIntoColumns([user("u1"), assistant("a1"), user("u2"), assistant("a2", "streamed further")]));
				assert.equal(metrics.scrollLeft, 400);

				// The learner pans back into history: the follow stops...
				metrics.scrollLeft = 0;
				await act(async () => { track.dispatchEvent(new dom.window.Event("scroll", { bubbles: true })); });
				assert.equal(dom.document.querySelector('[data-testid="column-jump-latest"]'), null, "a paused track still offers no pill");

				// ...and the pane being read stays put when tokens keep arriving.
				await render(groupMessagesIntoColumns([user("u1"), assistant("a1"), user("u2"), assistant("a2", "streamed even further")]));
				assert.equal(metrics.scrollLeft, 0);

				// The way back is the track's own scroll (the right-edge disc asks
				// for the same target): reaching the end by hand resumes the follow.
				metrics.scrollLeft = 400;
				await act(async () => { track.dispatchEvent(new dom.window.Event("scroll", { bubbles: true })); });
				await render(groupMessagesIntoColumns([user("u1"), assistant("u2"), assistant("a2", "streamed on")]));
				assert.equal(metrics.scrollLeft, 400);
			} finally {
				await act(async () => root.unmount());
			}
		} finally {
			dom.restore();
		}
	});
});

/** The chat's provider stack (app/layout.tsx + AppShell), as
 *  tests/chat-dev-render.test.tsx builds it. */
function chatHtml(appearance: AppearanceSettings | undefined): string {
	const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	return renderToString(
		<AppRouterContext.Provider value={router}>
			<PathnameContext.Provider value="/chat/chat_column_render">
				<ServerEventsProvider>
					<PluginsProvider>
						<AppearanceProvider initialAppearance={appearance} initialTheme={DEFAULT_THEME}>
							<SidebarProvider>
								<ActivityProvider>
									<InteractionLayersProvider>
										<SettingsDialogProvider>
											<Chat chatId="chat_column_render" title="Column render" kind="teach" initialMessages={[]} initialConfigured={false} />
										</SettingsDialogProvider>
									</InteractionLayersProvider>
								</ActivityProvider>
							</SidebarProvider>
						</AppearanceProvider>
					</PluginsProvider>
				</ServerEventsProvider>
			</PathnameContext.Provider>
		</AppRouterContext.Provider>,
	);
}

describe("the board is decided by the measure, not chosen", () => {
	it("the stored layout field no longer picks the tree: the board renders first", () => {
		// The decision is a measurement (components/chat.tsx): null = not measured
		// yet renders the board, so a wide window never flashes the vertical tree.
		// The old setting is inert — a stored "vertical" cannot override it.
		for (const appearance of [undefined, { layout: "vertical" } as AppearanceSettings, { layout: "columns" } as AppearanceSettings]) {
			const html = chatHtml(appearance);
			assert.match(html, /class="lh-column-track[^"]*"/);
		}
	});

	it("the track carries a floating dock layer over its bottom edge", () => {
		const html = chatHtml({ layout: "columns" });
		assert.match(html, /class="lh-column-track[^"]*"/);
		assert.equal(html.includes("lh-transcript-column"), false, "the vertical transcript column is not rendered");
		assert.equal(html.includes("dock-spacer"), false, "column mode needs no dock reserve");
		// The dock is not a pane: it floats over the board in its own inert layer,
		// so it stays put wherever the learner pans.
		assert.equal(html.includes("column-dock-pane"), false, "the dock is no longer a column");
		const layer = html.slice(html.indexOf('data-testid="column-dock-layer"'));
		assert.match(layer, /data-attachment-composer/, "the composer lives in the floating layer");
	});
});

describe("the board appears at 2.5 columns of the learner's measure", () => {
	it("Full has no measure, so it reads vertically", () => {
		assert.equal(boardColumnWidth(null, 16), null);
	});
	it("the column is the width the vertical transcript gives at that setting", () => {
		// Vertical: box (setting + 1)rem, text that minus 82px; the board column
		// is the text's box, so the text comes out the same width in both.
		for (const setting of [18, 26, 34, 46, 60, 120]) {
			const column = boardColumnWidth(setting, 16);
			assert.equal(column, (setting - 2) * 16, `${setting}rem`);
			assert.equal((column ?? 0) - 34, (setting + 1) * 16 - 82, `${setting}rem: same line length`);
		}
	});
	it("never under 200px, however small the setting", () => {
		assert.equal(COLUMN_MIN_WIDTH, 200);
		assert.equal(boardColumnWidth(14, 16), 200);
		assert.equal(boardColumnWidth(10, 16), 200);
	});
	it("needs 2.5 columns of room in the session area", () => {
		const padding = 64;
		assert.equal(COLUMN_FIT_RATIO, 2.5);
		// 2.5 * 704 = 1760: the session area must be that wide, plus the padding.
		assert.equal(boardFits(1760 + padding, 704, padding), true);
		assert.equal(boardFits(1759 + padding, 704, padding), false);
		// Narrower columns come in sooner.
		assert.equal(boardFits(640 + padding, 256, padding), true);
		assert.equal(boardFits(639 + padding, 256, padding), false);
	});
	it("no measure, no board", () => {
		assert.equal(boardFits(4000, 0, 64), false);
	});
});


describe("a wheel on a scrollbar belongs to that bar", () => {
	// A 400x300 box whose 8px bars take layout room: content box 392x292,
	// scrolled in both directions.
	const box = (over: Partial<Record<string, number>> = {}) => ({
		offsetWidth: 400, offsetHeight: 300,
		clientWidth: 392, clientHeight: 292,
		scrollWidth: 1200, scrollHeight: 900,
		getBoundingClientRect: () => ({ left: 100, top: 50 }),
		...over,
	});

	it("a vertical bar is the y axis", () => {
		// Past the content box's right edge, inside the box vertically.
		assert.equal(scrollbarAxisAt(box(), 100 + 392 + 4, 50 + 100), "y");
	});
	it("a horizontal bar is the x axis", () => {
		assert.equal(scrollbarAxisAt(box(), 100 + 100, 50 + 292 + 4), "x");
	});
	it("the corner is a bar, not the content", () => {
		assert.notEqual(scrollbarAxisAt(box(), 100 + 392 + 4, 50 + 292 + 4), null);
	});
	it("the content area is not: the board keeps its pan", () => {
		assert.equal(scrollbarAxisAt(box(), 100 + 200, 50 + 150), null);
	});
	it("outside the box is not", () => {
		assert.equal(scrollbarAxisAt(box(), 100 - 10, 50 + 100), null);
		assert.equal(scrollbarAxisAt(box(), 100 + 392 + 4, 50 + 900), null);
	});
	it("no bar, no hit: nothing scrolls, so nothing is there to grab", () => {
		// Overlay scrollbars (macOS default) take no room: offset === client.
		assert.equal(scrollbarAxisAt(box({ offsetWidth: 392, offsetHeight: 292, scrollWidth: 392, scrollHeight: 292 }), 100 + 392 + 4, 50 + 100), null);
		// A gutter without overflow is a bar no one can move.
		assert.equal(scrollbarAxisAt(box({ scrollWidth: 392, scrollHeight: 292 }), 100 + 392 + 4, 50 + 292 + 4), null);
	});
	const scroller = (over: Record<string, unknown> = {}) => ({
		scrollTop: 0, scrollHeight: 0, clientHeight: 0, overflowY: "auto",
		parentElement: null,
		...over,
	});

	it("a card that scrolls vertically takes the wheel, not the board", () => {
		const track = scroller({ scrollTop: 0, scrollHeight: 500, clientHeight: 400 });
		const card = scroller({ scrollTop: 0, scrollHeight: 900, clientHeight: 400, parentElement: track });
		assert.equal(verticalScrollerAt(card, track, 120), card);
	});
	it("a card already at its end lets the board pan", () => {
		const track = scroller({ scrollTop: 0, scrollHeight: 500, clientHeight: 400 });
		const card = scroller({ scrollTop: 500, scrollHeight: 900, clientHeight: 400, parentElement: track });
		assert.equal(verticalScrollerAt(card, track, 120), null);
	});
	it("scrolling up from a card's top pans the board, from inside it scrolls the card", () => {
		const track = scroller({ scrollTop: 0, scrollHeight: 500, clientHeight: 400 });
		const card = scroller({ scrollTop: 0, scrollHeight: 900, clientHeight: 400, parentElement: track });
		assert.equal(verticalScrollerAt(card, track, -120), null);
		card.scrollTop = 200;
		assert.equal(verticalScrollerAt(card, track, -120), card);
	});
	it("a box with no vertical overflow is not a scroller", () => {
		const track = scroller({ scrollTop: 0, scrollHeight: 500, clientHeight: 400 });
		const box = scroller({ scrollTop: 0, scrollHeight: 400, clientHeight: 400, parentElement: track });
		assert.equal(verticalScrollerAt(box, track, 120), null);
	});
	it("overflowing but non-scrollable content is not a scroller", () => {
		// The regression that made the wheel die on the way down: a wrapper whose
		// content overflows a visible box reports scrollHeight over clientHeight.
		const track = scroller({ scrollTop: 0, scrollHeight: 500, clientHeight: 400 });
		const wrapper = scroller({ scrollTop: 0, scrollHeight: 2000, clientHeight: 400, overflowY: "visible", parentElement: track });
		const card = scroller({ scrollTop: 0, scrollHeight: 900, clientHeight: 400, parentElement: wrapper });
		assert.equal(verticalScrollerAt(card, track, 120), card);
		assert.equal(verticalScrollerAt(wrapper, track, 120), null);
	});
	it("the computed overflow is what counts, not a property on the element", () => {
		const track = scroller({ scrollTop: 0, scrollHeight: 500, clientHeight: 400 });
		const card = scroller({ scrollTop: 0, scrollHeight: 900, clientHeight: 400, overflowY: "visible", parentElement: track });
		assert.equal(verticalScrollerAt(card, track, 120), null);
		assert.equal(verticalScrollerAt(card, track, 120, () => "auto"), card);
	});
	it("a box whose vertical overflow is hidden is not a scroller", () => {
		const track = scroller({ scrollTop: 0, scrollHeight: 500, clientHeight: 400 });
		const box = scroller({ scrollTop: 0, scrollHeight: 900, clientHeight: 400, overflowY: "hidden", parentElement: track });
		assert.equal(verticalScrollerAt(box, track, 120), null);
	});
	it("the track itself is never the answer", () => {
		const track = scroller({ scrollTop: 0, scrollHeight: 5000, clientHeight: 400 });
		assert.equal(verticalScrollerAt(track, track, 120), null);
	});
	it("a bar that only scrolls sideways is still an x bar", () => {
		// A formula's box: horizontal overflow only, so a vertical bar is absent.
		const math = box({ scrollHeight: 292 });
		assert.equal(scrollbarAxisAt(math, 100 + 392 + 4, 50 + 100), null);
		assert.equal(scrollbarAxisAt(math, 100 + 100, 50 + 292 + 4), "x");
	});
});

describe("the column edge does not cut a line: the block that owns it moves", () => {
	it("counts formulas, pictures, code and tables as boxes the edge must not cut", () => {
		for (const part of [".katex", ".katex-display", "img", "svg", "pre", '[data-testid="md-table"]']) {
			assert.ok(COLUMN_JUMP_SELECTOR.includes(part), part);
		}
	});
	it("a box that crosses the column bottom is cut; touching it is a fit", () => {
		assert.equal(crossesColumnBottom({ top: 900, bottom: 1010 }, 1000), true);
		assert.equal(crossesColumnBottom({ top: 800, bottom: 960 }, 1000), false, "above the edge");
		assert.equal(crossesColumnBottom({ top: 1010, bottom: 1060 }, 1000), false, "in the next column");
		assert.equal(crossesColumnBottom({ top: 940, bottom: 1000 }, 1000), false, "exactly on the edge");
	});
	it("the mark climbs from an inline formula to the paragraph that can carry the break", () => {
		const dom = parseHTML('<!doctype html><html><body><div data-testid="column-board"><div><p id="p">text <span class="katex"><span id="k">M12</span></span></p></div></div></body></html>');
		const doc = dom.document;
		const k = doc.getElementById("k")!;
		const p = doc.getElementById("p")!;
		assert.equal(jumpTarget(k as unknown as HTMLElement), p, "the paragraph takes the break, not the span");
		assert.equal(jumpTarget(p as unknown as HTMLElement), p, "a block is its own target");
		// The board and the track are structure, never a break target.
		assert.equal(jumpTarget(doc.querySelector('[data-testid="column-board"]') as unknown as HTMLElement), null);
	});
	it("a formula painted in the previous column is left behind by its own paragraph", () => {
		const paragraph = [{ left: 0, right: 700, top: 0, bottom: 400 }];
		// Inside its paragraph's fragment: fine.
		assert.equal(leftBehind({ left: 100, right: 140, top: 50, bottom: 90 }, paragraph), false);
		// The paragraph moved to the next column; the formula stayed in this one.
		assert.equal(leftBehind({ left: 900, right: 940, top: 380, bottom: 420 }, paragraph), true);
		// Only the very edge touches: still its own fragment.
		assert.equal(leftBehind({ left: 690, right: 720, top: 50, bottom: 90 }, paragraph), false);
		assert.equal(leftBehind({ left: 0, right: 10, top: 0, bottom: 10 }, []), false, "no fragment, nothing to say");
	});
});
