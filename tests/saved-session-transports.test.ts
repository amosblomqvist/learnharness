import assert from "node:assert/strict";
import * as fs from "node:fs";
import http from "node:http";
import https from "node:https";
import * as os from "node:os";
import * as path from "node:path";
import { Readable, Writable } from "node:stream";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createFauxCore, createProvider, fauxAssistantMessage, fauxToolCall, normalizeContext } from "@earendil-works/pi-ai";
import { EventStreamCodec } from "@smithy/core/event-streams";
import { NodeHttpHandler } from "@smithy/node-http-handler";
import type { PluginBackendContext } from "../src/core/plugins.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-session-transports-"));
const data = path.join(root, "data");
process.env.LH_DATA_DIR = data;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.OPENAI_API_KEY = "fixture-only";
process.env.AWS_ACCESS_KEY_ID = "fixture-only";
process.env.AWS_SECRET_ACCESS_KEY = "fixture-only";
process.env.AWS_REGION = "us-east-1";
process.env.AWS_BEDROCK_FORCE_HTTP1 = "1";
process.env.AWS_EC2_METADATA_DISABLED = "true";
fs.cpSync("tests/fixtures/session-kinds-plugin", path.join(data, "plugins", "kinds-fixture", "dist"), { recursive: true });

const { stores } = await import("../src/server/stores.ts");
const { getPluginHost } = await import("../src/server/plugins.ts");
const { resolveChatSessionKind, sessionKindStillCurrent } = await import("../src/server/session-kinds.ts");
const { resolveChatRecord } = await import("../src/server/record-kinds.ts");
const { runRecordExtraction } = await import("../src/server/record-extraction.ts");
const { piEngineForSpec, piModels } = await import("../src/agent/models.ts");
const { newUserMessage } = await import("../src/core/native-messages.ts");
const { CURRENT_SETTINGS_VERSION } = await import("../src/core/settings.ts");
const { kickCompaction, awaitCompaction } = await import("../src/server/compaction.ts");
const { extractionStatuses, isChatExtractionRunning } = await import("../src/agent/subagents/extraction.ts");
const { extraction } = await import("../src/server/chat-handler.ts");
const { deleteFolderWithSessions } = await import("../src/server/source-deletion.ts");
const { sourceDirectory } = await import("../src/server/source-organization.ts");
const { folderDeletionScope } = await import("../src/core/session-folders.ts");
const { subscribe } = await import("../src/core/events.ts");
const { chatDeletionReserved } = await import("../src/server/chat-deletion-reservation.ts");
const { POST: create } = await import("../app/api/chats/route.ts");
const { POST: extract } = await import("../app/api/graph/coverage/extract/route.ts");
const host = await getPluginHost();
const { chatStore, graphStore, coverage, settingsStore } = stores;
await host.setCommunityEnabled(true);
await host.setEnabled("kinds-fixture", true);
const plugin = await host.call("kinds-fixture", "context") as PluginBackendContext;
after(async () => { await host.dispose(); fs.rmSync(root, { force: true, recursive: true }); });

const request = (url: string, body: unknown) => new Request(`http://fixture${url}`, { method: "POST", body: JSON.stringify(body) });
const openai = { provider: "openai", id: "gpt-5.2" };
const claude = { provider: "claude-code", id: "sonnet" };
const bedrock = { provider: "amazon-bedrock", id: "us.anthropic.claude-sonnet-5-5" };
const refusal = () => new Response("synthetic rejection", { status: 401 });
const dialogue = normalizeContext({ messages: [newUserMessage("Fixture prompt")] });

async function subject(kind: string, { native = false } = {}) {
	const definition = { id: kind, label: "Transport fixture", record: "graph", prompts: { prober: "p", teacher: "t" } };
	const unregister = native ? () => {} : plugin.registerSessionKind(definition);
	const created = await create(request("/api/chats", { kind: native ? "teach" : `kinds-fixture:${kind}` }));
	assert.equal(created.status, 200, await created.clone().text());
	const { id } = await created.json() as { id: string };
	const saved = chatStore.getChat(id)!;
	const session = await resolveChatSessionKind(saved);
	assert.equal(session.status, native ? "native" : "plugin");
	const canUse = (current = chatStore.getChat(id)) => sessionKindStillCurrent(session, saved, current);
	const check = () => { if (!canUse()) throw new DOMException("Session no longer available", "AbortError"); };
	return { id, unregister, canUse, check, definition, signal: session.status === "plugin" ? session.signal : undefined };
}

