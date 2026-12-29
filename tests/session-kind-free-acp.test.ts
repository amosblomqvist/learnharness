import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import type { PluginBackendContext } from "../src/core/plugins.ts";

// Exercise the real chat and abort routes, including ACP catalogue probing,
// by putting a keyless, loopback-only fake CLI first on PATH.
const scratch = mkdtempSync(join(tmpdir(), "lh-free-acp-"));
const bin = join(scratch, "bin"), log = join(scratch, "wire.jsonl");
const originalPath = process.env.PATH, originalFetch = globalThis.fetch;
const fixture = fileURLToPath(new URL("./fixtures/free-session-acp.cjs", import.meta.url));
mkdirSync(bin);
writeFileSync(join(bin, "agy"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fixture)} ${JSON.stringify(scratch)} "$@"\n`, { mode: 0o700 });
writeFileSync(log, "");
process.env.PATH = `${bin}:${originalPath ?? ""}`;
process.env.LH_DATA_DIR = join(scratch, "data");
process.env.LH_AUTH_FILE = join(scratch, "auth.json");
writeFileSync(process.env.LH_AUTH_FILE, "{}");
globalThis.fetch = async () => { throw new Error("No network in the app process during fake ACP tests"); };
const plugin = "free-acp", other = "free-acp-other";
for (const id of [plugin, other]) {
	const dist = join(process.env.LH_DATA_DIR, "plugins", id, "dist");
	mkdirSync(dist, { recursive: true });
	writeFileSync(join(dist, "manifest.json"), JSON.stringify({ apiVersion: 1, id, name: id, version: "1.0.0", minAppVersion: "0.4.1", backend: "backend.cjs" }));
	writeFileSync(join(dist, "backend.cjs"), 'exports.activate = ctx => ctx.handle("context", () => ctx);');
}
const { settingsStore } = await import("../src/store/settings.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { POST: postChat } = await import("../app/api/chat/route.ts");
const { POST: newChat } = await import("../app/api/chats/route.ts");
const { POST: postSide } = await import("../app/api/chats/[id]/side-chats/route.ts");
const { POST: stop } = await import("../app/api/activity/abort/route.ts");
const { runningTurn, turnFailure } = await import("../src/server/turn-runs.ts");
const { getPluginHost } = await import("../src/server/plugins.ts");
const { danglingQuestionOf, newUserMessage } = await import("../src/core/native-messages.ts");
const { buildSubagentSteer } = await import("../src/core/contracts.ts");
const { newSideThread, newSideQuestion } = await import("../src/core/side-chat.ts");
const { setTurnRunner, deliverJobResult, discardChatDeliveries } = await import("../src/server/jobs.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { closeLiveAcpSession } = await import("../src/agent/antigravity/acp-agent.ts");
const { refreshAntigravityCatalog } = await import("../src/server/antigravity-config.ts");
settingsStore.writeSettings({ version: 1, antigravity: { enabled: true }, agent: { tools: { pdf: false } } });
const host = await getPluginHost();
const chats: string[] = [];
after(async () => {
	try {
		for (const id of chats) { runningTurn(id)?.abort(); await closeLiveAcpSession(id); }
		await host.dispose();
	} finally {
		if (originalPath === undefined) delete process.env.PATH;
		else process.env.PATH = originalPath;
		globalThis.fetch = originalFetch;
		rmSync(scratch, { recursive: true, force: true });
	}
});
await host.setCommunityEnabled(true);
for (const id of [plugin, other]) await host.setEnabled(id, true);
const ctx = await host.call(plugin, "context") as PluginBackendContext;
const outsider = await host.call(other, "context") as PluginBackendContext;
const kindId = `${plugin}:chat` as const;
const unregister = ctx.registerSessionKind({ id: "chat", shape: "free", label: "Free ACP", prompts: { free: "FREE KIND BODY" },
	tools: { free: { show_image: false, grep_sessions: false, pdf: true } } });
ctx.registerSessionKind({ id: "recipe", shape: "free", label: "Free recipe", prompts: { free: [{ text: "RECIPE A" }, { text: "RECIPE B" }] }, tools: { free: { read: false } } });
const tool = (name: string) => ({ name, label: name, description: "Fixture only", parameters: Type.Object({}),
	execute: async () => ({ content: [{ type: "text" as const, text: "Ordinary tool response" }], details: null }) });
outsider.registerTools({ agents: ["free"], sessionKinds: [kindId], create: () => [tool("free_tool")] });
outsider.registerTools({ agents: ["prober", "teacher", "practice"], create: () => [tool("not_free")] });
outsider.registerTools({ agents: ["free"], sessionKinds: [`${plugin}:elsewhere`], create: () => [tool("wrong_kind")] });
outsider.registerInstructions({ agents: ["free"], sessionKinds: [kindId], text: "OTHER FREE INSTRUCTIONS" });
outsider.registerInstructions({ agents: ["teacher"], text: "OTHER TEACHER INSTRUCTIONS" });
outsider.registerQuestionType({ id: "quiz", label: "Quiz", contractVersion: 1, questionSchema: Type.String(), answerSchema: Type.String(), showThinking: false,
	sessionKinds: [kindId], probe: { toolName: "fixture_probe", description: "Probe" }, teach: { toolName: "fixture_quiz", description: "Quiz" } });
outsider.registerProblemType({ id: "pose", label: "Pose", contractVersion: 1, problemSchema: Type.Object({}), submissionSchema: Type.String(),
	tool: { toolName: "fixture_problem", description: "Pose" } });
await refreshAntigravityCatalog();

const req = (url: string, body: unknown) => new Request(`http://fixture${url}`, { method: "POST", body: JSON.stringify(body) });
const post = (id: string, input: unknown) => postChat(req("/api/chat", { chatId: id, input }));
const read = (id: string) => chatStore.getChat(id)!;
const answer = (toolCallId: string) => ({ type: "answer", toolCallId, answer: { kind: "ask", questionText: "Which color?", dontKnow: false,
	answers: [], text: "Azure learner answer", answeredAt: new Date().toISOString() } });
