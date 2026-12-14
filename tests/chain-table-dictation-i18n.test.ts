/** Chain-table + dictation + source-folder-tree i18n drift guards (i18n
 *  wave, this increment). THE guarantees:
 *   1. the EN mirrors (CHAIN_TABLE_EN / DICTATION_EN /
 *      SOURCE_FOLDER_TREE_EN) stay byte-identical to messages/en.json at
 *      the same catalog key — INCLUDING the keys these files BORROW from
 *      other blocks (sidebar, composerActions, graphView, knowledgeSummary),
 *      because a mirror must pin everything its file renders wherever the
 *      keys live;
 *   2. every catalog key each file renders through t() has a mirror entry
 *      AND a catalog value (no render-site key drifts silently out of its
 *      mirror);
 *   3. the dynamic plural families are complete: chainTable.selectionSources,
 *      chainTable.selectionFolders, chainTable.donePicking and the borrowed
 *      knowledgeSummary.chains / knowledgeSummary.nodes each carry all four
 *      CLDR categories the mirror declares;
 *   4. DICTATION_ACTIVE_ELSEWHERE stays byte-identical to
 *      dictation.activeElsewhere — the identity the plugin-dictation tests
 *      pin, which the hook's write-time translation must keep;
 *   5. the interpolated keys render their {params} identically in EN and RU
 *      (the {label}/{name}/{count}/{error} contracts);
 *   6. the sourceFolderTree block is complete in BOTH catalogs at every
 *      key its two render sites use (source-folder-tree.tsx and the
 *      sidebar-folders.tsx reuse of expandFolder). */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { translateIn } from "../src/core/i18n.ts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import { CHAIN_TABLE_EN } from "../components/chain-table.tsx";
import { DICTATION_ACTIVE_ELSEWHERE, DICTATION_EN } from "../components/dictation.tsx";
import { SOURCE_FOLDER_TREE_EN } from "../components/source-folder-tree.tsx";

const MIRRORS: Array<[string, Record<string, string>]> = [
	["CHAIN_TABLE_EN", CHAIN_TABLE_EN],
	["DICTATION_EN", DICTATION_EN],
	["SOURCE_FOLDER_TREE_EN", SOURCE_FOLDER_TREE_EN],
];

test("every EN mirror entry stays byte-identical to messages/en.json", () => {
	for (const [name, mirror] of MIRRORS) {
		for (const [key, text] of Object.entries(mirror)) {
			assert.equal(text, translateIn(en, key), `${name}: ${key} drifted`);
		}
	}
});

