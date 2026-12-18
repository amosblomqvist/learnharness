// Real lesson route, Pi SDK serialization and desktop admission; all transport is closed.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test, type TestContext } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { NativeSubscriptionSnapshot } from "../src/core/contracts/subscriptions.ts";

assert.equal(process.env.NODE_ENV, "test");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-follow-provider-matrix-"));
const previousEnv = process.env;
process.env = {
	NODE_ENV: "test",
	HOME: scratch,
	USERPROFILE: scratch,
	LH_DATA_DIR: path.join(scratch, "data"),
	LH_AUTH_FILE: path.join(scratch, "auth.json"),
	// Ambient credentials are deliberately distinct from subscription credentials.
	OPENAI_API_KEY: "sk-fixture-openai-api-key-only-for-local-validation",
	XAI_API_KEY: "xai-fixture-xai-api-key-only-for-local-validation",
	OPENROUTER_API_KEY: "fixture-openrouter-decoy",
	COPILOT_GITHUB_TOKEN: "fixture-copilot-decoy",
};
fs.writeFileSync(process.env.LH_AUTH_FILE!, "{}");

const realFetch = globalThis.fetch;
const closed: typeof fetch = async () => { throw new Error("Offline test: unexpected transport."); };
let dispatch = closed;
globalThis.fetch = (input, init) => dispatch(input, init);
after(() => {
	globalThis.fetch = realFetch;
	process.env = previousEnv;
	fs.rmSync(scratch, { recursive: true, force: true });
});

const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { newUserMessage, needsContinuation, pendingQuestionOf, userFacingTextOf } = await import("../src/core/native-messages.ts");
const { piModels } = await import("../src/agent/models.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");

const quiz = {
	type: "check", nodeId: "parity", question: "Which number is even?",
	options: [{ label: "4", value: "four" }, { label: "5", value: "five" }],
	correctAnswer: "four", explanation: "Four is twice two.",
};
const feedback = "Doubling an integer produces an even number.";
const optionalQuiz = {
	...quiz, type: "predict", question: "What happens when you double seven?",
	options: [{ label: "14", value: "fourteen" }, { label: "15", value: "fifteen" }],
	correctAnswer: "fourteen", explanation: "Seven plus seven is fourteen.",
};
const omittedQuestion = /NO_QUESTION|Your feedback is already visible/;
function seed(provider: string, model: string) {
	const { id } = chatStore.createChat("Offline provider fixture");
	chatStore.saveSettings(id, { model: { provider, id: model } });
	chatStore.saveTree(id, { nodes: [{ id: "parity", title: "Parity" }], edges: [], version: 1 });
	chatStore.saveMessages(id, [
		newUserMessage("Teach me parity."),
		{ ...fauxAssistantMessage(fauxToolCall("probe_done", {}, { id: "probe" }), { stopReason: "toolUse" }), id: "probe-call" },
		{ id: "probe-result", role: "toolResult", toolCallId: "probe", toolName: "probe_done", content: [], details: { ok: true }, isError: false, timestamp: 1 },
		{ ...fauxAssistantMessage(fauxToolCall("quiz", quiz, { id: "previous" }), { stopReason: "toolUse" }), id: "prior-quiz" },
	]);
	return id;
}

function modelSse(text: string | null, i: number): Response {
	const out = text === null
		? { type: "function_call", id: "fc_follow", call_id: "call_follow", name: "quiz", arguments: JSON.stringify(optionalQuiz), status: "completed" }
		: { type: "message", id: "msg_fixture_" + i, role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] };
	const events = [
		{ type: "response.created", response: { id: "resp_fixture_" + i, status: "in_progress" } },
		{ type: "response.output_item.added", output_index: 0, item: { ...out, status: "in_progress", ...(text === null ? { arguments: "" } : { content: [] }) } },
		text === null ? { type: "response.function_call_arguments.delta", output_index: 0, delta: JSON.stringify(optionalQuiz) } : { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text },
		{ type: "response.output_item.done", output_index: 0, item: out },
		{ type: "response.completed", response: { id: "resp_fixture_" + i, status: "completed", output: [out], usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 } } },
	];
	return new Response(events.map(event => "data: " + JSON.stringify(event) + "\n\n").join(""), { headers: { "content-type": "text/event-stream" } });
}

