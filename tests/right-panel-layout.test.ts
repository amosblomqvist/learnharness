import assert from "node:assert/strict";
import { test } from "node:test";
import { createPanelLayoutStore, rightPanelLayouts, panelIdentityKey, type PanelIdentity, type PanelIntent, type PanelLayout, type PanelViewKey } from "../components/right-panel-layout.ts";
import { readViews, writeViews } from "../electron/right-panel-layout-codec.cjs";
import { updatePreference } from "../electron/ui-preference-values.cjs";

const KEY = "lh:right-panel-layout", LEGACY_WIDTH = "lh:right-panel-width";
const HOME = ["home"] as const, TEACHING = ["draft", "teaching"] as const, PRACTICE = ["draft", "practice"] as const;
const SESSION = ["session", "chat_one"] as const;
const plugin = (owner: string, panel: string): PanelIntent => ({ id: ["plugin", owner, panel] });
const a = plugin("owner-a", "outline"), b = plugin("owner-a", "notes"), c = plugin("owner-b", "outline");
const native: PanelIntent = { id: ["native-side-question"], nativeThread: { threadId: "side_msg.1", segmentId: "msg.1" } };
const empty = { entries: [], recent: [], active: null, visible: false } as const;
const layout = (entries: readonly PanelIntent[], recent = entries.map(entry => entry.id), visible = entries.length > 0, width?: number): PanelLayout => ({ entries, recent, active: recent.at(-1) ?? null, visible, ...(width === undefined ? {} : { width }) });
const rawViews = (...views: { key: PanelViewKey; layout: PanelLayout }[]) => JSON.stringify({ version: 1, views });
const view = (key: PanelViewKey, value: PanelLayout) => ({ key, layout: value });
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };

function preference(initial: string | null = null) {
	let raw = initial;
	const writes: string[] = [];
	return { read: () => raw, write(value: string) { writes.push(value); raw = updatePreference(KEY, raw, value); }, writes };
}
function browserStorage(initial?: Record<string, string>) {
	const data = new Map(Object.entries(initial ?? {}));
	const writes: [string, string][] = [];
	const storage = { getItem: (key: string) => data.get(key) ?? null, setItem(key: string, value: string) { writes.push([key, value]); data.set(key, value); } };
	return { storage, writes, document: () => ({ defaultView: { localStorage: storage } }) as unknown as Document };
}

function open(intent: PanelIntent) {
	return (old: PanelLayout): PanelLayout => {
		const key = panelIdentityKey(intent.id);
		return { ...old, entries: old.entries.some(entry => panelIdentityKey(entry.id) === key) ? old.entries : [...old.entries, intent],
			recent: [...old.recent.filter(id => panelIdentityKey(id) !== key), intent.id], active: intent.id, visible: true };
	};
}

test("one synchronous store per document, separate view layouts, stable snapshots and read-only legacy width", () => {
	const browser = browserStorage({ [LEGACY_WIDTH]: "345.5" });
	const doc = browser.document();
	const store = rightPanelLayouts(doc);
	assert.equal(rightPanelLayouts(doc), store);
	assert.equal(store.ready, true);
	assert.equal(store.legacyWidth, 345.5);
	const noLayout = store.get(HOME);
	assert.equal(noLayout, store.get(HOME));
	assert.deepEqual(noLayout, empty);
	assert.equal(browser.writes.length, 0);

	const pluginView = ["plugin-view", "owner-a", "outline"] as const;
	const anotherPluginView = ["plugin-view", "owner-b", "outline"] as const;
	let notifications = 0;
	const off = store.subscribe(() => notifications++);
	store.update(HOME, () => layout([a, b], [b.id, a.id], false, 420));
	store.update(TEACHING, () => layout([b]));
	store.update(PRACTICE, () => ({ ...empty, width: 300 }));
	store.update(SESSION, () => layout([c, native]));
	store.update(pluginView, () => layout([c, a]));
	assert.equal(notifications, 5);
	const home = store.get(HOME);
	assert.equal(home, store.get(HOME));
	assert.deepEqual(home, layout([a, b], [b.id, a.id], false, 420));
	assert.deepEqual(store.get(TEACHING), layout([b]));
	assert.deepEqual(store.get(PRACTICE), { ...empty, width: 300 });
	assert.deepEqual(store.get(SESSION), layout([c, native]));
	assert.deepEqual(store.get(pluginView), layout([c, a]));
	assert.deepEqual(store.get(anotherPluginView), empty);
	assert.equal(browser.writes.length, 5, "reads do not write even when recency changes");
	assert(browser.writes.every(([key]) => key === KEY));
	assert.equal(browser.storage.getItem(LEGACY_WIDTH), "345.5");
	store.update(HOME, old => ({ ...old }));
	assert.equal(store.get(HOME), home, "equivalent mutation retains snapshot identity");
	assert.equal(browser.writes.length, 5);
	off();
	store.update(TEACHING, old => ({ ...old, visible: false }));
	assert.equal(notifications, 5);

	const reloaded = rightPanelLayouts(browser.document());
	assert.notEqual(reloaded, store);
	for (const key of [HOME, TEACHING, PRACTICE, SESSION, pluginView, anotherPluginView]) assert.deepEqual(reloaded.get(key), store.get(key));
	assert.equal(reloaded.legacyWidth, 345.5);
	assert.equal(browser.writes.length, 6, "opening stored preferences does not rewrite them");
});

