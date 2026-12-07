import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import { Type } from "typebox";
import { createPluginHost } from "../src/server/plugin-host.ts";
import type { PluginBackendContext, PluginInference, PluginLearningData, PluginToolContext } from "../src/core/plugins.ts";
import type { PluginAgentService } from "../src/core/plugin-agents.ts";
import type { PluginWorkerService } from "../src/core/plugin-workers.ts";

// Plugin fields on the host question and problem tools. Synthetic plugins only;
// every model call uses the native SDK's in-process faux.
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "plugin-tool-fields-data-"));
process.env.LH_DATA_DIR = DATA;
process.env.LH_AUTH_FILE = path.join(DATA, "auth.json");
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => { throw Error("Unexpected network request in plugin tool field tests"); };
after(() => { globalThis.fetch = originalFetch; fs.rmSync(DATA, { recursive: true, force: true }); });

function fixture(t: TestContext) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "plugin-tool-fields-"));
	const directory = path.join(root, "plugins"); fs.mkdirSync(directory);
	fs.writeFileSync(path.join(root, "plugins-state.json"), JSON.stringify({ version: 1, enabled: {}, communityEnabled: true }));
	const host = createPluginHost({ directory, appVersion: "0.3.7", createServices: () => ({
		learning: {} as PluginLearningData, inference: {} as PluginInference,
		agents: { dispose: async () => {} } as PluginAgentService,
		workers: { dispose: async () => {} } as PluginWorkerService,
		createBackgroundTool() { throw new Error("Unexpected background tool in tool field fixture"); },
	}) });
	t.after(async () => { await host.dispose(); fs.rmSync(root, { recursive: true, force: true }); });
	function plugin(id = "example") {
		const dir = path.join(directory, id, "dist"); fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ apiVersion: 1, id, name: id, version: "1.0.0", minAppVersion: "0.3.0", backend: "backend.cjs", main: "main.js" }));
		fs.writeFileSync(path.join(dir, "backend.cjs"), "exports.activate = ctx => { ctx.handle('context', () => ctx); };");
		fs.writeFileSync(path.join(dir, "main.js"), "export function activate() {};");
	}
	async function context(id = "example") { await host.setEnabled(id, true); return await host.call(id, "context") as PluginBackendContext; }
	const error = (id = "example") => host.list().find(info => info.id === id)!.error;
	return { host, plugin, context, error };
}
const turn = (chatId = "chat-one", agent: PluginToolContext["agent"] = "teacher"): PluginToolContext => ({ chatId, agent, sessionKindId: "teach" });
const items = () => Type.Array(Type.Object({ id: Type.Integer() }), { description: "The items this question tests." });
const QUIZ = { quiz: ["type", "nodeId", "question", "options"], explain: ["type", "nodeId", "question"] };
const PROBLEM = { problem: ["statement", "mode", "target", "modelSolution"] };

test("registration checks targets and the factory, and unregister affects later turns only", async t => {
	const f = fixture(t); f.plugin(); const ctx = await f.context();
	for (const agents of [[], ["unknown"], undefined]) {
		assert.throws(() => ctx.registerToolFields({ agents, create: () => null } as never), /explicit nonempty/);
	}
	assert.throws(() => ctx.registerToolFields({ agents: ["teacher"], create: null } as never), /factory/);
	const contexts: PluginToolContext[] = [];
	const off = ctx.registerToolFields({ agents: ["teacher"], create(context) {
		contexts.push(context); assert.equal(Object.isFrozen(context), true);
		assert.equal(Array.isArray(this.agents), true); // The factory keeps its receiver.
		return { name: "target", schema: items() };
	} });
	assert.equal(f.host.agentContributions(turn("probe", "prober"), [], {}).toolFields, undefined);
	const first = f.host.agentContributions(turn("first"), [], QUIZ);
	assert.deepEqual(contexts, [{ chatId: "first", agent: "teacher", sessionKindId: "teach" }]);
	assert.deepEqual(first.toolFields!.map(field => [field.pluginId, field.name, field.replace]), [["example", "target", false]]);
	assert.equal(first.toolFields![0]!.live(), true);
	off(); off();
	assert.deepEqual(f.host.agentContributions(turn("second"), [], QUIZ), { instructions: [], tools: [] });
	assert.equal(first.toolFields![0]!.live(), true); // An admitted turn keeps its snapshot.
	await f.host.setEnabled("example", false);
	assert.equal(first.toolFields![0]!.live(), false);
	assert.throws(() => ctx.registerToolFields({ agents: ["teacher"], create: () => null }), /no longer active/);
});

