import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { PluginBackgroundResult } from "../src/core/plugin-workers.ts";

const dataDir = mkdtempSync(join(tmpdir(), "lh-plugin-boot-recovery-"));
process.env.LH_DATA_DIR = dataDir;
after(() => { rmSync(dataDir, { recursive: true, force: true }); });

const { createPluginTaskRecordStore } = await import("../src/store/plugin-task-records.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { discardChatDeliveries, recoverStaleJobs, setTurnRunner } = await import("../src/server/jobs.ts");
const { initializePlugins } = await import("../src/server/plugins.ts");

async function flush() { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); }

test("boot failure before recoverTaskRecords does not register plugin job recovery or fail orphaned jobs (PH-7)", async () => {
	setTurnRunner(async () => 200);
	const pluginId = "orphaned-plugin";
	const taskDir = join(dataDir, "plugins", pluginId, "data", "tasks");
	const taskStore = createPluginTaskRecordStore(taskDir);
	const now = new Date().toISOString();
	taskStore.save({
		version: 1,
		id: "task-orphan",
		definitionId: "worker",
		requestId: "req-orphan",
		purpose: "background",
		input: { q: 1 },
		prompt: "Do work",
		model: { provider: "openai", id: "gpt-4o-mini" },
		createdAt: now,
		updatedAt: now,
		status: "running",
		turns: 0,
		messages: [{ role: "user", content: "Do work", timestamp: 1 }],
	});
	const chat = chatStore.createChat("Boot recovery order test");
	const job = jobStore.createJob({
		kind: "plugin",
		chatId: chat.id,
		toolCallId: "call-orphan",
		plugin: { pluginId, toolName: "orphan_tool", workerId: "worker", requestId: "req-orphan", taskId: "task-orphan" },
	});

	// Force host.initialize() to fail before recoverTaskRecords() runs.
	writeFileSync(join(dataDir, "plugins-state.json"), "{corrupt-state");
	await assert.rejects(initializePlugins(), /JSON|Expected/);

	const wake = () => globalThis as { __lhWakePipeline?: { lastSweepAt: number }; __lhPlugins?: { host: { dispose(): Promise<void> } } };
	if (wake().__lhWakePipeline) wake().__lhWakePipeline!.lastSweepAt = 0;
	recoverStaleJobs();
	await flush();

	const afterFailedBoot = jobStore.getJob(job.id)!;
	assert.equal(afterFailedBoot.status, "running", "orphaned job must not be failed before task recovery runs");
	assert.equal(afterFailedBoot.error, undefined);
	assert.equal(taskStore.get("task-orphan")?.status, "running");

	// Repair state and allow initialization + task recovery to complete cleanly.
	writeFileSync(join(dataDir, "plugins-state.json"), JSON.stringify({ version: 1, enabled: {}, communityEnabled: false }));
	mkdirSync(join(dataDir, "plugins"), { recursive: true });
	await wake().__lhPlugins?.host.dispose();
	delete wake().__lhPlugins;

	await initializePlugins();
	assert.equal(taskStore.get("task-orphan")?.status, "interrupted", "recoverTaskRecords sweeps running task to interrupted");

	if (wake().__lhWakePipeline) wake().__lhWakePipeline!.lastSweepAt = 0;
	recoverStaleJobs();
	await flush();

	const recovered = jobStore.getJob(job.id)!;
	assert.equal(recovered.status, "error");
	assert.equal((recovered.result as PluginBackgroundResult | undefined)?.outcome.status, "interrupted");
	assert.doesNotMatch(recovered.error ?? "", /unexpectedly running/);
	discardChatDeliveries(chat.id);
	await wake().__lhPlugins?.host.dispose();
});
