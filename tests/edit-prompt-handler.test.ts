/**
 * Editing a sent prompt and re-running from it (issue #1636), server side.
 * An edit is ONE atomic rewrite-and-run: the target's text is replaced,
 * everything after it is discarded, and the turn runs on the rewritten record
 * without appending a second learner message. The fingerprint is the
 * compare-and-swap token; side threads/usage/snapshots/resume refs are
 * reconciled around the truncation. Scripted faux engines: no real provider
 * calls or learning data.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, type FauxResponseStep, type ImageContent, type UserMessage } from "@earendil-works/pi-ai";
import type { AgentBuildOptions, TeachingAgent } from "../src/agent/teacher-agent.ts";
import type { PiEngine } from "../src/agent/models.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { SideChatThread } from "../src/core/contracts.ts";

// Set the storage/auth seams BEFORE any app/config-loading imports.
assert.equal(process.env.NODE_ENV, "test", "Run with NODE_ENV=test; these tests must not invoke real providers.");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-edit-prompt-handler-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
process.env.OPENROUTER_API_KEY = "test-key-presence-gate";
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { beginTurn, endTurn, isTurnRunning } = await import("../src/server/turn-liveness.ts");
const { clearTurnFailure, rememberTurnFailure, runningTurn, turnFailure } = await import("../src/server/turn-runs.ts");
const { parkDismissal, takeParkedDismissal } = await import("../src/server/dismissal-park.ts");
const { promptEditFingerprint } = await import("../src/core/prompt-edit.ts");

after(() => {
	fs.rmSync(scratch, { recursive: true, force: true });
});

/** Record the actual model context after the app's native conversion. */
function scripted(steps: FauxResponseStep[]) {
	const contexts: string[][] = [];
	const histories: string[] = [];
	const faux = createFauxCore({});
	faux.setResponses(steps.map((step) => (context, options, state, model) => {
		contexts.push(context.messages.map((m) => m.role).filter((role) => role !== "system"));
		histories.push(JSON.stringify(context.messages));
		return typeof step === "function" ? step(context, options, state, model) : step;
	}));
	const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
	return { engine, contexts, histories };
}

function post(chatId: string, input: unknown): Request {
	return new Request("http://test/api/chat", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ chatId, input }),
	});
}

type AgentFactory = (opts: AgentBuildOptions & { teaching: boolean }) => TeachingAgent;

/** POST one event; after acceptance drain the server-owned turn. */
async function turn(engine: PiEngine, chatId: string, input: unknown, buildAgent?: AgentFactory): Promise<Response> {
	const ack = await handleChatRequest(
		post(chatId, input),
		buildAgent ?? ((opts) => createTeacherAgent(undefined, { ...opts, engine })),
	);
	if (ack.status === 200) {
		const handle = runningTurn(chatId);
		if (handle) await new Response(handle.subscribe()).text();
	}
	return ack;
}

function createConfiguredChat(title: string) {
	const chat = chatStore.createChat(title);
	chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	return chat;
}

const learner = (id: string, text: string, images?: ImageContent[]): LhMessage =>
	({ id, role: "user", content: images?.length ? [{ type: "text", text }, ...images] : text, timestamp: 1_700_000_000_000 }) as LhMessage;
const reply = (id: string, text = "reply"): LhMessage => ({ ...fauxAssistantMessage(text), id }) as LhMessage;

/** A plain two-exchange transcript: u1/a1 then u2/a2. */
function transcript(): LhMessage[] {
	return [learner("u1", "first prompt"), reply("a1", "first reply"), learner("u2", "second prompt"), reply("a2", "second reply")];
}

function edit(messageId: string, text: string, messages: readonly LhMessage[]) {
	// A well-formed placeholder for ineditable targets, so the request reaches
	// the handler's target validation instead of the wire parser.
	const fingerprint = promptEditFingerprint(messages, messageId)
		?? { expectedText: "", tailLength: 0, lastMessageId: "none", tailHash: "00000000" };
	return { type: "edit-prompt", messageId, text, fingerprint };
}

