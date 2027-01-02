/**
 * Shift-left property & invariant tests for Workstream #1 (stat-validated
 * caches, Windows freshness, cache-poisoning immunity, async settle CAS, and
 * Chesterton's Fence parity). Runs under an isolated temp LH_DATA_DIR/LH_AUTH_FILE.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import type { FileStamp } from "../src/store/stat-cache.ts";

const TMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "lh-server-perf-inv-"));
process.env.LH_DATA_DIR = path.join(TMP_HOME, "data");
process.env.LH_AUTH_FILE = path.join(TMP_HOME, "auth.json");

const config = await import("../config.ts");
const { stampMatches } = await import("../src/store/stat-cache.ts");
const { chatStore, getChatForRead, observeChatWrites } = await import("../src/store/chats.ts");
const { jobStore, listMatchingJobsAsync } = await import("../src/store/jobs.ts");
const { graphStore } = await import("../src/store/graph.ts");
const { settingsStore } = await import("../src/store/settings.ts");
const { authStore } = await import("../src/store/auth.ts");
const { settleGraphLayout, settleGraphLayoutAsync } = await import("../src/core/layout-settle.ts");
const { commitPositions, commitPositionsAsync } = await import("../src/server/commit-positions.ts");
const { activityFeedAsync } = await import("../src/server/observability.ts");

after(() => fs.rmSync(TMP_HOME, { recursive: true, force: true }));

function makeStamp(overrides: Partial<FileStamp> = {}): FileStamp {
	return {
		dev: 1n,
		ino: 2n,
		size: 100n,
		mtimeNs: 1_000_000_000_000n,
		ctimeNs: 1_000_000_000_000n,
		mtimeMs: 1_000_000,
		capturedAtMs: 1_000_200,
		...overrides,
	};
}

describe("stat-cache racy-stat laws", () => {
	it("matches only settled identical stamps past the OS timestamp quantum", () => {
		const cached = makeStamp();
		const live = makeStamp();
		assert.equal(stampMatches(cached, live, 1_000_300), true);
	});

	it("rejects racily-captured stamps even long after mtime passes", () => {
		const racy = makeStamp({ capturedAtMs: 1_000_010 });
		const live = makeStamp({ capturedAtMs: 1_010_000 });
		assert.equal(stampMatches(racy, live, 1_010_000), false);
	});

	it("rejects future-dated mtimes and stamps inside the active 50ms window", () => {
		const cached = makeStamp();
		assert.equal(stampMatches(cached, makeStamp(), 1_000_049), false);
		assert.equal(stampMatches(cached, makeStamp({ mtimeMs: 1_000_500 }), 1_000_400), false);
	});

	it("rejects any change to dev, ino, size, mtimeNs, or ctimeNs", () => {
		const cached = makeStamp();
		assert.equal(stampMatches(cached, makeStamp({ dev: 9n }), 1_000_300), false);
		assert.equal(stampMatches(cached, makeStamp({ ino: 9n }), 1_000_300), false);
		assert.equal(stampMatches(cached, makeStamp({ size: 101n }), 1_000_300), false);
		assert.equal(stampMatches(cached, makeStamp({ mtimeNs: 1_000_000_000_001n }), 1_000_300), false);
		assert.equal(stampMatches(cached, makeStamp({ ctimeNs: 1_000_000_000_001n }), 1_000_300), false);
	});
});

describe("external-disk-edit freshness", () => {
	it("never serves stale data after same-size rapid overwrites followed by 80ms sleep", async () => {
		fs.mkdirSync(config.PATHS.chats, { recursive: true });
		for (let i = 0; i < 20; i++) {
			const id = `racy_prop_${String(i).padStart(2, "0")}`;
			const file = path.join(config.PATHS.chats, `${id}.json`);
			const oldRec = { id, title: "OLD001", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", version: 2, messages: [] };
			const newRec = { ...oldRec, title: "NEW001" };
			const oldStr = JSON.stringify(oldRec, null, "\t");
			const newStr = JSON.stringify(newRec, null, "\t");
			assert.equal(oldStr.length, newStr.length);
			fs.writeFileSync(file, oldStr, "utf8");
			assert.equal(getChatForRead(id)?.title, "OLD001");
			fs.writeFileSync(file, newStr, "utf8");
			await new Promise((r) => setTimeout(r, 80));
			assert.equal(getChatForRead(id)?.title, "NEW001", `iteration ${i} returned stale title`);
		}
	});

	it("observes immediate external edits to jobs, graph ledger, settings, and auth", async () => {
		const chat = chatStore.createChat("Freshness Chat");
		const job = jobStore.createJob({ kind: "research", chatId: chat.id, toolCallId: "tc_fresh", activity: "alpha" });
		const jobFile = path.join(config.PATHS.data, "jobs", `${job.id}.json`);
		const diskJob = JSON.parse(fs.readFileSync(jobFile, "utf8"));
		diskJob.activity = "bravo";
		fs.writeFileSync(jobFile, JSON.stringify(diskJob, null, "\t"), "utf8");
		const matched = await listMatchingJobsAsync((j) => j.id === job.id);
		assert.equal(matched[0]?.activity, "bravo");

		fs.mkdirSync(config.PATHS.graph, { recursive: true });
		fs.appendFileSync(
			config.LEDGER_FILES.nodes,
			`${JSON.stringify({ id: "n_ext", name: "Ext", statement: "External", aliases: [], createdAt: "2026-01-01T00:00:00.000Z", provenance: [{ chatId: chat.id, messageId: "" }] })}\n`,
			"utf8",
		);
		assert.equal(graphStore.readNodes().some((n) => n.id === "n_ext"), true);

		const sA = JSON.stringify({ version: 1, appearance: { theme: "default" } }, null, "\t");
		const sB = JSON.stringify({ version: 1, appearance: { theme: "nord-00" } }, null, "\t");
		assert.equal(sA.length, sB.length);
		fs.writeFileSync(config.SETTINGS_FILE, sA, "utf8");
		assert.equal(settingsStore.readSettings()?.appearance?.theme, "default");
		fs.writeFileSync(config.SETTINGS_FILE, sB, "utf8");
		assert.equal(settingsStore.readSettings()?.appearance?.theme, "nord-00");

		fs.writeFileSync(config.AUTH_FILE, JSON.stringify({ OPENAI_API_KEY: "sk-1" }), "utf8");
		assert.equal(authStore.authVars().OPENAI_API_KEY, "sk-1");
		fs.writeFileSync(config.AUTH_FILE, JSON.stringify({ OPENAI_API_KEY: "sk-2", ANTHROPIC_API_KEY: "sk-a" }), "utf8");
		assert.equal(authStore.authVars().ANTHROPIC_API_KEY, "sk-a");
	});
});

describe("cache-poisoning immunity across cached stores", () => {
	it("caller mutations never corrupt cached reads", async () => {
		const chat = chatStore.createChat("Poison Guard");
		chatStore.saveMessages(chat.id, [
			{ id: "m1", role: "user", content: [{ type: "text", text: "orig" }], timestamp: 1 },
		] as never);
		const job = jobStore.createJob({ kind: "research", chatId: chat.id, toolCallId: "tc_poison", activity: "orig-act" });
		graphStore.appendNode({
			id: "n_p1", name: "P1", statement: "S1", aliases: ["a1"], createdAt: "2026-01-01T00:00:00.000Z", provenance: [{ chatId: chat.id, messageId: "m1" }],
		});
		graphStore.appendChain({
			id: "arg_p1", premises: ["n_p1"], conclusion: "n_p1", createdAt: "2026-01-01T00:00:00.000Z", provenance: [{ chatId: chat.id, messageId: "" }],
		});
		graphStore.appendCheckpoint({ chatId: chat.id, foldedAt: "2026-01-01T00:00:00.000Z" });
		graphStore.upsertSource({ id: "src_p1", filePath: "/tmp/p1.md", importedAt: "2026-01-01T00:00:00.000Z" });
		graphStore.writePositions({ n_p1: { x: 11, y: 22 } });
		settingsStore.writeSettings({ version: 1, models: { strong: { model: { provider: "openai", id: "gpt-4.1" }, thinkingLevel: "off" } } });
		authStore.setAuthVar("POISON_TEST_KEY", "sk-safe");

		await new Promise((r) => setTimeout(r, 70));

		const c1 = chatStore.getChat(chat.id)!;
		c1.title = "MUTATED";
		(c1.messages[0] as { content: Array<{ text: string }> }).content[0]!.text = "MUTATED";
		assert.equal(chatStore.getChat(chat.id)?.title, "Poison Guard");
		assert.equal((chatStore.getChat(chat.id)?.messages[0] as { content: Array<{ text: string }> }).content[0]!.text, "orig");

		const l1 = chatStore.listChats();
		l1[0]!.title = "MUTATED";
		l1.push({ ...l1[0]!, id: "fake" });
		assert.notEqual(chatStore.listChats().find((c) => c.id === chat.id)?.title, "MUTATED");
		assert.equal(chatStore.listChats().some((c) => c.id === "fake"), false);

		const j1 = jobStore.getJob(job.id)!;
		j1.activity = "MUTATED";
		assert.equal(jobStore.getJob(job.id)?.activity, "orig-act");

		const n1 = graphStore.readNodes();
		const targetN = n1.find((n) => n.id === "n_p1")!;
		targetN.name = "MUTATED";
		targetN.aliases.push("MUTATED");
		targetN.provenance.push({ chatId: "bad", messageId: "" });
		const targetN2 = graphStore.readNodes().find((n) => n.id === "n_p1")!;
		assert.equal(targetN2.name, "P1");
		assert.deepEqual(targetN2.aliases, ["a1"]);
		assert.equal(targetN2.provenance.length, 1);

		const ch1 = graphStore.readChains();
		ch1[0]!.premises.push("MUTATED");
		assert.deepEqual(graphStore.readChains()[0]!.premises, ["n_p1"]);

		const cp1 = graphStore.readCheckpoints();
		cp1[0]!.foldedAt = "MUTATED";
		assert.equal(graphStore.readCheckpoints()[0]!.foldedAt, "2026-01-01T00:00:00.000Z");

		const src1 = graphStore.readSources();
		src1[0]!.filePath = "MUTATED";
		assert.equal(graphStore.readSources()[0]!.filePath, "/tmp/p1.md");

		const pos1 = graphStore.readPositions();
		pos1.n_p1!.x = 9999;
		assert.deepEqual(graphStore.readPositions().n_p1, { x: 11, y: 22 });

		const s1 = settingsStore.readSettings()!;
		s1.models!.strong!.model!.id = "MUTATED";
		assert.equal(settingsStore.readSettings()?.models?.strong?.model?.id, "gpt-4.1");

		const a1 = authStore.authVars();
		a1.POISON_TEST_KEY = "MUTATED";
		assert.equal(authStore.authVars().POISON_TEST_KEY, "sk-safe");
	});

	it("freezes getChatForRead in test mode while keeping getChat mutable and isolated", () => {
		const chat = chatStore.createChat("Readonly Guard");
		chatStore.saveMessages(chat.id, [{ id: "m1", role: "user", content: [{ type: "text", text: "orig" }], timestamp: 1 }] as never);

		const ro = getChatForRead(chat.id)!;
		assert.throws(() => { (ro as { title: string }).title = "MUTATED"; }, TypeError);
		assert.throws(() => { (ro.messages as unknown[]).push({ id: "m2" }); }, TypeError);
		assert.throws(() => { ((ro.messages[0] as { content: Array<{ text: string }> }).content[0]!).text = "MUTATED"; }, TypeError);

		const rw = chatStore.getChat(chat.id)!;
		rw.title = "MUTATED";
		(rw.messages[0] as { content: Array<{ text: string }> }).content[0]!.text = "MUTATED";
		assert.equal(getChatForRead(chat.id)?.title, "Readonly Guard");
		assert.equal((getChatForRead(chat.id)?.messages[0] as { content: Array<{ text: string }> }).content[0]!.text, "orig");
		assert.equal(chatStore.getChat(chat.id)?.title, "Readonly Guard");
	});
});

describe("async settle CAS and Chesterton's Fence parity", () => {
	it("settleGraphLayoutAsync does not clobber a newer commitPositionsAsync covering all nodes", async () => {
		for (let i = 0; i < 40; i++) {
			graphStore.appendNode({
				id: `n_cas_${String(i).padStart(2, "0")}`,
				name: `N${i}`,
				statement: `Stmt ${i}`,
				aliases: [],
				createdAt: "2026-01-01T00:00:00.000Z",
				provenance: [],
			});
		}
		const payload: Record<string, { x: number; y: number }> = {};
		for (const n of graphStore.readNodes()) payload[n.id] = { x: 123.5, y: -456.25 };
		for (const c of graphStore.readChains()) {
			if (c.premises.length > 1) payload[c.id] = { x: 123.5, y: -456.25 };
		}
		const settlePromise = settleGraphLayoutAsync(graphStore);
		await commitPositionsAsync(payload);
		await settlePromise;
		assert.deepEqual(graphStore.readPositions().n_cas_00, { x: 123.5, y: -456.25 });
	});

	it("preserves synchronous commitPositions and settleGraphLayout entrypoints", () => {
		const res = commitPositions({ n_cas_00: { x: 7, y: 8 } });
		assert.deepEqual(res.n_cas_00, { x: 7, y: 8 });
		assert.equal(settleGraphLayout(graphStore), undefined);
	});

	it("preserves antigravityResume invalidation, imageSnapshots, observeChatWrites, and empty-title parity", async () => {
		const chat = chatStore.createChat("Fence Check");
		chatStore.saveMessages(chat.id, [
			{ id: "u1", role: "user", content: [{ type: "text", text: "one" }], timestamp: 1 },
			{ id: "u2", role: "user", content: [{ type: "text", text: "two" }], timestamp: 2 },
		] as never);
		const rawImg = Buffer.alloc(128, 7);
		const snapId = createHash("sha256").update(rawImg).digest("hex");
		chatStore.saveImageSnapshot(chat.id, snapId, { mimeType: "image/png", data: rawImg.toString("base64"), width: 1, height: 1 });
		chatStore.saveAntigravityResume(chat.id, { sessionId: "s1", messageCount: 2, fingerprint: "b".repeat(64) });

		const observed: Array<{ transcriptChanged: boolean; title: string }> = [];
		const unsub = observeChatWrites(chatStore, chat.id, {
			committed: (rec, transcriptChanged) => observed.push({ transcriptChanged, title: rec.title }),
			invalidate: () => {},
		});
		try {
			chatStore.saveMessages(chat.id, [
				{ id: "u1", role: "user", content: [{ type: "text", text: "changed" }], timestamp: 1 },
				{ id: "u2", role: "user", content: [{ type: "text", text: "two" }], timestamp: 2 },
			] as never);
		} finally {
			unsub();
		}
		const onDisk = JSON.parse(fs.readFileSync(path.join(config.PATHS.chats, `${chat.id}.json`), "utf8"));
		assert.equal("antigravityResume" in onDisk, false);
		assert.equal(Boolean(onDisk.imageSnapshots?.[snapId]), true);
		assert.equal(observed.some((o) => o.transcriptChanged), true);

		// Empty-title parity in activityFeedAsync: "" stays "", never falls back to chatId.
		const emptyFile = path.join(config.PATHS.chats, `${chat.id}.json`);
		const raw = JSON.parse(fs.readFileSync(emptyFile, "utf8"));
		raw.title = "";
		fs.writeFileSync(emptyFile, JSON.stringify(raw, null, "\t"), "utf8");
		const job = jobStore.createJob({ kind: "research", chatId: chat.id, toolCallId: "tc_empty_title", activity: "working" });
		const feed = await activityFeedAsync();
		const row = feed.jobs.find((j) => j.id === job.id);
		assert.equal(row?.title, "");
	});
});