test("free drafts retain a separate layout across reloads", () => {
	const FREE = ["draft", "free"] as const;
	const backing = preference();
	const store = createPanelLayoutStore(backing);
	store.update(FREE, () => layout([a]));
	store.update(TEACHING, () => layout([b]));
	const reloaded = createPanelLayoutStore(backing);
	assert.deepEqual(reloaded.get(FREE), layout([a]));
	assert.deepEqual(reloaded.get(TEACHING), layout([b]));
	assert.deepEqual(reloaded.get(PRACTICE), empty);
});

test("forgetting and pruning plugin registrations removes identities globally, never native thread references", () => {
	const backing = preference(rawViews(
		view(HOME, layout([a, b], [b.id, a.id], false, 380)),
		view(TEACHING, layout([a])),
		view(PRACTICE, layout([a], [a.id], true, 250)),
		view(SESSION, layout([c, a, native, b], [native.id, c.id, b.id, a.id])),
	));
	const store = createPanelLayoutStore(backing);
	store.forgetPlugin("owner-a", "outline");
	assert.deepEqual(store.get(HOME), layout([b], [b.id], false, 380));
	assert.deepEqual(store.get(TEACHING), empty);
	assert.deepEqual(store.get(PRACTICE), { ...empty, width: 250 });
	assert.deepEqual(store.get(SESSION), layout([c, native, b], [native.id, c.id, b.id]));
	store.forgetPlugin("owner-a");
	assert.deepEqual(store.get(HOME), { ...empty, width: 380 });
	assert.deepEqual(store.get(SESSION), layout([c, native], [native.id, c.id]));
	store.prunePlugins(() => false);
	assert.deepEqual(store.get(SESSION), layout([native]));
	const remaining = store.get(SESSION);
	store.forgetPlugin("unknown");
	store.prunePlugins(() => false);
	assert.equal(store.get(SESSION), remaining);
	assert.equal(backing.writes.length, 3);
	assert.deepEqual(createPanelLayoutStore(backing).get(SESSION), remaining);
});

test("a value that isn't this format, or a newer version of it, is never clobbered", () => {
	const raw = rawViews(view(HOME, layout([a, b], [a.id, b.id], true, 320)));
	const invalid: [string, string][] = [
		["garbage", "{"], ["wrong version", raw.replace('"version":1', '"version":3')],
		["duplicate view keys", rawViews(view(HOME, layout([a])), view(HOME, layout([c])))],
		["too many views", rawViews(...Array.from({ length: 257 }, (_, index) => view(["session", `chat_${index}`], layout([a]))))],
		["oversized JSON", " ".repeat(512 * 1024) + raw],
		["wrong UTF-8 byte size", JSON.stringify({ version: 1, views: [], extra: "π".repeat(300_000) })],
	];
	for (const [label, stored] of invalid) {
		const backing = preference(stored), store = createPanelLayoutStore(backing);
		assert.equal(store.ready, true, label);
		assert.deepEqual(store.get(HOME), empty, label);
		store.update(HOME, open(c));
		assert.deepEqual(store.get(HOME), layout([c]), label);
		assert.equal(backing.read(), stored, label);
		assert.equal(backing.writes.length, 0, label);
	}
});