function summarize(fixture: Awaited<ReturnType<typeof subject>>, spec: typeof openai, authority?: () => void) {
	chatStore.saveMessages(fixture.id, ["one", "two", "three", "recent"].map((text, i) => newUserMessage(text + (i < 3 ? " x".repeat(100_000) : ""))));
	const engine = piEngineForSpec(spec, true, undefined, undefined, authority, fixture.signal);
	kickCompaction(() => ({ chatStore, engine, modelId: `${spec.provider}:${spec.id}`, kind: "teach", thresholdTokens: 100, systemPromptTokens: 100,
		...(authority ? { canUseRecord: fixture.canUse } : {}),
	}), fixture.id);
	return awaitCompaction(fixture.id);
}

async function until(predicate: () => boolean, message: string) {
	for (let i = 0; i < 250 && !predicate(); i++) await delay(16);
	assert.ok(predicate(), message);
}

test("direct OpenAI compaction rechecks after Pi admission and lazy SDK setup", async (t) => {
	const sent: string[] = [];
	t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => { sent.push(String(input)); return refusal(); });
	const fixture = await subject("direct-openai");
	const native = await subject("native-api", { native: true });
	try {
		await summarize(fixture, openai, () => { fixture.check(); queueMicrotask(fixture.unregister); });
		assert.equal(fixture.canUse(), false);
		assert.equal(sent.length, 0, "revoked compaction must not reach direct API transport");
		await summarize(native, openai);
		assert.deepEqual(sent, ["https://api.openai.com/v1/responses"]);
	} finally { fixture.unregister(); }
});

test("the real OpenAI SDK checks each retry and keeps the caller's fetch", async () => {
	for (const mode of ["active", "revoked", "unguarded"] as const) {
		const fixture = await subject(`openai-retry-${mode}`);
		let calls = 0;
		try {
			const engine = piEngineForSpec(openai, true, undefined, undefined, mode === "unguarded" ? undefined : fixture.check, fixture.signal);
			await engine.streamFn(engine.model, dialogue, {
				maxRetries: 1,
				fetch: async () => {
					if (++calls > 1) return refusal();
					if (mode !== "active") fixture.unregister();
					return new Response("synthetic transient error", { status: 503, headers: { "retry-after-ms": "1" } });
				},
			}).result();
			assert.equal(calls, mode === "revoked" ? 1 : 2, mode);
		} finally { fixture.unregister(); }
	}
});

test("saved-binding raw Pi Codex uses SSE; native extraction retains WebSocket", async (t) => {
	const fixture = await subject("codex-transport");
	const raw = piModels().getProvider("openai-codex")!;
	const token = `fixture.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } })).toString("base64url")}.fixture`;
	// The app does not load native Pi credentials for this provider. Inject
	// only auth; the catalog, model and both transport paths are the real ones.
	piModels().setProvider({ ...raw, auth: { apiKey: { name: "Fixture", resolve: async () => ({ auth: { apiKey: token }, source: "fixture" }) } } });
	const descriptor = Object.getOwnPropertyDescriptor(globalThis, "WebSocket")!;
	const completed = { type: "response.completed", response: { id: "fixture", status: "completed", output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } };
	let sockets = 0, frames = 0, httpSends = 0;
	class Socket extends EventTarget {
		constructor() { super(); sockets++; queueMicrotask(() => this.dispatchEvent(new Event("open"))); }
		send() { frames++; queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(completed) }))); }
		close() {}
	}
	Object.defineProperty(globalThis, "WebSocket", { configurable: true, enumerable: descriptor.enumerable, value: Socket, writable: true });
	t.mock.method(globalThis, "fetch", async () => {
		httpSends++;
		return new Response(`data: ${JSON.stringify(completed)}\n\n`, { headers: { "content-type": "text/event-stream" } });
	});
	try {
		const spec = { provider: raw.id, id: raw.getModels()[0]!.id };
		const engine = piEngineForSpec(spec, true, undefined, undefined, fixture.check);
		await engine.streamFn(engine.model, dialogue).result();
		assert.deepEqual({ sockets, frames, httpSends }, { sockets: 0, frames: 0, httpSends: 1 });
		const unguarded = piEngineForSpec(spec);
		await unguarded.streamFn(unguarded.model, dialogue).result();
		assert.deepEqual({ sockets, frames, httpSends }, { sockets: 1, frames: 1, httpSends: 1 });

		const native = await subject("codex-native-extraction", { native: true });
		chatStore.saveMessages(native.id, [{ ...fauxAssistantMessage("Synthetic extracted content."), id: "codex-fixture" }]);
		// Disable connection retention so the synthetic WS leaves no expiry
		// timer behind. This leaves Pi's transport selection at its default.
		settingsStore.writeSettings({ version: CURRENT_SETTINGS_VERSION, models: { cheap: { model: spec, cacheRetention: "none" } } });
		const started = await extraction.startExtraction(native.id);
		assert.equal(started.status, "started");
		await started.done;
		assert.deepEqual({ sockets, frames, httpSends }, { sockets: 2, frames: 2, httpSends: 1 });
	} finally { Object.defineProperty(globalThis, "WebSocket", descriptor); piModels().setProvider(raw); fixture.unregister(); }
});

