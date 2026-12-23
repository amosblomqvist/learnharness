import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { createInteractionLayers } from "../components/interaction-layers.tsx";
import { PluginFrontendManager, type TranscriptEntryActionTarget } from "../components/plugin-manager.ts";
import { registerSurfaceBoundary } from "../components/plugin-surface-targets.ts";
import type { PluginFrontendContext, PluginInfo, PluginTranscriptEntry, PluginTranscriptEntryAction, PluginTranscriptEntryActionContext } from "../src/core/plugins.ts";

const tick = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
const info: PluginInfo = { id: "fixture", enabled: true, status: "active", origin: "community", revision: "1", manifest: {
	apiVersion: 1, id: "fixture", name: "Fixture", version: "1.0.0", minAppVersion: "0.8.0", main: "main.js",
} };
const action = (id: string, extra: Partial<PluginTranscriptEntryAction> = {}): PluginTranscriptEntryAction => ({ id, button: () => ({ label: id }), run() {}, ...extra });

async function fixture() {
	let ctx!: PluginFrontendContext, pathname = "/chat/lesson";
	const manager = new PluginFrontendManager({ fetch: async () => { throw Error("No requests expected"); },
		importModule: async () => ({ activate(value) { ctx = value; } }), pathname: () => pathname, navigate() {} });
	manager.reconcile([info]); await tick();
	const { document } = parseHTML("<html><body></body></html>");
	const pages: AbortController[] = [];
	const controller = createInteractionLayers();
	function page() {
		const life = new AbortController();
		pages.push(life);
		const body = document.createElement("section");
		document.body.append(body);
		return { boundary: registerSurfaceBoundary(body, life.signal, controller), life };
	}
	const current = page();
	function row(id: string, scope = current) {
		const life = new AbortController();
		const initial = { id, sessionId: "lesson", kind: "message", author: "tutor", streaming: true, private: "not public" } as const;
		let entry: PluginTranscriptEntry | undefined = initial;
		const target: TranscriptEntryActionTarget = { id, sessionId: "lesson", surfaceTarget: scope.boundary.target, signal: life.signal, readEntry: () => entry };
		return { target, life, initial, commit: (next: PluginTranscriptEntry | undefined) => { entry = next; } };
	}
	const registrations = () => manager.getSnapshot().plugins[0]?.transcriptEntryActions ?? [];
	return { manager, get ctx() { return ctx; }, current, page, row, registrations, setPathname: (path: string) => { pathname = path; },
		async close() { for (const life of pages) life.abort(); await manager.dispose(); } };
}
const eligible = { isEligible: () => true };

