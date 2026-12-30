/** Component EN-mirror drift guards (i18n wave, cache-retention increment).
 *  THE guarantees:
 *   1. every CACHE_RETENTION_EN mirror entry stays byte-identical to
 *      messages/en.json at the same catalog key;
 *   2. every settings.agent.cacheRetention.* key the component renders
 *      through t()/translate() has a mirror entry AND a catalog value —
 *      including the templated trigger/option families (the regex must not
 *      be vacuous: it has to actually match the call sites);
 *   3. cacheRetentionLabel()'s no-provider default stays byte-identical to
 *      the EN trigger strings (model-catalog-setup.test.tsx pins
 *      "Cache: long▾", "Cache: default▾", "Cache: not requested▾" without a
 *      provider, so the EN default path must not drift);
 *   4. the U+2019 apostrophes in the option descriptions survive the
 *      catalog round-trip byte-for-byte. */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { translateIn } from "../src/core/i18n.ts";
import en from "../messages/en.json";
import { cacheRetentionLabel, CACHE_RETENTION_EN } from "../components/settings/cache-retention-menu.tsx";

test("the component EN mirror stays byte-identical to messages/en.json", () => {
	for (const [key, text] of Object.entries(CACHE_RETENTION_EN)) {
		assert.equal(text, translateIn(en, key), `${key} drifted`);
	}
});

test("every settings.agent.cacheRetention.* render-site key has a mirror entry and a catalog value", () => {
	const src = fs.readFileSync("components/settings/cache-retention-menu.tsx", "utf8");
	// Static t("...") / translate("...") calls.
	const staticKeys = [...src.matchAll(/(?:\bt|translate)\("(settings\.agent\.cacheRetention\.[A-Za-z0-9.]+)"\)/g)].map((m) => m[1]!);
	// Templated families: trigger.<key> and option.<key>.label/.description,
	// where <key> ranges over the four OPTIONS keys.
	const optionKeys = ["default", "none", "short", "long"];
	const templatedKeys = [
		...optionKeys.map((k) => `settings.agent.cacheRetention.trigger.${k}`),
		...optionKeys.flatMap((k) => [
			`settings.agent.cacheRetention.option.${k}.label`,
			`settings.agent.cacheRetention.option.${k}.description`,
		]),
	];
	// The static regex must find the heading + description (non-vacuous).
	assert(staticKeys.includes("settings.agent.cacheRetention.heading"), "static regex missed the heading");
	assert(staticKeys.includes("settings.agent.cacheRetention.description"), "static regex missed the description");
	for (const key of new Set([...staticKeys, ...templatedKeys])) {
		assert.equal(typeof CACHE_RETENTION_EN[key], "string", `${key} is rendered but has no mirror entry`);
		assert.equal(typeof translateIn(en, key), "string", `${key} is rendered but missing from en.json`);
	}
});

test("cacheRetentionLabel()'s no-provider default stays byte-identical to the EN trigger strings", () => {
	assert.equal(cacheRetentionLabel(undefined), "Cache: default");
	assert.equal(cacheRetentionLabel("none"), "Cache: not requested");
	assert.equal(cacheRetentionLabel("short"), "Cache: short");
	assert.equal(cacheRetentionLabel("long"), "Cache: long");
	// Each equals the catalog value at the matching trigger key.
	assert.equal(cacheRetentionLabel(undefined), translateIn(en, "settings.agent.cacheRetention.trigger.default"));
	assert.equal(cacheRetentionLabel("long"), translateIn(en, "settings.agent.cacheRetention.trigger.long"));
});

test("the U+2019 apostrophes survive the catalog round-trip byte-for-byte", () => {
	const block = translateIn(en, "settings.agent.cacheRetention.option.default.description");
	assert(block.includes("\u2019"), "default description lost its U+2019 apostrophe");
	assert.equal(block, "Leave the option unset. Pi\u2019s normal behavior and environment override apply.");
	// The mirror carries the same bytes.
	assert.equal(CACHE_RETENTION_EN["settings.agent.cacheRetention.option.none.label"], "Don\u2019t request caching");
});