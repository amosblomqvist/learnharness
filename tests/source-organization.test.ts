import assert from "node:assert/strict";
import { it } from "node:test";
import {
	applyOrganizationAction,
	canMoveFolder,
	chainSourceDirectory,
	emptySourceOrganization,
	folderIsEmpty,
	folderPathOf,
	matchesFolderFilter,
	parseOrganizationAction,
	parseSourceOrganization,
	placeImportedSource,
	readSourceOrganizationSafe,
	rootFolderIdOf,
	sourceFolderOf,
	type SourceOrganization,
} from "../src/core/source-organization.ts";
import { sourceFileLabel } from "../src/core/source-label.ts";

let sequence = 0;
const fresh = () => ({ id: `folder_${++sequence}`, createdAt: "2026-10-30T00:00:00Z" });
const apply = (state: ReturnType<typeof emptySourceOrganization>, raw: unknown, ids = ["s1", "s2"]) => {
	const action = parseOrganizationAction(raw);
	assert.notEqual(action.action, "rename-source");
	return applyOrganizationAction(state, action as Exclude<typeof action, { action: "rename-source" }>, new Set(ids), fresh());
};

it("labels remove only the final extension, retaining spelling, punctuation and ordering prefixes", () => {
	for (const [path, label] of [["notes/09_chapter3normal.md", "09_chapter3normal"], ["My_Notes.v2.pdf", "My_Notes.v2"], ["x/a-b.txt", "a-b"], [".hidden", ".hidden"], ["README", "README"]]) assert.equal(sourceFileLabel(path!), label);
});

it("chains projection hides only explicitly marked practice sources without mutating source or organization data", () => {
	const state = placeImportedSource(emptySourceOrganization(), "practice", "A/practice.md", fresh);
	const sources = [
		{ id: "practice", kind: "chat" as const, chatKind: "practice" as const, label: "Practice", createdAt: "now" },
		{ id: "teach", kind: "chat" as const, chatKind: "teach" as const, label: "Teach", createdAt: "now" },
		{ id: "legacy", kind: "chat" as const, label: "Legacy teach", createdAt: "now" },
		{ id: "notes", kind: "notes" as const, label: "Notes", createdAt: "now" },
	];
	const directory = { organization: state, sources }, before = structuredClone(directory);
	const view = chainSourceDirectory(directory);
	assert.deepEqual(view.sources.map((s) => s.id), ["teach", "legacy", "notes"]);
	assert.equal(view.organization, state); assert.deepEqual(directory, before);
	assert.equal(folderIsEmpty(view.organization, state.folders[0]!.id, new Set(sources.map((s) => s.id))), false);
});

it("folder import builds only needed ancestors, distinguishing same basenames by source ID", () => {
	let state = placeImportedSource(emptySourceOrganization(), "s1", "Course/Week 1/notes.md", fresh);
	state = placeImportedSource(state, "s2", "Course/Week 2/notes.md", fresh);
	assert.deepEqual(state.folders.map((f) => f.importPath), ["Course", "Course/Week 1", "Course/Week 2"]);
	assert.notEqual(state.placements.s1?.folderId, state.placements.s2?.folderId);
	assert.equal(state.folders[1]?.parentId, state.folders[0]?.id);
	assert.deepEqual(parseSourceOrganization(state), state);
});

it("renames/moves preserve associations and re-import preserves individual names and placements", () => {
	let state = placeImportedSource(emptySourceOrganization(), "s1", "Course/Sub/a.md", fresh);
	const root = state.folders[0]!.id, sub = state.folders[1]!.id;
	state = apply(state, { action: "rename-folder", id: sub, name: "Renamed" });
	state = apply(state, { action: "move", kind: "folder", id: sub, parentId: null });
	state = apply(state, { action: "move", kind: "source", id: "s1", parentId: root });
	state.placements.s1!.name = "My title";
	assert.equal(placeImportedSource(state, "s1", "Course/Sub/a.md", fresh), state);
	state = placeImportedSource(state, "s2", "Course/Sub/b.md", fresh);
	assert.equal(state.placements.s2?.folderId, sub);
	assert.deepEqual(state.placements.s1, { folderId: root, name: "My title" });
	assert.equal(state.folders.find((f) => f.id === sub)?.name, "Renamed");
	assert.equal(state.folders.find((f) => f.id === sub)?.parentId, null);
});

