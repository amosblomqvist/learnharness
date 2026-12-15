import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fauxAssistantMessage, type AssistantMessage } from "@earendil-works/pi-ai";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chat-cut-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");
after(() => fs.rmSync(root, { recursive: true, force: true }));

const core = await import("../src/core/index.ts");
const { POST: rewind } = await import("../app/api/chats/[id]/rewind/route.ts");
const { POST: branch } = await import("../app/api/chats/[id]/branch/route.ts");
const { stores } = await import("../src/server/stores.ts");
const { chatDirectory } = await import("../src/server/chat-organization.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
import type { LhMessage, PlanTree, SideChatThread } from "../src/core/index.ts";

const { branchCut, branchTitle, coverageSlots, pendingQuestionOf, rewindCut, rewindableMessageIds, ChatCutError } = core;

const user = (id: string, content = id): LhMessage => ({ id, role: "user", content, timestamp: 1 });
const teacher = (id: string, ...calls: [callId: string, name: string, args?: Record<string, string>][]): LhMessage => ({
	...fauxAssistantMessage(`prose ${id}`), id, stopReason: calls.length ? "toolUse" : "stop",
	content: [{ type: "text", text: `prose ${id}` }, ...calls.map(([callId, name, args]) => ({ type: "toolCall" as const, id: callId, name, arguments: args ?? {} }))],
} as AssistantMessage & { id: string });
const result = (id: string, toolCallId: string, toolName: string, details: unknown = {}): LhMessage =>
	({ id, role: "toolResult", toolCallId, toolName, content: [{ type: "text", text: "ok" }], details, isError: false, timestamp: 1 }) as LhMessage;
const steer = (jobId: string, toolCallId: string): LhMessage =>
	({ id: `steer_${jobId}`, role: "custom", customType: "subagent-steer", content: "done", display: true, details: { jobId, kind: "demo", toolCallId, result: {} }, timestamp: 1 });
const tree = (slug: string): PlanTree => ({ nodes: [{ id: slug, title: slug }], edges: [], version: 1 } as unknown as PlanTree);
const thread = (id: string, messageId: string): SideChatThread =>
	({ id, anchor: { messageId, partId: `${messageId}-t0`, blockIndex: 0, blockText: "x" }, open: false, createdAt: "2026-01-01T00:00:00.000Z", messages: [] });
const ASK = { question: "Which one?" };
const ids = (messages: readonly { id: string }[]) => messages.map((message) => message.id);

/** u1 → plan + question → answer → u2 → new plan → u3 → reply */
const lesson = (): LhMessage[] => [
	user("u1"),
	teacher("a1", ["plan1", "plan_init"]),
	result("r1", "plan1", "plan_init", { ok: true, tree: tree("first") }),
	teacher("a2", ["ask1", "ask_user_question", ASK]),
	result("answer1", "ask1", "ask_user_question", { kind: "ask", text: "One" }),
	teacher("a3"),
	user("u2"),
	teacher("a4", ["plan2", "plan_init"]),
	result("r4", "plan2", "plan_init", { ok: true, tree: tree("second") }),
	teacher("a5"),
	user("u3"),
	teacher("a6"),
];

describe("cut points", () => {
	it("an edit cuts right before the message and falls back to the plan and side chats that remain", () => {
		const cut = rewindCut({ messages: lesson(), sideChats: [thread("kept", "a3"), thread("gone", "a5")] }, "u2");
		assert.deepEqual(ids(cut.messages), ["u1", "a1", "r1", "a2", "answer1", "a3"]);
		assert.deepEqual(cut.tree, tree("first"));
		assert.deepEqual(ids(cut.sideChats), ["kept"]);
		assert.equal(rewindCut({ messages: lesson() }, "u1").tree, undefined);
	});

	it("refuses anything but a learner message, and one sent while the teacher was working", () => {
		assert.throws(() => rewindCut({ messages: lesson() }, "a3"), ChatCutError);
		assert.throws(() => rewindCut({ messages: lesson() }, "missing"), ChatCutError);
		const steered = [user("u1"), teacher("a1", ["c1", "read"]), result("r1", "c1", "read"), user("mid"), teacher("a2")];
		assert.deepEqual([...rewindableMessageIds(steered)], ["u1"]);
	});

	it("a branch from a question keeps it open; from a later step keeps the answer", () => {
		const open = branchCut({ messages: lesson() }, "a2");
		assert.deepEqual(ids(open.messages), ["u1", "a1", "r1", "a2"]);
		assert.equal(pendingQuestionOf(open.messages)?.toolCallId, "ask1");
		const answered = branchCut({ messages: lesson() }, "a3");
		assert.equal(answered.messages.at(-1)?.id, "a3");
		assert.equal(pendingQuestionOf(answered.messages), null);
		assert.deepEqual(ids(branchCut({ messages: lesson() }, "a1").messages), ["u1", "a1", "r1"]);
		assert.throws(() => branchCut({ messages: lesson() }, "u2"), ChatCutError);
	});

	it("keeps a background result that landed after the cut for work started before it", () => {
		const messages = [user("u1"), teacher("a1", ["job1", "demo"]), result("r1", "job1", "demo"), teacher("a2"), user("u2"), teacher("a3", ["job2", "demo"]), result("r3", "job2", "demo"), steer("one", "job1"), steer("two", "job2"), teacher("a4")];
		assert.deepEqual(ids(rewindCut({ messages }, "u2").messages), ["u1", "a1", "r1", "a2", "steer_one"]);
	});

	it("numbers branch titles in one series", () => {
		assert.equal(branchTitle("Limits", []), "Limits (branch)");
		assert.equal(branchTitle("Limits (branch)", ["Limits", "Limits (branch)"]), "Limits (branch 2)");
	});
});

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const post = (body: unknown) => new Request("http://localhost/x", { method: "POST", body: JSON.stringify(body) });
function seed() {
	const chat = stores.chatStore.createChat("Limits");
	stores.chatStore.saveMessages(chat.id, lesson());
	stores.chatStore.saveTree(chat.id, tree("second"));
	stores.chatStore.saveNotes(chat.id, "my notes");
	stores.chatStore.saveSettings(chat.id, { model: { provider: "openai", id: "x" } });
	stores.chatStore.updateSideChats(chat.id, () => [thread("kept", "a3"), thread("gone", "a5")]);
	stores.chatStore.appendTurnUsage(chat.id, { id: "t1", messageId: "a1", at: "2026-01-01", model: "openai:x", steps: [] });
	return chat.id;
}

describe("routes", () => {
	it("delete removes the message and what follows, and keeps the usage log", async () => {
		const id = seed();
		const response = await rewind(post({ messageId: "u2", intent: "delete" }), params(id));
		assert.equal(response.status, 200);
		const record = stores.chatStore.getChat(id)!;
		assert.equal(record.messages.at(-1)?.id, "a3");
		assert.deepEqual(record.tree, tree("first"));
		assert.deepEqual(ids(record.sideChats!), ["kept"]);
		assert.equal(record.turns?.length, 1);
		assert.equal((await rewind(post({ messageId: "u2", intent: "delete" }), params(id))).status, 400);
	});

	it("an edit that could not be resent changes nothing", async () => {
		const id = seed();
		const before = stores.chatStore.getChat(id);
		assert.equal((await rewind(post({ messageId: "u2", intent: "edit" }), params(id))).status, 503);
		assert.deepEqual(stores.chatStore.getChat(id), before);
	});

	it("refuses while a turn runs, for an archived session and for a bad body", async () => {
		const id = seed();
		const before = stores.chatStore.getChat(id);
		beginTurn(id);
		assert.equal((await rewind(post({ messageId: "u2", intent: "delete" }), params(id))).status, 409);
		assert.equal((await branch(post({ messageId: "a3" }), params(id))).status, 409);
		endTurn(id);
		assert.equal((await rewind(post({ messageId: "u2" }), params(id))).status, 400);
		assert.equal((await branch(post({}), params(id))).status, 400);
		assert.equal((await branch(post({ messageId: "a3" }), params("nope"))).status, 404);
		chatDirectory.change({ action: "archive", kind: "chat", id });
		assert.equal((await rewind(post({ messageId: "u2", intent: "delete" }), params(id))).status, 400);
		assert.equal((await branch(post({ messageId: "a3" }), params(id))).status, 400);
		assert.deepEqual(stores.chatStore.getChat(id), before);
	});

	it("a branch copies the session up to the step, in the same folder, without its costs", async () => {
		const id = seed();
		const folderId = chatDirectory.change({ action: "create-folder", name: "Maths", parentId: null }).createdFolderId!;
		chatDirectory.change({ action: "move", kind: "chat", id, parentId: folderId });
		const slots = coverageSlots(lesson());
		for (const at of [5, 9]) stores.graphStore.appendCoverage({ chatId: id, fp: slots[at]!.fp, tokens: 3, foldedAt: "2026-01-01" });
		const before = stores.chatStore.getChat(id);

		const response = await branch(post({ messageId: "a3" }), params(id));
		assert.equal(response.status, 200);
		const { id: copyId, title } = await response.json();
		const copy = stores.chatStore.getChat(copyId)!;
		assert.equal(title, "Limits (branch)");
		assert.deepEqual(ids(copy.messages), ["u1", "a1", "r1", "a2", "answer1", "a3"]);
		assert.deepEqual(copy.tree, tree("first"));
		assert.equal(copy.notes, "my notes");
		assert.deepEqual(copy.settings, before!.settings);
		assert.deepEqual(ids(copy.sideChats!), ["kept"]);
		assert.equal(copy.turns, undefined);
		assert.equal(chatDirectory.read().chats.find((chat) => chat.id === copyId)?.folderId, folderId);
		assert.deepEqual(stores.graphStore.readCoverage().filter((row) => row.chatId === copyId).map((row) => row.fp), [slots[5]!.fp]);
		assert.deepEqual(stores.chatStore.getChat(id), before);
	});
});
