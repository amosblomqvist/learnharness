/**
 * appearance.layout (column-layout wave): the transcript layout setting —
 * default "vertical", a valid "columns" round-trips through the write
 * parser, the sanitizer and the client resolver, and anything else is
 * rejected on save and dropped on read (= vertical).
 */

import assert from "node:assert/strict";
import { it } from "node:test";
import { FACTORY_SETTINGS, isAppearanceLayout, resolveSettings, sanitizeUserSettings } from "../src/core/index.ts";
import { parseAppearanceSettingsBody } from "../src/server/settings-body.ts";
import { resolveAppearance } from "../components/settings/appearance.tsx";

it("factory default: vertical — absent and unrelated deltas both resolve it", () => {
	assert.equal(FACTORY_SETTINGS.appearance.layout, "vertical");
	for (const appearance of [undefined, {}, { proseFontSize: 20 }, { layout: undefined }]) {
		assert.equal(resolveAppearance(appearance).layout, "vertical");
	}
	assert.equal(resolveSettings(null).appearance.layout, "vertical");
	// The section writer's empty body keeps meaning "the section's defaults".
	const parsed = parseAppearanceSettingsBody({});
	assert.ok(parsed.ok);
	assert.deepEqual(parsed.settings, {});
	assert.equal(resolveAppearance(parsed.settings).layout, "vertical");
});

it('valid "columns" round-trips: write parser → sanitizer → resolver', () => {
	const parsed = parseAppearanceSettingsBody({ layout: "columns", adaptiveQuestions: false });
	assert.ok(parsed.ok);
	if (parsed.ok) assert.deepEqual(parsed.settings, { layout: "columns", adaptiveQuestions: false });
	const record = sanitizeUserSettings({ version: 1, appearance: { layout: "columns", adaptiveQuestions: false } });
	assert.deepEqual(record?.appearance, { layout: "columns", adaptiveQuestions: false });
	assert.equal(resolveAppearance(record?.appearance).layout, "columns");
	assert.equal(resolveSettings(record).appearance.layout, "columns", "the server view resolves it too");
	// Vertical is an EXPLICIT, storable choice too (not only absence).
	const vertical = parseAppearanceSettingsBody({ layout: "vertical" });
	assert.ok(vertical.ok);
	if (vertical.ok) assert.deepEqual(vertical.settings, { layout: "vertical" });
	assert.deepEqual(sanitizeUserSettings({ version: 1, appearance: { layout: "vertical" } })?.appearance, {
		layout: "vertical",
	});
});

it("invalid layouts are rejected on save and dropped on read (= vertical)", () => {
	for (const value of ["grid", "Columns", "", " columns", 123, 0, true, null, [], {}]) {
		assert.equal(isAppearanceLayout(value), false, JSON.stringify(value));
		const parsed = parseAppearanceSettingsBody({ layout: value });
		assert.equal(parsed.ok, false, JSON.stringify(value));
		if (!parsed.ok) assert.match(parsed.error, /layout must be "vertical" or "columns"/);
		const record = sanitizeUserSettings({ version: 1, appearance: { layout: value, proseFontSize: 20 } });
		assert.deepEqual(record?.appearance, { proseFontSize: 20 }, JSON.stringify(value));
		assert.equal(resolveAppearance(record?.appearance).layout, "vertical", JSON.stringify(value));
	}
	assert.equal(isAppearanceLayout("vertical"), true);
	assert.equal(isAppearanceLayout("columns"), true);
});

it("resolveAppearance: the layout is the delta's over the factory, every other knob untouched", () => {
	const factory = resolveAppearance(undefined);
	assert.deepEqual(resolveAppearance({ layout: "columns" }), { ...factory, layout: "columns" });
	// A delta naming other knobs leaves the layout at the factory's.
	const other = resolveAppearance({ proseFontSize: 20, transcriptMaxWidth: 64, adaptiveQuestions: false });
	assert.equal(other.layout, "vertical");
	assert.equal(other.proseFontSize, 20);
	assert.equal(other.transcriptMaxWidth, 64);
	assert.equal(other.adaptiveQuestions, false);
	// An explicit layout survives a full delta's other knobs.
	assert.equal(resolveAppearance({ proseFontSize: 20, layout: "columns" }).layout, "columns");
	assert.deepEqual(resolveAppearance({ proseFontSize: 20, layout: "columns" }).colors, {});
});
