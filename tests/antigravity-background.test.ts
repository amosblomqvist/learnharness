import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-antigravity-background-"));
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const { stores } = await import("../src/server/stores.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const { automaticFollowUpAllowed } = await import("../src/server/jobs.ts");

test("an Antigravity chat wakes for automatic follow-ups only while background use is allowed", () => {
	const chat = stores.chatStore.createChat("Antigravity follow-up");
	stores.chatStore.saveSettings(chat.id, { model: { provider: "antigravity", id: "gemini-4-neon" } });
	writeSettings({ version: 1, antigravity: { enabled: true, allowBackgroundUse: false } });
	assert.equal(automaticFollowUpAllowed(chat.id), false);
	writeSettings({ version: 1, antigravity: { enabled: true, allowBackgroundUse: true } });
	assert.equal(automaticFollowUpAllowed(chat.id), true);
});