describe("transcript entry action registration and admission", () => {
	it("validates definitions, captures callbacks, and refreshes only this action and the requested entry", async () => {
		const f = await fixture();
		try {
			for (const definition of [null, action("bad/id"), action("no-button", { button: null! }), action("no-run", { run: null! })]) {
				assert.throws(() => f.ctx.registerTranscriptEntryAction(definition!), /Plugin transcript entry action/);
			}
			let label = "Inspect", runs = 0;
			const definition = action("inspect", { button() { return { label, icon: "volume-2" }; }, run() { runs++; } });
			const handle = f.ctx.registerTranscriptEntryAction(definition);
			f.ctx.registerTranscriptEntryAction(action("other"));
			assert.throws(() => f.ctx.registerTranscriptEntryAction(action("inspect")), /Duplicate/);
			const [inspect, other] = f.registrations();
			definition.button = () => null;
			definition.run = () => assert.fail("mutated callback ran");
			const one = f.row("one");
			const paints: string[] = [];
			const off = inspect!.subscribe("one", () => paints.push(f.manager.transcriptEntryActionAvailability(inspect!, one.target, one.initial)!.label));
			inspect!.subscribe("two", () => paints.push("inspect/two"));
			other!.subscribe("one", () => paints.push("other/one"));
			let publishes = 0;
			const unsubscribe = f.manager.subscribe(() => { publishes++; });
			label = "Updated";
			handle.refresh("missing");
			handle.refresh("one");
			assert.deepEqual(paints, ["Updated"]);
			handle.refresh();
			assert.deepEqual(paints, ["Updated", "Updated", "inspect/two"]);
			assert.equal(publishes, 0, "entry refresh does not republish window plugin state");
			assert.equal(f.manager.transcriptEntryActionAvailability(inspect!, one.target, one.initial)?.icon, "volume-2");
			assert.equal(f.manager.tryRunTranscriptEntryAction(inspect!, one.target, eligible), true);
			assert.equal(runs, 1);
			off();
			paints.length = 0;
			handle.dispose();
			let replacementRuns = 0;
			f.ctx.registerTranscriptEntryAction(action("inspect", { run() { replacementRuns++; } }));
			const replacement = f.registrations().at(-1)!;
			assert.notEqual(replacement.key, inspect!.key);
			handle.refresh(); handle.dispose();
			assert.deepEqual(paints, []);
			assert.deepEqual(f.registrations(), [other, replacement]);
			assert.equal(f.manager.tryRunTranscriptEntryAction(inspect!, one.target, eligible), false);
			assert.equal(f.manager.tryRunTranscriptEntryAction(replacement, one.target, eligible), true);
			assert.equal(replacementRuns, 1);
			unsubscribe();
		} finally { await f.close(); }
	});

	it("checks the exact committed entry, physical eligibility and fresh button state before capturing display text", async () => {
		const f = await fixture();
		try {
			const seen: PluginTranscriptEntryActionContext[] = [], predicates: PluginTranscriptEntry[] = [];
			let hidden = false, disabled = false, textReads = 0, isEligible = true;
			f.ctx.registerTranscriptEntryAction(action("inspect", {
				button(entry) { predicates.push(entry); return hidden ? null : { label: "Inspect", disabled, icon: "<svg/>" }; },
				run(context) { seen.push(context); },
			}));
			const [registration] = f.registrations();
			const row = f.row("entry");
			const origin = { isEligible: () => isEligible, readText() { textReads++; return "disclosed"; } };
			const invoke = () => f.manager.tryRunTranscriptEntryAction(registration!, row.target, origin);
			assert.equal(f.manager.transcriptEntryActionAvailability(registration!, row.target, row.initial)?.icon, undefined);
			assert.deepEqual(predicates[0], { id: "entry", sessionId: "lesson", kind: "message", author: "tutor", streaming: true });
			assert.ok(Object.isFrozen(predicates[0]));
			hidden = true; assert.equal(invoke(), false);
			hidden = false; disabled = true; assert.equal(invoke(), false);
			disabled = false; isEligible = false; assert.equal(invoke(), false);
			isEligible = true;
			row.commit({ ...row.initial, id: "different" }); assert.equal(invoke(), false);
			row.commit(undefined); assert.equal(invoke(), false);
			assert.equal(textReads, 0);
			row.commit({ ...row.initial, streaming: false }); assert.equal(invoke(), true);
			assert.deepEqual(Object.keys(seen[0]!).sort(), ["entry", "signal", "surfaceTarget", "text"]);
			assert.equal(seen[0]?.surfaceTarget, f.current.boundary.target);
			assert.equal(seen[0]?.text, "disclosed");
			assert.equal(seen[0]?.entry, predicates.at(-1));
			assert.equal(seen[0]?.entry.streaming, false);
			assert.ok(Object.isFrozen(seen[0]));
			assert.equal(f.manager.tryRunTranscriptEntryAction(registration!, row.target, eligible), true);
			assert.equal("text" in seen[1]!, false);
			assert.equal(seen[0]?.signal.aborted, false, "sync settlement does not end invocation scope");
			const displaced = f.row("displaced");
			assert.equal(f.manager.tryRunTranscriptEntryAction(registration!, displaced.target, {
				...eligible, readText() { displaced.life.abort(); return "obsolete"; },
			}), false, "a row that expires during capture cannot run");
			assert.equal(seen.length, 2);
			f.setPathname("/chat/other"); assert.equal(invoke(), false);
			f.setPathname("/chat/lesson");
			const reopened = f.page();
			assert.equal(invoke(), false, "a retained old page's target cannot see the new one");
			assert.equal(f.manager.tryRunTranscriptEntryAction(registration!, f.row("entry", reopened).target, eligible), true);
			assert.equal(seen.at(-1)?.surfaceTarget, reopened.boundary.target);
			f.current.life.abort();
			assert.equal(seen[0]?.signal.aborted, true);
			assert.equal(seen.at(-1)?.signal.aborted, false);
		} finally { await f.close(); }
	});

	it("isolates pending runs by entry, page and registration generation, and expires their exact scopes", async () => {
		const f = await fixture();
		try {
			const jobs: { context: PluginTranscriptEntryActionContext; resolve(): void; reject(error: Error): void }[] = [];
			const pending = action("inspect", { run: context => new Promise<void>((resolve, reject) => jobs.push({ context, resolve, reject })) });
			const handle = f.ctx.registerTranscriptEntryAction(pending);
			let independentRuns = 0;
			const independent = f.ctx.registerTranscriptEntryAction(action("independent", { run() { independentRuns++; } }));
			const [original, neighbor] = f.registrations();
			const one = f.row("one"), two = f.row("two");
			const invoke = (row = one, registration = original!) => f.manager.tryRunTranscriptEntryAction(registration, row.target, eligible);
			assert.equal(invoke(), true);
			assert.equal(invoke(), false);
			assert.equal(invoke(one, neighbor), true);
			assert.equal(independentRuns, 1, "one pending action does not disable another on the same row");
			independent.dispose();
			assert.equal(f.manager.transcriptEntryActionAvailability(original!, one.target, one.initial)?.busy, true);
			assert.equal(f.manager.transcriptEntryActionAvailability(original!, two.target, two.initial)?.busy, false);
			assert.equal(invoke(two), true);
			const page = f.page();
			const next = f.row("one", page);
			assert.equal(invoke(), false);
			assert.equal(invoke(next), true, "retained previous view cannot block the next one");
			one.life.abort();
			assert.equal(jobs[0]?.context.signal.aborted, true);
			jobs[0]?.reject(Error("old entry failed")); await tick();
			assert.equal(f.manager.getSnapshot().plugins[0]?.error, undefined);
			assert.equal(f.manager.transcriptEntryActionAvailability(original!, next.target, next.initial)?.busy, true);
			handle.dispose();
			assert.ok(jobs.every(job => job.context.signal.aborted));
			f.ctx.registerTranscriptEntryAction(pending);
			const [replacement] = f.registrations();
			assert.equal(invoke(next, replacement), true);
			jobs[2]?.reject(Error("old registration failed")); await tick();
			assert.equal(f.manager.getSnapshot().plugins[0]?.error, undefined);
			jobs[3]?.reject(Error("active run failed")); await tick();
			assert.equal(f.manager.getSnapshot().plugins[0]?.error, "active run failed");
			assert.equal(f.manager.transcriptEntryActionAvailability(replacement!, next.target, next.initial)?.busy, false);
			assert.equal(invoke(next, replacement), true);
			const staleContext = f.ctx;
			f.manager.reconcile([{ ...info, enabled: false, status: "disabled" }]);
			assert.equal(jobs[4]?.context.signal.aborted, true);
			assert.equal(invoke(next, replacement), false);
			const stale = staleContext.registerTranscriptEntryAction(pending);
			stale.refresh(); stale.dispose();
			assert.deepEqual(f.registrations(), []);
			for (const job of jobs) job.resolve();
		} finally { await f.close(); }
	});

	for (const transition of ["dispose", "disable", "replace"] as const) {
		it(`does not read a queued predicate error after ${transition}`, async () => {
			const f = await fixture();
			try {
				let messageReads = 0;
				const error = Object.defineProperty(new Error(), "message", {
					get() { messageReads++; return "old predicate failed"; },
				});
				const handle = f.ctx.registerTranscriptEntryAction(action("inspect", { button() { throw error; } }));
				const [registration] = f.registrations();
				const row = f.row("entry");
				assert.equal(f.manager.transcriptEntryActionAvailability(registration!, row.target, row.initial), null);
				if (transition === "disable") f.manager.reconcile([{ ...info, enabled: false, status: "disabled" }]);
				else {
					handle.dispose();
					if (transition === "replace") f.ctx.registerTranscriptEntryAction(action("inspect"));
				}
				await tick();
				assert.equal(messageReads, 0, "stale diagnostic must not execute a plugin-owned getter");
				assert.equal(f.manager.getSnapshot().plugins[0]?.error, undefined);
			} finally { await f.close(); }
		});
	}

	it("does not report a predicate error when its message getter replaces the registration", async () => {
		const f = await fixture();
		try {
			let messageReads = 0, replacementRuns = 0;
			const error = Object.defineProperty(new Error(), "message", {
				get() {
					messageReads++;
					handle.dispose();
					f.ctx.registerTranscriptEntryAction(action("inspect", { run() { replacementRuns++; } }));
					return "replaced while formatting";
				},
			});
			const handle = f.ctx.registerTranscriptEntryAction(action("inspect", { button() { throw error; } }));
			const [registration] = f.registrations();
			const row = f.row("entry");
			assert.equal(f.manager.transcriptEntryActionAvailability(registration!, row.target, row.initial), null);
			await tick();
			assert.equal(messageReads, 1);
			assert.equal(f.manager.getSnapshot().plugins[0]?.error, undefined);
			const [replacement] = f.registrations();
			assert.equal(f.manager.tryRunTranscriptEntryAction(replacement!, row.target, eligible), true);
			assert.equal(replacementRuns, 1);
		} finally { await f.close(); }
	});

	it("fails closed and reports invalid predicates outside render without blocking other actions", async () => {
		const f = await fixture();
		try {
			f.ctx.registerTranscriptEntryAction(action("blank", { button: () => ({ label: " " }), run: () => assert.fail() }));
			f.ctx.registerTranscriptEntryAction(action("throws", { button() { throw Error("broken predicate"); }, run: () => assert.fail() }));
			f.ctx.registerTranscriptEntryAction(action("async", { button: (async () => { throw Error("async predicate"); }) as unknown as PluginTranscriptEntryAction["button"], run: () => assert.fail() }));
			f.ctx.registerTranscriptEntryAction(action("okay"));
			const row = f.row("entry");
			const [blank, throws, invalid, okay] = f.registrations();
			let publishes = 0;
			const off = f.manager.subscribe(() => { publishes++; });
			for (const registration of [blank!, throws!, invalid!]) {
				assert.equal(f.manager.transcriptEntryActionAvailability(registration, row.target, row.initial), null);
				assert.equal(f.manager.tryRunTranscriptEntryAction(registration, row.target, eligible), false);
			}
			assert.equal(publishes, 0);
			await tick();
			assert.equal(publishes, 3, "once per registration, not per row or click");
			assert.match(f.manager.getSnapshot().plugins[0]!.error!, /async: button must return synchronously/);
			assert.equal(f.manager.tryRunTranscriptEntryAction(okay!, row.target, eligible), true);
			off();
		} finally { await f.close(); }
	});
});