it("reusing a moved subtree does not recreate unused deleted ancestors", () => {
	let state = placeImportedSource(emptySourceOrganization(), "s1", "Course/Sub/a.md", fresh);
	const root = state.folders[0]!.id, sub = state.folders[1]!.id;
	state = apply(state, { action: "move", kind: "folder", id: sub, parentId: null });
	state = apply(state, { action: "delete-folder", id: root });
	state = placeImportedSource(state, "s2", "Course/Sub/b.md", fresh);
	assert.equal(state.folders.length, 1);
	assert.equal(state.placements.s2?.folderId, sub);
});

it("cycles and missing parents are refused; moving never changes a source key", () => {
	let state = placeImportedSource(emptySourceOrganization(), "s1", "A/B/C/a.md", fresh);
	const [a, b, c] = state.folders.map((f) => f.id);
	assert.equal(canMoveFolder(state, a!, c!), false);
	assert.equal(canMoveFolder(state, a!, a!), false);
	assert.throws(() => apply(state, { action: "move", kind: "folder", id: a, parentId: c }), /descendants/);
	assert.throws(() => apply(state, { action: "move", kind: "source", id: "s1", parentId: "missing" }), /no longer exists/);
	state = apply(state, { action: "move", kind: "source", id: "s1", parentId: b });
	assert.deepEqual(Object.keys(state.placements), ["s1"]);
});

it("only structurally empty folders can be removed; an empty source record still makes a folder nonempty", () => {
	let state = placeImportedSource(emptySourceOrganization(), "s1", "A/B/a.md", fresh);
	const a = state.folders[0]!.id, b = state.folders[1]!.id;
	assert.equal(folderIsEmpty(state, b, new Set(["s1"])), false);
	assert.throws(() => apply(state, { action: "delete-folder", id: b }), /Only empty/);
	assert.throws(() => apply(state, { action: "delete-folder", id: a }), /Only empty/);
	state = apply(state, { action: "move", kind: "source", id: "s1", parentId: null });
	state = apply(state, { action: "delete-folder", id: b });
	assert.equal(state.folders.length, 1);
	assert.equal(state.placements.s1?.folderId, null);
});

it("action validation rejects invalid shapes, but trims nonempty names like session renaming", () => {
	for (const raw of [null, [], {}, { action: "create-folder", name: "", parentId: null }, { action: "create-folder", name: "x" }, { action: "move", kind: "node", id: "x", parentId: null }, { action: "rename-source", id: "x", name: 4 }]) assert.throws(() => parseOrganizationAction(raw));
	assert.deepEqual(parseOrganizationAction({ action: "rename-source", id: "s1", name: "  New name  " }), { action: "rename-source", id: "s1", name: "New name" });
});

it("corrupt/newer organization refuses instead of silently resetting or allowing cycles", () => {
	for (const raw of [{ version: 2, folders: [], placements: {} }, { version: 1, folders: [{ id: "a", name: "A", parentId: "a", createdAt: "x" }], placements: {} }, { version: 1, folders: [], placements: { s: { folderId: "gone" } } }]) assert.throws(() => parseSourceOrganization(raw), /invalid or newer/);
});
it("rootFolderIdOf and folderPathOf resolve ancestor chains and guard against cycles and missing parents", () => {
	const org: SourceOrganization = {
		version: 1,
		folders: [
			{ id: "root", name: "Biology", parentId: null, createdAt: "2026-10-01T00:00:00Z" },
			{ id: "sub", name: "Week 1", parentId: "root", createdAt: "2026-10-02T00:00:00Z" },
			{ id: "cycA", name: "CycA", parentId: "cycB", createdAt: "2026-10-03T00:00:00Z" },
			{ id: "cycB", name: "CycB", parentId: "cycA", createdAt: "2026-10-04T00:00:00Z" },
			{ id: "dangling", name: "Dangling", parentId: "missing", createdAt: "2026-10-05T00:00:00Z" },
		],
		placements: {
			inRoot: { folderId: "root" },
			inSub: { folderId: "sub" },
			unfiled: { folderId: null },
			inCycle: { folderId: "cycA" },
			inDangling: { folderId: "dangling" },
		},
	};
	assert.equal(rootFolderIdOf(org, "inRoot"), "root");
	assert.equal(rootFolderIdOf(org, "inSub"), "root");
	assert.equal(rootFolderIdOf(org, "unfiled"), null);
	assert.equal(rootFolderIdOf(org, "absent"), null);
	assert.equal(rootFolderIdOf(org, "inCycle"), null);
	assert.equal(rootFolderIdOf(org, "inDangling"), null);

	assert.equal(folderPathOf(org, "inRoot"), "Biology");
	assert.equal(folderPathOf(org, "inSub"), "Biology/Week 1");
	assert.equal(folderPathOf(org, "unfiled"), null);
	assert.equal(folderPathOf(org, "absent"), null);
	assert.equal(folderPathOf(org, "inCycle"), null);
	assert.equal(folderPathOf(org, "inDangling"), null);
});

