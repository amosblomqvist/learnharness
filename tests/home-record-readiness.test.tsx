import React, { act, Profiler } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Home } from "../components/home.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { findCurrentSurfaceBoundary } from "../components/plugin-surface-targets.ts";
import type { PluginFrontendModule, PluginInfo } from "../src/core/plugins.ts";
import { mountPluginChrome, pluginInfo } from "./helpers/plugin-chrome.tsx";

(globalThis as Record<string, unknown>).React = React;

const KEY = "lh:home-record";
const notebook = "fixture:notebook";
const record = { id: notebook, label: "Notebook", chunkTokens: 500, purge: false };
const fixtureInfo: PluginInfo = { ...pluginInfo(), recordKinds: [record], sessionKinds: [
	{ id: "fixture:lesson", label: "Lesson", record: notebook },
	{ id: "fixture:review", label: "Review", record: notebook, shape: "practice" },
] };
const otherInfo: PluginInfo = { ...pluginInfo("other"), recordKinds: [{ ...record, id: "other:notebook" }] };
const listing = (plugins: PluginInfo[]) => Response.json({ plugins, directory: "/in-memory" });
const shellSelectors = ["[data-page-frame]", "[data-page-main-body]", "header", '[aria-label="Open sidebar"]', "[data-right-panel]"];
const shellNodes = () => shellSelectors.map(selector => document.querySelector(selector));
function homeContent() {
	return {
		main: !!document.querySelector("[data-page-main-body] main"),
		composer: !!document.querySelector("[data-page-main-body] [data-attachment-composer]"),
		modes: document.querySelector('[data-testid="home-mode-switch"]')?.textContent ?? null,
	};
}
const pendingContent = { main: false, composer: false, modes: null };
const graphContent = { main: true, composer: true, modes: "TeachPractice" };
const deferred = <T,>() => {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>(done => { resolve = done; });
	return { promise, resolve };
};

async function fixture({ hydrate, stored, strictMode = false, frontend = { activate() {} } }: {
	hydrate: boolean; stored: string | null | "blocked"; strictMode?: boolean; frontend?: PluginFrontendModule;
}) {
	const catalog = deferred<Response>();
	const requests: string[] = [], writes: string[] = [];
	const commits: ReturnType<typeof homeContent>[] = [];
	let serverShell: ReturnType<typeof shellNodes> = [], serverContent: ReturnType<typeof homeContent> | undefined;
	const home = <SettingsDialogProvider><Profiler id="Home" onRender={() => commits.push(homeContent())}>
		<Home initialConfigured rendering />
	</Profiler></SettingsDialogProvider>;
	const f = await mountPluginChrome(frontend, hydrate ? home : null, {
		pathname: "/", hydrate, strictMode, catalogFetch: async () => catalog.promise,
		prepareDom(dom) {
			if (hydrate) { serverShell = shellNodes(); serverContent = homeContent(); }
			const storage = new Map<string, string>(stored !== null && stored !== "blocked" ? [[KEY, stored]] : []);
			Object.defineProperty(dom.window, "localStorage", { configurable: true, value: {
				getItem(key: string) {
					if (key === KEY && stored === "blocked") throw new Error("Unavailable preference storage");
					return storage.get(key) ?? null;
				},
				setItem(key: string, value: string) {
					if (key === KEY) writes.push(value);
					storage.set(key, value);
				},
			} });
		},
		fetch: async input => {
			const url = String(input); requests.push(url);
			if (url === "/api/graph") return Response.json({ nodes: [], sessions: [], impLinks: [] });
			if (url === "/api/graph/status") return Response.json({ runs: [] });
			if (url === "/api/graph/costs") return Response.json(null);
			return Response.json({}, { status: 404 });
		},
	});
	// Model a client navigation by mounting Home in an already running shell.
	if (!hydrate) await f.render(home);
	return { ...f, commits, writes, serverShell, serverContent, catalog, graphCalls: () => requests.filter(url => url.startsWith("/api/graph")) };
}

