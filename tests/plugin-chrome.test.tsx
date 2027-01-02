import React, { act, useRef } from "react";
(globalThis as Record<string, unknown>).React = React;
import { keyboardFocus } from "./helpers/keyboard-focus.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderWithInteractionLayers as renderToStaticMarkup } from "./interaction-layer-render.tsx";
import { placedPluginActions, pluginActionDisabled, fitPluginTopBarActions, PluginSidebarActions, PluginGraphActions, PluginTopBarActions } from "../components/plugin-chrome.tsx";
import { TopBar } from "../components/top-bar.tsx";
import { PluginWidgets } from "../components/plugins.tsx";
import { SurfaceRegion, usePageSurfaceBoundary } from "../components/plugin-surfaces.tsx";
import { SidebarProvider, useSidebar } from "../components/sidebar.tsx";
import type { FrontendPlugin } from "../components/plugin-manager.ts";
import type { PluginActionContext, PluginFrontendContext, PluginTopBarMountContext } from "../src/core/plugins.ts";
import type { PluginSurfaceTarget } from "../src/core/plugin-ui.ts";
import { createPluginSessionActionContext } from "../src/core/plugin-view-context.ts";
import { mountPluginChrome, pluginInfo } from "./helpers/plugin-chrome.tsx";
import { waitForPluginIcon } from "./helpers/plugin-icon.ts";

const sidebar = { placement: "sidebar", surface: "sidebar" } as const;
// Chrome forwards the opaque target; this fixture never mounts a surface.
const surfaceTarget = Object.freeze({}) as PluginSurfaceTarget;
const readView: Parameters<typeof createPluginSessionActionContext>[1] = () => ({
	sessionId: "session-1", kind: "teaching", sessionKindId: "teach", title: "Session", messages: [], transcript: [], status: "ready", reconciliation: "ready", busy: false, compacting: false, phase: "probe", contextTokens: null, queuedSteers: [], composer: { text: "" }, input: { type: "text", sessionId: "session-1", sessionKind: "teaching", sessionKindId: "teach", surfaceTarget, channels: ["content"] },
});
const session = createPluginSessionActionContext({ placement: "top-bar", surface: "session", sessionId: "session-1", kind: "teaching", sessionKindId: "teach", surfaceTarget }, readView);
function plugin(id = "fixture"): FrontendPlugin {
	return { info: pluginInfo(id), phase: "active", views: [{ id: "overview", name: "Overview", mount() {} }],
		actions: [{ id: "run", name: "Run", run() {} }], placements: [], actionBusy: [], selectionActions: [], busy: false };
}

