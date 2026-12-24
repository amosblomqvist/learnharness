import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_STRUCTURE_FILTERS as defaults, rememberStructureFilters, structureFiltersFor } from "../components/session-structure-filters";
import { MAX_BYTES, MAX_SESSIONS, readStructureFilters, STRUCTURE_FILTERS_KEY as key, writeStructureFilters } from "../electron/structure-filters-codec.cjs";

const demos = { ...defaults, demos: true };
const prose = { ...defaults, prose: true };
/** A browser window: its own document, possibly sharing another's storage. */
function browser(storage = new Map<string, string>(), override: Partial<Pick<Storage, "getItem" | "setItem">> = {}) {
	const localStorage = { getItem: (name: string) => storage.get(name) ?? null, setItem: (name: string, value: string) => { storage.set(name, value); }, ...override };
	return { storage, document: { defaultView: { localStorage } } as unknown as Document };
}
const saved = (storage: Map<string, string>) => Object.fromEntries(readStructureFilters(storage.get(key) ?? null)!);

test("an untouched session follows the defaults and saves nothing", () => {
	const { document, storage } = browser();
	assert.deepEqual(structureFiltersFor(document, "a"), defaults);
	assert.equal(storage.size, 0);
});

test("two windows on different sessions keep each other's choices", () => {
	const first = browser(), second = browser(first.storage);
	structureFiltersFor(first.document, "a");
	structureFiltersFor(second.document, "b");
	rememberStructureFilters(first.document, "a", demos);
	rememberStructureFilters(second.document, "b", prose);
	rememberStructureFilters(first.document, "a", { ...demos, headings: false });
	assert.deepEqual(saved(first.storage), { a: { ...demos, headings: false }, b: prose });
	assert.deepEqual(structureFiltersFor(first.document, "b"), prose, "a saved choice is read fresh, not cached");
});

test("an unknown filter name is ignored, kept for the build that knows it, and doesn't cost the known ones", () => {
	const { document, storage } = browser();
	storage.set(key, JSON.stringify({ version: 1, sessions: [["a", { demos: true, diagrams: false }]] }));
	assert.deepEqual(structureFiltersFor(document, "a"), demos, "names missing from the value use their defaults");
	rememberStructureFilters(document, "a", prose);
	assert.deepEqual(saved(storage).a, { ...prose, diagrams: false });
});

test("a damaged or newer value gives defaults, stays untouched, and choices still work for the visit", () => {
	for (const value of ["{", "null", '{"version":2,"sessions":[]}', '{"version":1,"sessions":[["a",{"demos":"yes"}]]}',
		'{"version":1,"sessions":[["a",{"__proto__":true}]]}', " ".repeat(MAX_BYTES + 1)]) {
		const { document, storage } = browser(new Map([[key, value], ["lh:right-panel-layout", "layout"]]));
		assert.deepEqual(structureFiltersFor(document, "a"), defaults, value.slice(0, 80));
		rememberStructureFilters(document, "a", demos);
		assert.deepEqual(structureFiltersFor(document, "a"), demos);
		assert.equal(storage.get(key), value);
		assert.equal(storage.get("lh:right-panel-layout"), "layout");
	}
});

test("full, denied or missing storage still applies choices for the visit", () => {
	const fail = () => { throw new Error("QuotaExceededError"); };
	for (const { document } of [
		browser(new Map(), { setItem: fail }),
		browser(new Map(), { getItem: fail, setItem: fail }),
		{ document: { defaultView: {} } as unknown as Document },
		{ document: { defaultView: { get localStorage(): Storage { throw new Error("SecurityError"); } } } as unknown as Document },
	]) {
		assert.deepEqual(structureFiltersFor(document, "a"), defaults);
		rememberStructureFilters(document, "a", demos);
		assert.deepEqual(structureFiltersFor(document, "a"), demos);
		assert.deepEqual(structureFiltersFor(document, "b"), defaults);
	}
});

