import assert from "node:assert/strict";
import fs, { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { SideChatThread } from "../src/core/contracts/chat.ts";

const scratch = mkdtempSync(join(tmpdir(), "lh-agy-resume-store-"));
process.env.LH_DATA_DIR = scratch;
after(() => rmSync(scratch, { recursive: true, force: true }));
const { chatStore } = await import("../src/store/chats.ts");
const { PATHS } = await import("../config.ts");
const userMessage = (id: string, content: string): LhMessage => ({ id, role: "user", content, timestamp: 1 });
const reference = { sessionId: "private-cli-session", messageCount: 1, fingerprint: "a".repeat(64) };

function chatWithSideResume() {
	const chat = chatStore.createChat("Side parent invalidation");
	const input = userMessage("m1", "Lesson input");
	chatStore.saveMessages(chat.id, [input]);
	const thread: SideChatThread = { id: "side1", open: true, createdAt: chat.createdAt,
		anchor: { messageId: "m1", partId: "m1-t0", blockIndex: 0, blockText: "Lesson input" },
		messages: [{ id: "q1", role: "user", text: "Side question", at: chat.createdAt }],
	};
	chatStore.updateSideChats(chat.id, () => [thread]);
	chatStore.saveSideAntigravityResume(chat.id, thread, undefined, reference);
	return { chat, input, thread };
}

function holdChatRename(t: TestContext, id: string): string {
	// Model a Windows sharing violation that outlasts retries but does not
	// prevent the actual filesystem write. This is not a native handle test.
	const file = join(PATHS.chats, `${id}.json`);
	const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
	Object.defineProperty(process, "platform", { value: "win32" });
	t.after(() => Object.defineProperty(process, "platform", platform));
	const rename = fs.renameSync;
	t.mock.method(fs, "renameSync", (...args: Parameters<typeof rename>) => {
		if (args[1] === file) throw Object.assign(new Error("fixture sharing violation"), { code: "EPERM" });
		return rename(...args);
	});
	t.mock.method(console, "warn", () => {});
	return file;
}

test("native resume metadata is local-only, does not announce activity, survives new input, and can be invalidated before dispatch", () => {
	const chat = chatStore.createChat("Lesson");
	assert.equal(chatStore.getChat(chat.id)?.antigravityResume, undefined);
	const input = userMessage("m1", "First input");
	chatStore.saveMessages(chat.id, [input]);
	const updatedAt = chatStore.getChat(chat.id)!.updatedAt;
	chatStore.saveAntigravityResume(chat.id, { ...reference, prompt: "never store this" } as typeof reference);
	assert.deepEqual(chatStore.getChat(chat.id)!.antigravityResume, reference);
	assert.equal(chatStore.getChat(chat.id)!.updatedAt, updatedAt);
	assert(!JSON.stringify(chatStore.listChats()).includes(reference.sessionId));
	chatStore.saveMessages(chat.id, [input, userMessage("m2", "Next input")]);
	assert.deepEqual(chatStore.getChat(chat.id)!.antigravityResume, reference, "append-only input preserves exact synchronized prefix for runtime validation");
	const rename = fs.renameSync;
	try {
		fs.renameSync = () => { throw new Error("fixture atomic write failure"); };
		assert.throws(() => chatStore.saveAntigravityResume(chat.id), /fixture atomic write failure/);
		assert.deepEqual(chatStore.getChat(chat.id)!.antigravityResume, reference, "failed invalidation cannot pretend the old native reference was removed");
	} finally { fs.renameSync = rename; }
	chatStore.saveAntigravityResume(chat.id);
	assert.equal(chatStore.getChat(chat.id)!.antigravityResume, undefined, "invalidation is durable before native operation");
});

test("versioned native config fingerprint retains the same three-field record", () => {
	const chat = chatStore.createChat("Config update");
	chatStore.saveMessages(chat.id, [userMessage("m1", "First input")]);
	for (const version of [3, 4]) {
		const versioned = { ...reference, fingerprint: `v${version}:${"a".repeat(64)}:${"b".repeat(64)}:${"c".repeat(64)}` };
		chatStore.saveAntigravityResume(chat.id, versioned);
		assert.deepEqual(chatStore.getChat(chat.id)?.antigravityResume, versioned);
		assert.throws(() => chatStore.saveAntigravityResume(chat.id, { ...reference, fingerprint: `v${version}:${"a".repeat(64)}` }), /Invalid Antigravity resume/);
	}
	assert.throws(() => chatStore.saveAntigravityResume(chat.id, { ...reference, fingerprint: `v5:${"a".repeat(64)}:${"b".repeat(64)}:${"c".repeat(64)}` }), /Invalid Antigravity resume/);
});

test("parent chat settings retain private side-thread references but compaction retires them", () => {
	const { chat, input, thread } = chatWithSideResume();
	chatStore.saveMessages(chat.id, [input, userMessage("m2", "Ordinary append")]);
	assert.deepEqual(chatStore.getSideAntigravityResume(chat.id, thread.id), reference);
	chatStore.saveSettings(chat.id, { model: { provider: "other", id: "model" } });
	assert.deepEqual(chatStore.getSideAntigravityResume(chat.id, thread.id), reference);
	assert.deepEqual(chatStore.getChat(chat.id)?.sideChats, [thread]);
	chatStore.saveMessages(chat.id, [...chatStore.getChat(chat.id)!.messages, { id: "compact", role: "custom", customType: "compaction", content: "Summary", timestamp: 2 }] as LhMessage[]);
	assert.equal(chatStore.getSideAntigravityResume(chat.id, thread.id), undefined);
	assert.deepEqual(chatStore.getChat(chat.id)?.sideChats, [thread]);
});

test("modeled Windows: a retained side ref does not block saving main messages", (t) => {
	const { chat, input, thread } = chatWithSideResume();
	holdChatRename(t, chat.id);
	const appended = [input, userMessage("m2", "Ordinary append")];
	chatStore.saveMessages(chat.id, appended);
	assert.deepEqual(chatStore.getChat(chat.id)?.messages, appended);
	assert.deepEqual(chatStore.getSideAntigravityResume(chat.id, thread.id), reference);

	const rewritten = [userMessage(input.id, "Edited lesson"), appended[1]!];
	chatStore.saveMessages(chat.id, rewritten);
	assert.deepEqual(chatStore.getChat(chat.id)?.messages, rewritten);
	assert.deepEqual(chatStore.getChat(chat.id)?.sideChats, [thread]);
	assert.equal(chatStore.getSideAntigravityResume(chat.id, thread.id), undefined);
});

test("modeled Windows: a retained side ref does not block saving settings", (t) => {
	const { chat, thread } = chatWithSideResume();
	holdChatRename(t, chat.id);
	const settings = { model: { provider: "other", id: "model" } };
	chatStore.saveSettings(chat.id, settings);
	assert.deepEqual(chatStore.getChat(chat.id)?.settings, settings);
	assert.deepEqual(chatStore.getChat(chat.id)?.sideChats, [thread]);
	assert.deepEqual(chatStore.getSideAntigravityResume(chat.id, thread.id), reference);
});

test("modeled Windows: side history saves retain a ref only with its original prefix", (t) => {
	const { chat, thread } = chatWithSideResume();
	holdChatRename(t, chat.id);
	const appended: SideChatThread = { ...thread, messages: [...thread.messages, { id: "a1", role: "assistant", text: "Answer", at: chat.createdAt }] };
	chatStore.updateSideChats(chat.id, () => [appended]);
	assert.deepEqual(chatStore.getChat(chat.id)?.sideChats, [appended]);
	assert.deepEqual(chatStore.getSideAntigravityResume(chat.id, thread.id), reference);

	const rewritten = { ...appended, messages: [{ ...thread.messages[0]!, text: "Edited question" }, appended.messages[1]!] };
	chatStore.updateSideChats(chat.id, () => [rewritten]);
	assert.deepEqual(chatStore.getChat(chat.id)?.sideChats, [rewritten]);
	assert.equal(chatStore.getSideAntigravityResume(chat.id, thread.id), undefined);
});

test("modeled Windows: native transcript settlement still fails closed with a retained side ref", (t) => {
	const { chat, input, thread } = chatWithSideResume();
	const file = holdChatRename(t, chat.id);
	const before = readFileSync(file, "utf8");
	assert.throws(() => chatStore.saveMessages(chat.id, [input, userMessage("m2", "Native turn output")], { nativeSettlement: true }), { code: "EPERM" });
	const newThread = { ...thread, id: "side2" };
	assert.throws(() => chatStore.updateSideChats(chat.id, () => [thread, newThread], { nativeSettlement: true }), { code: "EPERM" });
	assert.equal(readFileSync(file, "utf8"), before, "neither the transcript nor the retained reference changes");
});

for (const kind of ["main", "side"] as const) test(`modeled Windows: native ${kind} settlement fails closed without a side ref`, (t) => {
	const { chat, input, thread } = chatWithSideResume();
	chatStore.saveSideAntigravityResume(chat.id, thread, reference);
	assert.equal(chatStore.getSideAntigravityResume(chat.id, thread.id), undefined);
	if (kind === "main") chatStore.saveAntigravityResume(chat.id, reference);
	const file = holdChatRename(t, chat.id);
	const before = readFileSync(file, "utf8");
	if (kind === "main") {
		assert.throws(() => chatStore.saveMessages(chat.id, [input, userMessage("m2", "Native turn output")], { nativeSettlement: true }), { code: "EPERM" });
	} else {
		const answer = { id: "a1", role: "assistant" as const, text: "Native side answer", at: chat.createdAt };
		assert.throws(() => chatStore.updateSideChats(chat.id, () => [{ ...thread, messages: [...thread.messages, answer] }], { nativeSettlement: true }), { code: "EPERM" });
	}
	assert.equal(readFileSync(file, "utf8"), before);
});

test("modeled Windows: native resume invalidation and side settlement still require atomic writes", (t) => {
	const { chat, thread } = chatWithSideResume();
	chatStore.saveAntigravityResume(chat.id, reference);
	const file = holdChatRename(t, chat.id);
	const before = readFileSync(file, "utf8");
	assert.throws(() => chatStore.saveAntigravityResume(chat.id), { code: "EPERM" });
	assert.equal(readFileSync(file, "utf8"), before);
	const messages: SideChatThread["messages"] = [...thread.messages, { id: "a1", role: "assistant", text: "Answer", at: chat.createdAt }];
	assert.throws(() => chatStore.saveSideAntigravityResume(chat.id, thread, reference, { ...reference, messageCount: 2 }, messages), { code: "EPERM" });
	assert.equal(readFileSync(file, "utf8"), before, "neither the new ref nor the side messages landed");
});

test("modeled Windows: ordinary saves fall back without a side ref as before", (t) => {
	const chat = chatStore.createChat("Main only");
	const input = userMessage("m1", "First input");
	chatStore.saveMessages(chat.id, [input]);
	chatStore.saveAntigravityResume(chat.id, reference);
	holdChatRename(t, chat.id);
	const appended = [input, userMessage("m2", "Ordinary append")];
	chatStore.saveMessages(chat.id, appended);
	assert.deepEqual(chatStore.getChat(chat.id)?.messages, appended);
	assert.deepEqual(chatStore.getChat(chat.id)?.antigravityResume, reference);
});

test("main reference survives settings changes but not prefix edits, compaction, malformed metadata, or deletion", () => {
	const chat = chatStore.createChat("Other lesson");
	const input = userMessage("m1", "First input");
	chatStore.saveMessages(chat.id, [input]);
	chatStore.saveAntigravityResume(chat.id, reference);
	chatStore.saveMessages(chat.id, [userMessage("m1", "Edited input")]);
	assert.equal(chatStore.getChat(chat.id)!.antigravityResume, undefined, "same ID is not the same prefix");
	chatStore.saveAntigravityResume(chat.id, reference);
	chatStore.saveMessages(chat.id, [...chatStore.getChat(chat.id)!.messages, { id: "compact", role: "custom", customType: "compaction", content: "Summary", timestamp: 2 }] as LhMessage[]);
	assert.equal(chatStore.getChat(chat.id)!.antigravityResume, undefined);
	chatStore.saveAntigravityResume(chat.id, reference);
	chatStore.saveSettings(chat.id, { model: { provider: "other", id: "model" } });
	assert.deepEqual(chatStore.getChat(chat.id)!.antigravityResume, reference);
	assert.throws(() => chatStore.saveAntigravityResume(chat.id, { ...reference, messageCount: 999 }), /Invalid Antigravity resume/);
	const file = join(PATHS.chats, `${chat.id}.json`);
	const malformed = JSON.parse(readFileSync(file, "utf8"));
	malformed.antigravityResume = { ...reference, fingerprint: "not-a-fingerprint" };
	writeFileSync(file, JSON.stringify(malformed));
	assert.equal(chatStore.getChat(chat.id)!.antigravityResume, undefined);
	assert.equal(chatStore.getChat(chat.id)!.messages.length, 2, "a bad local cache cannot hide learning history");
	chatStore.saveAntigravityResume(chat.id, reference);
	assert(chatStore.deleteChat(chat.id));
	assert.equal(chatStore.getChat(chat.id), null);
});