test("a page this build can't read has no tabs, stays saved as it was, and doesn't cost other pages", () => {
	const valid = layout([a, b], [a.id, b.id], true, 320);
	const frame = { x: 0, y: 8, width: 100, height: 100 };
	const dock: PanelIntent = { id: ["plugin-window", "owner-a", "outline"] };
	const floater: PanelIntent = { id: ["plugin-window", "owner-a", "pop"], frame };
	const panels = Array.from({ length: 64 }, (_, index) => plugin("owner", `panel-${index}`));
	const unreadable: [string, unknown, (readonly string[])?][] = [
		["session ID too long", valid, ["session", "z".repeat(257)]],
		["draft kind", valid, ["draft", "other"]],
		["page kind from a newer build", valid, ["inbox"]],
		["not a layout", "damaged"],
		["invalid width", { ...valid, width: 0 }], ["null width", { ...valid, width: null }],
		["duplicate intent identity", layout([a, a])],
		["unknown active", { ...valid, active: c.id }],
		["active not most recent", { ...valid, active: a.id }],
		["no active", { ...valid, active: null }],
		["missing recent", { ...valid, recent: undefined }],
		["incomplete recent", { ...valid, recent: [b.id] }],
		["duplicate recent", { ...valid, recent: [b.id, b.id] }],
		["foreign recent", { ...valid, recent: [c.id, b.id] }],
		["visible when empty", { ...empty, visible: true }],
		["native on home", layout([native])],
		["plugin carrying native refs", layout([{ ...a, nativeThread: native.nativeThread }])],
		["native lacks refs", layout([{ id: native.id }]), SESSION],
		["invalid owner ID", layout([plugin("Bad Owner", "panel")])],
		["invalid registration ID", layout([plugin("owner", "../route")])],
		["registration ID too long", layout([plugin("owner", "a".repeat(129))])],
		["both docked and floating", { ...layout([dock]), floating: [dock] }],
		["a plugin panel floating", { ...empty, floating: [a] }],
		["Plan floating", { ...empty, floating: [{ id: ["native-plan"] }] }, SESSION],
		["Structure floating", { ...empty, floating: [{ id: ["native-structure"] }] }, SESSION],
		["Structure on home", layout([{ id: ["native-structure"] }])],
		["demo on home", layout([{ id: ["native-demo", "steer_demo"] }])],
		["demo ID", layout([{ id: ["native-demo", "invalid/id"] }]), SESSION],
		["frame size", { ...empty, floating: [{ ...floater, frame: { ...frame, width: 0 } }] }],
		["frame position", { ...empty, floating: [{ ...floater, frame: { ...frame, x: -1_000_001 } }] }],
		["too many intents", { ...layout(panels), floating: [floater] }],
	];
	for (const [label, value, key = HOME] of unreadable) {
		const page = { key, layout: value } as { key: PanelViewKey; layout: PanelLayout };
		const backing = preference(rawViews(page, view(TEACHING, layout([a])))), store = createPanelLayoutStore(backing);
		assert.deepEqual(store.get(page.key), empty, label);
		assert.deepEqual(store.get(TEACHING), layout([a]), label);
		store.update(page.key, old => ({ ...old, visible: false }));
		store.update(TEACHING, open(b));
		const views = JSON.parse(backing.read()!).views;
		assert.deepEqual(views.find((saved: { key: unknown }) => JSON.stringify(saved.key) === JSON.stringify(key)), JSON.parse(JSON.stringify(page)), label);
		assert.deepEqual(createPanelLayoutStore(backing).get(TEACHING), layout([a, b]), label);
	}
	const backing = preference(rawViews(view(HOME, { ...valid, width: 0 }))), store = createPanelLayoutStore(backing);
	store.update(HOME, open(c));
	assert.deepEqual(createPanelLayoutStore(backing).get(HOME), layout([c]), "opening something replaces it");
});

test("what a newer build added is kept when this build saves the same page, and never reaches the panel", () => {
	const newerTab = { id: ["native-newer", "thing_1"], state: { open: true } } as unknown as PanelIntent;
	const frame = { x: 0, y: 8, width: 100, height: 100 };
	const popup: PanelIntent = { id: ["plugin-window", "owner-a", "pop"], frame };
	const thread = { ...native, nativeThread: { ...native.nativeThread!, newer: "thread" } };
	const saved = { ...layout([{ ...a, newer: "tab" } as PanelIntent, newerTab, thread, b], [a.id, b.id, native.id, newerTab.id]),
		floating: [{ ...popup, frame: { ...frame, screen: 2 }, newer: "float" }], split: [[0], [1, 2]] };
	const { storage, document } = browserStorage({ [KEY]: JSON.stringify({ version: 2, newer: "value", views: [{ key: SESSION, newer: "view", layout: saved }] }) });
	const store = rightPanelLayouts(document());
	assert.deepEqual(store.get(SESSION), { ...layout([a, native, b], [a.id, b.id, native.id]), floating: [popup], newerPanels: [0] });
	store.update(SESSION, open(c));
	store.update(SESSION, old => ({ ...old, floating: [{ ...popup, frame: { ...frame, x: 40 } }] }));
	store.prunePlugins((_owner, id) => id !== "notes");
	assert.deepEqual(JSON.parse(storage.getItem(KEY)!), { version: 2, views: [{ key: SESSION, layout: {
		...layout([saved.entries[0]!, newerTab, thread, c], [a.id, native.id, newerTab.id, c.id]),
		floating: [{ ...popup, frame: { ...frame, x: 40, screen: 2 }, newer: "float" }], split: [[0], [1, 2]] }, newer: "view" }], newer: "value" });
	store.forgetPlugin("owner-a");
	store.update(SESSION, () => empty);
	assert.deepEqual(JSON.parse(storage.getItem(KEY)!).views[0].layout,
		{ ...layout([newerTab]), split: [[0], [1, 2]] }, "closing this build's tabs leaves the rest");
});

test("a page keeps what a newer build added after its last known tab is gone, whichever page is saved", () => {
	const page = (value: PanelLayout) => ({ key: HOME, layout: value, newer: { keep: true } });
	const backing = preference(rawViews(page(layout([a])))), store = createPanelLayoutStore(backing);
	store.prunePlugins(() => false);
	assert.deepEqual(JSON.parse(backing.read()!).views, [page(empty)]);
	const next = createPanelLayoutStore(backing);
	next.update(TEACHING, open(b));
	assert.deepEqual(JSON.parse(backing.read()!).views, [page(empty), view(TEACHING, layout([b]))]);
});

