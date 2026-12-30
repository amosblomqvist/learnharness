import React, { act, useRef } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { focusNeighbourPanel, panelContent, panelOf } from "../components/panel-focus";
import { RightPanelRegion } from "../components/right-panel";
import { fitPanels, panelCapacity, panelColumnWidths } from "../components/right-panel-state";
import { tabDropAt } from "../components/right-panel-tab-drag";
import { SurfaceRegion, usePageSurfaceBoundary } from "../components/plugin-surfaces";
import { findCurrentSurfaceBoundary } from "../components/plugin-surface-targets";
import { PluginWidgets } from "../components/plugins";
import { rightPanelLayouts } from "../components/right-panel-layout";
import type { PluginSidePanelRegistration } from "../src/core/plugins";
import { readPreference, updatePreference } from "../electron/ui-preference-values.cjs";
import { mountPluginChrome } from "./helpers/plugin-chrome";

const names = ["alpha", "beta", "gamma", "delta"] as const;
type Name = typeof names[number];
const identity = (name: Name) => ["plugin", "fixture", name] as const;

function Page() {
	const body = useRef<HTMLDivElement>(null), frame = useRef<HTMLDivElement>(null), region = useRef<HTMLElement>(null);
	const target = usePageSurfaceBoundary({ active: true, viewKey: "first", panelView: ["plugin-view", "fixture", "first"], bodyRef: body, frameRef: frame, panelRef: region });
	return <div ref={frame} data-page-frame=""><div ref={body} data-page-main-body="" data-lh-panel="main"><input data-main-focus="" /><SurfaceRegion target={target} /></div><RightPanelRegion regionRef={region} /></div>;
}

/** One panel is 600px wide and ends at the right edge of the page. Headers are
 * 60px high and tabs 100px wide. */
async function fixture(storage = new Map<string, string>(), open: readonly Name[] = ["alpha", "beta", "gamma"], failing = new Set<Name>(), desktop = false) {
	const registrations = {} as Record<Name, PluginSidePanelRegistration>, mounts: Name[] = [];
	if (!storage.has("lh:right-panel-width")) storage.set("lh:right-panel-width", "600");
	const widths = () => { const panel = findCurrentSurfaceBoundary(document)?.rightPanel; return panel ? panelColumnWidths(panel.getSnapshot().columns.map(column => column.width), total) : []; };
	const f = await mountPluginChrome({ activate(context) {
		for (const id of names) registrations[id] = context.registerSidePanel({ id, title: id, mount(root) {
			if (failing.has(id)) throw new Error("Deliberate mount failure");
			mounts.push(id);
			const input = root.ownerDocument.createElement("input"); input.dataset.in = id; root.append(input);
		} });
	} }, <><Page /><PluginWidgets /></>, { prepareDom(dom) {
		const previous = Object.getOwnPropertyDescriptor(dom.window, "localStorage");
		Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, raw: string) => { storage.set(key, raw); } } });
		const KEY = "lh:right-panel-layout";
		// What Electron main does with its file, without the file.
		if (desktop) Object.assign(dom.window, { lh: { uiPreferences: {
			read: (key: string) => key === KEY ? readPreference(key, storage.get(key)) ?? null : null,
			write: async (key: string, raw: string) => { storage.set(key, updatePreference(key, storage.get(key) ?? null, raw)); },
		} } });
		Object.defineProperty(dom.window.HTMLElement.prototype, "clientWidth", { configurable: true, get() { return this.hasAttribute("data-page-frame") ? total : tabRoom; } });
		const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} });
		dom.window.HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
			const part = this.closest<HTMLElement>("[data-right-panel-in]");
			if (!part) return rect(0, 0, this.hasAttribute("data-right-panel-wco-probe") ? 0 : 1000, 800);
			const frames = [...document.querySelectorAll<HTMLElement>('[data-lh-panel="side"]')];
			const at = frames.findIndex(frame => frame.dataset.rightPanelIn === part.dataset.rightPanelIn), width = widths()[at]! - 1;
			const left = total - widths().slice(at).reduce((sum, item) => sum + item, 0) + 1;
			const slot = this.closest<HTMLElement>("[data-right-panel-tab-slot]");
			if (slot) return rect(left + 40 + 100 * [...slot.parentElement!.children].indexOf(slot), 12, 100, 36);
			return this.hasAttribute("data-right-panel-header") ? rect(left, 0, width, 60) : rect(left, 0, width, 800);
		};
		return () => { Reflect.deleteProperty(dom.window, "lh"); if (previous) Object.defineProperty(dom.window, "localStorage", previous); else Reflect.deleteProperty(dom.window, "localStorage"); };
	} });
	const panel = () => { const state = findCurrentSurfaceBoundary(document)?.rightPanel; assert.ok(state); return state; };
	const entry = (name: Name) => { const found = panel().getSnapshot().entries.find(item => item.title === name); assert.ok(found, name); return found; };
	for (const name of open) await act(async () => { registrations[name].open(); });
	return { ...f, panel, entry, mounts,
		/** How wide each panel is shown. */
		widths: () => widths().map(width => Math.round(width * 100) / 100),
		open: (name: Name) => act(async () => { registrations[name].open(); }),
		layout: () => rightPanelLayouts(document).get(["plugin-view", "fixture", "first"]),
		/** Tabs by panel, the shown one marked. */
		shown: () => panel().getSnapshot().columns.map(column => column.entries.map(item => item.id === column.active ? `*${item.title}` : item.title).join(" ")),
		column: (name: Name) => panel().getSnapshot().columns.find(column => column.entries.some(item => item.title === name))!.id,
		split: (name: Name, by: Name, side: "left" | "right") => act(async () => { panel().splitTab(entry(name).id, panel().getSnapshot().columns.find(column => column.entries.some(item => item.title === by))!.id, side); }),
		move: (name: Name, to: Name, before: Name | null) => act(async () => { panel().moveTab(entry(name).id, panel().getSnapshot().columns.find(column => column.entries.some(item => item.title === to))!.id, before && entry(before).id); }),
		root: (name: Name) => document.querySelector<HTMLElement>(`[data-in="${name}"]`)!.closest<HTMLElement>("[data-right-panel-entry]")!,
		async resize(next: number) { total = next; await act(async () => { window.dispatchEvent(new window.Event("resize")); }); },
	};
}
let total = 1600, tabRoom = 280;
const cases = (name: string, run: () => Promise<void>) => it(name, async () => { total = 1600; tabRoom = 280; await run(); });