interface Event { pid: number; method: string; names?: string[]; system?: string; body?: string; result?: unknown; accepted?: boolean }
const events = (): Event[] => readFileSync(log, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as Event);
const prompts = () => events().flatMap(event => event.body === undefined ? [] : [event.body]);
const setups = () => events().filter(event => event.names !== undefined);

async function create(localId = "chat") {
	const created = await newChat(req("/api/chats", { kind: `${plugin}:${localId}` }));
	assert.equal(created.status, 200, await created.clone().text());
	const { id } = await created.json() as { id: string };
	chats.push(id);
	chatStore.saveSettings(id, { model: { provider: "antigravity", id: "fixture-model" }, thinkingLevel: "off" });
	return id;
}
async function run(id: string, input: unknown) {
	const response = await post(id, input);
	assert.equal(response.status, 200, await response.text());
	const turn = runningTurn(id);
	if (turn) await new Response(turn.subscribe()).text();
	assert.equal(turnFailure(id), undefined);
}
async function unavailable(response: Response) {
	assert.equal(response.status, 409);
	assert.equal((await response.json()).code, "session-kind-unavailable");
}

const gatedDefaults = ["ask_user_question", "demo", "find", "free_tool", "grep", "ls", "query_sessions", "read", "research", "visual"];
const recipeDefaults = ["ask_user_question", "demo", "find", "grep", "grep_sessions", "ls", "query_sessions", "research", "show_image", "visual"];

