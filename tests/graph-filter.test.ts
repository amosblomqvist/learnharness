import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	EMPTY_GRAPH_FILTER,
	GRAPH_FILTER_NOTES_FOLDER_ID,
	GRAPH_FILTER_UNASSIGNED_TOPIC_ID,
	computeGraphFilterVisibleIds,
	isGraphFilterActive,
	sanitizeGraphFilter,
	type GraphFilter,
} from "../src/core/graph-filter.ts";

const node = (id: string, createdAt = "2026-01-01T00:00:00.000Z") => ({ id, createdAt });
const snapshot = {
	nodes: [
		node("n_1", "2026-01-01T00:00:00.000Z"),
		node("n_2", "2026-03-01T00:00:00.000Z"),
		node("n_3", "2026-06-01T00:00:00.000Z"),
		node("n_4", "2026-09-01T00:00:00.000Z"),
		node("arg_1", "2026-06-02T00:00:00.000Z"),
		node("arg_2", "2026-09-02T00:00:00.000Z"),
	],
	nodeSessions: {
		n_1: ["chatA"],
		n_2: ["chatB"],
		n_3: ["chatA", "src_x"],
		n_4: ["src_x"],
		arg_1: ["chatA"],
		arg_2: ["src_x"],
	},
	chains: [
		{ id: "arg_1", premises: ["n_1", "n_2"], conclusion: "n_3" },
		{ id: "arg_2", premises: ["n_3", "n_4"], conclusion: "n_1" },
	],
};
const org = {
	folders: [
		{ id: "f_root", parentId: null },
		{ id: "f_child", parentId: "f_root" },
		{ id: "f_other", parentId: null },
	],
	placements: {
		chatA: { folderId: "f_child" },
		chatB: { folderId: "f_other" },
		chatLoose: { folderId: null },
	},
};
const topics = {
	topics: [
		{ id: "tp_a", members: ["n_1", "n_2"] },
		{ id: "tp_b", members: ["n_3"] },
	],
	unassigned: ["n_4"],
};
const run = (patch: Partial<GraphFilter>) => {
	const out = computeGraphFilterVisibleIds(snapshot, { ...EMPTY_GRAPH_FILTER, ...patch }, org, topics);
	return out === null ? null : [...out].sort();
};