test("SSR defers only the Home body; native preferences start Graph at hydration without the plugin listing", async () => {
	for (const stored of [null, "graph", "blocked"]) {
		const f = await fixture({ hydrate: true, stored });
		try {
			assert.deepEqual(f.serverContent, pendingContent);
			assert.ok(f.serverShell.every(Boolean), "SSR still has the frame, sized body, header/sidebar toggle and panel");
			assert.match(f.serverShell[1]!.className, /\babsolute inset-0 flex\b/);
			assert.ok(shellNodes().every((node, i) => node === f.serverShell[i]), "hydrate the same shell nodes");
			assert.deepEqual(f.hydrationErrors, []);
			assert.deepEqual(f.commits[0], pendingContent, "first hydration matches SSR");
			assert.deepEqual(homeContent(), graphContent);
			assert.ok(f.graphCalls().includes("/api/graph"));
			assert.equal(f.owner.manager.getSnapshot().loading, true, "Graph did not wait for the pending catalog request");
			assert.deepEqual(f.writes, []);
		} finally { await f.close(); }
	}
});

test("soft mounting native Home uses the preference on the first commit", async () => {
	for (const stored of [null, "graph", "blocked"]) {
		const f = await fixture({ hydrate: false, stored });
		try {
			assert.deepEqual(f.commits[0], graphContent);
			assert.ok(f.graphCalls().includes("/api/graph"));
			assert.equal(f.owner.manager.getSnapshot().loading, true);
		} finally { await f.close(); }
	}
});

for (const hydrate of [true, false]) test(`${hydrate ? "hydrated" : "soft-mounted"} Home waits for listing and the exact owner's view without loading Graph`, async () => {
	const register = deferred<void>(), finish = deferred<void>();
	const f = await fixture({ hydrate, stored: notebook, frontend: { async activate(ctx) {
		if (ctx.manifest.id === "fixture") {
			await register.promise;
			ctx.registerRecordView({ recordKind: "notebook", mount(root) { root.textContent = "Notebook body"; } });
		} else ctx.registerRecordView({ recordKind: "notebook", mount(root) { root.textContent = "Other owner's body"; } });
		await finish.promise;
	} } });
	try {
		if (hydrate) {
			assert.deepEqual(f.serverContent, pendingContent);
			assert.deepEqual(f.hydrationErrors, []);
		}
		assert.deepEqual(f.commits[0], pendingContent);
		assert.deepEqual(homeContent(), pendingContent);
		assert.deepEqual(f.graphCalls(), []);
		const boundary = findCurrentSurfaceBoundary(document);
		assert.ok(boundary);
		await act(async () => f.catalog.resolve(listing([fixtureInfo, otherInfo])));
		assert.equal(f.owner.manager.getSnapshot().loading, false);
		assert.equal(f.owner.manager.getSnapshot().plugins[0]?.phase, "loading");
		assert.deepEqual(homeContent(), pendingContent, "listing and another owner's registration are not enough");
		assert.deepEqual(f.graphCalls(), []);
		await act(async () => register.resolve());
		assert.equal(f.owner.manager.getSnapshot().plugins[0]?.phase, "loading", "the view can resolve before activate returns");
		assert.equal(document.querySelector('[data-testid="home-record-view"]')?.textContent, "Notebook body");
		assert.deepEqual(homeContent(), { main: true, composer: true, modes: "LessonReview" });
		assert.equal(findCurrentSurfaceBoundary(document), boundary);
		assert.equal(document.querySelector('[data-testid="home-record-view"]')?.closest("[data-page-main-body]"), boundary.body);
		assert.deepEqual(f.graphCalls(), []);
		assert.deepEqual(f.writes, []);
	} finally { await f.close(); register.resolve(); finish.resolve(); }
});

for (const outcome of ["absent", "disabled", "listing failed", "activation failed", "no registration"] as const) test(`stored plugin fallback: ${outcome}, without waiting on other plugins or rewriting the preference`, async () => {
	const settle = deferred<void>(), other = deferred<void>();
	const f = await fixture({ hydrate: false, stored: notebook, frontend: { async activate(ctx) {
		if (ctx.manifest.id === "other") { await other.promise; return; }
		await settle.promise;
		if (outcome === "activation failed") throw new Error("Synthetic frontend failure");
	} } });
	try {
		assert.deepEqual(homeContent(), pendingContent);
		assert.deepEqual(f.graphCalls(), []);
		await act(async () => f.catalog.resolve(outcome === "listing failed" ? new Response(null, { status: 503 }) : listing([
			otherInfo, ...(outcome === "absent" ? [] : [outcome === "disabled" ? { ...fixtureInfo, enabled: false } : fixtureInfo]),
		])));
		if (outcome === "activation failed" || outcome === "no registration") {
			assert.deepEqual(homeContent(), pendingContent);
			assert.deepEqual(f.graphCalls(), []);
			await act(async () => settle.resolve());
		}
		assert.equal(f.owner.manager.getSnapshot().plugins[0]?.phase, outcome === "listing failed" ? undefined : "loading");
		assert.deepEqual(homeContent(), graphContent);
		assert.ok(f.graphCalls().includes("/api/graph"));
		assert.deepEqual(f.writes, []);
		assert.equal(window.localStorage.getItem(KEY), notebook);
	} finally { await f.close(); settle.resolve(); other.resolve(); }
});

