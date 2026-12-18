/**
 * Activity-feed tests — the dock's composition (server/observability.ts).
 *
 * Real stores with fixture chats/jobs, cleaned up in a top-level test.
 * Verifies the cross-chat gathering, running-only filtering, title joins,
 * stable oldest-first ordering, and busy-chat reporting.
 */
import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs";
import * as path from "node:path";

import { chatStore } from "../src/store/chats.ts";
import { jobStore } from "../src/store/jobs.ts";
import { PATHS } from "../config.ts";
import { activityFeed } from "../src/server/observability.ts";

test("activityFeed: running jobs across ALL chats, running-only, title-joined, oldest first", (t) => {
	const chatA = chatStore.createChat("feed chat A");
	const chatB = chatStore.createChat("feed chat B");
	// job ids tracked as created — the finally cleanup stays scoped to them even
	// if the test throws mid-way (test files run as concurrent processes over
	// the shared data/ scratch; wiping the whole jobs dir would delete other
	// processes' live fixtures — the wave-4 flake lesson)
	const createdJobs: string[] = [];
	try {
		const jobA = jobStore.createJob({ kind: "research", chatId: chatA.id, toolCallId: "tc_a" });
		const jobB = jobStore.createJob({ kind: "demo", chatId: chatB.id, toolCallId: "tc_b" });
		const jobDone = jobStore.createJob({ kind: "research", chatId: chatA.id, toolCallId: "tc_done" });
		createdJobs.push(jobA.id, jobB.id, jobDone.id);
		jobStore.updateJob(jobDone.id, { status: "done" });
		const jobB2 = jobStore.createJob({ kind: "research", chatId: chatB.id, toolCallId: "tc_b2" });
		createdJobs.push(jobB2.id);
		const incompleteId = `${jobB2.id}_incomplete`;
		fs.writeFileSync(path.join(PATHS.data, "jobs", `${incompleteId}.json`), JSON.stringify({ chatId: "unrelated" }));
		createdJobs.push(incompleteId);
		// make jobB2 the MOST recently active → should still sort AFTER jobA/jobB (oldest-first).
		// Explicit later timestamp: the real bump can land in the same ms as creation.
		jobStore.updateJob(jobB2.id, { activity: "second step", updatedAt: new Date(Date.now() + 10).toISOString() });

		const read = t.mock.method(jobStore, "listJobs");
		const feed = activityFeed();
		assert.deepEqual(read.mock.calls.map((call) => call.arguments[0]), [undefined], "the feed scans the job files once globally");
		const feedJobs = feed.jobs.filter((j) => [jobA.id, jobB.id, jobB2.id].includes(j.id));
		assert.equal(feedJobs.length, 3); // done job filtered out
		for (const j of feedJobs) {
			assert.ok(j.title.length > 0, "title joined onto every job");
			assert.equal(typeof j.chatId, "string");
		}
		// title join is the chat's title
		assert.equal(feedJobs.find((j) => j.id === jobA.id)?.title, "feed chat A");
		// oldest-first on updatedAt: jobA/jobB created before jobB2's bump
		const order = feedJobs.map((j) => j.id);
		assert.equal(order.indexOf(jobB2.id), order.length - 1);

		// extraction runs are absent when the pipeline is idle (registry empty)
		assert.deepEqual(feed.extractions, []);
	} finally {
		fs.unlinkSync(`${PATHS.chats}/${chatA.id}.json`);
		fs.unlinkSync(`${PATHS.chats}/${chatB.id}.json`);
		const jobsDir = path.join(PATHS.data, "jobs");
		for (const id of createdJobs) {
			fs.unlinkSync(path.join(jobsDir, `${id}.json`));
		}
	}
});