describe("editing a sent prompt (server)", () => {
	it("rewrites the target, discards the tail, and runs the turn without a second learner message", async () => {
		const { engine, contexts, histories } = scripted([() => fauxAssistantMessage("Edited reply.")]);
		const chat = createConfiguredChat("Test: edit prompt");
		const record = [learner("u0", "opening"), reply("a0"), learner("u1", "first prompt"), reply("a1", "first reply"), learner("u2", "second prompt"), reply("a2", "second reply")];
		chatStore.saveMessages(chat.id, record);

		const res = await turn(engine, chat.id, edit("u1", "first prompt, corrected", record));
		assert.equal(res.status, 200);

		const saved = chatStore.getChat(chat.id)!.messages;
		assert.deepEqual(saved.slice(0, 2).map((m) => m.id), ["u0", "a0"], "history before the edited prompt is kept");
		assert.equal(saved[2]!.id, "u1", "the edited prompt keeps its identity");
		assert.equal((saved[2] as UserMessage).content, "first prompt, corrected");
		assert.equal(saved.filter((m) => m.role === "user").length, 2, "no second copy of the edited prompt");
		assert.equal(saved.some((m) => m.id === "a1" || m.id === "u2" || m.id === "a2"), false, "everything after the target is discarded");
		assert.match(JSON.stringify(saved.at(-1)), /Edited reply/);
		assert.deepEqual(contexts.at(-1), ["user", "assistant", "user"], "the model sees the kept history and the edited prompt");
		assert.equal(histories.at(-1)!.split("first prompt, corrected").length - 1, 1, "the edited prompt appears exactly once in the model input");
	});

	it("rejects a stale fingerprint without writing or running", async () => {
		const { engine, contexts } = scripted([]);
		const chat = createConfiguredChat("Test: stale edit");
		const record = transcript();
		chatStore.saveMessages(chat.id, record);
		const stale = edit("u1", "corrected", record);
		chatStore.saveMessages(chat.id, [...record, learner("u3", "newer input")]);
		const before = chatStore.getChat(chat.id)!;

		const res = await turn(engine, chat.id, stale);
		assert.equal(res.status, 409);
		assert.match(await res.text(), /changed since you started editing/);
		assert.deepEqual(chatStore.getChat(chat.id), before);
		assert.equal(contexts.length, 0);
		assert.equal(isTurnRunning(chat.id), false);
	});

	it("rejects an in-place tail edit that length and last id cannot see (tailHash)", async () => {
		const { engine, contexts } = scripted([]);
		const chat = createConfiguredChat("Test: in-place tail edit");
		const record = transcript();
		chatStore.saveMessages(chat.id, record);
		const stale = edit("u1", "corrected", record);
		// Same message count, same final id, same target text: only a1 differs.
		chatStore.saveMessages(chat.id, [record[0]!, { ...record[1]!, content: [{ type: "text", text: "rewritten reply" }] } as LhMessage, record[2]!, record[3]!]);
		const before = chatStore.getChat(chat.id)!;

		const res = await turn(engine, chat.id, stale);
		assert.equal(res.status, 409);
		assert.deepEqual(chatStore.getChat(chat.id), before);
		assert.equal(contexts.length, 0);
	});

	it("refuses while a turn is running", async () => {
		const { engine, contexts } = scripted([]);
		const chat = createConfiguredChat("Test: edit while busy");
		const record = transcript();
		chatStore.saveMessages(chat.id, record);
		assert.equal(beginTurn(chat.id), true);
		try {
			const res = await turn(engine, chat.id, edit("u1", "corrected", record));
			assert.equal(res.status, 409);
			assert.match(await res.text(), /already running/);
		} finally {
			endTurn(chat.id);
		}
		assert.deepEqual(chatStore.getChat(chat.id)!.messages, record);
		assert.equal(contexts.length, 0);
	});

	it("refuses while compaction is running", async () => {
		const { engine, contexts } = scripted([]);
		const chat = createConfiguredChat("Test: edit while compacting");
		const record = transcript();
		chatStore.saveMessages(chat.id, record);
		const registry = globalThis as { __lhCompaction?: { inFlight: Map<string, Promise<void>> } };
		const state = (registry.__lhCompaction ??= { inFlight: new Map() });
		let release!: () => void;
		state.inFlight.set(chat.id, new Promise<void>((resolve) => { release = resolve; }));
		try {
			const res = await turn(engine, chat.id, edit("u1", "corrected", record));
			assert.equal(res.status, 409);
			assert.match(await res.text(), /already running/);
		} finally {
			state.inFlight.delete(chat.id);
			release();
		}
		assert.deepEqual(chatStore.getChat(chat.id)!.messages, record);
		assert.equal(contexts.length, 0);
	});

	it("rejects unknown and non-user targets with 400", async () => {
		const { engine, contexts } = scripted([]);
		const chat = createConfiguredChat("Test: ineditable target");
		const record = transcript();
		chatStore.saveMessages(chat.id, record);
		for (const messageId of ["missing", "a1"]) {
			const res = await turn(engine, chat.id, edit(messageId, "corrected", record));
			assert.equal(res.status, 400, messageId);
			assert.match(await res.text(), /ordinary learner message/);
		}
		assert.deepEqual(chatStore.getChat(chat.id)!.messages, record);
		assert.equal(contexts.length, 0);
	});

	it("preserves image blocks and every other field of the edited prompt", async () => {
		const { engine } = scripted([() => fauxAssistantMessage("ok")]);
		const chat = createConfiguredChat("Test: edit images");
		const image: ImageContent = { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" };
		const target = { id: "u1", role: "user", content: [{ type: "text", text: "look at this" }, image], timestamp: 123 } as LhMessage;
		const record = [target, reply("a1")];
		chatStore.saveMessages(chat.id, record);

		const res = await turn(engine, chat.id, edit("u1", "look again", record));
		assert.equal(res.status, 200);
		const saved = chatStore.getChat(chat.id)!.messages[0]!;
		assert.deepEqual((saved as UserMessage).content, [{ type: "text", text: "look again" }, image]);
		assert.equal(saved.id, "u1");
		assert.equal(saved.timestamp, 123);
	});

	it("prunes side threads anchored after the cut and keeps earlier ones", async () => {
		const { engine } = scripted([() => fauxAssistantMessage("ok")]);
		const chat = createConfiguredChat("Test: edit side threads");
		const record = transcript();
		chatStore.saveMessages(chat.id, record);
		const thread = (id: string, messageId: string): SideChatThread => ({
			id, anchor: { messageId, partId: `${messageId}-t0`, blockIndex: 0, blockText: "quote" },
			open: false, createdAt: "2026-01-01T00:00:00Z", messages: [],
		});
		chatStore.updateSideChats(chat.id, () => [thread("s-kept", "a1"), thread("s-dropped", "a2")]);

		const res = await turn(engine, chat.id, edit("u2", "second prompt, corrected", record));
		assert.equal(res.status, 200);
		assert.deepEqual(chatStore.getChat(chat.id)!.sideChats!.map((t) => t.id), ["s-kept"]);
	});

	it("keeps usage entries and image snapshots untouched", async () => {
		const { engine } = scripted([() => fauxAssistantMessage("ok")]);
		const chat = createConfiguredChat("Test: edit keeps money/artifacts");
		const record = transcript();
		chatStore.saveMessages(chat.id, record);
		const usage = { id: "old-turn", messageId: "a1", at: "2026-01-01T00:00:00Z", model: "faux:fixture", steps: [] };
		chatStore.appendTurnUsage(chat.id, usage);
		const data = "iVBORw0KGgo=";
		const snapshotId = createHash("sha256").update(Buffer.from(data, "base64")).digest("hex");
		chatStore.saveImageSnapshot(chat.id, snapshotId, { mimeType: "image/png", data, width: 1, height: 1 });

		const res = await turn(engine, chat.id, edit("u1", "corrected", record));
		assert.equal(res.status, 200);
		const saved = chatStore.getChat(chat.id)!;
		assert.deepEqual(saved.turns?.find((entry) => entry.id === "old-turn"), usage);
		assert.deepEqual(saved.imageSnapshots?.[snapshotId], { mimeType: "image/png", data, width: 1, height: 1 });
	});

	it("invalidates a native resume reference when the prefix is rewritten", async () => {
		const { engine } = scripted([() => fauxAssistantMessage("ok")]);
		const chat = createConfiguredChat("Test: edit resume ref");
		const record = transcript();
		chatStore.saveMessages(chat.id, record);
		chatStore.saveAntigravityResume(chat.id, { sessionId: "native-session", messageCount: record.length, fingerprint: "a".repeat(64) });
		assert.ok(chatStore.getChat(chat.id)!.antigravityResume);

		const res = await turn(engine, chat.id, edit("u2", "corrected", record));
		assert.equal(res.status, 200);
		assert.equal(chatStore.getChat(chat.id)!.antigravityResume, undefined);
	});

	it("clears the retained failure notice and drops a dismissal parked for the discarded tail", async () => {
		const { engine } = scripted([() => fauxAssistantMessage("ok")]);
		const chat = createConfiguredChat("Test: edit clears tail state");
		const record = transcript();
		chatStore.saveMessages(chat.id, record);
		rememberTurnFailure(chat.id, "old failure");
		parkDismissal(chat.id, { type: "dismiss", toolCallId: "call-1", answer: {} });
		try {
			const res = await turn(engine, chat.id, edit("u1", "corrected", record));
			assert.equal(res.status, 200);
			assert.equal(turnFailure(chat.id), undefined);
			assert.equal(takeParkedDismissal(chat.id), null);
		} finally {
			clearTurnFailure(chat.id);
			takeParkedDismissal(chat.id);
		}
	});
});
