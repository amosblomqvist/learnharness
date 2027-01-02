/**
 * Practice-flow integration test (practice sessions, owner design
 * 2026-10-04) — the full practice loop with zero tokens, mirroring
 * chat-flow.test.ts's harness (handleChatRequest + the faux engine):
 *
 *   learner opens → practice agent poses (problem, terminate) → thinking
 *   arrives as a labeled message → agent concludes + reveals + wraps
 *   → Esc dismissal synthesizes the conclude pair on the next input.
 *
 * The record law under pin: the pose ack PERSISTS (unlike a question's
 * placeholder) and a record ending on it owes no continuation.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import { Type } from "typebox";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import {
	createFauxCore,
	createProvider,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	getCurrentTools,
	type AssistantMessage,
	type FauxResponseFactory,
	type FauxResponseStep,
	type ToolResultMessage,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { PluginBackendContext } from "../src/core/plugins.ts";

// The graph-policy controls use the real ledgers, registered session kinds,
// and settings store. Set their scratch paths before importing the app.
const scratch = fs.mkdtempSync(path.join(tmpdir(), "lh-practice-flow-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
// The BYOK key-presence gate reads env-first (chat-flow.test.ts's idiom).
process.env.OPENROUTER_API_KEY = "test-key-presence-gate";
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { GRAPH_FORMAT_FILE, LEDGER_FILES } = await import("../config.ts");
const { createPracticeAgent } = await import("../src/agent/teacher-agent.ts");
const { piModels } = await import("../src/agent/models.ts");
const { extraction, handleChatRequest } = await import("../src/server/chat-handler.ts");
const { runningTurn, turnFailure } = await import("../src/server/turn-runs.ts");
const { stores: { chatStore, graphStore, settingsStore } } = await import("../src/server/stores.ts");
const { activeProblemOccurrenceOf, activeProblemOf, needsContinuation } = await import("../src/core/native-messages.ts");
const { inputAppends } = await import("../src/core/input-events.ts");
const { CONCLUDE_ACK_TEXT } = await import("../src/core/contracts/chat.ts");
const { CURRENT_SETTINGS_VERSION } = await import("../src/core/settings.ts");
const { projectView } = await import("../src/core/view.ts");

/** A valid problem pose — the slim schema: statement, mode, target,
 *  modelSolution (the commitment, which is also the reveal). */
const POSE = {
	statement: "Prove that every finite group of prime order is cyclic.",
	mode: "recall",
	target: ["group-order"],
	modelSolution: "Let |G| = p. Any x ≠ e generates a subgroup whose order divides p…",
} as const;

/** A valid conclude — no reveal field; the pose's modelSolution is the reveal. */
const CONCLUDE = {
	outcome: "solved",
	verdict: "The subgroup-order argument is credited in full.",
	rung: null,
	missClass: null,
	retest: false,
} as const;

function createPracticeChat(title: string) {
	const chat = chatStore.createChat(title, "practice");
	chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	return chat;
}

function post(chatId: string, input: unknown): Request {
	return new Request("http://test/api/chat", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ chatId, input }),
	});
}

async function drain(res: Response): Promise<string> {
	if (res.status !== 200) {
		assert.fail(`expected 200, got ${res.status}: ${await res.text()}`);
	}
	return res.text();
}

/** CONNECTION DIET B (owner, 2026-10-10): POST acks and closes; the turn's
 *  wire is the reattach stream. Mirrors drain(): 200-ack assert + the fully
 *  drained SSE body via runningTurn + subscribe (subscribe immediately —
 *  faux turns settle in microtask rounds). */
async function drainTurn(req: Request, factory?: Parameters<typeof handleChatRequest>[1]): Promise<string> {
	const cloned = req.clone();
	const ack = await handleChatRequest(req, factory);
	if (ack.status !== 200) {
		assert.fail(`expected 200 ack, got ${ack.status}: ${await ack.text()}`);
	}
	const { chatId } = (await cloned.json()) as { chatId: string };
	const handle = runningTurn(chatId);
	if (!handle) return ""; // the turn settled inside the handler — completion already happened
	return new Response(handle.subscribe()).text();
}