describe("graph filter", () => {
	it("returns null when inactive", () => {
		assert.equal(isGraphFilterActive(EMPTY_GRAPH_FILTER), false);
		assert.equal(run({}), null);
	});

	it("folder criterion includes descendant folders", () => {
		assert.deepEqual(run({ folders: ["f_root"] }), ["arg_1", "n_1", "n_3"]);
		assert.deepEqual(run({ folders: ["f_other"] }), ["n_2"]);
	});

	it("notes pseudo-folder matches notes sources", () => {
		assert.deepEqual(run({ folders: [GRAPH_FILTER_NOTES_FOLDER_ID] }), ["arg_2", "n_3", "n_4"]);
	});

	it("ORs within folders including the notes pseudo-folder", () => {
		assert.deepEqual(run({ folders: ["f_other", GRAPH_FILTER_NOTES_FOLDER_ID] }), ["arg_2", "n_2", "n_3", "n_4"]);
	});

	it("chat criterion matches specific chats; unplaced chats only via chats", () => {
		assert.deepEqual(run({ chats: ["chatB"] }), ["n_2"]);
		assert.deepEqual(run({ chats: ["chatA", "chatB"] }), ["arg_1", "n_1", "n_2", "n_3"]);
		assert.deepEqual(run({ folders: ["f_root", "f_other"], chats: ["chatLoose"] }), []);
	});

	it("node with several sources matches if at least one does", () => {
		assert.ok(run({ chats: ["chatA"] })!.includes("n_3"));
		assert.ok(run({ chats: ["src_x"] })!.includes("n_3"));
	});

	it("source kind criterion", () => {
		assert.deepEqual(run({ sourceKinds: ["notes"] }), ["arg_2", "n_3", "n_4"]);
		assert.deepEqual(run({ sourceKinds: ["chat"] }), ["arg_1", "n_1", "n_2", "n_3"]);
		assert.equal(run({ sourceKinds: ["chat", "notes"] })!.length, 6);
	});

	it("node kind criterion", () => {
		assert.deepEqual(run({ nodeKinds: ["implication"] }), ["arg_1", "arg_2"]);
		assert.deepEqual(run({ nodeKinds: ["proposition"] }), ["n_1", "n_2", "n_3", "n_4"]);
	});

	it("topic criterion matches members and unassigned", () => {
		assert.deepEqual(run({ topics: ["tp_b"] }), ["arg_2", "n_3"]);
		assert.deepEqual(run({ topics: [GRAPH_FILTER_UNASSIGNED_TOPIC_ID] }), ["n_4"]);
		assert.deepEqual(run({ topics: ["tp_b", GRAPH_FILTER_UNASSIGNED_TOPIC_ID], nodeKinds: ["proposition"] }), ["n_3", "n_4"]);
	});

	it("implication nodes follow their cluster attachment, else are unassigned", () => {
		assert.deepEqual(run({ topics: ["tp_a"] }), ["arg_1", "n_1", "n_2"]);
		assert.deepEqual(run({ topics: ["tp_b"], nodeKinds: ["implication"] }), ["arg_2"]);
		assert.deepEqual(run({ topics: [GRAPH_FILTER_UNASSIGNED_TOPIC_ID], nodeKinds: ["implication"] }), []);
	});

	it("an implication with no topic-assigned premises is unassigned", () => {
		const out = computeGraphFilterVisibleIds(
			snapshot,
			{ ...EMPTY_GRAPH_FILTER, topics: [GRAPH_FILTER_UNASSIGNED_TOPIC_ID], nodeKinds: ["implication"] },
			org,
			{ topics: [{ id: "tp_x", members: ["n_4"] }], unassigned: [] },
		);
		assert.deepEqual([...out!].sort(), ["arg_1"]);
	});

	it("nodes in no topic count as unassigned", () => {
		const out = computeGraphFilterVisibleIds(
			snapshot,
			{ ...EMPTY_GRAPH_FILTER, topics: [GRAPH_FILTER_UNASSIGNED_TOPIC_ID], nodeKinds: ["proposition"] },
			org,
			{ topics: [{ id: "tp_a", members: ["n_1"] }], unassigned: [] },
		);
		assert.deepEqual([...out!].sort(), ["n_2", "n_3", "n_4"]);
	});

	it("date range uses createdAt", () => {
		assert.deepEqual(run({ since: Date.parse("2026-06-01T00:00:00.000Z") }), ["arg_1", "arg_2", "n_3", "n_4"]);
		assert.deepEqual(run({ since: Date.parse("2027-01-01T00:00:00.000Z") }), []);
	});

	it("ANDs between criteria", () => {
		assert.deepEqual(run({ folders: ["f_root"], nodeKinds: ["proposition"] }), ["n_1", "n_3"]);
		assert.deepEqual(run({ folders: ["f_root"], chats: ["chatB"] }), []);
		assert.deepEqual(
			run({ sourceKinds: ["notes"], topics: ["tp_b"], since: Date.parse("2026-05-01T00:00:00.000Z") }),
			["arg_2", "n_3"],
		);
	});

	it("intersects with a text-search predicate", () => {
		const visible = computeGraphFilterVisibleIds(snapshot, { ...EMPTY_GRAPH_FILTER, chats: ["chatA"] }, org, topics)!;
		const textHits = new Set(["n_1", "n_4"]);
		assert.deepEqual([...visible].filter((id) => textHits.has(id)), ["n_1"]);
	});
});

