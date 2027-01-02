import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { PluginFrontendManager } from "../components/plugin-manager.ts";
import { selectionActionsFor } from "../components/selection-action-registry.ts";
import { createInteractionLayers } from "../components/interaction-layers.tsx";
import { registerSurfaceBoundary } from "../components/plugin-surface-targets.ts";
import { createCiteAction } from "../components/citation-actions.ts";
import { createSideQuestionActions } from "../components/side-thread.tsx";
import type { CapturedSelection } from "../components/selection-text.ts";
import type { ChatKind, PluginFrontendContext, PluginInfo, PluginSelection, PluginSelectionAction, PluginSessionShape } from "../src/core/plugins.ts";

const tick = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
const info = (id: string): PluginInfo => ({ id, enabled: true, status: "active", origin: "community", revision: "1", manifest: {
	apiVersion: 1, id, name: id, version: "1.0.0", minAppVersion: "0.8.0", main: "main.js",
} });
const action = (id: string, extra: Partial<PluginSelectionAction> = {}): PluginSelectionAction => ({ id, name: id, run() {}, ...extra });

async function fixture(activate: (ctx: PluginFrontendContext) => void, ids = ["fixture"]) {
	let pathname = "/chat/lesson";
	const manager = new PluginFrontendManager({ fetch: async () => { throw new Error("No requests expected"); },
		importModule: async () => ({ activate }), pathname: () => pathname, navigate() {} });
	const records = ids.map(info);
	manager.reconcile(records); await tick();
	const { document } = parseHTML('<html><body><section><p data-source-message-id="m1">Say 你好 now.</p></section></body></html>');
	Object.defineProperty(document.defaultView, "getComputedStyle", { configurable: true, value: (element: HTMLElement) => element.style });
	const pageLife = new AbortController();
	const controller = createInteractionLayers();
	const body = document.querySelector<HTMLElement>("section")!;
	const boundary = registerSurfaceBoundary(body, pageLife.signal, controller);
	const node = body.querySelector("p")!.firstChild!;
	const capture = { viewport: body, messageId: "m1", range: {
		startContainer: node, endContainer: node, startOffset: 4, endOffset: 6,
		intersectsNode(this: Pick<Range, "startContainer" | "endContainer">, element: Node) {
			return [this.startContainer, this.endContainer].some(point => point === element || element.contains(point));
		},
	} as unknown as Range,
		selector: { text: "你好", start: 4, end: 6, prefix: "Say ", suffix: " now." } } satisfies CapturedSelection;
	const page = { sessionId: "lesson", surfaceTarget: boundary.target };
	const cite = createCiteAction({ chatId: "lesson", composer: () => body, openEditor() {} });
	const core = [cite, ...createSideQuestionActions({ open() {} })];
	const plugins = () => manager.getSnapshot().plugins;
	const list = () => selectionActionsFor(core, plugins(), manager, { ...page, shape: "teaching" });
	return { manager, records, plugins, list, core, capture, page, pageLife, body, controller, setPathname: (path: string) => { pathname = path; },
		async close() { pageLife.abort(); manager.dispose(); await tick(); } };
}