/** The practice agent factory (the handler's kind branch, test-shaped). */
function practiceFactory(chatId: string, engine: PiEngine): Parameters<typeof handleChatRequest>[1] {
	return (opts) => createPracticeAgent({ chatId, chatStore }, { engine, messages: opts.messages });
}

/** Each step records the prompt it received — the transcript the model
 *  saw (the chat-flow capture idiom). */
function scripted(steps: FauxResponseStep[]): { engine: PiEngine; calls: string[] } {
	const calls: string[] = [];
	const faux = createFauxCore({});
	const wrap = (step: FauxResponseStep) =>
		async (context: TranscriptContext): Promise<AssistantMessage> => {
			calls.push(
				context.messages.map((m) => JSON.stringify((m as { content?: unknown }).content)).join("\n"),
			);
			return typeof step === "function"
				? await (step as FauxResponseFactory)(context, undefined, undefined as never, undefined as never)
				: step;
		};
	faux.setResponses(steps.map(wrap));
	return { engine: { model: faux.getModel(), streamFn: faux.streamSimple }, calls };
}

const lastSaw = (calls: string[], needle: string) => calls[calls.length - 1]!.includes(needle);

describe("practice flow (scripted model)", () => {
	it("pose → thinking commit → conclude + reveal; the pose ack persists and owes nothing", async () => {
		const chat = createPracticeChat("Test: practice groups");
		const { engine, calls } = scripted([
			// Turn 1: the agent poses immediately (terminate:true ends the run).
			() => fauxAssistantMessage([fauxToolCall("problem", POSE, { id: "call-p1" })], { stopReason: "toolUse" }),
			// Turn 2 (after the commit): conclude (non-terminating) …
			() => fauxAssistantMessage([fauxToolCall("conclude", CONCLUDE, { id: "call-c1" })], { stopReason: "toolUse" }),
			// … the loop continues: reveal text ends the turn.
			() => fauxAssistantMessage([fauxText("Clean proof. Ready for the next one?")]),
		]);
		const factory = practiceFactory(chat.id, engine);

		// ── Turn 1: the opening text; the agent poses ──
		await drainTurn(post(chat.id, { type: "text", text: "practice group theory" }), factory);
		const afterPose = chatStore.getChat(chat.id)!.messages;
		const ack = afterPose[afterPose.length - 1] as LhMessage & ToolResultMessage;
		assert.equal(ack.role, "toolResult");
		assert.equal(ack.toolName, "problem");
		assert.equal(ack.isError, false);
		assert.equal(needsContinuation(afterPose), false);
		assert.equal(activeProblemOf(afterPose)?.toolCallId, "call-p1");

		// ── Turn 2: the submission arrives as a single-lane thinking message ──
		await drainTurn(post(chat.id, { type: "thinking", problemCallId: "call-p1", text: "|G|=p; ⟨x⟩ has order dividing p" }), factory);
		// The model saw the one label (owner round 2, 2026-10-05): the
		// register is read from the text, not declared by a button.
		assert.ok(lastSaw(calls, "Your thinking:"), "the conclude turn's prompt carries the thinking");
		const afterConclude = chatStore.getChat(chat.id)!.messages;
		const concludeAck = afterConclude.find(
			(m) => (m as ToolResultMessage).role === "toolResult" && (m as ToolResultMessage).toolName === "conclude",
		) as LhMessage & ToolResultMessage;
		assert.ok(concludeAck, "the conclude ack persisted");
		// Owner round 16: the ack carries the turn-ends law (no more tools,
		// the learner's go-ahead paces the next problem).
		assert.ok((concludeAck.content[0] as { text: string }).text.includes("END YOUR TURN"));
		// The turn continued past conclude to the reveal text.
		assert.ok(afterConclude.some((m) => (m as { role?: string }).role === "assistant" && JSON.stringify((m as { content?: unknown }).content).includes("Clean proof.")));
		assert.equal(activeProblemOf(afterConclude), null);
	});

	it("a working-trace submission keeps the problem active", async () => {
		const chat = createPracticeChat("Test: practice nudge");
		const { engine, calls } = scripted([
			() => fauxAssistantMessage([fauxToolCall("problem", POSE, { id: "call-p2" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxText("R0: reread the subgroup constraint.")]),
		]);
		const factory = practiceFactory(chat.id, engine);
		await drainTurn(post(chat.id, { type: "text", text: "go" }), factory);
		await drainTurn(post(chat.id, { type: "thinking", problemCallId: "call-p2", text: "stuck at the second step" }), factory);
		assert.ok(lastSaw(calls, "Your thinking:"), "the turn's prompt carries the thinking");
		// The problem is still active — a trace never concludes.
		assert.equal(activeProblemOf(chatStore.getChat(chat.id)!.messages)?.toolCallId, "call-p2");
	});

	it("Esc dismissal marks silently; the next input rides the synthesized conclude pair", async () => {
		const chat = createPracticeChat("Test: practice dismiss");
		const { engine, calls } = scripted([
			() => fauxAssistantMessage([fauxToolCall("problem", POSE, { id: "call-p3" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxText("Dropped. Something else, then.")]),
		]);
		const factory = practiceFactory(chat.id, engine);
		await drainTurn(post(chat.id, { type: "text", text: "go" }), factory);

		// The silent dismissal route (the same POST the client's Esc takes).
		const dismissRoute = await import("../app/api/chats/[id]/dismiss/route.ts");
		const dismissRes = await dismissRoute.POST(
			new Request(`http://test/api/chats/${chat.id}/dismiss`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ input: { type: "dismiss-problem", problemCallId: "call-p3" } }),
			}),
			{ params: Promise.resolve({ id: chat.id }) },
		);
		assert.equal(dismissRes.status, 200);
		const marked = chatStore.getChat(chat.id)!.messages;
		assert.equal(activeProblemOf(marked), null, "the marker deactivates at Esc time");

		// The next plain input synthesizes the conclude pair ahead of itself.
		await drainTurn(post(chat.id, { type: "text", text: "something easier" }), factory);
		const msgs = chatStore.getChat(chat.id)!.messages;
		const synth = msgs.find(
			(m) => (m as ToolResultMessage).role === "toolResult" && (m as ToolResultMessage).toolName === "conclude",
		) as (LhMessage & ToolResultMessage) | undefined;
		assert.ok(synth, "the synthesized conclude result persisted");
		assert.ok(
			(synth.content[0] as { text: string }).text.includes(CONCLUDE_ACK_TEXT),
			"the pair carries the shared conclude ack text",
		);
		assert.ok(lastSaw(calls, "dismissed"), "the model saw the dismissed outcome");
	});
});

it("a Graph-bound practice uses the native read-only target policy with Graph On and Off", { timeout: 15_000 }, async t => {
	const pluginId = "graph-practice-fixture";
	const kind = `${pluginId}:drill` as const;
	const dist = path.join(process.env.LH_DATA_DIR!, "plugins", pluginId, "dist");
	fs.mkdirSync(dist, { recursive: true });
	fs.writeFileSync(path.join(dist, "manifest.json"), JSON.stringify({ apiVersion: 1, id: pluginId, name: "Graph practice fixture", version: "1.0.0", minAppVersion: "0.4.1", backend: "backend.cjs" }));
	fs.writeFileSync(path.join(dist, "backend.cjs"), "exports.activate = ctx => ctx.handle('context', () => ctx);");
	const { getPluginHost } = await import("../src/server/plugins.ts");
	const { POST: extractGraph } = await import("../app/api/graph/coverage/extract/route.ts");
	const host = await getPluginHost();
	await host.setCommunityEnabled(true);
	await host.setEnabled(pluginId, true);
	const context = await host.call(pluginId, "context") as PluginBackendContext;
	const off = context.registerSessionKind({ id: "drill", label: "Graph drill", shape: "practice", record: "graph", prompts: { practice: "Practice group theory." } });
	const validatedCustomInputs: string[] = [];
	const offProblem = context.registerProblemType({
		id: "drill", label: "Drill", contractVersion: 1,
		problemSchema: Type.Object({ seed: Type.String() }), submissionSchema: Type.String(),
		tool: { toolName: "plugin_drill", description: "Pose a drill." },
		validateProblem({ input }) { validatedCustomInputs.push(JSON.stringify(input)); return undefined; },
	});
	const faux = createFauxCore({});
	const provider = "practice-graph-policy-fixture";
	const model = { ...faux.getModel(), provider, id: "offline" };
	piModels().setProvider(createProvider({ id: provider, models: [model], auth: { apiKey: { name: "offline", resolve: async () => ({ auth: {} }) } }, api: { stream: faux.streamSimple, streamSimple: faux.streamSimple } }));
	const node = { id: "n_practice_group_order", name: "Order of a group", statement: "The order of a finite group equals its size.", aliases: [], provenance: [], createdAt: "2026-01-01" };
	graphStore.appendNode(node);
	const ledgerBytes = () => Object.values(LEDGER_FILES).map(file => fs.existsSync(file) ? fs.readFileSync(file) : null);
	const originalGraph = ledgerBytes();
	const originalFormat = fs.readFileSync(GRAPH_FORMAT_FILE);
	const extractIds: string[] = [];
	// Use the production automatic trigger, but stop at its final pipeline
	// boundary. The Graph On bound twin proves the spy is not vacuous.
	t.mock.method(extraction, "runExtraction", async (chatId: string) => { extractIds.push(chatId); return { nodes: 0 }; });
	t.mock.method(globalThis, "fetch", async () => assert.fail("unexpected network from the Graph policy fixture"));
	const testEnv = process.env.NODE_ENV;
	Reflect.set(process.env, "NODE_ENV", "production");
	try {
		async function twin(enabled: boolean, bound: boolean, target: string, known: boolean, options: { custom?: boolean; unreadable?: boolean } = {}) {
			const toolName = options.custom ? "plugin_drill" : "problem";
			const input = options.custom ? { ...POSE, target: [target, node.id], payload: { seed: "same" } } : { ...POSE, target: [target] };
			const chat = bound
				? chatStore.createChat("Graph-bound practice", kind, { shape: "practice", recordKindId: "graph" })
				: chatStore.createChat("Native practice", "practice");
			chatStore.saveSettings(chat.id, { model: { provider, id: model.id } });
			// Only assistant prose counts toward native graph coverage. Seed enough
			// uncovered material to trigger extraction if the write gate opens.
			chatStore.saveMessages(chat.id, [{ ...fauxAssistantMessage("The order of a finite group is its size. ".repeat(90)), id: "graph-policy-lesson" }]);
			const tools: string[] = [];
			const recovered = "That target is not in this graph; practice can continue.";
			const nextReply = "This is the next practice turn.";
			faux.setResponses([
				ctx => {
					tools.push(...getCurrentTools(ctx.messages).map(tool => tool.name));
					return fauxAssistantMessage([fauxToolCall(toolName, input, { id: "graph-policy-pose" })], { stopReason: "toolUse" });
				},
				...(known ? [] : [fauxAssistantMessage(recovered), fauxAssistantMessage(nextReply)]),
			]);
			await drainTurn(post(chat.id, { type: "text", text: "Review the group-order argument." }));
			assert(tools.includes("problem") && tools.includes("conclude"));
			for (const tool of ["list_sessions", "list_propositions"]) assert.equal(tools.includes(tool), enabled, `${tool} still follows the Graph tool gate`);
			const saved = chatStore.getChat(chat.id)!;
			const result = saved.messages.find(message => message.role === "toolResult" && message.toolName === toolName);
			assert(result?.role === "toolResult");
			const owner = saved.messages.find(message => message.role === "assistant" && message.content.some(part => part.type === "toolCall" && part.id === result.toolCallId));
			assert(owner?.role === "assistant");
			const call = owner.content.find(part => part.type === "toolCall" && part.id === result.toolCallId);
			assert(call?.type === "toolCall");
			assert.equal(JSON.stringify(call.arguments), JSON.stringify(input), "model arguments stay raw in both twins");
			assert.equal(result.isError, !known);
			const occurrence = activeProblemOccurrenceOf(saved.messages);
			if (known) {
				assert(occurrence);
				assert.deepEqual(result.lhPracticeTarget, bound ? { occurrence, recordKindId: "graph", target: [node.id] } : undefined);
			} else {
				assert.equal(occurrence, null);
				assert.equal(result.lhPracticeTarget, undefined);
				const failureText = options.unreadable ? /stamp|resolution failed/ : /not a known proposition/;
				assert.match(JSON.stringify(result.content), failureText);
				const failure = projectView(saved.messages).flatMap(message => message.parts).find(part => part.type === `tool-${toolName}` && part.state === "output-error");
				assert.match(failure?.errorText ?? "", failureText, "unknown or unreadable target is a visible tool refusal");
				assert(JSON.stringify(saved.messages.at(-1)).includes(recovered));
				assert.equal(turnFailure(chat.id), undefined, "the error belongs to the tool, not the turn");
				await drainTurn(post(chat.id, { type: "text", text: "Let's continue." }));
				assert(JSON.stringify(chatStore.getChat(chat.id)!.messages.at(-1)).includes(nextReply), "the session still admits another learner turn");
			}
			if (!enabled && bound) {
				const refused = await extractGraph(new Request("http://test/api/graph/coverage/extract", { method: "POST", body: JSON.stringify({ chatId: chat.id }) }));
				assert.equal(refused.status, 409);
				assert.equal((await refused.json()).code, "record-extraction-disabled");
			}
			await new Promise<void>(resolve => setImmediate(resolve));
			assert.equal(extractIds.includes(chat.id), bound && enabled);
			assert.deepEqual(ledgerBytes(), originalGraph, "a practice target read cannot change graph or coverage bytes");
			const { content, details, isError } = result;
			return JSON.stringify({ toolName, content, details, isError }, (key, value) => key === "problemId" ? undefined : value);
		}
		const graph = (enabled: boolean) => settingsStore.writeSettings({ version: CURRENT_SETTINGS_VERSION, graph: { enabled, extractionChunkTokens: 500 }, agent: { graphTools: { enabled: true } } });
		let enabledOutcome: string | undefined;
		for (const enabled of [true, false]) {
			graph(enabled);
			const native = await twin(enabled, false, node.name, true);
			assert.equal(await twin(enabled, true, node.name, true), native, "bound and native success results are byte-identical apart from host metadata");
			if (enabled) enabledOutcome = native;
			else {
				assert.equal(native, enabledOutcome, "the valid-node result itself does not change when Graph is Off");
				const unknown = "Unknown practice target";
				assert.equal(await twin(false, true, unknown, false), await twin(false, false, unknown, false), "bound and native unknown-target failures are byte-identical");
			}
		}
		await t.test("newer Graph format with Graph Off preserves the native upgrade refusal", async () => {
			graph(false);
			try {
				fs.writeFileSync(GRAPH_FORMAT_FILE, '{"version":9999}');
				const native = await twin(false, false, node.name, false, { unreadable: true });
				assert.match(native, /stamp/);
				assert.deepEqual(JSON.parse(native).details, {});
				assert.equal(await twin(false, true, node.name, false, { unreadable: true }), native);
			} finally { fs.writeFileSync(GRAPH_FORMAT_FILE, originalFormat); }
		});
		await t.test("a custom Graph pose preserves native duplicates and saved field order", async () => {
			for (const enabled of [true, false]) {
				graph(enabled);
				const native = await twin(enabled, false, node.name, true, { custom: true });
				const savedInput = JSON.parse(native).details.pluginProblem.input;
				assert.deepEqual(savedInput.target, [node.id, node.id]);
				assert.equal(await twin(enabled, true, node.name, true, { custom: true }), native);
				assert.deepEqual(validatedCustomInputs.splice(0), [JSON.stringify(savedInput), JSON.stringify(savedInput)], "custom validation sees the same ordinary input as native");
			}
		});
	} finally {
		if (testEnv === undefined) Reflect.deleteProperty(process.env, "NODE_ENV");
		else Reflect.set(process.env, "NODE_ENV", testEnv);
		piModels().deleteProvider(provider);
		offProblem();
		off();
		await host.dispose();
	}
});

describe("the between-problems Next signal follows the session's shape", () => {
	it("is accepted in a practice-shaped plugin kind and refused in a teaching-shaped one", () => {
		const appended = inputAppends({ messages: [], kind: "drills:drill", shape: "practice" }, { type: "next" });
		assert.equal(appended.length, 1);
		assert.throws(() => inputAppends({ messages: [], kind: "drills:lesson", shape: "teaching" }, { type: "next" }), /practice-session affordance/);
		assert.throws(() => inputAppends({ messages: [], kind: "drills:drill" }, { type: "next" }), /practice-session affordance/, "no shape: the native kind mapping decides");
		assert.equal(inputAppends({ messages: [], kind: "practice" }, { type: "next" }).length, 1, "native practice unchanged");
	});
});
