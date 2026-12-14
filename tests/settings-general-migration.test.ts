import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CURRENT_SETTINGS_VERSION, sanitizeUserSettings } from "../src/core/index.ts";
import { parseGeneralSettingsBody } from "../src/server/settings-body.ts";

const general = (g: Record<string, unknown>) => sanitizeUserSettings({ version: CURRENT_SETTINGS_VERSION, general: g })?.general;

describe("general.studyHub to general.activities migration", () => {
	it("old key only maps to activities and drops studyHub", () => {
		assert.deepEqual(general({ studyHub: false }), { activities: false });
		assert.deepEqual(general({ studyHub: true }), { activities: true });
	});
	it("activities wins when both exist", () => {
		assert.deepEqual(general({ studyHub: false, activities: true }), { activities: true });
	});
	it("neither key leaves activities absent", () => {
		assert.deepEqual(general({}), {});
	});
});

describe("general.sidebarPlugins", () => {
	it("sanitizer drops invalid entries and dedupes", () => {
		assert.deepEqual(general({ sidebarPlugins: ["a", 1, "", "b", "a", null] }), { sidebarPlugins: ["a", "b"] });
		assert.deepEqual(general({ sidebarPlugins: "a" }), {});
	});
	it("body parser validates and dedupes", () => {
		const ok = parseGeneralSettingsBody({ sidebarPlugins: ["a", "a", "b"] });
		assert.ok(ok.ok && JSON.stringify(ok.settings.sidebarPlugins) === '["a","b"]');
		assert.equal(parseGeneralSettingsBody({ sidebarPlugins: ["a", 2] }).ok, false);
		assert.equal(parseGeneralSettingsBody({ sidebarPlugins: "a" }).ok, false);
	});
});
