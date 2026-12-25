import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { renderToStaticMarkup } from "react-dom/server";
import { MessageResponse } from "../components/ai-elements/message.tsx";
import { Chat } from "../components/chat.tsx";
import { SessionModel } from "../components/session-core.ts";
import { transcriptEntryIdentity } from "../components/transcript-entry-identity.ts";
import { readTranscriptEntryText } from "../components/transcript-entry-text.ts";
import { compactionCutIndex, KEEP_RECENT_TOKENS, newCompactionMarker } from "../src/core/compaction.ts";
import { buildSubagentSteer } from "../src/core/contracts/jobs.ts";
import { dismissAppends, inputAppends } from "../src/core/input-events.ts";
import { newThinkingMessage, type LhMessage } from "../src/core/native-messages.ts";
import { parseSessionSeed, serializeSessionSeed } from "../components/session-seed.ts";
import { projectView } from "../src/core/view.ts";
import type { ToolCall } from "@earendil-works/pi-ai";
import type { PluginTranscriptEntry, PluginTranscriptEntryActionContext, PluginTranscriptEntryActionRegistration } from "../src/core/plugins.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";
import { parseHTML } from "linkedom";

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const call = (name: string, args: ToolCall["arguments"] = {}) => ({ type: "toolCall" as const, id: "duplicate", name, arguments: args });
type Assistant = Extract<LhMessage, { role: "assistant" }>;
const assistant = (id: string, content: Assistant["content"]): Assistant => ({
	id, role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", usage, timestamp: 2, stopReason: "stop", content,
});
const text = (value: string) => ({ type: "text" as const, text: value });

const testIdentity = (canonical: readonly LhMessage[], projected = projectView(canonical)) => {
	const identity = transcriptEntryIdentity(canonical);
	return projected.flatMap(message => message.parts.filter(part => part.type === "tool-read").map(part => identity.entry(part, "read")));
};

test("row identity follows native occurrences, not duplicate call IDs, view ordinals or detached snapshots", () => {
	const a = assistant("one", [call("read"), { type: "thinking", thinking: "A thought gets projected above the calls." }, call("read")]);
	const b = assistant("two", [call("read")]);
	const first = testIdentity([a, b]);
	assert.equal(new Set(first).size, 3);
	const prepended: LhMessage = { id: "intro", role: "user", timestamp: 1, content: "Old history" };
	assert.deepEqual(testIdentity(structuredClone([prepended, a, b])), first);
	const duplicate = [a, { ...b, id: a.id }];
	const legacy = testIdentity(duplicate);
	assert.equal(new Set(legacy).size, 3);
	assert.notDeepEqual(legacy, testIdentity(duplicate), "ambiguous legacy keys do not survive a new canonical generation");
	const view = projectView([a, b]);
	assert.deepEqual(testIdentity([a, b], structuredClone(view)), [undefined, undefined, undefined], "private native positions never follow public clones");
	assert.deepEqual(view, structuredClone(view), "the projected payload itself has no extra metadata");
});

test("live token updates retain their occurrence, but adoption and same-ID replay cannot revive its target", () => {
	const model = new SessionModel({ chatId: "one", initialMessages: [], onChange() {} });
	const track = () => {
		const state = model.getState();
		const identity = transcriptEntryIdentity(state.canonicalMessages);
		return state.messages.flatMap(message => message.parts.filter(part => part.type === "text").map(part => identity.entry(part, "part")));
	};
	const emit = (type: string, value: string) => model.applyWireEvent({ type, message: assistant("wire-id", [text(value)]) });
	emit("message_start", "One");
	const live = track();
	assert.equal(live.length, 1);
	assert.ok(live[0]);
	emit("message_update", "One more token");
	assert.deepEqual(track(), live);
	emit("message_end", "One more token, settled");
	assert.deepEqual(track(), live);
	model.applyWireEvent({ type: "message_start", message: assistant("wire-id", [text("New occurrence with same ID")]) });
	assert.equal(new Set(track()).size, 2);
	assert.equal(track()[0], live[0]);
	model.setMessages([assistant("wire-id", [text("One more token, settled")])]);
	const saved = track();
	assert.equal(saved.length, 1);
	assert.ok(saved[0]);
	assert.notEqual(saved[0], live[0]);
	model.setMessages([assistant("wire-id", [text("One more token, settled")])]);
	assert.deepEqual(track(), saved);
});

test("a matching saved assistant keeps its React keys, but not its live action target", () => {
	const learner: LhMessage = { id: "learner", role: "user", timestamp: 1, content: "Why?" };
	const model = new SessionModel({ chatId: "one", initialMessages: [learner] });
	const live = assistant("wire-id", [{ type: "thinking", thinking: "A thought." }]);
	const keys = () => {
		const state = model.getState();
		const identity = transcriptEntryIdentity(state.canonicalMessages);
		const message = state.messages.find(view => view.role === "assistant")!;
		const thought = message.parts.find(part => part.type === "reasoning")!;
		return { group: identity.group(message, 1), part: identity.part(thought), action: identity.entry(thought, "reasoning") };
	};
	model.applyWireEvent({ type: "message_start", message: live });
	model.applyWireEvent({ type: "message_end", message: live });
	const pending = keys();
	const saved = { ...live, id: "server-id" };
	model.setMessages(structuredClone([learner, saved]));
	const settled = keys();
	assert.equal(settled.group, pending.group);
	assert.equal(settled.part, pending.part);
	assert.notEqual(settled.action, pending.action);
	model.adoptRecord(structuredClone([learner, saved]));
	assert.deepEqual(keys(), settled, "an append-only refresh cannot remount the settled row");
	model.setMessages(structuredClone([learner, saved]));
	assert.deepEqual(keys(), settled, "another canonical snapshot cannot remount the settled row");
});