test("making room drops the oldest known pages and tabs, never what a newer build saved", () => {
	const newer = { key: ["inbox"], layout: { anything: true } } as unknown as { key: PanelViewKey; layout: PanelLayout };
	const known = Array.from({ length: 255 }, (_, n) => view(["session", `chat_${n}`], layout([a])));
	const backing = preference(rawViews(newer, ...known)), store = createPanelLayoutStore(backing);
	store.update(HOME, open(b));
	const saved = JSON.parse(backing.read()!).views;
	assert.deepEqual(saved, JSON.parse(JSON.stringify([newer, ...known.slice(1), view(HOME, layout([b]))])));

	// With nothing it may drop, it saves nothing.
	const full = rawViews(...known.map(page => ({ ...page, newer: 1 })), newer), crowded = preference(full);
	createPanelLayoutStore(crowded).update(HOME, open(b));
	assert.equal(crowded.read(), full);
	const long = rawViews({ ...newer, layout: "x".repeat(512 * 1024 - 100) as unknown as PanelLayout }), tight = preference(long);
	createPanelLayoutStore(tight).update(HOME, open(b));
	assert.equal(tight.read(), long);
	const tabs = [{ id: ["native-newer", "thing_1"] } as unknown as PanelIntent, ...Array.from({ length: 63 }, (_, n) => plugin("owner", `panel-${n}`))];
	const crammed = rawViews(view(HOME, layout(tabs))), many = preference(crammed);
	createPanelLayoutStore(many).update(HOME, open(b));
	assert.deepEqual(JSON.parse(many.read()!).views, JSON.parse(JSON.stringify([view(HOME, layout([tabs[0]!, ...tabs.slice(2), b]))])));
});

test("a known tab or page that holds something newer is not dropped to make room, but can be closed", () => {
	const marked = { ...a, newer: true } as PanelIntent;
	const others = Array.from({ length: 63 }, (_, n) => plugin("owner", `panel-${n}`));
	const tabs = preference(rawViews(view(HOME, layout([marked, ...others]))));
	createPanelLayoutStore(tabs).update(HOME, open(b));
	const saved = () => JSON.parse(tabs.read()!).views[0].layout;
	assert.deepEqual(saved().entries, JSON.parse(JSON.stringify([marked, ...others.slice(1), b])));
	createPanelLayoutStore(tabs).update(HOME, old => layout(old.entries.slice(1)));
	assert.deepEqual(saved().entries, JSON.parse(JSON.stringify([...others.slice(1), b])));

	const page = view(HOME, layout([marked]));
	const pages = preference(rawViews(page, ...Array.from({ length: 255 }, (_, n) => view(["session", `chat_${n}`], layout([a])))));
	const store = createPanelLayoutStore(pages);
	store.update(PRACTICE, open(b));
	const { views } = JSON.parse(pages.read()!);
	assert.equal(views.length, 256);
	assert.deepEqual(views[0], JSON.parse(JSON.stringify(page)));
	assert.deepEqual(views[1].key, ["session", "chat_1"]);
	store.update(HOME, () => empty);
	assert.equal(JSON.parse(pages.read()!).views.some((saved: { key: unknown[] }) => saved.key[0] === "home"), false);
});

test("a tab of a newer kind stays the one used last only until the learner uses another", () => {
	const newer = { id: ["native-newer", "thing_1"] } as unknown as PanelIntent;
	const after = (saved: readonly PanelIntent[], change: (old: PanelLayout) => PanelLayout) => {
		const backing = preference(rawViews(view(HOME, layout(saved))));
		createPanelLayoutStore(backing).update(HOME, change);
		return JSON.parse(backing.read()!).views[0].layout.recent;
	};
	const wide = (old: PanelLayout) => ({ ...old, width: 400 });
	const close = (intent: PanelIntent) => (old: PanelLayout) => layout(old.entries.filter(entry => entry.id[2] !== intent.id[2]));
	assert.deepEqual(after([a, newer, b], wide), [a.id, newer.id, b.id]);
	assert.deepEqual(after([a, newer, b], open(a)), [newer.id, b.id, a.id]);
	assert.deepEqual(after([a, b, newer], wide), [a.id, b.id, newer.id]);
	assert.deepEqual(after([a, b, newer], close(b)), [a.id, newer.id]);
	assert.deepEqual(after([a, b, newer], open(a)), [b.id, newer.id, a.id]);
	assert.deepEqual(after([a, b, newer], open(c)), [a.id, b.id, newer.id, c.id]);
	const older = { id: ["native-newer", "thing_0"] } as unknown as PanelIntent;
	assert.deepEqual(after([older, a, newer, b], open(a)), [older.id, newer.id, b.id, a.id]);
	assert.deepEqual(after([newer], wide), [newer.id]);
	assert.deepEqual(after([newer], open(a)), [newer.id, a.id]);
});

test("a save sends only the pages used since the last one, so a long visit never outgrows storage", () => {
	const full = layout(Array.from({ length: 64 }, (_, n) => plugin("a".repeat(255), "z".repeat(125) + n)));
	const backing = preference(), store = createPanelLayoutStore(backing);
	for (let n = 0; n < 90; n++) store.update(["session", `chat_${n}`], () => full);
	store.update(HOME, open(a));
	assert.deepEqual(JSON.parse(backing.writes.at(-1)!).views, [{ ...view(HOME, layout([a])), opened: true }]);
	assert.deepEqual(createPanelLayoutStore(backing).get(HOME), layout([a]));
	assert.deepEqual(store.get(["session", "chat_0"]), full, "still applies for this visit");
});

