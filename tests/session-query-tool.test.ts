import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai";
import type { SessionGrepResult, SessionQueryResult } from "../src/core/session-evidence.ts";
import type { SourceOrganization } from "../src/core/source-organization.ts";
import { createQuerySessionsTool } from "../src/agent/tools/query-sessions.ts";
import { assistedPractice, cuedCheck, legacyRecall, newSession } from "./helpers/session-query-fixtures.ts";

const data = await mkdtemp(path.join(tmpdir(), "lh-session-query-tool-"));
process.env.LH_DATA_DIR = data;
process.env.OPENROUTER_API_KEY = "fixture-presence-only";
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const { createProberAgent, createTeacherAgent, createPracticeAgent } = await import("../src/agent/teacher-agent.ts");
const { composeSideChatInstructions } = await import("../src/agent/side-chat.ts");
const { runResearcherAgent } = await import("../src/agent/subagents/researcher.ts");
const { createSessionMemory, querySavedSessions, grepSavedSessions, savedSessionMemory } = await import("../src/server/session-query/evidence.ts");
const { sourceOrganizationStore } = await import("../src/store/source-organization.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
test.after(() => rm(data, { recursive: true, force: true }));
const chats = path.join(data, "chats");
await mkdir(chats);
const fixtures = [legacyRecall, cuedCheck, assistedPractice, newSession];
for (const record of fixtures) await writeFile(path.join(chats, `${record.id}.json`), JSON.stringify(record));
await writeFile(path.join(chats, "bad.json"), "not a session");

const proberContext = { chatId: newSession.id, chatStore, jobStore, deliver: () => {}, spawn: () => {} };
const model = { provider: "openrouter", id: "z-ai/glm-5.3-flash" };

const chronology = `SELECT a.session_id, a.at_ms, q.message_index AS posed_at, a.message_index AS answered_at,
	a.correct, a.confidence, a.thinking,
	(SELECT count(*) FROM events p WHERE p.session_id=q.session_id AND p.kind='tutor_text'
		AND p.message_index<q.message_index AND p.text LIKE '%2 × 3%') AS prior_cues,
	(SELECT count(*) FROM side_messages t WHERE t.session_id=a.session_id AND t.role='assistant' AND t.at_ms < a.at_ms) AS prior_side_replies
	FROM events a JOIN events q ON q.session_id=a.session_id AND q.message_index=a.pose_message_index AND q.part_index=a.pose_part_index
	WHERE a.kind='answer' AND q.text LIKE '%chain rule%' ORDER BY a.at_ms`;

test("a fresh prober can retrieve both attempts, distinguish prior cues and pose a targeted follow-up offline", async () => {
	writeSettings({ graph: { enabled: false } });
	chatStore.saveSettings(newSession.id, { model });
	const faux = createFauxCore({});
	const readResult = <Result,>(message: { content?: unknown } | undefined): Result => {
		assert.ok(message && Array.isArray(message.content));
		return JSON.parse(message.content[0].text);
	};
	const targeted = "Without using the earlier numbers, what units cancel when two changing quantities are composed?";
	const [example] = createQuerySessionsTool(querySavedSessions).description.match(/SELECT s\.title[^`]+/) ?? [];
	assert.ok(example, "run the tool's documented attempt query verbatim");
	faux.setResponses([
		fauxAssistantMessage([fauxToolCall("query_sessions", { sql: example }, { id: "attempts" })], { stopReason: "toolUse" }),
		(context) => {
			const result = readResult<SessionQueryResult>(context.messages.find(m => m.role === "toolResult" && m.toolCallId === "attempts"));
			assert.deepEqual(result.rows.map(row => row[1]), [cuedCheck.id, legacyRecall.id]);
			assert.match(String(result.rows[0]?.[2]), /chain rule/);
			assert.match(String(result.rows[0]?.[5]), /units convert in sequence/);
			assert.match(String(result.rows[1]?.[6]), /Adding seems more natural/);
			assert.deepEqual(result.coverage, { sessions: 4, skipped: 1, complete: false });
			return fauxAssistantMessage([fauxToolCall("query_sessions", { sql: chronology }, { id: "context" })], { stopReason: "toolUse" });
		},
		(context) => {
			const result = readResult<SessionQueryResult>(context.messages.find(m => m.role === "toolResult" && m.toolCallId === "context"));
			const [uncued, cued] = result.rows;
			assert.ok(uncued && cued);
			assert.equal(uncued[0], legacyRecall.id);
			assert.equal(cued[0], cuedCheck.id);
			assert.ok(Number(uncued[1]) < Number(cued[1]));
			assert.deepEqual(uncued.slice(7), [0, 0]);
			assert.deepEqual(cued.slice(4, 6), [1, 90]);
			assert.deepEqual(cued.slice(7), [1, 1]);
			assert.ok(Number(cued[7]) > 0);
			return fauxAssistantMessage([fauxToolCall("grep_sessions", { pattern: "seconds cancel", session_id: cuedCheck.id }, { id: "wording" })], { stopReason: "toolUse" });
		},
		(context) => {
			const result = readResult<SessionGrepResult>(context.messages.find(m => m.role === "toolResult" && m.toolCallId === "wording"));
			assert.deepEqual(result.hits.map(hit => [hit.table, hit.session_id, hit.message_index, hit.field]), [["events", cuedCheck.id, 4, "thinking"]]);
			assert.match(result.hits[0]!.snippet, /meters per second/);
			return fauxAssistantMessage([fauxToolCall("ask_user_question", { question: targeted }, { id: "targeted" })], { stopReason: "toolUse" });
		},
	]);
	const newInput = "Can we start with a concrete rate?";
	const response = await handleChatInput(newSession.id, { type: "text", text: newInput }, opts => createProberAgent(proberContext, { ...opts, engine: { model: faux.getModel(), streamFn: faux.streamSimple } }));
	if (!response.ok) assert.fail(await response.text());
	const turn = runningTurn(newSession.id);
	const wire = turn ? await new Response(turn.subscribe()).text() : "";
	const saved = chatStore.getChat(newSession.id)!.messages;
	assert.equal(saved.filter(m => m.role === "toolResult" && m.toolName === "query_sessions" && !m.isError).length, 2, wire);
	assert.equal(saved.filter(m => m.role === "toolResult" && m.toolName === "grep_sessions" && !m.isError).length, 1, wire);
	assert.ok(saved.some(m => m.role === "assistant" && m.content.some(block => block.type === "toolCall" && block.arguments.question === targeted)));
	const newEvidence = await querySavedSessions(`SELECT kind,text FROM events WHERE session_id='${newSession.id}' ORDER BY message_index,part_index`);
	assert.deepEqual(newEvidence.rows, [["learner_text", newSession.messages[0]?.content], ["learner_text", newInput], ["question", targeted]], "search/query inputs and results never become new evidence");
	assert.deepEqual((await grepSavedSessions({ pattern: "seconds cancel", session_id: newSession.id })).hits, []);
});

const currentEvidence = /## Coverage and current understanding/;
const savedEvidence = /## Evidence from saved sessions|query_sessions|grep_sessions/;
const memoryTools = ["query_sessions", "grep_sessions"];

test("all main agents keep current-evidence doctrine and gate both memory tools and their guidance through one switch", () => {
	const faux = createFauxCore({});
	const engine = { model: faux.getModel(), streamFn: faux.streamSimple };
	for (const enabled of [undefined, true, false]) {
		const reservations: (readonly string[])[] = [];
		const options = {
			engine, chatId: newSession.id, sessionMemory: savedSessionMemory, toolToggles: { query_sessions: enabled },
			pluginContributions: (_context: unknown, names: readonly string[]) => { reservations.push(names); return { instructions: [], tools: [] }; },
		};
		const agents = [createProberAgent(proberContext, options), createTeacherAgent(undefined, options),
			createPracticeAgent({ chatId: assistedPractice.id, chatStore }, { ...options, chatId: assistedPractice.id })];
		for (const agent of agents) {
			assert.deepEqual(agent.state.tools.filter(tool => memoryTools.includes(tool.name)).map(tool => tool.name), enabled === false ? [] : memoryTools);
			assert.match(agent.state.systemPrompt, currentEvidence);
			if (enabled === false) assert.doesNotMatch(agent.state.systemPrompt, savedEvidence);
			else {
				assert.match(agent.state.systemPrompt, /## Evidence from saved sessions/);
				assert.match(agent.state.systemPrompt, /`grep_sessions` finds where a term or phrase appears/);
				assert.match(agent.state.systemPrompt, /`query_sessions` can read those locations in context/);
			}
		}
		assert.equal(reservations.length, 3);
		assert.ok(reservations.every(names => memoryTools.every(tool => names.includes(tool))));
	}
	const explicitTools = createTeacherAgent(undefined, { engine, chatId: newSession.id, sessionMemory: savedSessionMemory, tools: {} });
	assert.deepEqual(explicitTools.state.tools, []);
	assert.doesNotMatch(explicitTools.state.systemPrompt, savedEvidence);
	const bare = createTeacherAgent(undefined, { engine, chatId: newSession.id });
	assert.ok(!bare.state.tools.some(tool => memoryTools.includes(tool.name)), "no injected read port means no access");
	assert.doesNotMatch(bare.state.systemPrompt, savedEvidence);
});

test("side and research worker prompts do not inherit main-session evidence doctrine", async () => {
	const side = composeSideChatInstructions();
	assert.doesNotMatch(side, currentEvidence);
	assert.doesNotMatch(side, savedEvidence);
	const faux = createFauxCore({});
	faux.setResponses([fauxAssistantMessage("Offline research result.")]);
	const result = await runResearcherAgent("Synthetic research task", {
		engine: { model: faux.getModel(), streamFn: (model, context, options) => {
			const prompt = getCurrentSystemPrompt(context.messages);
			assert.match(prompt, /You are a research specialist/);
			assert.doesNotMatch(prompt, currentEvidence);
			assert.doesNotMatch(prompt, savedEvidence);
			assert.ok(!getCurrentTools(context.messages).some(tool => memoryTools.includes(tool.name)));
			return faux.streamSimple(model, context, options);
		} },
	});
	assert.equal(result, "Offline research result.");
});

test("running queries see fresh saves and original side and practice evidence", async () => {
	const side = await querySavedSessions("SELECT role,anchor_message_id FROM side_messages ORDER BY message_index");
	assert.deepEqual(side.rows, [["user", "msg_teach_prose"], ["assistant", "msg_teach_prose"]]);
	const kind = await querySavedSessions(`SELECT kind FROM sessions WHERE session_id='${assistedPractice.id}'`);
	assert.deepEqual(kind.rows, [["practice"]]);
	const work = await querySavedSessions("SELECT outcome,rung,miss_class,pose_message_index FROM events WHERE kind='outcome'");
	assert.deepEqual(work.rows, [["solvedWithHints", "R1", "cue", 0]]);
	const extra = chatStore.createChat("Added after the previous SQL call");
	const fresh = await querySavedSessions(`SELECT title FROM sessions WHERE session_id='${extra.id}'`);
	assert.deepEqual(fresh.rows, [[extra.title]]);
	chatStore.deleteChat(extra.id);
});

test("query_sessions exposes folder_id, folder_path, and is_current on the 8-column STRICT sessions table and falls back safely on corrupt org", async (t) => {
	const tool = createQuerySessionsTool(querySavedSessions);
	assert.match(
		tool.description,
		/sessions\(session_id,title,kind,created_at,updated_at,folder_id,folder_path,is_current\)/,
		"tool schema description lists all 8 sessions columns in order",
	);
	assert.match(tool.description, /folder_id/);
	assert.match(tool.description, /folder_path/);
	assert.match(tool.description, /is_current/);

	const org: SourceOrganization = {
		version: 1,
		folders: [
			{ id: "f_bio", name: "Biophysics", parentId: null, createdAt: "2026-09-01T00:00:00.000Z" },
			{ id: "f_aco", name: "Acoustics", parentId: "f_bio", createdAt: "2026-09-02T00:00:00.000Z" },
			{ id: "f_chem", name: "Chemistry", parentId: null, createdAt: "2026-09-03T00:00:00.000Z" },
		],
		placements: {
			[newSession.id]: { folderId: "f_aco" },
			[cuedCheck.id]: { folderId: "f_bio" },
			[assistedPractice.id]: { folderId: "f_chem" },
		},
	};
	const memory = createSessionMemory({
		currentChatId: newSession.id,
		sourceOrganizationStore: { read: () => org },
	});
	const all = await memory.query("SELECT session_id, folder_id, folder_path, is_current FROM sessions ORDER BY session_id");
	assert.deepEqual(all.columns, ["session_id", "folder_id", "folder_path", "is_current"]);
	const byId = new Map(all.rows.map(row => [String(row[0]), row.slice(1)]));
	assert.deepEqual(byId.get(newSession.id), ["f_aco", "Biophysics/Acoustics", 1]);
	assert.deepEqual(byId.get(cuedCheck.id), ["f_bio", "Biophysics", 0]);
	assert.deepEqual(byId.get(assistedPractice.id), ["f_chem", "Chemistry", 0]);
	assert.deepEqual(byId.get(legacyRecall.id), [null, null, 0]);

	const inBio = await memory.query("SELECT session_id FROM sessions WHERE folder_path LIKE 'Biophysics%' ORDER BY session_id");
	assert.deepEqual(inBio.rows, [cuedCheck.id, newSession.id].sort().map(id => [id]));

	const currentOnly = await memory.query("SELECT session_id, folder_path FROM sessions WHERE is_current = 1");
	assert.deepEqual(currentOnly.rows, [[newSession.id, "Biophysics/Acoustics"]]);

	// Backward-compatible savedSessionMemory sets is_current = 0 for all rows.
	const compat = await savedSessionMemory.query("SELECT COUNT(*) FROM sessions WHERE is_current = 1");
	assert.deepEqual(compat.rows, [[0]]);

	// Corrupt source organization store warns and falls back to NULL folders without failing.
	const warned = t.mock.method(console, "warn", () => {});
	const corruptMemory = createSessionMemory({
		currentChatId: newSession.id,
		sourceOrganizationStore: { read: () => { throw new Error("corrupt org"); } },
	});
	const fallback = await corruptMemory.query("SELECT session_id, folder_id, folder_path, is_current FROM sessions WHERE is_current = 1");
	assert.equal(warned.mock.callCount(), 1);
	assert.deepEqual(fallback.rows, [[newSession.id, null, null, 1]]);
});

test("handleChatInput wires live currentChatId and sourceOrganizationStore into query_sessions and grep_sessions", async () => {
	const liveChat = chatStore.createChat("Live folder-aware chat");
	chatStore.saveSettings(liveChat.id, { model });
	const orgFile = path.join(data, "graph", "source-organization.json");
	const org: SourceOrganization = {
		version: 1,
		folders: [
			{ id: "f_bio", name: "Biophysics", parentId: null, createdAt: "2026-09-01T00:00:00.000Z" },
			{ id: "f_aco", name: "Acoustics", parentId: "f_bio", createdAt: "2026-09-02T00:00:00.000Z" },
		],
		placements: {
			[liveChat.id]: { folderId: "f_aco" },
			[cuedCheck.id]: { folderId: "f_bio" },
		},
	};
	sourceOrganizationStore.write(org);
	try {
		const faux = createFauxCore({});
		const readResult = <Result,>(message: { content?: unknown } | undefined): Result => {
			assert.ok(message && Array.isArray(message.content));
			return JSON.parse(message.content[0].text);
		};
		let currentRows: unknown[][] = [];
		let otherCurrentCount = -1;
		let grepHits: SessionGrepResult["hits"] = [];
		faux.setResponses([
			fauxAssistantMessage([
				fauxToolCall("query_sessions", { sql: "SELECT session_id, folder_id, folder_path, is_current FROM sessions WHERE is_current = 1" }, { id: "q_cur" }),
			], { stopReason: "toolUse" }),
			(context) => {
				const res = readResult<SessionQueryResult>(context.messages.find(m => m.role === "toolResult" && m.toolCallId === "q_cur"));
				currentRows = res.rows;
				return fauxAssistantMessage([
					fauxToolCall("query_sessions", { sql: `SELECT COUNT(*) FROM sessions WHERE session_id <> '${liveChat.id}' AND is_current = 1` }, { id: "q_other" }),
				], { stopReason: "toolUse" });
			},
			(context) => {
				const res = readResult<SessionQueryResult>(context.messages.find(m => m.role === "toolResult" && m.toolCallId === "q_other"));
				otherCurrentCount = Number(res.rows[0]?.[0]);
				return fauxAssistantMessage([
					fauxToolCall("grep_sessions", { pattern: "units convert in sequence", folder: "Biophysics" }, { id: "g_bio" }),
				], { stopReason: "toolUse" });
			},
			(context) => {
				const res = readResult<SessionGrepResult>(context.messages.find(m => m.role === "toolResult" && m.toolCallId === "g_bio"));
				grepHits = res.hits;
				return fauxAssistantMessage("Done checking saved folder evidence.");
			},
		]);
		const liveProberCtx = { ...proberContext, chatId: liveChat.id };
		const response = await handleChatInput(
			liveChat.id,
			{ type: "text", text: "Check my biophysics history" },
			opts => createProberAgent(liveProberCtx, { ...opts, engine: { model: faux.getModel(), streamFn: faux.streamSimple } }),
		);
		if (!response.ok) assert.fail(await response.text());
		const turn = runningTurn(liveChat.id);
		if (turn) await new Response(turn.subscribe()).text();
		assert.deepEqual(currentRows, [[liveChat.id, "f_aco", "Biophysics/Acoustics", 1]]);
		assert.equal(otherCurrentCount, 0);
		assert.ok(grepHits.length > 0);
		assert.ok(grepHits.every(hit => hit.session_id === cuedCheck.id && hit.folder_path === "Biophysics"));
	} finally {
		chatStore.deleteChat(liveChat.id);
		await rm(orgFile, { force: true });
	}
});
