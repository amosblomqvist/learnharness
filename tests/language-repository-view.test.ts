import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { after, before, test } from "node:test";
import type { PluginFrontendContext } from "../src/core/plugins.ts";

// The language repository view against a fake frontend context. Synthetic data only.
const dom = parseHTML("<html><body></body></html>");
const globals = globalThis as Record<string, unknown>;
const saved = new Map<string, PropertyDescriptor | undefined>();
before(() => {
	for (const [key, value] of Object.entries({ window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement })) {
		saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
	}
});
after(() => {
	for (const [key, descriptor] of saved) {
		if (descriptor) Object.defineProperty(globalThis, key, descriptor);
		else delete globals[key];
	}
});

const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); };
const untested = (forms: string[]) => forms.map(form => ({ form, state: "not_tested" }));
const bars = { written: { steps: untested(["read_pick", "write_cued", "write_free", "own_sentence"]), tested: false, openMiss: false }, heard: { steps: untested(["hear_pick", "hear_type"]), tested: false, openMiss: false } };
const item = { id: 7, language: "es", kind: "word", form: "casa", meaning: "house", level: null,
	observation_count: 1, last_seen: null, due: null, dueState: null, last_review: null, said_unknown: false,
	dueNow: false, bars, spellings: ["casas"], pronunciations: [], pronunciationsFetchedAt: null, pronunciationsStale: false };
const overview = { status: { running: false, waitingForModels: false, lastError: null, lastRunAt: null },
	languages: [{ code: "es", name: "Spanish", dueToday: 0, chats: 3, items: 1, skipped: 0 }, { code: "zh", name: "Chinese", dueToday: 2, chats: 1, items: 4, skipped: 1 }],
	dueToday: 0, items: [item], recentLanguage: "es", pronunciationsNeeded: 1 };
const observation = { id: 3, modality: "wrote", task: "free_recall", help: "none", outcome: "right", claim: null, used_form: "casas", usage: "plural after mis",
	quote: "mis casas", fix: null, chat_id: "c1", chatTitle: "Spanish", chatCreatedAt: "2026-11-19T00:00:00.000Z", occurred_at: "2026-11-19T00:00:00.000Z", step: { track: "written", form: "own_sentence" }, fixed: false };
const step = (form: string) => ({ form, passed: false, passedAt: null, openMiss: null, helpedAt: null, state: "not_tested", missedAt: null, wasReliable: false, counted: { answers: 0, days: 0, types: [] } });
const ladder = { written: { hardest: null, filled: 0, tested: false, openMiss: false, steps: ["read_pick", "write_cued", "write_free", "own_sentence"].map(step) },
	heard: { hardest: null, filled: 0, tested: false, openMiss: false, steps: ["hear_pick", "hear_type"].map(step) },
	next_test: { modality: "wrote", task: "cued_recall", form: "write_cued" }, next_heard: { modality: "heard", task: "cued_recall", form: "hear_type" }, unprompted: 0 };
const detail = { item, aliases: ["casas", "Casa"], schedule: null, assessments: [], observations: [observation], ladder, unprompted: 0, claims: [],
	pronunciations: [], pronunciationsFetchedAt: null, pronunciationsStale: false, said_unknown: false, dueNow: false, extractorPinned: true };
const noop = () => () => {};
const idleWidget = () => ({ update() {}, dispose() {} });
type Mount = (container: HTMLElement, signal: AbortSignal) => void;
// A fake frontend context whose record view mount and kinds are kept on `view`; a test passes only what it varies.
const makeCtx = (overrides: Record<string, unknown> = {}) => {
	const view: { mount?: Mount; kinds: string[] } = { kinds: [] };
	const ctx = {
		cleanup() {}, registerSettings: noop,
		registerRecordView(record: { recordKind: string; mount: Mount }) { view.kinds.push(record.recordKind); view.mount = record.mount; return () => {}; },
		app: { openSession() {}, openSettings() {} },
		async call() { return overview; },
		ui: { mountSettingsRows: idleWidget, mountButton: idleWidget },
		onNotification: noop, onResync: noop,
		...overrides,
	} as unknown as PluginFrontendContext;
	return { ctx, view };
};
const activateRepository = async (ctx: PluginFrontendContext) => {
	const { activate } = await import("../plugins/language-learning/src/repository/main.ts");
	await activate(ctx as never); // the plugin is typed against its own SDK copy
};
const mountRecordView = async (view: { mount?: Mount }, signal: AbortSignal = new AbortController().signal) => {
	const container = document.createElement("div");
	document.body.append(container);
	view.mount!(container, signal);
	await flush();
	return container;
};
const openTile = (container: HTMLElement) => (container.querySelector(".lr-words-tile__open") as HTMLElement).dispatchEvent(new dom.window.Event("click"));

