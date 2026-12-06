import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createCiteAction } from "../components/citation-actions.ts";
import { createSideQuestionActions } from "../components/side-thread.tsx";
import { selectionActionsFor, toPluginSelection } from "../components/selection-action-registry.tsx";
import { selectionActionKey } from "../components/selection-toolbar.tsx";
import type { CapturedSelection } from "../components/selection-text.ts";
import type { FrontendPlugin } from "../components/plugin-manager.ts";
import type { PluginInfo, PluginSelection, PluginSelectionAction } from "../src/core/index.ts";

const capture = {
	messageId: "m1", range: { marker: "live range" } as unknown as Range,
	selector: { text: "你好", start: 4, end: 6, prefix: "say ", suffix: " now" },
} satisfies CapturedSelection;
const session = { sessionId: "chat-1", kind: "teaching" as const };
const cite = () => createCiteAction({ chatId: "c", composer: () => null, openEditor: () => {} });
const ask = () => createSideQuestionActions({ open: () => {} });

function plugin(id: string, selectionActions: PluginSelectionAction[], over: Partial<FrontendPlugin> = {}): FrontendPlugin {
	const info: PluginInfo = { id, origin: "community", enabled: true, status: "active", revision: "1" };
	return { info, phase: "active", views: [], actions: [], placements: [], actionBusy: [], busy: false, selectionActions, ...over };
}
const action = (id: string, over: Partial<PluginSelectionAction> = {}): PluginSelectionAction => ({ id, label: id.toUpperCase(), run() {}, ...over });
type Runner = (pluginId: string, action: PluginSelectionAction, selection: PluginSelection) => boolean;
function build(plugins: FrontendPlugin[], run: Runner = () => true) {
	return selectionActionsFor({ core: [cite(), ...ask()], plugins, ...session, run });
}
const silenced = <T>(body: (errors: unknown[][]) => T): T => {
	const errors: unknown[][] = [];
	const original = console.error;
	console.error = (...args: unknown[]) => { errors.push(args); };
	try { return body(errors); } finally { console.error = original; }
};

describe("selectionActionsFor", () => {
	it("lists the core actions first, Cite then Ask, all owned by core", () => {
		const actions = build([]);
		assert.deepEqual(actions.map((item) => item.id), ["cite", "side-ask"]);
		assert.deepEqual(actions.map((item) => item.owner), ["core", "core"]);
	});

	it("orders plugin actions after core, by plugin order then registration order", () => {
		const actions = build([plugin("b-plugin", [action("one"), action("two")]), plugin("a-plugin", [action("three")])]);
		assert.deepEqual(actions.map(selectionActionKey), [
			"core/cite", "core/side-ask", "plugin/b-plugin/one", "plugin/b-plugin/two", "plugin/a-plugin/three",
		]);
	});

	it("leaves out disabled and inactive plugins", () => {
		const actions = build([
			plugin("off", [action("x")], { info: { id: "off", origin: "community", enabled: false, status: "disabled", revision: "1" } }),
			plugin("loading", [action("y")], { phase: "loading" }),
			plugin("broken", [action("z")], { phase: "error" }),
			plugin("on", [action("w")]),
		]);
		assert.deepEqual(actions.map(selectionActionKey).slice(2), ["plugin/on/w"]);
	});

	it("a plugin action named cite does not collide with core Cite", () => {
		const keys = build([plugin("core", [action("cite")])]).map(selectionActionKey);
		assert.equal(new Set(keys).size, keys.length);
	});
});

describe("toPluginSelection", () => {
	it("gives a deep-frozen copy with no page range", () => {
		const selection = toPluginSelection(capture, session);
		assert.deepEqual(selection, {
			text: "你好", source: { kind: "message", messageId: "m1" },
			selector: { start: 4, end: 6, prefix: "say ", suffix: " now" }, sessionId: "chat-1", kind: "teaching",
		});
		assert.ok(Object.isFrozen(selection) && Object.isFrozen(selection.source) && Object.isFrozen(selection.selector));
		assert.equal("range" in selection, false);
	});
});

describe("plugin selection action adapter", () => {
	const only = (pluginAction: PluginSelectionAction, run?: Runner) =>
		build([plugin("fixture", [pluginAction])], run).at(-1)!;

	it("defaults ariaLabel to label and passes the frozen selection to the predicates", () => {
		const seen: PluginSelection[] = [];
		const adapted = only(action("read", {
			label: "Read aloud",
			visible: (selection) => { seen.push(selection); return true; },
			disabledLabel: (selection) => { seen.push(selection); return selection.text.length > 1 ? "Shorten selection" : null; },
		}));
		assert.equal(adapted.ariaLabel, "Read aloud");
		assert.deepEqual(adapted.owner, { pluginId: "fixture" });
		assert.equal(adapted.visible(capture), true);
		assert.equal(adapted.disabledLabel?.(capture), "Shorten selection");
		assert.ok(seen.length >= 2);
		assert.ok(seen.every((selection) => Object.isFrozen(selection) && !("range" in selection)));
	});

	it("a throwing visible or disabledLabel hides the button and logs", () => {
		silenced((errors) => {
			assert.equal(only(action("a", { visible: () => { throw new Error("visible broke"); } })).visible(capture), false);
			assert.equal(only(action("b", { disabledLabel: () => { throw new Error("label broke"); } })).visible(capture), false);
			assert.equal(errors.length, 2);
		});
	});

	it("a click hands the plugin action and a frozen selection to the runner, and returns its answer", () => {
		const calls: Array<[string, string, PluginSelection]> = [];
		const pluginAction = action("read");
		const runner: Runner = (pluginId, item, selection) => { calls.push([pluginId, item.id, selection]); return false; };
		assert.equal(only(pluginAction, runner).onSelect(capture), false);
		assert.equal(calls.length, 1);
		const [pluginId, id, selection] = calls[0]!;
		assert.deepEqual([pluginId, id, selection.text], ["fixture", "read", "你好"]);
		assert.ok(Object.isFrozen(selection) && !("range" in selection));
	});

	it("only a nonempty string disables; other values leave the button enabled", () => {
		for (const value of [false, "", 0, undefined, null] as unknown as string[]) {
			const adapted = only(action("a", { disabledLabel: () => value }));
			assert.equal(adapted.disabledLabel?.(capture) ?? null, null, String(value));
			assert.equal(adapted.visible(capture), true);
		}
	});

	it("logs a throwing predicate once per action, not on every selection change", () => {
		silenced((errors) => {
			const broken = action("a", { visible: () => { throw new Error("visible broke"); } });
			for (let i = 0; i < 5; i++) build([plugin("fixture", [broken])]).at(-1)!.visible(capture);
			assert.equal(errors.length, 1);
		});
	});

	it("keeps one icon component per action across rebuilds", () => {
		const iconed = action("a", { icon: "<svg></svg>" });
		assert.equal(build([plugin("fixture", [iconed])]).at(-1)!.icon, build([plugin("fixture", [iconed])]).at(-1)!.icon);
	});
});
