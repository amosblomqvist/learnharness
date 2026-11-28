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
	COLUMN_MIN_FIT,
	ColumnTrack,
	columnBottomReserve,
	switchLayoutDecision,
	columnAtRightEnd,
	columnsThatFit,
	trackFitsColumns,
	columnStickTarget,
	columnTrackSignature,
	groupMessagesIntoColumns,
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
						bottomInset={120}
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

	it("pins to the right end on new content, pauses when scrolled into history, and resumes on Jump to latest", async () => {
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
				assert.equal(dom.document.querySelector('[data-testid="column-jump-latest"]'), null, "at rest the track follows");

				// A new turn (and any streamed text in it) pins the track to its right end.
				await render(groupMessagesIntoColumns([user("u1"), assistant("a1"), user("u2"), assistant("a2")]));
				assert.equal(metrics.scrollLeft, 400);
				await render(groupMessagesIntoColumns([user("u1"), assistant("a1"), user("u2"), assistant("a2", "streamed further")]));
				assert.equal(metrics.scrollLeft, 400);

				// The learner pans back into history: the follow stops...
				metrics.scrollLeft = 0;
				await act(async () => { track.dispatchEvent(new dom.window.Event("scroll", { bubbles: true })); });
				const jump = dom.document.querySelector<HTMLElement>('[data-testid="column-jump-latest"]')!;
				assert.ok(jump, "a paused track offers the way back");
				assert.match(jump.textContent!, /Jump to latest/);

				// ...and the pane being read stays put when tokens keep arriving.
				await render(groupMessagesIntoColumns([user("u1"), assistant("a1"), user("u2"), assistant("a2", "streamed even further")]));
				assert.equal(metrics.scrollLeft, 0);

				// Jump to latest pins to the newest pane and retires the pill.
				await act(async () => jump.click());
				assert.equal(metrics.scrollLeft, 400);
				assert.equal(dom.document.querySelector('[data-testid="column-jump-latest"]'), null);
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

describe("appearance.layout decides the transcript tree", () => {
	it("vertical (the default) renders today's transcript column and no track", () => {
		for (const appearance of [undefined, { layout: "vertical" } as AppearanceSettings]) {
			const html = chatHtml(appearance);
			assert.match(html, /lh-transcript-column/);
			assert.match(html, /data-testid="dock-spacer"/);
			assert.equal(html.includes("lh-column-track"), false);
			assert.equal(html.includes("column-dock-pane"), false);
		}
	});

	it('"columns" renders the track with a floating dock layer over its bottom edge', () => {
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

describe("switchLayoutDecision — the board never blinks at the knife edge", () => {
	// 68ch = 653px, gap 48, padding 64: a board needs 2*653 + 48 + 64 = 1418px.
	const width = 1418, column = 653, gap = 48, padding = 64;
	it("switches on the exact requirement when nothing is decided yet", () => {
		assert.equal(switchLayoutDecision(null, width, column, gap, padding), true);
		assert.equal(switchLayoutDecision(null, width - 1, column, gap, padding), false);
	});
	it("latches: a board survives a small shrink, and never returns without real room", () => {
		const shrink = Math.round(width * 0.98); // inside the hysteresis band
		assert.equal(switchLayoutDecision(true, shrink, column, gap, padding), true, "a board does not blink out over 2%");
		assert.equal(switchLayoutDecision(false, shrink, column, gap, padding), false, "and a vertical column does not blink in");
		assert.equal(switchLayoutDecision(true, Math.round(width * 0.9), column, gap, padding), false, "a real shrink still falls back");
		assert.equal(switchLayoutDecision(false, Math.round(width * 1.1), column, gap, padding), true, "a real growth still comes back");
	});
	it("an unmeasurable column never fits", () => {
		assert.equal(switchLayoutDecision(null, width, 0, gap, padding), false);
	});
});

describe("columnBottomReserve — the dock never eats the board's block size", () => {
	it("reserves the dock's height up to 40% of the track", () => {
		assert.equal(columnBottomReserve(90, 800), 90);
		assert.equal(columnBottomReserve(976, 900), 360, "a full-height sheet floats instead of shattering the board");
		assert.equal(columnBottomReserve(0, 900), 0);
		assert.equal(columnBottomReserve(90, 0), 0, "unmeasured: reserve nothing");
	});
});

describe("trackFits — a single pane of room reads vertically", () => {
	const gap = 48;
	it("counts whole panes across the available width, gap included", () => {
		assert.equal(columnsThatFit(0, 650, gap), 0);
		assert.equal(columnsThatFit(650, 650, gap), 1);
		assert.equal(columnsThatFit(1300, 650, gap), 1, "two panes plus the gap need 1348");
		assert.equal(columnsThatFit(1348, 650, gap), 2);
		assert.equal(columnsThatFit(2046, 650, gap), 3);
	});

	it("needs two panes to be a column layout at all", () => {
		assert.equal(COLUMN_MIN_FIT, 2);
		assert.equal(trackFitsColumns(1300, 650, gap), false);
		assert.equal(trackFitsColumns(1348, 650, gap), true);
		assert.equal(trackFitsColumns(0, 0, gap), false, "an unmeasurable column never fits");
	});
});
