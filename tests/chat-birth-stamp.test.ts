/**
 * The BIRTH STAMP (per-session models, owner ruling 2026-09-28): every
 * session owns its model + thinking level from birth — POST /api/chats
 * stamps the newborn chat verbatim from the settings record's STRONG
 * slot, the new-session default. From then on the strong slot never
 * reaches the session again (in-session picks write the session's own
 * record; resolveConversationSpec prefers chat.settings.model).
 *
 * This pin drives the actual route handler (framework-free
 * Request/Response) under an isolated LH_DATA_DIR — the seam must be set
 * before the first import that transitively loads config.ts, so every
 * app-module import is dynamic (the prompt-overrides discipline).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

// ── the seam, BEFORE any config-loading import ──────────────────────────────
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-birth-stamp-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { POST } = await import("../app/api/chats/route.ts");
const { GET } = await import("../app/api/chats/[id]/settings/route.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { chatStore } = await import("../src/store/chats.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

function post(title = "teach me the chain rule"): Promise<Response> {
	return POST(new Request("http://test/api/chats", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ title }),
	}));
}

it("POST /api/chats returns and persists the generated title or its existing fallback", async () => {
	const cases = [
		{ prompt: `a${"😀".repeat(40)}`, expected: `a${"😀".repeat(35)}…` },
		{ prompt: `a${"\u0301".repeat(82)}`, expected: "Untitled session" },
	];
	for (const { prompt, expected } of cases) {
		const res = await post(prompt);
		assert.equal(res.status, 200);
		const { id, title } = (await res.json()) as { id: string; title: string };
		assert.equal(title, expected);
		assert.equal(chatStore.getChat(id)?.title, expected);
	}
});

describe("POST /api/chats — the birth stamp", () => {
	it("stamps the newborn verbatim from the strong slot (model + thinking level)", async () => {
		writeSettings({
			version: 1,
			models: {
				strong: {
					model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" },
					thinkingLevel: "low",
				},
			},
		});
		const res = await post();
		assert.equal(res.status, 200);
		const { id } = (await res.json()) as { id: string };
		const record = chatStore.getChat(id);
		assert.ok(record);
		assert.deepEqual(record.settings, {
			model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" },
			thinkingLevel: "low",
		});
	});

	it("no strong slot configured (fresh BYOK boot) → NO stamp; the turn gate refuses downstream", async () => {
		fs.rmSync(path.join(TMP_DATA, "settings.json"), { force: true });
		assert.equal(readSettings(), null);
		const res = await post();
		assert.equal(res.status, 200);
		const { id } = (await res.json()) as { id: string };
		const record = chatStore.getChat(id);
		assert.ok(record);
		assert.equal(record.settings, undefined, "nothing stamped — nothing to lie about");
	});

	it("an unset thinking level rides as-is — the session's level resolves (strong's, then the model's ladder)", async () => {
		writeSettings({
			version: 1,
			models: { strong: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } } },
		});
		const res = await post();
		const { id } = (await res.json()) as { id: string };
		const record = chatStore.getChat(id);
		assert.ok(record);
		assert.equal(record.settings?.thinkingLevel, undefined);
		assert.deepEqual(record.settings, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	});

	it("changing the strong slot afterward NEVER touches existing sessions — the stamp is a copy, not a live view", async () => {
		writeSettings({
			version: 1,
			models: { strong: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" }, thinkingLevel: "low" } },
		});
		const first = (await (await post()).json()) as { id: string };
		writeSettings({
			version: 1,
			models: { strong: { model: { provider: "openai", id: "gpt-6-luna" }, thinkingLevel: "low" } },
		});
		const second = (await (await post()).json()) as { id: string };
		// The pre-change session keeps its stamp; the post-change session
		// carries the new default. This is the regression pin for the
		// reported bug (2026-09-28): both UIs showed the strong slot while
		// every chat ran a fossil stamp.
		const firstRecord = chatStore.getChat(first.id);
		const secondRecord = chatStore.getChat(second.id);
		assert.ok(firstRecord && secondRecord);
		assert.equal(firstRecord.settings?.model?.id, "z-ai/glm-5.3-flash");
		assert.equal(secondRecord.settings?.model?.id, "gpt-6-luna");
	});
});

it("the picker GET returns only the session and Strong model/level, including an unstamped session", async () => {
	const strong = { model: { provider: "openai", id: "gpt-6-luna" }, thinkingLevel: "low" };
	writeSettings({ version: 1, models: { strong: { ...strong, cacheRetention: "long" }, cheap: strong } });
	const chat = chatStore.createChat("Synthetic lesson");
	const read = (id: string) => GET(new Request(`http://test/api/chats/${id}/settings`), { params: Promise.resolve({ id }) });
	const legacy = await read(chat.id);
	assert.equal(legacy.headers.get("cache-control"), "no-store");
	assert.deepEqual(await legacy.json(), { settings: {}, strong });
	const settings = { model: { provider: "fixture", id: "pinned" } };
	chatStore.saveSettings(chat.id, settings);
	assert.deepEqual(await (await read(chat.id)).json(), { settings, strong });
	// A raw preference without a Strong model is inert in the actual engine.
	writeSettings({ version: 1, models: { strong: { thinkingLevel: "high", cacheRetention: "long" } } });
	const { resolveSlot, resolveConversationSpec } = await import("../src/core/settings-resolution.ts");
	const partial = readSettings()?.models?.strong;
	assert.equal(partial?.thinkingLevel, "high", "the raw preference is still stored");
	assert.equal(resolveSlot(partial), null);
	assert.equal(resolveConversationSpec(settings, resolveSlot(partial))?.thinkingLevel, undefined);
	const pinnedWithPartial = await read(chat.id);
	assert.deepEqual(await pinnedWithPartial.json(), { settings });
	assert.equal(pinnedWithPartial.headers.get("cache-control"), "no-store");
	const unstamped = chatStore.createChat("A thin legacy record");
	assert.deepEqual(await (await read(unstamped.id)).json(), { settings: {} });
	assert.equal((await read("missing")).status, 404);
});

describe("POST /api/chats — request bodies", () => {
	const postRaw = (body: string): Promise<Response> =>
		POST(new Request("http://test/api/chats", { method: "POST", headers: { "Content-Type": "application/json" }, body }));

	it("a JSON null body is a 400 and creates no chat", async () => {
		const before = chatStore.listChats().length;
		const res = await postRaw("null");
		assert.equal(res.status, 400);
		assert.equal(chatStore.listChats().length, before);
	});

	it("an unparseable body still creates an untitled session", async () => {
		const res = await postRaw("{");
		assert.equal(res.status, 200);
		const { id } = (await res.json()) as { id: string };
		assert.equal(chatStore.getChat(id)?.title, "Untitled session");
	});
});
