import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, it } from "node:test";
import { jobTools } from "../src/agent/tools/jobs.ts";
import type { JobStore } from "../src/core/ports.ts";
import type { JobRecord } from "../src/core/contracts.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-pdf-path-"));
const pdf = path.join(dir, "notes.pdf");
fs.writeFileSync(pdf, "%PDF-1.4\n");
after(() => fs.rmSync(dir, { recursive: true, force: true }));

function setup(existing: JobRecord | null = null) {
	const created: JobRecord[] = [];
	const spawned: { job: JobRecord; input: unknown }[] = [];
	const jobStore: Pick<JobStore, "createJob" | "findJobByToolCallId"> = {
		createJob: (init) => {
			const job: JobRecord = {
				id: `job_${created.length + 1}`, status: "running", activity: "", createdAt: "", updatedAt: "", ...init,
			};
			created.push(job);
			return job;
		},
		findJobByToolCallId: () => existing,
	};
	const tools = jobTools({ chatId: "c1", jobStore: jobStore as JobStore, spawn: (job, input) => { spawned.push({ job, input }); } });
	return { pdf: tools.pdf!, created, spawned };
}

it("a missing PDF path fails the call without starting a job", async () => {
	const t = setup();
	await assert.rejects(t.pdf.execute("call-1", { path: path.join(dir, "gone.pdf"), question: "q" }), /Cannot open PDF .*gone\.pdf: no such file/);
	assert.equal(t.created.length, 0);
	assert.equal(t.spawned.length, 0);
});

it("a folder fails the call too", async () => {
	const t = setup();
	await assert.rejects(t.pdf.execute("call-2", { path: dir, question: "q" }), /Cannot open PDF .*: it is not a regular file/);
	assert.equal(t.created.length, 0);
	assert.equal(t.spawned.length, 0);
});

it("an existing PDF dispatches a job, even with the padding the job runner trims", async () => {
	const t = setup();
	const out = await t.pdf.execute("call-3", { path: pdf, question: "q" });
	assert.match((out.content[0] as { text: string }).text, /^Dispatched \(job job_1\)\./);
	const padded = { path: ` ${pdf} `, question: "q" };
	await t.pdf.execute("call-5", padded);
	assert.equal(t.created.length, 2);
	assert.equal(t.spawned.length, 2);
	assert.deepEqual(t.created[1]!.input, padded);
	assert.deepEqual(t.spawned[1]!.input, padded);
});

it("aborting admission does not create or spawn a job", async () => {
	const t = setup();
	const controller = new AbortController();
	const execution = t.pdf.execute("call-abort", { path: pdf, question: "q" }, controller.signal);
	// The tool body starts in a microtask and awaits stat. Abort while that
	// async admission is pending so it cannot dispatch after cancellation.
	queueMicrotask(() => controller.abort());
	await assert.rejects(execution, { name: "AbortError" });
	assert.equal(t.created.length, 0);
	assert.equal(t.spawned.length, 0);
});

it("a call that already has a job is not re-checked (its file may since have moved)", async () => {
	const job: JobRecord = {
		id: "job_9", kind: "pdf", chatId: "c1", toolCallId: "call-4", status: "done", activity: "", createdAt: "", updatedAt: "",
	};
	const t = setup(job);
	const out = await t.pdf.execute("call-4", { path: path.join(dir, "gone.pdf"), question: "q" });
	assert.match((out.content[0] as { text: string }).text, /^Dispatched \(job job_9\)\./);
	assert.equal(t.created.length, 0);
	assert.equal(t.spawned.length, 0);
});
