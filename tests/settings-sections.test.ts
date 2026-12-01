import assert from "node:assert/strict";
import { it } from "node:test";
import { SETTINGS_SECTIONS, resolveSettingsSection } from "../components/settings/settings-dialog.tsx";

it("settings pages are one level deep, in the design's order", () => {
	assert.deepEqual(SETTINGS_SECTIONS.map((s) => s.label), [
		"Models", "Providers and keys", "Dictation", "Tools", "Voice", "Usage", "Knowledge graph", "Prompts and tools", "Shortcuts",
	]);
});

it("old deep links keep landing on a page", () => {
	assert.equal(resolveSettingsSection(undefined), "models");
	assert.equal(resolveSettingsSection("agent"), "models");
	assert.equal(resolveSettingsSection("appearance"), "models");
	assert.equal(resolveSettingsSection("general"), "models");
	assert.equal(resolveSettingsSection("core-plugins"), "models");
	assert.equal(resolveSettingsSection("keys", "DEEPGRAM_API_KEY"), "dictation");
	assert.equal(resolveSettingsSection("keys", "OPENAI_API_KEY"), "keys");
	assert.equal(resolveSettingsSection("plugin:flashcards"), "models");
	assert.equal(resolveSettingsSection("usage"), "usage");
	assert.equal(resolveSettingsSection("tools"), "tools");
	assert.equal(resolveSettingsSection("nope"), "models");
});
