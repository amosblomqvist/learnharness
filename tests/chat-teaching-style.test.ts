/**
 * Session teaching style: recorded at creation (POST /api/chats styleId),
 * built-ins resolved live, user styles snapshotted, teacher-only wiring in
 * the chat handler. Faux engines; no provider calls.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { AgentBuildOptions, TeachingAgent } from "../src/agent/teacher-agent.ts";
import type { PiEngine } from "../src/agent/models.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

assert.equal(process.env.NODE_ENV, "test");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chat-style-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
process.env.OPENROUTER_API_KEY = "test-key-presence-gate";
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

const { POST } = await import("../app/api/chats/route.ts");
const { PATHS, PROMPTS_OVERRIDE_DIR, SETTINGS_FILE } = await import("../config.ts");
const { createTeacherAgent, composeInstructions } = await import("../src/agent/teacher-agent.ts");
const { resolveBuiltinStyle } = await import("../src/agent/teaching-styles.ts");
const { handleChatRequest, systemPromptFor } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { deleteBuiltinStyle, rememberLastTeachingStyle, teachingStyleBodyForRecord, teachingStyleRefFor, resolveTeachingStyle, updateBuiltinStyle } = await import("../src/server/teaching-styles.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { writePersonalInstructionsFile } = await import("../src/store/prompt-overrides.ts");
const { teachingStyleStore } = await import("../src/store/teaching-styles.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");

after(() => fs.rmSync(scratch, { recursive: true, force: true }));
beforeEach(() => {
	fs.rmSync(PATHS.styles, { recursive: true, force: true });
	fs.rmSync(PROMPTS_OVERRIDE_DIR, { recursive: true, force: true });
	writeSettings({ version: 1 });
});

const create = (body: Record<string, unknown>) =>
	POST(new Request("http://test/api/chats", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ title: "teach me", ...body }),
	}));
const idOf = async (res: Response) => ((await res.json()) as { id: string }).id;
const userStyle = (body = "Teach by analogy only.") =>
	teachingStyleStore.createStyle({ name: "Analogy", description: "d", icon: "Brain", base: true, body });

describe("POST /api/chats styleId", () => {
	it("records a built-in by id and name only", async () => {
		const res = await create({ styleId: "worked-examples" });
		assert.equal(res.status, 200);
		const record = chatStore.getChat(await idOf(res))!;
		assert.deepEqual(record.teachingStyle, { id: "worked-examples", name: resolveBuiltinStyle("worked-examples", {})!.name });
	});

	it("snapshots a user style with its body", async () => {
		const style = userStyle();
		const record = chatStore.getChat(await idOf(await create({ styleId: style.id })))!;
		assert.equal(record.teachingStyle?.id, style.id);
		assert.equal(record.teachingStyle?.name, "Analogy");
		assert.match(record.teachingStyle?.body ?? "", /Teach by analogy only/);
	});

	it("rejects an unknown or non-string style with 400 and creates nothing", async () => {
		const before = chatStore.listChats().length;
		assert.equal((await create({ styleId: "user-nope" })).status, 400);
		assert.equal((await create({ styleId: 5 })).status, 400);
		assert.equal(chatStore.listChats().length, before);
	});

	it("ignores the style for practice sessions, even an unknown one", async () => {
		const res = await create({ kind: "practice", styleId: "user-nope" });
		assert.equal(res.status, 200);
		assert.equal(chatStore.getChat(await idOf(res))!.teachingStyle, undefined);
	});

	it("omits the field when no style is sent and leaves lastStyleId alone", async () => {
		const record = chatStore.getChat(await idOf(await create({})))!;
		assert.equal("teachingStyle" in record, false);
		assert.equal(readSettings()?.teaching, undefined);
	});

	it("persists the last used style, and it stops resolving after deletion", async () => {
		const style = userStyle();
		await create({ styleId: style.id });
		assert.equal(readSettings()?.teaching?.lastStyleId, style.id);
		await create({ styleId: "guided-lesson" });
		assert.equal(readSettings()?.teaching?.lastStyleId, "guided-lesson");
		await create({ styleId: style.id });
		teachingStyleStore.deleteStyle(style.id);
		assert.equal(readSettings()?.teaching?.lastStyleId, style.id);
		assert.equal(resolveTeachingStyle(style.id), null, "client falls back to socratic");
	});

	it("does not expose teachingStyle in ChatSummary from listChats", async () => {
		const style = userStyle();
		const id = await idOf(await create({ styleId: style.id }));
		const summary = chatStore.listChats().find((c) => c.id === id)!;
		assert.equal("teachingStyle" in summary, false);
	});

	it("does not overwrite a corrupt settings file when remembering lastStyleId", () => {
		fs.writeFileSync(SETTINGS_FILE, "{corrupt json");
		rememberLastTeachingStyle("guided-lesson");
		assert.equal(fs.readFileSync(SETTINGS_FILE, "utf-8"), "{corrupt json");
	});

	it("snapshots an overridden built-in style and rejects a deleted built-in style", async () => {
		const prevSettings = readSettings();
		try {
			updateBuiltinStyle("worked-examples", { name: "Worked Custom", description: "d", icon: "Calculator", base: false, body: "Custom worked body." });
			const ref = teachingStyleRefFor("worked-examples");
			assert.deepEqual(ref, { id: "worked-examples", name: "Worked Custom", body: "Custom worked body." });
			assert.equal(deleteBuiltinStyle("worked-examples"), true);
			assert.equal(teachingStyleRefFor("worked-examples"), null);
			assert.equal((await create({ styleId: "worked-examples" })).status, 400);
		} finally {
			teachingStyleStore.deleteBuiltinOverride("worked-examples");
			writeSettings(prevSettings ?? { version: 1 });
		}
	});
});

describe("systemPromptFor", () => {
	it("appends personal instructions with the segment separator when present", () => {
		const base = systemPromptFor({}, {});
		assert.equal(base, composeInstructions("teacher", {}));

		writePersonalInstructionsFile("Always use diagrams.");
		const withPersonal = systemPromptFor({}, {});
		assert.equal(withPersonal, `${base}\n\n---\n\nAlways use diagrams.`);
	});
});

describe("teachingStyleBodyForRecord", () => {
	it("absent field composes byte-identically to the Socratic default", () => {
		const body = teachingStyleBodyForRecord({}, {});
		assert.equal(composeInstructions("teacher", {}, { styleBody: body }), composeInstructions("teacher", {}));
		assert.equal(composeInstructions("teacher", {}), composeInstructions("teacher"));
	});

	it("an unresolvable built-in id falls back to Socratic", () => {
		const body = teachingStyleBodyForRecord({ teachingStyle: { id: "retired", name: "x" } }, {});
		assert.equal(body, teachingStyleBodyForRecord({}, {}));
	});

	it("resolves a built-in live from source", () => {
		const body = teachingStyleBodyForRecord({ teachingStyle: { id: "guided-lesson", name: "x" } }, {});
		assert.equal(body, resolveBuiltinStyle("guided-lesson", {})!.body);
		assert.notEqual(body, teachingStyleBodyForRecord({}, {}));
	});

	it("a user snapshot survives edit and delete of the style", async () => {
		const style = userStyle("Original body.");
		const record = chatStore.getChat(await idOf(await create({ styleId: style.id })))!;
		const before = teachingStyleBodyForRecord(record, {});
		assert.match(before, /Original body/);
		teachingStyleStore.updateStyle(style.id, { name: "Analogy", description: "d", icon: "Brain", base: true, body: "Edited body." });
		assert.equal(teachingStyleBodyForRecord(chatStore.getChat(record.id)!, {}), before);
		teachingStyleStore.deleteStyle(style.id);
		assert.equal(teachingStyleBodyForRecord(chatStore.getChat(record.id)!, {}), before);
		assert.equal(teachingStyleRefFor(style.id), null);
	});
});

describe("chat handler wiring", () => {
	const probeDone = (): LhMessage[] => [
		{ id: "u1", role: "user", content: "teach me", timestamp: 1 } as never,
		{ id: "a1", role: "assistant", content: [{ type: "toolCall", id: "pd", name: "probe_done", arguments: {} }], api: "openai-completions", provider: "openrouter", model: "test", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, stopReason: "toolUse", timestamp: 1 } as never,
		{ id: "r1", role: "toolResult", toolCallId: "pd", toolName: "probe_done", content: [{ type: "text", text: "Dispatched." }], details: "Dispatched.", isError: false, timestamp: 1 } as never,
	];

	async function run(chatId: string) {
		const faux = createFauxCore({});
		faux.setResponses([() => fauxAssistantMessage("ok")]);
		const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
		const seen: Array<AgentBuildOptions & { teaching: boolean }> = [];
		const ack = await handleChatRequest(
			new Request("http://test/api/chat", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ chatId, input: { type: "text", text: "go on" } }),
			}),
			(opts): TeachingAgent => { seen.push(opts); return createTeacherAgent(undefined, { ...opts, engine }); },
		);
		assert.equal(ack.status, 200);
		const handle = runningTurn(chatId);
		if (handle) await new Response(handle.subscribe()).text();
		return seen[0]!;
	}

	const configured = (styleId?: string, kind?: "practice") => {
		const chat = chatStore.createChat("t", kind, undefined, styleId ? teachingStyleRefFor(styleId)! : undefined);
		chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
		return chat;
	};

	it("passes the session style body to the teacher", async () => {
		const chat = configured("guided-lesson");
		chatStore.saveMessages(chat.id, probeDone());
		const opts = await run(chat.id);
		assert.equal(opts.teaching, true);
		assert.equal(opts.teachingStyleBody, resolveBuiltinStyle("guided-lesson", {})!.body);
	});

	it("passes the snapshot body for a user style", async () => {
		const style = userStyle("Snapshot me.");
		const chat = configured(style.id);
		chatStore.saveMessages(chat.id, probeDone());
		teachingStyleStore.deleteStyle(style.id);
		const opts = await run(chat.id);
		assert.match(opts.teachingStyleBody ?? "", /Snapshot me/);
	});

	it("an unstyled record gives the teacher the Socratic body", async () => {
		const chat = configured();
		chatStore.saveMessages(chat.id, probeDone());
		assert.equal((await run(chat.id)).teachingStyleBody, teachingStyleBodyForRecord({}, {}));
	});

	it("never styles the prober", async () => {
		const chat = configured("guided-lesson");
		const opts = await run(chat.id);
		assert.equal(opts.teaching, false);
		assert.equal(opts.teachingStyleBody, undefined);
	});

	it("never styles a practice session", async () => {
		const chat = configured(undefined, "practice");
		assert.equal((await run(chat.id)).teachingStyleBody, undefined);
	});
});