test("activityFeed: equal activity timestamps use chat order, not the global job-file order", (t) => {
	const chats = [chatStore.createChat("Tie A"), chatStore.createChat("Tie B")];
	const fixtures: string[] = [];
	try {
		for (const chat of chats) for (const suffix of ["one", "two"]) {
			const job = jobStore.createJob({ kind: "research", chatId: chat.id, toolCallId: "tie-" + suffix });
			fixtures.push(job.id);
			jobStore.updateJob(job.id, { updatedAt: "2026-01-03T00:00:00.000Z" });
		}
		const selected = new Set(fixtures);
		const onDisk = jobStore.listJobs().filter(job => selected.has(job.id));
		assert.equal(onDisk.length, 4);
		const chatOrder = [...chats].sort((a, b) => Number(a.id === onDisk[0]!.chatId) - Number(b.id === onDisk[0]!.chatId));
		for (const [i, chat] of chatOrder.entries()) {
			const file = path.join(PATHS.chats, chat.id + ".json");
			const saved = JSON.parse(fs.readFileSync(file, "utf8"));
			fs.writeFileSync(file, JSON.stringify({ ...saved, updatedAt: new Date(Date.UTC(2026, 0, 4 - i)).toISOString() }));
		}
		assert.deepEqual(chatStore.listChats().filter(chat => chats.some(x => x.id === chat.id)).map(chat => chat.id),
			chatOrder.map(chat => chat.id), "the two real stores deliberately disagree about the tie order");

		const expected = chatOrder.flatMap(chat => onDisk.filter(job => job.chatId === chat.id).map(job => job.id));
		assert.notDeepEqual(onDisk.map(job => job.id), expected, "the fixture would fail if globally encountered files decided ties");
		const read = t.mock.method(jobStore, "listJobs");
		assert.deepEqual(activityFeed().jobs.filter(job => selected.has(job.id)).map(job => job.id), expected);
		assert.deepEqual(read.mock.calls.map(call => call.arguments[0]), [undefined], "exactly one global scan still serves both chats");
	} finally {
		for (const chat of chats) fs.rmSync(path.join(PATHS.chats, chat.id + ".json"), { force: true });
		for (const id of fixtures) fs.rmSync(path.join(PATHS.data, "jobs", id + ".json"), { force: true });
	}
});

test("activityFeed: contextLimit is the server's live-catalog join (owner amendment, 2026-09-23)", () => {
	// keyed-provider federation — the same env-key pattern as the
	// model-catalog tests; file-local (each test file is its own process)
	process.env.OPENROUTER_API_KEY ??= "test-key-openrouter-catalog";
	const chat = chatStore.createChat("limit join chat");
	const createdJobs: string[] = [];
	const usageFor = (model: string) => ({
		model,
		inputTokens: 1_000,
		outputTokens: 100,
		cacheReadTokens: 0,
		cacheWriteTokens: 0,
		reasoningTokens: 0,
		steps: 1,
	});
	try {
		const known = jobStore.createJob({ kind: "research", chatId: chat.id, toolCallId: "tc_known" });
		const unknown = jobStore.createJob({ kind: "research", chatId: chat.id, toolCallId: "tc_unknown" });
		const bare = jobStore.createJob({ kind: "research", chatId: chat.id, toolCallId: "tc_bare" });
		createdJobs.push(known.id, unknown.id, bare.id);
		jobStore.updateJob(known.id, { usage: usageFor("openrouter:z-ai/glm-5.3-flash") });
		jobStore.updateJob(unknown.id, { usage: usageFor("nope/unknown") });

		const feed = activityFeed();
		const knownJob = feed.jobs.find((j) => j.id === known.id)!;
		// pi 1.10.0's catalog: glm-5.3-flash contextWindow 1_048_576, cost
		// 0.105/0.34 per 1M → 1_000 in + 100 out = $0.000139.
		assert.equal(knownJob.contextLimit, 1_048_576, "pi's catalog, joined server-side onto the feed");
		assert.ok(knownJob.costUsd !== null && Math.abs(knownJob.costUsd - 0.000139) < 1e-12, "Pi's price is projected on the server");
		const unknownJob = feed.jobs.find((j) => j.id === unknown.id)!;
		assert.equal(unknownJob.contextLimit, null, "missing from the live catalog → null, never a guessed window");
		assert.equal(unknownJob.costUsd, null);
		const bareJob = feed.jobs.find((j) => j.id === bare.id)!;
		assert.equal(bareJob.contextLimit, null, "no usage yet → no context line");
		assert.equal(bareJob.costUsd, null);
	} finally {
		fs.unlinkSync(`${PATHS.chats}/${chat.id}.json`);
		const jobsDir = path.join(PATHS.data, "jobs");
		for (const id of createdJobs) {
			fs.unlinkSync(path.join(jobsDir, `${id}.json`));
		}
	}
});