test("pages from failed saves go with the next one", () => {
	const backing = preference(), { write } = backing;
	let full = true;
	const store = createPanelLayoutStore({ ...backing, write(raw) { if (full) throw new Error("full"); write(raw); } });
	store.update(HOME, open(a));
	store.update(TEACHING, open(b));
	store.update(HOME, () => empty);
	full = false;
	store.update(PRACTICE, open(c));
	const saved = createPanelLayoutStore(backing);
	assert.deepEqual([HOME, TEACHING, PRACTICE].map(key => saved.get(key)), [empty, layout([b]), layout([c])]);
});

test("desktop changes to several pages in one turn are all saved, and wait together if that fails", async () => {
	let raw: string | null = null, writes = 0, full = false;
	const uiPreferences = { read: () => raw, async write(key: string, value: string) { writes++; if (full) throw new Error("full"); raw = updatePreference(key, raw, value); } };
	const start = () => rightPanelLayouts({ defaultView: { lh: { uiPreferences } } } as unknown as Document);
	const store = start(), turn = () => new Promise(resolve => setImmediate(resolve));
	store.update(TEACHING, open(c));
	await turn();
	store.update(HOME, open(a));
	store.update(PRACTICE, open(b));
	store.update(TEACHING, () => empty);
	store.update(HOME, open(b));
	await turn();
	assert.equal(writes, 2);
	assert.deepEqual(JSON.parse(raw!).views, JSON.parse(JSON.stringify([view(PRACTICE, layout([b])), view(HOME, layout([a, b]))])));

	full = true;
	store.update(HOME, () => empty);
	store.update(TEACHING, open(a));
	await turn();
	full = false;
	store.update(PRACTICE, open(c));
	await turn();
	const saved = start();
	assert.deepEqual([HOME, TEACHING, PRACTICE].map(key => saved.get(key)), [empty, layout([a]), layout([b, c])]);
});

test("one turn's changes are all sent, in parts when they are too big for one save", async () => {
	let raw: string | null = rawViews(view(HOME, layout([a])), view(TEACHING, layout([b])));
	const sent: number[] = [];
	const uiPreferences = { read: () => raw, async write(key: string, value: string) { sent.push(JSON.parse(value).views.length); raw = updatePreference(key, raw, value); } };
	const store = rightPanelLayouts({ defaultView: { lh: { uiPreferences } } } as unknown as Document);
	const huge = layout(Array.from({ length: 720 }, (_, n) => plugin("a".repeat(255), "z".repeat(124) + n)));
	store.update(HOME, () => empty);
	store.update(PRACTICE, () => huge);
	store.update(SESSION, () => huge);
	store.update(TEACHING, () => empty);
	await new Promise(resolve => setImmediate(resolve));
	assert.deepEqual(sent, [1, 1, 1, 1]);
	assert.deepEqual(JSON.parse(raw!).views.map((page: { key: unknown; layout: PanelLayout }) => [page.key, page.layout.entries.length]), [[PRACTICE, 64], [SESSION, 64]]);
});

test("only opening something replaces a page that has become unreadable", () => {
	const unreadable = { key: HOME, layout: { ...layout([a, b]), active: { newer: true } } };
	const changes: ((store: ReturnType<typeof rightPanelLayouts>) => void)[] = [
		store => store.prunePlugins(() => false),
		store => store.prunePlugins((_, panel) => panel === "notes"),
		store => store.update(HOME, () => empty),
		store => store.update(HOME, old => ({ ...old, visible: false, width: 300 })),
		store => store.update(HOME, open(a)),
	];
	for (const change of changes) {
		const { storage, document } = browserStorage({ [KEY]: rawViews(view(HOME, layout([a, b]))) });
		const store = rightPanelLayouts(document()), home = () => JSON.parse(storage.getItem(KEY)!).views.find((page: { key: unknown[] }) => page.key[0] === "home");
		storage.setItem(KEY, JSON.stringify({ version: 2, views: [unreadable] }));
		change(store);
		store.update(PRACTICE, open(c));
		assert.deepEqual(home(), unreadable);
		store.update(HOME, open(c));
		assert.deepEqual(home().layout, JSON.parse(JSON.stringify(store.get(HOME))));
	}
});

test("looking at a page counts as using it but never saves an old copy over it", () => {
	const { storage, document } = browserStorage({ [KEY]: rawViews(view(HOME, layout([a, b])), view(TEACHING, layout([a]))) });
	const stale = rightPanelLayouts(document());
	rightPanelLayouts(document()).update(HOME, () => layout([b]));
	stale.get(TEACHING);
	stale.get(HOME);
	stale.update(PRACTICE, open(c));
	const views = () => JSON.parse(storage.getItem(KEY)!).views;
	assert.deepEqual(views(), JSON.parse(JSON.stringify([view(TEACHING, layout([a])), view(HOME, layout([b])), view(PRACTICE, layout([c]))])));
	rightPanelLayouts(document()).update(HOME, () => empty);
	stale.get(HOME);
	stale.update(PRACTICE, open(a));
	assert.deepEqual(views().map((saved: { key: unknown }) => saved.key), [TEACHING, PRACTICE], "nor brings a closed one back");
});