cases("a tab splits into its own panel, moves between panels and joins again without its content moving in the DOM", async () => {
	const f = await fixture();
	try {
		assert.deepEqual(f.shown(), ["alpha beta *gamma"]);
		const parent = f.root("gamma").parentElement, order = [...document.querySelectorAll("[data-right-panel-entry]")];
		await f.split("gamma", "alpha", "right");
		assert.deepEqual(f.shown(), ["alpha *beta", "*gamma"], "both panels show a tab, the first the one used last there");
		assert.equal(f.root("beta").hidden, false); assert.equal(f.root("gamma").hidden, false); assert.equal(f.root("alpha").hidden, true);
		assert.equal(document.querySelectorAll('[role="tablist"]').length, 2);
		assert.equal(document.querySelectorAll('[role="separator"]').length, 2);
		assert.deepEqual([f.root("alpha"), f.root("gamma")].map(root => root.style.gridColumn), ["1", "2"]);
		await f.split("alpha", "beta", "left");
		assert.deepEqual(f.shown(), ["*alpha", "*beta", "*gamma"], "any number of panels");
		await f.move("alpha", "gamma", "gamma");
		assert.deepEqual(f.shown(), ["*beta", "*alpha gamma"], "an empty panel closes");
		await f.move("alpha", "gamma", null);
		assert.deepEqual(f.shown(), ["*beta", "gamma *alpha"]);
		await f.move("beta", "alpha", "alpha");
		assert.deepEqual(f.shown(), ["gamma *beta alpha"]);
		assert.equal(document.querySelectorAll('[role="tablist"]').length, 1);
		assert.equal(f.root("gamma").parentElement, parent);
		assert.deepEqual([...document.querySelectorAll("[data-right-panel-entry]")], order);
		assert.deepEqual(f.mounts, ["alpha", "beta", "gamma"], "nothing mounted again");
	} finally { await f.close(); }
});