describe("shared selection action registration", () => {
	it("only serializes selected formatting for the admitted action", async () => {
		const seen: PluginSelection[] = [];
		const f = await fixture(ctx => ctx.registerSelectionAction(action("md", {
			visible(selection) { assert.equal(selection.markdown, undefined); return true; },
			run(selection) { seen.push(selection); },
		})));
		try {
			const node = f.capture.range.startContainer;
			const bold = f.body.ownerDocument.createElement("strong");
			node.parentNode!.appendChild(bold);
			bold.appendChild(node);
			const button = f.list().at(-1)!;
			const intersects = f.capture.range.intersectsNode.bind(f.capture.range);
			let walked = false;
			f.capture.range.intersectsNode = element => { walked = true; return intersects(element); };
			assert.ok(button.availability(f.capture));
			assert.equal(walked, false);
			assert.equal(button.invoke(f.capture), true);
			assert.equal(walked, true);
			assert.equal(seen[0]?.markdown, "**你好**");
			assert.equal(seen[0]?.text, "你好");
		} finally { await f.close(); }
	});
	it("only sends the selected label and falls back to text on a changed quote, a retargeted matching quote or failed conversion", async () => {
		const seen: PluginSelection[] = [];
		const f = await fixture(ctx => ctx.registerSelectionAction(action("md", {
			disabledLabel(selection) { assert.ok(!("markdown" in selection)); return null; },
			run(selection) { seen.push(selection); },
		})));
		try {
			const node = f.capture.range.startContainer as Text;
			const link = f.body.ownerDocument.createElement("a");
			link.href = "https://example.test/unselected";
			link.title = "unselected";
			link.setAttribute("data-selection-tex", "not a formula");
			node.parentNode!.appendChild(link);
			link.appendChild(node);
			const button = f.list().at(-1)!;
			assert.ok(button.invoke(f.capture));
			assert.equal(seen[0]?.markdown, "你好");

			node.data = "Say 私密 now.";
			assert.ok(button.invoke(f.capture));
			node.data = "Say 你好 now.";
			const extra = link.parentElement!.cloneNode(true);
			f.body.appendChild(extra);
			const duplicate = extra.firstChild!.firstChild!;
			Object.assign(f.capture.range, { startContainer: duplicate, endContainer: duplicate });
			assert.ok(button.invoke(f.capture));
			Object.assign(f.capture.range, { startContainer: node, endContainer: node });
			f.body.removeChild(extra);
			f.capture.range.intersectsNode = () => { throw new Error("stale range"); };
			assert.ok(button.invoke(f.capture));
			assert.equal(seen.length, 4);
			for (const selection of seen.slice(1)) {
				assert.equal(selection.text, "你好");
				assert.ok(!("markdown" in selection));
			}
		} finally { await f.close(); }
	});
	it("keeps native Cite and Ask first, then explicit registrations in host and registration order; legacy placements are unchanged", async () => {
		const f = await fixture(ctx => {
			ctx.registerView({ id: "view", name: "View", mount() {} });
			ctx.registerAction({ id: "cite", name: "Legacy action", run() {} });
			ctx.placeAction({ id: "legacy", actionId: "cite", location: "sidebar" });
			if (ctx.manifest.id !== "legacy") {
				ctx.registerSelectionAction(action("cite"));
				ctx.registerSelectionAction(action("read"));
			}
		}, ["b", "a", "legacy"]);
		try {
			const entries = f.list();
			assert.deepEqual(entries.map(entry => entry.name), ["Cite", "Ask", "cite", "read", "cite", "read"]);
			assert.equal(new Set(entries.map(entry => entry.key)).size, entries.length);
			assert.ok(f.plugins().every(plugin => plugin.actions.length === 1 && plugin.placements.length === 1));
			assert.deepEqual(f.plugins().at(-1)!.selectionActions, []);
			const legacy = f.plugins().at(-1)!;
			assert.deepEqual(selectionActionsFor(f.core, [legacy], f.manager, { ...f.page, shape: "teaching" }), f.core);
			f.manager.reconcile(f.records.map(record => record.id === "b" ? { ...record, enabled: false, status: "disabled" } : record));
			assert.deepEqual(f.list().map(entry => entry.name), ["Cite", "Ask", "cite", "read"]);
			assert.equal(entries[2]!.invoke(f.capture), false, "stale disabled plugin cannot execute");
		} finally { await f.close(); }
	});

	it("offers a plugin's actions in native and its own sessions, in other plugins' sessions only by opt-in, and never in free ones", async () => {
		const kinds: PluginSelection["kind"][] = [];
		const f = await fixture(ctx => {
			ctx.registerSelectionAction(action(`${ctx.manifest.id}-default`, { visible(selection) { kinds.push(selection.kind); return true; } }));
			ctx.registerSelectionAction(action(`${ctx.manifest.id}-off`, { otherPluginSessions: false }));
			ctx.registerSelectionAction(action(`${ctx.manifest.id}-everywhere`, { otherPluginSessions: true }));
		}, ["owner", "guest"]);
		try {
			const entriesFor = (sessionKindId: ChatKind | undefined, shape: PluginSessionShape) => selectionActionsFor(f.core, f.plugins(), f.manager, { ...f.page, sessionKindId, shape });
			const names = (kind: ChatKind | undefined, shape: PluginSessionShape) => entriesFor(kind, shape).map(entry => entry.name);
			const all = ["Cite", "Ask", "owner-default", "owner-off", "owner-everywhere", "guest-default", "guest-off", "guest-everywhere"];
			// A missing saved kind is an old Teach session.
			assert.deepEqual(names(undefined, "teaching"), all);
			assert.deepEqual(names("teach", "teaching"), all);
			assert.deepEqual(names("practice", "practice"), all);
			for (const [kind, shape] of [["owner:lesson", "teaching"], ["owner:drill", "practice"]] as const) {
				assert.deepEqual(names(kind, shape), ["Cite", "Ask", "owner-default", "owner-off", "owner-everywhere", "guest-everywhere"]);
			}
			// The kind's plugin is off or gone: opted-in actions still work on the saved transcript.
			assert.deepEqual(names("missing:lesson", "teaching"), ["Cite", "Ask", "owner-everywhere", "guest-everywhere"]);
			// A malformed saved kind has no known owner, so it isn't treated as native.
			assert.deepEqual(entriesFor("missing:retired_drill", "teaching"), f.core);
			for (const kind of ["owner:chat", "guest:chat", "missing:chat"] as const) assert.deepEqual(entriesFor(kind, "free"), f.core);

			assert.deepEqual(kinds, []);
			for (const [kind, shape] of [["practice", "practice"], ["owner:lesson", "teaching"], ["owner:drill", "practice"]] as const) {
				assert.ok(entriesFor(kind, shape)[2]!.availability(f.capture));
			}
			assert.deepEqual(kinds, ["practice", "teaching", "practice"]);
			assert.equal(entriesFor("owner:drill", "practice").at(-1)!.invoke(f.capture), true);
		} finally { await f.close(); }
	});

	it("validates definitions and snapshots callback identities; unregister only removes the exact registration", async () => {
		let ctx!: PluginFrontendContext;
		const f = await fixture(value => { ctx = value; });
		try {
			for (const definition of [null, action("bad/id"), action("blank", { name: " " }), action("bad", { icon: 2 as unknown as string }),
				action("bad", { visible: true as unknown as PluginSelectionAction["visible"] }), action("bad", { ariaLabel: " " }),
				action("bad", { otherPluginSessions: "yes" as unknown as boolean }), action("bad", { otherPluginSessions: null as unknown as boolean }),
				action("bad", { disabledLabel: "no" as unknown as PluginSelectionAction["disabledLabel"] }), action("bad", { run: undefined as unknown as PluginSelectionAction["run"] })]) {
				assert.throws(() => ctx.registerSelectionAction(definition as PluginSelectionAction), /Plugin selection action/);
			}
			let calls = 0;
			const definition = action("read", { run() { assert.equal(this, definition); calls++; } });
			const off = ctx.registerSelectionAction(definition);
			assert.throws(() => ctx.registerSelectionAction(action("read")), /Duplicate/);
			const old = f.list()[2]!;
			definition.name = "Mutated"; definition.id = "other"; definition.run = () => assert.fail("mutated callback");
			assert.equal(old.name, "read"); assert.equal(old.invoke(f.capture), true); assert.equal(calls, 1);
			off(); ctx.registerSelectionAction(action("read")); off();
			const replacement = f.list()[2]!;
			assert.notEqual(replacement.key, old.key);
			assert.equal(old.invoke(f.capture), false); assert.equal(replacement.invoke(f.capture), true);
		} finally { await f.close(); }
	});

	it("supplies only frozen selected text, source, selector and live ownership metadata; rechecks predicates when clicked", async () => {
		let ctx!: PluginFrontendContext, visible = true, disabled = false, runs = 0;
		const seen: PluginSelection[] = [];
		const f = await fixture(value => {
			ctx = value;
			ctx.registerSelectionAction(action("read", {
				visible(selection) { seen.push(selection); return visible; }, disabledLabel(selection) { seen.push(selection); return disabled ? "Shorten selection" : null; },
				run(selection) { seen.push(selection); runs++; },
			}));
		});
		try {
			const entry = f.list()[2]!;
			assert.deepEqual(entry.availability(f.capture), { disabledLabel: null, busy: false });
			assert.equal(seen.length, 2); assert.equal(seen[0], seen[1]);
			const { signal, ...selection } = seen[0]!;
			assert.deepEqual(selection, { text: "你好", source: { kind: "message", messageId: "m1" }, selector: { start: 4, end: 6, prefix: "Say ", suffix: " now." }, kind: "teaching", ...f.page });
			assert.ok(Object.isFrozen(seen[0]) && Object.isFrozen(seen[0]!.source) && Object.isFrozen(seen[0]!.selector));
			assert.equal(signal.aborted, false);
			visible = false;
			assert.equal(entry.invoke(f.capture), false, "hidden after paint");
			visible = true; disabled = true;
			assert.equal(entry.invoke(f.capture), false, "disabled after paint");
			const previousSnapshot = f.manager.getSnapshot(); ctx.refreshActions(); assert.notEqual(f.manager.getSnapshot(), previousSnapshot);
			assert.equal(entry.availability(f.capture)?.disabledLabel, "Shorten selection");
			disabled = false; assert.equal(entry.invoke(f.capture), true); assert.equal(runs, 1);
			const predicate = seen.at(-3)!;
			const { markdown, ...run } = seen.at(-1)!;
			assert.ok(!("markdown" in predicate));
			assert.equal(markdown, "你好");
			assert.deepEqual(run, predicate);
			for (const key of ["source", "selector", "surfaceTarget", "signal"] as const) assert.equal(run[key], predicate[key]);
			assert.ok(Object.isFrozen(seen.at(-1)));
			assert.equal(seen.at(-1)!.signal.aborted, false, "not tied to toolbar or promise settlement");
			f.capture.selector.text = "new selection";
			assert.equal(seen.at(-1)!.text, "你好", "no live capture mutation");
			f.setPathname("/chat/other"); assert.equal(entry.invoke(f.capture), false);
			f.pageLife.abort(); assert.ok(seen.every(value => value.signal.aborted));
			f.setPathname("/chat/lesson"); assert.equal(entry.invoke(f.capture), false, "old page does not revive on return");
		} finally { await f.close(); }
	});

	it("requires explicit opt-in to a secondary source before delivering even the availability predicates", async () => {
		const seen: PluginSelection[] = [];
		const sources: NonNullable<PluginSelectionAction["sources"]>[number][] = ["side-message", "plugin-question", "plugin-problem"];
		const f = await fixture(ctx => {
			ctx.registerSelectionAction(action("legacy", {
				visible(selection) { seen.push(selection); return true; },
				run(selection) { seen.push(selection); },
			}));
			ctx.registerSelectionAction(action("expanded", {
				sources, visible(selection) { seen.push(selection); return true; },
				run(selection) { seen.push(selection); },
			}));
		});
		try {
			sources.splice(0, sources.length, "message");
			const [legacy, expanded] = f.plugins()[0]!.selectionActions;
			const { text, ...selector } = f.capture.selector;
			const base = { ...f.page, kind: "teaching" as const, surfaceTarget: f.page.surfaceTarget, signal: f.pageLife.signal, text, selector };
			const values = [
				{ kind: "side-message", messageId: "side-1", threadId: "thread-1", role: "assistant" },
				{ kind: "side-message", messageId: "side-2", threadId: "thread-1", role: "user" },
				{ kind: "plugin-question", messageId: "m2", pluginId: "coding-questions", questionId: "q1" },
				{ kind: "plugin-problem", messageId: "m3", pluginId: "coding-questions", problemId: "p1" },
			] as const;
			for (const source of values) {
				const value = { ...base, source: { ...source, extra: "not exposed" } };
				const before = seen.length;
				assert.equal(f.manager.selectionActionAvailability("fixture", legacy!, value), null);
				assert.equal(f.manager.tryRunSelectionAction("fixture", legacy!, value), false);
				assert.equal(seen.length, before, "the selection never reaches an unregistered predicate");
				assert.ok(f.manager.selectionActionAvailability("fixture", expanded!, value));
				assert.ok(f.manager.tryRunSelectionAction("fixture", expanded!, value, () => "**你好**"));
				assert.equal(seen.length, before + 3);
				const selection = seen.at(-1)!;
				assert.deepEqual(selection.source, source);
				assert.notEqual(selection.source, value.source);
				assert.ok(Object.isFrozen(selection.source));
				assert.equal(selection.markdown, "**你好**");
				assert.equal(selection.sessionId, f.page.sessionId);
				assert.equal(selection.surfaceTarget, f.page.surfaceTarget);
			}
			const message = { ...base, source: { kind: "message", messageId: "m1" } } as const;
			assert.ok(f.manager.selectionActionAvailability("fixture", legacy!, message));
			assert.equal(f.manager.selectionActionAvailability("fixture", expanded!, message), null);
			f.setPathname("/chat/next");
			for (const source of values) {
				assert.equal(f.manager.selectionActionAvailability("fixture", expanded!, { ...base, source }), null);
				assert.equal(f.manager.tryRunSelectionAction("fixture", expanded!, { ...base, source }), false);
			}
		} finally { await f.close(); }
	});

	it("rejects empty, duplicate, malformed and unknown selection source filters", async () => {
		let ctx!: PluginFrontendContext;
		const f = await fixture(value => { ctx = value; });
		try {
			for (const sources of [[], ["message", "message"], ["unregistered"], [null], Array(1), "message", { length: 1 }, null]) {
				assert.throws(() => ctx.registerSelectionAction(action("invalid", { sources: sources as PluginSelectionAction["sources"] })), /Plugin selection action sources/);
			}
			assert.deepEqual(f.plugins()[0]!.selectionActions, []);
		} finally { await f.close(); }
	});

	it("does not run a scoped selection hidden synchronously during action admission", async () => {
		let runs = 0;
		const f = await fixture(ctx => ctx.registerSelectionAction(action("capture", { sources: ["side-message"], run() { runs++; } })));
		try {
			const registration = f.plugins()[0]!.selectionActions[0]!;
			const { text, ...selector } = f.capture.selector;
			const value = { ...f.page, kind: "teaching" as const, text, selector, signal: f.pageLife.signal,
				source: { kind: "side-message", messageId: "side-1", threadId: "thread-1", role: "user" } } as const;
			let shown = true;
			const unsubscribe = f.manager.subscribe(() => { shown = false; });
			assert.equal(f.manager.tryRunSelectionAction("fixture", registration, value, () => { assert.fail("markdown was not admitted"); }, () => shown), false);
			unsubscribe();
			assert.equal(runs, 0);
			shown = true;
			assert.ok(f.manager.tryRunSelectionAction("fixture", registration, value, undefined, () => shown));
			assert.equal(runs, 1, "an invalidated claim released busy state");
		} finally { await f.close(); }
	});

	it("is single-flight per registration, reports accepted run errors and fences replacement/disable", async () => {
		let ctx!: PluginFrontendContext, off!: () => void, reject!: (error: Error) => void, release!: () => void;
		const seen: PluginSelection[] = [];
		let other = 0;
		const f = await fixture(value => {
			ctx = value;
			off = ctx.registerSelectionAction(action("read", { run(selection) { seen.push(selection); return new Promise<void>((_, fail) => { reject = fail; }); } }));
			ctx.registerSelectionAction(action("other", { run() { other++; } }));
		});
		try {
			const [first, second] = f.list().slice(2);
			assert.equal(first!.invoke(f.capture), true);
			assert.equal(first!.invoke(f.capture), false);
			assert.equal(first!.availability(f.capture)?.busy, true);
			assert.equal(second!.invoke(f.capture), true); assert.equal(other, 1);
			const lateRejection = reject;
			off(); assert.equal(seen[0]!.signal.aborted, true);
			ctx.registerSelectionAction(action("read", { run(selection) { seen.push(selection); return new Promise<void>(resolve => { release = resolve; }); } }));
			const replacement = f.list().at(-1)!;
			assert.equal(replacement.invoke(f.capture), true);
			lateRejection(Error("old failed")); await tick();
			assert.equal(f.plugins()[0]!.error, undefined); assert.equal(replacement.availability(f.capture)?.busy, true);
			release(); await tick(); assert.equal(replacement.availability(f.capture)?.busy, false);
			ctx.registerSelectionAction(action("broken", { async run() { throw Error("read failed"); } }));
			const broken = f.list().at(-1)!;
			assert.equal(broken.invoke(f.capture), true); await tick();
			assert.equal(f.plugins()[0]!.error, "read failed"); assert.equal(broken.availability(f.capture)?.busy, false);
			f.manager.reconcile(f.records.map(record => ({ ...record, enabled: false, status: "disabled" })));
			assert.equal(seen.at(-1)!.signal.aborted, true); assert.equal(replacement.invoke(f.capture), false);
		} finally { await f.close(); }
	});

	it("fails closed for bad predicates, reports once outside render and leaves neighboring/native actions available", async () => {
		const f = await fixture(ctx => {
			ctx.registerSelectionAction(action("throws", { visible() { throw Error("broken predicate"); }, run() { assert.fail(); } }));
			ctx.registerSelectionAction(action("malformed", { disabledLabel: () => false as unknown as string, run() { assert.fail(); } }));
			ctx.registerSelectionAction(action("async", { visible: (async () => { throw Error("async predicate"); }) as unknown as PluginSelectionAction["visible"], run() { assert.fail(); } }));
			ctx.registerSelectionAction(action("okay"));
		});
		try {
			const entries = f.list();
			let publishes = 0;
			const off = f.manager.subscribe(() => { publishes++; });
			for (let i = 0; i < 4; i++) {
				assert.equal(entries[2]!.availability(f.capture), null); assert.equal(entries[2]!.invoke(f.capture), false);
				assert.equal(entries[3]!.availability(f.capture), null); assert.equal(entries[3]!.invoke(f.capture), false);
				assert.equal(entries[4]!.availability(f.capture), null); assert.equal(entries[4]!.invoke(f.capture), false);
			}
			assert.equal(publishes, 0, "no publication during predicate rendering");
			await tick(); assert.equal(publishes, 3);
			assert.match(f.plugins()[0]!.error!, /async: visible must return a boolean/);
			assert.deepEqual(entries.filter(entry => entry.availability(f.capture)).map(entry => entry.name), ["Cite", "Ask", "okay"]);
			await tick(); assert.equal(publishes, 3); off();
		} finally { await f.close(); }
	});
});
