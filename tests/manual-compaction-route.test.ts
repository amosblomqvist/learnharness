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

test("manual compaction refuses plugin-owned sessions before consulting a provider or writing the transcript", async () => {
	for (const shape of ["teaching", "practice", "free"] as const) {
		const chat = chatStore.createChat("Plugin session", "fixture:session", { shape });
		chatStore.saveMessages(chat.id, history());
		const before = chatStore.getChat(chat.id);
		const response = await send(chat.id);
		assert.equal(response.status, 409);
		assert.match((await response.json()).error, /built-in sessions only/);
		assert.deepEqual(chatStore.getChat(chat.id), before);
		assert.equal(compactionInFlight(chat.id), false);
	}
});

test("disabled native discovery, open native poses and a foreign selected model preserve native authority", async () => {
	const native = savedChat(...history());
	chatStore.saveSettings(native, { model: { provider: "antigravity", id: "fixture-native" } });
	const posed = { ...fauxAssistantMessage(fauxToolCall("quiz", {
		question: "Which answer?", options: [{ label: "A" }, { label: "B" }], correctAnswer: "A", explanation: "A is right.",
	})), provider: "antigravity", id: newMessageId() };
	const pending = savedChat(...history(), posed);
	chatStore.saveSettings(pending, { model: { provider: "antigravity", id: "fixture-native" } });
	chatStore.saveAntigravityResume(pending, { sessionId: "pending-native", messageCount: 4, fingerprint: "a".repeat(64) });
	const cold = savedChat(...history());
	chatStore.saveAntigravityResume(cold, { sessionId: "native-cold", messageCount: 3, fingerprint: "a".repeat(64) });
	const coldWithoutRef = savedChat(...history(), { ...fauxAssistantMessage("Native response"), provider: "antigravity", id: newMessageId() });
	for (const [id, status, reason] of [[native, 503, null], [pending, 409, /Answer or dismiss/], [cold, 409, /Switch back/], [coldWithoutRef, 409, /Switch back/]] as const) {
		const original = chatStore.getChat(id);
		const response = await send(id);
		assert.equal(response.status, status);
		if (reason) assert.match((await response.json()).error, reason);
		assert.deepEqual(chatStore.getChat(id), original);
	}
});

test("practice compaction keeps the active exercise's original call and result", async () => {
	const posed = { ...fauxAssistantMessage([fauxToolCall("problem", { statement: "Current exercise", mode: "recall", modelSolution: "A private solution." }, { id: "p" })], { stopReason: "toolUse" }), id: newMessageId() };
	const acknowledged = {
		id: newMessageId(), role: "toolResult" as const, toolName: "problem", toolCallId: "p",
		content: [{ type: "text" as const, text: "Problem posed." }], isError: false, timestamp: 100,
	};
	const chat = chatStore.createChat("Offline practice", "practice");
	const messages = [...history(), posed, acknowledged];
	chatStore.saveMessages(chat.id, messages);
	chatStore.saveSettings(chat.id, { model: { provider: model.provider, id: model.id } });
	const { activeProblemOccurrenceOf } = await import("../src/core/index.ts");
	assert.ok(activeProblemOccurrenceOf(messages));
	faux.setResponses([async (context) => {
		const serialized = JSON.stringify(context.messages);
		assert.doesNotMatch(serialized, /A private solution|Current exercise/);
		return fauxAssistantMessage("Earlier practice context.");
	}]);
	const response = await send(chat.id);
	assert.deepEqual(await response.json(), { ok: true, status: "compacted" });
	const saved = chatStore.getChat(chat.id)!;
	assert.deepEqual(saved.messages.slice(0, -1), messages);
	assert.deepEqual(activeProblemOccurrenceOf(saved.messages), activeProblemOccurrenceOf(messages));
	assert.match(JSON.stringify(toLlmMessages(saved.messages)), /Current exercise/);
});

test("a model switch makes more room for the selected window, without borrowing earlier usage", async () => {
	const narrow = { ...model, id: "narrow", contextWindow: 36_384, maxTokens: 2_048 };
	piModels().setProvider(createProvider({
		id: model.provider, models: [model, narrow],
		auth: { apiKey: { name: "offline", resolve: async () => ({ auth: {} }) } },
		api: { stream: faux.streamSimple, streamSimple: faux.streamSimple },
	}));
	const messages = history();
	const id = savedChat(...messages);
	chatStore.saveSettings(id, { model: { provider: narrow.provider, id: narrow.id } });
	faux.setResponses([fauxAssistantMessage("Selected-model summary.")]);
	const response = await send(id);
	assert.deepEqual(await response.json(), { ok: true, status: "compacted" });
	const saved = chatStore.getChat(id)!;
	assert.equal(activeCompactionOf(saved.messages)?.details.model, `${narrow.provider}:${narrow.id}`);
	assert.equal(activeCompactionOf(saved.messages)?.details.firstKeptMessageId, messages.at(-1)?.id);
	assert.match(JSON.stringify(toLlmMessages(saved.messages)), /My latest explanation/);
	assert.doesNotMatch(JSON.stringify(toLlmMessages(saved.messages)), /RECENT LESSON/);
});