test("a different persisted assistant step does not inherit the live React keys", () => {
	const model = new SessionModel({ chatId: "one", initialMessages: [] });
	const live = assistant("wire-id", [{ type: "thinking", thinking: "An abandoned thought." }]);
	const keys = () => {
		const state = model.getState();
		const identity = transcriptEntryIdentity(state.canonicalMessages);
		const message = state.messages[0]!;
		return [identity.group(message, 0), identity.part(message.parts.find(part => part.type === "reasoning")!)];
	};
	model.applyWireEvent({ type: "message_start", message: live });
	model.applyWireEvent({ type: "message_end", message: live });
	const pending = keys();
	model.setMessages([assistant("server-id", [{ type: "thinking", thinking: "A different thought." }])]);
	const saved = keys();
	assert.notEqual(saved[0], pending[0]);
	assert.notEqual(saved[1], pending[1]);
});

function projectedMounts(model: SessionModel) {
	const { canonicalMessages, messages } = model.getState();
	const identity = transcriptEntryIdentity(canonicalMessages);
	return messages.map((view, index) => ({
		role: view.role, group: identity.group(view, index),
		thoughts: view.parts.filter(part => part.type === "reasoning").map(part => identity.part(part)),
	}));
}

const mountLearner: LhMessage = { id: "learner", role: "user", timestamp: 1, content: "Why?" };
const thoughtStep = (id: string, thinking = "A live thought.") => assistant(id, [{ type: "thinking", thinking }]);
function emitCompleted(model: SessionModel, message: Assistant) {
	model.applyWireEvent({ type: "message_start", message });
	model.applyWireEvent({ type: "message_end", message });
}

function controlledWire() {
	let wire!: ReadableStreamDefaultController<Uint8Array>;
	const body = new ReadableStream<Uint8Array>({ start(controller) { wire = controller; } });
	return {
		response: new Response(body),
		emit(...events: (object | "[DONE]")[]) {
			wire.enqueue(new TextEncoder().encode(events.map(event => `data: ${event === "[DONE]" ? event : JSON.stringify(event)}\n\n`).join("")));
		},
		close() { wire.close(); },
	};
}

test("the page seed can adopt an unchanged JSON prefix mid-turn and preserve the Thinking mount", async () => {
	const grep = `lesson.txt:1:${"x".repeat(1015)}\ud83d`;
	const metadata = { nested: JSON.parse('{"z":1,"__proto__":{"saved":"data"},"a":2}') };
	const history: LhMessage[] = [mountLearner,
		{ ...assistant("grep", [{ ...call("grep", { pattern: "x" }), id: "grep-call" }]), stopReason: "toolUse" },
		{ id: "grep-result", role: "toolResult", toolName: "grep", toolCallId: "grep-call", content: [text(grep)], details: metadata, isError: false, timestamp: 3 }];
	const live = thoughtStep("wire");
	const saved = { ...live, id: "saved" };
	const steer = buildSubagentSteer({ id: "demo", kind: "demo", toolCallId: "call" }, { title: "Ready at turn start", html: "<p>Ready</p>", tested: true });
	const lead = [...history, steer];
	const persisted = [...lead, saved];
	let record = history;
	const wire = controlledWire();
	const requests: string[] = [];
	const seedJson = serializeSessionSeed({ messages: history, jobs: [], modelDisplay: {} });
	const model = new SessionModel({ chatId: "one", initialMessages: parseSessionSeed(seedJson).messages, fetch: async url => {
		requests.push(String(url));
		if (url === "/api/chats/one/stream") return wire.response;
		assert.equal(url, "/api/chats/one");
		return Response.json({ messages: record });
	} });
	const consumed = model.resumeStream(false);
	let closed = false;
	try {
		wire.emit({ type: "message_start", message: live }, { type: "message_end", message: live });
		await setImmediate();
		assert.deepEqual(requests, ["/api/chats/one/stream"], "attach first, with no full GET to repair the page seed");
		assert.equal(model.status, "streaming");
		record = persisted;
		assert.equal(await model.readRecord({ adoption: "append" }), undefined, "the early read defers saved reasoning");
		assert.deepEqual(model.getState().canonicalMessages, lead, "the untouched prefix and steer are adopted immediately");
		assert.deepEqual(model.getState().nativeMessages, [...lead, live], "the live thought stays last without duplicates");
		const open = projectedMounts(model);
		assert.equal(open.flatMap(group => group.thoughts).length, 1);
		wire.emit("[DONE]");
		wire.close();
		closed = true;
		await consumed;
		assert.deepEqual(projectedMounts(model), open, "the Thinking group and part keep their mounts");
		assert.deepEqual(model.getState().canonicalMessages, persisted);
		assert.deepEqual(model.getState().nativeMessages, persisted);
	} finally {
		if (!closed) {
			model.stop();
			wire.close();
			await consumed;
		}
	}
});

test("the page seed preserves ordinary saved JSON without normalising strings, images or key order", async () => {
	const history: LhMessage[] = [
		{ ...mountLearner, content: [text("$L1, $$, é, 測試, 😀"), { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }] },
		{ ...assistant("answer", [text("A normal Unicode response — " + "🚲".repeat(600))]), errorMessage: undefined },
		{ id: "result", role: "toolResult", toolName: "grep", toolCallId: "call", content: [text("$undefined")],
			details: { z: "first", "10": "tenth", "2": "second", a: "last" }, isError: false, timestamp: 3 },
	];
	const seed = {
		messages: history,
		jobs: [{ id: "job-1", toolCallId: "call", kind: "research" as const, status: "running" as const, activity: "Reading the lesson", createdAt: "2026-01-01T00:00:00Z" }],
		modelDisplay: { model: { provider: "custom", id: "$fixture" }, levels: ["off", "low"] as const },
	};
	const saved = await Response.json(seed).json();
	const decoded = parseSessionSeed(serializeSessionSeed(seed));
	assert.deepEqual(decoded, saved);
	assert.equal(JSON.stringify(decoded), JSON.stringify(saved), "the seed keeps the same field order and optional fields as GET JSON");
});