async function submit(id: string, build?: Parameters<typeof handleChatRequest>[1]) {
	const answer = { kind: "quiz", questionText: quiz.question, answers: [], dontKnow: true, answeredAt: "2026-01-01T00:00:00Z" };
	const response = await handleChatRequest(new Request("http://fixture.invalid/api/chat", {
		method: "POST", body: JSON.stringify({ chatId: id, input: { type: "answer", toolCallId: "previous", answer } }),
	}), build);
	const turn = runningTurn(id);
	const wire = turn ? await new Response(turn.subscribe()).text() : "";
	const saved = chatStore.getChat(id)!;
	return { status: response.status, wire, saved, pending: pendingQuestionOf(saved.messages),
		prose: saved.messages.flatMap(m => m.role === "assistant" ? userFacingTextOf(m.content) : []) };
}

type RequestTrace = { method: string; url: string; authorization: string | null; organization: string | null; project: string | null; redirect: string; body: Record<string, unknown> };
function traceRequests(t: TestContext, origin: string, respond: (round: number) => Response, endpoint = "/v1/responses") {
	const trace: RequestTrace[] = [];
	t.after(() => { dispatch = closed; });
	dispatch = async (input, init) => {
		const r = new Request(input, init);
		const url = new URL(r.url);
		trace.push({ method: r.method, url: r.url, authorization: r.headers.get("authorization"),
			organization: r.headers.get("openai-organization"), project: r.headers.get("openai-project"),
			redirect: r.redirect, body: await r.json().catch(() => ({})) });
		if (url.origin !== origin || url.pathname !== endpoint) throw new Error("Offline test: unexpected URL.");
		return respond(trace.length);
	};
	return trace;
}

function assertPersisted(result: Awaited<ReturnType<typeof submit>>, questionPosed: boolean, calls: number | undefined) {
	assert.equal(result.status, 200);
	assert.deepEqual(result.prose, [feedback]);
	assert.equal(!!result.pending, questionPosed);
	assert.equal(needsContinuation(result.saved.messages), false);
	assert.equal(result.saved.messages.filter(m => m.role === "toolResult" && m.toolCallId === "previous").length, 1);
	assert.doesNotMatch(result.wire + JSON.stringify(result.saved.messages), omittedQuestion);
	if (calls !== undefined) assert.equal(result.saved.turns?.at(-1)?.steps.length, calls);
}

function declaredFunctions(x: unknown): string[] {
	if (Array.isArray(x)) return x.flatMap(declaredFunctions);
	if (!x || typeof x !== "object") return [];
	const r = x as Record<string, unknown>;
	if (r.type === "function" && typeof r.name === "string") return [r.name];
	return Object.values(r).flatMap(declaredFunctions);
}

