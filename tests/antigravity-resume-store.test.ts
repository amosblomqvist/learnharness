import assert from "node:assert/strict";
import fs, { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { SideChatThread } from "../src/core/contracts/chat.ts";

const scratch = mkdtempSync(join(tmpdir(), "lh-agy-resume-store-"));
process.env.LH_DATA_DIR = scratch;
after(() => rmSync(scratch, { recursive: true, force: true }));
const { chatStore } = await import("../src/store/chats.ts");
const { PATHS } = await import("../config.ts");
const userMessage = (id: string, content: string): LhMessage => ({ id, role: "user", content, timestamp: 1 });
const reference = { sessionId: "private-cli-session", messageCount: 1, fingerprint: "a".repeat(64) };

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

test("parent chat settings or compaction atomically retire private side-thread references", () => {
	const chat = chatStore.createChat("Side parent invalidation");
	const input = userMessage("m1", "Lesson input");
	chatStore.saveMessages(chat.id, [input]);
	const thread: SideChatThread = { id: "side1", open: true, createdAt: chat.createdAt,
		anchor: { messageId: "m1", partId: "m1-t0", blockIndex: 0, blockText: "Lesson input" },
		messages: [{ id: "q1", role: "user", text: "Side question", at: chat.createdAt }],
	};
	chatStore.updateSideChats(chat.id, () => [thread]);
	chatStore.saveSideAntigravityResume(chat.id, thread, undefined, reference);
	chatStore.saveMessages(chat.id, [input, userMessage("m2", "Ordinary append")]);
	assert.deepEqual(chatStore.getSideAntigravityResume(chat.id, thread.id), reference);
	chatStore.saveSettings(chat.id, { model: { provider: "other", id: "model" } });
	assert.equal(chatStore.getSideAntigravityResume(chat.id, thread.id), undefined);
	assert.deepEqual(chatStore.getChat(chat.id)?.sideChats, [thread]);
	chatStore.saveSideAntigravityResume(chat.id, thread, undefined, reference);
	chatStore.saveMessages(chat.id, [...chatStore.getChat(chat.id)!.messages, { id: "compact", role: "custom", customType: "compaction", content: "Summary", timestamp: 2 }] as LhMessage[]);
	assert.equal(chatStore.getSideAntigravityResume(chat.id, thread.id), undefined);
	assert.deepEqual(chatStore.getChat(chat.id)?.sideChats, [thread]);
});

test("resume reference invalidates on prefix edits, compaction, settings changes, malformed metadata, and deletion", () => {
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
	assert.equal(chatStore.getChat(chat.id)!.antigravityResume, undefined);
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