for (const terminal of ["[DONE]", "turn-settled", "retry attach after EOF", "Stop and idle sync", "error and idle sync"] as const) {
	test(`an append-only read defers saved reasoning until ${terminal}`, async () => {
		const live = thoughtStep("wire");
		const saved = { ...live, id: "saved" };
		const steer = buildSubagentSteer({ id: "demo", kind: "demo", toolCallId: "call" }, { title: "Ready at turn start", html: "<p>Ready</p>", tested: true });
		const lead = [mountLearner, steer];
		const persisted = [...lead, saved];
		let record: LhMessage[] = [mountLearner];
		const wire = controlledWire();
		let attachments = 0;
		const model = new SessionModel({ chatId: "one", initialMessages: record, fetch: async url => {
			if (url === "/api/chats/one/stream") return ++attachments === 1 ? wire.response : new Response('data: {"type":"turn-settled"}\n\n');
			assert.equal(url, "/api/chats/one");
			return Response.json({ messages: record });
		} });
		const consumed = model.resumeStream(false, terminal !== "error and idle sync");
		wire.emit({ type: "message_start", message: live }, { type: "message_end", message: live });
		await setImmediate();
		assert.equal(model.status, "streaming");
		record = lead;
		await model.readRecord({ adoption: "append" });
		assert.deepEqual(model.getState().canonicalMessages, lead, "a turn-start demo is adopted while streaming");
		const pending = projectedMounts(model);
		assert.equal(pending.flatMap(group => group.thoughts).length, 1);
		record = persisted;
		const early = await model.readRecord({ adoption: "append" });
		assert.deepEqual(projectedMounts(model), pending, "the live group and its single thought keep their keys during the read");
		assert.deepEqual(model.getState().canonicalMessages, lead, "the saved step is still deferred");
		assert.equal(early, undefined, "a clipped snapshot cannot be returned as adopted truth");

		if (terminal === "[DONE]" || terminal === "turn-settled") {
			wire.emit(terminal === "[DONE]" ? terminal : { type: terminal });
			await consumed;
			assert.deepEqual(projectedMounts(model), pending, "the normal terminal handoff keeps the mount");
		} else if (terminal === "retry attach after EOF") {
			wire.close();
			await consumed;
		} else if (terminal === "Stop and idle sync") {
			model.stop();
			wire.close();
			await consumed;
			assert.ok(await model.readRecord(), "the idle full sync can adopt the deferred suffix after Stop");
		} else {
			wire.emit({ type: "error", errorText: "The stream failed." });
			wire.close();
			await consumed;
			assert.equal(model.status, "error");
			assert.ok(await model.readRecord(), "the idle full sync can adopt the deferred suffix after a failed stream");
		}
		assert.deepEqual(model.getState().nativeMessages, persisted);
		assert.equal(projectedMounts(model).flatMap(group => group.thoughts).length, 1);
	});
}

test("a turn-start read adopts write-ahead input and leading steers, not the saved turn suffix", async () => {
	const post = Promise.withResolvers<Response>();
	const written: LhMessage = { ...mountLearner, id: "write-ahead" };
	const steer = buildSubagentSteer({ id: "lead", kind: "demo", toolCallId: "previous" }, { title: "Earlier job", html: "<p>Ready</p>", tested: true });
	const step = { ...assistant("saved", [call("quiz")]), stopReason: "toolUse" } as const;
	const dependent: LhMessage = { role: "toolResult", id: "saved-tool", toolName: "quiz", toolCallId: "duplicate", content: [], details: null, isError: false, timestamp: 3 };
	const record = [written, steer, step, dependent];
	const model = new SessionModel({ chatId: "one", initialMessages: [], fetch: async url => {
		if (url === "/api/chat") return post.promise;
		if (url === "/api/chats/one/stream") return new Response('data: {"type":"turn-settled"}\n\n');
		assert.equal(url, "/api/chats/one");
		return Response.json({ messages: record });
	} });
	const sending = model.send({ type: "text", text: written.content as string });
	try {
		assert.equal(model.status, "submitted");
		assert.equal(model.getState().nativeMessages.length, 1, "the learner's input is optimistic");
		assert.equal(await model.readRecord({ adoption: "append" }), undefined);
		assert.deepEqual(model.getState().nativeMessages, [written, steer], "the learner input is absorbed, and only the leading steer is adopted");
	} finally {
		post.resolve(Response.json({ ok: true }));
		await sending;
	}
	assert.deepEqual(model.getState().nativeMessages, record, "reattaching after persistence still adopts the whole turn");
});

function compactablePracticeDismissal() {
	const pose = { ...assistant("practice-pose", [{ ...call("problem", { statement: "State the lemma." }), id: "previous-problem" }]), stopReason: "toolUse" } as const;
	const posed: LhMessage = { role: "toolResult", id: "posed", toolName: "problem", toolCallId: "previous-problem", content: [], details: null, isError: false, timestamp: 3 };
	const history = [mountLearner, pose, posed, newThinkingMessage("previous-problem", "I tried the direct argument.")];
	const initial = [...history, ...dismissAppends({ messages: history }, { type: "dismiss-problem", problemCallId: "previous-problem" })];
	const cut = newCompactionMarker("Earlier practice", { firstKeptMessageId: pose.id, tokensBefore: 100_000, at: new Date().toISOString() });
	return { initial, cut };
}

