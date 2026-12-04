import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Agent, type AgentMessage } from "@earendil-works/pi-agent-core";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { piModels } from "../src/agent/models.ts";
import { hasProbeDone, toLlmMessages } from "../src/core/native-messages.ts";
import { buildSubagentSteer, type SteerMessage } from "../src/core/contracts.ts";
import { NATIVE_SUBSCRIPTIONS } from "../src/core/contracts/subscriptions.ts";
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-subscription-background-"));
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
const { stores } = await import("../src/server/stores.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
const {
	deliverJobResult,
	discardChatDeliveries,
	registerLiveAgent,
	unregisterLiveAgent,
	setTurnRunner,
	settleSteers,
	steerLiveChat,
	automaticFollowUpAllowed,
} = await import("../src/server/jobs.ts");
const { persistTurn } = await import("../src/server/turn-service.ts");
const { createProberAgent } = await import("../src/agent/teacher-agent.ts");
const originalSend = Object.getOwnPropertyDescriptor(process, "send"),
	originalConnected = Object.getOwnPropertyDescriptor(process, "connected");
const marker = process.env.LH_DESKTOP_SERVER,
	secret = process.env.LH_DESKTOP_API_SECRET;
let revision = 0;
function connection(providerId: string, background: boolean) {
	revision++;
	(process.emit as (event: string, value: unknown) => boolean)("message", {
		channel: "lh:subscriptions",
		op: "changed",
		snapshot: {
			statuses: NATIVE_SUBSCRIPTIONS.map((p) => ({
				providerId: p.providerId,
				available: true,
				connected: true,
				pending: false,
				allowBackgroundUse: p.providerId === providerId ? background : true,
				connectionId: `fixture-${p.providerId}`,
				epoch: 1,
				authorityRevision: 1,
				revision,
			})),
			models: Object.fromEntries(NATIVE_SUBSCRIPTIONS.map((p) => [p.providerId, piModels().getModels(p.providerId)])),
		},
	});
}
before(() => {
	process.env.LH_DESKTOP_SERVER = "1";
	process.env.LH_DESKTOP_API_SECRET = "d".repeat(64);
	Object.defineProperty(process, "connected", { configurable: true, value: true });
	Object.defineProperty(process, "send", {
		configurable: true,
		value: (_message: unknown, callback?: (error: Error) => void) => {
			callback?.(new Error("unexpected fixture request"));
			return false;
		},
	});
});
after(() => {
	fs.rmSync(directory, { recursive: true, force: true });
	if (originalSend) Object.defineProperty(process, "send", originalSend);
	else delete process.send;
	if (originalConnected) Object.defineProperty(process, "connected", originalConnected);
	else delete (process as { connected?: boolean }).connected;
	if (marker === undefined) delete process.env.LH_DESKTOP_SERVER;
	else process.env.LH_DESKTOP_SERVER = marker;
	if (secret === undefined) delete process.env.LH_DESKTOP_API_SECRET;
	else process.env.LH_DESKTOP_API_SECRET = secret;
});
for (const p of NATIVE_SUBSCRIPTIONS)
	for (const revokeAfterQueue of [false, true])
		test(
			`${p.providerId}: foreground survives and automatic queue retains ownership with background ${revokeAfterQueue ? "revoked" : "off"}`,
			{ timeout: 5000 },
			async () => {
				connection(p.providerId, revokeAfterQueue);
				const chat = stores.chatStore.createChat("Fixture mixed queue");
				const model = { ...piModels().getModels(p.providerId)[0]!, provider: p.logicalId };
				stores.chatStore.saveSettings(chat.id, { model: { provider: p.logicalId, id: model.id } });
				const job = stores.jobStore.createJob({ kind: "research", chatId: chat.id, toolCallId: "fixture-job-call" });
				const result = { brief: "Fixture helper result", sources: [] };
				stores.jobStore.updateJob(job.id, { status: "done", result, delivery: { kind: "result", status: "pending" } });
				const steer = buildSubagentSteer(job, result);
				const contexts: string[] = [];
				const agent = new Agent({
					initialState: {
						model,
						messages: [{ id: "fixture-initial", role: "user", content: "Initial learner input", timestamp: 1 } as AgentMessage],
					},
					convertToLlm: toLlmMessages,
					streamFn: () => {
						contexts.push(JSON.stringify(agent.state.messages));
						const stream = new AssistantMessageEventStream();
						const output = {
							role: "assistant" as const,
							provider: p.logicalId,
							api: model.api,
							model: model.id,
							content: [{ type: "text" as const, text: "Foreground response" }],
							stopReason: "stop" as const,
							timestamp: 2,
							usage: {
								input: 2,
								output: 1,
								cacheRead: 0,
								cacheWrite: 0,
								totalTokens: 3,
								cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
							},
						};
						stream.push({ type: "start", partial: output });
						stream.push({ type: "done", reason: "stop", message: output });
						stream.end();
						return stream;
					},
				});
				let wakes = 0;
				setTurnRunner(async (chatId, input) => {
					wakes++;
					if (input.type === "steers")
						stores.chatStore.saveMessages(chatId, [...stores.chatStore.getChat(chatId)!.messages, ...input.steers]);
					return 200;
				});
				assert(beginTurn(chat.id));
				registerLiveAgent(chat.id, agent);
				const delivered = deliverJobResult(steer);
				assert(
					steerLiveChat(chat.id, { id: "fixture-live-learner", role: "user", content: "Continue my learning", timestamp: 3 } as never),
				);
				if (revokeAfterQueue) connection(p.providerId, false);
				assert(!automaticFollowUpAllowed(chat.id, agent));
				await agent.continue();
				assert.equal(contexts.length, 1);
				assert(contexts[0]!.includes("Continue my learning"));
				assert(!contexts[0]!.includes(steer.id));
				const persisted = persistTurn(stores.chatStore, chat.id, 0, agent.state.messages, false);
				unregisterLiveAgent(chat.id);
				endTurn(chat.id);
				settleSteers(chat.id, persisted);
				await new Promise((resolve) => setImmediate(resolve));
				assert.equal(wakes, 0);
				assert.equal(stores.jobStore.getJob(job.id)!.status, "done");
				assert.equal(stores.jobStore.getJob(job.id)!.delivery?.status, "pending");
				connection(p.providerId, true);
				await delivered;
				assert.equal(wakes, 1);
				assert.equal(stores.jobStore.getJob(job.id)!.status, "done");
			},
		);

test("a concluded probe keeps its handoff queued while subscription automatic follow-up is off", { timeout: 10_000 }, async () => {
	const p = NATIVE_SUBSCRIPTIONS[0]!;
	connection(p.providerId, false);
	const chat = stores.chatStore.createChat("Probe handoff with background off");
	const modelId = piModels().getModels(p.providerId)[0]!.id;
	stores.chatStore.saveSettings(chat.id, { model: { provider: p.logicalId, id: modelId } });
	const faux = createFauxCore({ provider: p.logicalId, models: [{ id: modelId }] });
	faux.setResponses([
		fauxAssistantMessage(
			[
				fauxToolCall(
					"probe_done",
					{
						assessment: { strands: [{ strand: "Tangent slopes", assessment: "Secants understood; limits untested." }] },
					},
					{ id: "probe-done" },
				),
			],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage("Unwanted closing response."),
	]);
	const queued: SteerMessage[] = [];
	let delivered = false;
	let delivery: Promise<void> | undefined;
	const prober = createProberAgent(
		{
			chatId: chat.id,
			chatStore: stores.chatStore,
			jobStore: stores.jobStore,
			spawn: () => assert.fail("unexpected background job"),
			deliver: (steer) => {
				queued.push(steer);
				delivery = deliverJobResult(steer).then(() => {
					delivered = true;
				});
			},
		},
		{ engine: { model: faux.getModel(), streamFn: faux.streamSimple } },
	);
	let wakes = 0;
	setTurnRunner(async (chatId, input) => {
		assert.equal(chatId, chat.id);
		assert.equal(input.type, "steers");
		assert.deepEqual(input.steers, queued);
		wakes++;
		stores.chatStore.saveMessages(chatId, [...stores.chatStore.getChat(chatId)!.messages, ...input.steers]);
		return 200;
	});
	assert.ok(beginTurn(chat.id));
	registerLiveAgent(chat.id, prober);
	try {
		assert.equal(automaticFollowUpAllowed(chat.id, prober), false);
		await prober.prompt("I understand secants now.");
		assert.equal(faux.state.callCount, 1);
		assert.equal(queued.length, 1);
		assert.equal(queued[0]!.customType, "probe-handoff");
		const persisted = persistTurn(stores.chatStore, chat.id, 0, prober.state.messages, false);
		assert.ok(hasProbeDone(persisted));
		unregisterLiveAgent(chat.id);
		endTurn(chat.id);
		settleSteers(chat.id, persisted);
		assert.equal(automaticFollowUpAllowed(chat.id), false);
		await delay(1600);
		assert.equal(wakes, 0);
		assert.equal(delivered, false);
		assert.ok(!stores.chatStore.getChat(chat.id)!.messages.some((m) => m.id === queued[0]!.id));

		connection(p.providerId, true);
		assert.ok(delivery);
		await delivery;
		assert.equal(wakes, 1, "the same handoff fires when consent returns");
		assert.equal(stores.chatStore.getChat(chat.id)!.messages.filter((m) => m.id === queued[0]!.id).length, 1);
	} finally {
		unregisterLiveAgent(chat.id);
		endTurn(chat.id);
		discardChatDeliveries(chat.id);
	}
});
