import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { ChainTableBody } from "../components/chain-table.tsx";
import { DeleteSourceBody } from "../components/delete-source-dialog.tsx";
import { sourceNameMatches } from "../components/source-folder-tree.tsx";
import { indexSourceFolders, type GraphNode, type SourceDirectory } from "../src/core/index.ts";
const directory: SourceDirectory = {
	organization: { version: 1, folders: [
		{ id: "f1", name: "Course", parentId: null, createdAt: "2026-10-30" },
		{ id: "f2", name: "Week", parentId: "f1", createdAt: "2026-10-30" },
		{ id: "empty", name: "Empty", parentId: null, createdAt: "2026-10-30" },
	], placements: { notes: { folderId: "f2", name: "Named book" } } },
	sources: [
		{ id: "chat", kind: "chat", label: "Not yet extracted", createdAt: "2026-10-29" },
		{ id: "notes", kind: "notes", label: "Named book", filePath: "Course/Week/original.pdf", createdAt: "2026-10-29" },
	],
};
const nodes: GraphNode[] = ["a", "b"].map((id) => ({ id, name: id, statement: id, aliases: [], provenance: [{ chatId: "notes", messageId: "m" }], createdAt: "2026-10-29" }));
const base: Parameters<typeof ChainTableBody>[0] = {
	nodes: [], chains: [], sessions: {}, fileSources: {}, query: "", onQuery() {}, sort: { col: "name", dir: 1 }, onSort() {}, selection: new Set(),
	expandedClusters: new Set(), expandedChains: new Set(), onToggleCluster() {}, onToggleChain() {}, onToggleNodes() {}, onClear() {}, onDelete() {}, onClose() {},
	directory, onOrganizationChange: async () => {},
};
const render = (props: Partial<typeof base> = {}) => renderToStaticMarkup(<ChainTableBody {...base} {...props} />);