const direct = [
	{ provider: "openai", key: "OPENAI_API_KEY", model: "gpt-4o-mini", origin: "https://api.openai.com" },
	{ provider: "xai", key: "XAI_API_KEY", model: "grok-4.3", origin: "https://api.x.ai" },
] as const;
for (const spec of direct) {
	for (const fixture of ["pose", "declined", "rotated", "removed", "oauth", "bogus key", "rate limited", "model changed"] as const) {
		test(spec.provider + " native answer follow-up: " + fixture, { timeout: 5000 }, async t => {
			assert.ok(piModels().getModel(spec.provider, spec.model), "test must use the installed SDK model");
			const initial = process.env[spec.key]!;
			t.after(() => { process.env[spec.key] = initial; });
			// A stored OAuth credential can win over an ambient API key. Replace only
			// the public resolver result; keep the actual SDK serializer and route.
			if (fixture === "bogus key") process.env[spec.key] = "fixture-resolves-but-is-not-a-direct-key";
			if (fixture === "oauth") {
				const models = piModels(), prior = models.getAuth.bind(models);
				t.mock.method(models, "getAuth", async (...args: Parameters<typeof prior>) => {
					const id = typeof args[0] === "string" ? args[0] : args[0].provider;
					return id === spec.provider ? { source: "OAuth", auth: { apiKey: "fixture-oauth-only" } } : prior(...args);
				});
			}
			const id = seed(spec.provider, spec.model);
			const trace = traceRequests(t, spec.origin, round => {
				if (round !== 1) {
					if (fixture === "rate limited") return new Response('{"error":{"message":"test rate limit"}}', {
						status: 429, headers: { "content-type": "application/json", "retry-after": "0" },
					});
					return modelSse(fixture === "declined" ? "NO_QUESTION" : null, round);
				}
				if (fixture === "rotated") process.env[spec.key] = initial + "-replacement";
				if (fixture === "removed") delete process.env[spec.key];
				if (fixture === "model changed") chatStore.saveSettings(id, { model: { provider: spec.provider, id: spec.provider === "openai" ? "gpt-4.1-mini" : "grok-4.5" } });
				return modelSse(feedback, round);
			});
			const result = await submit(id);
			const extra = fixture === "pose" || fixture === "declined" || fixture === "rate limited";
			// A refused HTTP attempt may or may not report billable usage. The
			// number of outgoing attempts below is the important guarantee.
			assertPersisted(result, fixture === "pose", fixture === "rate limited" ? undefined : extra ? 2 : 1);
			assert.equal(trace.length, extra ? 2 : 1);
			for (const request of trace) {
				assert.equal(request.method, "POST");
				assert.equal(request.url, spec.origin + "/v1/responses");
				assert.equal(request.authorization, "Bearer " + (fixture === "oauth" ? "fixture-oauth-only" : fixture === "bogus key" ? "fixture-resolves-but-is-not-a-direct-key" : initial));
				assert.equal(request.body.model, spec.model);
			}
			assert.doesNotMatch(JSON.stringify(trace[0]!.body), omittedQuestion);
			if (extra) {
				const request = trace[1]!;
				assert.match(JSON.stringify(request.body), omittedQuestion);
				assert.equal(request.redirect, "error");
				assert.equal(request.body.store, false);
				assert.equal(request.body.stream, true);
				assert.equal(request.body.previous_response_id == null && request.body.conversation == null, true);
				const input = request.body.input as Array<{ type?: string; tools?: unknown }>;
				const declarations = [...declaredFunctions(request.body.tools), ...input.filter(i => i.type === "additional_tools").flatMap(i => declaredFunctions(i.tools))];
				assert.deepEqual(declarations, ["quiz"]);
			}
		});
	}

	test(spec.provider + " without its key cannot dispatch using another provider", async t => {
		const key = process.env[spec.key]!;
		delete process.env[spec.key];
		t.after(() => { process.env[spec.key] = key; });
		const trace = traceRequests(t, spec.origin, () => { throw new Error("must not dispatch"); });
		const result = await submit(seed(spec.provider, spec.model));
		assert.equal(result.status, 503);
		assert.equal(trace.length, 0);
		assert.equal(result.saved.messages.length, 4, "refusal leaves the previous question untouched");
		assert.equal(result.pending?.toolCallId, "previous");
	});
}

test("a caller-supplied OpenAI engine without the native route capability is not enough", { timeout: 5000 }, async () => {
	const model = piModels().getModel("openai", "gpt-4o-mini")!;
	const fake = createFauxCore({ provider: "openai" });
	fake.setResponses([fauxAssistantMessage(feedback), fauxAssistantMessage(fauxToolCall("quiz", optionalQuiz, { id: "never" }), { stopReason: "toolUse" })]);
	let streams = 0;
	const id = seed("openai", model.id);
	const result = await submit(id, opts => createTeacherAgent({ chatId: id, chatStore, jobStore, spawn: () => {} }, {
		...opts, engine: { model, streamFn: (selected, ctx, options) => {
			streams++;
			return fake.streamSimple(selected, ctx, options);
		} },
	}));
	assertPersisted(result, false, 1);
	assert.equal(streams, 1);
});