for (const pair of ["host dismissal", "host dismissal after compaction", "model conclude", "mismatched ack"] as const) {
	const adoptDismissal = pair === "host dismissal" || pair === "host dismissal after compaction";
	test(`an early read treats ${pair} as ${adoptDismissal ? "write-ahead input" : "terminal output"}`, async () => {
		const { initial, cut } = compactablePracticeDismissal();
		const beforeInput = pair === "host dismissal after compaction" ? [...initial, cut] : initial;
		const input = { type: "text", text: "Move on, please." } as const;
		const lead = inputAppends({ kind: "practice", messages: beforeInput }, input);
		assert.deepEqual(lead.map(m => m.role), ["assistant", "toolResult", "user"]);
		const [conclude, ack, learner] = lead;
		assert.ok(conclude?.role === "assistant" && ack?.role === "toolResult" && learner?.role === "user");
		if (pair === "model conclude") lead[0] = { ...conclude, api: "openai-completions", provider: "fixture", model: "fixture" };
		if (pair === "mismatched ack") lead[1] = { ...ack, toolCallId: "another-call" };
		const step = { ...assistant("saved", [call("quiz")]), stopReason: "toolUse" } as const;
		const result: LhMessage = { ...ack, id: "saved-tool", toolName: "quiz", toolCallId: "duplicate", details: null };
		const record = [...beforeInput, ...lead, step, result];
		const post = Promise.withResolvers<Response>();
		const model = new SessionModel({ chatId: "one", initialMessages: initial, fetch: async url => {
			if (url === "/api/chat") return post.promise;
			if (url === "/api/chats/one/stream") return new Response('data: {"type":"turn-settled"}\n\n');
			assert.equal(url, "/api/chats/one");
			return Response.json({ messages: record });
		} });
		const sending = model.send(input);
		try {
			assert.equal(model.status, "submitted");
			const provisional = model.getState().nativeMessages.at(-1);
			assert.notEqual(provisional?.id, learner.id);
			assert.equal(await model.readRecord({ adoption: "append" }), undefined);
			assert.deepEqual(model.getState().canonicalMessages, adoptDismissal ? [...beforeInput, ...lead] : initial);
			assert.equal(model.getState().nativeMessages.at(-1)?.id, adoptDismissal ? learner.id : provisional?.id);
		} finally {
			post.resolve(Response.json({ ok: true }));
			await sending;
		}
		assert.deepEqual(model.getState().nativeMessages, record, "terminal reconciliation adopts the entire saved snapshot");
	});
}

for (const variant of ["host dismissal", "new dismissal marker", "host dismissal after compaction", "missing retained boundary", "superseded compaction", "learner input after compaction", "steer before pair", "model conclude", "mismatched ack", "failed ack", "duplicate pair", "pair after learner input", "pair after a generated step"] as const) {
	test(`terminal-first reconciliation with ${variant} preserves only a proven Thinking mount`, async () => {
		const { initial, cut } = compactablePracticeDismissal();
		const beforeInput = variant === "host dismissal after compaction" ? [...initial, cut] : initial;
		const lead = inputAppends({ kind: "practice", messages: beforeInput }, { type: "text", text: "Move on, please." });
		const [conclude, ack, learner] = lead;
		assert.ok(conclude?.role === "assistant" && ack?.role === "toolResult" && learner?.role === "user");
		const live = thoughtStep("wire");
		const saved = { ...live, id: "saved" };
		let suffix: LhMessage[] = [...lead, saved];
		if (variant === "missing retained boundary") suffix.unshift(newCompactionMarker("Unresolved cut", { firstKeptMessageId: "absent", tokensBefore: 100_000, at: new Date().toISOString() }));
		if (variant === "superseded compaction") {
			suffix.unshift(cut);
			suffix.push(newCompactionMarker("Later cut", { firstKeptMessageId: learner.id, tokensBefore: 100_000, at: new Date().toISOString() }));
		}
		if (variant === "learner input after compaction") suffix = [cut, learner, conclude, ack, saved];
		if (variant === "steer before pair") suffix.unshift(buildSubagentSteer({ id: "lead", kind: "demo", toolCallId: "previous" }, { title: "Earlier job", html: "<p>Ready</p>", tested: true }));
		if (variant === "model conclude") suffix[0] = { ...conclude, api: "openai-completions", provider: "fixture", model: "fixture" };
		if (variant === "mismatched ack") suffix[1] = { ...ack, toolCallId: "another-call" };
		if (variant === "failed ack") suffix[1] = { ...ack, isError: true };
		if (variant === "duplicate pair") suffix = [conclude, ack, { ...conclude, id: "duplicate-conclude" }, { ...ack, id: "duplicate-ack" }, learner, saved];
		if (variant === "pair after learner input") suffix = [learner, conclude, ack, saved];
		if (variant === "pair after a generated step") suffix = [saved, conclude, ack, learner];
		const record = [...beforeInput, ...suffix];
		const base = variant === "new dismissal marker" ? initial.slice(0, -1) : initial;
		const model = new SessionModel({ chatId: "one", initialMessages: base, fetch: async url => {
			assert.equal(url, "/api/chats/one");
			return Response.json({ messages: record });
		} });
		const wire = controlledWire();
		const consumed = model.consumeStream(wire.response);
		wire.emit({ type: "message_start", message: live }, { type: "message_end", message: live });
		await setImmediate();
		assert.deepEqual(model.getState().canonicalMessages, base, "nothing has adopted the pair before terminal reconciliation");
		const thinkingMount = () => projectedMounts(model).find(group => group.thoughts.length > 0);
		const pending = thinkingMount();
		assert.ok(pending);
		wire.emit("[DONE]");
		await consumed;
		assert.deepEqual(model.getState().canonicalMessages, record);
		const settled = thinkingMount();
		assert.ok(settled);
		if (variant === "host dismissal" || variant === "new dismissal marker" || variant === "host dismissal after compaction") assert.deepEqual(settled, pending);
		else {
			assert.notEqual(settled.group, pending.group);
			assert.notDeepEqual(settled.thoughts, pending.thoughts);
		}
	});
}