test("a page there is no room for doesn't stop the others being saved", () => {
	const crowded = view(HOME, layout(Array.from({ length: 64 }, (_, n) => ({ ...plugin("owner", `panel-${n}`), newer: true }) as PanelIntent)));
	const backing = preference(rawViews(crowded)), store = createPanelLayoutStore(backing);
	store.update(HOME, open(a));
	assert.equal(backing.read(), rawViews(crowded));
	store.update(PRACTICE, open(b));
	assert.deepEqual(JSON.parse(backing.read()!).views, JSON.parse(JSON.stringify([crowded, view(PRACTICE, layout([b]))])));
});

test("a newer version another tab saved in the meantime is left alone", () => {
	const { storage, document } = browserStorage({ [KEY]: rawViews(view(HOME, layout([a]))) });
	const store = rightPanelLayouts(document());
	const newer = JSON.stringify({ version: 3, views: [{ newer: true }] });
	storage.setItem(KEY, newer);
	store.update(HOME, open(b));
	assert.equal(storage.getItem(KEY), newer);
	assert.deepEqual(store.get(HOME), layout([a, b]), "still applies for this visit");
});

test("mixed layout uses v2; panel-only layouts keep the exact historical wire bytes", () => {
	const historical = '{"version":1,"views":[{"key":["session","chat_one"],"layout":{"entries":[{"id":["plugin","owner-a","outline"]},{"id":["native-side-question"],"nativeThread":{"threadId":"side_msg.1","segmentId":"msg.1"}}],"active":["plugin","owner-a","outline"],"recent":[["native-side-question"],["plugin","owner-a","outline"]],"visible":false,"width":410}}]}';
	assert.equal(writeViews(readViews(historical)!), historical);
	const both: PanelIntent = { id: ["plugin-window", "owner-a", "outline"], frame: { x: 8, y: 25.5, width: 410, height: 280 } };
	const plan: PanelIntent = { id: ["native-plan"] };
	const mixed = { ...layout([a, both, plan], [plan.id, a.id, both.id], false, 410), floating: [{ ...native, frame: both.frame }] };
	const back = preference(historical), store = createPanelLayoutStore(back);
	store.update(SESSION, () => mixed);
	const raw = back.read()!;
	assert.equal(JSON.parse(raw).version, 2);
	assert.equal(writeViews(readViews(raw)!), raw);
	assert.deepEqual(createPanelLayoutStore(back).get(SESSION), mixed);
	store.prunePageWindows(() => false);
	assert.deepEqual(store.get(SESSION).entries, [a, plan], "same local ID in panel and window namespaces is independent");
	store.update(SESSION, () => layout([a, native], [native.id, a.id], false, 410));
	assert.equal(back.read(), historical);
});

test("native demo layout is v2 and stores only an exact steer ID", () => {
	const demo: PanelIntent = { id: ["native-demo", "steer_demo:1"] };
	const back = preference(), store = createPanelLayoutStore(back);
	store.update(SESSION, open(demo));
	assert.deepEqual(JSON.parse(back.read()!), { version: 2, views: [view(SESSION, layout([demo]))] });
	assert.equal(writeViews(readViews(back.read())!), back.read());
	assert.deepEqual(createPanelLayoutStore(back).get(SESSION), layout([demo]));
});

test("Structure layout restores only tab placement for the exact session", () => {
	const structure: PanelIntent = { id: ["native-structure"] };
	const plan: PanelIntent = { id: ["native-plan"] };
	const backing = preference();
	const store = createPanelLayoutStore(backing);
	const hidden = layout([structure, plan], [plan.id, structure.id], false, 375);
	store.update(SESSION, () => hidden);
	const raw = backing.read()!;
	assert.equal(JSON.parse(raw).version, 2);
	assert.equal(writeViews(readViews(raw)!), raw);
	assert.deepEqual(createPanelLayoutStore(backing).get(SESSION), hidden);
	assert.deepEqual(createPanelLayoutStore(backing).get(["session", "chat_other"]), empty);
});

test("floating windows count towards the tab limit", () => {
	const floater: PanelIntent = { id: ["plugin-window", "owner-a", "pop"], frame: { x: 0, y: 8, width: 100, height: 100 } };
	const panels = Array.from({ length: 64 }, (_, n) => plugin("owner", `panel-${n}`));
	const backing = preference();
	const store = createPanelLayoutStore(backing);
	store.update(SESSION, () => ({ ...layout(panels), floating: [floater] }));
	const saved = createPanelLayoutStore(backing).get(SESSION);
	assert.deepEqual(saved.entries, panels.slice(1));
	assert.deepEqual(saved.floating, [floater]);
});