test("Home's switch starts the kind that was picked", async () => {
	const f = await fixture({ hydrate: false, stored: null });
	try {
		const button = (id: string) => document.querySelector<HTMLElement>(`[data-testid="home-mode-${id}"]`)!;
		const pressed = () => ["teach", "practice"].map((id) => button(id).getAttribute("aria-pressed"));
		assert.deepEqual(pressed(), ["true", "false"]);
		assert.ok(button("practice").querySelector("svg"), "Practice keeps its icon");
		await act(async () => button("practice").click());
		assert.deepEqual(pressed(), ["false", "true"]);
		assert.equal(document.querySelector<HTMLElement>("[data-placeholder]")?.dataset.placeholder, "What do you want to practice?");
	} finally { await f.close(); }
});

test("a record view's tail follows its content, and the composer dock's height is published while it is there", async () => {
	const saved = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	const watching = new Map<Element, () => void>();
	let height = 120;
	Object.assign(globalThis, { ResizeObserver: class {
		seen: Element[] = [];
		constructor(readonly report: () => void) {}
		observe(element: Element) { this.seen.push(element); watching.set(element, this.report); }
		unobserve() {}
		disconnect() { for (const element of this.seen) if (watching.get(element) === this.report) watching.delete(element); }
	} });
	const f = await fixture({ hydrate: false, stored: notebook, frontend: { activate(ctx) {
		if (ctx.manifest.id === "fixture") ctx.registerRecordView({ recordKind: "notebook", mount(root) { root.textContent = "Notebook body"; } });
	} } });
	try {
		await act(async () => f.catalog.resolve(listing([fixtureInfo])));
		const dock = document.querySelector<HTMLElement>('[data-testid="home-dock"]')!, home = dock.parentElement!;
		const mount = home.querySelector<HTMLElement>(".lh-home-record-scroll > [data-plugin-mount]")!, tail = mount.nextElementSibling as HTMLElement;
		assert.equal(tail.className, "lh-home-record-tail", "outside the plugin's own container");
		let content = 900, overflowY = "visible";
		Object.defineProperties(mount, { clientHeight: { configurable: true, get: () => 600 }, scrollHeight: { configurable: true, get: () => content } });
		const style = globalThis.getComputedStyle;
		Object.assign(globalThis, { getComputedStyle: (element: Element) => element === mount ? { overflowY } : style(element) });
		try {
			const top = () => { watching.get(mount)!(); return tail.style.top; };
			assert.equal(top(), "300px");
			content = 600;
			assert.equal(top(), "0px");
			content = 900; overflowY = "auto";
			assert.equal(top(), "0px", "a mount that scrolls by itself has no overflow to follow");
			overflowY = "visible"; content = 1000;
			mount.parentElement!.dispatchEvent(new window.Event("scroll"));
			assert.equal(tail.style.top, "400px", "scrolling catches growth no size reported");
			const settled = () => new Promise((resolve) => setTimeout(resolve, 60));
			const nested = document.createElement("p"), child = document.createElement("div");
			const root = mount.firstElementChild!;
			assert.equal(root.textContent, "Notebook body", "the plugin draws one level inside the mount");
			root.append(child);
			await settled();
			assert.ok(watching.has(child), "the size of the plugin's own new element is watched");
			content = 620;
			watching.get(child)!();
			assert.equal(tail.style.top, "20px", "growth that only its size reports is followed");
			content = 640;
			child.append(nested);
			await settled();
			assert.equal(tail.style.top, "40px", "nested growth is followed without a resize or a scroll");
			content = 600;
			nested.remove();
			await settled();
			assert.equal(tail.style.top, "0px", "and so is shrinking");
			content = 700;
			child.setAttribute("style", "height: 700px");
			await settled();
			assert.equal(tail.style.top, "100px", "and a style change");
		} finally { Object.assign(globalThis, { getComputedStyle: style }); }
		Object.defineProperty(dock, "offsetHeight", { configurable: true, get: () => height });
		const told = () => home.style.getPropertyValue("--lh-home-dock-height");
		watching.get(dock)!();
		assert.equal(told(), "120px");
		height = 196;
		watching.get(dock)!();
		assert.equal(told(), "196px");
		await f.render(null);
		assert.equal(watching.has(dock), false);
		assert.ok(!told());
	} finally {
		await f.close();
		if (saved) Object.defineProperty(globalThis, "ResizeObserver", saved); else Reflect.deleteProperty(globalThis, "ResizeObserver");
	}
});

