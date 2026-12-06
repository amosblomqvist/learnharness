/** Sidebar kind groups: pure catalog derivations for the
 *  doors, the filter tabs and the chat list's badge. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PluginInfo, PluginSessionKindSummary } from "../src/core/index.ts";
import { kindCatalog, matchesSessionFilter, sessionFilterBadge, sessionFilterLabel, sessionFilters, sidebarKindEntries, type KindCatalog } from "../components/session-kind-catalog.ts";

const plugin = (id: string, sessionKinds: PluginSessionKindSummary[], extra: Partial<PluginInfo> = {}) => ({ info: { id, origin: "community" as const, enabled: true, status: "active" as const, revision: "1", manifest: { apiVersion: 1 as const, id, name: `${id} name`, version: "1.0.0", minAppVersion: "0.4.1" }, sessionKinds, ...extra } }) as never;
const group = (row: string, action: string) => ({ id: "languages", label: "Languages", row, action });
const lesson = (code: string, name: string, suffix?: string): PluginSessionKindSummary => ({ id: `lh:${code}-lesson${suffix ? `-${suffix}` : ""}`, label: `${name} lesson`, record: "lh:repository", shape: "teaching", group: group(name, "Lesson"), badge: code.toUpperCase() });
const practice = (code: string, name: string): PluginSessionKindSummary => ({ id: `lh:${code}-practice`, label: `${name} practice`, record: "lh:repository", shape: "practice", group: group(name, "Practice"), badge: code.toUpperCase() });
const catalogOf = (...plugins: never[]): KindCatalog => kindCatalog({ plugins, recordViews: [] });
const shape = (catalog: KindCatalog) => sidebarKindEntries(catalog).map((entry) => entry.type === "kind" ? entry.kind.id : {
	group: entry.group.id, label: entry.group.label,
	rows: entry.group.rows.map((row) => ({ row: row.label, actions: row.actions.map((action) => ({ action: action.label, shape: action.shape, kinds: action.kinds.map(({ kind, variant }) => variant ? `${kind.id}=${variant}` : kind.id) })) })),
});

describe("sidebar kind groups", () => {
	it("one language: no group, its kinds stay plain doors and filter tabs", () => {
		const catalog = catalogOf(plugin("lh", [lesson("zh", "Chinese"), practice("zh", "Chinese")]));
		assert.deepEqual(shape(catalog), ["lh:zh-lesson", "lh:zh-practice"]);
		assert.deepEqual(sessionFilters(catalog), ["teach", "practice", "lh:zh-lesson", "lh:zh-practice", "all"]);
		assert.equal(sessionFilterLabel(catalog, "lh:zh-lesson"), "Lesson", "a kind drawn outside its group is named by its action, not by its row again");
		assert.equal(sessionFilterLabel(catalog, "lh:zh-practice"), "Practice");
		assert.equal(sessionFilterBadge(catalog, "lh:zh-lesson"), "ZH", "and its tab shows the kind's badge");
		assert.equal(sessionFilterBadge(catalog, "teach"), undefined);
	});

	it("a kind drawn outside its group keeps its label when the label does not repeat the row; no badge, no tab badge", () => {
		const free: PluginSessionKindSummary = { id: "lh:free", label: "Free talk", record: "lh:repository", shape: "teaching", group: group("Chinese", "Talk") };
		const catalog = catalogOf(plugin("lh", [free]));
		assert.equal(sessionFilterLabel(catalog, "lh:free"), "Free talk");
		assert.equal(sessionFilterBadge(catalog, "lh:free"), undefined);
		const plain = catalogOf(plugin("lh", [{ id: "lh:notes", label: "Chinese notes", record: "lh:repository", shape: "teaching" }]));
		assert.equal(sessionFilterLabel(plain, "lh:notes"), "Chinese notes", "a kind with no group is named by its label");
	});

	it("three languages: one group with one row per language, each with its lesson and practice action", () => {
		const catalog = catalogOf(plugin("lh", [lesson("zh", "Chinese"), practice("zh", "Chinese"), lesson("es", "Spanish"), practice("es", "Spanish"), lesson("ja", "Japanese"), practice("ja", "Japanese")]));
		const row = (name: string, code: string) => ({ row: name, actions: [{ action: "Lesson", shape: "teaching", kinds: [`lh:${code}-lesson`] }, { action: "Practice", shape: "practice", kinds: [`lh:${code}-practice`] }] });
		assert.deepEqual(shape(catalog), [{ group: "group:lh:languages", label: "Languages", rows: [row("Chinese", "zh"), row("Spanish", "es"), row("Japanese", "ja")] }]);
		assert.deepEqual(sessionFilters(catalog), ["teach", "practice", "group:lh:languages", "all"], "one tab for the group instead of one per kind");
		assert.equal(sessionFilterLabel(catalog, "group:lh:languages"), "Languages");
		for (const kind of ["lh:zh-lesson", "lh:es-practice", "lh:ja-lesson"]) assert.equal(matchesSessionFilter(kind as never, "group:lh:languages", catalog), true, kind);
		assert.equal(matchesSessionFilter("teach", "group:lh:languages", catalog), false);
		assert.equal(matchesSessionFilter("lh:fr-lesson" as never, "group:lh:languages", catalog), false, "a kind no longer registered shows under All only");
		assert.equal(matchesSessionFilter("lh:fr-lesson" as never, "all", catalog), true);
	});

	it("variants: several kinds for one row and action are numbered in plugin order, only while more than one is active", () => {
		const catalog = catalogOf(plugin("lh", [lesson("zh", "Chinese"), lesson("zh", "Chinese", "b"), lesson("zh", "Chinese", "c"), practice("zh", "Chinese"), lesson("es", "Spanish"), practice("es", "Spanish")]));
		assert.deepEqual(shape(catalog), [{ group: "group:lh:languages", label: "Languages", rows: [
			{ row: "Chinese", actions: [{ action: "Lesson", shape: "teaching", kinds: ["lh:zh-lesson=1", "lh:zh-lesson-b=2", "lh:zh-lesson-c=3"] }, { action: "Practice", shape: "practice", kinds: ["lh:zh-practice"] }] },
			{ row: "Spanish", actions: [{ action: "Lesson", shape: "teaching", kinds: ["lh:es-lesson"] }, { action: "Practice", shape: "practice", kinds: ["lh:es-practice"] }] },
		] }], "a single active variant shows no number");
	});

	it("kinds without a group stay plain doors and tabs, in plugin order around the group", () => {
		const catalog = catalogOf(
			plugin("other", [{ id: "other:notes", label: "Notes", record: "graph" }]),
			plugin("lh", [lesson("zh", "Chinese"), practice("zh", "Chinese"), lesson("es", "Spanish"), practice("es", "Spanish"), { id: "lh:free", label: "Free talk", record: "graph", badge: "FT" }]),
		);
		const entries = shape(catalog);
		assert.deepEqual(entries.map((entry) => typeof entry === "string" ? entry : entry.group), ["other:notes", "group:lh:languages", "lh:free"]);
		assert.deepEqual(sessionFilters(catalog), ["teach", "practice", "other:notes", "group:lh:languages", "lh:free", "all"]);
		assert.equal(matchesSessionFilter("other:notes" as never, "other:notes", catalog), true);
		assert.equal(matchesSessionFilter(undefined, "teach"), true, "native filters need no catalog");
		assert.equal(sessionFilterLabel(catalog, "teach"), "Teaching");
		assert.equal(sessionFilterLabel(catalog, "practice"), "Practice");
		assert.equal(sessionFilterLabel(catalog, "all"), "All");
		assert.equal(sessionFilterLabel(catalog, "gone:kind"), "gone:kind");
	});

	it("a group id belongs to its plugin: two plugins never share a group", () => {
		const other = (code: string) => ({ ...lesson(code, code), id: `two:${code}-lesson` });
		const catalog = catalogOf(plugin("lh", [lesson("zh", "Chinese"), lesson("es", "Spanish")]), plugin("two", [other("fr"), other("de")]));
		assert.deepEqual(sessionFilters(catalog), ["teach", "practice", "group:lh:languages", "group:two:languages", "all"]);
		assert.equal(matchesSessionFilter("two:fr-lesson" as never, "group:lh:languages", catalog), false);
	});
});
