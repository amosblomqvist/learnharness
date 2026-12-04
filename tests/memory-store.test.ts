/**
 * The personal-memory fs adapter (src/store/memory.ts) and the memory
 * settings section end to end: sanitizer, resolution, PUT parser. Uses an
 * isolated data dir set before any store or config import.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { after, afterEach, describe, it } from "node:test";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-memory-store-"));
process.env.HOME = path.join(directory, "home");
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.mkdirSync(process.env.LH_DATA_DIR, { recursive: true });
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
const { MEMORY_DIR, MEMORY_FILE, MEMORY_USAGE_FILE } = await import("../config.ts");
const { memoryStore } = await import("../src/store/memory.ts");
const { applyMemoryOps, emptyMemory, memoryLimits, MEMORY_CAPACITY_TOKENS_FLOOR } = await import("../src/core/memory.ts");
const { subscribe } = await import("../src/core/events.ts");
const { DEFAULT_PROJECT_ID } = await import("../src/core/contracts/projects.ts");
const { FACTORY_SETTINGS, MEMORY_UPDATE_CHUNK_TOKENS_FLOOR, ROLE_SLOT, sanitizeUserSettings } = await import("../src/core/settings.ts");
const { memoryAutoUpdateEnabled, resolveRoleSpec, resolveSettings } = await import("../src/core/settings-resolution.ts");
const { parseMemorySettingsBody } = await import("../src/server/settings-body.ts");

after(() => fs.rmSync(directory, { recursive: true, force: true }));
afterEach(() => fs.rmSync(MEMORY_DIR, { recursive: true, force: true }));

describe("the memory store", () => {
	it("reads an empty memory when no file exists, without creating one", () => {
		const state = memoryStore.read();
		assert.equal(state.topics.length, 1);
		assert.equal(state.topics[0]!.id, "profile");
		assert.equal(fs.existsSync(MEMORY_FILE), false);
	});

	it("writes atomically, round-trips, and announces the change", () => {
		const events: string[] = [];
		const unsubscribe = subscribe((event) => events.push(event.type));
		const { state } = applyMemoryOps(emptyMemory("2026-12-01T00:00:00.000Z"), [
			{ op: "add_entry", topic: "profile", text: "Third-year EE undergraduate" },
		], { actor: "intake", projectId: DEFAULT_PROJECT_ID, limits: memoryLimits(), now: "2026-12-01T00:00:00.000Z" });
		memoryStore.write(state);
		unsubscribe();
		assert.deepEqual(memoryStore.read(), state);
		assert.deepEqual(events, ["memory-changed"]);
		assert.deepEqual(fs.readdirSync(MEMORY_DIR), ["memory.json"]);
	});

	it("keeps a topic's project on disk, still as version 1", () => {
		const { state } = applyMemoryOps(emptyMemory("2026-12-01T00:00:00.000Z"), [
			{ op: "create_topic", name: "Mechanics", description: "Newton's laws" },
		], { actor: "intake", projectId: "physics", limits: memoryLimits(), now: "2026-12-01T00:00:00.000Z" });
		memoryStore.write(state);
		const raw = JSON.parse(fs.readFileSync(MEMORY_FILE, "utf8")) as { version: number; topics: { projectId?: string }[] };
		assert.equal(raw.version, 1);
		assert.equal(raw.topics[1]!.projectId, "physics");
		assert.deepEqual(memoryStore.read(), state);
	});

	it("refuses to write a topic whose project is not a project id", () => {
		const state = emptyMemory("2026-12-01T00:00:00.000Z");
		const bad = { ...state, topics: [...state.topics, { id: "t_1", name: "X", description: "x", updatedAt: state.createdAt, entries: [], projectId: "../escape" }] };
		assert.throws(() => memoryStore.write(bad), /invalid or newer/);
		assert.equal(fs.existsSync(MEMORY_FILE), false);
	});

	it("refuses to write an invalid state", () => {
		assert.throws(() => memoryStore.write({ version: 1 } as never), /invalid or newer/);
		assert.equal(fs.existsSync(MEMORY_FILE), false);
	});

	it("throws on a corrupt or newer file rather than reading it as empty", () => {
		fs.mkdirSync(MEMORY_DIR, { recursive: true });
		fs.writeFileSync(MEMORY_FILE, JSON.stringify({ ...emptyMemory("2026-12-01T00:00:00.000Z"), version: 2 }));
		assert.throws(() => memoryStore.read(), /invalid or newer/);
		fs.writeFileSync(MEMORY_FILE, "{not json");
		assert.throws(() => memoryStore.read());
	});

	it("appends usage lines and skips unreadable ones", () => {
		assert.deepEqual(memoryStore.readUsage(), []);
		const entry = {
			at: "2026-12-01T00:00:00.000Z", role: "memoryWorker" as const, model: "openai:gpt", chatId: "chat_1",
			steps: [{ inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }],
		};
		memoryStore.appendUsage(entry);
		fs.appendFileSync(MEMORY_USAGE_FILE, "{torn\n\n");
		memoryStore.appendUsage({ ...entry, role: "memoryManager" });
		assert.deepEqual(memoryStore.readUsage().map((e) => e.role), ["memoryWorker", "memoryManager"]);
	});
});

describe("the memory settings section", () => {
	it("factory defaults: on, auto-updating, 4096-token chunks, 500K capacity", () => {
		assert.deepEqual(FACTORY_SETTINGS.memory, {
			enabled: true, autoUpdate: true, updateChunkTokens: 4096, capacityTokens: 500_000,
		});
		assert.deepEqual(resolveSettings(null).memory, FACTORY_SETTINGS.memory);
	});

	it("the sanitizer keeps valid values, drops junk and clamps numbers up to their floors", () => {
		assert.deepEqual(
			sanitizeUserSettings({ version: 1, memory: { enabled: false, autoUpdate: "no", updateChunkTokens: 10, capacityTokens: 123.9, extra: 1 } })?.memory,
			{ enabled: false, updateChunkTokens: MEMORY_UPDATE_CHUNK_TOKENS_FLOOR, capacityTokens: MEMORY_CAPACITY_TOKENS_FLOOR },
		);
		assert.deepEqual(sanitizeUserSettings({ version: 1, memory: { updateChunkTokens: -1, capacityTokens: "big" } })?.memory, {});
	});

	it("a stored intakeDismissed from before the intake lock is dropped on read", () => {
		assert.deepEqual(sanitizeUserSettings({ version: 1, memory: { enabled: true, intakeDismissed: true } })?.memory, { enabled: true });
		assert.equal("intakeDismissed" in resolveSettings({ version: 1, memory: { intakeDismissed: true } as never }).memory, false);
	});

	it("resolution overlays the record on the factory defaults", () => {
		const effective = resolveSettings({ version: 1, memory: { autoUpdate: false, capacityTokens: 20_000 } });
		assert.deepEqual(effective.memory, { ...FACTORY_SETTINGS.memory, autoUpdate: false, capacityTokens: 20_000 });
	});

	it("the worker gate needs both switches", () => {
		assert.equal(memoryAutoUpdateEnabled({ enabled: true, autoUpdate: true }), true);
		assert.equal(memoryAutoUpdateEnabled({ enabled: false, autoUpdate: true }), false);
		assert.equal(memoryAutoUpdateEnabled({ enabled: true, autoUpdate: false }), false);
	});

	it("the PUT parser is strict: wrong types and sub-floor numbers are rejected", () => {
		assert.deepEqual(parseMemorySettingsBody({}), { ok: true, settings: {} });
		assert.deepEqual(
			parseMemorySettingsBody({ enabled: true, autoUpdate: false, updateChunkTokens: 8192.7, capacityTokens: 250_000 }),
			{ ok: true, settings: { enabled: true, autoUpdate: false, updateChunkTokens: 8192, capacityTokens: 250_000 } },
		);
		// The retired invitation flag is no longer part of the section.
		assert.deepEqual(
			parseMemorySettingsBody({ enabled: true, intakeDismissed: true }),
			{ ok: true, settings: { enabled: true } },
		);
		for (const body of [null, { enabled: "yes" }, { updateChunkTokens: 499 }, { capacityTokens: 9_999 }, { capacityTokens: "1" }, { updateChunkTokens: Number.NaN }]) {
			assert.equal(parseMemorySettingsBody(body).ok, false, JSON.stringify(body));
		}
	});

	it("the manager draws from the strong slot and the worker from the cheap one, each overridable", () => {
		assert.equal(ROLE_SLOT.memoryManager, "strong");
		assert.equal(ROLE_SLOT.memoryWorker, "cheap");
		const record = {
			version: 1,
			models: { strong: { model: { provider: "a", id: "strong" } }, cheap: { model: { provider: "a", id: "cheap" } } },
			agent: { models: { memoryWorker: { model: { provider: "b", id: "pinned" } } } },
		};
		assert.equal(resolveRoleSpec("memoryManager", record)?.id, "strong");
		assert.equal(resolveRoleSpec("memoryWorker", record)?.id, "pinned");
		assert.equal(resolveRoleSpec("memoryWorker", { ...record, agent: {} })?.id, "cheap");
	});
});