cases("the split, tab order and widths are restored, and one panel is stored as before", async () => {
	const storage = new Map<string, string>();
	let f = await fixture(storage);
	try {
		assert.deepEqual(f.layout(), { entries: [{ id: identity("alpha") }, { id: identity("beta") }, { id: identity("gamma") }], recent: names.slice(0, 3).map(identity), active: identity("gamma"), visible: true });
		await f.split("gamma", "alpha", "left");
		await f.move("beta", "alpha", "alpha");
		await act(async () => { f.panel().setWidths(new Map([[0, 300], [f.column("gamma"), 420]])); });
		assert.deepEqual(f.shown(), ["*gamma", "*beta alpha"]);
	} finally { await f.close(); }
	f = await fixture(storage, []);
	try {
		assert.deepEqual(f.shown(), ["*gamma", "*beta alpha"]);
		assert.deepEqual(f.panel().getSnapshot().columns.map(column => column.width), [420, 300]);
		assert.equal(f.panel().getSnapshot().active, f.entry("beta").id);
		await f.move("gamma", "beta", null);
		assert.equal("panels" in f.layout(), false);
		assert.ok(f.layout().entries.every(entry => !("panel" in entry)));
		await f.split("gamma", "beta", "left");
		assert.deepEqual(f.widths(), [360, 360]);
		// Closed panels leave their width to what opens next.
		await act(async () => { f.entry("beta").close(); }); await act(async () => { f.entry("alpha").close(); }); await act(async () => { f.entry("gamma").close(); });
		await f.open("gamma");
		assert.deepEqual(f.widths(), [720]);
		assert.equal(f.layout().width, 720);
	} finally { await f.close(); }
});

cases("panels that don't fit join the one before them and come back when there is room", async () => {
	const storage = new Map<string, string>(), f = await fixture(storage);
	try {
		await f.split("gamma", "alpha", "right"); await f.split("beta", "gamma", "left");
		assert.deepEqual(f.shown(), ["*alpha", "*beta", "*gamma"]);
		const saved = storage.get("lh:right-panel-layout");
		await f.resize(800);
		assert.deepEqual(f.shown(), ["*alpha", "*beta gamma"], "the panel used last stays shown");
		assert.equal(f.panel().splitResult(f.entry("gamma").id, f.column("alpha"), "left"), "full");
		await f.resize(600);
		assert.deepEqual(f.shown(), ["alpha *beta gamma"]);
		assert.equal(storage.get("lh:right-panel-layout"), saved, "being narrow is not a choice to save");
		await f.resize(1600);
		assert.deepEqual(f.shown(), ["*alpha", "*beta", "*gamma"]);
		// Closing a tab while they are joined saves the tab it leaves shown.
		await act(async () => { for (const name of ["gamma", "alpha", "beta"] as const) f.panel().select(f.entry(name).id); });
		await f.move("beta", "gamma", null); await f.resize(600);
		await act(async () => { f.entry("beta").close(); });
		assert.deepEqual(f.shown(), ["*alpha gamma"]);
		assert.deepEqual(f.layout().active, identity("alpha"));
	} finally { await f.close(); }
});

cases("new tabs, closing and cycling act on the panel in use", async () => {
	const f = await fixture();
	try {
		await f.split("gamma", "alpha", "right");
		await act(async () => { f.panel().select(f.entry("alpha").id); });
		await f.open("delta");
		assert.deepEqual(f.shown(), ["alpha beta *delta", "*gamma"]);
		const input = document.querySelector<HTMLElement>('[data-in="gamma"]')!;
		await act(async () => { input.focus(); f.panel().cycleTab(false); });
		assert.deepEqual(f.shown(), ["alpha beta *delta", "*gamma"], "one tab has nothing to cycle to");
		assert.equal(f.panel().hasTabFocus(), true);
		await act(async () => { f.panel().closeActive(input); });
		assert.deepEqual(f.shown(), ["alpha beta *delta"]);
	} finally { await f.close(); }
});

cases("dropping a tab goes between tabs, opens a panel on the near side, or joins when there is no room", async () => {
	const f = await fixture();
	try {
		const region = f.panel().region, at = (name: Name, x: number, y: number) => tabDropAt(region, f.panel(), f.entry(name).id, x, y);
		assert.equal(at("alpha", 1050, 30), null, "where it already is");
		assert.equal(at("alpha", 1160, 30), null);
		assert.equal(at("gamma", 500, 400), null, "outside the panels");
		const between = at("gamma", 1050, 30); assert.equal(between?.line, true);
		await act(async () => between!.apply());
		assert.deepEqual(f.shown(), ["*gamma alpha beta"]);
		const right = at("gamma", 1590, 400); assert.deepEqual(right?.box, { left: 1300.5, top: 60, width: 299.5, height: 740 });
		assert.equal(at("gamma", 1300, 400), null, "the middle of its own panel");
		await act(async () => right!.apply());
		assert.deepEqual(f.shown(), ["alpha *beta", "*gamma"]);
		assert.equal(at("gamma", 1310, 400), null, "alone in that panel already");
		const middle = at("alpha", 1450, 400); assert.deepEqual(middle?.box, { left: 1301, top: 60, width: 299, height: 740 }, "the whole panel");
		await act(async () => middle!.apply());
		assert.deepEqual(f.shown(), ["*beta", "gamma *alpha"], "a tab that isn't alone joins it");
		await f.move("alpha", "beta", "beta");
		await f.resize(800);
		const join = at("alpha", 790, 400); assert.deepEqual(join?.box, { left: 561, top: 60, width: 239, height: 740 });
		await act(async () => join!.apply());
		assert.deepEqual(f.shown(), ["*beta", "gamma *alpha"]);
	} finally { await f.close(); }
});

