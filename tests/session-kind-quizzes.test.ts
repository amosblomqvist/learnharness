import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { LhMessage, PluginBackendContext } from "../src/core/index.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-session-kind-quizzes-"));
process.env.LH_DATA_DIR = path.join(root, "data");
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
const fetchBefore = globalThis.fetch;
globalThis.fetch = async () => { throw Error("No network in selected quiz tests"); };
const owner = "quiz-owner", outsider = "quiz-outsider", kindId = `${owner}:lesson` as const;
for (const id of [owner, outsider]) {
	const dir = path.join(root, "data", "plugins", id, "dist");
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ apiVersion: 1, id, name: id, version: "1.0.0", minAppVersion: "0.4.1", backend: "backend.cjs", main: "main.js" }));
	fs.writeFileSync(path.join(dir, "backend.cjs"), 'exports.activate = ctx => ctx.handle("context", () => ctx);');
	fs.writeFileSync(path.join(dir, "main.js"), "export function activate() {}");
}
const { getPluginHost } = await import("../src/server/plugins.ts");
const { POST } = await import("../app/api/chats/route.ts");
const { stores } = await import("../src/server/stores.ts");
const { classifyChatSessionKind, sessionKindStillCurrent } = await import("../src/server/session-kinds.ts");
const { createProberAgent, createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { runPiTurn } = await import("../src/server/pi/ui-stream.ts");
const { newUserMessage, pendingPluginQuestionOf } = await import("../src/core/native-messages.ts");
const { preparePluginQuestionSubmission, preparePluginQuestionDismissal, pluginQuestionAvailabilityOf, pluginQuestionCompatibilityAppends } = await import("../src/server/plugin-questions.ts");
const { createPluginQuestionParameters, pluginQuestionNeedsReveal, readPluginQuestionAnswer, readPluginQuestionSnapshot, validatePluginQuestionInput } = await import("../src/core/plugin-questions.ts");
const { sideChatLessonDocument } = await import("../src/core/side-chat.ts");
const { sessionMarkdown } = await import("../src/core/session-markdown.ts");
const { projectView } = await import("../src/core/view.ts");
const host = await getPluginHost();
await host.setCommunityEnabled(true);
for (const id of [owner, outsider]) await host.setEnabled(id, true);
const ctx = await host.call(owner, "context") as PluginBackendContext;
const other = await host.call(outsider, "context") as PluginBackendContext;
after(async () => { await host.dispose(); globalThis.fetch = fetchBefore; fs.rmSync(root, { recursive: true, force: true }); });

const prompts = { prober: "Selected prober", teacher: "Selected teacher" };
const spec = (toolName: string) => ({ toolName, description: `Pose ${toolName}` });
const definition = (id: string) => ({ id, label: id, contractVersion: 1, showThinking: false,
	questionSchema: Type.Object({ privateReference: Type.String() }), answerSchema: Type.String() });
const post = (kind = kindId) => POST(new Request("http://fixture/api/chats", { method: "POST", body: JSON.stringify({ kind }) }));
const names = (agent: ReturnType<typeof createTeacherAgent>) => agent.state.tools.map(tool => tool.name);
const question = { question: "Held stem is public only at reveal", payload: { privateReference: "PRIVATE-REFERENCE" } };

function selectedAgentOptions(chatId: string) {
	const chat = stores.chatStore.getChat(chatId)!;
	const kind = classifyChatSessionKind(chat, host);
	assert.equal(kind.status, "plugin");
	const faux = createFauxCore({});
	return { kind, faux, opts: { chatId, messages: [newUserMessage("Start")], engine: { model: faux.getModel(), streamFn: faux.streamSimple },
		pluginContributions: host.agentContributions, sessionKind: { id: kind.id, tools: kind.definition.tools, prompts: kind.definition.prompts,
			...(kind.binding.lifecycle === "selected" ? { selected: kind.definition } : {}) } } };
}
async function settle(agent: ReturnType<typeof createTeacherAgent>) {
	let messages: LhMessage[] = [];
	const run = runPiTurn({ agent, usedToolCallIds: new Set(["pose"]), onFinish(saved) { messages = saved as LhMessage[]; } });
	await new Response(run.subscribe()).text();
	return messages;
}
const createTeacher = (opts: ReturnType<typeof selectedAgentOptions>["opts"]) => createTeacherAgent({
	chatId: opts.chatId, chatStore: stores.chatStore, jobStore: stores.jobStore, spawn() {},
}, opts);

// Register the kind first: registration order is not authority for selection.
test("creation binds v3 only with a runnable owner-selected variant; legacy files keep additive enrollment", async () => {
	const local = ctx.registerSessionKind({ id: "lesson", label: "Lesson", prompts });
	const legacy = await post();
	assert.equal(legacy.status, 200);
	const legacyId = (await legacy.json()).id as string;
	const old = stores.chatStore.getChat(legacyId)!;
	local();
	const off = ctx.registerSessionKind({ id: "lesson", label: "Lesson", prompts, quizTypes: ["selected", "selected", "owner_additive", "foreign_only", "reserved"] });
	const offAdditive = ctx.registerQuestionType({ ...definition("owner_additive"), probe: spec("owner_additive") });
	const offForeign = other.registerQuestionType({ ...definition("selected"), availability: "selected", probe: spec("foreign_same_id") });
	const offForeignOnly = other.registerQuestionType({ ...definition("foreign_only"), availability: "selected", probe: spec("foreign_only") });
	const offFiltered = other.registerQuestionType({ ...definition("filtered"), probe: spec("foreign_filtered"), sessionKinds: [kindId] });
	const offGlobal = other.registerQuestionType({ ...definition("global"), probe: spec("foreign_global") });
	const offInstruction = other.registerInstructions({ agents: ["prober"], sessionKinds: [kindId], text: "OUTSIDER INSTRUCTION" });
	const offTool = other.registerTools({ agents: ["prober"], sessionKinds: [kindId], create: () => [{ ...spec("foreign_ordinary"), name: "foreign_ordinary", label: "Ordinary", parameters: Type.Object({}), execute: async () => ({ content: [], details: null }) }] });
	try {
		assert.equal((await post()).status, 400, "neither native nor additive tools or another owner's selected id can stand in for the selected type");
		const reserved = ctx.registerQuestionType({ ...definition("reserved"), availability: "selected", probe: spec("probe") });
		try { assert.equal((await post()).status, 400, "a reserved name is not runnable"); } finally { reserved(); }
		const offSelected = ctx.registerQuestionType({ ...definition("selected"), availability: "selected", probe: spec("own_probe"), teach: spec("own_teach") });
		try {
			const created = await post();
			assert.equal(created.status, 200);
			const id = (await created.json()).id as string;
			const saved = stores.chatStore.getChat(id)!;
			assert.equal(saved.version, 3);
			assert.deepEqual(saved.sessionKindBinding, { shape: "teaching", lifecycle: "selected" });
			assert.deepEqual(stores.chatStore.getChat(legacyId), old, "legacy file was not rewritten");
			const selected = selectedAgentOptions(id);
			const prober = createProberAgent({ chatId: id } as never, { ...selected.opts, toolToggles: { research: false } });
			assert.ok(names(prober).includes("probe") && names(prober).includes("ask_user_question"));
			assert.ok(names(prober).includes("own_probe") && names(prober).includes("foreign_ordinary"));
			assert.ok(!names(prober).includes("research"), "an explicit user off still wins");
			selected.faux.setResponses([fauxAssistantMessage([fauxToolCall("own_probe", question, { id: "pose" })], { stopReason: "toolUse" })]);
			const probe = pendingPluginQuestionOf(await settle(prober))!;
			assert.equal(probe.protocolVersion, 3);
			assert.equal(probe.requiresGrading, undefined);
			assert.equal(probe.teachPresentation, undefined);
			assert.deepEqual(probe.input, question);
			assert.match(prober.state.systemPrompt, /OUTSIDER INSTRUCTION/);
			for (const blocked of ["foreign_filtered", "foreign_global", "foreign_same_id", "foreign_only", "owner_additive", "own_teach"]) assert.ok(!names(prober).includes(blocked), blocked);
			const teacher = createTeacher(selected.opts);
			for (const name of ["own_teach", "quiz", "ask_user_question", "plan_init"]) assert.ok(names(teacher).includes(name), name);
			assert.ok(!names(teacher).includes("own_probe"));
			const legacyTools = names(createProberAgent({ chatId: legacyId } as never, selectedAgentOptions(legacyId).opts));
			for (const name of ["owner_additive", "foreign_filtered", "foreign_global", "foreign_ordinary"]) assert.ok(legacyTools.includes(name), name);
			assert.ok(!legacyTools.includes("own_probe"));
			const native = host.agentContributions({ chatId: "native", agent: "prober", sessionKindId: "teach" }, []);
			assert.deepEqual(native.questionTypes?.map(item => item.definition.id).sort(), ["global", "owner_additive"]);
			assert.equal(sessionKindStillCurrent(selected.kind, saved, { ...saved, sessionKindBinding: { shape: "teaching" } }), false);
			off();
			const replacement = ctx.registerSessionKind({ id: "lesson", label: "Lesson", prompts });
			try {
				assert.equal(classifyChatSessionKind(saved, host).status, "unavailable", "a selected chat cannot switch back to additive enrollment");
				assert.equal(classifyChatSessionKind(old, host).status, "plugin");
			} finally { replacement(); }
		} finally { offSelected(); }
	} finally { for (const dispose of [off, offAdditive, offForeign, offForeignOnly, offFiltered, offGlobal, offInstruction, offTool]) dispose(); }
});

test("selected teacher pose validates its live node, freezes reveal, and uses the exact saved contract", async () => {
	const offKind = ctx.registerSessionKind({ id: "lesson", label: "Lesson", prompts, quizTypes: ["reveal"], tools: { teacher: { ask_user_question: false } } });
	let gradeInput: unknown;
	const addQuiz = (teachPresentation: "open" | "reveal") => ctx.registerQuestionType({ ...definition("reveal"), availability: "selected", teachPresentation, teach: spec("own_reveal"), async gradeAnswer({ input }) { gradeInput = input; return { passed: true }; } });
	const offQuiz = addQuiz("reveal");
	try {
		const res = await post();
		assert.equal(res.status, 200);
		const id = (await res.json()).id as string;
		stores.chatStore.saveTree(id, { version: 1, nodes: [{ id: "n", title: "A node" }], edges: [] });
		const { faux, opts } = selectedAgentOptions(id);
		const agent = createTeacher(opts);
		assert.ok(!names(agent).includes("ask_user_question"));
		const current = host.resolveQuestionType(owner, "reveal", 1);
		assert.equal(current.status, "available");
		const schema = createPluginQuestionParameters(current.definition, "teach") as unknown as { properties: Record<string, unknown> };
		assert.deepEqual(Object.keys(schema.properties).sort(), ["nodeId", "payload", "question"]);
		assert.equal(validatePluginQuestionInput(current.definition, { chatId: id, variant: "teach", input: { ...question, nodeId: "n", type: "check" } }).ok, false);
		faux.setResponses([fauxAssistantMessage([fauxToolCall("own_reveal", { ...question, nodeId: "missing" }, { id: "bad" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("own_reveal", { ...question, nodeId: "n" }, { id: "pose" })], { stopReason: "toolUse" })]);
		const messages = await settle(agent);
		assert.ok(messages.some(message => message.role === "toolResult" && message.toolCallId === "bad" && message.isError));
		const saved = pendingPluginQuestionOf(messages)!;
		assert.equal(saved.protocolVersion, 3);
		assert.equal(saved.occurrence.toolCallId, "pose~2");
		assert.equal(saved.teachPresentation, "reveal");
		assert.ok(saved.requiresGrading && pluginQuestionNeedsReveal(saved));
		assert.deepEqual(saved.input, { ...question, nodeId: "n" });
		assert.equal(readPluginQuestionSnapshot({ ...saved, teachPresentation: undefined }), null);
		const part = projectView(messages).flatMap(message => message.parts).find(part => part.toolCallId === saved.occurrence.toolCallId)!;
		assert.equal(part.input, undefined, "no generic trace can render the private tool input");
		assert.doesNotMatch(sideChatLessonDocument(messages), /Held stem|PRIVATE-REFERENCE/);
		assert.doesNotMatch(sessionMarkdown(messages), /PRIVATE-REFERENCE/);
		const input = { type: "plugin-question-answer" as const, questionId: saved.questionId, occurrence: saved.occurrence, answer: "Learner", readingThinking: "My notes" };
		const record = { id, messages };
		offQuiz();
		const wrong = ctx.registerQuestionType({ ...definition("reveal"), teach: spec("own_reveal"), gradeAnswer() { assert.fail("wrong mode cannot receive a selected pose"); } });
		try {
			assert.equal(pluginQuestionAvailabilityOf(record, host.resolveQuestionType)?.status, "unavailable");
			assert.throws(() => preparePluginQuestionSubmission(record, input, host.resolveQuestionType), /unavailable/);
			const dismissed = preparePluginQuestionDismissal(record, { type: "dismiss-plugin-question", questionId: saved.questionId, occurrence: saved.occurrence });
			assert.doesNotMatch(sideChatLessonDocument([...messages, ...dismissed]), /Held stem|PRIVATE-REFERENCE/);
		} finally { wrong(); }
		const replaceIncompatible = (selected: boolean) => {
			const next = { ...definition("reveal"), contractVersion: 2, incompatibleContractVersions: [1], teach: spec("own_reveal") };
			return selected ? ctx.registerQuestionType({ ...next, availability: "selected" }) : ctx.registerQuestionType(next);
		};
		for (const selected of [false, true]) {
			const unregister = replaceIncompatible(selected);
			try { assert.equal(pluginQuestionCompatibilityAppends(record, host.resolveQuestionType).length, selected ? 1 : 0); }
			finally { unregister(); }
		}
		const update = addQuiz("open");
		try {
			const prepared = preparePluginQuestionSubmission(record, input, host.resolveQuestionType);
			const grading = await prepared.grade!(new AbortController().signal);
			const [result] = prepared.finish(record, grading);
			assert.deepEqual(gradeInput, saved.input);
			assert(result?.role === "toolResult");
			assert.equal(readPluginQuestionAnswer(result.details, saved)?.readingThinking, "My notes");
			const side = sideChatLessonDocument([...messages, result]);
			assert.match(side, /Held stem/); assert.doesNotMatch(side, /PRIVATE-REFERENCE/);
		} finally { update(); }
	} finally { offQuiz(); offKind(); }
});