/** Storage whose writes can be made to fail. */
function flaky(storage = new Map<string, string>()) {
	const state = { failing: false };
	return { state, ...browser(storage, { setItem(name, value) {
		if (state.failing) throw new Error("QuotaExceededError");
		storage.set(name, value);
	} }) };
}

test("a choice whose write failed goes out with the next save", () => {
	const { document, storage, state } = flaky();
	state.failing = true;
	rememberStructureFilters(document, "a", demos);
	assert.equal(storage.size, 0);
	state.failing = false;
	rememberStructureFilters(document, "b", prose);
	assert.deepEqual(saved(storage), { a: demos, b: prose });
	const reloaded = browser(storage);
	assert.deepEqual(structureFiltersFor(reloaded.document, "a"), demos);
	assert.deepEqual(structureFiltersFor(reloaded.document, "b"), prose);
	// Once confirmed it isn't held, so it can't undo a later change elsewhere.
	rememberStructureFilters(reloaded.document, "a", prose);
	rememberStructureFilters(document, "b", demos);
	assert.deepEqual(saved(storage), { a: prose, b: demos });
});

test("a held choice gives way to a newer save of its session from another window", () => {
	for (const start of [undefined, { ...defaults, headings: false }]) {
		const first = flaky(), second = browser(first.storage);
		if (start) rememberStructureFilters(second.document, "a", start);
		first.state.failing = true;
		rememberStructureFilters(first.document, "a", demos);
		assert.deepEqual(structureFiltersFor(first.document, "a"), demos);
		rememberStructureFilters(second.document, "a", prose);
		first.state.failing = false;
		rememberStructureFilters(first.document, "b", demos);
		assert.deepEqual(saved(first.storage), { a: prose, b: demos }, "the retry doesn't overwrite it");
		assert.deepEqual(structureFiltersFor(first.document, "a"), prose);
	}
	const first = flaky(), second = browser(first.storage);
	first.state.failing = true;
	rememberStructureFilters(first.document, "a", demos);
	rememberStructureFilters(second.document, "a", prose);
	assert.deepEqual(structureFiltersFor(first.document, "a"), prose, "nor hide it before any retry");
});

test("a rejected desktop write is retried with the next save", async () => {
	let raw: string | null = null, rejecting = true;
	const document = { defaultView: { lh: { uiPreferences: {
		read: () => raw,
		write: async (_name: string, value: string) => {
			if (rejecting) throw new Error("disk full");
			raw = value;
		},
	} } } } as unknown as Document;
	const tick = () => new Promise(resolve => setImmediate(resolve));
	rememberStructureFilters(document, "a", demos);
	await tick();
	assert.equal(raw, null);
	assert.deepEqual(structureFiltersFor(document, "a"), demos);
	rejecting = false;
	rememberStructureFilters(document, "b", prose);
	await tick();
	assert.deepEqual(Object.fromEntries(readStructureFilters(raw)!), { a: demos, b: prose });
});

test("the saved value is bounded, dropping the least recently changed sessions", () => {
	const sessions = new Map(Array.from({ length: MAX_SESSIONS + 2 }, (_, index) => [`chat_${index}`, { ...defaults }]));
	const kept = readStructureFilters(writeStructureFilters(sessions))!;
	assert.equal(kept.size, MAX_SESSIONS);
	assert.equal(kept.has("chat_1"), false);
	assert.equal(kept.has(`chat_${MAX_SESSIONS + 1}`), true);
	const long = new Map(Array.from({ length: MAX_SESSIONS }, (_, index) => [`${index}`.padStart(256, "x"), { ...defaults }]));
	const raw = writeStructureFilters(long);
	assert.ok(raw.length <= MAX_BYTES);
	assert.equal(readStructureFilters(raw)!.has("1023".padStart(256, "x")), true);
	const { document, storage } = browser();
	storage.set(key, writeStructureFilters(sessions));
	rememberStructureFilters(document, "chat_2", demos);
	rememberStructureFilters(document, "new", prose);
	assert.equal(readStructureFilters(storage.get(key)!)!.has("chat_2"), true, "changing a session protects it from eviction");
});