test("denied storage is an in-memory preference, including read-only width fallback", async () => {
	const denied = { get localStorage() { throw new Error("denied"); } };
	const store = rightPanelLayouts({ defaultView: denied } as unknown as Document);
	assert.equal(store.ready, true);
	assert.equal(store.legacyWidth, undefined);
	assert.deepEqual(store.get(HOME), empty);
	store.update(HOME, open(a));
	assert.deepEqual(store.get(HOME), layout([a]));
	for (const value of ["NaN", "0", "-12", "Infinity", "", "not numeric"]) {
		const browser = browserStorage({ [LEGACY_WIDTH]: value });
		assert.equal(rightPanelLayouts(browser.document()).legacyWidth, undefined);
		assert.deepEqual(browser.writes, []);
	}
	for (const write of [() => { throw new Error("quota"); }, () => Promise.reject(new Error("quota"))]) {
		const fallback = createPanelLayoutStore({ read: () => rawViews(view(HOME, layout([a]))), write });
		fallback.update(HOME, open(b));
		await flush();
		fallback.update(HOME, open(c));
		assert.deepEqual(fallback.get(HOME), layout([a, b, c]));
	}
});

test("async startup replays changes and purges against stored layout in order; unrelated views survive", async () => {
	let resolve!: (raw: string) => void;
	const writes: string[] = [];
	const store = createPanelLayoutStore({ read: () => new Promise<string>(done => { resolve = done; }), write: raw => { writes.push(raw); } });
	assert.equal(store.ready, false);
	const published: boolean[] = [];
	store.subscribe(() => { published.push(store.ready); });
	store.update(HOME, open(b));
	let widthCalls = 0;
	store.update(TEACHING, old => { widthCalls++; return { ...old, width: (old.width ?? 200) + 10 }; });
	store.forgetPlugin("owner-b"); // No effect yet, but must also purge views loaded later.
	store.prunePlugins((owner, id) => owner !== "old" || id !== "removed");
	store.update(HOME, old => ({ ...old, visible: false }));
	assert.deepEqual(store.get(HOME), layout([b], [b.id], false));
	assert.equal(store.get(TEACHING).width, 210);
	assert.deepEqual(writes, [], "no provisional snapshot overwrites disk before the read completes");
	resolve(rawViews(
		view(HOME, layout([a, c])),
		view(TEACHING, { ...empty, width: 450 }),
		view(PRACTICE, layout([a], [a.id], false)),
		view(SESSION, layout([native, c, plugin("old", "removed")])),
	));
	await flush();
	assert.equal(store.ready, true);
	assert.deepEqual(store.get(HOME), layout([a, b], [a.id, b.id], false));
	assert.deepEqual(store.get(TEACHING), { ...empty, width: 460 });
	assert.deepEqual(store.get(PRACTICE), layout([a], [a.id], false));
	assert.deepEqual(store.get(SESSION), layout([native]));
	assert.equal(widthCalls, 2, "one provisional mutation and one startup replay");
	assert.deepEqual(published, [false, false, false, true]);
	assert.equal(writes.length, 1);
	assert.deepEqual(createPanelLayoutStore(preference(writes[0])).get(HOME), store.get(HOME));
});

test("failed or future async startup preserves in-memory changes without writing", async () => {
	for (const reject of [true, false]) {
		let finish!: () => void;
		let writes = 0;
		const store = createPanelLayoutStore({
			read: () => new Promise<string>((resolve, fail) => { finish = () => reject ? fail(new Error("denied")) : resolve('{"version":3,"views":[]}'); }),
			write: () => { writes++; },
		});
		store.update(HOME, open(a));
		finish();
		await flush();
		assert.equal(store.ready, true);
		assert.deepEqual(store.get(HOME), layout([a]));
		store.update(HOME, open(b));
		assert.deepEqual(store.get(HOME), layout([a, b]));
		assert.equal(writes, 0);
	}
});

test("desktop snapshot is ready before the first action and later commits do not wait for earlier acks", async () => {
	const inFlight: (() => void)[] = [], written: string[] = [];
	const document = { defaultView: { lh: { uiPreferences: {
		read: (key: string) => { assert.equal(key, KEY); return rawViews(view(HOME, layout([a]))); },
		write: (key: string, raw: string) => {
			assert.equal(key, KEY);
			written.push(raw);
			return new Promise<void>(done => { inFlight.push(done); });
		},
	} } } } as unknown as Document;
	const store = rightPanelLayouts(document);
	assert.equal(store.ready, true);
	assert.deepEqual(store.get(HOME), layout([a]));
	assert.equal(written.length, 0);
	store.update(HOME, open(b));
	store.update(HOME, open(c));
	await flush();
	assert.equal(inFlight.length, 1, "same-turn changes share one commit");
	assert.deepEqual(createPanelLayoutStore(preference(written[0])).get(HOME), layout([a, b, c]));
	store.forgetPlugin("owner-a");
	await flush();
	assert.equal(inFlight.length, 2, "later commit sent even though earlier ack is outstanding");
	assert.equal(written.length, 2);
	assert.deepEqual(createPanelLayoutStore(preference(written[1])).get(HOME), layout([c]));
	for (const ack of inFlight) ack();
});

