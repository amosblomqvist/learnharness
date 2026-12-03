/**
 * The model menu's shortlist store (components/model-shortlist.ts): the
 * ticked models live in the settings record's modelShortlist section, read
 * once and written whole after every tick. Transport only — the menu's own
 * behavior is covered in dictation-picker.test.tsx.
 */

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { createModelShortlistStore } from "../components/model-shortlist.ts";

type Model = { provider: string; id: string };

/** A settings server holding one record; PUTs can be held open or failed. */
function server(models: Model[] = []) {
	const state = {
		record: { version: 1, general: { autoUpdate: false }, modelShortlist: { models } } as Record<string, unknown>,
		puts: [] as Model[][], failRead: false, failWrite: false,
		hold: undefined as Promise<void> | undefined,
	};
	const request = (async (url: string, init?: RequestInit) => {
		if (url === "/api/settings") return state.failRead ? Response.json({}, { status: 500 }) : Response.json({ settings: state.record });
		assert.equal(url, "/api/settings/modelShortlist");
		assert.equal(init?.method, "PUT");
		const body = JSON.parse(init!.body as string) as { models: Model[] };
		state.puts.push(body.models);
		await state.hold;
		if (state.failWrite) return Response.json({}, { status: 500 });
		state.record = { ...state.record, modelShortlist: body };
		return Response.json({ settings: state.record });
	}) as unknown as typeof fetch;
	return { state, request };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const a = { provider: "p1", id: "a" };
const b = { provider: "p2", id: "b:free" };

let warnings: unknown[][] = [];
const warn = console.warn;
beforeEach(() => { warnings = []; console.warn = (...args: unknown[]) => { warnings.push(args); }; });
afterEach(() => { console.warn = warn; });

test("the saved ticks are unknown until read, then every tick writes the whole list back", async () => {
	const { state, request } = server([a]);
	let saves = 0;
	const store = createModelShortlistStore(request, () => { saves++; });
	assert.equal(store.getSnapshot(), undefined, "loading until the record is read");
	await store.load();
	assert.deepEqual([...store.getSnapshot()!], ["p1:a"]);

	store.toggle(b);
	assert.deepEqual([...store.getSnapshot()!], ["p1:a", "p2:b:free"], "the tick shows at once");
	await settle();
	assert.deepEqual(state.record.modelShortlist, { models: [a, b] });
	assert.deepEqual(state.record.general, { autoUpdate: false }, "only its own section is written");
	assert.equal(saves, 1);

	store.toggle(a);
	await settle();
	assert.deepEqual(state.record.modelShortlist, { models: [b] });

	// A new window (a new store) starts from what was saved.
	const reopened = createModelShortlistStore(request);
	await reopened.load();
	assert.deepEqual([...reopened.getSnapshot()!], ["p2:b:free"]);
});

test("ticks made while a write is in flight end with the final list saved", async () => {
	const { state, request } = server();
	const store = createModelShortlistStore(request);
	await store.load();
	let release = () => {};
	state.hold = new Promise<void>((resolve) => { release = resolve; });
	store.toggle(a);
	store.toggle(b);
	store.toggle(a);
	assert.equal(state.puts.length, 1, "one write at a time");
	state.hold = undefined;
	release();
	await settle();
	assert.deepEqual(state.puts, [[a], [b]]);
	assert.deepEqual(state.record.modelShortlist, { models: [b] });
});

test("a failed read lists everything and never overwrites the saved list", async () => {
	const { state, request } = server([a]);
	const store = createModelShortlistStore(request);
	state.failRead = true;
	await store.load();
	assert.deepEqual([...store.getSnapshot()!], [], "nothing known: the menu lists every model");
	store.toggle(b);
	await settle();
	assert.deepEqual([...store.getSnapshot()!], ["p2:b:free"], "the tick holds in this window");
	assert.deepEqual(state.puts, [], "a partial list is never written over the saved one");
	assert.deepEqual(state.record.modelShortlist, { models: [a] });

	state.failRead = false;
	await store.load(); // the next menu opening retries
	assert.deepEqual([...store.getSnapshot()!], ["p1:a"]);
	store.toggle(b);
	await settle();
	assert.deepEqual(state.record.modelShortlist, { models: [a, b] });
	assert.ok(warnings.length >= 2, "the failures are logged, not shown");
});

test("a failed write keeps the tick for this window and the next tick sends the whole list", async () => {
	const { state, request } = server();
	let saves = 0;
	const store = createModelShortlistStore(request, () => { saves++; });
	await store.load();
	state.failWrite = true;
	store.toggle(a);
	await settle();
	assert.deepEqual([...store.getSnapshot()!], ["p1:a"]);
	assert.deepEqual(state.record.modelShortlist, { models: [] });
	assert.equal(saves, 0);
	assert.equal(warnings.length, 1);

	state.failWrite = false;
	store.toggle(b);
	await settle();
	assert.deepEqual(state.record.modelShortlist, { models: [a, b] });
	assert.equal(saves, 1);
});
