import assert from "node:assert/strict";
import { it } from "node:test";
import { applyOrganizationAction, folderEntries, folderEntryCheck, toggleSourceEntries, type SourceDirectory, type SourceEntrySelection } from "../src/core/index.ts";
const directory: SourceDirectory = {
	organization: { version: 1, folders: [
		{ id: "outer", name: "Outer", parentId: null, createdAt: "now" },
		{ id: "inner", name: "Inner", parentId: "outer", createdAt: "now" },
		{ id: "empty", name: "Empty", parentId: "outer", createdAt: "now" },
	], placements: { a: { folderId: "inner" }, b: { folderId: "inner" } } },
	sources: ["a", "b", "outside"].map((id) => ({ id, kind: "notes", label: id, createdAt: "now" })),
};
const none = (): SourceEntrySelection => ({ sources: new Set(), folders: new Set() });
it("folders select all nested sources and empty subfolders, independent of graph contents", () => {
	assert.deepEqual(folderEntries(directory, "outer"), { sources: ["a", "b"], folders: ["outer", "inner", "empty"] });
	const selected = toggleSourceEntries(directory, none(), "folder", "outer", true);
	assert.deepEqual([...selected.sources], ["a", "b"]);
	assert.equal(folderEntryCheck(directory, "outer", selected).checked, true);
	assert.equal(selected.sources.has("outside"), false);
	assert.deepEqual(toggleSourceEntries(directory, selected, "folder", "outer", false), none());
});
it("individual source selection rolls up checks without selecting other sources that share its nodes", () => {
	let selected = toggleSourceEntries(directory, none(), "source", "a", true);
	assert.equal(selected.sources.has("b"), false);
	assert.deepEqual(folderEntryCheck(directory, "inner", selected), { checked: false, indeterminate: true });
	selected = toggleSourceEntries(directory, selected, "source", "b", true);
	assert.equal(folderEntryCheck(directory, "inner", selected).checked, true);
	assert.deepEqual(folderEntryCheck(directory, "outer", selected), { checked: false, indeterminate: true });
	selected = toggleSourceEntries(directory, selected, "folder", "empty", true);
	assert.equal(folderEntryCheck(directory, "outer", selected).checked, true);
	selected = toggleSourceEntries(directory, selected, "source", "a", false);
	assert.equal(selected.folders.has("inner"), false); assert.equal(selected.folders.has("outer"), false);
	assert.equal(selected.folders.has("empty"), true);
});
it("a folder containing only another empty folder is fully selectable", () => {
	const emptyTree = { ...directory, sources: [], organization: { ...directory.organization, placements: {} } };
	const selected = toggleSourceEntries(emptyTree, none(), "folder", "outer", true);
	assert.equal(folderEntryCheck(emptyTree, "outer", selected).checked, true);
	assert.equal(selected.folders.size, 3);
});

it("rolls up out-of-order branches in directory order without changing a previous selection", () => {
	const tree: SourceDirectory = {
		organization: { version: 1, folders: [
			{ id: "leaf", name: "Leaf", parentId: "unit", createdAt: "now" },
			{ id: "other", name: "Other", parentId: "course", createdAt: "now" },
			{ id: "course", name: "Course", parentId: null, createdAt: "now" },
			{ id: "unit", name: "Unit", parentId: "course", createdAt: "now" },
			{ id: "empty", name: "Empty", parentId: "unit", createdAt: "now" },
		], placements: { a: { folderId: "leaf" }, b: { folderId: "other" } } },
		sources: directory.sources,
	};
	const selected = toggleSourceEntries(tree, none(), "folder", "course", true);
	assert.deepEqual([...selected.sources], ["a", "b"]);
	assert.deepEqual([...selected.folders], ["course", "leaf", "other", "unit", "empty"]);
	const next = toggleSourceEntries(tree, selected, "source", "a", false);
	assert.deepEqual([...next.folders], ["other", "empty"]);
	assert.deepEqual([...selected.sources], ["a", "b"]);
	assert.equal(folderEntryCheck(tree, "course", next).indeterminate, true);

	// Reconcile the current inventory, including changes outside the clicked branch.
	tree.organization.placements.b = { folderId: "leaf" };
	const moved = toggleSourceEntries(tree, next, "source", "a", true);
	assert.deepEqual([...moved.folders], ["other", "empty", "leaf", "unit", "course"]);
	assert.deepEqual(folderEntries(tree, "leaf").sources, ["a", "b"]);
	assert.deepEqual(folderEntryCheck(tree, "course", moved), { checked: true, indeterminate: false });
});

it("reads each placed source once when toggling one source, regardless of folder count", () => {
	let reads = 0;
	const folders = Array.from({ length: 16 }, (_, i) => ({ id: "folder-" + i, parentId: null, name: "Unit " + i, createdAt: "now" }));
	const tree: SourceDirectory = {
		organization: { version: 1, folders, placements: {
			get a() { reads++; return { folderId: "folder-1" }; },
			get b() { reads++; return { folderId: "folder-2" }; },
		} },
		sources: directory.sources,
	};
	const selected = toggleSourceEntries(tree, none(), "source", "a", true);
	assert.deepEqual([...selected.folders], ["folder-1"]);
	assert.equal(reads, 2);
});

it("a folder click reads each source placement once for selection and rollup together", () => {
	let reads = 0;
	const tree: SourceDirectory = { ...directory, organization: { ...directory.organization, placements: {
		get a() { reads++; return { folderId: "inner" }; },
		get b() { reads++; return { folderId: "inner" }; },
	} } };
	const selected = toggleSourceEntries(tree, none(), "folder", "outer", true);
	assert.deepEqual([...selected.sources], ["a", "b"]);
	assert.deepEqual([...selected.folders], ["outer", "inner", "empty"]);
	assert.equal(reads, 2, "subtree selection and rollup share the same operation's placement reads");
});

it("deep folder selection keeps directory order after reparenting a leaf and deleting the emptied branch", () => {
	const depth = 48;
	const folders = Array.from({ length: depth }, (_, i) => ({
		id: "f" + i, parentId: i === 0 ? null : "f" + (i - 1), name: "Folder " + i, createdAt: "now",
	})).reverse();
	const tree: SourceDirectory = {
		organization: { version: 1, folders, placements: { a: { folderId: "f47" }, b: { folderId: "f1" } } },
		sources: [directory.sources[1]!, directory.sources[0]!, directory.sources[2]!],
	};
	const selected = toggleSourceEntries(tree, none(), "folder", "f0", true);
	assert.deepEqual([...selected.sources], ["b", "a"]);
	assert.deepEqual([...selected.folders], ["f0", ...folders.filter(f => f.id !== "f0").map(f => f.id)]);
	const ids = new Set(tree.sources.map(source => source.id));
	const moving = applyOrganizationAction(tree.organization, { action: "move", kind: "folder", id: "f47", parentId: null }, ids, { id: "", createdAt: "" });
	const moved = { ...tree, organization: applyOrganizationAction(moving, { action: "delete-folder", id: "f46" }, ids, { id: "", createdAt: "" }) };
	assert.deepEqual(folderEntries(moved, "f0").sources, ["b"]);
	assert.deepEqual(folderEntries(moved, "f47").sources, ["a"]);
	assert.equal(folderEntries(moved, "f0").folders.includes("f46"), false);
	assert.deepEqual([...toggleSourceEntries(moved, none(), "folder", "f0", true).sources], ["b"]);
	assert.deepEqual([...selected.sources], ["b", "a"], "earlier snapshots were never mutated");
});