test("mountTopBar puts plugin controls in the app's bar, with its own lifetime beside the body's", async () => {
	const events: string[] = [];
	let live = 0;
	const mounted = (name: string, fill: (root: HTMLElement) => void) => (root: HTMLElement, signal: AbortSignal) => {
		live++;
		events.push(`${name} mounted, ${live} live`);
		signal.addEventListener("abort", () => { live--; events.push(`${name} aborted`); });
		fill(root);
	};
	const body = mounted("body", (root) => { root.textContent = "Notebook body"; });
	const bar = mounted("bar", (root) => { root.append(Object.assign(document.createElement("input"), { type: "search" })); });
	const f = await fixture({ hydrate: false, stored: "graph", frontend: { activate(ctx) {
		if (ctx.manifest.id === "fixture") ctx.registerRecordView({ recordKind: "notebook", mount: body, mountTopBar: bar });
		else ctx.registerRecordView({ recordKind: "notebook", mount(root) { root.textContent = "Other body"; } });
	} } });
	const find = (selector: string) => document.querySelector<HTMLElement>(selector);
	const pick = async (id: string) => {
		await act(async () => find('[data-testid="home-record-switcher"]')!.click());
		await act(async () => find(`[data-testid="home-record-${id}"]`)!.click());
	};
	try {
		await act(async () => f.catalog.resolve(listing([fixtureInfo, otherInfo])));
		const page = find("[data-page-main-body]")!;
		const floating = find('[data-testid="home-record-switcher"]')!.closest("header")!.className;
		assert.doesNotMatch(floating, /\bh-15\b/); assert.match(page.className, /\binset-0\b/);
		assert.equal(find('[data-testid="home-record-top-bar"]'), null); assert.deepEqual(events, []);

		await pick(notebook);
		const slot = find('[data-testid="home-record-top-bar"]')!, header = slot.closest("header")!;
		assert.match(header.className, /\blh-drag\b.*\bh-15\b/, "the app's own top bar");
		assert.equal(document.querySelectorAll('[data-testid="home-record-switcher"]').length, 1);
		const trigger = header.querySelector<HTMLElement>('[data-testid="home-record-switcher"]')!;
		assert.deepEqual([...header.querySelectorAll('[aria-label="Open sidebar"], [data-testid^="home-record-"], [data-right-panel-reveal]')]
			.map((node) => node.getAttribute("data-testid") ?? node.getAttribute("aria-label")), ["Open sidebar", "home-record-switcher", "home-record-top-bar", "Show right panel"]);
		assert.equal(document.activeElement, trigger, "a pick leaves the focus on the switcher, which is a new one in the bar");
		assert.equal(find("[data-page-main-body]"), page, "the page's surface stays the same element");
		assert.match(page.className, /\btop-15\b/, "and starts below the bar");
		assert.doesNotMatch(find('[data-testid="home-record-view"]')!.className, /\bpt-13\b/);
		const search = slot.querySelector("input")!;
		assert.match(search.parentElement!.className, /\bflex\b.*\bitems-center\b/, "the plugin gets a row");
		assert.deepEqual(events.splice(0).sort(), ["bar mounted, 2 live", "body mounted, 1 live"]);

		find('[data-testid="home-record-view"] [data-plugin-mount]')!.firstElementChild!.textContent = "Redrawn";
		assert.equal(slot.querySelector("input"), search); assert.deepEqual(events, []);

		await pick("other:notebook");
		assert.equal(find('[data-testid="home-record-top-bar"]'), null);
		assert.equal(find('[data-testid="home-record-switcher"]')!.closest("header")!.className, floating, "a view without the option keeps today's header");
		assert.equal(document.activeElement, find('[data-testid="home-record-switcher"]'));
		assert.match(find('[data-testid="home-record-view"]')!.className, /\bpt-13\b/); assert.match(page.className, /\binset-0\b/);
		assert.deepEqual(events.splice(0).sort(), ["bar aborted", "body aborted"]);

		await pick(notebook); events.length = 0;
		await act(async () => { f.owner.manager.reconcile([{ ...fixtureInfo, revision: "next" }, otherInfo]); });
		assert.deepEqual(events.slice(0, 2).sort(), ["bar aborted", "body aborted"], "a reload ends the old pair first");
		assert.deepEqual(events.slice(2).sort(), ["bar mounted, 2 live", "body mounted, 1 live"]);
		await f.render(null);
		assert.equal(live, 0);
	} finally { await f.close(); }
});