test("a mid-turn refresh cannot erase evidence that the prefix was rewritten", async () => {
	const live = thoughtStep("wire");
	const rewritten = { ...mountLearner, content: "Different question, same ID." };
	let record: LhMessage[] = [rewritten];
	const model = new SessionModel({ chatId: "one", initialMessages: [mountLearner], fetch: async () => Response.json({ messages: record }) });
	const wire = controlledWire();
	const consumed = model.consumeStream(wire.response);
	wire.emit({ type: "message_start", message: live }, { type: "message_end", message: live });
	await setImmediate();
	const pending = projectedMounts(model).at(-1);
	await model.readRecord({ adoption: "append" });
	assert.deepEqual(model.getState().canonicalMessages, [mountLearner]);
	record = [rewritten, { ...live, id: "saved" }];
	wire.emit("[DONE]");
	await consumed;
	assert.deepEqual(model.getState().nativeMessages, record);
	assert.notDeepEqual(projectedMounts(model).at(-1), pending, "the same-ID rewrite cannot turn into a proven append");
});

test("a clipped append cannot supersede an already issued terminal read", async () => {
	const live = thoughtStep("wire");
	const saved = { ...live, id: "saved" };
	const terminalRead = Promise.withResolvers<Response>();
	const terminalStarted = Promise.withResolvers<void>();
	let reads = 0;
	const model = new SessionModel({ chatId: "one", initialMessages: [mountLearner], fetch: async () => {
		if (++reads === 1) { terminalStarted.resolve(); return terminalRead.promise; }
		return Response.json({ messages: [mountLearner, saved] });
	} });
	const wire = controlledWire();
	const consumed = model.consumeStream(wire.response);
	wire.emit({ type: "message_start", message: live }, { type: "message_end", message: live });
	await setImmediate();
	const pending = projectedMounts(model);
	wire.emit("[DONE]");
	await terminalStarted.promise;
	try {
		assert.equal(await model.readRecord({ adoption: "append" }), undefined);
		assert.equal(model.getState().reconciliation, "syncing", "only full reconciliation establishes authority");
		assert.deepEqual(projectedMounts(model), pending);
	} finally {
		terminalRead.resolve(Response.json({ messages: [mountLearner, saved] }));
		await consumed;
	}
	assert.equal(model.getState().reconciliation, "ready");
	assert.deepEqual(model.getState().nativeMessages, [mountLearner, saved]);
	assert.deepEqual(projectedMounts(model), pending);
});

function adoptedThought() {
	const model = new SessionModel({ chatId: "one", initialMessages: [mountLearner] });
	const live = thoughtStep("wire");
	emitCompleted(model, live);
	const pending = projectedMounts(model).at(-1)!;
	const saved = { ...live, id: "saved" };
	model.setMessages([mountLearner, saved]);
	assert.deepEqual(projectedMounts(model).at(-1), pending, "the fixture adopted the live mount");
	return { model, saved, pending };
}

test("a compaction cut at an adopted assistant gets its own React group key", () => {
	const { model, saved, pending } = adoptedThought();
	const cut = newCompactionMarker("Summary", { firstKeptMessageId: saved.id, tokensBefore: 100_000, at: "fixture" });
	model.adoptRecord([mountLearner, saved, cut]);
	const projected = projectedMounts(model);
	assert.deepEqual(projected.map(view => view.role), ["user", "user", "assistant", "user"]);
	assert.equal(new Set(projected.map(view => view.group)).size, projected.length, "the cut must not claim the assistant's group key");
	assert.deepEqual(projected[2], pending, "the assistant retains its original mount");
});

test("a playable demo at the real compaction cut keeps its own live-to-saved group key", () => {
	const demo = buildSubagentSteer({ kind: "demo", id: "demo", toolCallId: "make-demo" }, {
		title: "Example demo", html: "<!doctype html><p>Example</p>", tested: true,
	});
	// The tail is just under the production keep budget; the model-visible
	// demo return crosses it and is a valid cut candidate in its own right.
	const reply = assistant("reply", [text("word".repeat(KEEP_RECENT_TOKENS - 1))]);
	const history = [mountLearner, demo, reply];
	const cutIndex = compactionCutIndex(history);
	assert.equal(history[cutIndex]?.id, demo.id);
	const cut = newCompactionMarker("Summary", { firstKeptMessageId: history[cutIndex]!.id, tokensBefore: 150_001, at: "fixture" });
	const model = new SessionModel({ chatId: "one", initialMessages: [mountLearner] });
	model.applyWireEvent({ type: "message_start", message: demo });
	const live = projectedMounts(model).at(-1)!;
	assert.equal(live.group, JSON.stringify(["demo", demo.id]));
	model.setMessages([...history, cut]);
	const projected = projectedMounts(model);
	assert.deepEqual(projected.map(view => view.role), ["user", "user", "user", "assistant", "user"]);
	assert.equal(new Set(projected.map(view => view.group)).size, projected.length, "the cut must not claim the demo's React key");
	assert.deepEqual(projected[2], live, "a real demo keeps its mount across stream and record");
});

test("a same-ID rewritten prefix cannot adopt a new live mount", () => {
	const model = new SessionModel({ chatId: "one", initialMessages: [mountLearner] });
	const live = thoughtStep("wire");
	emitCompleted(model, live);
	const pending = projectedMounts(model).at(-1)!;
	model.setMessages([{ ...mountLearner, content: "A different question." }, { ...live, id: "saved" }]);
	const saved = projectedMounts(model).at(-1)!;
	assert.notEqual(saved.group, pending.group);
	assert.notDeepEqual(saved.thoughts, pending.thoughts);
});

for (const refresh of ["adoptRecord", "setMessages"] as const) test(`${refresh}: a rewritten saved assistant cannot inherit its old mount`, () => {
	const { model, saved, pending } = adoptedThought();
	model[refresh]([mountLearner, thoughtStep(saved.id, "A replacement thought.")]);
	const replacement = projectedMounts(model).at(-1)!;
	assert.notEqual(replacement.group, pending.group);
	assert.notDeepEqual(replacement.thoughts, pending.thoughts);
});