it("readSourceOrganizationSafe warns and falls back to empty organization on read error", () => {
	const okState = placeImportedSource(emptySourceOrganization(), "s1", "Bio/a.md", fresh);
	assert.deepEqual(readSourceOrganizationSafe({ read: () => okState }), okState);
	const warns: unknown[][] = [];
	const origWarn = console.warn;
	console.warn = (...args: unknown[]) => { warns.push(args); };
	try {
		const fallback = readSourceOrganizationSafe({ read: () => { throw new Error("corrupt"); } });
		assert.deepEqual(fallback, emptySourceOrganization());
		assert.equal(warns.length, 1);
	} finally {
		console.warn = origWarn;
	}
});

it("sourceFolderOf and matchesFolderFilter enforce exact folder_id and NFC case-insensitive segment-boundary path prefixes", () => {
	const org: SourceOrganization = {
		version: 1,
		folders: [
			{ id: "f_bio", name: "Biophysics", parentId: null, createdAt: "2026-10-01T00:00:00Z" },
			{ id: "f_aco", name: "Acoustics", parentId: "f_bio", createdAt: "2026-10-02T00:00:00Z" },
			{ id: "f_bio2", name: "Biophysics II", parentId: null, createdAt: "2026-10-03T00:00:00Z" },
			{ id: "f_biol", name: "Biology", parentId: null, createdAt: "2026-10-04T00:00:00Z" },
			{ id: "f_cafe", name: "Caf\u00e9", parentId: null, createdAt: "2026-10-05T00:00:00Z" },
			{ id: "f_notes", name: "Notes", parentId: "f_cafe", createdAt: "2026-10-06T00:00:00Z" },
			{ id: "f_cyc", name: "Loop", parentId: "f_cyc", createdAt: "2026-10-07T00:00:00Z" },
		],
		placements: {
			sBio: { folderId: "f_bio" },
			sAco: { folderId: "f_aco" },
			sBio2: { folderId: "f_bio2" },
			sBiol: { folderId: "f_biol" },
			sCafe: { folderId: "f_notes" },
			sUnfiled: { folderId: null },
			sDangling: { folderId: "f_missing" },
			sCycle: { folderId: "f_cyc" },
		},
	};
	assert.deepEqual(sourceFolderOf(org, "sBio"), { folderId: "f_bio", folderPath: "Biophysics" });
	assert.deepEqual(sourceFolderOf(org, "sAco"), { folderId: "f_aco", folderPath: "Biophysics/Acoustics" });
	assert.deepEqual(sourceFolderOf(org, "sUnfiled"), { folderId: null, folderPath: null });
	assert.deepEqual(sourceFolderOf(org, "sDangling"), { folderId: null, folderPath: null });
	assert.deepEqual(sourceFolderOf(org, "sCycle"), { folderId: null, folderPath: null });

	const match = (id: string, filter: string) => {
		const { folderId, folderPath } = sourceFolderOf(org, id);
		return matchesFolderFilter(folderId, folderPath, filter);
	};
	// Exact folder_id match
	assert.equal(match("sAco", "f_aco"), true);
	assert.equal(match("sBio", "f_aco"), false);
	assert.equal(match("sBio", "f_bio"), true);
	assert.equal(match("sAco", "f_bio"), false);
	// Prefix match with segment boundaries
	assert.equal(match("sBio", "Biophysics"), true);
	assert.equal(match("sAco", "Biophysics"), true);
	assert.equal(match("sAco", "BIOPHYSICS/"), true);
	assert.equal(match("sAco", "biophysics/acoustics"), true);
	assert.equal(match("sBio2", "Biophysics"), false);
	assert.equal(match("sBiol", "Bio"), false);
	assert.equal(match("sBio", "Bio"), false);
	// NFC + case-insensitive
	assert.equal(match("sCafe", "cafe\u0301"), true);
	assert.equal(match("sCafe", "CAFE\u0301/notes"), true);
	// Unfiled / blank / slash-only filters never match
	assert.equal(match("sUnfiled", "Biophysics"), false);
	assert.equal(match("sBio", "   "), false);
	assert.equal(match("sBio", "///"), false);
});