test("a free session runs ordinary tools, pauses for a question and resumes over ACP", { timeout: 20_000 }, async () => {
	const id = await create();
	assert.deepEqual(read(id).sessionKindBinding, { shape: "free" });
	await run(id, { type: "text", text: "FREE OPEN" });
	const pending = danglingQuestionOf(read(id).messages);
	assert.equal(pending?.tool, "ask_user_question");
	assert.deepEqual(prompts(), ["FREE OPEN"]);
	const first = setups()[0]!;
	assert.equal(first.method, "session/new");
	assert.deepEqual(first.names, gatedDefaults, "the first loadout has no quiz, problem, conclude, plan or probe_done tools");
	const base = readFileSync(new URL("../src/agent/system-prompt.md", import.meta.url), "utf8").trim();
	assert.equal(first.system, `${base}\n\n---\n\nFREE KIND BODY\n\n---\n\nOTHER FREE INSTRUCTIONS\n\nFor learner files, use the LearnHarness file tools. If no LearnHarness file tool can read it or the result is unreadable, tell the learner what happened and ask for the file in a supported format. Don’t use a shell command to work around it.`);
	assert.match(JSON.stringify(events().find(event => event.method === "ordinary-tool")?.result), /Ordinary tool response/);
	assert.match(JSON.stringify(read(id).messages), /Ordinary tool response/);
	assert.equal(events().find(event => event.method === "question-ack")?.accepted, true);
	assert.ok(events().some(event => event.method === "session/cancel" && event.pid === first.pid), "the host stops the prompt at the ungraded question");
	assert.ok(read(id).antigravityResume);

	await run(id, answer(pending.toolCallId));
	assert.equal(danglingQuestionOf(read(id).messages), null);
	assert.match(JSON.stringify(read(id).messages), /Saw the learner answer/);
	assert.equal(prompts().length, 2);
	assert.equal(prompts()[1]!.split("Azure learner answer").length, 2, "the answer occurs exactly once in the one resumed prompt");
	assert.equal(setups()[1]?.method, "session/resume");
	assert.deepEqual(setups()[1]?.names, gatedDefaults);

	// A crash can happen after a learner input becomes durable, before dispatch.
	chatStore.saveMessages(id, [...read(id).messages, newUserMessage("FREE CONTINUE")]);
	await run(id, { type: "continue" });
	assert.match(JSON.stringify(read(id).messages), /Continued the free turn/);
	assert.equal(prompts().length, 3);
	assert.ok(read(id).antigravityResume);

	const beforeCold = read(id);
	await closeLiveAcpSession(id);
	assert.deepEqual(read(id).antigravityResume, beforeCold.antigravityResume, "cold startup still has the durable resume reference");
	const priorSetups = setups().length;
	const flag = join(scratch, "refuse-resume");
	writeFileSync(flag, "");
	try { await run(id, { type: "text", text: "FREE COLD" }); }
	finally { rmSync(flag, { force: true }); }
	const coldSetups = setups().slice(priorSetups);
	assert.deepEqual(coldSetups.map(event => event.method), ["session/resume", "session/new"]);
	assert.notEqual(first.pid, coldSetups.at(-1)?.pid);
	for (const event of coldSetups) assert.deepEqual(event.names, gatedDefaults);
	assert.deepEqual(read(id).messages.slice(0, beforeCold.messages.length), beforeCold.messages);
	assert.equal(prompts().length, 4, "resume failure has not dispatched a duplicate prompt");
	for (const cargo of [/FREE OPEN/, /Azure learner answer/, /Continued the free turn/, /FREE COLD/]) assert.match(prompts().at(-1)!, cargo);
	assert.match(JSON.stringify(read(id).messages), /Cold free reply/);

	// Stop only once the real live stream has delivered the partial reply.
	const response = await post(id, { type: "text", text: "FREE STOP" });
	assert.equal(response.status, 200);
	const turn = runningTurn(id);
	assert.ok(turn);
	const settled = new Response(turn.subscribe()).text();
	const reader = turn.subscribe().getReader();
	try {
		const decoder = new TextDecoder();
		let wire = "";
		while (!wire.includes("Retain partial free reply")) {
			const chunk = await reader.read();
			assert.equal(chunk.done, false, "the native prompt is still open until Stop");
			wire += decoder.decode(chunk.value, { stream: true });
		}
		const stopped = await stop(req("/api/activity/abort", { kind: "turn", id }));
		assert.equal(stopped.status, 200);
	} catch (error) {
		turn.abort();
		throw error;
	} finally { await reader.cancel(); }
	await settled;
	assert.equal(runningTurn(id), undefined);
	assert.match(JSON.stringify(read(id).messages), /Retain partial free reply/);
	const wire = events();
	const stoppedPromptAt = wire.findLastIndex(event => event.method === "session/prompt" && event.body?.includes("FREE STOP"));
	assert.ok(stoppedPromptAt >= 0 && wire.slice(stoppedPromptAt + 1).some(event => event.method === "session/cancel" && event.pid === wire[stoppedPromptAt]?.pid));

	const recipe = await create("recipe");
	await run(recipe, { type: "text", text: "RECIPE TURN" });
	assert.equal(setups().at(-1)?.system, "RECIPE A\n\n---\n\nRECIPE B");
	assert.deepEqual(setups().at(-1)?.names, recipeDefaults);
	const forbidden = await create("recipe");
	await run(forbidden, { type: "text", text: "FORBIDDEN TOOL CONTROL" });
	assert.match(JSON.stringify(read(forbidden).messages), /Unknown LearnHarness tool: probe_done/);
});