describe("explicit plugin chrome", () => {
	it("registration/view alone adds no chrome; placement order is stable and dangling actions render nothing", () => {
		const first = plugin(), second = plugin("second");
		assert.deepEqual(placedPluginActions([first], sidebar), []);
		first.placements = [{ id: "missing", actionId: "absent", location: "sidebar" }, { id: "b", actionId: "run", location: "sidebar" }, { id: "a", actionId: "run", location: "sidebar" }];
		second.placements = [{ id: "last", actionId: "run", location: "sidebar" }];
		assert.deepEqual(placedPluginActions([first, second], sidebar).map(item => item.key), ["fixture/b", "fixture/a", "second/last"]);
		second.info.enabled = false;
		assert.equal(placedPluginActions([second], sidebar).length, 0);
		first.phase = "error";
		assert.equal(placedPluginActions([first], sidebar).length, 0);
	});

	it("top-bar sessions/views opt in independently and views cannot target another plugin", () => {
		const p = plugin();
		p.placements = [{ id: "unspecified", actionId: "run", location: "top-bar" }];
		assert.equal(placedPluginActions([p], session).length, 0);
		p.placements.push({ id: "teaching", actionId: "run", location: "top-bar", sessions: ["teaching"] }, { id: "own", actionId: "run", location: "top-bar", views: ["overview"] });
		assert.deepEqual(placedPluginActions([p], session).map(item => item.key), ["fixture/teaching"]);
		assert.equal(placedPluginActions([p], { ...session, kind: "practice" }).length, 0);
		const own = { placement: "top-bar", surface: "plugin-view", pluginId: "fixture", viewId: "overview" } as const;
		assert.deepEqual(placedPluginActions([p], own).map(item => item.key), ["fixture/own"]);
		assert.equal(placedPluginActions([p], { ...own, pluginId: "other" }).length, 0);
		p.actionBusy = ["run"];
		assert.equal(placedPluginActions([p], own)[0]?.busy, true);
	});

	it("disabled callbacks get the exact context, booleans work, broken predicates fail closed", () => {
		const p = plugin().actions[0]!;
		assert.equal(pluginActionDisabled(p, sidebar), false);
		assert.equal(pluginActionDisabled({ ...p, disabled: true }, sidebar), true);
		assert.equal(pluginActionDisabled({ ...p, disabled: context => context === sidebar }, sidebar), true);
		assert.equal(pluginActionDisabled({ ...p, disabled() { throw Error("broken"); } }, sidebar), true);
	});

	it("whole buttons adapt to actual width and reserve overflow; no count threshold", () => {
		assert.equal(fitPluginTopBarActions([80, 80, 80], 248), 3);
		assert.equal(fitPluginTopBarActions([80, 80, 80], 247), 2);
		assert.equal(fitPluginTopBarActions([80, 80], 119), 0);
		assert.equal(fitPluginTopBarActions([80, 80], 120), 1);
		assert.equal(fitPluginTopBarActions([500], 0), 0);
		assert.equal(fitPluginTopBarActions([], 0), 0);
	});

	it("missing-provider shells stay safe and core doors remain first", () => {
		const html = renderToStaticMarkup(<PluginSidebarActions><button>Teaching</button><button>Practice</button></PluginSidebarActions>);
		assert.ok(html.includes("grid-cols-1"));
		assert.ok(html.indexOf("Teaching") < html.indexOf("Practice"));
		assert.equal(renderToStaticMarkup(<PluginGraphActions />), "");
		assert.equal(renderToStaticMarkup(<PluginTopBarActions context={session} />), "");
	});

	it("graph actions reserve the folder filter row when shown and stay below the closed sidebar toggle", async () => {
		function GraphRail({ filter }: { filter: boolean }) {
			const { toggle } = useSidebar();
			return <><button data-testid="toggle-sidebar" onClick={toggle}>Toggle</button><PluginGraphActions folderFilterVisible={filter} /></>;
		}
		const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
		Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => "1", setItem() {} } });
		let f: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
		try {
			const graph = (filter: boolean) => <SidebarProvider><GraphRail filter={filter} /></SidebarProvider>;
			f = await mountPluginChrome({ activate(ctx) {
				ctx.registerAction({ id: "run", name: "Fixture action", run() {} });
				ctx.placeAction({ id: "first", actionId: "run", location: "graph" });
				ctx.placeAction({ id: "second", actionId: "run", location: "graph" });
			} }, graph(true));
			const rail = () => f!.document.querySelector('[data-testid="plugin-graph-actions"]')!;
			assert.ok(rail().classList.contains("top-11"), "visible folder filter owns the first 44px");
			assert.ok(!rail().classList.contains("lh-plugin-graph-closed"));
			await f.render(graph(false));
			assert.ok(rail().classList.contains("top-0"), "empty graph can use the first row");
			await f.render(graph(true));
			await f.click(f.document.querySelector<HTMLButtonElement>('[data-testid="toggle-sidebar"]')!);
			assert.ok(rail().classList.contains("lh-plugin-graph-closed") && rail().classList.contains("left-0"));
			assert.deepEqual([...rail().querySelectorAll('button')].map(button => button.dataset.pluginAction), ["fixture/first", "fixture/second"]);
		} finally {
			await f?.close();
			if (saved) Object.defineProperty(globalThis, "localStorage", saved); else Reflect.deleteProperty(globalThis, "localStorage");
		}
	});

	it("custom top-bar items mount only in the winning slot, preserve local keys, and retire child popovers", async () => {
		const mounts: PluginTopBarMountContext[] = [], cleaned: AbortSignal[] = [];
		let unregister!: () => void, finish!: (cleanup: () => void) => void, externalKeys = 0, leafKeys = 0, userCloses = 0, runs = 0;
		let title = "First snapshot";
		function Page() {
			const body = useRef<HTMLDivElement>(null);
			const target = usePageSurfaceBoundary({ bodyRef: body, active: true, viewKey: "fixture" });
			const read = () => createPluginSessionActionContext({ ...session, surfaceTarget: target! }, () => ({
				...session.view, title, messages: [], transcript: [],
			}));
			return <div ref={body}><TopBar><h1 data-plugin-chrome-title>Fixture</h1><div className="min-w-4 flex-1" />
				{target && <PluginTopBarActions context={read()} captureContext={read} />}</TopBar><PluginWidgets /></div>;
		}
		const f = await mountPluginChrome({ activate(ctx) {
			ctx.registerAction({ id: "run", name: "Standard action", run() { runs++; } });
			ctx.placeAction({ id: "top", actionId: "run", location: "top-bar", sessions: ["teaching"] });
			unregister = ctx.registerTopBarItem({ id: "tool", label: "Custom tool", width: 96, sessions: ["teaching"], mount(slot, context) {
				const button = slot.ownerDocument.createElement("button");
				button.textContent = "Real control"; button.dataset.realControl = "";
				button.addEventListener("keydown", () => { leafKeys++; });
				button.addEventListener("click", () => ctx.ui.openPopover(button, { title: "Child tool", content: document.createElement("div"), onClose: () => { userCloses++; } }, { signal: ctx.signal }));
				assert.equal(slot.ownerDocument.querySelectorAll("[data-real-control]").length, 0, "no duplicate mount even during relocation");
				slot.append(button); mounts.push(context);
				return mounts.length === 1 ? new Promise<void | (() => void)>(resolve => { finish = resolve; }) : () => { cleaned.push(context.signal); };
			} });
		} }, <Page />);
		try {
			const control = () => f.document.querySelector<HTMLButtonElement>("[data-real-control]");
			const popover = () => f.document.querySelector<HTMLElement>('[data-testid="plugin-top-bar-popover"]');
			const child = () => f.document.querySelector('[aria-label="Child tool"]');
			const more = () => f.document.querySelector<HTMLButtonElement>('[aria-label="More plugin actions"]')!;
			const key = (node: EventTarget, name: string) => {
				const event = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: name });
				node.dispatchEvent(event); return event;
			};
			assert.ok(control()); assert.equal(mounts.length, 1);
			const [inline] = mounts, before = inline!.readContext();
			title = "New snapshot";
			assert.equal(before?.surface === "session" && before.view.title, "First snapshot");
			const after = inline!.readContext();
			assert.equal(after?.surface === "session" && after.view.title, "New snapshot");
			f.document.addEventListener("keydown", () => { externalKeys++; });
			await act(async () => {
				keyboardFocus(control()!, window);
				for (const name of ["Enter", " ", "ArrowLeft", "1"]) assert.equal(key(control()!, name).defaultPrevented, false);
			});
			assert.deepEqual([leafKeys, externalKeys], [4, 0]);
			const elsewhere = f.document.querySelector<HTMLElement>('[data-plugin-action="fixture/top"]')!;
			await act(async () => {
				control()!.addEventListener("keydown", () => elsewhere.focus(), { once: true });
				key(control()!, "Enter");
			});
			assert.equal(f.document.activeElement, elsewhere);
			assert.equal(externalKeys, 0, "a control that gives up focus on Enter still keeps the key");
			await act(async () => { key(f.document.querySelector('[data-plugin-action="fixture/top"]')!, "Enter"); });
			assert.equal(externalKeys, 1, "ordinary action keys keep their existing routing");
			await f.click(control()!); assert.ok(child());
			await f.resize(280);
			assert.equal(control(), null); assert.equal(child(), null);
			assert.equal(inline!.signal.aborted, true); assert.equal(inline!.readContext(), undefined); assert.equal(userCloses, 0);
			await act(async () => { finish(() => cleaned.push(inline!.signal)); });
			assert.deepEqual(cleaned, [inline!.signal]); assert.equal(mounts.length, 1, "closed More does not mount custom content");
			await f.click(more());
			assert.ok(popover()); assert.ok(popover()!.contains(control())); assert.equal(mounts.length, 2);
			const action = popover()!.querySelector<HTMLElement>("[data-plugin-action]")!;
			assert.equal(f.document.activeElement, action);
			await act(async () => {
				assert.equal(key(action, "Home").defaultPrevented, true, "standard actions still own row navigation");
				control()!.focus(); assert.equal(key(control()!, "ArrowDown").defaultPrevented, false);
				assert.equal(f.document.activeElement, control());
				assert.equal(key(control()!, "Tab").defaultPrevented, true);
				assert.equal(f.document.activeElement, control(), "no Tab cycling exception");
			});
			await f.click(control()!); assert.ok(child()); assert.ok(popover());
			await act(async () => { key(f.document.activeElement!, "Escape"); });
			assert.equal(child(), null); assert.ok(popover()); assert.equal(f.document.activeElement, control());
			await f.click(action); assert.equal(runs, 1); assert.equal(popover(), null); assert.equal(mounts[1]!.signal.aborted, true);
			await f.resize(900); assert.ok(control()); assert.equal(mounts.length, 3);
			await act(async () => { unregister(); unregister(); });
			assert.equal(control(), null); assert.equal(mounts[2]!.signal.aborted, true);
			assert.deepEqual(cleaned, mounts.map(mount => mount.signal));
		} finally { await f.close(); }
	});

	for (const shadow of [false, true]) it(`a side question opens from a top-bar item${shadow ? "'s shadow root" : ""} in the bar or More, and stays open when the item moves`, async () => {
		let unregister!: () => void, mounted: HTMLButtonElement | undefined, closes = 0;
		function Page() {
			const body = useRef<HTMLDivElement>(null);
			const target = usePageSurfaceBoundary({ bodyRef: body, active: true, viewKey: "fixture" });
			const read = () => createPluginSessionActionContext({ ...session, surfaceTarget: target! }, readView);
			return <><div ref={body}><TopBar><h1 data-plugin-chrome-title>Fixture</h1><div className="min-w-4 flex-1" />
				{target && <PluginTopBarActions context={read()} captureContext={read} />}</TopBar><SurfaceRegion target={target}>{null}</SurfaceRegion></div><PluginWidgets /></>;
		}
		const f = await mountPluginChrome({ activate(ctx) {
			unregister = ctx.registerTopBarItem({ id: "ask", label: "Ask", width: 150, sessions: ["teaching"], mount(slot) {
				const button = slot.ownerDocument.createElement("button");
				mounted = button;
				button.addEventListener("click", () => ctx.ui.openSideQuestion(button, { messages: [], draft: "", onDraftChange() {}, onAsk: () => true, onStop() {}, onClose: () => { closes++; } }, { signal: ctx.signal }));
				if (!shadow) { slot.append(button); return; }
				const host = slot.ownerDocument.createElement("div");
				host.attachShadow({ mode: "open" }).append(button); slot.append(host);
			} });
		} }, <Page />, { prepareDom(dom) {
			// React reads it for a key pressed in a focused text field.
			Object.assign(dom.window, { getSelection: () => ({ anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0 }) });
			return () => { Reflect.deleteProperty(dom.window, "getSelection"); };
		} });
		try {
			const ask = () => mounted?.isConnected ? mounted : null;
			const popover = () => f.document.querySelector('[data-testid="plugin-top-bar-popover"]');
			const more = () => f.document.querySelector<HTMLButtonElement>('[aria-label="More plugin actions"]');
			const field = () => f.document.querySelector<HTMLElement>('[data-testid="side-thread-input"]');
			const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
			const press = async () => { await act(async () => { ask()!.focus(); }); await f.click(ask()!); await settle(); };
			await press(); assert.ok(field(), "opens from the bar");
			await f.resize(240); await settle(); assert.equal(ask(), null, "the item moved to More"); assert.ok(field());
			await f.resize(900); await settle(); assert.ok(ask(), "the item moved back"); assert.ok(field());
			await act(async () => { field()!.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" })); }); await settle();
			assert.equal(field(), null); assert.equal(closes, 1);

			await f.resize(240); await f.click(more()!); assert.ok(popover()?.contains(shadow ? (ask()!.getRootNode() as ShadowRoot).host : ask()), "the item is in More"); await press();
			assert.equal(popover(), null, "More closes"); assert.equal(f.document.activeElement, field(), "the window has focus");
			await act(async () => { field()!.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" })); }); await settle();
			assert.equal(field(), null); assert.equal(closes, 2); assert.equal(f.document.activeElement, more(), "focus returns to the More button");

			await f.resize(900); await press(); assert.ok(field());
			await act(async () => { ask()!.remove(); }); await settle(); assert.equal(field(), null, "the plugin removed its control");
			await f.resize(240); await f.click(more()!); await press(); assert.ok(field());
			await act(async () => { unregister(); }); await settle(); assert.equal(field(), null, "unregistering the item closes it");
			assert.equal(closes, 2);
		} finally { await f.close(); }
	});

	it("real provider renders only placements, counts core doors, shares busy state and overflows adaptively", async () => {
		let context!: PluginFrontendContext, release!: () => void;
		const runs: PluginActionContext[] = [];
		const f = await mountPluginChrome({ activate(ctx) {
			context = ctx;
			ctx.registerView({ id: "unplaced-view", name: "No automatic view link", mount() {} });
			ctx.registerAction({ id: "run", name: "Fixture action", icon: '<svg viewBox="0 0 24 24"><path data-fixture-svg="true" d="M0 0h24v24H0z" /></svg>', run(value) { runs.push(value); return new Promise<void>(resolve => { release = resolve; }); } });
			ctx.registerAction({ id: "unplaced", name: "Invisible action", run() {} });
			for (let i = 0; i < 3; i++) ctx.placeAction({ id: `sidebar-${i}`, actionId: "run", location: "sidebar" });
			ctx.placeAction({ id: "graph", actionId: "run", location: "graph" });
			ctx.placeAction({ id: "top", actionId: "run", location: "top-bar", sessions: ["teaching"], iconOnly: true });
			ctx.registerAction({ id: "fallback", name: "Uses manifest icon", run() {} });
			ctx.placeAction({ id: "fallback", actionId: "fallback", location: "top-bar", sessions: ["teaching"] });
		} }, <><PluginSidebarActions><button>Teaching</button><button>Practice</button></PluginSidebarActions><PluginGraphActions /><TopBar><h1 data-plugin-chrome-title>Session</h1><div className="min-w-4 flex-1" aria-hidden="true" /><PluginTopBarActions context={session} /></TopBar></>,
		{ catalogFetch: async () => { const info = pluginInfo(); return Response.json({ plugins: [{ ...info, manifest: { ...info.manifest!, icon: "layers" } }], directory: "/in-memory-plugins" }); } });
		try {
			const grid = () => f.document.querySelector('[data-testid="sidebar-actions"]')!;
			assert.ok(grid().className.includes("grid-cols-1"), "five total actions is one column");
			assert.equal(f.document.body.textContent?.includes("Invisible action"), false);
			assert.equal(f.document.body.textContent?.includes("No automatic view link"), false);
			await act(async () => { context.placeAction({ id: "sidebar-four", actionId: "run", location: "sidebar" }); });
			assert.ok(grid().className.includes("grid-cols-2"), "six total actions is two columns");
			assert.deepEqual([...grid().querySelectorAll("button")].slice(0, 2).map(button => button.textContent), ["Teaching", "Practice"]);
			await act(async () => { for (let i = 4; i < 10; i++) context.placeAction({ id: `sidebar-${i}`, actionId: "run", location: "sidebar" }); });
			assert.equal(grid().querySelectorAll("button").length, 12);
			assert.ok(grid().className.includes("max-h-[10.25rem]") && grid().className.includes("overflow-y-auto"));
			const rail = f.document.querySelector('[data-testid="plugin-graph-actions"]')!;
			assert.ok(rail.className.includes("top-11") && rail.className.includes("p-2") && rail.className.includes("bottom-0"), "closed sidebar reserves floating toggle and native lights row; inner padding keeps buttons at 8px edges");
			assert.ok(rail.classList.contains("pointer-events-none"), "transparent rail and gaps pass pointer/wheel input through to the canvas");
			assert.ok(rail.classList.contains("overflow-y-auto"), "bounded rail remains a scroll ancestor for wheel input over buttons");
			const graphButton = rail.querySelector<HTMLButtonElement>("button")!;
			assert.ok(graphButton.classList.contains("pointer-events-auto"), "buttons opt back into hit testing and wheel events bubble to the rail");
			assert.ok(graphButton.className.includes("size-9") && graphButton.className.includes("bg-card/85"));
			assert.equal(graphButton.getAttribute("title"), "Fixture action");
			assert.ok(await waitForPluginIcon(() => f.document.querySelector('[data-plugin-action="fixture/fallback"] .lucide-layers')));
			assert.ok(graphButton.querySelector("[data-fixture-svg]"));
			assert.equal(graphButton.querySelector(".lucide-layers"), null, "explicit action SVG wins over the manifest icon");
			const inline = f.document.querySelector<HTMLButtonElement>('[data-plugin-action="fixture/top"]')!;
			assert.ok(inline.querySelector("[data-fixture-svg]"));
			assert.equal(inline.textContent, "", "only the icon is visible in the top bar");
			assert.equal(inline.getAttribute("aria-label"), "Fixture action");
			assert.equal(inline.title, "Fixture action");
			assert.equal(f.document.querySelector('[data-plugin-action="fixture/fallback"]')?.textContent, "Uses manifest icon");
			assert.equal(f.document.querySelector('[data-testid="plugin-top-bar-actions"] > [aria-hidden="true"]')?.textContent, "Uses manifest icon",
				"overflow measures the actual inline presentation");
			assert.throws(() => context.placeAction({ id: "invalid", actionId: "run", location: "top-bar", sessions: ["teaching"], iconOnly: "true" as unknown as boolean }), /iconOnly must be a boolean/);
			await f.click(graphButton);
			assert.deepEqual(runs, [{ placement: "graph", surface: "graph" }]);
			assert.equal(graphButton.disabled, true);
			assert.equal(inline.disabled, true);
			assert.equal(inline.getAttribute("aria-busy"), "true");
			assert.equal(grid().querySelectorAll("button[disabled]").length, 10, "same action busy across every placement");
			await f.click(graphButton); assert.equal(runs.length, 1);
			await act(async () => { release(); });
			assert.equal(graphButton.disabled, false);
			await f.resize(280);
			const trigger = f.document.querySelector<HTMLButtonElement>('[aria-label="More plugin actions"]');
			assert.ok(trigger, "overflow trigger survives when the title consumes the available width");
			await f.click(trigger);
			assert.ok(f.document.querySelector('[data-testid="plugin-top-bar-menu"] [role="menu"][aria-label="More plugin actions"]'));
			const overflow = f.document.querySelector('[data-testid="plugin-top-bar-menu"] [data-plugin-action="fixture/top"]')!;
			assert.equal(overflow.getAttribute("role"), "menuitem");
			assert.equal(overflow.textContent, "Fixture action", "the More menu still shows the action name");
			assert.ok(overflow.querySelector("[data-fixture-svg]"));
			assert.ok(await waitForPluginIcon(() => f.document.querySelector('[data-testid="plugin-top-bar-menu"] [data-plugin-action="fixture/fallback"] .lucide-layers')));
			await f.click(f.document.querySelector<HTMLButtonElement>('[data-testid="plugin-top-bar-menu"] button')!);
			assert.deepEqual(runs[1], session);
			assert.equal(f.document.querySelector('[data-testid="plugin-top-bar-menu"]'), null);
			await act(async () => { release(); });
			await f.resize(900);
			assert.equal(f.document.querySelector('[aria-label="More plugin actions"]'), null, "wide header restores inline action");
		} finally { await f.close(); }
	});
});