test("a factory that returns nothing adds nothing", async t => {
	const f = fixture(t); f.plugin(); const ctx = await f.context();
	ctx.registerToolFields({ agents: ["teacher"], create: () => undefined });
	ctx.registerToolFields({ agents: ["teacher"], create: () => null });
	assert.deepEqual(f.host.agentContributions(turn(), [], QUIZ), { instructions: [], tools: [] });
	assert.equal(f.error(), undefined);
});

test("an invalid field omits the whole package contribution for that turn, with a warning", async t => {
	const f = fixture(t); f.plugin(); const ctx = await f.context();
	ctx.registerInstructions({ agents: ["teacher"], text: "Package text" });
	let field: unknown;
	ctx.registerToolFields({ agents: ["teacher"], create: () => field as never });
	const cases: [unknown, RegExp][] = [
		[{ name: "Target", schema: items() }, /field name/],
		[{ name: "has-dash", schema: items() }, /field name/],
		[{ name: "a".repeat(33), schema: items() }, /field name/],
		[{ name: "target", schema: Type.Array(Type.Integer()) }, /description/],
		[{ name: "target", schema: { type: "nonsense", description: "x" } }, /Malformed native schema/],
		[{ name: "target", schema: Type.Optional(items()) }, /always required/],
		[{ name: "target", schema: items(), validate: "no" }, /validate/],
		[{ name: "target", schema: items(), replace: "yes" }, /replace/],
		[Promise.resolve({ name: "target", schema: items() }), /synchronously/],
		["target", /field/],
	];
	for (const [value, pattern] of cases) {
		field = value;
		assert.deepEqual(f.host.agentContributions(turn(), [], QUIZ), { instructions: [], tools: [] });
		assert.match(f.error()!, pattern);
		assert.match(f.error()!, /^Agent contributions \(teacher\)/);
	}
	field = { name: "target", schema: items() };
	const recovered = f.host.agentContributions(turn(), [], QUIZ);
	assert.deepEqual(recovered.instructions, ["Package text"]);
	assert.equal(recovered.toolFields!.length, 1);
	assert.equal(f.error(), undefined);
});

test("a name the host tool already has needs replace; two packages can't share a name", async t => {
	const f = fixture(t); for (const id of ["a-first", "b-second", "c-host", "d-replace"]) f.plugin(id);
	const first = await f.context("a-first"), second = await f.context("b-second"), hostName = await f.context("c-host"), replace = await f.context("d-replace");
	first.registerToolFields({ agents: ["teacher", "practice"], create: () => ({ name: "items", schema: items() }) });
	second.registerInstructions({ agents: ["teacher"], text: "Second package" });
	second.registerToolFields({ agents: ["teacher"], create: () => ({ name: "items", schema: items() }) });
	hostName.registerToolFields({ agents: ["practice"], create: () => ({ name: "target", schema: items() }) });
	replace.registerToolFields({ agents: ["practice"], create: () => ({ name: "target", replace: true, schema: items() }) });
	const teacher = f.host.agentContributions(turn(), [], QUIZ);
	assert.deepEqual(teacher.toolFields!.map(field => [field.pluginId, field.name]), [["a-first", "items"]]);
	assert.deepEqual(teacher.instructions, []);
	assert.match(f.error("b-second")!, /field name collision: items/);
	const practice = f.host.agentContributions(turn("practice", "practice"), [], PROBLEM);
	assert.deepEqual(practice.toolFields!.map(field => [field.pluginId, field.name, field.replace]), [["a-first", "items", false], ["d-replace", "target", true]]);
	assert.match(f.error("c-host")!, /host argument: target/);
	// The same name is free on an agent whose tools don't have it.
	hostName.registerToolFields({ agents: ["teacher"], create: () => ({ name: "target", schema: items() }) });
	assert.deepEqual(f.host.agentContributions(turn(), [], QUIZ).toolFields!.map(field => field.name), ["items", "target"]);
});

