/** Data left by the removed plugin system: old history disappears from every
 * view without blocking, old plugin jobs are skipped, old files are deleted. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { activeProblemOf, hasUnresolvedQuestion, INTERRUPTED_TEXT, pendingQuestionOf, toLlmMessages, type LhMessage } from "../src/core/native-messages.ts";
import { projectView } from "../src/core/view.ts";

// Install isolation before importing any storage/configuration composition.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-old-plugin-data-"));
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
const { stores } = await import("../src/server/stores.ts");
const { recoverStaleJobs, setJobRespawn } = await import("../src/server/jobs.ts");
const { removeOldPluginData } = await import("../src/server/old-plugin-data.ts");
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const assistant = (id: string, content: Parameters<typeof fauxAssistantMessage>[0], extra: object = {}) =>
	({ ...fauxAssistantMessage(content, { stopReason: "toolUse" }), id, ...extra }) as LhMessage;
const annotation = { "0": { protocolVersion: 2, pluginId: "coding-questions", typeId: "code", label: "Code", variant: "teach" } };

test("old plugin questions and problem submissions disappear, block nothing and never reach the model as plugin data", () => {
	const messages: LhMessage[] = [
		{ id: "user", role: "user", content: "Teach me loops", timestamp: 1 },
		assistant("answered-pose", [fauxToolCall("coding_question", { question: "Write a loop" }, { id: "answered" })], { lhQuestions: annotation }),
		{ id: "answer", role: "toolResult", toolCallId: "answered", toolName: "coding_question", content: [{ type: "text", text: "{}" }],
			details: { kind: "plugin-question", questionId: "q1", answer: "for (;;) {}" }, isError: false, timestamp: 2,
			lhQuestionOccurrence: { messageId: "answered-pose", contentIndex: 0, toolCallId: "answered", toolName: "coding_question" } } as LhMessage,
		assistant("plugin-pose", [fauxToolCall("coding_problem", { statement: "Sum a list" }, { id: "pose" })]),
		{ id: "pose-ack", role: "toolResult", toolCallId: "pose", toolName: "coding_problem", content: [{ type: "text", text: "Problem posed" }],
			details: { pluginProblem: { problemId: "p1" } }, isError: false, timestamp: 3 } as LhMessage,
		{ id: "submission", role: "custom", customType: "plugin-problem-submission", content: "PLUGIN SUBMISSION TEXT", display: true,
			details: { kind: "plugin-problem-submission", submission: "x" }, timestamp: 3 },
		assistant("conclude", [fauxToolCall("conclude", { outcome: "solved" }, { id: "conclude" })]),
		{ id: "conclude-ack", role: "toolResult", toolCallId: "conclude", toolName: "conclude", content: [{ type: "text", text: "ok" }], details: null, isError: false, timestamp: 4 } as LhMessage,
		assistant("dispatch", [fauxToolCall("make_cards", { topic: "loops" }, { id: "dispatch" })]),
		{ id: "dispatch-ack", role: "toolResult", toolCallId: "dispatch", toolName: "make_cards", content: [{ type: "text", text: "Dispatched" }],
			details: { jobId: "job_old", dispatched: true }, isError: false, timestamp: 5 } as LhMessage,
		{ id: "steer_job_old", role: "custom", customType: "subagent-steer", content: "Cards ready", display: true,
			details: { jobId: "job_old", kind: "plugin", toolCallId: "dispatch", result: {} }, timestamp: 6 },
		assistant("open-pose", [fauxText("One more."), fauxToolCall("coding_question", { question: "Write another" }, { id: "open" })], { lhQuestions: { "1": annotation["0"] } }),
	];

	const parts = projectView(messages).flatMap((message) => message.parts);
	assert.deepEqual(parts.filter((part) => part.type.startsWith("tool-") || part.type.includes("plugin") || part.type.includes("subagent")), []);
	assert.ok(parts.some((part) => part.text === "One more."), "the teacher's own prose stays visible");
	assert.equal(pendingQuestionOf(messages), null);
	assert.equal(hasUnresolvedQuestion(messages), false);
	assert.equal(activeProblemOf(messages), null);

	const wire = toLlmMessages(messages);
	const text = JSON.stringify(wire);
	assert.ok(!text.includes("lhQuestions") && !text.includes("lhQuestionOccurrence"));
	assert.ok(!text.includes("PLUGIN SUBMISSION TEXT"));
	const interrupted = wire.at(-1)!;
	assert.equal(interrupted.role === "toolResult" && interrupted.toolCallId, "open", "the dangling old call gets the interrupted result");
	assert.ok(JSON.stringify(interrupted.content).includes(INTERRUPTED_TEXT.slice(0, 20)));
});

test("startup recovery skips an old plugin job record without throwing or changing it", () => {
	const chat = stores.chatStore.createChat("Old plugin job");
	const jobs = path.join(process.env.LH_DATA_DIR!, "jobs");
	fs.mkdirSync(jobs, { recursive: true });
	const file = path.join(jobs, "job_old_plugin.json");
	const record = JSON.stringify({
		id: "job_old_plugin", kind: "plugin", chatId: chat.id, toolCallId: "call", status: "running", activity: "running",
		createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z",
		plugin: { pluginId: "flashcards", toolName: "cards", workerId: "w", requestId: "r" },
	}, null, "\t");
	fs.writeFileSync(file, record);
	let respawned = 0;
	setJobRespawn(() => { respawned++; });
	const pipeline = (globalThis as { __lhWakePipeline?: { lastSweepAt: number } }).__lhWakePipeline;
	if (pipeline) pipeline.lastSweepAt = 0;
	assert.doesNotThrow(() => recoverStaleJobs());
	assert.equal(respawned, 0);
	assert.equal(fs.readFileSync(file, "utf8"), record);
});

test("startup cleanup removes the old plugin folders and state file", () => {
	const data = fs.mkdtempSync(path.join(directory, "cleanup-"));
	fs.mkdirSync(path.join(data, "plugins", "flashcards"), { recursive: true });
	fs.writeFileSync(path.join(data, "plugins", "flashcards", "main.js"), "");
	fs.writeFileSync(path.join(data, "plugins-state.json"), "{}");
	fs.mkdirSync(path.join(data, "core-plugin-data", "flashcards"), { recursive: true });
	fs.writeFileSync(path.join(data, "settings.json"), "{}");
	removeOldPluginData(data);
	for (const name of ["plugins", "plugins-state.json", "core-plugin-data"]) assert.equal(fs.existsSync(path.join(data, name)), false, name);
	assert.ok(fs.existsSync(path.join(data, "settings.json")), "other data stays");
});