test("a transient desktop commit failure does not block the next distinct commit", async () => {
	const writes: string[] = [];
	const document = { defaultView: { lh: { uiPreferences: {
		read: () => rawViews(view(HOME, layout([a]))),
		write: async (_key: string, raw: string) => {
			writes.push(raw);
			if (writes.length === 1) throw Error("transient disk error");
		},
	} } } } as unknown as Document;
	const store = rightPanelLayouts(document);
	store.update(HOME, open(b));
	await flush(); await flush();
	assert.equal(writes.length, 1, "no timer or immediate retry");
	assert.deepEqual(store.get(HOME), layout([a, b]));
	store.update(HOME, open(c));
	await flush();
	assert.equal(writes.length, 2);
	assert.deepEqual(createPanelLayoutStore(preference(writes[1])).get(HOME), layout([a, b, c]));
});

test("capacity evicts least-recently-used views, bounds intents by MRU and preserves tab order and active", () => {
	const backing = preference();
	const store = createPanelLayoutStore(backing);
	const key = (index: number): PanelViewKey => ["session", `chat_${index}`];
	for (let i = 0; i < 256; i++) store.update(key(i), open(a));
	store.get(key(0));
	const writes = backing.writes.length;
	store.update(key(256), open(b));
	assert.deepEqual(createPanelLayoutStore(backing).get(key(1)), empty);
	assert.deepEqual(createPanelLayoutStore(backing).get(key(0)), layout([a]));
	assert.equal(backing.writes.length, writes + 1);
	const entries = Array.from({ length: 65 }, (_, i) => plugin("owner", `panel-${i}`));
	const last = entries[0]!, recent = [...entries.slice(1).map(entry => entry.id), last.id];
	store.update(key(256), () => layout(entries, recent));
	assert.deepEqual(createPanelLayoutStore(backing).get(key(256)), layout(entries.filter((_, i) => i !== 1), recent.slice(1)));
	assert.deepEqual(store.get(key(256)), layout(entries, recent), "open tabs stay until the page closes");
});

test("JSON byte cap drops the oldest saved pages", () => {
	const backing = preference(), store = createPanelLayoutStore(backing);
	const entries = Array.from({ length: 64 }, (_, i) => plugin("a".repeat(255), "z".repeat(125) + i));
	const initial = layout(entries);
	const key = (i: number): PanelViewKey => ["session", `chat_long_${i}`];
	for (let i = 0; i < 20; i++) store.update(key(i), () => initial);
	assert(Buffer.byteLength(backing.read()!) <= 512 * 1024);
	const restored = createPanelLayoutStore(backing);
	assert.deepEqual(restored.get(key(0)), empty);
	assert.deepEqual(restored.get(key(19)), initial);
});

test("invalid mutations do not corrupt valid stored layout", () => {
	const backing = preference(), store = createPanelLayoutStore(backing);
	store.update(HOME, open(a));
	const snapshot = store.get(HOME);
	store.update(HOME, () => layout([native]));
	store.update(HOME, old => ({ ...old, active: ["plugin", "absent", "panel"] as PanelIdentity }));
	assert.equal(store.get(HOME), snapshot);
	assert.equal(backing.writes.length, 1);
});

test("a tab an older build floated keeps its page readable, and only storage may hold its old panel", () => {
	const floater = { id: ["plugin-window", "owner-a", "pop"], frame: { x: 1, y: 1, width: 400, height: 300 } } as const;
	const stored = (panel: unknown) => JSON.stringify({ version: 2, views: [{ key: HOME, layout: { ...layout([a]), floating: [{ ...floater, panel }] } }] });
	for (const panel of [1, "newer"]) {
		assert.deepEqual(createPanelLayoutStore(preference(stored(panel))).get(HOME), { ...layout([a]), floating: [floater] });
		const backing = preference(stored(panel));
		createPanelLayoutStore(backing).update(HOME, open(b));
		assert.deepEqual(JSON.parse(backing.read()!).views[0].layout, { ...layout([a, b]), floating: [floater] }, "and saving drops it");
	}
	const store = createPanelLayoutStore(preference());
	store.update(HOME, () => ({ ...layout([a]), floating: [{ ...floater, panel: 1 }] }));
	assert.deepEqual(store.get(HOME), empty, "the app never has one");
	assert.throws(() => updatePreference(KEY, null, stored(1)), "nor sends one");
});

test("what a newer build stored about panel 0 is kept while it has tabs, also when it is the only panel", () => {
	const pinned = { id: 0, future: { mode: "pinned" } }, inSecond = { ...b, panel: 1 };
	const saved = (value: object) => JSON.stringify({ version: 1, views: [{ key: HOME, layout: value }] });
	const panels = (raw: string | null) => JSON.parse(raw!).views[0].layout.panels;
	const one = preference(saved({ ...layout([a]), panels: [pinned] }));
	createPanelLayoutStore(one).update(HOME, old => ({ ...open(b)(old), panels: undefined }));
	assert.deepEqual(panels(one.read()), [pinned]);
	const split = preference(saved({ ...layout([a, inSecond]), panels: [pinned, { id: 1 }] }));
	createPanelLayoutStore(split).update(HOME, () => layout([a, b]));
	assert.deepEqual(panels(split.read()), [pinned], "joined");
	const plain = preference(saved({ ...layout([a, inSecond]), panels: [{ id: 0 }, { id: 1 }] }));
	createPanelLayoutStore(plain).update(HOME, () => layout([a, b]));
	assert.equal(panels(plain.read()), undefined, "and otherwise one panel is stored as before");
});