// Fake executable, real discovery/launcher, no listening socket and no provider.
test("Claude Code discovery cannot launch after revocation; native still launches", { skip: process.platform === "win32" }, async (t) => {
	const ready = path.join(root, "version-started"), go = path.join(root, "version-continue"), launch = path.join(root, "model-launch");
	const bin = path.join(root, "bin");
	fs.mkdirSync(bin);
	const prior = process.env.PATH;
	process.env.PATH = `${bin}${path.delimiter}${prior ?? ""}`;
	t.after(() => { if (prior === undefined) delete process.env.PATH; else process.env.PATH = prior; });
	fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh
if [ "$1" = '--version' ]; then
  : > '${ready}'
  while [ ! -f '${go}' ]; do /bin/sleep 0.02; done
  printf '2.1.330 (Claude Code)\n'
  exit 0
fi
: > '${launch}'
exit 0
`, { mode: 0o700 });
	t.mock.method(http.Server.prototype, "listen", function (this: http.Server, ...args: unknown[]) { queueMicrotask(args.at(-1) as () => void); return this; });
	t.mock.method(http.Server.prototype, "address", () => ({ port: 12345, address: "127.0.0.1", family: "IPv4" }));
	t.mock.method(http.Server.prototype, "close", function (this: http.Server, cb?: () => void) { queueMicrotask(() => cb?.()); return this; });
	const fixture = await subject("cli-launch");
	const run = summarize(fixture, claude, fixture.check);
	try {
		await until(() => fs.existsSync(ready), "guarded compaction must reach version discovery");
		fixture.unregister();
		assert.equal(fixture.canUse(), false);
		fs.writeFileSync(go, "");
		await run;
		assert.equal(fs.existsSync(launch), false, "revoked compaction must not spawn a model process");
		const native = await subject("native-cli", { native: true });
		await summarize(native, claude);
		assert.equal(fs.existsSync(launch), true);
	} finally { fixture.unregister(); fs.writeFileSync(go, ""); await run; }
});

// Pause Smithy after signing, then delegate to the *real* HTTP handler. The
// only substituted transport is the Node request function: no wire or keys.
test("Bedrock rechecks the exact session registration after SDK signing", async (t) => {
	const fixture = await subject("bedrock-launch");
	const native = await subject("native-bedrock", { native: true });
	let attempts = 0, sends = 0;
	let unregisterReplacement: (() => void) | undefined;
	const unpatched = NodeHttpHandler.prototype.handle;
	t.mock.method(NodeHttpHandler.prototype, "handle", async function (this: NodeHttpHandler, ...args: Parameters<NodeHttpHandler["handle"]>) {
		if (++attempts === 1) {
			assert.match(String(args[0].headers.authorization), /^AWS4-HMAC-SHA256/);
			fixture.unregister();
			unregisterReplacement = plugin.registerSessionKind(fixture.definition); // same ID, never the same authority
		}
		return unpatched.apply(this, args);
	});
	t.mock.method(https, "request", (_opts: unknown, cb: (response: unknown) => void) => {
		sends++;
		return fixtureRequest(cb, 403, Buffer.from("{}"));
	});
	try {
		await summarize(fixture, bedrock, fixture.check);
		assert.equal(attempts, 1, "guarded request must reach the post-signing gap");
		assert.equal(fixture.canUse(), false);
		assert.equal(sends, 0, "SDK must not send using the revoked registration");
		await summarize(native, bedrock);
		assert.equal(sends, 1);
	} finally { fixture.unregister(); unregisterReplacement?.(); }
});

function fixtureRequest(cb: (response: unknown) => void, statusCode: number, body: Buffer, release?: () => void) {
	return new Writable({ write(_chunk, _encoding, done) { done(); }, final(done) {
		const headers = { "content-type": statusCode === 200 ? "application/vnd.amazon.eventstream" : "application/json" };
		const response = Object.assign(Readable.from([body]), { statusCode, headers });
		release?.();
		cb(response);
		done();
	} });
}

function bedrockTool(name: string, input: object) {
	const codec = new EventStreamCodec((bytes) => Buffer.from(bytes).toString("utf8"), (source) => Buffer.from(source));
	const events = [
		["messageStart", { role: "assistant" }],
		["contentBlockStart", { contentBlockIndex: 0, start: { toolUse: { toolUseId: "fixture-tool", name } } }],
		["contentBlockDelta", { contentBlockIndex: 0, delta: { toolUse: { input: JSON.stringify(input) } } }],
		["contentBlockStop", { contentBlockIndex: 0 }],
		["messageStop", { stopReason: "tool_use" }],
		["metadata", { usage: { inputTokens: 3, outputTokens: 7, totalTokens: 10 }, metrics: { latencyMs: 1 } }],
	] as const;
	return Buffer.concat(events.map(([event, payload]) => codec.encode({ headers: {
		":message-type": { type: "string", value: "event" }, ":event-type": { type: "string", value: event }, ":content-type": { type: "string", value: "application/json" },
	}, body: Buffer.from(JSON.stringify(payload)) })));
}

test("record extract rejects late direct stream and complete results; outside inference survives record unregister", async (t) => {
	const synthetic = "LATE_RECORD_REPLY_MARKER";
	let sends = 0;
	let onReply: (() => void) | undefined;
	let retryOnce = false;
	const tool = { type: "function_call", id: "fc_fixture", call_id: "call_fixture", name: "fixture_tool", arguments: JSON.stringify({ value: synthetic }), status: "completed" };
	const events = [
		{ type: "response.created", response: { id: "response_fixture" } },
		{ type: "response.output_item.added", output_index: 0, item: tool },
		{ type: "response.output_item.done", output_index: 0, item: tool },
		{ type: "response.completed", response: { id: "response_fixture", status: "completed", output: [tool], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
	];
	t.mock.method(globalThis, "fetch", async () => {
		sends++;
		onReply?.();
		if (retryOnce) {
			retryOnce = false;
			return new Response("synthetic rate limit", { status: 429, headers: { "retry-after-ms": "1" } });
		}
		return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
	});
	const input = { model: openai, purpose: "background" as const, options: { maxRetries: 1 }, context: {
		messages: dialogue.messages, tools: [{ name: "fixture_tool", description: "Fixture", parameters: { type: "object", properties: { value: { type: "string" } } } }],
	} };
	for (const mode of ["stream", "complete", "session", "retry", "expired"] as const) {
		const label = `record-late-${mode}`;
		const seen: unknown[] = [];
		let reason: unknown;
		let escaped: ReturnType<typeof plugin.inference.stream> | undefined;
		const offRecord = plugin.registerRecordKind({ id: label, label, async extract() {
			try {
				if (mode === "expired") escaped = plugin.inference.stream(input);
				else if (mode === "complete" || mode === "retry") seen.push(await plugin.inference.complete(input));
				else for await (const event of plugin.inference.stream(input)) seen.push(event);
			} catch (error) { reason = error; }
		} });
		const offSession = plugin.registerSessionKind({ id: label, record: `kinds-fixture:${label}`, label, prompts: { prober: "p", teacher: "t" } });
		try {
			const created = await create(request("/api/chats", { kind: `kinds-fixture:${label}` }));
			assert.equal(created.status, 200, await created.clone().text());
			const { id } = await created.json() as { id: string };
			chatStore.saveMessages(id, [newUserMessage("Synthetic plugin record input")]);
			const target = await resolveChatRecord(chatStore.getChat(id)!);
			assert.ok(target.status === "plugin");
			const before = sends;
			if (mode === "retry") retryOnce = true;
			// Revoke the exact registration after sending, without disabling the activation.
			if (mode !== "expired") onReply = mode === "session" ? offSession : offRecord;
			const outcome = await runRecordExtraction({ chatStore }, id, target, "manual");
			if (mode === "expired") {
				assert.equal(outcome.status, "done");
				assert.ok(escaped);
				await assert.rejects(escaped[Symbol.asyncIterator]().next(), { name: "AbortError" });
				assert.equal(sends, before, "a stream created inside a completed hook cannot launch externally");
				offRecord();
			} else {
				assert.equal(sends, before + 1, `expected only the first OpenAI send; ${outcome.status}; ${String(reason)}; ${JSON.stringify(seen)}`);
				assert.ok(reason instanceof Error && reason.name === "AbortError", `expected catchable abort for ${mode}`);
				assert.ok(!JSON.stringify(seen).includes(synthetic));
				assert.ok(seen.every((event) => (event as { type?: string }).type !== "error"), "not an aborted AssistantMessage carrying a late partial");
				assert.equal(target.coverage.read().length, 0, "catching the abort cannot mark a revoked batch covered");
			}
			onReply = undefined;
			assert.match(JSON.stringify(await plugin.inference.complete(input)), /LATE_RECORD_REPLY_MARKER/);
			assert.equal(sends, before + (mode === "expired" ? 1 : 2), "external inference on that same activation remains available");
		} finally { onReply = undefined; retryOnce = false; offSession(); offRecord(); }
	}
});

test("turning a plugin record back on cannot checkpoint a hook that observed Off", async (t) => {
	const id = "latched-extract";
	const kind = `kinds-fixture:${id}`;
	const setExtraction = (extraction: boolean) => settingsStore.writeSettings({ version: CURRENT_SETTINGS_VERSION, records: { [kind]: { extraction } } });
	const fetch = t.mock.method(globalThis, "fetch", async () => refusal());
	let reason: unknown, hookFinished = false;
	const offRecord = plugin.registerRecordKind({ id, label: id, async extract() {
		setExtraction(false);
		try {
			await plugin.inference.complete({ model: openai, purpose: "background", context: { messages: dialogue.messages } });
		} catch (error) { reason = error; }
		finally { setExtraction(true); }
		hookFinished = true; // return successfully after catching the abort
	} });
	const offSession = plugin.registerSessionKind({ id, label: id, record: kind, prompts: { prober: "p", teacher: "t" } });
	try {
		setExtraction(true);
		const response = await create(request("/api/chats", { kind }));
		assert.equal(response.status, 200, await response.clone().text());
		const { id: chatId } = await response.json() as { id: string };
		chatStore.saveMessages(chatId, [newUserMessage("Extract latch fixture")]);
		const target = await resolveChatRecord(chatStore.getChat(chatId)!);
		assert.ok(target.status === "plugin");
		await runRecordExtraction({ chatStore }, chatId, target, "manual");
		assert.ok(hookFinished);
		assert.ok(reason instanceof Error && reason.name === "AbortError");
		assert.equal(fetch.mock.callCount(), 0);
		assert.equal(settingsStore.readSettings()?.records?.[kind]?.extraction, true);
		assert.deepEqual(target.coverage.read(), [], "re-enabling cannot let the revoked batch earn coverage");
	} finally {
		offRecord(); offSession();
		settingsStore.writeSettings({ version: CURRENT_SETTINGS_VERSION });
	}
});

test("Graph Off after a Bedrock audit was sent suppresses graph and coverage publication", async (t) => {
	const settings = (enabled: boolean) => settingsStore.writeSettings({ version: CURRENT_SETTINGS_VERSION, models: { cheap: { model: bedrock } }, graph: { enabled } });
	for (const leaveOn of [true, false]) {
		const fixture = await subject(`bedrock-graph-${leaveOn ? "on" : "off"}`);
		const messageId = `source-${fixture.id}`;
		const concept = `Fixture concept ${leaveOn ? "active" : "revoked"}`;
		chatStore.saveMessages(fixture.id, [{ ...fauxAssistantMessage("Bedrock fixture lesson prose."), id: messageId }]);
		settings(true);
		let sends = 0;
		const intercepted = t.mock.method(https, "request", (_opts: unknown, cb: (response: unknown) => void) => {
			if (++sends === 1) return fixtureRequest(cb, 200, bedrockTool("submit_findings", { propositions: [{ id: "p", name: concept, statement: "A verified fixture concept", messageId }], chains: [] }));
			if (sends === 2) return fixtureRequest(cb, 200, bedrockTool("submit_review", { links: [] }), () => { if (!leaveOn) settings(false); });
			return fixtureRequest(cb, 403, Buffer.from("{}"));
		});
		try {
			assert.equal((await extract(request("/api/graph/coverage/extract", { chatId: fixture.id }))).status, 202);
			await until(() => !isChatExtractionRunning(fixture.id), "graph extraction did not settle");
			assert.equal(sends, 2, "extractor and auditor must both reach the real adapter");
			assert.equal(graphStore.readNodes().some((node) => JSON.stringify(node).includes(concept)), leaveOn);
			assert.equal(coverage.read().some((row) => row.chatId === fixture.id), leaveOn);
		} finally { intercepted.mock.restore(); fixture.unregister(); }
	}
});

async function mixedFolder(suffix: string) {
	const native = await subject(`native-${suffix}`, { native: true });
	const other = await subject(`bound-${suffix}`);
	const folder = sourceDirectory.change({ action: "create-folder", name: "Mixed", parentId: null }).createdFolderId!;
	for (const id of [native.id, other.id]) sourceDirectory.change({ action: "move", kind: "source", id, parentId: folder });
	const scope = folderDeletionScope(sourceDirectory.read(), folder)!;
	const state = (globalThis as typeof globalThis & { __lhPlugins: { ready: Promise<void> } }).__lhPlugins;
	return { native, other, folder, scope, state };
}

test("mixed purge aborts a signed native Bedrock request before awaiting the host", { timeout: 5000 }, async t => {
	const { native, other, folder, scope, state } = await mixedFolder("signed-gap");
	chatStore.saveMessages(native.id, [{ ...fauxAssistantMessage("This fact must not be sent during deletion."), id: "signed-fixture" }]);
	settingsStore.writeSettings({ version: CURRENT_SETTINGS_VERSION, models: { cheap: { model: bedrock } } });
	const savedReady = state.ready;
	const ready = Promise.withResolvers<void>();
	let deletion: ReturnType<typeof deleteFolderWithSessions> | undefined;
	let attempts = 0;
	let sends = 0;
	let sendsWhileReserved = 0;
	const unpatched = NodeHttpHandler.prototype.handle;
	t.mock.method(NodeHttpHandler.prototype, "handle", async function (this: NodeHttpHandler, ...args: Parameters<NodeHttpHandler["handle"]>) {
		if (++attempts === 1) {
			assert.match(String(args[0].headers.authorization), /^AWS4-HMAC-SHA256/);
			state.ready = ready.promise; // Hold the real public host lookup at its startup barrier.
			deletion = deleteFolderWithSessions(folder, "purge", scope);
			assert.ok(chatDeletionReserved(native.id));
		}
		try { return await unpatched.apply(this, args); }
		finally { ready.resolve(); }
	});
	t.mock.method(https, "request", (_options: unknown, cb: (response: unknown) => void) => {
		sends++;
		if (chatDeletionReserved(native.id)) sendsWhileReserved++;
		return fixtureRequest(cb, 403, Buffer.from("{}"));
	});
	try {
		const started = await extraction.startExtraction(native.id);
		assert.equal(started.status, "started");
		await started.done;
		assert.ok(deletion);
		assert.deepEqual((await deletion).deletedChatIds, scope.chatIds);
		assert.equal(attempts, 1, "the already-signed request reached the HTTP handler");
		assert.equal(sendsWhileReserved, 0, "the real HTTP handler must refuse before its transport send");
		assert.equal(sends, 0);
		assert.equal(chatStore.getChat(native.id), null);
	} finally { ready.resolve(); await deletion; state.ready = savedReady; other.unregister(); }
});

test("late mixed binding refusal keeps completed native work and permits fresh extraction", { timeout: 5000 }, async () => {
	const { native, other, folder, scope, state } = await mixedFolder("late-refusal");
	const id = native.id;
	chatStore.saveMessages(id, ["First idea. ", "Second idea. "].map((text, i) => ({ ...fauxAssistantMessage(text.repeat(240)), id: `a${i + 1}` })));
	const faux = createFauxCore({});
	const provider = "late-refusal-fixture";
	const model = { ...faux.getModel(), provider, id: "fixture" };
	const findings = (messageId: string, name: string) => () => fauxAssistantMessage([fauxToolCall("submit_findings", {
		propositions: [{ id: "p1", name, statement: `${name} is documented by this source.`, aliases: [], messageId }], chains: [],
	})], { stopReason: "toolUse" });
	const review = () => fauxAssistantMessage([fauxToolCall("submit_review", { links: [] })], { stopReason: "toolUse" });
	faux.setResponses([findings("a1", "First idea"), review, findings("a2", "Second idea"), review]);
	let sends = 0;
	const stream = (...args: Parameters<typeof faux.streamSimple>) => { sends++; return faux.streamSimple(...args); };
	piModels().setProvider(createProvider({ id: provider, models: [model], auth: { apiKey: { name: "fixture", resolve: async () => ({ auth: {} }) } }, api: { stream, streamSimple: stream } }));
	settingsStore.writeSettings({ version: CURRENT_SETTINGS_VERSION, graph: { extractionChunkTokens: 500 }, models: { cheap: { model: { provider, id: model.id } } } });
	const ready = Promise.withResolvers<void>();
	const savedReady = state.ready;
	let signal: AbortSignal | undefined;
	let cancelledBeforeAwait = false;
	let deletion: ReturnType<typeof deleteFolderWithSessions> | undefined;
	const off = subscribe(event => {
		if (event.type !== "activity-changed" || deletion) return;
		const row = extractionStatuses().find(row => row.chatId === id);
		if (row) signal = row.controller.signal;
		else if (signal && isChatExtractionRunning(id)) {
			state.ready = ready.promise;
			deletion = deleteFolderWithSessions(folder, "purge", scope);
			void deletion.catch(() => undefined);
			cancelledBeforeAwait = signal.aborted && chatDeletionReserved(id);
			other.unregister(); // The later binding preflight refuses the whole deletion.
		}
	});
	const rows = () => coverage.read().filter(row => row.chatId === id);
	const anchors = () => graphStore.readNodes().flatMap(node => node.provenance.filter(point => point.chatId === id).map(point => point.messageId));
	try {
		const started = await extraction.startExtraction(id);
		assert.equal(started.status, "started");
		await started.done;
		assert.ok(deletion);
		assert.equal(cancelledBeforeAwait, true, "cancellation latched on the reservation stack, before resolving the host");
		const first = rows();
		assert.equal(first.length, 1);
		assert.deepEqual(anchors(), ["a1"]);
		assert.equal(sends, 2);
		ready.resolve();
		await assert.rejects(deletion, { status: 409, code: "record-kind-unavailable" });
		assert.equal(chatDeletionReserved(id), false);
		assert.ok(chatStore.getChat(id) && chatStore.getChat(other.id));
		assert.deepEqual(folderDeletionScope(sourceDirectory.read(), folder), scope);
		assert.deepEqual(rows(), first);
		const retry = await extraction.startExtraction(id);
		assert.equal(retry.status, "started");
		await retry.done;
		assert.equal(sends, 4, "only the remaining batch is extracted after the refusal");
		assert.equal(rows().length, 2);
		assert.deepEqual(rows().slice(0, 1), first);
		assert.deepEqual(anchors(), ["a1", "a2"]);
	} finally {
		off(); ready.resolve(); await deletion?.catch(() => undefined);
		state.ready = savedReady; other.unregister(); piModels().deleteProvider(provider);
	}
});
