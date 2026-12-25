import assert from "node:assert/strict";
import { it } from "node:test";
import {
	applyOrganizationAction,
	canMoveFolder,
	chainSourceDirectory,
	emptySourceOrganization,
	folderIsEmpty,
	folderPathOf,
	parseChatFolderTarget,
	parseOrganizationAction,
	parseSourceOrganization,
	placeChatInFolder,
	placeImportedSource,
	readSourceOrganizationSafe,
	rootFolderIdOf,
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

it("placeChatInFolder resolves folderId or root folderName with NFC case-insensitive match and deterministic createdAt/id tie-break", () => {
	const org: SourceOrganization = {
		version: 1,
		folders: [
			{ id: "sub_cafe", name: "Caf\u00e9", parentId: "other", createdAt: "2026-09-01T00:00:00Z" },
			{ id: "other", name: "Other", parentId: null, createdAt: "2026-09-01T00:00:00Z" },
			{ id: "root_b", name: "Caf\u00e9", parentId: null, createdAt: "2026-10-01T00:00:00Z" },
			{ id: "root_a", name: "cafe\u0301", parentId: null, createdAt: "2026-10-01T00:00:00Z" },
			{ id: "root_late", name: "CAF\u00c9", parentId: null, createdAt: "2026-10-02T00:00:00Z" },
		],
		placements: {},
	};
	// Matches root_a over root_b (same createdAt, id asc) and ignores subfolder sub_cafe
	const matched = placeChatInFolder(org, "c1", { folderName: "  CA\u0066E\u0301 " }, fresh);
	assert.equal(matched.placements.c1?.folderId, "root_a");
	assert.equal(matched.folders.length, org.folders.length);

	// Creates a new root folder when no root matches
	const created = placeChatInFolder(matched, "c2", { folderName: "New Subject" }, () => ({ id: "f_new", createdAt: "2026-10-05T00:00:00Z" }));
	assert.equal(created.placements.c2?.folderId, "f_new");
	assert.deepEqual(created.folders.find((f) => f.id === "f_new"), { id: "f_new", name: "New Subject", parentId: null, createdAt: "2026-10-05T00:00:00Z" });

	// By folderId (including nested folder)
	const byId = placeChatInFolder(created, "c3", { folderId: "sub_cafe" }, fresh);
	assert.equal(byId.placements.c3?.folderId, "sub_cafe");
	assert.throws(() => placeChatInFolder(created, "c4", { folderId: "missing" }, fresh), /no longer exists/);

	// parseChatFolderTarget validation
	assert.equal(parseChatFolderTarget({}), null);
	assert.equal(parseChatFolderTarget({ folderId: null }), null);
	assert.deepEqual(parseChatFolderTarget({ folderId: "f1" }), { folderId: "f1" });
	assert.deepEqual(parseChatFolderTarget({ folderName: "  Bio  " }), { folderName: "Bio" });
	assert.throws(() => parseChatFolderTarget({ folderId: "f1", folderName: "Bio" }), /not both/i);
	assert.throws(() => parseChatFolderTarget({ folderId: "" }));
	assert.throws(() => parseChatFolderTarget({ folderName: "   " }));
});

it("placeImportedSource with targetFolderId scopes importPath and manual folder reuse strictly inside targetFolderId and preserves re-import idempotency", () => {
	let state: SourceOrganization = {
		version: 1,
		folders: [
			{ id: "bio", name: "Biology", parentId: null, createdAt: "2026-10-01T00:00:00Z" },
			{ id: "phys", name: "Physics", parentId: null, createdAt: "2026-10-01T00:00:00Z" },
			// Two manual sibling folders under phys to test deterministic tie-break (createdAt asc, id asc)
			{ id: "phys_w1_b", name: "Week 1", parentId: "phys", createdAt: "2026-10-02T00:00:00Z" },
			{ id: "phys_w1_a", name: "week 1", parentId: "phys", createdAt: "2026-10-02T00:00:00Z" },
		],
		placements: {},
	};

	// 1. Import Week 1/a.md into Biology -> creates Biology/Week 1 (does NOT touch Physics's manual Week 1)
	state = placeImportedSource(state, "s_bio1", "Week 1/a.md", fresh, "bio");
	const bioW1 = state.placements.s_bio1?.folderId!;
	assert.ok(bioW1 && bioW1 !== "phys_w1_a" && bioW1 !== "phys_w1_b");
	assert.equal(state.folders.find((f) => f.id === bioW1)?.parentId, "bio");

	// 2. Import Week 1/b.md into Physics -> reuses Physics's manual phys_w1_a (NOT Biology's importPath Week 1, tie-break id asc)
	state = placeImportedSource(state, "s_phys1", "Week 1/b.md", fresh, "phys");
	assert.equal(state.placements.s_phys1?.folderId, "phys_w1_a");

	// 3. Re-import idempotency: existing placement always wins even when targetFolderId changes
	const same = placeImportedSource(state, "s_bio1", "Week 1/a.md", fresh, "phys");
	assert.equal(same, state, "existing placement is preserved unchanged on re-import");

	// 4. Bare file with targetFolderId lands directly in targetFolderId
	state = placeImportedSource(state, "s_bare", "summary.md", fresh, "bio");
	assert.equal(state.placements.s_bare?.folderId, "bio");

	// 5. Missing targetFolderId throws
	assert.throws(() => placeImportedSource(state, "s_bad", "a.md", fresh, "missing"), /no longer exists/);
});
