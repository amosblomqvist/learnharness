import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { ModelCatalogResponse } from "../src/core/contracts/models.ts";
import type { PluginAgentService } from "../src/core/plugin-agents.ts";
import type { PluginWorkerService } from "../src/core/plugin-workers.ts";
import type { PluginExtractNowResult, PluginLearningData } from "../src/core/plugins.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

// Redirect storage before importing the host/agents. Synthetic chats only; no provider keys or network.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-language-repository-"));
const data = path.join(root, "data");
process.env.LH_DATA_DIR = data;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => { throw new Error("Unexpected network in language repository integration"); };
after(() => { globalThis.fetch = originalFetch; fs.rmSync(root, { recursive: true, force: true }); });

const { createPluginHost } = await import("../src/server/plugin-host.ts");
const { createPluginInference } = await import("../src/server/plugin-inference.ts");
const { createPluginWorkerService } = await import("../src/agent/plugin-workers.ts");
const { createPluginTaskRecordStore } = await import("../src/store/plugin-task-records.ts");
const { createTeacherAgent, createPracticeAgent, createProberAgent } = await import("../src/agent/teacher-agent.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { quizInputObject, probeQuizInputSchema } = await import("../src/core/question-core.ts");
const { practiceProblemInputSchema } = await import("../src/core/practice-problems.ts");
const { runRecordExtraction } = await import("../src/server/record-extraction.ts");
const { pluginRecordTarget } = await import("../src/server/record-kinds.ts");
const { TOOL_NOTE, PRACTICE_NOTE, PROBER_NOTE } = await import("../plugins/language-learning/src/repository/sessions/instructions.ts");
const { dayBounds } = await import("../plugins/language-learning/src/repository/ladder/scheduler.ts");
const { DAY_START } = await import("../plugins/language-learning/src/repository/ladder/abilities.ts");
const { profileOf } = await import("../plugins/language-learning/src/repository/sessions/language-profiles.ts");

type Tool = { name: string; parameters: unknown };
const keys = (schema: unknown) => Object.keys((schema as { properties: object }).properties);
const required = (schema: unknown) => (schema as { required?: string[] }).required ?? [];
const toolOf = (agent: { state: { tools: Tool[] } }, name: string) => agent.state.tools.find(tool => tool.name === name)!;
const QUIZ_ARGS = { type: "check", nodeId: "n1", question: "¿Cuál es el pasado de «ir» con yo?", options: [{ label: "fui" }, { label: "fue" }], explanation: "Con yo: fui.", correctAnswer: "fui" };
const DRILL_ARGS = { statement: "Di en español: I went to the cinema.", mode: "recall", modelSolution: "Fui al cine." };
const submit = (result: object) => fauxAssistantMessage([fauxToolCall("submit_result", { result } as Parameters<typeof fauxToolCall>[1])], { stopReason: "toolUse" });
/** The prompt text a worker call was given. */
const promptOf = (context: { messages: unknown[] }) => JSON.stringify(context.messages);

const ID = "language-learning";

/** The plugin's real backend source in a real plugin host, with an offline faux model for workers and agents. */
async function startHost(t: { after(fn: () => unknown): void }) {
	const directory = path.join(data, "plugins");
	const dist = path.join(directory, ID, "dist");
	fs.mkdirSync(dist, { recursive: true });
	const source = path.resolve("plugins/language-learning");
	const manifest = JSON.parse(fs.readFileSync(path.join(source, "manifest.json"), "utf8"));
	// Import the actual backend source through the test's TS loader, not an old dist build.
	fs.writeFileSync(path.join(dist, "backend.cjs"), `exports.activate = async ctx => (await import(${JSON.stringify(pathToFileURL(path.join(source, "src/backend.ts")).href)})).activate(ctx);`);
	fs.writeFileSync(path.join(dist, "main.js"), "export function activate() {}");
	fs.copyFileSync(path.join(source, "src/repository/styles.css"), path.join(dist, "styles.css"));
	fs.writeFileSync(path.join(dist, "manifest.json"), JSON.stringify(manifest));

	const worker = createFauxCore({}), foreground = createFauxCore({});
	const model = worker.getModel(), pin = { provider: model.provider, id: model.id };
	const slot = { model: pin, thinkingLevel: "off" as const };
	const catalog: ModelCatalogResponse = {
		models: [{ ...pin, name: "Offline fixture", reasoning: false, supportedLevels: [], input: ["text"], contextWindow: 10000, maxTokens: 1024, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
		providers: [{ id: pin.provider, envVar: "FIXTURE_ONLY", keyPresent: true }], defaults: slot,
		slots: { strong: slot, cheap: slot, vision: slot }, rolePins: { extractor: slot, auditor: slot } as unknown as ModelCatalogResponse["rolePins"],
	};
	let service!: PluginWorkerService;
	// ctx.records.extractNow runs the host's own record extraction (batching and coverage) for a chat of one of
	// the plugin's kinds; the post-turn trigger is off under NODE_ENV=test.
	const extractRecordNow = async (pluginId: string, chatId: string): Promise<PluginExtractNowResult> => {
		const chat = chatStore.getChat(chatId);
		if (!chat) return { status: "missing" };
		const kind = host.resolveSessionKind(String(chat.kind));
		if (kind.status !== "available" || kind.pluginId !== pluginId) return { status: "refused", reason: "not-own-record" };
		const record = kind.definition.record;
		const target = pluginRecordTarget(chat.kind!, record, host.resolveRecordKind(record));
		if (target.status !== "plugin") return { status: "refused", reason: "unavailable" };
		const outcome = await runRecordExtraction({ chatStore }, chatId, target, "manual");
		switch (outcome.status) {
			case "failed": case "aborted": return { status: outcome.status, batches: outcome.batches, error: String(outcome.error) };
			case "done": return { status: "done", batches: outcome.batches };
			case "below-threshold": case "nothing": return { status: "nothing" };
			default: return { status: outcome.status };
		}
	};
	const host = createPluginHost({ directory, appVersion: manifest.minAppVersion, extractRecordNow, createServices(info) {
		const inference = createPluginInference({ dataDirectory: info.dataDirectory, signal: info.signal }, {
			catalog: () => catalog, providerKeyPresent: () => true,
			engineForSpec: () => ({ model, level: "off", streamFn: worker.streamSimple }),
		});
		service = createPluginWorkerService({ store: createPluginTaskRecordStore(path.join(info.dataDirectory, "tasks")), engineFor: inference.engineFor, onUsage: inference.onUsage, signal: info.signal });
		return {
			learning: { directory: data, getSession: (id: string) => chatStore.getChat(id), listSessions: () => chatStore.listChats() } as unknown as PluginLearningData,
			inference: inference.inference, agents: { dispose: async () => {} } as PluginAgentService, workers: service,
			createBackgroundTool() { throw new Error("Unexpected background tool"); },
		};
	} });
	t.after(() => host.dispose());
	await host.initialize();
	await host.setCommunityEnabled(true);
	await host.setEnabled(ID, true);
	assert.equal(host.list()[0]?.status, "active", JSON.stringify(host.list()));
	assert.equal(worker.state.callCount, 0, "activation makes no model calls");

	const engine = { model: foreground.getModel(), streamFn: foreground.streamSimple };
	/** Run the host's record extraction for one chat now, as ctx.records.extractNow does. */
	const extract = (chatId: string) => extractRecordNow(ID, chatId);
	/** The kind facts an agent build needs, from the live registration (as the chat handler resolves them). */
	const sessionKind = (id: string) => {
		const resolved = host.resolveSessionKind(`${ID}:${id}`);
		assert.equal(resolved.status, "available", id);
		const { definition } = resolved as Extract<typeof resolved, { status: "available" }>;
		return { id: definition.id, prompts: definition.prompts, tools: definition.tools };
	};
	return { host, worker, foreground, engine, extract, sessionKind };
}

/** The order of the language prompts' pieces. A name is a plugin piece (src/prompts/<name>.md); a path is a host
 * piece (src/agent/prompts/<path>), pulled in unchanged. "language" is the language's block from its
 * profile (plugins/language-learning/src/repository/sessions/language-profiles.ts), left out for a language with no profile. */
const LANGUAGE_PROMPTS = {
	prober: ["base", "voice", "shared/15-accuracy.md", "thinking", "question-tools", "shared/25-confidence.md", "shared/30-learner-files.md",
		"shared/35-side-conversations.md", "formatting", "language", "prober"],
	teacher: ["base", "voice", "shared/15-accuracy.md", "thinking", "question-tools", "shared/25-confidence.md", "shared/30-learner-files.md",
		"shared/35-side-conversations.md", "formatting", "language", "teacher-method", "teacher/10-planning.md", "teacher-teaching", "teacher-grammar", "teacher-questions",
		"teacher/40-jobs.md", "teacher/50-demos.md", "teacher/55-images.md"],
	practice: ["practice-base", "voice", "shared/15-accuracy.md", "thinking", "shared/30-learner-files.md", "shared/35-side-conversations.md", "formatting", "language", "practice-session"],
};
const languagePrompt = (phase: keyof typeof LANGUAGE_PROMPTS, language: string, code: string) => LANGUAGE_PROMPTS[phase].map(name => name === "language"
	? (profileOf(code)?.block ?? "").replaceAll("{language}", language)
	: name.includes("/")
	? fs.readFileSync(path.resolve("src/agent/prompts", name), "utf8")
	: fs.readFileSync(path.resolve("plugins/language-learning/src/prompts", `${name}.md`), "utf8").replaceAll("{language}", language))
	.map(text => text.trim()).filter(Boolean).join("\n\n---\n\n");

test("the language kinds compose the language prompts from the plugin's pieces and the host's", { timeout: 20000 }, async t => {
	const { host, engine, sessionKind } = await startHost(t);
	await host.call(ID, "save-repository-settings", { languages: ["es"] });
	const lesson = sessionKind("es-lesson"), practice = sessionKind("es-practice");
	const chat = chatStore.createChat("Spanish lesson", lesson.id as never), drill = chatStore.createChat("Spanish practice", practice.id as never);
	const options = (chatId: string, sessionKind: typeof lesson) => ({ chatId, engine, pluginContributions: host.agentContributions, sessionKind });
	const prompt = (agent: { state: { systemPrompt: string } }) => agent.state.systemPrompt;
	// The composed prompt, then the plugin's notes. The prober also gets the note on its read-only due_items.
	const withNotes = (composed: string, ...notes: string[]) => [composed, ...notes].join("\n\n---\n\n");
	assert.equal(prompt(createProberAgent({ chatId: chat.id } as never, options(chat.id, lesson))), withNotes(languagePrompt("prober", "Spanish", "es"), TOOL_NOTE, PROBER_NOTE));
	assert.equal(prompt(createTeacherAgent(undefined, options(chat.id, lesson))), withNotes(languagePrompt("teacher", "Spanish", "es"), TOOL_NOTE));
	assert.equal(prompt(createPracticeAgent({ chatId: drill.id, chatStore } as never, options(drill.id, practice))),
		withNotes(languagePrompt("practice", "Spanish", "es"), TOOL_NOTE, PRACTICE_NOTE));
	// The teacher plans with the host's own planning text; the prober's prompt has no word checklist.
	const planning = fs.readFileSync(path.resolve("src/agent/prompts/teacher/10-planning.md"), "utf8").trim();
	assert.ok(prompt(createTeacherAgent(undefined, options(chat.id, lesson))).includes(planning));
	assert.doesNotMatch(prompt(createTeacherAgent(undefined, options(chat.id, lesson))), /The nodes are stages/);
	assert.doesNotMatch(prompt(createProberAgent({ chatId: chat.id } as never, options(chat.id, lesson))), /word_checklist/);
});

test("the composed language prompts name no tool the agent does not have, and never known_items or word_checklist", { timeout: 20000 }, async t => {
	const { host, engine, sessionKind } = await startHost(t);
	await host.call(ID, "save-repository-settings", { languages: ["es"] });
	const practice = sessionKind("es-practice");
	const drill = chatStore.createChat("Spanish practice", practice.id as never);
	const options = (chatId: string, kind: ReturnType<typeof sessionKind>) => ({ chatId, engine, pluginContributions: host.agentContributions, sessionKind: kind });
	const agents: [string, { state: { systemPrompt: string; tools: { name: string }[] } }][] = [];
	const lesson = sessionKind("es-lesson");
	const chat = chatStore.createChat("Spanish lesson", lesson.id as never);
	agents.push(["prober", createProberAgent({ chatId: chat.id } as never, options(chat.id, lesson))]);
	agents.push(["teacher", createTeacherAgent(undefined, options(chat.id, lesson))]);
	agents.push(["practice", createPracticeAgent({ chatId: drill.id, chatStore } as never, options(drill.id, practice))]);
	for (const [name, agent] of agents) {
		assert.doesNotMatch(agent.state.systemPrompt, /known_items|word_checklist/, name);
		const tools = new Set(agent.state.tools.map(tool => tool.name));
		// "drill" is left out: the prompts use it as a plain word too.
		for (const tool of ["typed_probe", "typed_question", "lesson_summary", "lookup_items", "due_items", "story_relay", "hinge_reading", "dictogloss"])
			if (new RegExp(`\\b${tool}\\b`).test(agent.state.systemPrompt)) assert.ok(tools.has(tool), `${name} names ${tool} but does not have it`);
	}
	// The tools the wording names per agent are there.
	const toolsOf = (name: string) => new Set(agents.find(([n]) => n === name)![1].state.tools.map(tool => tool.name));
	for (const tool of ["lookup_items", "due_items", "typed_probe"]) assert.ok(toolsOf("prober").has(tool), tool);
	for (const tool of ["lookup_items", "typed_question", "lesson_summary"]) assert.ok(toolsOf("teacher").has(tool), tool);
	for (const tool of ["lookup_items", "due_items", "drill", "story_relay", "hinge_reading", "dictogloss"]) assert.ok(toolsOf("practice").has(tool), tool);
	const practicePrompt = agents.find(([n]) => n === "practice")![1].state.systemPrompt;
	assert.match(practicePrompt, /`story_relay`: one turn of a story/, "the practice prompt names story relay");
	assert.match(practicePrompt, /`hinge_reading`: one short text that stays on screen/, "the practice prompt names hinge reading");
	assert.match(practicePrompt, /`dictogloss`: one short passage the learner hears twice/, "the practice prompt names dictogloss");
	assert.match(practicePrompt, /Every question goes through its tool: `drill`, `story_relay`, `hinge_reading` or `dictogloss`\./, "the practice prompt sends every question through its tool");
});

test("The language repository gives tools per language kind and agent, and records a chat through the extractor and auditor", { timeout: 20000 }, async t => {
	const { host, worker, foreground, engine, extract, sessionKind } = await startHost(t);
	await host.call(ID, "save-repository-settings", { languages: ["es"] });
	const lesson = sessionKind("es-lesson"), practice = sessionKind("es-practice");
	const drill = chatStore.createChat("Spanish practice", practice.id as never), teach = chatStore.createChat("Spanish lesson", lesson.id as never);
	const loosePractice = chatStore.createChat("Native practice", "practice"), looseTeach = chatStore.createChat("Native teach");
	const kindOf = (chatId: string) => { const kind = chatStore.getChat(chatId)?.kind; return kind === practice.id ? practice : kind === lesson.id ? lesson : undefined; };
	const options = (chatId: string) => ({ chatId, engine, pluginContributions: host.agentContributions, ...(kindOf(chatId) ? { sessionKind: kindOf(chatId)! } : {}) });

	const toolNames = (agent: { state: { tools: { name: string }[] } }) => agent.state.tools.map(tool => tool.name).filter(name => ["lookup_items", "due_items", "known_items"].includes(name));
	const practiceAgent = (chatId: string) => createPracticeAgent({ chatId, chatStore } as never, options(chatId));
	const teacherAgent = (chatId: string) => createTeacherAgent(undefined, options(chatId));
	const proberAgent = (chatId: string) => createProberAgent({ chatId } as never, options(chatId));
	assert.deepEqual(toolNames(practiceAgent(drill.id)), ["lookup_items", "due_items"]);
	assert.deepEqual(toolNames(teacherAgent(teach.id)), ["lookup_items"]);
	assert.deepEqual(toolNames(proberAgent(teach.id)), ["lookup_items", "due_items"]);
	assert.deepEqual(toolNames(practiceAgent(loosePractice.id)), []);
	assert.deepEqual(toolNames(teacherAgent(looseTeach.id)), []);
	assert.deepEqual(toolNames(proberAgent(looseTeach.id)), []);
	// The Listening question tools: in the language lesson only, never in a native session.
	const listeningTools = (agent: { state: { tools: { name: string }[] } }) => agent.state.tools.map(tool => tool.name).filter(name => /^(listening|dialogue)_/.test(name)).sort();
	assert.deepEqual(listeningTools(proberAgent(teach.id)), ["dialogue_probe", "listening_probe"]);
	assert.deepEqual(listeningTools(teacherAgent(teach.id)), ["dialogue_question", "listening_question"]);
	assert.deepEqual(listeningTools(proberAgent(looseTeach.id)), []);
	assert.deepEqual(listeningTools(teacherAgent(looseTeach.id)), []);
	// No agent has the word checklist, the prober of a language lesson included.
	const hasChecklist = (agent: { state: { tools: { name: string }[] } }) => agent.state.tools.some(tool => tool.name === "word_checklist");
	for (const agent of [proberAgent(teach.id), teacherAgent(teach.id), practiceAgent(drill.id), proberAgent(looseTeach.id), teacherAgent(looseTeach.id), practiceAgent(loosePractice.id)]) assert.equal(hasChecklist(agent), false);
	assert.match(practiceAgent(drill.id).state.systemPrompt, /If you have the `due_items` tool, this is a tracked language practice session/);
	assert.match(proberAgent(teach.id).state.systemPrompt, /If you have the `due_items` tool while probing/);
	assert.doesNotMatch(teacherAgent(teach.id).state.systemPrompt, /due_items/);
	assert.doesNotMatch(practiceAgent(drill.id).state.systemPrompt, /while probing/);
	// No agent has known_items and no prompt names it.
	for (const agent of [practiceAgent(drill.id), teacherAgent(teach.id), proberAgent(teach.id), practiceAgent(loosePractice.id), teacherAgent(looseTeach.id), proberAgent(looseTeach.id)]) {
		assert.equal(agent.state.tools.some(tool => tool.name === "known_items"), false);
		assert.doesNotMatch(agent.state.systemPrompt, /known_items/);
	}
	for (const agent of [practiceAgent(loosePractice.id), teacherAgent(looseTeach.id), proberAgent(looseTeach.id)])
		assert.doesNotMatch(agent.state.systemPrompt, /lookup_items|due_items|known_items/, "native sessions get no notes");

	// A language practice session poses every drill with the plugin's drill tool; the host's problem tool is off and
	// conclude stays. Native practice keeps problem and gets no drill.
	const has = (agent: { state: { tools: { name: string }[] } }, name: string) => agent.state.tools.some(tool => tool.name === name);
	assert.deepEqual(["drill", "conclude", "problem"].map(name => has(practiceAgent(drill.id), name)), [true, true, false]);
	assert.deepEqual(["drill", "conclude", "problem"].map(name => has(practiceAgent(loosePractice.id), name)), [false, true, true]);
	assert.equal(has(teacherAgent(teach.id), "drill"), false);
	assert.deepEqual(keys(toolOf(practiceAgent(drill.id), "drill").parameters), ["statement", "mode", "target", "modelSolution", "payload"], "the host's common fields and the drill payload");

	// Language kinds: the question tools lead with the required target field. Native sessions keep the host's lists.
	for (const [agent, name, base] of [[teacherAgent(teach.id), "quiz", quizInputObject], [proberAgent(teach.id), "probe", probeQuizInputSchema]] as const) {
		const parameters = toolOf(agent, name).parameters;
		assert.equal(keys(parameters)[0], "target", name);
		assert.ok(required(parameters).includes("target"), name);
		assert.deepEqual(keys(parameters).slice(1), keys(base).filter(key => key !== "target"), name);
	}
	assert.deepEqual(keys(toolOf(teacherAgent(looseTeach.id), "quiz").parameters), keys(quizInputObject));
	assert.deepEqual(keys(toolOf(proberAgent(looseTeach.id), "probe").parameters), keys(probeQuizInputSchema));
	assert.deepEqual(keys(toolOf(practiceAgent(loosePractice.id), "problem").parameters), keys(practiceProblemInputSchema));

	// A lesson with one unaided mistake, extracted by the host into the record kind, through the real worker service and the faux model.
	// An hour ago, but never before the start of today's study day (04:00 local): an earlier time is yesterday's study
	// day, so the item would read "overdue" and the right answer below would be due today, not tomorrow. Right after
	// the day starts, these messages are a few minutes in the future; that is still today, and still "today".
	const sent = Math.max(Date.now() - 60 * 60_000, dayBounds(Date.now(), DAY_START).start);
	chatStore.saveMessages(teach.id, [
		{ id: "u1", role: "user", content: "Ayer yo fue al mercado.", timestamp: sent },
		{ ...fauxAssistantMessage("Casi: con yo es «fui»."), id: "a1", timestamp: sent + 1000 },
	] as LhMessage[]);
	worker.setResponses([
		fauxAssistantMessage([fauxToolCall("submit_result", { result: { items: [{ form: "ir", kind: "word", meaning: "to go", basis: "mistake",
			observations: [{ message_id: "u1", modality: "wrote", task: "free_recall", help: "none", outcome: "wrong", used_form: "fue", quote: "yo fue al mercado", fix: "fui" }] }] } }, { id: "extract_submit" })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxToolCall("submit_result", { result: { level: "produces_with_help", reason: "Used the wrong past form unaided.", weak_points: "yo fui", cited_observation_ids: [1] } }, { id: "assess_submit" })], { stopReason: "toolUse" }),
	]);
	await host.call(ID, "process-now"); // ctx.records.extractNow for every language chat
	assert.equal(worker.state.callCount, 2, "one extract and one assess call");
	assert.deepEqual(await extract(teach.id), { status: "nothing" }, "the host marked the batch covered");
	type Overview = { status: { lastError: string | null }; dueToday: number; items: { id: number; form: string; level: string; dueState: string; due: string }[] };
	const overview = await host.call(ID, "overview", {}) as Overview;
	assert.equal(overview.status.lastError, null);
	assert.deepEqual(overview.items.map(i => [i.form, i.level, i.dueState]), [["ir", "produces_with_help", "today"]]);
	assert.equal(overview.items[0]!.due, new Date(sent + 60_000).toISOString(), "Again on a new item: the 1-minute learning step from the message time");

	const ir = overview.items[0]!.id;

	// A question that declares an unknown id is sent back; after lookup_items gives the id, it is posed.
	foreground.setResponses([
		fauxAssistantMessage([fauxToolCall("quiz", { target: [{ id: 999 }], ...QUIZ_ARGS }, { id: "refused" })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxToolCall("lookup_items", { forms: ["ir"] }, { id: "lookup" })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxToolCall("quiz", { target: [{ id: ir }], ...QUIZ_ARGS }, { id: "posed" })], { stopReason: "toolUse" }),
		fauxAssistantMessage("Must not continue before the learner answers."),
	]);
	const teaching = teacherAgent(teach.id);
	await teaching.prompt("Pregúntame.");
	const resultOf = (agent: typeof teaching, id: string) => agent.state.messages.find(message => message.role === "toolResult" && message.toolCallId === id) as { isError: boolean; content: { text?: string }[]; details: any } | undefined;
	assert.equal(resultOf(teaching, "refused")?.isError, true);
	assert.match(resultOf(teaching, "refused")!.content[0]!.text!, /id 999 is not a saved item in this language\. Use an id from lookup_items or due_items/);
	assert.deepEqual(resultOf(teaching, "lookup")!.details.items.map((i: { id: number; form: string }) => [i.id, i.form]), [[ir, "ir"]]);
	assert.equal(resultOf(teaching, "posed")?.isError, false);

	// A second lesson: the saved item is listed for the extractor, the learner gets "fui" right and the answer links by id.
	// "fui" is another form of ir, which the extractor does not mark as a spelling, so it teaches none. Still one item.
	const second = chatStore.createChat("Second lesson", lesson.id as never);
	chatStore.saveMessages(second.id, [
		{ ...fauxAssistantMessage("¿Cuál es el pasado de «ir» con yo?"), id: "b1", timestamp: sent + 2 * 60_000 },
		{ id: "v1", role: "user", content: "Yo fui.", timestamp: sent + 2 * 60_000 + 1000 },
		{ ...fauxAssistantMessage("¡Muy bien!"), id: "b2", timestamp: sent + 2 * 60_000 + 2000 },
	] as LhMessage[]);
	const prompts: string[] = [];
	worker.setResponses([context => {
		prompts.push(promptOf(context));
		return submit({ items: [{ id: ir, basis: "tested", observations: [{ message_id: "v1", modality: "wrote", task: "free_recall", help: "none", outcome: "right", used_form: "fui", quote: "Yo fui" }] }] });
	}]);
	const before = worker.state.callCount;
	assert.equal((await extract(second.id)).status, "done");
	assert.equal(worker.state.callCount, before + 1, "one extract call and no resolve call");
	assert.match(prompts[0]!, new RegExp(`\\[${ir}\\] ir \\(word\\): to go\\. Found as: spelling \\\\"ir\\\\"`));
	const afterSecond = await host.call(ID, "overview", {}) as Overview;
	assert.equal(afterSecond.status.lastError, null);
	assert.deepEqual(afterSecond.items.map(i => [i.id, i.form]), [[ir, "ir"]]);
	assert.deepEqual((await host.call(ID, "item-detail", { itemId: ir }) as { aliases: string[] }).aliases, []);

	// The practice agent gets the item with its id (early, as the learner asked to practise anyway) and declares it on a drill.
	foreground.setResponses([
		fauxAssistantMessage([fauxToolCall("due_items", { early: true }, { id: "due_call" })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxToolCall("drill", { ...DRILL_ARGS, payload: { form: "write_free", target: [{ id: ir }] } }, { id: "problem_call" })], { stopReason: "toolUse" }),
		fauxAssistantMessage("Must not continue before the learner answers."),
	]);
	const agent = practiceAgent(drill.id);
	await agent.prompt("Let's practise.");
	const result = agent.state.messages.find(message => message.role === "toolResult" && message.toolCallId === "due_call");
	assert(result?.role === "toolResult" && !result.isError, JSON.stringify(result));
	const due = result.details as { items: { id: number; form: string; next_test: object; next_heard?: object }[]; due_total: number; early?: true };
	assert.equal(due.due_total, 0, "the right answer moved ir to tomorrow");
	assert.equal(due.early, true);
	assert.deepEqual(due.items.map(i => [i.id, i.form, i.next_test, i.next_heard]), [[ir, "ir", { modality: "wrote", task: "free_recall", form: "own_sentence", note: "own sentence in a new context, or against a near-twin" }, undefined]],
		"an unaided free recall passes the hardest written form; Text-to-speech isn't set up: no next_heard");
	assert.equal(resultOf(agent as never, "problem_call")?.isError, false);
	const problemId = (resultOf(agent as never, "problem_call")?.details as { pluginProblem: { problemId: string } }).pluginProblem.problemId;

	// The learner answers and the problem concludes. The extractor sees the item, declared on the problem and handed out by due_items.
	const at = Math.max(Date.now() - 60_000, sent + 3 * 60_000); // after the second lesson, as it is at other times of day
	chatStore.saveMessages(drill.id, [
		...agent.state.messages.map((message, i) => ({ ...message, id: `d${i}`, timestamp: at + i })),
		// Only a submission in the drill's answer box is the drill's answer.
		{ id: "w1", role: "custom", customType: "plugin-problem-submission", display: true, timestamp: at + 100, content: "Fui al cine.",
			details: { kind: "plugin-problem-submission", problemId, pluginId: ID, typeId: "drill", contractVersion: 1, submission: { status: "answered", text: "Fui al cine." }, thinking: "", submittedAt: new Date(at + 100).toISOString() } },
		{ ...fauxAssistantMessage([fauxToolCall("conclude", { outcome: "solved", verdict: "Right.", rung: null, missClass: null, retest: false }, { id: "conclude_call" })], { stopReason: "toolUse" }), id: "d90", timestamp: at + 101 },
		{ id: "d91", role: "toolResult", toolCallId: "conclude_call", toolName: "conclude", content: [{ type: "text", text: "Problem concluded." }], details: null, isError: false, timestamp: at + 102 },
		{ ...fauxAssistantMessage("¡Bien!"), id: "d92", timestamp: at + 103 },
	] as LhMessage[]);
	prompts.length = 0;
	worker.setResponses([context => {
		prompts.push(promptOf(context));
		return submit({ items: [{ id: ir, basis: "tested", observations: [{ message_id: "w1", modality: "wrote", task: "free_recall", help: "none", outcome: "right", used_form: "Fui", quote: "Fui al cine" }] }] });
	}, () => submit({ level: "produces", reason: "Right twice unaided.", cited_observation_ids: [2, 3] })]);
	assert.equal((await extract(drill.id)).status, "done");
	assert.equal(prompts.length, 1);
	assert.match(prompts[0]!, new RegExp(`\\[${ir}\\] ir \\(word\\): to go\\. Found as: declared in \\[problem_call\\]`), "the drill declares its item in payload.target");
	assert.match(prompts[0]!, /PROBLEM \[problem_call\] \{\\"statement\\":.*\\"payload\\":\{\\"form\\":\\"write_free\\",\\"target\\":\[\{\\"id\\":\d+\}\]\}/, "the problem line keeps the payload as written");
	const afterDrill = await host.call(ID, "overview", {}) as Overview;
	assert.equal(afterDrill.status.lastError, null);
	assert.deepEqual(afterDrill.items.map(i => [i.form, i.level]), [["ir", "produces"]]);
});
