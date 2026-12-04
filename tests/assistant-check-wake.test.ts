/**
 * The teaching assistant's note on the wake pipeline (src/server/jobs.ts):
 * an `assistant-check` marker is delivered like a job's result (one idle
 * wake turn carries it), and unlike a probe handoff it is never dropped when
 * a wake is refused: it stays owed and rides the next learner run.
 * Isolated LH_DATA_DIR.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-assistant-wake-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");
after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));

import type { Agent } from "@earendil-works/pi-agent-core";
import type { SteerInput } from "../src/core/input-events.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
const { deliverJobResult, discardChatDeliveries, registerLiveAgent, setTurnRunner, settleSteers, unregisterLiveAgent } = await import("../src/server/jobs.ts");
const { stores } = await import("../src/server/stores.ts");
const { buildAssistantCheckSteer } = await import("../src/core/assistant-check.ts");
const { steerDelivered } = await import("../src/core/contracts.ts");

function waitFor(cond: () => boolean, timeoutMs = 30_000, what = "condition"): Promise<void> {
	return new Promise((resolve, reject) => {
		const started = Date.now();
		const tick = () => {
			if (cond()) return resolve();
			if (Date.now() - started > timeoutMs) return reject(new Error(`timeout waiting for ${what}`));
			setTimeout(tick, 25);
		};
		tick();
	});
}

const chats: string[] = [];
function session(): string {
	const chat = stores.chatStore.createChat("Test: assistant-check wake");
	chats.push(chat.id);
	stores.chatStore.saveMessages(chat.id, [
		{ id: "u1", role: "user", content: "画电路", timestamp: 1 } as never,
		{ id: "a1", role: "assistant", content: [{ type: "text", text: "```tikz\n\\draw;\n```" }], api: "faux", provider: "faux", model: "faux",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, stopReason: "stop", timestamp: 2 } as never,
	]);
	return chat.id;
}

afterEach(() => {
	for (const chatId of chats.splice(0)) { discardChatDeliveries(chatId); unregisterLiveAgent(chatId); stores.chatStore.deleteChat(chatId); }
	setTurnRunner(async () => 200);
});

describe("an assistant-check note on the wake pipeline", () => {
	it("is delivered to an idle session as the input of one wake turn", async () => {
		const chatId = session();
		const note = buildAssistantCheckSteer(chatId, "ac_wake_1", "Teaching assistant check: fix the figure.");
		let seen: { chatId: string; steers: LhMessage[] } | undefined;
		setTurnRunner(async (cid, input) => {
			seen = { chatId: cid, steers: (input as SteerInput).steers };
			// The handler write-ahead persists the wake's appends before it answers.
			stores.chatStore.saveMessages(cid, [...stores.chatStore.getChat(cid)!.messages, ...(input as SteerInput).steers]);
			return 200;
		});
		await deliverJobResult(note);
		assert.equal(seen!.chatId, chatId, "the chat is read from the note's own details: it has no job");
		assert.deepEqual(seen!.steers.map((steer) => steer.id), [note.id]);
		assert.equal(steerDelivered(stores.chatStore.getChat(chatId)!.messages, note.id), true);
	});

	it("is not dropped when the wake is refused: it stays owed and rides the learner's next run", async () => {
		const chatId = session();
		const note = buildAssistantCheckSteer(chatId, "ac_wake_2", "Teaching assistant check: fix the figure.");
		let wakes = 0;
		setTurnRunner(async () => { wakes++; return 503; }); // no model configured for the conversation
		let delivered = false, rejected = false;
		const logged = console.error;
		console.error = () => undefined;
		try {
			void deliverJobResult(note).then(() => { delivered = true; }, () => { rejected = true; });
			await waitFor(() => wakes === 1, 8000, "the refused wake");
			await new Promise((resolve) => setTimeout(resolve, 100));
		} finally { console.error = logged; }
		assert.equal(rejected, false, "a refusal does not discard the note");
		assert.equal(delivered, false);
		assert.equal(wakes, 1, "and no retry loop spins against the refusal");

		// The learner's next run: the parked note is handed to its agent.
		const steered: LhMessage[] = [];
		const agent = { state: { model: { provider: "openrouter" }, messages: [] }, steer: (message: LhMessage) => { steered.push(message); } } as never as Agent;
		registerLiveAgent(chatId, agent);
		assert.deepEqual(steered.map((message) => message.id), [note.id]);
		// The run persisted it: settlement resolves the delivery.
		unregisterLiveAgent(chatId);
		settleSteers(chatId, [note], false, agent);
		await waitFor(() => delivered, 2000, "delivery acknowledged at settlement");
	});
});