test("one package can't add the same field name twice", async t => {
	const f = fixture(t); f.plugin(); const ctx = await f.context();
	ctx.registerToolFields({ agents: ["teacher"], create: () => ({ name: "target", schema: items() }) });
	ctx.registerToolFields({ agents: ["teacher"], create: () => ({ name: "target", schema: items() }) });
	assert.deepEqual(f.host.agentContributions(turn(), [], QUIZ), { instructions: [], tools: [] });
	assert.match(f.error()!, /field name collision: target/);
});

test("the validator keeps its receiver and a field warning shows on the package", async t => {
	const f = fixture(t); f.plugin(); const ctx = await f.context();
	ctx.registerToolFields({ agents: ["teacher"], create: () => ({
		name: "target", schema: items(), marker: "own",
		validate(this: { marker: string }) { return [this.marker]; },
	} as never) });
	const field = f.host.agentContributions(turn(), [], QUIZ).toolFields![0]!;
	assert.deepEqual(await field.validate!([], { chatId: "chat-one", agent: "teacher", sessionKindId: "teach", tool: "quiz" }), ["own"]);
	field.warn("check failed");
	assert.match(f.error()!, /^Agent contributions \(teacher\): tool field target: check failed$/);
	f.host.agentContributions(turn(), [], QUIZ);
	assert.equal(f.error(), undefined);
	await f.host.setEnabled("example", false);
	field.warn("late");
	assert.equal(f.error(), undefined);
});

// ─── the merge into the host tools ──────────────────────────────────────────

const { createTeacherAgent, createProberAgent, createPracticeAgent } = await import("../src/agent/teacher-agent.ts");
const { createFauxCore, fauxAssistantMessage, fauxToolCall } = await import("@earendil-works/pi-ai");
const { quizInputObject, probeQuizInputSchema, explainInputObject, explainInputBase } = await import("../src/core/question-core.ts");
const { practiceProblemInputSchema } = await import("../src/core/practice-problems.ts");
const { withPluginFields } = await import("../src/agent/tools/plugin-fields.ts");
type Built = ReturnType<typeof createTeacherAgent>;
type Options = NonNullable<Parameters<typeof createTeacherAgent>[1]>;

const keys = (schema: unknown) => Object.keys((schema as { properties: object }).properties);
const required = (schema: unknown) => (schema as { required?: string[] }).required ?? [];
const toolOf = (agent: Built, name: string) => agent.state.tools.find(tool => tool.name === name)!;
const declarations = (agent: Built) => agent.state.tools.map(tool => JSON.stringify([tool.name, tool.description, tool.parameters]));
function faux(responses: Parameters<ReturnType<typeof createFauxCore>["setResponses"]>[0] = []) {
	const core = createFauxCore({}); core.setResponses(responses);
	return { core, engine: { model: core.getModel(), streamFn: core.streamSimple } };
}
const planned = { tree: { nodes: [{ id: "n1" }] } };
const builders = {
	teacher: (opts: Options) => createTeacherAgent(undefined, opts),
	teacherFree: (opts: Options) => createTeacherAgent({ chatId: opts.chatId, chatStore: { getChat: () => planned }, jobStore: {}, spawn() {} } as never, { ...opts, toolToggles: { explain: true, research: false, pdf: false, demo: false, visual: false } as never }),
	prober: (opts: Options) => createProberAgent({ chatId: opts.chatId } as never, { ...opts, toolToggles: { research: false, pdf: false } }),
	proberFree: (opts: Options) => createProberAgent({ chatId: opts.chatId } as never, { ...opts, toolToggles: { explain: true, research: false, pdf: false } as never }),
	practice: (opts: Options) => createPracticeAgent({ chatId: opts.chatId, chatStore: { getChat: () => null }, graphNodes: () => [] } as never, opts),
};
const FIELD_ON = { teacher: "quiz", teacherFree: "explain", prober: "probe", proberFree: "recall", practice: "problem" } as const;
const BASE = { quiz: quizInputObject, explain: explainInputObject, probe: probeQuizInputSchema, recall: explainInputBase, problem: practiceProblemInputSchema };
const pinned = () => [quizInputObject, probeQuizInputSchema, explainInputObject, explainInputBase, practiceProblemInputSchema].map(schema => [keys(schema), required(schema)]);