test("an unavailable free kind refuses sends, answers, retries, Continue, Side Question and a job wake before ACP", { timeout: 20_000 }, async () => {
	const id = await create();
	await run(id, { type: "text", text: "FREE COLD" });
	const reply = read(id).messages.find(message => message.role === "assistant" && message.content.some(part => part.type === "text" && part.text === "Cold free reply"));
	assert.ok(reply);
	const anchor = { messageId: reply.id, partId: `${reply.id}-t0`, blockIndex: 0, blockText: "Cold free reply" };
	const thread = { ...newSideThread(anchor), messages: [newSideQuestion("Awaiting a side answer", [])] };
	chatStore.updateSideChats(id, () => [thread]);
	const waitingChat = await create();
	await run(waitingChat, { type: "text", text: "FREE OPEN" });
	const unchangedWaitingChat = read(waitingChat);
	const pending = danglingQuestionOf(unchangedWaitingChat.messages);
	assert.equal(pending?.tool, "ask_user_question");
	const unchanged = read(id);
	unregister();
	const before = events().filter(event => event.method === "session/prompt" || event.names !== undefined);
	for (const input of [{ type: "text", text: "MUST NOT DISPATCH" }, { type: "continue" }, { type: "retry" }]) {
		await unavailable(await post(id, input));
	}
	await unavailable(await post(waitingChat, answer(pending.toolCallId)));
	const url = `/api/chats/${id}/side-chats`;
	for (const input of [{ anchor, text: "MUST NOT DISPATCH" }, { threadId: thread.id, retry: true }]) {
		await unavailable(await postSide(req(url, input), { params: Promise.resolve({ id }) }));
	}

	let wakeStatus: number | undefined;
	setTurnRunner(async (chatId, input, canDeliver) => {
		const response = await handleChatInput(chatId, input, undefined, undefined, canDeliver);
		wakeStatus = response.status;
		await response.text();
		return response.status;
	});
	const job = jobStore.createJob({ kind: "research", chatId: id, toolCallId: "completed fixture job" });
	const result = { brief: "COMPLETED WAKE MUST NOT DISPATCH", sources: [] };
	jobStore.updateJob(job.id, { status: "done", result, activity: "finished", delivery: { kind: "result", status: "pending" } });
	// Use a permissive wake-side authority so the saved-session admission must
	// independently refuse a delivery that made it through the worker gate.
	const delivery = deliverJobResult(buildSubagentSteer(job, result), () => true);
	try {
		for (let attempts = 0; wakeStatus === undefined && attempts < 200; attempts++) await delay(20);
		assert.equal(wakeStatus, 409, "job wake reaches the refusing session admission");
	} finally { discardChatDeliveries(id); await delivery.catch(() => {}); }
	assert.deepEqual(events().filter(event => event.method === "session/prompt" || event.names !== undefined), before);
	assert.deepEqual(read(id), unchanged);
	assert.deepEqual(read(waitingChat), unchangedWaitingChat);
});