test("the repository view keeps a fixed set of host widgets across renders and unmounting disposes them", async () => {
	let live = 0, mounted = 0;
	const calls: string[] = [];
	let notify: ((event: { topic: string }) => void) | undefined;
	const handle = (options: { signal: AbortSignal }) => {
		live++; mounted++;
		let disposed = false;
		const dispose = () => { if (!disposed) { disposed = true; live--; } };
		options.signal.addEventListener("abort", dispose, { once: true });
		return { update() {}, dispose };
	};
	const { ctx, view: record } = makeCtx({
		app: { openView() {}, openSession() {}, openSettings() {} },
		async call(op: string) { calls.push(op); return op === "overview" ? overview : op === "item-detail" ? detail : {}; },
		ui: { mountSettingsRows: (_t: unknown, _p: unknown, o: { signal: AbortSignal }) => handle(o), mountButton: (_t: unknown, _p: unknown, o: { signal: AbortSignal }) => handle(o) },
		onNotification(listener: typeof notify) { notify = listener; return () => {}; },
	});
	await activateRepository(ctx);
	const view = new AbortController();
	const container = await mountRecordView(record, view.signal);
	const afterFirst = live;
	assert.ok(afterFirst > 0);
	for (let i = 0; i < 5; i++) { notify!({ topic: "changed" }); await flush(); }
	assert.equal(live, afterFirst, "re-rendering does not pile up host widgets");
	assert.deepEqual([...new Set(calls)], ["overview"]);

	calls.length = 0;
	openTile(container);
	await flush();
	assert.deepEqual([...new Set(calls)], ["item-detail"], "a tile opens the word's panel");
	assert.match(container.textContent ?? "", /also written casas, Casa/);
	for (let i = 0; i < 3; i++) { notify!({ topic: "changed" }); await flush(); }
	assert.equal(mounted, afterFirst, "the panel mounts no host widgets");

	view.abort();
	assert.equal(live, 0, "unmounting the view disposes every widget");
});

test("the word panel names each claim as a plain line", async () => {
	const claim = (id: number, kind: string) => ({ ...observation, id, modality: null, task: null, help: null, outcome: null, claim: kind, used_form: null, usage: null, quote: "no sé", step: null });
	const claims = { ...detail, observations: [claim(4, "dont_know"), claim(5, "asked_meaning"), claim(6, "knows")] };
	const { ctx, view } = makeCtx({ async call(op: string) { return op === "overview" ? overview : claims; } });
	await activateRepository(ctx);
	const container = await mountRecordView(view);
	openTile(container);
	await flush();
	assert.deepEqual([...container.querySelectorAll(".lr-words-claim")].map(s => s.textContent),
		["You said you know this.", "You asked what this means.", "You said you did not know this."], "newest first");
});

test("when a word fails to load, the panel says so and can still be closed", async () => {
	const { ctx, view } = makeCtx({ async call(op: string) { if (op === "item-detail") throw new Error("Unknown item."); return overview; } });
	await activateRepository(ctx);
	const container = await mountRecordView(view);
	openTile(container);
	await flush();
	assert.match(container.querySelector(".lr-words-panel")?.textContent ?? "", /Unknown item\./);
	(container.querySelector(".lr-words-panel__close") as HTMLElement).dispatchEvent(new dom.window.Event("click"));
	assert.equal(container.querySelector(".lr-words-panel"), null);
	assert.ok(container.querySelector(".lr-words-tile"), "the grid is still there");
});

test("the grid marks a word the learner only said they do not know, and does not count it as due", async () => {
	const unknown = { ...item, id: 8, form: "cuenta", meaning: "bill", due: "2026-11-18T16:01:00.000Z", dueState: "today", said_unknown: true, dueNow: false };
	const { ctx, view } = makeCtx({ async call() { return { ...overview, items: [item, unknown] }; } });
	await activateRepository(ctx);
	const container = await mountRecordView(view);
	const tags = [...container.querySelectorAll(".lr-words-tile")].map(t => [t.querySelector(".lr-words-tile__form")!.textContent, [...t.querySelectorAll(".lr-words-tag")].map(n => n.textContent)]);
	assert.deepEqual(tags, [["casa", []], ["cuenta", ["said don't know"]]]);
	assert.equal(container.querySelector('.lr-words-chip[data-filter="due"] .lr-words-chip__count')!.textContent, "0");
});

test("the record view is the repository's body on Home, with counts per language and Process now", async () => {
	const calls: string[] = [];
	const buttons: { label: string; onClick?: () => void }[] = [];
	// The record view needs no registerView, registerAction or placeAction.
	const { ctx, view } = makeCtx({
		async call(op: string) { calls.push(op); return op === "process-now" ? { ...overview.status, notice: "Extraction is switched off." } : overview; },
		ui: {
			mountSettingsRows: idleWidget,
			mountButton(_target: HTMLElement, props: { label: string; onClick?: () => void }) { buttons.push(props); return { update() {}, dispose() {} }; },
		},
	});
	await activateRepository(ctx);
	assert.deepEqual(view.kinds, ["repository"]);
	const container = await mountRecordView(view);
	const rows = [...container.querySelectorAll("table")].find(t => /Skipped batches/.test(t.textContent ?? ""));
	assert.ok(rows, "a table of languages, in the folded Processing details");
	const cells = [...rows.querySelectorAll("tr")].map(r => [...r.querySelectorAll("th,td")].map(c => c.textContent));
	assert.deepEqual(cells, [["Language", "Chats", "Words", "Due now", "Skipped batches"], ["Chinese", "1", "0", "0", "1"], ["Spanish", "3", "1", "0", "0"]], "by language name, like the language menu");
	assert.doesNotMatch(container.textContent ?? "", /Tracked chats/);
	calls.length = 0;
	buttons.find(b => b.label === "Process now")!.onClick!();
	await flush();
	assert.ok(calls.includes("process-now"));
	// What Process now could not do is said in the status line.
	assert.match(container.textContent ?? "", /Extraction is switched off\./);
});
