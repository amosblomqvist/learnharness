/**
 * POST /api/chats/:id/title and the production engine seam: 404 for an
 * unknown session, the models_not_configured envelope when the cheap slot is
 * empty, and the request the title call is built with (thinking at the lowest
 * level the cheap model supports). Isolated LH_DATA_DIR.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-session-title-route-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");
after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));

const { POST } = await import("../app/api/chats/[id]/title/route.ts");
const { stores } = await import("../src/server/stores.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const { resolveRoleEngine } = await import("../src/server/role-engine.ts");
const { ROLE_SLOT } = await import("../src/core/settings.ts");
const { piEngineForSpec } = await import("../src/agent/models.ts");

const post = (id: string) => POST(new Request(`http://localhost/api/chats/${id}/title`, { method: "POST" }), { params: Promise.resolve({ id }) });

describe("POST /api/chats/:id/title", () => {
	it("404s for an unknown session", async () => {
		const res = await post("chat_missing");
		assert.equal(res.status, 404);
		assert.deepEqual(await res.json(), { error: "Not found" });
	});

	it("answers the models_not_configured envelope when the cheap slot is empty", async () => {
		const chat = stores.chatStore.createChat("hello");
		stores.chatStore.saveMessages(chat.id, [{ id: "u1", role: "user", content: "hello", timestamp: 1 } as never]);
		const res = await post(chat.id);
		assert.equal(res.status, 503);
		const body = await res.json();
		assert.equal(body.code, "models_not_configured");
		assert.deepEqual(body.missing, ["cheap"]);
		assert.equal(stores.chatStore.getChat(chat.id)!.title, "hello", "nothing changed");
	});
});

describe("resolveRoleEngine for sessionTitle", () => {
	it("draws from the cheap slot", () => {
		assert.equal(ROLE_SLOT.sessionTitle, "cheap");
	});

	it("refuses with the missing-key envelope when the cheap model's provider has no key", async () => {
		const saved = process.env.ANTHROPIC_API_KEY;
		delete process.env.ANTHROPIC_API_KEY;
		writeSettings({ version: 1, models: { cheap: { model: { provider: "anthropic", id: "claude-opus-5-5" } } } } as never);
		try {
			const result = await resolveRoleEngine("sessionTitle", { purpose: "background", thinkingLevel: "off" });
			assert.equal(result.ok, false);
			if (!result.ok) assert.equal((result.body as { code: string }).code, "provider_key_missing");
		} finally {
			if (saved !== undefined) process.env.ANTHROPIC_API_KEY = saved;
		}
	});

	it("builds the title engine at the lowest thinking level the model supports, not at the slot's own level", async () => {
		const saved = process.env.ANTHROPIC_API_KEY;
		process.env.ANTHROPIC_API_KEY = "sk-test-not-real";
		writeSettings({ version: 1, models: { cheap: { model: { provider: "anthropic", id: "claude-opus-5-5" }, thinkingLevel: "high" } } } as never);
		try {
			const result = await resolveRoleEngine("sessionTitle", { purpose: "background", thinkingLevel: "off" });
			assert.equal(result.ok, true);
			if (!result.ok) return;
			// Opus 5.5 cannot switch thinking off or go to minimal: pi's clamp lands on "low".
			assert.equal(result.engine.level, "low");
			assert.equal(result.modelId, "anthropic:claude-opus-5-5");
			assert.equal(result.usageAdmitted(), true);
			assert.equal(piEngineForSpec({ provider: "anthropic", id: "claude-opus-5-5", thinkingLevel: "off" }).level, "low");
		} finally {
			if (saved === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = saved;
		}
	});
});