cases("panels switch places when the only tab of one is dropped in the middle of the other, and the places keep their widths", async () => {
	const storage = new Map([["lh:right-panel-width", "900"]]);
	let f = await fixture(storage, names);
	const drop = async (name: Name, on: Name, part: number) => {
		const { left, width } = document.querySelector<HTMLElement>(`[data-lh-panel="side"][data-right-panel-in="${f.column(on)}"]`)!.getBoundingClientRect();
		const found = tabDropAt(f.panel().region, f.panel(), f.entry(name).id, left + width * part, 400);
		await act(async () => found?.apply());
		return found && [(found.box.left - left) / width, found.box.width / width];
	};
	try {
		await f.split("gamma", "alpha", "right"); await f.split("delta", "gamma", "right");
		await act(async () => { f.panel().setWidths(new Map([[f.column("alpha"), 400], [f.column("gamma"), 260], [f.column("delta"), 240]])); });
		assert.deepEqual(f.shown(), ["alpha *beta", "*gamma", "*delta"]);
		assert.deepEqual(await drop("delta", "beta", 0.5), [0, 1]);
		assert.deepEqual(f.shown(), ["*delta", "*gamma", "alpha *beta"], "with all tabs of the other one");
		assert.deepEqual(f.widths(), [400, 260, 240]); assert.equal(f.panel().getSnapshot().active, f.entry("delta").id);
		// The side where it already is.
		assert.deepEqual(await drop("gamma", "delta", 0.9), [0, 1]);
		assert.deepEqual(f.shown(), ["*gamma", "*delta", "alpha *beta"]); assert.deepEqual(f.widths(), [400, 260, 240]);
	} finally { await f.close(); }
	f = await fixture(storage, []);
	try {
		assert.deepEqual(f.shown(), ["*gamma", "*delta", "alpha *beta"]); assert.deepEqual(f.widths(), [400, 260, 240]);
		// The new panel gets more than the half that is highlighted here.
		assert.deepEqual(await drop("gamma", "beta", 0.1), [0, 0.5]);
		assert.deepEqual(f.shown(), ["*delta", "*gamma", "alpha *beta"]); assert.deepEqual(f.widths(), [420, 240, 240]);
		// Joined for lack of room: it switches with the panel seen there.
		await f.resize(800); assert.deepEqual(f.shown(), ["*delta", "*gamma alpha beta"]);
		await act(async () => { f.panel().select(f.entry("beta").id); });
		const shown = f.widths();
		assert.deepEqual(await drop("delta", "beta", 0.9), [0, 1]);
		assert.deepEqual(f.shown(), ["alpha *beta", "gamma *delta"]); assert.deepEqual(f.widths(), shown);
		await f.resize(1600);
		assert.deepEqual(f.shown(), ["alpha *beta", "*gamma", "*delta"]); assert.deepEqual(f.widths(), [420, 240, 240]);
	} finally { await f.close(); }
});

cases("focus stays in the panel when separating joined panels removes the control that had it", async () => {
	tabRoom = 210;
	const f = await fixture(undefined, names);
	try {
		await f.split("gamma", "alpha", "right"); await f.resize(600);
		assert.deepEqual(f.shown(), ["alpha beta delta *gamma"]);
		const more = () => document.querySelector<HTMLElement>("[data-right-panel-more]")!;
		await f.click(more());
		await act(async () => { document.querySelector<HTMLElement>('[data-testid="right-panel-more-menu"] [role="menuitem"]')!.focus(); });
		await f.resize(1600);
		assert.equal(document.querySelector('[data-testid="right-panel-more-menu"]'), null);
		assert.ok(document.activeElement === f.root("gamma"), "from the More menu");
		await f.resize(600);
		await act(async () => { more().focus(); });
		await f.resize(1600);
		assert.ok(document.activeElement === f.root("gamma"), "from the More button");
	} finally { await f.close(); }
});

