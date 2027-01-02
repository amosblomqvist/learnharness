import React, { act, useRef } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { RightPanelRegion, RightPanelRevealButton } from "../components/right-panel";
import { SurfaceRegion, usePageSurfaceBoundary } from "../components/plugin-surfaces";
import { findCurrentSurfaceBoundary } from "../components/plugin-surface-targets";
import { PluginWidgets } from "../components/plugins";
import { rightPanelLayouts } from "../components/right-panel-layout";
import type { PluginFrontendContext, PluginPageWindowRegistration, PluginRegisteredPageWindow, PluginSidePanelContext, PluginSidePanelRegistration } from "../src/core/plugins";
import type { PluginWidgetHandle, PluginSurfaceProps } from "../src/core/plugin-ui";
import { mountPluginChrome } from "./helpers/plugin-chrome";

const pref = "lh:right-panel-layout";
const panelId = ["plugin", "fixture", "shared"] as const;
const floatingId = ["plugin-window", "fixture", "shared"] as const;
const coverId = ["plugin-window", "fixture", "cover"] as const;
function Page({ view, session }: { view: string; session?: boolean }) {
	const body = useRef<HTMLDivElement>(null), frame = useRef<HTMLDivElement>(null), region = useRef<HTMLElement>(null);
	const targetRef = useRef<ReturnType<typeof usePageSurfaceBoundary>>(undefined);
	const target = usePageSurfaceBoundary({ active: true, viewKey: view, panelView: session ? ["session", view] : ["plugin-view", "fixture", view], bodyRef: body, frameRef: frame, panelRef: region,
		readSessionPanel: () => ({ surface: "session", kind: "teaching", sessionKindId: "teach", sessionId: view, surfaceTarget: targetRef.current!, view: {
			kind: "teaching", sessionKindId: "teach", sessionId: view, title: "Fixture", messages: [], transcript: [], status: "ready", reconciliation: "ready", busy: false,
			compacting: false, phase: "teach", contextTokens: null, queuedSteers: [], composer: { text: "" }, input: { type: "unavailable", expanded: false, revealed: false },
		} }) });
	targetRef.current = target;
	return <div ref={frame} data-page-frame=""><div><RightPanelRevealButton target={target} /><div ref={body} data-page-main-body=""><input data-main-focus="" /><SurfaceRegion target={target} /></div></div><RightPanelRegion regionRef={region} /></div>;
}
const tree = (view = "first", session = false) => <><Page view={view} session={session} /><PluginWidgets /></>;
const layout = (view = "first") => rightPanelLayouts(document).get(["plugin-view", "fixture", view]);
const boundary = () => { const current = findCurrentSurfaceBoundary(document); assert.ok(current); return current; };
const panel = () => { const current = boundary().rightPanel; assert.ok(current); return current; };
const get = (selector: string) => { const element = document.querySelector<HTMLElement>(selector); assert.ok(element, selector); return element; };

async function fixture(storage: Map<string, string>, fail: (id: string) => boolean = () => false, beforeActivation?: Promise<void>) {
	let ctx!: PluginFrontendContext, float!: PluginPageWindowRegistration, cover!: PluginPageWindowRegistration, oldPanel!: PluginSidePanelRegistration;
	const mounts: { id: string; context: PluginSidePanelContext; input: HTMLInputElement }[] = [];
	const cleanups: string[] = [], writes: string[] = [];
	const f = await mountPluginChrome({ async activate(context) {
		ctx = context;
		const mount = (id: string) => (root: HTMLElement, context: PluginSidePanelContext) => {
			const input = root.ownerDocument.createElement("input"); input.dataset.windowInput = id; root.append(input);
			mounts.push({ id, context, input });
			if (fail(id)) throw new Error("Deliberate mount failure");
			return () => { cleanups.push(id); };
		};
		oldPanel = context.registerSidePanel({ id: "shared", title: "Existing companion", mount: mount("old") });
		float = context.registerPageWindow({ id: "shared", title: "Floating", dockable: true, mount: mount("float") });
		cover = context.registerPageWindow({ id: "cover", title: "Cover", presentation: "surface", dockable: true, mount: mount("cover") });
		assert.throws(() => context.registerPageWindow({ id: "cover", title: "Other", mount: mount("duplicate") }), /Duplicate/);
		assert.throws(() => context.registerPageWindow({ id: "a/other", title: "Other", mount: mount("invalid") }), /route-safe/);
		await beforeActivation;
	} }, tree(), { prepareDom(dom) {
		const previous = Object.getOwnPropertyDescriptor(dom.window, "localStorage");
		Object.defineProperty(dom.window, "localStorage", { configurable: true, value: {
			getItem: (key: string) => storage.get(key) ?? null,
			setItem: (key: string, value: string) => { if (key === pref) writes.push(value); storage.set(key, value); },
		} });
		return () => { if (previous) Object.defineProperty(dom.window, "localStorage", previous); else Reflect.deleteProperty(dom.window, "localStorage"); };
	} });
	return { ...f, ctx, float, cover, oldPanel, mounts, cleanups, writes, enter: (view = "first", session = false) => f.render(tree(view, session)) };
}

