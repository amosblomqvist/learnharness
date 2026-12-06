import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseGeneralSettingsBody } from "../src/server/settings-body.ts";
import { resolveSettings, FACTORY_SETTINGS, CURRENT_SETTINGS_VERSION } from "../src/core/index.ts";

describe("Feature toggles: Study Hub and Notes", () => {
	it("GeneralSettings defaults to studyHub: true, notes: true in FACTORY_SETTINGS and resolveSettings", () => {
		assert.equal(FACTORY_SETTINGS.general.studyHub, true);
		assert.equal(FACTORY_SETTINGS.general.notes, true);
		assert.equal(FACTORY_SETTINGS.general.autoUpdate, true);

		const resolved = resolveSettings(null);
		assert.equal(resolved.general.studyHub, true);
		assert.equal(resolved.general.notes, true);

		const resolvedDisabled = resolveSettings({
			version: CURRENT_SETTINGS_VERSION,
			general: { autoUpdate: false, studyHub: false, notes: false },
		});
		assert.equal(resolvedDisabled.general.studyHub, false);
		assert.equal(resolvedDisabled.general.notes, false);
	});

	it("parseGeneralSettingsBody validates boolean studyHub and notes correctly", () => {
		const parsed = parseGeneralSettingsBody({
			autoUpdate: true,
			studyHub: false,
			notes: false,
		});
		assert.equal(parsed.ok, true);
		if (parsed.ok) {
			assert.equal(parsed.settings.studyHub, false);
			assert.equal(parsed.settings.notes, false);
		}

		const invalidStudyHub = parseGeneralSettingsBody({ studyHub: "invalid" });
		assert.equal(invalidStudyHub.ok, false);

		const invalidNotes = parseGeneralSettingsBody({ notes: 123 });
		assert.equal(invalidNotes.ok, false);
	});

});
