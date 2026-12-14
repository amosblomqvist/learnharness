/** Plugin-manifest name/description i18n drift guards (i18n wave,
 *  plugin-manifest increment). THE guarantees:
 *   1. the EN catalog values of pluginManifests.<id>.name/.description stay
 *      byte-identical to the shipped manifests in plugins/<id>/manifest.json —
 *      the catalog is a verbatim mirror, not a rephrase, so the English UI
 *      renders exactly the manifest strings it rendered before the i18n wave;
 *   2. the source manifests (plugins/) and the staged runtime copies
 *      (core-plugins/) stay byte-identical, so the host — which loads the
 *      staged copies — renders the same EN the catalog mirrors;
 *   3. the pluginManifests block keeps strict key parity between en.json and
 *      ru.json, and every core id in core-plugins.json has both fields in
 *      both catalogs (a new core plugin without a catalog entry fails here);
 *   4. pluginDisplayName()/pluginDescription() resolve core plugins through
 *      the catalog with a literal fallback on a raw-key miss, community
 *      plugins always render the manifest literal, and a missing manifest
 *      name falls back to the raw id — the bare call (no provider) stays
 *      byte-identical to the EN catalog/manifest strings. */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { translateIn } from "../src/core/i18n.ts";
import { pluginDisplayName, pluginDescription } from "../src/core/plugin-display.ts";
import type { PluginInfo } from "../src/core/plugins.ts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";

const coreIds = JSON.parse(fs.readFileSync(new URL("../core-plugins.json", import.meta.url), "utf8")) as string[];

/** Minimal PluginInfo for the helper behaviour pins. */
function info(id: string, origin: "core" | "community", manifest?: { name?: string; description?: string }): PluginInfo {
	return {
		id,
		origin,
		manifest: manifest ? { apiVersion: 1, id, name: manifest.name ?? id, version: "1.0.0", minAppVersion: "0.4.1", ...(manifest.description !== undefined ? { description: manifest.description } : {}) } : undefined,
		enabled: true,
		status: "active",
		revision: "test",
	};
}

test("the EN catalog mirrors the shipped manifests byte-for-byte", () => {
	for (const id of coreIds) {
		const raw = fs.readFileSync(new URL(`../plugins/${id}/manifest.json`, import.meta.url), "utf8");
		const manifest = JSON.parse(raw) as { name: string; description?: string };
		assert.equal(translateIn(en, `pluginManifests.${id}.name`), manifest.name, `${id} name drifted from the manifest`);
		assert.equal(translateIn(en, `pluginManifests.${id}.description`), manifest.description, `${id} description drifted from the manifest`);
	}
});

test("the source manifests and the staged runtime copies stay byte-identical", () => {
	for (const id of coreIds) {
		const source = fs.readFileSync(new URL(`../plugins/${id}/manifest.json`, import.meta.url), "utf8");
		const staged = fs.readFileSync(new URL(`../core-plugins/${id}/manifest.json`, import.meta.url), "utf8");
		assert.equal(staged, source, `${id}: core-plugins/ copy diverged from plugins/ — the host loads the staged copy`);
	}
});

test("the pluginManifests block keeps strict key parity and covers every core id", () => {
	const enBlock = (en as Record<string, unknown>).pluginManifests as Record<string, Record<string, string>>;
	const ruBlock = (ru as Record<string, unknown>).pluginManifests as Record<string, Record<string, string>>;
	assert.ok(enBlock, "pluginManifests missing from en.json");
	assert.ok(ruBlock, "pluginManifests missing from ru.json");
	// Same plugin-id set in both catalogs.
	assert.deepEqual(Object.keys(ruBlock).sort(), Object.keys(enBlock).sort(), "plugin id sets differ between en.json and ru.json");
	// Every core id is present, and each entry carries exactly name + description.
	for (const id of coreIds) {
		for (const [label, block] of [["en.json", enBlock], ["ru.json", ruBlock]] as const) {
			const entry = block[id];
			assert.ok(entry, `${id} missing from ${label}`);
			assert.deepEqual(Object.keys(entry).sort(), ["description", "name"], `${id} entry in ${label} must carry exactly name + description`);
			assert.equal(typeof entry.name, "string", `${id}.name in ${label} is not a string`);
			assert.equal(typeof entry.description, "string", `${id}.description in ${label} is not a string`);
		}
	}
});

test("pluginDisplayName resolves core through the catalog and community through the literal", () => {
	// Core + catalog hit → the catalog value (which the first test pins to the manifest).
	for (const id of coreIds) {
		const catalogName = translateIn(en, `pluginManifests.${id}.name`);
		assert.equal(pluginDisplayName(info(id, "core", { name: "ignored" })), catalogName, `${id}: core name did not resolve through the catalog`);
	}
	// Community → the manifest literal, never the catalog.
	assert.equal(pluginDisplayName(info("some-plugin", "community", { name: "Some Plugin" })), "Some Plugin");
	// Core + catalog miss (unknown id) → the literal, never the raw key.
	assert.equal(pluginDisplayName(info("unlisted", "core", { name: "Unlisted" })), "Unlisted");
	// No manifest name → the raw id.
	assert.equal(pluginDisplayName(info("ghost", "core")), "ghost");
	assert.equal(pluginDisplayName(info("ghost", "community")), "ghost");
});

test("pluginDescription resolves core through the catalog and community through the literal", () => {
	// Core + catalog hit → the catalog value (which the first test pins to the manifest).
	for (const id of coreIds) {
		const catalogDesc = translateIn(en, `pluginManifests.${id}.description`);
		assert.equal(pluginDescription(info(id, "core", { description: "ignored" })), catalogDesc, `${id}: core description did not resolve through the catalog`);
	}
	// Community → the manifest literal.
	assert.equal(pluginDescription(info("some-plugin", "community", { description: "Third-party description." })), "Third-party description.");
	// Core + catalog miss → the literal.
	assert.equal(pluginDescription(info("unlisted", "core", { description: "Unlisted description." })), "Unlisted description.");
	// No manifest description → undefined (render sites skip the row).
	assert.equal(pluginDescription(info("ghost", "core")), undefined);
	assert.equal(pluginDescription(info("ghost", "community")), undefined);
	// A manifest WITHOUT a description but WITH a name still yields undefined.
	assert.equal(pluginDescription(info("half", "community", { name: "Half" })), undefined);
});

test("the bare (no-provider) call stays byte-identical to the EN catalog strings", () => {
	// pluginDisplayName/pluginDescription default to translateEn; with no
	// provider the test path renders the EN catalog value, which the first
	// test pins to the manifest — so the English UI is unchanged.
	for (const id of coreIds) {
		assert.equal(pluginDisplayName(info(id, "core")), translateIn(en, `pluginManifests.${id}.name`));
		assert.equal(pluginDescription(info(id, "core")), translateIn(en, `pluginManifests.${id}.description`));
	}
});