test("duplicate wire IDs cannot prove which completed assistant occurrences were saved", () => {
	const model = new SessionModel({ chatId: "one", initialMessages: [mountLearner] });
	emitCompleted(model, thoughtStep("repeat"));
	emitCompleted(model, thoughtStep("repeat"));
	const pending = projectedMounts(model).at(-1)!;
	assert.equal(pending.thoughts.length, 2);
	model.setMessages([mountLearner, thoughtStep("first"), thoughtStep("second")]);
	const saved = projectedMounts(model).at(-1)!;
	assert.notEqual(saved.group, pending.group);
	assert.notDeepEqual(saved.thoughts, pending.thoughts);
});

test("an unfinished live assistant makes the whole suffix unverified", () => {
	const model = new SessionModel({ chatId: "one", initialMessages: [mountLearner] });
	const first = thoughtStep("first", "A completed thought.");
	emitCompleted(model, first);
	model.applyWireEvent({ type: "message_start", message: thoughtStep("unfinished") });
	const pending = projectedMounts(model).at(-1)!;
	model.setMessages([mountLearner, { ...first, id: "saved" }]);
	const saved = projectedMounts(model).at(-1)!;
	assert.notEqual(saved.group, pending.group);
	assert.notEqual(saved.thoughts[0], pending.thoughts[0]);
});

test("text capture reads visible host text only, not attributes, hidden disclosures or embedded renderers", () => {
	const { document } = parseHTML(`<html><body><div class="row"><div><div data-transcript-entry-text data-raw="PRIVATE_RAW">
		<p><a href="PRIVATE_DESTINATION">An <em>ordinary</em> link</a><button title="PRIVATE_CITATION">PRIVATE_BUTTON</button></p>
		<div hidden>PRIVATE_HIDDEN</div><div aria-hidden="true">PRIVATE_ARIA</div><div class="sr-only">PRIVATE_SR</div>
		<div style="visibility:hidden">PRIVATE_CSS</div><template>PRIVATE_TEMPLATE</template>
		<p>Next<br>line <span class="katex" data-tex="PRIVATE_TEX">PRIVATE_MATH</span></p>
		<div data-selection-markdown="PRIVATE_SOURCE">PRIVATE_ATOMIC_DOM</div><div data-plugin-renderer><p>PRIVATE_PLUGIN</p></div>
		<details><summary>Visible heading</summary><p>PRIVATE_COLLAPSED</p></details>
	</div></div><p>PRIVATE_NEIGHBOR</p></div></body></html>`);
	const previous = Object.getOwnPropertyDescriptor(globalThis, "getComputedStyle");
	Object.defineProperty(globalThis, "getComputedStyle", { configurable: true, value: (element: HTMLElement) => element.style });
	try {
		const captured = readTranscriptEntryText(document.querySelector<HTMLElement>(".row")!);
		assert.ok(captured);
		assert.doesNotMatch(captured, /PRIVATE/);
		assert.match(captured, /^An ordinary link\s+Next\nline\s+Visible heading$/);
	} finally {
		if (previous) Object.defineProperty(globalThis, "getComputedStyle", previous);
		else Reflect.deleteProperty(globalThis, "getComputedStyle");
	}
});

test("text capture reads the real host safety-link label but not link controls or math fallback source", () => {
	const markdown = "Visible **tutor** prose and a [public *link*](https://example.invalid/PRIVATE_URL).\n\n$\\text{PRIVATE_TEX}$\n\n$\\text{PRIVATE\\_RENDERED}$\n\n[reference]: https://example.invalid/PRIVATE_REFERENCE";
	const markup = renderToStaticMarkup(<MessageResponse mode="static">{markdown}</MessageResponse>);
	const { document } = parseHTML(`<html><body><div class="row"><div data-transcript-entry-text>${markup}
		<button type="button" data-streamdown="link" data-incomplete="true">PRIVATE_PENDING_LINK</button>
		<button type="button" data-streamdown="link" data-incomplete="false" hidden>PRIVATE_HIDDEN_LINK</button>
		<button type="button">PRIVATE_GENERIC_CONTROL</button>
		<code class="language-math math-inline">PRIVATE_UNRENDERED_TEX</code>
		<pre><code class="language-math math-display">PRIVATE_UNRENDERED_DISPLAY_TEX</code></pre>
	</div></div></body></html>`);
	const label = document.querySelector('button[data-streamdown="link"][data-incomplete="false"]')!;
	assert.equal(label.textContent, "public link");
	assert.match(document.querySelector(".katex-error")!.textContent!, /PRIVATE_TEX/);
	assert.match(document.querySelector(".katex[data-tex]")!.getAttribute("data-tex")!, /RENDERED/);
	label.setAttribute("aria-label", "PRIVATE_ARIA_LABEL");
	label.setAttribute("title", "PRIVATE_LINK_TITLE");
	label.insertAdjacentHTML("beforeend", '<span hidden>PRIVATE_HIDDEN_LABEL</span><span role="tooltip">PRIVATE_TOOLTIP</span><span role="dialog">PRIVATE_DIALOG</span>');
	assert.equal(readTranscriptEntryText(document.querySelector<HTMLElement>(".row")!), "Visible tutor prose and a public link.");
});