describe("sanitizeGraphFilter", () => {
	it("drops malformed input", () => {
		for (const bad of [null, undefined, 5, "x", [], { folders: "a", since: "now" }]) {
			assert.deepEqual(sanitizeGraphFilter(bad), EMPTY_GRAPH_FILTER);
		}
		assert.deepEqual(
			sanitizeGraphFilter({
				folders: ["a", 1, "", "a"],
				sourceKinds: ["chat", "bogus"],
				nodeKinds: ["implication", 3],
				since: Number.NaN,
			}),
			{ ...EMPTY_GRAPH_FILTER, folders: ["a"], sourceKinds: ["chat"], nodeKinds: ["implication"] },
		);
	});

	it("keeps well-formed input", () => {
		const f: GraphFilter = {
			folders: ["f1", GRAPH_FILTER_NOTES_FOLDER_ID],
			chats: ["c1"],
			topics: ["tp_a", GRAPH_FILTER_UNASSIGNED_TOPIC_ID],
			sourceKinds: ["notes"],
			nodeKinds: ["proposition"],
			since: 1000,
		};
		assert.deepEqual(sanitizeGraphFilter(JSON.parse(JSON.stringify(f))), f);
	});

	it("prunes stale ids but keeps pseudo entries", () => {
		const out = sanitizeGraphFilter(
			{
				folders: ["f1", "gone", GRAPH_FILTER_NOTES_FOLDER_ID],
				chats: ["c1", "gone"],
				topics: ["tp_a", "gone", GRAPH_FILTER_UNASSIGNED_TOPIC_ID],
				since: 5,
			},
			{ folders: ["f1"], chats: ["c1"], topics: ["tp_a"] },
		);
		assert.deepEqual(out, {
			...EMPTY_GRAPH_FILTER,
			folders: ["f1", GRAPH_FILTER_NOTES_FOLDER_ID],
			chats: ["c1"],
			topics: ["tp_a", GRAPH_FILTER_UNASSIGNED_TOPIC_ID],
			since: 5,
		});
	});

	it("skips criteria whose backing data is unavailable", () => {
		const f = { ...EMPTY_GRAPH_FILTER, folders: ["f_root"], topics: ["tp_a"], nodeKinds: ["proposition" as const] };
		const none = { folders: false, chats: false, topics: false };
		const out = (a: typeof none) => {
			const v = computeGraphFilterVisibleIds(snapshot, f, org, topics, a);
			return v === null ? null : [...v].sort();
		};
		assert.deepEqual(out(none), ["n_1", "n_2", "n_3", "n_4"]);
		assert.deepEqual(out({ ...none, folders: true }), ["n_1", "n_3"]);
		assert.deepEqual(out({ ...none, topics: true }), ["n_1", "n_2"]);
		const onlyData = { ...EMPTY_GRAPH_FILTER, chats: ["chatA"], folders: ["f_root"] };
		assert.equal(computeGraphFilterVisibleIds(snapshot, onlyData, org, topics, none), null);
	});

	it("reads nodeSessions and placements by own property", () => {
		const snap = { nodes: [node("constructor"), node("n_1")], nodeSessions: { n_1: ["chatA"] }, chains: [] };
		const out = computeGraphFilterVisibleIds(snap, { ...EMPTY_GRAPH_FILTER, chats: ["chatA"] }, org, topics);
		assert.deepEqual([...out!], ["n_1"]);
		const o2 = { folders: org.folders, placements: { chatA: { folderId: "f_root" } } };
		const s2 = { nodes: [node("n_1")], nodeSessions: { n_1: ["toString"] }, chains: [] };
		assert.deepEqual([...computeGraphFilterVisibleIds(s2, { ...EMPTY_GRAPH_FILTER, folders: ["f_root"] }, o2, topics)!], []);
	});

	it("expands folders linearly and terminates on cycles", () => {
		const cyc = {
			folders: [
				{ id: "a", parentId: "b" },
				{ id: "b", parentId: "a" },
				{ id: "c", parentId: "b" },
			],
			placements: { chatA: { folderId: "c" } },
		};
		const out = computeGraphFilterVisibleIds(snapshot, { ...EMPTY_GRAPH_FILTER, folders: ["a"] }, cyc, topics);
		assert.deepEqual([...out!].sort(), ["arg_1", "n_1", "n_3"]);
	});

	it("keeps the persisted pseudo-id values", () => {
		assert.equal(GRAPH_FILTER_NOTES_FOLDER_ID, "__notes__");
		assert.equal(GRAPH_FILTER_UNASSIGNED_TOPIC_ID, "__unassigned__");
	});
});