it("registered floats use one exact page opening, remember placement and remount fresh without stealing focus", async () => {
	const storage = new Map<string, string>();
	const f = await fixture(storage);
	try {
		assert.equal(f.mounts.length, 0);
		const target = boundary().target;
		let stale!: ReturnType<PluginPageWindowRegistration["open"]>;
		await act(async () => { stale = f.float.open(); f.float.open(target); });
		assert.equal(f.mounts.length, 1);
		const first = f.mounts[0]!;
		assert.equal(first.input.closest("[data-plugin-shortcut-view]")?.getAttribute("data-plugin-shortcut-view"), "shared", "floating placement");
		assert.equal(first.context.surfaceTarget, target);
		assert.equal(first.context.surface, "plugin-view");
		assert.deepEqual(layout().floating?.map(entry => entry.id), [floatingId]);
		first.input.value = "not persisted";
		const before = storage.get(pref);
		await f.enter("second");
		assert(first.context.signal.aborted);
		assert.equal(f.mounts.length, 1);
		assert.throws(() => f.float.open(target), /no longer active/);
		get("[data-main-focus]").focus();
		await f.enter();
		assert.equal(document.activeElement, get("[data-main-focus]"));
		const second = f.mounts[1]!;
		assert.notEqual(first.context.signal, second.context.signal);
		assert.notEqual(first.input, second.input);
		assert.equal(second.input.value || "", "");
		await act(async () => stale.dispose());
		assert.equal(storage.get(pref), before, "a stale handle cannot forget the restored generation");
		await act(async () => f.float.open().dispose());
		assert(second.context.signal.aborted);
		assert.equal(layout().floating, undefined);
	} finally { await f.close(); }
});

