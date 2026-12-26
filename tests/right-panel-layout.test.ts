import assert from "node:assert/strict";
import { test } from "node:test";
import { createPanelLayoutStore, rightPanelLayouts, panelIdentityKey, type PanelIdentity, type PanelIntent, type PanelLayout, type PanelViewKey } from "../components/right-panel-layout.ts";
import { readViews, writeViews } from "../electron/right-panel-layout-codec.cjs";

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
	return { read: () => raw, write(value: string) { writes.push(value); raw = value; }, writes };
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

test("only well-formed, bounded, layout-only preferences load; invalid or future formats are never clobbered", () => {
	const valid = layout([a, b], [a.id, b.id], true, 320);
	const bad = (value: unknown) => JSON.stringify({ version: 1, views: [{ key: HOME, layout: value }] });
	const raw = rawViews(view(HOME, valid));
	const invalid: [string, string][] = [
		["garbage", "{"], ["wrong version", raw.replace('"version":1', '"version":3')],
		["unknown envelope data", raw.replace('"views":', '"content":"draft text","views":')],
		["duplicate view keys", rawViews(view(HOME, valid), view(HOME, layout([c])))],
		["unknown view", raw.replace('["home"]', '["inbox"]')],
		["draft kind", raw.replace('["home"]', '["draft","other"]')],
		["session ID too long", raw.replace('["home"]', JSON.stringify(["session", "z".repeat(257)]))],
		["additional view-key component", raw.replace('["home"]', '["home","extra"]')],
		["invalid width", bad({ ...valid, width: 0 })], ["null width", bad({ ...valid, width: null })],
		["nonfinite width", raw.replace('"width":320', '"width":1e400')],
		["unexpected layout fields", bad({ ...valid, title: "draft text" })],
		["unexpected intent fields", bad({ ...valid, entries: [{ ...a, draft: "text" }, b] })],
		["duplicate intent identity", bad(layout([a, a]))],
		["unknown active", bad({ ...valid, active: c.id })],
		["active not most recent", bad({ ...valid, active: a.id })],
		["no active", bad({ ...valid, active: null })],
		["missing recent", bad({ ...valid, recent: undefined })],
		["incomplete recent", bad({ ...valid, recent: [b.id] })],
		["duplicate recent", bad({ ...valid, recent: [b.id, b.id] })],
		["foreign recent", bad({ ...valid, recent: [c.id, b.id] })],
		["visible when empty", bad({ ...empty, visible: true })],
		["empty with active", bad({ ...empty, active: a.id })],
		["native on home", bad(layout([native]))],
		["plugin carrying native refs", bad(layout([{ ...a, nativeThread: native.nativeThread }]))],
		["native lacks refs", rawViews(view(SESSION, layout([{ id: native.id }])))],
		["native extra data", JSON.stringify({ version: 1, views: [{ key: SESSION, layout: { ...layout([native]), entries: [{ ...native, nativeThread: { ...native.nativeThread, passage: "draft" } }] } }] })],
		["native thread ID too long", rawViews(view(SESSION, layout([{ ...native, nativeThread: { threadId: "a".repeat(257), segmentId: "msg" } }])))],
		["invalid owner ID", bad(layout([plugin("Bad Owner", "panel")]))],
		["owner ID too long", bad(layout([plugin("a".repeat(256), "panel")]))],
		["invalid registration ID", bad(layout([plugin("owner", "../route")]))],
		["registration ID too long", bad(layout([plugin("owner", "a".repeat(129))]))],
		["too many views", rawViews(...Array.from({ length: 257 }, (_, index) => view(["session", `chat_${index}`], layout([a]))))],
		["too many intents", bad(layout(Array.from({ length: 65 }, (_, index) => plugin("owner", `panel-${index}`))))],
		["oversized JSON", " ".repeat(512 * 1024) + raw],
		["wrong UTF-8 byte size", JSON.stringify({ version: 1, views: [], extra: "π".repeat(300_000) })],
	];
	for (const [label, stored] of invalid) {
		const backing = preference(stored), store = createPanelLayoutStore(backing);
		assert.equal(store.ready, true, label);
		assert.deepEqual(store.get(HOME), empty, label);
		assert.deepEqual(store.get(SESSION), empty, label);
		store.update(HOME, open(c));
		assert.deepEqual(store.get(HOME), layout([c]), label);
		assert.equal(backing.read(), stored, label);
		assert.equal(backing.writes.length, 0, label);
	}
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

test("native demo layout is v2, session-only and stores only an exact steer ID", () => {
	const demo: PanelIntent = { id: ["native-demo", "steer_demo:1"] };
	const encoded = (key: PanelViewKey, value: PanelLayout, version = 2) => JSON.stringify({ version, views: [view(key, value)] });
	const back = preference(), store = createPanelLayoutStore(back);
	store.update(SESSION, open(demo));
	assert.deepEqual(JSON.parse(back.read()!), JSON.parse(encoded(SESSION, layout([demo]))));
	assert.equal(writeViews(readViews(back.read())!), back.read());
	assert.deepEqual(createPanelLayoutStore(back).get(SESSION), layout([demo]));
	for (const raw of [
		encoded(SESSION, layout([demo]), 1),
		encoded(HOME, layout([demo])),
		encoded(SESSION, layout([{ id: ["native-demo", ""] }])),
		encoded(SESSION, layout([{ id: ["native-demo", "invalid/id"] }])),
		encoded(SESSION, layout([{ id: ["native-demo", "a".repeat(257)] }])),
		encoded(SESSION, layout([{ ...demo, nativeThread: native.nativeThread }])),
		encoded(SESSION, { ...empty, floating: [demo] }),
	]) assert.equal(readViews(raw), undefined, raw.slice(0, 100));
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
	const encoded = (key: PanelViewKey, value: PanelLayout) => JSON.stringify({ version: 2, views: [view(key, value)] });
	assert.equal(readViews(encoded(HOME, layout([structure]))), undefined);
	assert.equal(readViews(encoded(SESSION, { ...empty, floating: [structure] })), undefined);
	assert.equal(readViews(encoded(SESSION, layout([{ ...structure, nativeThread: native.nativeThread }]))), undefined);
});

test("v2 rejects conflicting placement, non-layout fields and combined intent overflow", () => {
	const dock: PanelIntent = { id: ["plugin-window", "owner-a", "outline"] };
	const floater: PanelIntent = { id: ["plugin-window", "owner-a", "pop"], frame: { x: 0, y: 8, width: 100, height: 100 } };
	const encoded = (data: unknown, version = 2) => JSON.stringify({ version, views: [{ key: SESSION, layout: data }] });
	const panels = Array.from({ length: 64 }, (_, n) => plugin("owner", `panel-${n}`));
	for (const raw of [
		encoded({ ...layout([dock]), floating: [dock] }),
		encoded({ ...layout([native]), floating: [native] }),
		encoded({ ...empty, floating: [floater, floater] }),
		encoded({ ...empty, floating: [a] }),
		encoded({ ...empty, floating: [{ id: ["native-plan"] }] }),
		encoded({ ...empty, floating: [{ ...floater, frame: { ...floater.frame, width: 0 } }] }),
		encoded({ ...empty, floating: [{ ...floater, frame: { ...floater.frame, x: -1_000_001 } }] }),
		encoded({ ...empty, floating: [{ ...floater, frame: { ...floater.frame, content: "never saved" } }] }),
		encoded({ ...empty, floating: [floater] }, 1),
		encoded(layout([dock]), 1),
		encoded({ ...layout(panels), floating: [floater] }),
		encoded({ ...layout([dock]), floating: [floater] }).padEnd(512 * 1024 + 1),
	]) assert.equal(readViews(raw), undefined, raw.slice(0, 100));
	const backing = preference();
	const store = createPanelLayoutStore(backing);
	store.update(SESSION, () => ({ ...layout(panels), floating: [floater] }));
	assert.equal(store.get(SESSION).entries.length, 63);
	assert.deepEqual(store.get(SESSION).floating, [floater]);
	assert(readViews(backing.read()));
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
	assert.deepEqual(store.get(key(1)), empty);
	assert.deepEqual(store.get(key(0)), layout([a]));
	assert.deepEqual(createPanelLayoutStore(backing).get(key(1)), empty);
	assert.equal(backing.writes.length, writes + 1);
	const entries = Array.from({ length: 65 }, (_, i) => plugin("owner", `panel-${i}`));
	const last = entries[0]!, recent = [...entries.slice(1).map(entry => entry.id), last.id];
	store.update(key(256), () => layout(entries, recent));
	assert.deepEqual(store.get(key(256)), layout(entries.filter((_, i) => i !== 1), recent.slice(1)));
	assert.deepEqual(createPanelLayoutStore(backing).get(key(256)), store.get(key(256)));
});

test("JSON byte cap limits both saved and in-memory view layouts", () => {
	const backing = preference(), store = createPanelLayoutStore(backing);
	const entries = Array.from({ length: 64 }, (_, i) => plugin("a".repeat(255), "z".repeat(125) + i));
	const initial = layout(entries);
	const key = (i: number): PanelViewKey => ["session", `chat_long_${i}`];
	for (let i = 0; i < 20; i++) store.update(key(i), () => initial);
	assert(backing.writes.every(raw => Buffer.byteLength(raw) <= 512 * 1024));
	assert.deepEqual(store.get(key(0)), empty);
	assert.deepEqual(store.get(key(19)), initial);
	const restored = createPanelLayoutStore(backing);
	assert.deepEqual(restored.get(key(0)), empty);
	assert.deepEqual(restored.get(key(19)), initial);
});

test("invalid mutations do not introduce extra fields or corrupt valid stored layout", () => {
	const backing = preference(), store = createPanelLayoutStore(backing);
	store.update(HOME, open(a));
	const snapshot = store.get(HOME);
	store.update(HOME, old => ({ ...old, draft: "private text" }));
	store.update(HOME, () => layout([native]));
	store.update(HOME, old => ({ ...old, active: ["plugin", "absent", "panel"] as PanelIdentity }));
	assert.equal(store.get(HOME), snapshot);
	assert.equal(backing.writes.length, 1);
});
