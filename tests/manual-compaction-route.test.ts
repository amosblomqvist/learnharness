import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createFauxCore, createProvider, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-manual-compaction-"));
process.env.LH_DATA_DIR = path.join(root, "data");
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
const fetch = globalThis.fetch;
globalThis.fetch = async () => { throw new Error("Unexpected network in manual compaction tests"); };
after(() => { globalThis.fetch = fetch; fs.rmSync(root, { recursive: true, force: true }); });

const { POST } = await import("../app/api/chats/[id]/compact/route.ts");
const { piModels } = await import("../src/agent/models.ts");
const { activeCompactionOf, newMessageId, newUserMessage, pendingQuestionOf, toLlmMessages } = await import("../src/core/index.ts");
const { subscribe } = await import("../src/core/events.ts");
const { MODELS_NOT_CONFIGURED_CODE } = await import("../src/core/settings.ts");
const { awaitCompaction, compactionInFlight, projectedContextTokens } = await import("../src/server/compaction.ts");
const { claimPreparingTurn } = await import("../src/server/turn-preparation.ts");
const { isTurnRunning } = await import("../src/server/turn-liveness.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { writeSettings } = await import("../src/store/settings.ts");

const faux = createFauxCore({});
const model = { ...faux.getModel(), provider: "offline-manual-compaction", id: "route" };
piModels().setProvider(createProvider({
	id: model.provider,
	models: [model],
	auth: { apiKey: { name: "offline", resolve: async () => ({ auth: {} }) } },
	api: { stream: faux.streamSimple, streamSimple: faux.streamSimple },
}));
const thresholdTokens = 100_000;
writeSettings({ compaction: { thresholdTokens } });

function send(id: string) {
	return POST(new Request(`http://localhost/api/chats/${id}/compact`, { method: "POST" }), { params: Promise.resolve({ id }) });
}

function savedChat(...messages: Parameters<typeof chatStore.saveMessages>[1]) {
	const chat = chatStore.createChat("Offline manual compaction");
	chatStore.saveMessages(chat.id, messages);
	chatStore.saveSettings(chat.id, { model: { provider: model.provider, id: model.id } });
	return chat.id;
}

function history() {
	return [newUserMessage(`EARLIER LESSON ${"a".repeat(32_000)}`), newUserMessage(`RECENT LESSON ${"b".repeat(90_000)}`), newUserMessage("My latest explanation")];
}

test("the route compacts below the automatic trigger using the saved session's model, holds the turn gate and preserves the pending question", { timeout: 10_000 }, async () => {
	const question = { ...fauxAssistantMessage(fauxToolCall("quiz", {
		question: "Which answer?", options: [{ label: "A" }, { label: "B" }], correctAnswer: "A", explanation: "A is right.",
	})), id: newMessageId() };
	const messages = [...history(), question];
	const id = savedChat(...messages);
	assert.ok(projectedContextTokens(messages, 1000) < thresholdTokens);
	assert.ok(pendingQuestionOf(messages));
	const liveStates: Array<{ running: boolean; locked: boolean; turn: boolean }> = [];
	const recordChanges: boolean[] = [];
	const off = subscribe((event) => {
		if (event.type === "compaction-changed" && event.chatId === id) liveStates.push({ running: event.running, locked: compactionInFlight(id), turn: isTurnRunning(id) });
		if (event.type === "record-changed" && event.chatId === id) {
			const record = chatStore.getChat(id)!;
			const marker = activeCompactionOf(record.messages);
			recordChanges.push(!!marker && !!record.turns?.some((turn) => turn.messageId === marker.id));
		}
	});
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	let summaryInput = "";
	faux.setResponses([async (context) => {
		summaryInput = JSON.stringify(context.messages);
		entered.resolve();
		await release.promise;
		return fauxAssistantMessage("Summary of the earlier lesson.");
	}]);
	const first = send(id);
	try {
		await Promise.race([entered.promise, first.then(async (response) => assert.fail(await response.clone().text()))]);
		assert.equal((await send(id)).status, 409);
		assert.equal(compactionInFlight(id), true);
		let turnGatePassed = false;
		const nextTurn = awaitCompaction(id).then(() => { turnGatePassed = true; return claimPreparingTurn(id); });
		await Promise.resolve();
		assert.equal(turnGatePassed, false);
		release.resolve();
		const response = await first;
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), { ok: true, status: "compacted" });
		const nextOwner = await nextTurn;
		assert.ok(nextOwner);
		nextOwner.finish();
		const saved = chatStore.getChat(id)!;
		assert.deepEqual(saved.messages.slice(0, -1), messages);
		assert.deepEqual(pendingQuestionOf(saved.messages), pendingQuestionOf(messages));
		assert.equal(activeCompactionOf(saved.messages)?.details.model, `${model.provider}:${model.id}`);
		const projected = JSON.stringify(toLlmMessages(saved.messages));
		assert.match(projected, /My latest explanation/);
		assert.match(projected, /Which answer/);
		assert.match(summaryInput, /EARLIER LESSON/);
		assert.doesNotMatch(summaryInput, /RECENT LESSON|Which answer/);
		assert.deepEqual(recordChanges, [true]);
		assert.deepEqual(liveStates, [{ running: true, locked: true, turn: false }, { running: false, locked: false, turn: false }]);
		assert.deepEqual(await (await send(id)).json(), { ok: true, status: "insufficient-history" });
	} finally {
		off();
		release.resolve();
		await first;
	}
});

test("a short transcript returns an explicit no-op, without dispatch or a write", async () => {
	const id = savedChat(newUserMessage("Short chat"), newUserMessage("My latest message"));
	const original = chatStore.getChat(id);
	let dispatched = false;
	faux.setResponses([() => { dispatched = true; return fauxAssistantMessage("Should not summarize."); }]);
	const response = await send(id);
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { ok: true, status: "insufficient-history" });
	assert.equal(dispatched, false);
	assert.deepEqual(chatStore.getChat(id), original);
});

test("an empty summary leaves the record intact and releases the gate for retry", async () => {
	const id = savedChat(...history());
	const original = chatStore.getChat(id);
	faux.setResponses([fauxAssistantMessage("")]);
	assert.equal((await send(id)).status, 502);
	assert.equal(compactionInFlight(id), false);
	assert.deepEqual(chatStore.getChat(id), original);
	faux.setResponses([fauxAssistantMessage("Summary on retry.")]);
	assert.deepEqual(await (await send(id)).json(), { ok: true, status: "compacted" });
});

test("unknown and locally owned sessions are refused before model selection", async () => {
	assert.equal((await send("unknown-chat")).status, 404);
	const id = chatStore.createChat("No model configured").id;
	const owner = claimPreparingTurn(id)!;
	try { assert.equal((await send(id)).status, 409); }
	finally { owner.finish(); }
	const noModel = await send(id);
	assert.equal(noModel.status, 503);
	assert.equal((await noModel.json()).code, MODELS_NOT_CONFIGURED_CODE);
});