it("persistent pin commits only after a successful move, coexists with the old panel namespace, and returns pinned or transient as appropriate", async () => {
	const storage = new Map<string, string>();
	let f = await fixture(storage);
	try {
		await act(async () => { f.oldPanel.open(); f.float.open(); });
		await act(async () => panel().hide());
		const first = f.mounts.find(mount => mount.id === "float")!;
		first.input.value = "live";
		const pin = get('[data-page-widget-pin]');
		const proto = Object.getPrototypeOf(panel().region) as HTMLElement & { moveBefore?: () => void };
		const previous = Object.getOwnPropertyDescriptor(proto, "moveBefore");
		const memory = new Map(storage);
		try {
			Object.defineProperty(proto, "moveBefore", { configurable: true, value: () => { throw new Error("forced move failure"); } });
			await f.click(pin);
			assert.deepEqual(storage, memory, "failing to pin changes neither the page layout nor the dock preference");
			assert.equal(panel().getSnapshot().visible, false);
			assert.equal(panel().getSnapshot().entries.length, 1);
			assert.ok(!first.input.closest("[data-right-panel]"), "failed move leaves the same float outside the panel");
		} finally {
			if (previous) Object.defineProperty(proto, "moveBefore", previous); else Reflect.deleteProperty(proto, "moveBefore");
		}
		const writes = f.writes.length;
		await f.click(pin);
		assert.equal(f.writes.length, writes + 1);
		assert.deepEqual(layout().entries.map(e => e.id), [panelId, floatingId]);
		assert.equal(layout().floating, undefined);
		assert.ok(first.input.closest("[data-right-panel]") === panel().region, "successful pin moves the existing field into the panel");
		assert.equal(first.input.closest("[data-plugin-shortcut-view]")?.getAttribute("data-plugin-shortcut-view"), "shared", "pinned placement");
		assert.equal(first.input.value, "live");
		await f.click(get("[data-right-panel-unpin]"));
		assert.equal(f.writes.length, writes + 2);
		assert.deepEqual(layout().floating?.map(e => e.id), [floatingId]);
		assert.equal(first.input.value, "live");
		await f.click(get("[data-page-widget-pin]"));
		await act(async () => { f.cover.open(); });
		await f.click(get("[data-page-surface-corner-pin]"));
		await act(async () => { panel().hide(); panel().setWidths(new Map([[0, 456]])); });
	} finally { await f.close(); }

	f = await fixture(storage);
	try {
		const snapshot = panel().getSnapshot();
		assert.deepEqual(snapshot.entries.map(entry => entry.identity), [panelId, floatingId, coverId]);
		assert.equal(snapshot.entries.find(entry => entry.id === snapshot.active)?.identity?.[2], "cover");
		assert.equal(snapshot.visible, false);
		assert.equal(snapshot.preferredWidth, 456);
		assert.equal(panel().region.hidden, true, "effective narrow/hide seam retains its DOM marker");
		assert.deepEqual(f.mounts.map(mount => mount.id).sort(), ["cover", "float", "old"]);
		assert(f.mounts.every(mount => (mount.input.value || "") === ""));
		assert.ok(!boundary().body.querySelector("[data-plugin-session-surface]"), "restore never opens a cover in the main body");
		await act(async () => { f.oldPanel.open(); panel().hide(); f.cover.open(); });
		assert.equal(panel().getSnapshot().visible, true, "explicit open reveals the restored pin");
		assert.equal(panel().getSnapshot().entries.find(entry => entry.id === panel().getSnapshot().active)?.identity?.[2], "cover");
		assert.equal(f.mounts.length, 3, "revealing the restored pin reuses its mount");
		await act(async () => { panel().setNarrow(true); panel().show(); });
		assert.equal(panel().region.hidden, true);
		assert.equal(layout().visible, true, "narrow does not overwrite requested visibility");
		await act(async () => { panel().setNarrow(false); });
		assert.equal(panel().region.hidden, false);
		await f.click(get("[data-right-panel-unpin]"));
		assert.ok(get("[data-plugin-session-surface]").contains(f.mounts.find(mount => mount.id === "cover")!.input));
		assert.equal(get("[data-plugin-session-surface]").getAttribute("data-plugin-shortcut-view"), "cover");
		assert.deepEqual(layout().entries.map(e => e.id), [panelId, floatingId]);
		await f.enter("second"); await act(async () => { f.float.open(); });
		await f.enter();
		assert.ok(!document.querySelector("[data-plugin-session-surface]"), "an unpinned cover is live-only");
		await act(async () => f.float.dispose());
		assert.deepEqual(layout().entries.map(e => e.id), [panelId]);
		assert.equal(layout("second").floating, undefined);
		assert.match(storage.get(pref)!, /^\{"version":1,/, "legacy panel layout retains v1 after new placement is forgotten");
	} finally { await f.close(); }
});

it("only an explicit reopen uses the dock preference, including on another session", async () => {
	const f = await fixture(new Map());
	try {
		const openCover = async () => { await act(async () => { f.cover.open(); }); return f.mounts.at(-1)!.input; };
		const docked = (input: HTMLElement) => input.closest("[data-right-panel]") === panel().region;
		const close = async () => { await act(async () => { f.cover.close(); }); };
		await f.enter("session-a", true);
		const first = await openCover();
		assert.equal(docked(first), false);
		await f.click(get("[data-page-surface-corner-pin]"));
		assert.equal(docked(first), true);
		await close();
		assert.equal(first.isConnected, false);
		assert.deepEqual(panel().getLayout().entries, []);
		const second = await openCover();
		assert.equal(docked(second), true);
		assert.notEqual(first, second);
		await f.enter("session-b", true);
		assert.equal(f.mounts.length, 2, "dock preference never creates an opening on entry");
		assert.equal(docked(await openCover()), true);
		await f.click(get("[data-right-panel-unpin]"));
		await close();
		assert.ok((await openCover()).closest("[data-plugin-session-surface]"));
		await close();
		await f.enter("session-a", true);
		assert.equal(docked(f.mounts.at(-1)!.input), true, "the saved page layout wins over another session's Unpin");
		await close();
		await f.enter("session-b", true);
		await f.enter("session-a", true);
		assert.equal(document.querySelector("[data-window-input=cover]"), null, "a closed window stays closed on return");
		assert.ok((await openCover()).closest("[data-plugin-session-surface]"));
	} finally { await f.close(); }
});

it("if the panel is too narrow, an explicit reopen falls back without forgetting the dock preference", async () => {
	const f = await fixture(new Map());
	try {
		await act(async () => { f.cover.open(); });
		await f.click(get("[data-page-surface-corner-pin]"));
		await act(async () => { f.cover.close(); panel().setNarrow(true); f.cover.open(); });
		assert.deepEqual(layout().entries, []);
		assert.ok(f.mounts.at(-1)!.input.closest("[data-plugin-session-surface]"));
		await act(async () => { f.cover.close(); panel().setNarrow(false); f.cover.open(); });
		assert.deepEqual(layout().entries.map(entry => entry.id), [coverId]);
		assert.equal(f.mounts.at(-1)!.input.closest("[data-right-panel]"), panel().region);
	} finally { await f.close(); }
});

it("explicitly reopening a float docked does not overwrite its new pin with a floating layout", async () => {
	const f = await fixture(new Map());
	try {
		await act(async () => { f.float.open(); });
		await f.click(get("[data-page-widget-pin]"));
		await act(async () => { f.float.close(); f.float.open(); });
		assert.deepEqual(layout().entries.map(entry => entry.id), [floatingId]);
		assert.equal(layout().floating, undefined);
		assert.equal(f.mounts.at(-1)!.input.closest("[data-right-panel]"), panel().region);
	} finally { await f.close(); }
});

it("registered surfaces preserve the requested cover background across Pin and Unpin; default covers stay dimmed", async () => {
	const f = await fixture(new Map());
	try {
		const props: PluginRegisteredPageWindow = { id: "paper", title: "Paper", presentation: "surface", background: "opaque", dockable: true, mount() {} };
		let paper!: PluginPageWindowRegistration, defaultCover!: ReturnType<PluginPageWindowRegistration["open"]>;
		await act(async () => { paper = f.ctx.registerPageWindow(props); });
		props.background = "dimmed";
		const frame = () => get("[data-plugin-session-surface-frame]");
		await act(async () => { defaultCover = f.cover.open(); });
		assert.ok(frame().classList.contains("bg-background/80"));
		await act(async () => { defaultCover.dispose(); paper.open(); });
		assert.ok(frame().classList.contains("bg-background"));
		const original = frame();
		await f.click(get("[data-page-surface-corner-pin]"));
		assert.equal(frame(), original);
		assert.ok(!frame().classList.contains("bg-background"), "opaque is a cover option, not tab paint");
		await f.click(get("[data-right-panel-unpin]"));
		assert.equal(frame(), original);
		assert.ok(frame().classList.contains("bg-background"));
		assert.throws(() => f.ctx.registerPageWindow({ ...props, id: "invalid-paper", background: "unrecognized" as never }), /background/);
	} finally { await f.close(); }
});

for (const hidden of [false, true]) {
	it(`closing an exact restored window does not ${hidden ? "show a hidden panel" : "select its inactive tab"}`, async () => {
		const f = await fixture(new Map());
		try {
			const departed = boundary().target;
			await act(async () => { f.oldPanel.open(); f.cover.open(); });
			await f.click(get("[data-page-surface-corner-pin]"));
			const first = f.mounts.find(mount => mount.id === "cover")!;
			const firstPanel = panel();
			if (hidden) await act(async () => firstPanel.hide());
			else await act(async () => firstPanel.select(firstPanel.getSnapshot().entries.find(entry => entry.title === "Existing companion")!.id));
			await f.enter("second");
			assert.ok(first.context.signal.aborted);
			assert.throws(() => f.cover.close(departed), /no longer active/);
			await act(async () => f.cover.close()); // Different live page with no opening.
			assert.ok(layout().entries.some(entry => entry.id[2] === "cover"));

			await f.enter();
			const current = panel(), restored = f.mounts.filter(mount => mount.id === "cover").at(-1)!;
			assert.notEqual(restored.context.signal, first.context.signal);
			assert.equal(current.getSnapshot().visible, !hidden);
			const focus = hidden ? get("[data-main-focus]") : f.mounts.filter(mount => mount.id === "old").at(-1)!.input;
			focus.focus();
			const other = current.getSnapshot().entries.find(entry => entry.title === "Existing companion")!;
			const seen: { visible: boolean; active: string | null }[] = [];
			const off = current.subscribe(() => seen.push(current.getSnapshot()));
			try { await act(async () => f.cover.close(hidden ? undefined : boundary().target)); }
			finally { off(); }
			assert.ok(restored.context.signal.aborted);
			assert.deepEqual(current.getSnapshot().entries.map(entry => entry.id), [other.id]);
			assert.equal(current.getSnapshot().visible, !hidden);
			assert.equal(document.activeElement, focus);
			assert.ok(seen.length > 0);
			assert.ok(seen.every(snapshot => snapshot.visible === !hidden && (hidden || snapshot.active === other.id)));
			assert.deepEqual(layout().entries.map(entry => entry.id), [panelId]);
			await f.enter("second"); await f.enter();
			assert.equal(f.mounts.filter(mount => mount.id === "cover").length, 2, "real close forgets the pin on return");
		} finally { await f.close(); }
	});
}

it("omitted close with no current page leaves the hidden pin alone; an explicit expired target still throws", async () => {
	const f = await fixture(new Map());
	try {
		const departed = boundary().target;
		await act(async () => { f.cover.open(); });
		await f.click(get("[data-page-surface-corner-pin]"));
		await act(async () => panel().hide());
		const remembered = layout();
		await f.render(<PluginWidgets />);
		assert.equal(findCurrentSurfaceBoundary(document), undefined);
		assert.ok(f.mounts[0]!.context.signal.aborted);
		assert.throws(() => f.cover.close(departed), /no longer active/);
		await act(async () => f.cover.close());
		assert.deepEqual(layout(), remembered);
		await f.enter();
		assert.equal(f.mounts.length, 2, "return still restores the remembered opening");
		assert.equal(panel().getSnapshot().visible, false, "close without a page did not reveal the pin");
	} finally { await f.close(); }
});

it("restoration waits for activation, and a failed fresh factory is not a ghost or an implicit retry", async () => {
	const storage = new Map([[pref, JSON.stringify({ version: 2, views: [{ key: ["plugin-view", "fixture", "first"], layout: {
		entries: [{ id: coverId }], active: coverId, recent: [coverId], visible: true,
	} }] })]]);
	let finish!: () => void;
	const pending = new Promise<void>(resolve => { finish = resolve; });
	let fail = true;
	const f = await fixture(storage, () => fail, pending);
	try {
		assert.equal(panel().getSnapshot().entries.length, 0);
		assert.equal(f.mounts.length, 0);
		get("[data-main-focus]").focus();
		await act(async () => finish());
		assert.equal(panel().getSnapshot().entries.length, 0);
		assert.deepEqual(layout().entries, [{ id: coverId }]);
		assert.equal(document.activeElement, get("[data-main-focus]"));
		await act(async () => panel().setWidths(new Map([[0, 501]])));
		assert.equal(f.mounts.length, 1);
		fail = false;
		await act(async () => f.cover.open());
		assert.equal(f.mounts.length, 2);
		assert.equal(panel().getSnapshot().entries.length, 1);
	} finally { finish(); await f.close(); }
});

it("disposing a registration keeps a same-ID opening made by its mount's abort listener", async () => {
	const f = await fixture(new Map());
	try {
		const signals: AbortSignal[] = [];
		let old!: PluginPageWindowRegistration;
		let oldOpening!: ReturnType<PluginPageWindowRegistration["open"]>;
		await act(async () => {
			old = f.ctx.registerPageWindow({ id: "swap", title: "Old", mount(_root, context) {
				context.signal.addEventListener("abort", () => {
					const replacement = f.ctx.registerPageWindow({ id: "swap", title: "New", mount(_root, ctx) { signals.push(ctx.signal); } });
					replacement.open();
				}, { once: true });
			} });
			oldOpening = old.open();
		});
		assert.equal(layout().floating?.at(-1)?.id[2], "swap");
		await act(async () => { old.dispose(); });
		await act(async () => { old.open().dispose(); old.close(); old.close(boundary().target); oldOpening.dispose(); old.dispose(); });
		assert.equal(signals.length, 1, "replacement opens during the old mount's synchronous abort");
		assert.equal(signals[0]?.aborted, false);
		await f.enter("second"); await f.enter();
		assert.equal(signals.length, 2, "return remounts the replacement; old disposal must not forget it");
		assert.equal(signals[0]?.aborted, true);
		assert.equal(signals[1]?.aborted, false);
		assert.equal(layout().floating?.at(-1)?.id[2], "swap");
	} finally { await f.close(); }
});

it("six legacy cover call shapes stay in the page body and live-only", async () => {
	const storage = new Map<string, string>();
	const f = await fixture(storage);
	try {
		// Representative Chess, Bluelearn, Language Coach, Concept Atlas,
		// and Go Figure's separate figure and notes covers. No catalog code.
		const shapes = [
			{ label: "Game review", background: "opaque", inSession: false },
			{ label: "Bluelearn guide", inSession: true },
			{ label: "Read-aloud drill", background: "dimmed", inSession: true, child: true },
			{ label: "Concept atlas", background: "opaque", inSession: true, explicit: true },
			{ label: "Enlarge", background: "opaque", inSession: true, fromPanel: true },
			{ label: "Open full size", background: "opaque", inSession: true },
		] as const;
		for (const shape of shapes) {
			await f.enter("current", shape.inSession);
			const owner = new AbortController();
			const original = boundary();
			if ("fromPanel" in shape) await act(async () => f.oldPanel.open(original.target));
			let released = 0, handle!: PluginWidgetHandle<PluginSurfaceProps>;
			const props: PluginSurfaceProps = { title: shape.label, ...("background" in shape && { background: shape.background }),
				content(node) { node.textContent = shape.label; return () => { released++; }; } };
			const options = { signal: "child" in shape ? owner.signal : f.ctx.signal };
			await act(async () => { handle = "explicit" in shape ? f.ctx.ui.openSurface(original.target, props, options) : f.ctx.ui.openSurface(props, options); });
			const root = get("[data-plugin-session-surface]");
			assert.equal(root.contains(panel().region), false);
			assert(original.body.contains(root));
			assert.equal(document.querySelector('[data-testid="plugin-floating-window"], [data-page-surface-corner-pin]'), null);
			if ("child" in shape) await act(async () => owner.abort());
			else if ("explicit" in shape) await act(async () => handle.dispose());
			await f.enter("other", shape.inSession);
			assert.equal(released, 1);
			await f.enter("current", shape.inSession);
			assert.equal(document.querySelector("[data-plugin-session-surface]"), null);
			if ("explicit" in shape) assert.throws(() => f.ctx.ui.openSurface(original.target, props, options), /no longer active/);
		}
		assert(!storage.get(pref)?.includes("plugin-window"));
	} finally { await f.close(); }
});