test("an untracked chat keeps the host tools exactly as built", async t => {
	const f = fixture(t); f.plugin(); const ctx = await f.context();
	let calls = 0;
	ctx.registerToolFields({ agents: ["prober", "teacher", "practice"], create: () => { calls++; return null; } });
	for (const [kind, build] of Object.entries(builders)) {
		const { engine } = faux();
		const core = build({ engine, chatId: `plain-${kind}` }), extended = build({ engine, chatId: `plain-${kind}`, pluginContributions: f.host.agentContributions });
		assert.deepEqual(declarations(extended), declarations(core));
		const name = FIELD_ON[kind as keyof typeof FIELD_ON];
		assert.equal(toolOf(extended, name).parameters, BASE[name]); // The very same schema object.
	}
	assert.equal(calls, Object.keys(builders).length);
});

test("a field leads and is required on quiz, explain, probe, recall and problem only", async t => {
	const f = fixture(t); f.plugin(); const ctx = await f.context();
	ctx.registerToolFields({ agents: ["prober", "teacher", "practice"], create: () => ({ name: "items", schema: items() }) });
	const before = pinned();
	for (const [kind, build] of Object.entries(builders)) {
		const { engine } = faux();
		const core = build({ engine, chatId: `field-${kind}` }), extended = build({ engine, chatId: `field-${kind}`, pluginContributions: f.host.agentContributions });
		const name = FIELD_ON[kind as keyof typeof FIELD_ON];
		const merged = toolOf(extended, name).parameters;
		assert.deepEqual(keys(merged), ["items", ...keys(BASE[name])]);
		assert.deepEqual(required(merged), ["items", ...required(BASE[name])]);
		assert.equal(JSON.stringify((merged as { properties: Record<string, unknown> }).properties.items), JSON.stringify(items()));
		// Every other tool, ask_user_question, conclude and probe_done included, is unchanged.
		assert.deepEqual(declarations(extended).filter((_, i) => extended.state.tools[i]!.name !== name), declarations(core).filter((_, i) => core.state.tools[i]!.name !== name));
		assert.deepEqual(extended.state.tools.map(tool => tool.name), core.state.tools.map(tool => tool.name));
	}
	assert.deepEqual(pinned(), before); // Base schemas are never changed.
	assert.deepEqual(keys(quizInputObject), ["type", "nodeId", "question", "options", "multiSelect", "explanation", "correctAnswer", "details"]);
});

const QUIZ_ARGS = { type: "check", nodeId: "n1", question: "Which is right?", options: [{ label: "Yes" }, { label: "No" }], explanation: "Because.", correctAnswer: "Yes" };
const PROBLEM_ARGS = { statement: "Say it again.", mode: "recall", modelSolution: "It again." };
const results = (agent: Built, name: string) => agent.state.messages.filter(message => message.role === "toolResult" && message.toolName === name) as Array<{ isError: boolean; content: Array<{ text?: string }>; details: unknown }>;
const calls = (agent: Built, name: string) => agent.state.messages.flatMap(message => message.role === "assistant" ? message.content.filter(block => block.type === "toolCall" && block.name === name) : []) as Array<{ arguments: Record<string, unknown> }>;

test("a missing field is refused by schema validation and the model can call again in the same turn", async t => {
	const f = fixture(t); f.plugin(); const ctx = await f.context();
	ctx.registerToolFields({ agents: ["teacher"], create: () => ({ name: "items", schema: items() }) });
	const { core, engine } = faux([
		fauxAssistantMessage([fauxToolCall("quiz", QUIZ_ARGS, { id: "no-field" })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxToolCall("quiz", { items: [{ id: 3 }], ...QUIZ_ARGS }, { id: "with-field" })], { stopReason: "toolUse" }),
		fauxAssistantMessage("Must not continue before the learner answers."),
	]);
	const agent = createTeacherAgent(undefined, { engine, chatId: "missing", pluginContributions: f.host.agentContributions });
	await agent.prompt("Ask me.");
	assert.equal(core.state.callCount, 2);
	assert.deepEqual(results(agent, "quiz").map(result => result.isError), [true, false]);
	assert.match(results(agent, "quiz")[0]!.content[0]!.text!, /items/);
});