for (const broken of ["bar", "body"] as const) test(`a record view whose ${broken} fails keeps the other`, async () => {
	const fail = () => { throw new Error("Synthetic mount failure"); };
	const f = await fixture({ hydrate: false, stored: notebook, frontend: { activate(ctx) {
		if (ctx.manifest.id === "fixture") ctx.registerRecordView({ recordKind: "notebook",
			mount: broken === "body" ? fail : (root) => { root.textContent = "Notebook body"; },
			mountTopBar: broken === "bar" ? fail : (root) => { root.textContent = "Controls"; } });
	} } });
	try {
		await act(async () => f.catalog.resolve(listing([fixtureInfo])));
		const bar = document.querySelector('[data-testid="home-record-top-bar"]')!, body = document.querySelector('[data-testid="home-record-view"]')!;
		assert.equal((broken === "bar" ? body : bar).textContent, broken === "bar" ? "Notebook body" : "Controls");
		assert.match((broken === "bar" ? bar : body).querySelector('[role="alert"]')!.textContent!, /Synthetic mount failure/);
	} finally { await f.close(); }
});

test("a pick whose record disappears with it takes no focus when the record returns", async () => {
	let register!: () => () => void, unregister!: () => void;
	const f = await fixture({ hydrate: false, stored: "graph", frontend: { activate(ctx) {
		register = () => ctx.registerRecordView({ recordKind: "notebook", mount(root) { root.textContent = "Notebook body"; }, mountTopBar(root) { root.textContent = "Controls"; } });
		unregister = register();
	} } });
	const find = (selector: string) => document.querySelector<HTMLElement>(selector);
	try {
		await act(async () => f.catalog.resolve(listing([fixtureInfo])));
		await act(async () => find('[data-testid="home-record-switcher"]')!.click());
		await act(async () => { find(`[data-testid="home-record-${notebook}"]`)!.click(); unregister(); });
		assert.equal(find('[data-testid="home-record-switcher"]'), null);
		const other = document.createElement("button");
		document.body.append(other);
		other.focus();
		await act(async () => { register(); });
		assert.equal(find('[data-testid="home-record-top-bar"]')?.textContent, "Controls");
		assert.ok(document.activeElement === other, "the learner's focus stays where they put it");
	} finally { await f.close(); }
});

test("registering a record view again in StrictMode ends the old pair before the new one mounts", async () => {
	const events: string[] = [];
	let register!: (name: string) => () => void, unregister!: () => void;
	const f = await fixture({ hydrate: false, stored: notebook, strictMode: true, frontend: { activate(ctx) {
		register = (name) => {
			const mount = (side: string) => (_root: HTMLElement, signal: AbortSignal) => {
				events.push(`${name} ${side} mounted`);
				signal.addEventListener("abort", () => events.push(`${name} ${side} aborted`));
			};
			return ctx.registerRecordView({ recordKind: "notebook", mount: mount("body"), mountTopBar: mount("bar") });
		};
		unregister = register("old");
	} } });
	try {
		await act(async () => f.catalog.resolve(listing([fixtureInfo])));
		assert.deepEqual(events.splice(0).sort(), ["old bar mounted", "old body mounted"]);
		await act(async () => { unregister(); register("new"); });
		assert.deepEqual(events.slice(0, 2).sort(), ["old bar aborted", "old body aborted"]);
		assert.deepEqual(events.slice(2).sort(), ["new bar mounted", "new body mounted"]);
	} finally { await f.close(); }
});