for (const key of ["OPENAI_ORG_ID", "OPENAI_PROJECT_ID"] as const) {
	test("OpenAI stops the optional check when " + key + " changes", { timeout: 5000 }, async t => {
		const previous = process.env[key];
		process.env[key] = "fixture-primary-scope";
		t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
		const trace = traceRequests(t, "https://api.openai.com", round => {
			process.env[key] = "fixture-replacement-scope";
			return modelSse(round === 1 ? feedback : null, round);
		});
		const result = await submit(seed("openai", "gpt-4o-mini"));
		assert.equal(trace.length, 1, "late authority change must be rejected before the second transport attempt");
		assert.equal(key === "OPENAI_ORG_ID" ? trace[0]!.organization : trace[0]!.project, "fixture-primary-scope");
		assertPersisted(result, false, 1);
	});
}

for (const spec of direct) {
	test(spec.provider + " will not run the optional check through a credential-supplied lookalike endpoint", { timeout: 5000 }, async t => {
		const origin = spec.origin + ".fixture.invalid";
		const models = piModels(), prior = models.getAuth.bind(models);
		t.mock.method(models, "getAuth", async (...args: Parameters<typeof prior>) => {
			const id = typeof args[0] === "string" ? args[0] : args[0].provider;
			const result = await prior(...args);
			return id === spec.provider && result ? { ...result, auth: { ...result.auth, baseUrl: origin + "/v1" } } : result;
		});
		const trace = traceRequests(t, origin, round => modelSse(round === 1 ? feedback : null, round));
		const result = await submit(seed(spec.provider, spec.model));
		assertPersisted(result, false, 1);
		assert.equal(trace.length, 1);
		assert.equal(trace[0]!.url, origin + "/v1/responses");
	});
}

const subscriptions = [
	{ label: "Grok", provider: "xai", logical: "xai-subscription", model: "grok-4.3", origin: "https://api.x.ai", endpoint: "/v1/responses" },
	{ label: "GitHub Copilot", provider: "github-copilot", logical: "github-copilot-subscription", model: "gpt-5.3-codex", origin: "https://api.individual.githubcopilot.com", endpoint: "/responses" },
] as const;
for (const spec of subscriptions) test(spec.label + " subscription keeps its foreground-only lesson lease", { timeout: 5000 }, async t => {
	const descriptor = Object.getOwnPropertyDescriptor(process, "send");
	const connected = Object.getOwnPropertyDescriptor(process, "connected");
	const model = piModels().getModel(spec.provider, spec.model)!;
	const previousEnv = { server: process.env.LH_DESKTOP_SERVER, secret: process.env.LH_DESKTOP_API_SECRET };
	t.after(() => {
		if (descriptor) Object.defineProperty(process, "send", descriptor); else Reflect.deleteProperty(process, "send");
		if (connected) Object.defineProperty(process, "connected", connected); else Reflect.deleteProperty(process, "connected");
		if (previousEnv.server === undefined) delete process.env.LH_DESKTOP_SERVER; else process.env.LH_DESKTOP_SERVER = previousEnv.server;
		if (previousEnv.secret === undefined) delete process.env.LH_DESKTOP_API_SECRET; else process.env.LH_DESKTOP_API_SECRET = previousEnv.secret;
	});
	process.env.LH_DESKTOP_SERVER = "1";
	process.env.LH_DESKTOP_API_SECRET = "d".repeat(64);
	Object.defineProperty(process, "connected", { configurable: true, value: true });
	const leases: boolean[] = [];
	const snapshot: NativeSubscriptionSnapshot = {
		statuses: [{ providerId: spec.provider, available: true, connected: true, pending: false, allowBackgroundUse: true,
			connectionId: spec.provider + "-fixture", epoch: 1, authorityRevision: 1, revision: 1 }],
		models: { [spec.provider]: [model] },
	};
	Object.defineProperty(process, "send", { configurable: true, value: (m: { id: string; op: string; channel: string; scope: unknown; background: boolean }, cb?: (err?: unknown) => void) => {
		cb?.();
		if (m.channel !== "lh:subscriptions") throw new Error("unexpected IPC channel");
		if (m.op === "lease") leases.push(m.background);
		const value = m.op === "snapshot" ? snapshot : { scope: m.scope, auth: { apiKey: "fixture-grok-subscription" } };
		queueMicrotask(() => (process.emit as (name: string, message: unknown) => void)("message", { channel: m.channel, id: m.id, op: m.op, ok: true, value }));
		return true;
	} });
	const trace = traceRequests(t, spec.origin, round => modelSse(feedback, round), spec.endpoint);
	const result = await submit(seed(spec.logical, model.id));
	assertPersisted(result, false, 1);
	assert.deepEqual(leases, [false], "a subscription must not borrow a direct-API feature or request a background lease");
	assert.equal(trace.length, 1);
	assert.equal(trace[0]!.authorization, "Bearer fixture-grok-subscription");
	assert.doesNotMatch(JSON.stringify(trace[0]!.body), omittedQuestion);
});