test("every rendered catalog key has a mirror entry and a catalog value", () => {
	// All render seams: the component t() and the hook's write-time t().
	// The regex must not match unrelated identifiers.
	const files: Array<[string, string, Record<string, string>]> = [
		["components/chain-table.tsx", fs.readFileSync("components/chain-table.tsx", "utf8"), CHAIN_TABLE_EN],
		["components/dictation.tsx", fs.readFileSync("components/dictation.tsx", "utf8"), DICTATION_EN],
		["components/source-folder-tree.tsx", fs.readFileSync("components/source-folder-tree.tsx", "utf8"), SOURCE_FOLDER_TREE_EN],
		// The sidebar reuse: its only rendered key is the borrowed
		// sourceFolderTree.expandFolder, pinned by the same mirror.
		["components/sidebar-folders.tsx", fs.readFileSync("components/sidebar-folders.tsx", "utf8"), SOURCE_FOLDER_TREE_EN],
	];
	for (const [file, src, mirror] of files) {
		const rendered = [...src.matchAll(/\bt\("([A-Za-z0-9.]+)"/g)].map((m) => m[1]!);
		assert(rendered.length > 0, `${file}: no render-site keys found — the regex is stale`);
		for (const key of new Set(rendered)) {
			assert.equal(typeof mirror[key], "string", `${file}: ${key} is rendered but has no mirror entry`);
			assert.equal(typeof translateIn(en, key), "string", `${file}: ${key} is rendered but missing from en.json`);
		}
	}
});

test("the dynamic plural families carry all four CLDR categories", () => {
	const families = [
		"chainTable.selectionSources",
		"chainTable.selectionFolders",
		"chainTable.donePicking",
		"knowledgeSummary.chains",
		"knowledgeSummary.nodes",
	];
	for (const family of families) {
		for (const category of ["one", "few", "many", "other"]) {
			const key = `${family}.${category}`;
			assert.equal(typeof CHAIN_TABLE_EN[key], "string", `${key} has no mirror entry`);
			assert.equal(typeof translateIn(en, key), "string", `${key} is missing from en.json`);
			assert.equal(typeof translateIn(ru, key), "string", `${key} is missing from ru.json`);
		}
	}
});

test("the sourceFolderTree block is complete in both catalogs at every key its render sites use", () => {
	// The two render sites (source-folder-tree.tsx and the sidebar-folders.tsx
	// reuse) must not out-run the block in either catalog.
	for (const key of Object.keys(SOURCE_FOLDER_TREE_EN)) {
		if (!key.startsWith("sourceFolderTree.")) continue; // borrowed sidebar keys are pinned by the sidebar mirrors
		assert.equal(typeof translateIn(en, key), "string", `${key} is missing from en.json`);
		assert.equal(typeof translateIn(ru, key), "string", `${key} is missing from ru.json`);
	}
	for (const key of ["sourceFolderTree.folderName", "sourceFolderTree.sourceOrFolderName",
		"sourceFolderTree.selectFolder", "sourceFolderTree.selectFolderContents",
		"sourceFolderTree.expandFolder", "sourceFolderTree.newSubfolderIn"]) {
		assert.equal(typeof translateIn(ru, key), "string", `${key} has no RU value`);
	}
});

test("DICTATION_ACTIVE_ELSEWHERE stays byte-identical to the catalog key", () => {
	assert.equal(DICTATION_ACTIVE_ELSEWHERE, translateIn(en, "dictation.activeElsewhere"));
	assert.equal(DICTATION_ACTIVE_ELSEWHERE, "Dictation is active elsewhere");
});

test("the interpolated keys render their {params} identically in EN and RU", () => {
	// The chain-table aria/label contracts.
	assert.equal(translateIn(en, "chainTable.selectChain", { name: "A ∧ B" }), "Select chain A ∧ B");
	assert.equal(translateIn(ru, "chainTable.selectChain", { name: "A ∧ B" }), "Выбрать цепочку «A ∧ B»");
	assert.equal(translateIn(en, "chainTable.expandChain", { name: "A ∧ B" }), "Expand chain A ∧ B");
	assert.equal(translateIn(ru, "chainTable.expandChain", { name: "A ∧ B" }), "Развернуть цепочку «A ∧ B»");
	assert.equal(translateIn(en, "chainTable.selectNode", { name: "root" }), "Select node root");
	assert.equal(translateIn(ru, "chainTable.selectNode", { name: "root" }), "Выбрать узел «root»");
	assert.equal(translateIn(en, "chainTable.selectSource", { label: "notes" }), "Select source notes");
	assert.equal(translateIn(ru, "chainTable.selectSource", { label: "notes" }), "Выбрать источник «notes»");
	assert.equal(translateIn(en, "chainTable.expandCluster", { label: "notes" }), "Expand cluster notes");
	assert.equal(translateIn(ru, "chainTable.expandCluster", { label: "notes" }), "Развернуть кластер «notes»");
	assert.equal(translateIn(en, "chainTable.selectEverythingBornIn", { label: "notes" }), "Select everything born in notes");
	assert.equal(translateIn(ru, "chainTable.selectEverythingBornIn", { label: "notes" }), "Выбрать всё, рождённое в «notes»");
	// The done-picking aria contract, one and many.
	assert.equal(translateIn(en, "chainTable.donePicking.one", { count: 1 }), "Done picking — 1 proposition selected");
	assert.equal(translateIn(ru, "chainTable.donePicking.one", { count: 1 }), "Выбрано 1 утверждение");
	assert.equal(translateIn(en, "chainTable.donePicking.few", { count: 2 }), "Done picking — 2 propositions selected");
	assert.equal(translateIn(ru, "chainTable.donePicking.few", { count: 2 }), "Выбрано 2 утверждения");
	// The dictation failure aria contract.
	assert.equal(translateIn(en, "dictation.dictationFailed", { error: "Fixture transcription failed" }), "Dictation failed: Fixture transcription failed");
	assert.equal(translateIn(ru, "dictation.dictationFailed", { error: "Fixture transcription failed" }), "Диктовка не удалась: Fixture transcription failed");
	// The source-folder-tree aria contracts.
	assert.equal(translateIn(en, "sourceFolderTree.selectFolder", { name: "Course" }), "Select folder Course");
	assert.equal(translateIn(ru, "sourceFolderTree.selectFolder", { name: "Course" }), "Выбрать папку «Course»");
	assert.equal(translateIn(en, "sourceFolderTree.selectFolderContents", { name: "Course" }), "Select contents of Course");
	assert.equal(translateIn(ru, "sourceFolderTree.selectFolderContents", { name: "Course" }), "Выбрать содержимое «Course»");
	assert.equal(translateIn(en, "sourceFolderTree.expandFolder", { name: "Course" }), "Expand folder Course");
	assert.equal(translateIn(ru, "sourceFolderTree.expandFolder", { name: "Course" }), "Развернуть папку «Course»");
	assert.equal(translateIn(en, "sourceFolderTree.newSubfolderIn", { name: "Course" }), "New subfolder in Course");
	assert.equal(translateIn(ru, "sourceFolderTree.newSubfolderIn", { name: "Course" }), "Новая подпапка в «Course»");
});