test("an edit of the same message ID during the summary cannot publish the stale checkpoint", async () => {
	const messages = history();
	const id = savedChat(...messages);
	const replacement = [...messages];
	replacement[0] = { ...replacement[0]!, content: "Corrected older record" };
	faux.setResponses([() => {
		chatStore.saveMessages(id, replacement);
		return fauxAssistantMessage("Stale summary.");
	}]);
	const response = await send(id);
	assert.equal(response.status, 409);
	assert.deepEqual(chatStore.getChat(id)?.messages, replacement);
	assert.deepEqual(chatStore.getChat(id)?.turns ?? [], []);
	assert.equal(compactionInFlight(id), false);
});

test("a failed atomic write publishes neither marker nor summarizer usage", async () => {
	const id = savedChat(...history());
	const original = chatStore.getChat(id);
	const rename = fs.renameSync;
	faux.setResponses([fauxAssistantMessage("Not persisted.")]);
	try {
		fs.renameSync = (from, to) => {
			if (String(to).endsWith(`${id}.json`)) throw Object.assign(new Error("Fixture write failure"), { code: "EBUSY" });
			return rename(from, to);
		};
		assert.equal((await send(id)).status, 502);
		assert.deepEqual(chatStore.getChat(id), original);
	} finally {
		fs.renameSync = rename;
	}
	assert.equal(compactionInFlight(id), false);
});

test("native side references are kept (including one saved during compaction)", async () => {
	for (const before of [true, false]) {
		const messages = history();
		const id = savedChat(...messages);
		const thread = {
			id: "saved-side", open: true, createdAt: new Date().toISOString(),
			anchor: { messageId: messages[0]!.id, partId: "t0", blockIndex: 0, blockText: "Earlier lesson" },
			messages: [{ id: "q", role: "user" as const, text: "Side question", at: new Date().toISOString() }],
		};
		const reference = { sessionId: "side-resume", messageCount: 1, fingerprint: "a".repeat(64) };
		chatStore.updateSideChats(id, () => [thread]);
		const saveSide = () => chatStore.saveSideAntigravityResume(id, thread, undefined, reference);
		if (before) saveSide();
		let dispatched = false;
		faux.setResponses([() => {
			dispatched = true;
			saveSide();
			return fauxAssistantMessage("Must not retire native side authority.");
		}]);
		assert.equal((await send(id)).status, 409);
		assert.equal(dispatched, !before);
		assert.deepEqual(chatStore.getSideAntigravityResume(id, thread.id), reference);
		assert.deepEqual(chatStore.getChat(id)?.messages, messages);
		assert.deepEqual(chatStore.getChat(id)?.turns ?? [], []);
	}
});

test("oversized or non-text output cannot publish a marker or trigger a second request", async () => {
	for (const toolOutput of [false, true]) {
		const id = savedChat(...history());
		const original = chatStore.getChat(id);
		let calls = 0;
		faux.setResponses([() => {
			calls++;
			return toolOutput
				? fauxAssistantMessage([fauxToolCall("irrelevant", {})], { stopReason: "toolUse" })
				: fauxAssistantMessage("Too large. ".repeat(20_000));
		}, () => { calls++; return fauxAssistantMessage("No second request."); }]);
		assert.equal((await send(id)).status, toolOutput ? 502 : 422);
		assert.equal(calls, 1);
		assert.deepEqual(chatStore.getChat(id), original);
		assert.equal(compactionInFlight(id), false);
	}
});

test("a protected oversized learner round refuses without contacting a summarizer", async () => {
	const narrow = { ...model, id: "protected-narrow", contextWindow: 36_384, maxTokens: 2_048 };
	piModels().setProvider(createProvider({
		id: model.provider, models: [model, narrow],
		auth: { apiKey: { name: "offline", resolve: async () => ({ auth: {} }) } },
		api: { stream: faux.streamSimple, streamSimple: faux.streamSimple },
	}));
	const id = savedChat(newUserMessage("Older context".repeat(4_000)), newUserMessage("Protected latest input".repeat(9_000)));
	chatStore.saveSettings(id, { model: { provider: narrow.provider, id: narrow.id } });
	const original = chatStore.getChat(id);
	let called = false;
	faux.setResponses([() => { called = true; return fauxAssistantMessage("Must not run."); }]);
	assert.equal((await send(id)).status, 422);
	assert.equal(called, false);
	assert.deepEqual(chatStore.getChat(id), original);
});