test("production Chat admits real transcript rows and isolates a scoped refresh from its content and neighbors", async () => {
	const messages: LhMessage[] = [
		{ id: "learner", role: "user", timestamp: 1, content: "My synthetic question." },
		assistant("lesson", [text("Visible **tutor** prose."), { type: "thinking", thinking: "PRIVATE_REASONING" }, call("read", { path: "test.txt" }), call("read", { path: "test2.txt" }), text("  ")]),
		{ id: "context", role: "custom", customType: "compaction", display: true, content: "PRIVATE_SUMMARY", timestamp: 6, details: { firstKeptMessageId: "lesson", tokensBefore: 3000, at: "fixture" } },
		{ id: "before-pending", role: "user", timestamp: 7, content: "A separate segment." },
		{ ...assistant("pending", [{ type: "thinking", thinking: "A short step." }, { type: "toolCall", id: "question", name: "quiz", arguments: { type: "predict", question: "Choose a result", options: [{ label: "One", value: "one" }, { label: "Two", value: "two" }], correctAnswer: "one", explanation: "PRIVATE_DOCK" } }]), stopReason: "toolUse" },
		...["next", "after-next"].map((id): LhMessage => ({ id, role: "custom", customType: "practice-next", content: "", display: true, timestamp: 7, details: {} })),
	];
	let renders = 0;
	const TrackedChat = new Proxy(Chat, { apply(target, self, args) { renders++; return Reflect.apply(target, self, args); } });
	const tree = <TrackedChat chatId="one" title="Synthetic transcript" initialMessages={messages} />;
	const seen: PluginTranscriptEntryActionContext[] = [], inspected: PluginTranscriptEntry[] = [], other: string[] = [];
	const observed: string[] = [];
	let changed: string | undefined, handle!: PluginTranscriptEntryActionRegistration;
	const f = await mountPluginChrome({ activate(ctx) {
		handle = ctx.registerTranscriptEntryAction({ id: "inspect", button(entry) {
			inspected.push(entry);
			return { label: entry.id === changed ? "Updated" : `Inspect ${entry.kind}` };
		}, run(context) { seen.push(context); } });
		ctx.registerTranscriptEntryAction({ id: "silent", button(entry) { other.push(entry.id); return null; }, run() {} });
	} }, tree, {
		strictMode: true, pathname: "/chat/one", prepareDom(dom) {
			const restore: (() => void)[] = [];
			function set(object: object, key: string, descriptor: PropertyDescriptor) {
				const old = Object.getOwnPropertyDescriptor(object, key);
				Object.defineProperty(object, key, { configurable: true, ...descriptor });
				restore.push(() => { if (old) Object.defineProperty(object, key, old); else Reflect.deleteProperty(object, key); });
			}
			set(dom.window, "location", { value: new URL("http://fixture/chat/one") });
			set(dom.window, "localStorage", { value: { getItem: () => null, setItem() {} } });
			const notice = '[data-testid="practice-next-line"]';
			set(dom.window.HTMLElement.prototype, "offsetHeight", { get(this: HTMLElement) {
				if (this.closest(".lh-transcript-action-entry")?.querySelector(notice)) return this.matches(".lh-transcript-action-rail") ? 15 : 24;
				return 64;
			} });
			set(dom.window.HTMLElement.prototype, "getBoundingClientRect", { value(this: HTMLElement) {
				// Use the measured 24px native target and 15px notice height with a 9px seam.
				const item = this.closest(".lh-transcript-action-entry")?.querySelector(notice);
				const index = item ? Array.from(dom.document.querySelectorAll(notice)).indexOf(item) : -1;
				const bottom = index >= 0 ? 501 + index * 25 : 492;
				const height = this.matches(".lh-transcript-action-rail") && index >= 0 ? 15 : 24;
				return { x: 605, y: bottom - height, width: 24, height, left: 605, top: bottom - height, right: 629, bottom };
			} });
			// LinkeDOM has no viewport measurements. Give the virtual scroller
			// enough space to cover every row in this plugin/action fixture.
			const isScroller = (node: HTMLElement) => node.firstElementChild?.firstElementChild?.hasAttribute("data-session-find-root");
			set(dom.window.HTMLElement.prototype, "clientHeight", { get(this: HTMLElement) { return isScroller(this) ? 1_200 : this.offsetHeight; } });
			set(dom.window.HTMLElement.prototype, "clientWidth", { get(this: HTMLElement) { return isScroller(this) ? 900 : 64; } });
			set(dom.window.HTMLElement.prototype, "scrollHeight", { get(this: HTMLElement) { return this.clientHeight; } });
			set(dom.window.HTMLElement.prototype, "scrollTop", { value: 0, writable: true });
			set(dom.window.HTMLElement.prototype, "offsetWidth", { get(this: HTMLElement) { return this.clientWidth; } });
			set(dom.window.HTMLElement.prototype, "getAnimations", { value: () => [] });
			set(globalThis, "ResizeObserver", { value: class {
				observe(node: HTMLElement) { if (node.classList.contains("lh-transcript-action-rail")) observed.push(node.parentElement?.className ?? ""); }
				unobserve() {} disconnect() {}
			} });
			return () => restore.reverse().forEach(fn => fn());
		}, fetch: async input => {
			const url = String(input);
			if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
			if (url === "/api/settings") return Response.json({});
			if (url === "/api/chats/one") return Response.json({ id: "one", messages });
			if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
			if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: false });
			assert.fail(`Unexpected fixture request: ${url}`);
		},
	});
	try {
		const column = f.document.querySelector<HTMLElement>("[data-session-find-root]")!;
		const tutor = column.querySelector<HTMLElement>('[data-source-message-id="lesson"]:not([data-transcript-anchor])')!;
		const row = tutor.closest<HTMLElement>(".lh-transcript-action-entry")!;
		const button = row.querySelector<HTMLButtonElement>("[data-transcript-plugin-action]")!;
		assert.ok(button);
		assert.equal(f.document.querySelectorAll('[data-testid="question-dock"] [data-transcript-plugin-action]').length, 0);
		assert.equal(column.querySelectorAll('[data-transcript-anchor] [data-transcript-plugin-action]').length, 0);
		assert.equal(column.querySelectorAll('[aria-label="Inspect tool"]').length, 2);
		assert.equal(column.querySelectorAll('[aria-label="Inspect thinking"]').length, 2);
		assert.equal(column.querySelectorAll('[aria-label="Inspect notice"]').length, 4);
		assert.ok(observed.length >= 7);
		const baseline = renders;
		await f.click(button);
		assert.equal(seen[0]?.text, "Visible tutor prose.");
		assert.equal(seen[0]?.entry.author, "tutor");
		assert.deepEqual(Object.keys(seen[0]!.entry).sort(), ["author", "id", "kind", "sessionId", "streaming"]);
		assert.ok(Object.isFrozen(seen[0]!.entry));
		changed = seen[0]!.entry.id;
		inspected.length = other.length = 0;
		await act(async () => handle.refresh(changed));
		assert.ok(inspected.length > 0);
		assert.deepEqual(new Set(inspected.map(entry => entry.id)), new Set([changed]));
		assert.deepEqual(other, []);
		assert.equal(renders, baseline);
		assert.equal(row.querySelector('[aria-label="Updated"]'), button);
		assert.equal(tutor.parentElement, row);
		await f.click(column.querySelector<HTMLButtonElement>('[aria-label="Inspect thinking"]')!);
		assert.equal(seen[1]?.entry.kind, "thinking");
		assert.equal("text" in seen[1]!, false);
		row.setAttribute("inert", "");
		await f.click(button);
		assert.equal(seen.length, 2, "covered rows remain ineligible even with a retained event target");
		row.removeAttribute("inert");
		const [firstNotice, nextNotice] = column.querySelectorAll<HTMLElement>('[data-testid="practice-next-line"]');
		const native = column.querySelector<HTMLButtonElement>('[data-side-segment-id="pending"]');
		assert.ok(native, `Expected pending dock anchor; got ${Array.from(column.querySelectorAll("[data-side-segment-id]")).map(button => button.getAttribute("data-side-segment-id")).join(", ")}`);
		const trigger = firstNotice!.parentElement!.querySelector<HTMLButtonElement>("[data-transcript-action-trigger]")!;
		assert.ok(native.hasAttribute("data-shared-dock-action"));
		assert.equal(nextNotice!.parentElement!.querySelector("[data-transcript-action-trigger]"), null);
		assert.ok(nextNotice!.parentElement!.querySelector("[data-transcript-plugin-action]"));
		await f.click(trigger);
		const menu = f.document.querySelector('[data-testid="transcript-action-menu"]')!;
		const [nativeItem, pluginItem] = menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
		assert.equal(nativeItem?.textContent, "Ask a side question");
		assert.equal(pluginItem?.textContent, "Inspect notice");
		await f.click(pluginItem!);
		assert.equal(seen[2]?.entry.kind, "notice");
		assert.equal("text" in seen[2]!, false);
		await act(async () => handle.dispose());
		assert.equal(native.hasAttribute("data-shared-dock-action"), false);
		assert.equal(firstNotice!.parentElement!.querySelector("[data-transcript-action-trigger]"), null);
		assert.equal(seen[0]?.signal.aborted, true);
		assert.equal(row.querySelector('[data-transcript-plugin-action]'), null);
		assert.equal(tutor.parentElement, row);
		assert.ok(tutor.isConnected);
		assert.equal(column.querySelectorAll(".lh-transcript-action-rail").length, 2, "only the native side rails are still mounted");
	} finally { await f.close(); }
});