test("on the prober's probe and recall, a field value that is not a list is taken as a one-item list or refused", async t => {
	const f = fixture(t); f.plugin(); const ctx = await f.context();
	const seen: unknown[] = [];
	ctx.registerToolFields({ agents: ["prober"], create: () => ({ name: "items", schema: items(), validate(value) { seen.push(value); return []; } }) });
	const PROBE_ARGS = { question: "Which is right?", options: [{ label: "Yes" }, { label: "No" }], explanation: "Because.", correctAnswer: "Yes" };
	const RECALL_ARGS = { question: "Say why.", correctAnswer: "Because." };
	for (const [build, name, args] of [[builders.prober, "probe", PROBE_ARGS], [builders.proberFree, "recall", RECALL_ARGS]] as const) {
		const { core, engine } = faux([
			fauxAssistantMessage([fauxToolCall(name, { items: 7, ...args }, { id: "number" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall(name, { items: { id: 3 }, ...args }, { id: "object" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("Must not continue before the learner answers."),
		]);
		const agent = build({ engine, chatId: `not-a-list-${name}`, pluginContributions: f.host.agentContributions });
		await agent.prompt("Probe me.");
		assert.equal(core.state.callCount, 2, name);
		const [number, object] = results(agent, name);
		// Schema validation wraps a lone value in a list: the number then fails as a list item; the object passes.
		assert.equal(number!.isError, true, name);
		assert.match(number!.content[0]!.text!, /items\.0: expected object/, name);
		assert.equal(object!.isError, false, name);
	}
	assert.deepEqual(seen, [[{ id: 3 }], [{ id: 3 }]]); // The validator sees the list; the refused number never reaches it.
});

test("validator problems refuse the call with the host's invalid-input result", async t => {
	const f = fixture(t); f.plugin(); const ctx = await f.context();
	const seen: unknown[] = [];
	ctx.registerToolFields({ agents: ["teacher"], create: () => ({ name: "items", schema: items(), validate(value, context) {
		seen.push([value, context]);
		return (value as { id: number }[]).some(item => item.id === 99) ? ["id 99 is not a saved item."] : [];
	} }) });
	const { core, engine } = faux([
		fauxAssistantMessage([fauxToolCall("quiz", { items: [{ id: 99 }], ...QUIZ_ARGS }, { id: "refused" })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxToolCall("quiz", { items: [{ id: 12 }], ...QUIZ_ARGS }, { id: "posed" })], { stopReason: "toolUse" }),
		fauxAssistantMessage("Must not continue before the learner answers."),
	]);
	const agent = createTeacherAgent(undefined, { engine, chatId: "refusing", pluginContributions: f.host.agentContributions });
	await agent.prompt("Ask me.");
	assert.equal(core.state.callCount, 2);
	const [refused, posed] = results(agent, "quiz");
	assert.equal(refused!.isError, true);
	assert.equal(refused!.content[0]!.text, 'Invalid tool input for tool "quiz":\n- id 99 is not a saved item.');
	assert.deepEqual(refused!.details, { tool: "quiz", problems: ["id 99 is not a saved item."] });
	assert.equal(posed!.isError, false);
	assert.deepEqual(seen, [[[{ id: 99 }], { chatId: "refusing", agent: "teacher", sessionKindId: "teach", tool: "quiz" }], [[{ id: 12 }], { chatId: "refusing", agent: "teacher", sessionKindId: "teach", tool: "quiz" }]]);
	assert.deepEqual(calls(agent, "quiz")[1]!.arguments.items, [{ id: 12 }]); // The record keeps the field as written.
});

test("a refused problem never arms the practice gate", async t => {
	const f = fixture(t); f.plugin(); const ctx = await f.context();
	ctx.registerToolFields({ agents: ["practice"], create: () => ({ name: "items", schema: items(), validate: value => (value as unknown[]).length ? [] : ["name the tested items"] }) });
	const { core, engine } = faux([
		fauxAssistantMessage([fauxToolCall("problem", { items: [], ...PROBLEM_ARGS }, { id: "refused" })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxToolCall("problem", { items: [{ id: 1 }], ...PROBLEM_ARGS }, { id: "posed" })], { stopReason: "toolUse" }),
		fauxAssistantMessage("Must not continue before the learner answers."),
	]);
	const agent = builders.practice({ engine, chatId: "practice-gate", pluginContributions: f.host.agentContributions });
	await agent.prompt("Practise.");
	assert.equal(core.state.callCount, 2);
	const [refused, posed] = results(agent, "problem");
	assert.equal(refused!.isError, true);
	assert.match(refused!.content[0]!.text!, /name the tested items/);
	assert.equal(posed!.isError, false); // Not "a problem is already active".
});

test("a JSON-encoded field value is healed against the merged schema; a well-formed one passes untouched", async t => {
	const f = fixture(t); f.plugin(); const ctx = await f.context();
	ctx.registerToolFields({ agents: ["teacher"], create: () => ({ name: "items", schema: items() }) });
	const { engine } = faux();
	const agent = createTeacherAgent(undefined, { engine, chatId: "heal", pluginContributions: f.host.agentContributions });
	const quiz = toolOf(agent, "quiz");
	assert.deepEqual(quiz.prepareArguments!({ ...QUIZ_ARGS, items: "[{\"id\":4}]" }), { ...QUIZ_ARGS, items: [{ id: 4 }] });
	const wellFormed = { ...QUIZ_ARGS, items: [{ id: 4 }] };
	assert.equal(quiz.prepareArguments!(wellFormed), wellFormed); // The inner host heal keeps the unknown key in place.
	assert.deepEqual(quiz.prepareArguments!({ ...QUIZ_ARGS, options: JSON.stringify(QUIZ_ARGS.options), items: [] }), { ...QUIZ_ARGS, items: [] });
});

test("the merged schema keeps the host object's options and optional markers", () => {
	const host: Parameters<typeof withPluginFields>[0] = {
		name: "quiz", label: "quiz", description: "Host tool",
		parameters: Type.Object({ question: Type.String(), note: Type.Optional(Type.String()) }, { additionalProperties: false, description: "Host object" }),
		execute: async () => ({ content: [], details: undefined }),
	};
	const field = { pluginId: "p", name: "items", schema: items(), replace: false, live: () => true, warn() {} };
	const merged = withPluginFields(host, [field], turn("c")).parameters as unknown as Record<string, unknown>;
	assert.deepEqual(keys(merged), ["items", "question", "note"]);
	assert.deepEqual(required(merged), ["items", "question"]);
	assert.equal(merged.additionalProperties, false);
	assert.equal(merged.description, "Host object");
	assert.deepEqual(keys(host.parameters), ["question", "note"]);
	assert.equal(withPluginFields(host, [], turn("c")), host);
});

test("replace: the plugin's target takes the place of the host's on problem", async t => {
	const f = fixture(t); f.plugin(); const ctx = await f.context();
	const schema = Type.Array(Type.Object({ id: Type.Optional(Type.Integer()), form: Type.Optional(Type.String()) }), { description: "The language items this problem tests." });
	ctx.registerToolFields({ agents: ["practice"], create: () => ({ name: "target", replace: true, schema }) });
	const { core, engine } = faux([
		fauxAssistantMessage([fauxToolCall("problem", { target: [{ id: 12 }, { form: "ir" }], ...PROBLEM_ARGS }, { id: "posed" })], { stopReason: "toolUse" }),
		fauxAssistantMessage("Must not continue before the learner answers."),
	]);
	let graphReads = 0;
	const agent = createPracticeAgent({ chatId: "replace", chatStore: { getChat: () => null }, graphNodes: () => { graphReads++; return [{ id: "p1", text: "A proposition" }]; } } as never, {
		engine, chatId: "replace", pluginContributions: f.host.agentContributions,
	});
	const problem = toolOf(agent, "problem");
	assert.deepEqual(keys(problem.parameters), ["target", "statement", "mode", "modelSolution"]);
	assert.deepEqual(required(problem.parameters), ["target", ...required(practiceProblemInputSchema)]);
	assert.equal((problem.parameters as { properties: Record<string, unknown> }).properties.target, schema);
	// The host's name-to-id step never sees the value, and a missing value stays missing.
	assert.deepEqual(problem.prepareArguments!({ ...PROBLEM_ARGS, target: [{ form: "p1" }] }), { ...PROBLEM_ARGS, target: [{ form: "p1" }] });
	assert.equal(Object.hasOwn(problem.prepareArguments!({ ...PROBLEM_ARGS }) as object, "target"), false);
	await agent.prompt("Practise.");
	assert.equal(core.state.callCount, 1);
	assert.deepEqual(results(agent, "problem").map(result => result.isError), [false]); // No graph error for a non-graph value.
	assert.equal(graphReads, 0); // The host's graph check was skipped.
	assert.deepEqual(calls(agent, "problem")[0]!.arguments.target, [{ id: 12 }, { form: "ir" }]);
});

test("replace: the host execute receives no target", async () => {
	let received: unknown;
	const host: Parameters<typeof withPluginFields>[0] = {
		name: "problem", label: "problem", description: "Host tool",
		parameters: Type.Object({ statement: Type.String(), target: Type.Optional(Type.Array(Type.String())) }),
		execute: async (_id, input) => { received = input; return { content: [], details: undefined }; },
	};
	const field = { pluginId: "p", name: "target", schema: items(), replace: true, live: () => true, warn() {} };
	const merged = withPluginFields(host, [field], { chatId: "c", agent: "practice", sessionKindId: "practice" });
	await merged.execute("call", { statement: "S", target: [{ id: 1 }] });
	assert.deepEqual(received, { statement: "S" });
});

test("a throwing validator lets the question through and warns the package", async t => {
	const f = fixture(t); f.plugin(); const ctx = await f.context();
	ctx.registerToolFields({ agents: ["teacher"], create: () => ({ name: "items", schema: items(), validate() { throw new Error("store closed"); } }) });
	const { core, engine } = faux([
		fauxAssistantMessage([fauxToolCall("quiz", { items: [], ...QUIZ_ARGS }, { id: "posed" })], { stopReason: "toolUse" }),
		fauxAssistantMessage("Must not continue before the learner answers."),
	]);
	const agent = createTeacherAgent(undefined, { engine, chatId: "throwing", pluginContributions: f.host.agentContributions });
	await agent.prompt("Ask me.");
	assert.equal(core.state.callCount, 1);
	assert.deepEqual(results(agent, "quiz").map(result => result.isError), [false]);
	assert.equal(f.error(), "Agent contributions (teacher): tool field items: check failed on quiz: store closed");
	assert.equal(f.host.list()[0]!.status, "active");
});

test("a validator returning something other than a list of strings counts as a failed check", async t => {
	const f = fixture(t); f.plugin(); const ctx = await f.context();
	ctx.registerToolFields({ agents: ["teacher"], create: () => ({ name: "items", schema: items(), validate: () => "bad" as never }) });
	const { engine } = faux();
	const agent = createTeacherAgent(undefined, { engine, chatId: "bad-result", pluginContributions: f.host.agentContributions });
	const result = await toolOf(agent, "quiz").execute("call", { items: [], ...QUIZ_ARGS });
	assert.equal(result.isError, undefined);
	assert.match(f.error()!, /validate must return a list of strings/);
});

test("a plugin disabled during the turn does not check the field", async t => {
	const f = fixture(t); f.plugin(); const ctx = await f.context();
	let checks = 0;
	ctx.registerToolFields({ agents: ["teacher"], create: () => ({ name: "items", schema: items(), validate() { checks++; return ["refused"]; } }) });
	const { engine } = faux();
	const agent = createTeacherAgent(undefined, { engine, chatId: "disabled", pluginContributions: f.host.agentContributions });
	const quiz = toolOf(agent, "quiz");
	assert.equal((await quiz.execute("first", { items: [], ...QUIZ_ARGS })).isError, true);
	await f.host.setEnabled("example", false);
	assert.equal((await quiz.execute("second", { items: [], ...QUIZ_ARGS })).isError, undefined);
	assert.equal(checks, 1);
});