cases("focus on Unpin goes to the pinned content when its panel separates from joined ones", async () => {
	const f = await fixture();
	try {
		await f.split("gamma", "alpha", "right");
		const { region } = f.panel(), root = document.createElement("div");
		root.tabIndex = -1; root.setAttribute("data-right-panel-entry", "");
		region.querySelector("[data-right-panel-mounts]")!.append(root);
		await act(async () => { f.panel().attachPin({ id: "pin", root, title: "pin", opener: null, close() {}, unpin() {} }, f.panel().getPageLifetime()!, () => true); });
		await f.resize(600);
		assert.deepEqual(f.shown(), ["alpha beta gamma *pin"]);
		await act(async () => { document.querySelector<HTMLElement>("[data-right-panel-unpin]")!.focus(); });
		await f.resize(1600);
		assert.deepEqual(f.shown(), ["alpha *beta", "gamma *pin"]);
		assert.ok(document.activeElement === root);
	} finally { await f.close(); }
});

cases("a focused tab keeps focus when closing another panel separates it from joined ones", async () => {
	const f = await fixture();
	try {
		await f.split("gamma", "alpha", "right"); await f.split("beta", "gamma", "left"); await f.resize(800);
		assert.deepEqual(f.shown(), ["*alpha", "*beta gamma"]);
		await act(async () => { f.panel().select(f.entry("gamma").id); });
		const tab = () => document.querySelector<HTMLElement>(`[data-right-panel-tab="${f.entry("gamma").id}"]`)!;
		await act(async () => { tab().focus(); });
		await act(async () => { f.entry("alpha").close(); });
		assert.deepEqual(f.shown(), ["*beta", "*gamma"]);
		assert.ok(document.activeElement === tab());
	} finally { await f.close(); }
});

cases("a More menu closes when its own panel's tabs change, not another's", async () => {
	tabRoom = 130;
	const f = await fixture(undefined, names);
	try {
		await f.split("gamma", "alpha", "right");
		await act(async () => { f.panel().select(f.entry("alpha").id); });
		assert.deepEqual(f.shown(), ["*alpha beta delta", "*gamma"]);
		const more = document.querySelector<HTMLElement>("[data-right-panel-more]")!;
		await f.click(more);
		assert.equal(more.getAttribute("aria-expanded"), "true");
		await f.open("gamma");
		assert.equal(more.getAttribute("aria-expanded"), "true");
		await act(async () => { f.entry("gamma").close(); });
		assert.equal(more.getAttribute("aria-expanded"), "true");
		await f.open("beta");
		assert.equal(more.getAttribute("aria-expanded"), "false");
	} finally { await f.close(); }
});

cases("a focused tab keeps focus when it changes panel", async () => {
	const f = await fixture();
	try {
		const tab = (name: Name) => document.querySelector<HTMLElement>(`[data-right-panel-tab="${f.entry(name).id}"]`)!;
		await act(async () => { tab("gamma").focus(); });
		await f.split("gamma", "alpha", "right");
		assert.ok(document.activeElement === tab("gamma"), "split");
		await f.move("gamma", "alpha", "alpha");
		assert.ok(document.activeElement === tab("gamma"), "moved");
		await f.split("gamma", "alpha", "right");
		await f.resize(600);
		assert.ok(document.activeElement === tab("gamma"), "joined for lack of room");
		await f.resize(1600);
		assert.ok(document.activeElement === tab("gamma"), "and back");
	} finally { await f.close(); }
});