test("OpenAI Responses additional_tools exposes only the optional quiz", { timeout: 5000 }, async t => {
	const model = piModels().getModel("openai", "gpt-6.3-astra");
	assert.ok(model?.api === "openai-responses" && model.compat &&
		"supportsMidConvoSystemMessages" in model.compat && model.compat.supportsMidConvoSystemMessages &&
		"supportsAdditionalTools" in model.compat && model.compat.supportsAdditionalTools);
	const trace = traceRequests(t, "https://api.openai.com", round => modelSse(round === 1 ? feedback : null, round));
	const result = await submit(seed("openai", model.id));
	assertPersisted(result, true, 2);
	assert.equal(trace.length, 2);
	const initial = trace[0]!.body;
	const optional = trace[1]!.body;
	assert.ok(declaredFunctions(initial).includes("plan_init"));
	assert.deepEqual(declaredFunctions(optional), ["quiz"]);
	assert.ok((optional.input as Array<{ type?: string }>).some(item => item.type === "function_call_output"),
		"the narrower declaration must not remove earlier tool results");
});

test("a direct optional card must have reached the guarded HTTP request", { timeout: 5000 }, async t => {
	const model = piModels().getModel("openai", "gpt-4o-mini")!;
	const fake = createFauxCore({ provider: "openai" });
	let primary: Parameters<ReturnType<typeof piModels>["streamSimple"]>[2];
	let streams = 0;
	const trace = traceRequests(t, "https://api.openai.com", round => modelSse(feedback, round));
	fake.setResponses([
		async () => {
			await primary!.fetch!("https://api.openai.com/v1/responses", {
				method: "POST", headers: { authorization: "Bearer " + process.env.OPENAI_API_KEY },
				body: JSON.stringify({ model: model.id }),
			});
			return fauxAssistantMessage(feedback);
		},
		fauxAssistantMessage(fauxToolCall("quiz", optionalQuiz, { id: "unadmitted" }), { stopReason: "toolUse" }),
	]);
	const id = seed("openai", model.id);
	const result = await submit(id, opts => createTeacherAgent({ chatId: id, chatStore, jobStore, spawn: () => {} }, {
		...opts, engine: { model, lessonFollowUpApi: "openai", streamFn: (selected, ctx, options) => {
			if (++streams === 1) primary = options;
			return fake.streamSimple(selected, ctx, options);
		} },
	}));
	assertPersisted(result, false, 1);
	assert.equal(streams, 2, "the eligible check ran, but its putative result had no wire admission");
	assert.equal(trace.length, 1);
});
