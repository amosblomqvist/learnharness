import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, createProvider, fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plugin-session-create-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");

const { createNativeTeachingSession } = await import("../src/server/plugin-sessions.ts");
const { PluginHostError } = await import("../src/server/plugin-host.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const { piModels } = await import("../src/agent/models.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));

describe("supported plugin native Teaching session creation", () => {
	it("creates a real native Teaching record with the ordinary model birth stamp", async () => {
		writeSettings({ version: 1, models: { strong: { model: { provider: "openrouter", id: "teacher-model" }, thinkingLevel: "low" } } });
		const result = await createNativeTeachingSession({ kind: "teach", title: "  Native plugin lesson  " });
		assert.match(result.id, /^chat_[A-Za-z0-9_-]+$/);
		const record = chatStore.getChat(result.id);
		assert.ok(record);
		assert.equal(record.title, "Native plugin lesson");
		assert.equal(record.kind, undefined);
		assert.deepEqual(record.messages, []);
		assert.deepEqual(record.settings, { model: { provider: "openrouter", id: "teacher-model" }, thinkingLevel: "low" });
		assert.equal(chatStore.listChats().find(chat => chat.id === result.id)?.kind, "teach");
	});

	it("uses the native turn gate and preserves the created record if opening input is refused", async () => {
		writeSettings({ version: 1 });
		await assert.rejects(createNativeTeachingSession({ kind: "teach", title: "Opening refusal", input: "Teach me" }), error => {
			assert.ok(error instanceof PluginHostError);
			assert.equal(error.status, 503);
			assert.match(error.message, /No model configured/i);
			return true;
		});
		const record = chatStore.listChats().find(chat => chat.title === "Opening refusal");
		assert.ok(record);
		assert.equal(record.kind, "teach");
		assert.deepEqual(chatStore.getChat(record.id)?.messages, []);
	});

	it("admits opening input through the real native handler and persists its turn", async () => {
		const faux = createFauxCore({});
		const provider = "plugin-session-create-fixture";
		const model = { ...faux.getModel(), provider, id: "teacher" };
		faux.setResponses([fauxAssistantMessage([fauxText("Welcome to the lesson.")])]);
		piModels().setProvider(createProvider({
			id: provider, models: [model],
			auth: { apiKey: { name: "fixture", resolve: async () => ({ auth: {} }) } },
			api: { stream: faux.streamSimple, streamSimple: faux.streamSimple },
		}));
		try {
			writeSettings({ version: 1, graph: { enabled: false }, models: { strong: { model: { provider, id: model.id } } } });
			const result = await createNativeTeachingSession({ kind: "teach", title: "Opening turn", input: "Teach me matrices" });
			const turn = runningTurn(result.id);
			if (turn) await new Response(turn.subscribe()).text();
			const record = chatStore.getChat(result.id);
			assert.ok(record);
			assert.deepEqual(record.messages.map(message => message.role), ["user", "assistant"]);
			assert.equal(record.messages[0]!.content, "Teach me matrices");
			const assistant = record.messages[1]!;
			assert.ok(assistant.role === "assistant" && Array.isArray(assistant.content));
			assert.deepEqual(assistant.content[0], { type: "text", text: "Welcome to the lesson." });
		} finally {
			piModels().deleteProvider(provider);
		}
	});
});