cases("dragging a tab previews the drop; a small move selects, and Escape cancels", async () => {
	const f = await fixture();
	try {
		const tab = (name: Name) => document.querySelector<HTMLElement>(`[data-right-panel-tab="${f.entry(name).id}"]`)!;
		const send = (target: EventTarget, type: string, x: number, y: number) => act(async () => {
			target.dispatchEvent(Object.assign(new window.Event(type, { bubbles: true, cancelable: true }), { pointerId: 1, button: 0, isPrimary: true, clientX: x, clientY: y }));
		});
		await send(tab("gamma"), "pointerdown", 1260, 30); await send(window, "pointermove", 1262, 31);
		assert.equal(document.querySelector("[data-right-panel-tab-drag]"), null);
		await send(window, "pointermove", 1590, 400);
		assert.equal(document.querySelector<HTMLElement>("[data-right-panel-drop]")?.dataset.rightPanelDrop, "area");
		await act(async () => { window.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" })); });
		assert.equal(document.querySelector("[data-right-panel-tab-drag]"), null);
		await send(window, "pointerup", 1590, 400);
		assert.deepEqual(f.shown(), ["alpha beta *gamma"], "cancelled");
		await send(tab("alpha"), "pointerdown", 1060, 30); await send(window, "pointermove", 1010, 400); await send(window, "pointerup", 1010, 400);
		assert.deepEqual(f.shown(), ["*alpha", "beta *gamma"]);
	} finally { await f.close(); }
});

cases("moving between panels stops at each one", async () => {
	const f = await fixture();
	try {
		await f.split("gamma", "alpha", "right");
		const main = document.querySelector<HTMLElement>("[data-main-focus]")!;
		await act(async () => { main.focus(); });
		const step = async (by: -1 | 1) => { await act(async () => { focusNeighbourPanel(document, document.activeElement, by, null); }); return document.activeElement; };
		assert.equal(await step(1), f.root("beta"));
		assert.equal(await step(1), f.root("gamma"));
		assert.equal(await step(1), f.root("gamma"), "and does not wrap");
		assert.equal(await step(-1), f.root("beta"));
		assert.equal(panelOf(f.root("gamma"))?.dataset.rightPanelIn, String(f.column("gamma")));
		assert.equal(panelContent(panelOf(f.root("gamma"))!), f.root("gamma"));
	} finally { await f.close(); }
});

cases("splitting, moving and closing tabs keep the side panel as wide as it was", async () => {
	const storage = new Map([["lh:right-panel-width", "1000"]]);
	let f = await fixture(storage, names);
	try {
		assert.deepEqual(f.widths(), [1000]);
		const split = async (name: Name, by: Name, side: "left" | "right", widths: number[]) => {
			await f.split(name, by, side);
			assert.deepEqual(f.widths(), widths);
		};
		await split("gamma", "alpha", "right", [500, 500]);
		await split("delta", "alpha", "left", [250, 250, 500]);
		assert.deepEqual(f.shown(), ["*delta", "alpha *beta", "*gamma"]);
		// The only tab of a panel: the panel beside it takes the space it leaves.
		await split("delta", "gamma", "right", [500, 250, 250]);
		assert.deepEqual(f.shown(), ["alpha *beta", "*gamma", "*delta"]);
		await split("delta", "alpha", "left", [250, 250, 500]);
		await f.move("gamma", "delta", null);
		assert.deepEqual(f.shown(), ["delta *gamma", "alpha *beta"]); assert.deepEqual(f.widths(), [250, 750]);
		await act(async () => { f.entry("delta").close(); }); await act(async () => { f.entry("gamma").close(); });
		assert.deepEqual(f.shown(), ["alpha *beta"]); assert.deepEqual(f.widths(), [1000]);
		await f.split("beta", "alpha", "left");
	} finally { await f.close(); }
	f = await fixture(storage, []);
	try { assert.deepEqual(f.shown(), ["*beta", "*alpha"]); assert.deepEqual(f.widths(), [500, 500]); } finally { await f.close(); }
});

cases("a split without room for two minimums takes it from the other panels, then only what is missing from the main column", async () => {
	const f = await fixture(new Map([["lh:right-panel-width", "352"]]), names);
	try {
		await f.split("delta", "alpha", "right");
		assert.deepEqual(f.widths(), [240, 240]);
		await f.move("delta", "alpha", null);
		assert.deepEqual(f.widths(), [480], "and it stays there");
		await f.split("delta", "alpha", "right");
		await act(async () => { f.panel().setWidths(new Map([[f.column("alpha"), 300], [f.column("delta"), 400]])); });
		await f.split("gamma", "alpha", "left");
		assert.deepEqual(f.widths(), [240, 240, 240]);
		await act(async () => { f.panel().setWidths(new Map([[f.column("delta"), 500]])); });
		await f.split("beta", "alpha", "left");
		assert.deepEqual(f.widths(), [240, 240, 240, 260], "the last panel had 240 to spare");
	} finally { await f.close(); }
});

cases("joining panels for lack of room moves the main column's edge no more than it must", async () => {
	const f = await fixture(new Map([["lh:right-panel-width", "900"]]));
	try {
		await f.split("gamma", "alpha", "right"); await f.split("beta", "gamma", "left");
		assert.deepEqual(f.widths(), [450, 225, 225].map((width, index) => index ? 240 : width - 30));
		await f.resize(1039);
		assert.deepEqual(f.shown(), ["*alpha", "*beta gamma"]);
		assert.equal(Math.round(f.widths().reduce((sum, width) => sum + width, 0)), 719);
		await act(async () => { f.panel().setWidths(new Map([[f.column("beta"), 360]])); });
		await f.resize(1600);
		assert.deepEqual(f.widths(), [300, 240, 240], "joined panels share what they are given, and the other one has room for their minimums");
	} finally { await f.close(); }
});

cases("a panel whose tab can't be shown lends its space to the one beside it, and takes it back", async () => {
	const storage = new Map([["lh:right-panel-width", "800"]]);
	let f = await fixture(storage, names);
	try {
		await f.split("gamma", "alpha", "right"); await f.move("delta", "gamma", null);
		assert.deepEqual(f.shown(), ["alpha *beta", "gamma *delta"]);
	} finally { await f.close(); }
	const failing = new Set<Name>(["gamma"]);
	f = await fixture(storage, [], failing);
	try {
		assert.deepEqual(f.shown(), ["alpha *beta", "*delta"]); assert.deepEqual(f.widths(), [400, 400]);
		await act(async () => { f.entry("delta").close(); });
		assert.deepEqual(f.shown(), ["alpha *beta"]); assert.deepEqual(f.widths(), [800]);
		failing.clear();
		await f.open("gamma");
		assert.deepEqual(f.shown(), ["alpha *beta", "*gamma"]); assert.deepEqual(f.widths(), [400, 400]);
	} finally { await f.close(); }
	failing.add("gamma");
	f = await fixture(storage, ["delta"], failing);
	try {
		assert.deepEqual(f.shown(), ["alpha beta *delta"]); assert.deepEqual(f.widths(), [800]);
		await f.split("delta", "alpha", "right");
		assert.deepEqual(f.widths(), [400, 400]);
		await f.move("delta", "alpha", null);
		assert.deepEqual(f.widths(), [800]);
	} finally { await f.close(); }
});

for (const desktop of [false, true]) cases(`a panel with a tab from a newer build keeps its place, and widths don't add up over visits (${desktop ? "desktop" : "browser"})`, async () => {
	const KEY = "lh:right-panel-layout", newer = ["native-newer", "thing"], view = ["plugin-view", "fixture", "first"];
	const storage = new Map([[KEY, JSON.stringify({ version: 1, views: [{ key: view, layout: {
		entries: [{ id: identity("alpha") }, { id: identity("beta"), panel: 1 }, { id: newer, panel: 1 }], recent: [newer, identity("beta"), identity("alpha")], active: identity("alpha"),
		visible: true, width: 400, panels: [{ id: 0 }, { id: 1, width: 400 }] } }] })]]);
	const saved = () => { const { entries, panels, width } = JSON.parse(storage.get(KEY)!).views[0].layout; return { tabs: entries.map((entry: { id: string[]; panel?: number }) => [entry.id.at(-1), entry.panel ?? 0]), panels, width }; };
	for (let visit = 0; visit < 3; visit++) {
		const f = await fixture(storage, [], undefined, desktop);
		try {
			if (!visit) { assert.deepEqual(f.widths(), [400, 400]); await act(async () => { f.entry("beta").close(); }); }
			assert.deepEqual(f.shown(), ["*alpha"]); assert.deepEqual(f.widths(), [800]);
			await f.open("gamma"); await act(async () => { f.panel().select(f.entry("alpha").id); }); await act(async () => { f.entry("gamma").close(); });
			assert.deepEqual(f.widths(), [800]);
		} finally { await f.close(); }
		assert.deepEqual(saved(), { tabs: [["alpha", 0], ["thing", 1]], panels: [{ id: 0 }, { id: 1, width: 400 }], width: 400 });
	}
});

cases("changes in a narrow window keep what is shown there, and the width the panels had comes back with the room", async () => {
	const f = await fixture(new Map([["lh:right-panel-width", "900"]]));
	try {
		await f.split("gamma", "alpha", "right"); await f.resize(800);
		assert.deepEqual(f.widths(), [240, 240]);
		await f.move("gamma", "alpha", null);
		assert.deepEqual(f.widths(), [480]);
		await f.resize(1600);
		assert.deepEqual(f.widths(), [900]); assert.equal(f.layout().width, 900);
		await f.split("gamma", "alpha", "right");
		await act(async () => { f.panel().setWidths(new Map([[f.column("alpha"), 650], [f.column("gamma"), 250]])); });
		await f.resize(1100);
		const [wide, slim] = f.widths(); assert.equal(Math.round(wide! + slim!), 780);
		await f.split("beta", "alpha", "left");
		assert.deepEqual(f.widths().map(Math.round), [Math.round(wide! / 2), Math.round(wide! / 2), Math.round(slim!)], "half of what is shown");
		await f.resize(1600);
		assert.equal(Math.round(f.widths().reduce((sum, width) => sum + width, 0)), 900);
	} finally { await f.close(); }
});

cases("a panel raised to a temporary minimum gets its own width back after its tabs are reordered or closed", async () => {
	const f = await fixture(new Map([["lh:right-panel-width", "352"]]));
	const chrome = (chromeMinimum: number) => act(async () => { f.panel().setFrame({ total, chromeMinimum, base: 352, first: 352 }); });
	const asked = () => f.panel().getSnapshot().columns.map(column => Math.round(column.width));
	try {
		await chrome(400); assert.deepEqual(asked(), [400]);
		await f.move("gamma", "alpha", "alpha"); await act(async () => { f.entry("beta").close(); });
		assert.deepEqual(f.shown(), ["*gamma alpha"]); assert.deepEqual(asked(), [400]);
		await chrome(0); assert.deepEqual(asked(), [352]); assert.equal(f.layout().width ?? 352, 352);
		// The same for one of two panels, also when a tab moves to the other.
		await f.open("beta"); await f.open("delta"); await f.split("delta", "alpha", "right");
		await act(async () => { f.panel().setWidths(new Map([[f.column("alpha"), 300], [f.column("delta"), 300]])); });
		await chrome(400); assert.deepEqual(asked(), [240, 400]);
		await f.move("beta", "delta", "delta"); await f.move("delta", "beta", "beta"); await act(async () => { f.entry("gamma").close(); });
		await act(async () => { f.entry("beta").close(); }); assert.deepEqual(asked(), [240, 400]);
		await chrome(0); assert.deepEqual(asked(), [300, 300]);
		// A panel that closes leaves the line where it is.
		await chrome(400); await act(async () => { f.entry("delta").close(); });
		assert.deepEqual(asked(), [640]); await chrome(0); assert.deepEqual(asked(), [640]);
	} finally { await f.close(); }
});

cases("a panel whose tab isn't remembered leaves its width to the others when the page opens again", async () => {
	const storage = new Map([["lh:right-panel-width", "800"]]);
	let f = await fixture(storage, ["alpha"]);
	try {
		const root = document.createElement("div");
		f.panel().region.querySelector("[data-right-panel-mounts]")!.append(root);
		await act(async () => { f.panel().add({ id: "once", root, title: "once", opener: null, close() {} }); });
		await act(async () => { f.panel().splitTab("once", f.column("alpha"), "right"); });
		assert.deepEqual(f.widths(), [400, 400]);
		await act(async () => { f.panel().setWidths(new Map([[f.column("alpha"), 300], [f.panel().getSnapshot().columns[1]!.id, 500]])); });
		assert.deepEqual(f.widths(), [300, 500]);
	} finally { await f.close(); }
	f = await fixture(storage, []);
	try { assert.deepEqual(f.widths(), [800]); } finally { await f.close(); }
});

it("panels keep 240px and the main column 320px, and share what is missing", () => {
	assert.deepEqual([559, 799, 800, 1040, 1280].map(width => panelCapacity(width)), [1, 1, 2, 3, 4]);
	assert.equal(panelCapacity(900, 400), 1, "the last panel makes room for the window's buttons");
	assert.deepEqual(panelColumnWidths([300, 500], 1600), [300, 500]);
	assert.deepEqual(panelColumnWidths([340, 540], 1000), [290, 390]);
	assert.deepEqual(panelColumnWidths([100, 100, 100], 1040), [240, 240, 240]);
	assert.deepEqual(fitPanels([200, 200, 600], 0, [true, true]), [240, 240, 520]);
	assert.deepEqual(fitPanels([100, 400, 600], 0, [true, true]), [240, 260, 600], "the panels split come first");
	assert.deepEqual(fitPanels([320, 320], 360, [true, true]), [280, 360], "the last one keeps room for the window's buttons");
});