test("Session structure reveals an unmounted opening request before navigating", async () => {
	const messages: LhMessage[] = [
		{ id: "opening", role: "user", timestamp: 1, content: "Opening request to reveal" },
		...Array.from({ length: 120 }, (_, i) => assistant(`step-${i}`, [text(`A later passage ${i}.`)])),
	];
	const f = await mountPluginChrome({ activate() {} },
		<Chat chatId="one" title="Structure virtual jump" initialMessages={messages} />, {
		pathname: "/chat/one",
		prepareDom(dom) {
			const changes: (() => void)[] = [];
			const define = (object: object, key: string, descriptor: PropertyDescriptor) => {
				const saved = Object.getOwnPropertyDescriptor(object, key);
				Object.defineProperty(object, key, { configurable: true, ...descriptor });
				changes.push(() => { if (saved) Object.defineProperty(object, key, saved); else Reflect.deleteProperty(object, key); });
			};
			define(dom.window, "location", { value: new URL("http://fixture/chat/one") });
			define(dom.window, "localStorage", { value: { getItem: () => null, setItem() {} } });
			const proto = dom.window.HTMLElement.prototype;
			define(proto, "offsetWidth", { get(this: HTMLElement) { return this.clientWidth; } });
			define(proto, "offsetHeight", { value: 64 });
			define(proto, "clientHeight", { value: 350 });
			define(proto, "scrollHeight", { value: 4500 });
			define(proto, "scrollTop", { value: 3750, writable: true });
			define(proto, "clientTop", { value: 0 });
			define(proto, "scrollTo", { value(this: HTMLElement, options: ScrollToOptions) {
				if (typeof options.top === "number") this.scrollTop = options.top;
				this.dispatchEvent(new dom.window.Event("scroll"));
			} });
			define(proto, "getAnimations", { value: () => [] });
			define(dom.window, "requestAnimationFrame", { value: globalThis.requestAnimationFrame });
			define(globalThis, "ResizeObserver", { value: class { observe() {} unobserve() {} disconnect() {} } });
			return () => changes.reverse().forEach(fn => fn());
		},
		fetch: async input => {
			const url = String(input);
			if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
			if (url === "/api/settings") return Response.json({});
			if (url === "/api/chats/one") return Response.json({ id: "one", messages });
			if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
			if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: false });
			assert.fail(`Unexpected fixture request: ${url}`);
		},
	});
	try {
		const opening = () => f.document.querySelector('[data-testid="user-message"]');
		assert.equal(opening(), null, "opening is initially outside the mounted transcript window");
		await f.click(f.document.querySelector<HTMLButtonElement>('[data-testid="session-structure-chip"]')!);
		const destination = f.document.querySelector<HTMLButtonElement>('[aria-label="You: Opening request to reveal"]');
		assert.ok(destination, "the structure panel includes the unmounted request");
		await f.click(destination);
		for (let i = 0; i < 10 && !opening(); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
		assert.match(opening()?.textContent ?? "", /Opening request to reveal/);
		await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
		assert.ok(opening()?.closest("[data-source-arrival]"), "the exact revealed row receives the arrival flash");
	} finally { await f.close(); }
});
