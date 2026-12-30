import React, { act, useRef } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { focusNeighbourPanel, panelContent, panelOf } from "../components/panel-focus";
import { RightPanelRegion } from "../components/right-panel";
import { panelCapacity, panelColumnWidths } from "../components/right-panel-state";
import { tabDropAt } from "../components/right-panel-tab-drag";
import { SurfaceRegion, usePageSurfaceBoundary } from "../components/plugin-surfaces";
import { findCurrentSurfaceBoundary } from "../components/plugin-surface-targets";
import { PluginWidgets } from "../components/plugins";
import { rightPanelLayouts } from "../components/right-panel-layout";
import type { PluginSidePanelRegistration } from "../src/core/plugins";
import { mountPluginChrome } from "./helpers/plugin-chrome";

const names = ["alpha", "beta", "gamma", "delta"] as const;
type Name = typeof names[number];
const identity = (name: Name) => ["plugin", "fixture", name] as const;

function Page() {
	const body = useRef<HTMLDivElement>(null), frame = useRef<HTMLDivElement>(null), region = useRef<HTMLElement>(null);
	const target = usePageSurfaceBoundary({ active: true, viewKey: "first", panelView: ["plugin-view", "fixture", "first"], bodyRef: body, frameRef: frame, panelRef: region });
	return <div ref={frame} data-page-frame=""><div ref={body} data-page-main-body="" data-lh-panel="main"><input data-main-focus="" /><SurfaceRegion target={target} /></div><RightPanelRegion regionRef={region} /></div>;
}

/** Each panel is 300px wide from x = 1000, with a 60px header and 100px tabs. */
async function fixture(storage = new Map<string, string>(), open: readonly Name[] = ["alpha", "beta", "gamma"]) {
	const registrations = {} as Record<Name, PluginSidePanelRegistration>, mounts: Name[] = [];
	const f = await mountPluginChrome({ activate(context) {
		for (const id of names) registrations[id] = context.registerSidePanel({ id, title: id, mount(root) {
			mounts.push(id);
			const input = root.ownerDocument.createElement("input"); input.dataset.in = id; root.append(input);
		} });
	} }, <><Page /><PluginWidgets /></>, { prepareDom(dom) {
		const previous = Object.getOwnPropertyDescriptor(dom.window, "localStorage");
		Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, raw: string) => { storage.set(key, raw); } } });
		Object.defineProperty(dom.window.HTMLElement.prototype, "clientWidth", { configurable: true, get() { return this.hasAttribute("data-page-frame") ? total : tabRoom; } });
		const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} });
		dom.window.HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
			const part = this.closest<HTMLElement>("[data-right-panel-in]");
			if (!part) return rect(0, 0, this.hasAttribute("data-right-panel-wco-probe") ? 0 : 1000, 800);
			const frames = [...document.querySelectorAll<HTMLElement>('[data-lh-panel="side"]')];
			const left = 1000 + 300 * frames.findIndex(frame => frame.dataset.rightPanelIn === part.dataset.rightPanelIn);
			const slot = this.closest<HTMLElement>("[data-right-panel-tab-slot]");
			if (slot) return rect(left + 40 + 100 * [...slot.parentElement!.children].indexOf(slot), 12, 100, 36);
			return this.hasAttribute("data-right-panel-header") ? rect(left, 0, 300, 60) : rect(left, 0, 300, 800);
		};
		return () => { if (previous) Object.defineProperty(dom.window, "localStorage", previous); else Reflect.deleteProperty(dom.window, "localStorage"); };
	} });
	const panel = () => { const state = findCurrentSurfaceBoundary(document)?.rightPanel; assert.ok(state); return state; };
	const entry = (name: Name) => { const found = panel().getSnapshot().entries.find(item => item.title === name); assert.ok(found, name); return found; };
	for (const name of open) await act(async () => { registrations[name].open(); });
	return { ...f, panel, entry, mounts,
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
		await act(async () => { f.panel().setWidths(new Map([[f.column("gamma"), 420]])); });
		// A panel that empties and is used again keeps its width.
		await act(async () => { f.entry("beta").close(); }); await act(async () => { f.entry("alpha").close(); }); await act(async () => { f.entry("gamma").close(); });
		await f.open("gamma");
		assert.equal(f.panel().getSnapshot().columns[0]!.width, 420);
		assert.deepEqual(f.layout().panels?.map(panel => panel.width), [420]);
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
		const right = at("gamma", 1290, 400); assert.deepEqual(right?.box, { left: 1150, top: 60, width: 150, height: 740 });
		await act(async () => right!.apply());
		assert.deepEqual(f.shown(), ["alpha *beta", "*gamma"]);
		assert.equal(at("gamma", 1310, 400), null, "alone in that panel already");
		assert.equal(at("gamma", 1290, 400), null, "and already right of this one");
		await f.resize(800);
		const join = at("alpha", 1590, 400); assert.deepEqual(join?.box, { left: 1300, top: 60, width: 300, height: 740 });
		await act(async () => join!.apply());
		assert.deepEqual(f.shown(), ["*beta", "gamma *alpha"]);
	} finally { await f.close(); }
});

cases("a tab dropped right of joined panels joins the last one, and the others come back", async () => {
	const f = await fixture();
	try {
		await f.split("gamma", "alpha", "right"); await f.split("beta", "gamma", "left"); await f.resize(800);
		assert.deepEqual(f.shown(), ["*alpha", "*beta gamma"]);
		assert.equal(f.panel().splitResult(f.entry("alpha").id, f.column("beta"), "right"), "full");
		const drop = tabDropAt(f.panel().region, f.panel(), f.entry("alpha").id, 1590, 400);
		assert.deepEqual(drop?.box, { left: 1300, top: 60, width: 300, height: 740 }, "previews joining");
		await act(async () => drop!.apply());
		assert.deepEqual(f.shown(), ["*beta", "gamma *alpha"]);
		await f.resize(600); await f.resize(1600);
		assert.deepEqual(f.shown(), ["*beta", "gamma *alpha"]);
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
		await send(window, "pointermove", 1290, 400);
		assert.equal(document.querySelector<HTMLElement>("[data-right-panel-drop]")?.dataset.rightPanelDrop, "area");
		await act(async () => { window.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" })); });
		assert.equal(document.querySelector("[data-right-panel-tab-drag]"), null);
		await send(window, "pointerup", 1290, 400);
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

it("panels keep 240px and the main column 320px, and share what is missing", () => {
	assert.deepEqual([559, 799, 800, 1040, 1280].map(width => panelCapacity(width)), [1, 1, 2, 3, 4]);
	assert.equal(panelCapacity(900, 400), 1, "the last panel makes room for the window's buttons");
	assert.deepEqual(panelColumnWidths([300, 500], 1600), [300, 500]);
	assert.deepEqual(panelColumnWidths([340, 540], 1000), [290, 390]);
	assert.deepEqual(panelColumnWidths([100, 100, 100], 1040), [240, 240, 240]);
});
