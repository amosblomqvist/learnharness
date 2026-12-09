import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createWorkerPool } from "../src/agent/image-processing/worker-pool.ts";

const dir = await mkdtemp(path.join(os.tmpdir(), "lh-worker-pool-"));
const script = path.join(dir, "echo-worker.mjs");
await writeFile(script, `
import { parentPort, threadId } from "node:worker_threads";
parentPort.on("message", ({ crash, delay = 0, value }) => {
	if (crash) process.exit(3);
	setTimeout(() => parentPort.postMessage({ threadId, value }), delay);
});
`);
after(() => rm(dir, { recursive: true, force: true }));

type Reply = { threadId: number; value: number };

test("sequential jobs reuse one worker", async () => {
	const pool = createWorkerPool(script, { size: 2, idleMs: 5000 });
	try {
		const ids = new Set<number>();
		for (let value = 0; value < 4; value++) {
			const reply = (await pool.run({ value })) as Reply;
			assert.equal(reply.value, value);
			ids.add(reply.threadId);
		}
		assert.equal(ids.size, 1);
	} finally { await pool.close(); }
});

test("concurrent jobs beyond pool size queue and each get their own reply", async () => {
	const pool = createWorkerPool(script, { size: 2, idleMs: 5000 });
	try {
		const replies = (await Promise.all([0, 1, 2, 3, 4].map((value) => pool.run({ value, delay: 20 })))) as Reply[];
		assert.deepEqual(replies.map((r) => r.value), [0, 1, 2, 3, 4]);
		assert.ok(new Set(replies.map((r) => r.threadId)).size <= 2);
	} finally { await pool.close(); }
});

test("a crashing worker rejects only its job and is replaced", async () => {
	const pool = createWorkerPool(script, { size: 1, idleMs: 5000 });
	try {
		const before = (await pool.run({ value: 1 })) as Reply;
		await assert.rejects(pool.run({ crash: true }), /exited/);
		const after = (await pool.run({ value: 2 })) as Reply;
		assert.equal(after.value, 2);
		assert.notEqual(after.threadId, before.threadId);
	} finally { await pool.close(); }
});

test("an aborted job rejects with the reason and the pool keeps working", async () => {
	const pool = createWorkerPool(script, { size: 1, idleMs: 5000 });
	try {
		const controller = new AbortController();
		const job = pool.run({ value: 1, delay: 5000 }, { signal: controller.signal });
		controller.abort(new Error("stop"));
		await assert.rejects(job, /stop/);
		assert.equal(((await pool.run({ value: 2 })) as Reply).value, 2);
	} finally { await pool.close(); }
});

test("idle workers are terminated and respawned on demand", async () => {
	const pool = createWorkerPool(script, { size: 1, idleMs: 30 });
	try {
		const first = (await pool.run({ value: 1 })) as Reply;
		await new Promise((r) => setTimeout(r, 150));
		const second = (await pool.run({ value: 2 })) as Reply;
		assert.notEqual(second.threadId, first.threadId);
	} finally { await pool.close(); }
});