it("source inventory includes unextracted chats and zero-graph imported books; only real folders use folder icons", () => {
	const html = render({ expandedClusters: new Set(["f1", "f2"]) });
	assert.match(html, /Not yet extracted/); assert.match(html, /Named book/); assert.doesNotMatch(html, /original.pdf/);
	assert.match(html, /lucide-book/); assert.match(html, /lucide-folder/);
	assert.match(html, /data-testid="add-source-folder"/); assert.match(html, /data-testid="source-root-drop"/);
	assert.doesNotMatch(html, /Top level/);
	assert.match(html, /data-testid="folder-thread-f1"[^>]*style="left:37px"/);
	assert.match(html, /data-testid="folder-thread-f2"[^>]*style="left:73px"/);
	assert.match(html, /data-testid="source-separator-notes"[^>]*style="left:1px"/);
	assert.match(html, /data-testid="folder-separator-f2"[^>]*style="left:37px"/);
	assert.match(html, /data-testid="folder-icon-f2"[^>]*aria-expanded="true"/);
	assert.match(html, /data-testid="source-icon-notes"[^>]*aria-expanded="false"/);
	assert.match(html, /data-testid="cluster-group-notes"[^>]*style="margin-left:72px"/);
	assert.doesNotMatch(html, /No matching chains/);
});
it("nested folders aggregate unique graph member counts, keep three-column sorting and expose root placement", () => {
	const html = render({ nodes, expandedClusters: new Set(["f1", "f2", "notes"]), selectedSources: new Set(["notes"]), selectedFolders: new Set(["f1", "f2"]) });
	assert.match(html, /data-testid="folder-checkbox-f1"[^>]*checked/); assert.match(html, /data-testid="folder-checkbox-f2"[^>]*checked/);
	assert.match(html, /data-testid="sort-name"/); assert.match(html, /data-testid="sort-props"/); assert.match(html, /data-testid="sort-created"/);
	assert.match(html, /lucide-book-open/); assert.match(html, /draggable="true"/);
});
it("collapsed folders have no dangling rail; an open folder's rail runs to its bottom rule and a rule heads its contents", () => {
	assert.doesNotMatch(render(), /data-testid="folder-thread-|data-testid="folder-head-separator-/);
	const html = render({ expandedClusters: new Set(["f1"]) });
	assert.match(html, /data-testid="folder-thread-f1"[^>]*bottom-0[^>]*top-\[23px\]/);
	assert.doesNotMatch(html, /data-testid="folder-thread-f2"/);
	assert.match(html, /data-testid="folder-head-separator-f1"[^>]*bottom-\[-1px\][^>]*style="left:37px"/, "starts at the rail, in the folder row's border pixel");
	assert.doesNotMatch(html, /data-testid="folder-head-separator-f2"/);
	const nested = render({ expandedClusters: new Set(["f1", "f2"]) });
	assert.match(nested, /data-testid="folder-head-separator-f2"[^>]*style="left:73px"/);
	// Sources' chain rails keep the checkbox bracket (chains carry no rules).
	assert.match(render({ nodes, chains: [{ id: "c1", premises: ["a"], conclusion: "b", provenance: [{ chatId: "notes", messageId: "m" }], createdAt: "2026-10-29" }], expandedClusters: new Set(["f1", "f2", "notes"]) }), /data-testid="cluster-thread-notes"[^>]*bottom-\[8px\]/);
});
it("shared presentation preserves deep folder rows, direct controls and native guide/column geometry", () => {
	const deepDirectory: SourceDirectory = {
		...directory,
		organization: {
			...directory.organization,
			folders: [...directory.organization.folders,
				{ id: "f3", name: "Section", parentId: "f2", createdAt: "2026-10-30" },
				{ id: "f4", name: "Topic", parentId: "f3", createdAt: "2026-10-30" },
			],
			placements: { notes: { folderId: "f4", name: "Named book" } },
		},
	};
	const { document } = parseHTML(render({ directory: deepDirectory, expandedClusters: new Set(["f1", "f2", "f3", "f4"]) }));
	for (const [depth, id] of ["f1", "f2", "f3", "f4"].entries()) {
		const row = document.querySelector<HTMLElement>(`[data-testid="folder-row-${id}"]`)!;
		assert.equal(row.tagName, "DIV");
		assert.equal(row.getAttribute("data-chain-nav-row"), JSON.stringify(["folder", id]));
		assert.equal(row.getAttribute("data-chain-nav-depth"), String(depth));
		assert.equal(row.style.paddingLeft, `${12 + depth * 36}px`);
		assert.equal(document.querySelector(`[data-testid="folder-checkbox-${id}"]`)?.parentElement, row);
		const disclosure = document.querySelector(`[data-testid="folder-toggle-${id}"]`)!;
		assert.equal(disclosure.parentElement, row);
		assert.equal(disclosure.getAttribute("aria-expanded"), "true");
		assert.doesNotMatch(disclosure.outerHTML, /rounded|transition-|hover:/);
		assert.equal(row.querySelectorAll(":scope > .w-14").length, 1);
		assert.equal(row.querySelectorAll(":scope > .w-20").length, 1);
		assert.equal(document.querySelector<HTMLElement>(`[data-testid="folder-thread-${id}"]`)?.style.left, `${37 + depth * 36}px`);
	}
	assert.equal(document.querySelector<HTMLElement>('[data-testid="cluster-group-notes"]')?.style.marginLeft, "144px");
});

