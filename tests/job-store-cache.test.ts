import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-job-store-cache-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { jobStore } = await import("../src/store/jobs.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

describe("jobStore stat-validated cache", () => {
	it("reflects local updates, deletes, external edits, and isolates caller mutations", () => {
		const job = jobStore.createJob({ kind: "research", chatId: "c1", toolCallId: "tc1" });
		const first = jobStore.listJobs("c1");
		assert.equal(first.length, 1);
		assert.equal(first[0]?.activity, "starting");

		// Caller mutations (top-level and nested fields) must not corrupt cached entry.
		const file = path.join(TMP_DATA, "jobs", `${job.id}.json`);
		const withNested = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
		withNested.meta = { items: ["original"] };
		fs.writeFileSync(file, JSON.stringify(withNested, null, "\t"));

		const loaded = jobStore.listJobs("c1")[0] as ({ activity: string; meta?: { items: string[] } }) | undefined;
		if (loaded) {
			loaded.activity = "mutated";
			loaded.meta?.items.push("corrupted");
		}
		const reread = jobStore.getJob(job.id) as ({ activity: string; meta?: { items: string[] } }) | null;
		assert.equal(reread?.activity, "starting");
		assert.deepEqual(reread?.meta?.items, ["original"]);

		jobStore.updateJob(job.id, { activity: "fetching", status: "running" });
		assert.equal(jobStore.listJobs("c1")[0]?.activity, "fetching");

		// External file modification invalidates cache.
		// Reuse file path above
		const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { activity: string };
		raw.activity = "updated externally on disk";
		fs.writeFileSync(file, JSON.stringify(raw, null, "\t"));
		assert.equal(jobStore.listJobs("c1")[0]?.activity, "updated externally on disk");

		assert.equal(jobStore.deleteJobsForChat("c1"), 1);
		assert.equal(jobStore.listJobs("c1").length, 0);
	});
});
