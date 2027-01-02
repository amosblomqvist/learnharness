import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { CompactionDeps } from "../src/server/compaction.ts";
import type { SideChatThread, TurnUsage } from "../src/core/contracts/chat.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-compaction-persist-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");
const fetch = globalThis.fetch;
globalThis.fetch = async () => { throw new Error("Unexpected network in compaction persistence tests"); };
after(() => {
	globalThis.fetch = fetch;
	fs.rmSync(root, { recursive: true, force: true });
});

const { PATHS } = await import("../config.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { awaitCompaction, compactionInFlight, ensureCompacted, kickCompaction } = await import("../src/server/compaction.ts");
const { activeCompactionOf, newUserMessage } = await import("../src/core/index.ts");
const { subscribe } = await import("../src/core/events.ts");

const usage = {
	input: 100, output: 21, cacheRead: 4, cacheWrite: 2, cacheWrite1h: 1, reasoning: 3, totalTokens: 127,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
const step = { inputTokens: 100, outputTokens: 21, cacheReadTokens: 4, cacheWriteTokens: 2, cacheWrite1hTokens: 1, reasoningTokens: 3 };
const deps: CompactionDeps = {
	chatStore,
	engine: { model: { provider: "offline-atomic-compaction", id: "fixture", contextWindow: 1_000_000 } } as CompactionDeps["engine"],
	modelId: "offline-atomic-compaction:fixture",
	kind: "teach",
	thresholdTokens: 40_000,
	systemPromptTokens: 100,
	summarize: async () => ({ summary: "Earlier synthetic lesson.", usage }),
};

function setup() {
	const chat = chatStore.createChat("Synthetic compaction persistence");
	const messages = [
		newUserMessage(`First section: ${"a".repeat(100_000)}`),
		newUserMessage(`Second section: ${"b".repeat(100_000)}`),
		newUserMessage(`Third section: ${"c".repeat(100_000)}`),
		newUserMessage("The latest learner message"),
	];
	chatStore.saveMessages(chat.id, messages);
	const existing: TurnUsage = { id: "existing", messageId: messages[0]!.id, at: chat.createdAt, model: deps.modelId, steps: [step] };
	chatStore.appendTurnUsage(chat.id, existing);
	return { chat, messages, existing, file: path.join(PATHS.chats, `${chat.id}.json`) };
}

for (const entrypoint of ["turn", "settle"] as const) {
	test(`automatic ${entrypoint} compaction saves its marker and usage before notifying, in one replacement`, async (t) => {
		const { chat, messages, existing, file } = setup();
		const realRename = fs.renameSync;
		let writes = 0;
		const rename = t.mock.method(fs, "renameSync", (...args: Parameters<typeof realRename>) => {
			if (args[1] === file && ++writes === 2) throw Object.assign(new Error("second replacement is unavailable"), { code: "EIO" });
			return realRename(...args);
		});
		const observed: boolean[] = [];
		const off = subscribe(event => {
			if (event.type !== "record-changed" || event.chatId !== chat.id) return;
			const record = chatStore.getChat(chat.id)!;
			const marker = activeCompactionOf(record.messages);
			observed.push(!!marker && record.turns?.at(-1)?.messageId === marker.id);
		});
		try {
			if (entrypoint === "turn") await ensureCompacted(deps, chat.id);
			else {
				kickCompaction(() => deps, chat.id);
				await awaitCompaction(chat.id);
			}
			const saved = chatStore.getChat(chat.id)!;
			const marker = activeCompactionOf(saved.messages);
			assert.ok(marker, "the fresh summary was persisted");
			assert.equal(saved.turns?.length, 2, "the persisted marker must not lose its matching usage");
			const turn = saved.turns![1]!;
			assert.deepEqual(saved.turns?.[0], existing);
			assert.deepEqual(saved.messages.slice(0, -1), messages);
			assert.deepEqual(turn, { id: turn.id, messageId: marker.id, at: marker.details.at, model: deps.modelId, steps: [step] });
			assert.deepEqual(observed, [true], "event readers see both halves of the committed record");
			assert.equal(writes, 1, "there is no second replacement to fail");
			assert.equal(compactionInFlight(chat.id), false);
		} finally { off(); rename.mock.restore(); }
	});
}

test("a failed replacement keeps the complete previous record and both native resume references, then retry commits both halves", async (t) => {
	const { chat, messages, file } = setup();
	const resume = { sessionId: "synthetic-main", messageCount: messages.length, fingerprint: "a".repeat(64) };
	const sideResume = { sessionId: "synthetic-side", messageCount: 1, fingerprint: "b".repeat(64) };
	const thread: SideChatThread = {
		id: "synthetic-side-thread", open: true, createdAt: chat.createdAt,
		anchor: { messageId: messages[0]!.id, partId: "first", blockIndex: 0, blockText: "Earlier section" },
		messages: [{ id: "side-input", role: "user", text: "Side test", at: chat.createdAt }],
	};
	chatStore.saveAntigravityResume(chat.id, resume);
	chatStore.updateSideChats(chat.id, () => [thread]);
	chatStore.saveSideAntigravityResume(chat.id, thread, undefined, sideResume);
	const before = fs.readFileSync(file, "utf8");
	const events: string[] = [];
	const off = subscribe(event => {
		if (!("chatId" in event) || event.chatId !== chat.id) return;
		if (event.type === "compaction-changed") events.push(String(event.running));
		if (event.type === "record-changed") events.push("record");
	});
	const realRename = fs.renameSync;
	const rename = t.mock.method(fs, "renameSync", (...args: Parameters<typeof realRename>) => {
		if (args[1] === file) throw Object.assign(new Error("synthetic commit failure"), { code: "EIO" });
		return realRename(...args);
	});
	try {
		await ensureCompacted(deps, chat.id);
		assert.deepEqual(events, ["true", "false"]);
		assert.equal(compactionInFlight(chat.id), false);
		assert.equal(fs.readFileSync(file, "utf8"), before, "the previous transcript, usage and private native cache remain byte-identical");
		assert.deepEqual(chatStore.getChat(chat.id)!.antigravityResume, resume);
		assert.deepEqual(chatStore.getSideAntigravityResume(chat.id, thread.id), sideResume);
	} finally { rename.mock.restore(); off(); }

	await ensureCompacted(deps, chat.id);
	const saved = chatStore.getChat(chat.id)!;
	const marker = activeCompactionOf(saved.messages);
	assert.ok(marker);
	assert.equal(saved.turns?.length, 2);
	assert.equal(saved.turns?.at(-1)?.messageId, marker.id);
	assert.equal(saved.antigravityResume, undefined);
	assert.equal(chatStore.getSideAntigravityResume(chat.id, thread.id), undefined);
	assert.deepEqual(saved.sideChats, [thread]);
});

test("a modeled Windows sharing violation cannot fall back to mutating a combined compaction write in place", async (t) => {
	const { chat, file } = setup();
	const before = fs.readFileSync(file, "utf8");
	const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
	const realRename = fs.renameSync;
	let attempts = 0;
	const rename = t.mock.method(fs, "renameSync", (...args: Parameters<typeof realRename>) => {
		if (args[1] === file) {
			attempts++;
			throw Object.assign(new Error("synthetic Windows sharing violation"), { code: "EACCES" });
		}
		return realRename(...args);
	});
	try {
		Object.defineProperty(process, "platform", { ...platform, value: "win32" });
		await ensureCompacted(deps, chat.id);
		assert.ok(attempts > 1, "the Windows sharing-violation retry path was used");
		assert.equal(fs.readFileSync(file, "utf8"), before, "no update reached the original file during the combined write");
		assert.equal(compactionInFlight(chat.id), false);
	} finally { Object.defineProperty(process, "platform", platform); rename.mock.restore(); }
});

test("a combined save deduplicates by request id, not message id, and preserves earlier usage", () => {
	const { chat, messages, existing } = setup();
	const entry: TurnUsage = { ...existing, id: "first", messageId: messages[1]!.id };
	chatStore.saveMessages(chat.id, messages, { usage: entry });
	chatStore.saveMessages(chat.id, messages, { usage: { ...entry, steps: [] } });
	chatStore.appendTurnUsage(chat.id, { ...entry, steps: [] });
	chatStore.appendTurnUsage(chat.id, { ...entry, id: "continuation" });
	chatStore.saveMessages(chat.id, messages, { usage: { ...entry, id: "continuation", steps: [] } });
	assert.deepEqual(chatStore.getChat(chat.id)?.turns, [existing, entry, { ...entry, id: "continuation" }]);
});

test("the combined transcript save preserves a plugin session's bound record and wire version", () => {
	const binding = { shape: "practice", recordKindId: "fixture:entry", lifecycle: "selected" } as const;
	const plugin = chatStore.createChat("Plugin session", "fixture:practice", binding);
	const message = newUserMessage("Practice history");
	const turn: TurnUsage = { id: "summary", messageId: message.id, at: plugin.createdAt, model: deps.modelId, steps: [step] };
	chatStore.saveMessages(plugin.id, [message], { usage: turn });
	const saved = chatStore.getChat(plugin.id)!;
	assert.equal(saved.version, plugin.version);
	assert.equal(saved.kind, plugin.kind);
	assert.deepEqual(saved.sessionKindBinding, binding);
	assert.deepEqual(saved.messages, [message]);
	assert.deepEqual(saved.turns, [turn]);
});