it("re-import record dates do not change existing graph groups' Created dates", () => {
	const newer = { ...directory, sources: directory.sources.map((s) => s.id === "notes" ? { ...s, createdAt: "2099-01-01" } : s) };
	const html = render({ nodes, directory: newer, expandedClusters: new Set(["f1", "f2"]) });
	assert.doesNotMatch(html, /2099-01-01/);
	assert.match(html, /2026-10-29/);
});
it("folder selection means all its graph contents even while a search hides some rows", () => {
	const html = render({ selectMode: true, nodes, query: "a", expandedClusters: new Set(["f1", "f2"]), selection: new Set(["a"]) });
	const checkbox = html.split('data-testid="folder-checkbox-f1"')[0]!.split("<input").at(-1)!;
	assert.doesNotMatch(checkbox, /checked/);
	assert.match(html, />2<\/span>/, "full folder count, not only matched node a");
});
it("empty folder selection enables Delete outside practice, and practice never selects organizational folders", () => {
	const html = render({ selectedFolders: new Set(["empty"]) });
	assert.match(html, /1 folder/); assert.match(html, /data-testid="chain-delete"/);
	const practice = render({ selectMode: true });
	assert.match(practice, /data-testid="folder-checkbox-empty"[^>]*disabled|disabled=""[^>]*data-testid="folder-checkbox-empty"/);
	assert.doesNotMatch(practice, /data-testid="chain-delete"/);
});
it("ordinary browsing offers source/folder checks, including empty ones, but only practice offers fine-grained node checks", () => {
	const html = render({ nodes, expandedClusters: new Set(["f1", "f2", "notes"]), expandedChains: new Set(["a", "b"]) });
	assert.doesNotMatch(html, /data-testid="(?:prop|chain)-checkbox-/);
	for (const id of ["cluster-checkbox-chat", "cluster-checkbox-notes", "folder-checkbox-f1", "folder-checkbox-f2", "folder-checkbox-empty"]) {
		const tag = html.match(new RegExp(`<input[^>]*data-testid="${id}"[^>]*>`))?.[0];
		assert.ok(tag, id); assert.doesNotMatch(tag, /disabled/, id);
	}
	const practice = render({ selectMode: true, nodes, expandedClusters: new Set(["f1", "f2", "notes"]), expandedChains: new Set(["a", "b"]) });
	assert.match(practice, /data-testid="chain-checkbox-a"/); assert.match(practice, /data-testid="prop-checkbox-a"/);
});
it("source and folder names are searchable without needing any extracted nodes", () => {
	assert.equal(sourceNameMatches(indexSourceFolders(directory), "notes", "Named book", "Course"), true);
	assert.equal(sourceNameMatches(indexSourceFolders(directory), "notes", "Named book", "Named"), true);
	assert.equal(sourceNameMatches(indexSourceFolders(directory), "notes", "Named book", "xyzxyz"), false);
	assert.match(render({ query: "Not yet" }), /Not yet extracted/);
});
for (const [kind, projection] of [
	["practice", { chatKind: "practice" }],
	["no-record", { chatKind: "fixture:unrecorded", hasRecord: false }],
] as const) it(`both trees hide empty and graph-backed ${kind} sources without suppressing their shared premises in visible sources`, () => {
	const sessions = { hidden: "Hidden source", "hidden-empty": "Hidden empty source" };
	const withHidden: SourceDirectory = { ...directory, sources: [...directory.sources,
		...Object.entries(sessions).map(([id, label]) => ({ id, kind: "chat" as const, ...projection, label, createdAt: "2026-10-29" })),
	] };
	const shared: GraphNode = { ...nodes[0]!, id: "historical", provenance: [{ chatId: "hidden", messageId: "m" }] };
	const hiddenOnly: GraphNode = { ...shared, id: "hidden-only" };
	const chains = [{ id: "arg_visible", premises: [shared.id], conclusion: "a", provenance: [{ chatId: "notes", messageId: "m" }], createdAt: "2026-10-29" }];
	for (const selectMode of [false, true]) {
		for (const query of ["", "Hidden", "historical", "Course"]) {
			const html = render({ selectMode, query, directory: withHidden, sessions, nodes: [...nodes, shared, hiddenOnly], chains, expandedClusters: new Set(["f1", "f2", "notes", "hidden"]), expandedChains: new Set(["arg_visible"]) });
			assert.doesNotMatch(html, /cluster-group-hidden|cluster-checkbox-hidden|source-icon-hidden|Hidden source|Hidden empty source/);
			assert.match(html, /3 chains · 4 nodes/, "graph-wide counts still describe stored knowledge, not only visible sources");
			if (!query) { assert.match(html, /chain-row-arg_visible/); assert.match(html, /prop-row-historical/); assert.match(html, /data-testid="folder-checkbox-f1"/); }
			assert.doesNotMatch(html, /prop-row-hidden-only|chain-row-hidden-only/);
		}
	}
});
it("empty names and book icons use stronger matching dimming in both trees and expansion states, without dimming folders or disabling rows", () => {
	for (const selectMode of [false, true]) for (const open of [false, true]) {
		const { document } = parseHTML(render({ selectMode, nodes, expandedClusters: new Set(["f1", "f2", ...(open ? ["chat", "notes"] : [])]) }));
		const empty = document.querySelector('[data-testid="cluster-checkbox-chat"]')!.closest('[data-chain-nav-row]')!;
		const populated = document.querySelector('[data-testid="cluster-checkbox-notes"]')!.closest('[data-chain-nav-row]')!;
		assert.match(empty.querySelector('[title="Rename"]')!.className, /text-muted-foreground\/60/);
		const emptyIcon = empty.querySelector('[data-source-icon]')!;
		assert.equal(emptyIcon.classList.contains("text-muted-foreground/60"), true);
		assert.equal(emptyIcon.getAttribute("aria-expanded"), String(open));
		assert.equal(emptyIcon.querySelector("svg")!.classList.contains("lucide-book-open"), open);
		assert.equal(populated.querySelector('[data-source-icon]')!.classList.contains("text-muted-foreground/60"), false);
		assert.doesNotMatch(populated.querySelector('[title="Rename"]')!.className, /text-muted-foreground/);
		assert.doesNotMatch(empty.className, /opacity-|text-muted-foreground/);
		assert.equal(empty.getAttribute("draggable"), "true");
		if (!selectMode) assert.equal(empty.querySelector("input")!.hasAttribute("disabled"), false);
		const folderName = document.querySelector('[data-testid="folder-row-f1"] [title="Rename"]')!;
		assert.doesNotMatch(folderName.className, /text-muted-foreground/);
		assert.equal(document.querySelector('[data-testid="folder-icon-f1"]')!.classList.contains("text-muted-foreground/60"), false);
		const filtered = parseHTML(render({ selectMode, nodes, query: "Named book" })).document;
		const name = filtered.querySelector('[data-testid="cluster-checkbox-notes"]')!.closest('[data-chain-nav-row]')!.querySelector('[title="Rename"]')!;
		assert.doesNotMatch(name.className, /text-muted-foreground/);
	}
	const readOnly = parseHTML(render({ onOrganizationChange: undefined })).document;
	assert.match(readOnly.querySelector('[data-testid="cluster-checkbox-chat"]')!.closest('[data-chain-nav-row]')!.textContent!, /Not yet extracted/);
	assert.match(readOnly.querySelector('[data-testid="cluster-checkbox-chat"]')!.closest('[data-chain-nav-row]')!.innerHTML, /text-sm font-medium text-muted-foreground\/60/);
});

it("source confirmation explains shared-node survival and makes conversation deletion an unchecked opt-in", () => {
	const html = renderToStaticMarkup(<DeleteSourceBody sources={directory.sources} folders={[]} deleteSessions={false} onDeleteSessions={() => {}} busy={false} failure="" onClose={() => {}} onRun={() => {}} />);
	assert.match(html, /Knowledge supported by other sources survives/); assert.match(html, /can be extracted again/);
	assert.match(html, /graph contributions and extraction coverage are cleared/); assert.match(html, /Also delete the 1 selected session/);
	assert.doesNotMatch(html.match(/<input[^>]+>/)?.[0] ?? "", /checked/);
});

it("folder rows offer child creation only when organization writes are available", () => {
	const editable = render({ expandedClusters: new Set(["f1", "f2"]) });
	assert.match(editable, /data-testid="folder-new-subfolder-f1"[^>]*aria-label="New subfolder in Course"/);
	assert.match(editable, /data-testid="folder-new-subfolder-f2"[^>]*aria-label="New subfolder in Week"/);
	assert.doesNotMatch(render({ onOrganizationChange: undefined }), /folder-new-subfolder-/);
});

it("counts a shared premise once per folder, even when search hides a sibling source", () => {
	const tree: SourceDirectory = {
		...directory,
		organization: { ...directory.organization, placements: {
			notes: { folderId: "f2" }, chat: { folderId: "f1" },
		} },
	};
	const other = { ...nodes[1]!, id: "c", name: "Away", provenance: [{ chatId: "chat", messageId: "m" }] };
	const chains = [nodes[1]!, other].map((node) => ({
		id: "e-" + node.id, premises: ["a"], conclusion: node.id, provenance: node.provenance, createdAt: node.createdAt,
	}));
	const { document } = parseHTML(render({
		directory: tree, nodes: [...nodes, other], chains, query: "Named book",
		selectMode: true, selection: new Set(["a", "b"]), sort: { col: "props", dir: -1 },
	}));
	assert.ok(document.querySelector('[data-testid="cluster-group-notes"]'));
	assert.equal(document.querySelector('[data-testid="cluster-group-chat"]'), null);
	const folder = (id: string) => document.querySelector(`[data-testid="folder-row-${id}"]`)!;
	assert.equal(folder("f2").querySelector(".w-14")?.textContent, "2");
	assert.equal(folder("f1").querySelector(".w-14")?.textContent, "3");
	assert.ok(folder("f2").querySelector("input")!.hasAttribute("checked"));
	assert.ok(!folder("f1").querySelector("input")!.hasAttribute("checked"));
});
it("a matching empty subfolder reveals only its own ancestor path", () => {
	const tree = {
		...directory,
		organization: { ...directory.organization, folders: [
			...directory.organization.folders,
			{ id: "deep", name: "Spectroscopy", parentId: "f2", createdAt: "now" },
		] },
	};
	const { document } = parseHTML(render({ directory: tree, query: "Spectroscopy" }));
	assert.deepEqual([...document.querySelectorAll('[data-testid^="folder-row-"]')].map((row) => row.getAttribute("data-testid")),
		["folder-row-f1", "folder-row-f2", "folder-row-deep"]);
	assert.equal(document.querySelector('[data-testid^="cluster-group-"]'), null);
});
