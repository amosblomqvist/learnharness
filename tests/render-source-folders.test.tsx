import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ChainTableBody } from "../components/chain-table.tsx";
import { sourceNameMatches } from "../components/source-folder-tree.tsx";
import type { GraphNode, SourceDirectory } from "../src/core/index.ts";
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

it("nested folders aggregate unique graph member counts, keep three-column sorting and expose root placement", () => {
	const html = render({ nodes, expandedClusters: new Set(["f1", "f2", "notes"]), selectedSources: new Set(["notes"]), selectedFolders: new Set(["f1", "f2"]) });
	assert.match(html, /data-testid="folder-checkbox-f1"[^>]*checked/); assert.match(html, /data-testid="folder-checkbox-f2"[^>]*checked/);
	assert.match(html, /data-testid="sort-name"/); assert.match(html, /data-testid="sort-props"/); assert.match(html, /data-testid="sort-created"/);
	assert.match(html, /lucide-book-open/); assert.match(html, /draggable="true"/);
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
	assert.equal(sourceNameMatches(directory, "notes", "Named book", "Course"), true);
	assert.equal(sourceNameMatches(directory, "notes", "Named book", "Named"), true);
	assert.equal(sourceNameMatches(directory, "notes", "Named book", "xyzxyz"), false);
	assert.match(render({ query: "Not yet" }), /Not yet extracted/);
});
it("both trees hide empty and graph-backed practice sources without suppressing their shared premises in visible sources", () => {
	const withPractice: SourceDirectory = { ...directory, sources: [...directory.sources,
		{ id: "practice", kind: "chat", chatKind: "practice", label: "Hidden practice", createdAt: "2026-10-29" },
		{ id: "practice-empty", kind: "chat", chatKind: "practice", label: "Hidden empty practice", createdAt: "2026-10-29" },
	] };
	const practiceNode: GraphNode = { ...nodes[0]!, id: "historical", provenance: [{ chatId: "practice", messageId: "m" }] };
	const hiddenOnly: GraphNode = { ...practiceNode, id: "practice-only" };
	const chains = [{ id: "arg_visible", premises: [practiceNode.id], conclusion: "a", provenance: [{ chatId: "notes", messageId: "m" }], createdAt: "2026-10-29" }];
	for (const selectMode of [false, true]) {
		for (const query of ["", "Hidden", "historical", "Course"]) {
			const html = render({ selectMode, query, directory: withPractice, nodes: [...nodes, practiceNode, hiddenOnly], chains, expandedClusters: new Set(["f1", "f2", "notes", "practice"]), expandedChains: new Set(["arg_visible"]) });
			assert.doesNotMatch(html, /cluster-group-practice|cluster-checkbox-practice|source-icon-practice|Hidden practice|Hidden empty practice/);
			assert.match(html, /3 chains · 4 nodes/, "graph-wide counts still describe stored knowledge, not only visible sources");
			if (!query) { assert.match(html, /chain-row-arg_visible/); assert.match(html, /prop-row-historical/); assert.match(html, /data-testid="folder-checkbox-f1"/); }
			assert.doesNotMatch(html, /prop-row-practice-only|chain-row-practice-only/);
		}
	}
});

it("folder rows offer child creation only when organization writes are available", () => {
	const editable = render({ expandedClusters: new Set(["f1", "f2"]) });
	assert.match(editable, /data-testid="folder-new-subfolder-f1"[^>]*aria-label="New subfolder in Course"/);
	assert.match(editable, /data-testid="folder-new-subfolder-f2"[^>]*aria-label="New subfolder in Week"/);
	assert.doesNotMatch(render({ onOrganizationChange: undefined }), /folder-new-subfolder-/);
});
