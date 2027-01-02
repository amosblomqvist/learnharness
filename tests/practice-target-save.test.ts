import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createFauxCore, createProvider, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { PluginBackendContext } from "../src/core/plugins.ts";

const root = mkdtempSync(join(tmpdir(), "lh-practice-target-save-"));
const data = join(root, "data");
process.env.LH_DATA_DIR = data;
process.env.LH_AUTH_FILE = join(root, "auth.json");
writeFileSync(process.env.LH_AUTH_FILE, "{}");

const pluginId = "target-save-fixture";
const dist = join(data, "plugins", pluginId, "dist");
mkdirSync(dist, { recursive: true });
writeFileSync(join(dist, "manifest.json"), JSON.stringify({
	apiVersion: 1, id: pluginId, name: "Target save fixture", version: "1.0.0", minAppVersion: "0.4.1", backend: "backend.cjs",
}));
writeFileSync(join(dist, "backend.cjs"), "exports.activate = ctx => ctx.handle('context', () => ctx);");

const { piModels } = await import("../src/agent/models.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { getPluginHost } = await import("../src/server/plugins.ts");
const { stores: { chatStore, graphStore } } = await import("../src/server/stores.ts");
const { runningTurn, turnFailure } = await import("../src/server/turn-runs.ts");
const { observeChatWrites } = await import("../src/store/chats.ts");
const { activeProblemOccurrenceOf } = await import("../src/core/native-messages.ts");

const host = await getPluginHost();
await host.setCommunityEnabled(true);
await host.setEnabled(pluginId, true);
const context = await host.call(pluginId, "context") as PluginBackendContext;
after(async () => { await host.dispose(); rmSync(root, { recursive: true, force: true }); });

const faux = createFauxCore({});
const model = { ...faux.getModel(), provider: "target-save-offline", id: "offline" };
piModels().setProvider(createProvider({ id: model.provider, models: [model],
	auth: { apiKey: { name: "offline", resolve: async () => ({ auth: {} }) } },
	api: { stream: faux.streamSimple, streamSimple: faux.streamSimple },
}));
const target = "n_serialization_target";
graphStore.appendNode({ id: target, name: "Serialization target", statement: "A committed output is saved once.", aliases: [], provenance: [], createdAt: "2026-01-01" });
const recordKindId = `${pluginId}:notebook` as const;
const sessionKindId = `${pluginId}:drill` as const;
const artifactTool = "serialization_artifact";
const authorDetails = { value: "author bytes", maybe: undefined, list: [null, "entry"] };

async function run(mode: "current" | "revoke-record" | "native" | "throw", tagged = true) {
	const canonicalVisits: string[] = [];
	let resolverCalls = 0;
	const offRecord = context.registerRecordKind({
		id: "notebook", label: "Fixture notebook", extract() {},
		practiceTargets: { description: "Use the notebook ID.", resolve() { resolverCalls++; return { ids: [target] }; } },
	});
	const offKind = context.registerSessionKind({ id: "drill", label: "Fixture drill", shape: "practice", record: recordKindId, prompts: { practice: "Pose one problem." } });
	let release!: () => void;
	const pending = new Promise<void>(resolve => { release = resolve; });
	const offTool = context.registerTools({ agents: ["practice"], create: () => [{
		name: artifactTool, label: "Serialization artifact", description: "Return an authored artifact.", parameters: Type.Object({}),
		async execute() {
			await pending;
			return { content: [{ type: "text" as const, text: "ordinary sibling result" }], details: {
				toJSON() {
					const stack = new Error().stack ?? "";
					const site = stack.includes("normalizePracticeAppend") ? "normalizePracticeAppend" : stack.includes("writeChat") ? "writeChat" : undefined;
					if (site) {
						canonicalVisits.push(site);
						if (mode === "revoke-record") offRecord();
						if (mode === "throw") throw new Error("fixture serialization refused");
					}
					return authorDetails;
				},
			} };
		},
	}] });
	const chat = mode === "native" ? chatStore.createChat("Serialization fixture", "practice")
		: chatStore.createChat("Serialization fixture", sessionKindId, { shape: "practice", recordKindId });
	chatStore.saveSettings(chat.id, { model: { provider: model.provider, id: model.id } });
	faux.setResponses([fauxAssistantMessage([
		fauxToolCall(artifactTool, {}, { id: "artifact" }),
		fauxToolCall("problem", { statement: "Prove the sum is even.", mode: "recall", modelSolution: "Pair terms.", ...(tagged ? { target: [target] } : {}) }, { id: "pose" }),
	], { stopReason: "toolUse" })]);
	const file = join(data, "chats", `${chat.id}.json`);
	const inputWrites: string[] = [], outputWrites: string[] = [];
	const unobserve = observeChatWrites(chatStore, chat.id, {
		committed(record, transcriptChanged) {
			if (!transcriptChanged) return;
			(record.messages.some(message => message.role !== "user") ? outputWrites : inputWrites).push(readFileSync(file, "utf8"));
		},
		invalidate() {},
	});
	try {
		const response = await handleChatInput(chat.id, { type: "text", text: "Start the fixture." });
		assert.equal(response.status, 200, await response.text());
		const handle = runningTurn(chat.id);
		assert.ok(handle, "the held author tool must leave a live turn to subscribe to");
		const body = new Response(handle.subscribe()).text();
		release();
		const wire = await body;
		const bytes = readFileSync(file, "utf8");
		const { messages } = JSON.parse(bytes) as { messages: LhMessage[] };
		assert.equal(inputWrites.length, 1, "one separate learner input write");
		assert.equal(resolverCalls, mode !== "native" && tagged ? 1 : 0);
		if (mode === "throw") {
			assert.match(wire, /The reply could not be saved/);
			assert.equal(turnFailure(chat.id), "The reply could not be saved.");
			assert.equal(outputWrites.length, 0, "a throwing serialization must not commit an output write");
			assert.equal(bytes, inputWrites[0], "no durable output or later rewrite survives the failed save");
		} else {
			assert.equal(outputWrites.length, 1, "canonical output appends once, excluding input and usage metadata");
			assert.equal(turnFailure(chat.id), undefined);
			const artifact = messages.find(message => message.role === "toolResult" && message.toolName === artifactTool);
			assert.ok(artifact?.role === "toolResult");
			assert.deepEqual(artifact.details, { value: "author bytes", list: [null, "entry"] });
			const poseAck = messages.find(message => message.role === "toolResult" && message.toolName === "problem");
			assert.ok(poseAck?.role === "toolResult" && !poseAck.isError);
			const occurrence = activeProblemOccurrenceOf(messages);
			assert.ok(occurrence);
			assert.deepEqual(poseAck.lhPracticeTarget, mode === "current" ? { occurrence, recordKindId, ...(tagged ? { target: [target] } : {}) } : undefined);
			if (mode === "revoke-record") {
				assert.notEqual(host.resolveRecordKind(recordKindId).status, "available");
				assert.equal(host.resolveSessionKind(sessionKindId).status, "available", "only record authority changed");
			}
		}
		assert.deepEqual(canonicalVisits, [mode === "native" ? "writeChat" : "normalizePracticeAppend"], "the authored data is evaluated only once at canonical save; never in a later write");
		// Ids, clocks and prompt-dependent usage are not shared by the twins.
		// Compare exact JSON for the rest: calls, both ACKs, and authored bytes.
		return JSON.stringify(messages.filter(message => message.role !== "user").map(message => {
			const { id: _id, timestamp: _time, lhPracticeTarget: _stamp, ...rest } = message;
			if (rest.role === "toolResult") {
				assert.ok("durationMs" in rest && typeof rest.durationMs === "number", `${rest.toolName} records a numeric duration`);
				// Keep the field in its original key position; ignore only the elapsed time.
				rest.durationMs = 0;
			}
			if (rest.role !== "assistant") return rest;
			const { usage: _usage, ...output } = rest;
			return output;
		}));
	} finally { release(); unobserve(); offTool(); offKind(); offRecord(); }
}

test("Pi canonical output: a record revoked by late author serialization drops only the stamp", { timeout: 15_000 }, async () => {
	const native = await run("native");
	assert.equal(await run("revoke-record"), native, "record-only revocation leaves the legacy ordinary output intact");
	assert.equal(await run("current"), native, "candidate normalization changes only the stamp, not the ordinary saved bytes");
});

test("Pi canonical output: native takes the legacy no-normalization write path", { timeout: 15_000 }, async () => {
	await run("native");
});

test("Pi canonical output: an untagged pose needs a live record only for its identity stamp", { timeout: 15_000 }, async () => {
	const native = await run("native", false);
	assert.equal(await run("revoke-record", false), native, "late record revocation drops only the untagged identity stamp");
	assert.equal(await run("current", false), native, "an untagged record attestation does not invoke its resolver or change the ordinary bytes");
});

test("Pi canonical output: a throwing author toJSON reports the normal save error without durable output", { timeout: 15_000 }, async () => {
	await run("throw");
});
