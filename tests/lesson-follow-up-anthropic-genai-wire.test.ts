// Real lesson route, Pi SDK serialization and desktop admission; all transport is closed.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test, type TestContext } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";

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
const { newUserMessage, pendingQuestionOf, userFacingTextOf } = await import("../src/core/native-messages.ts");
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


type Part = { text: string } | { tool: string; id: string; args: Record<string, unknown> };
const deliver: Part = { tool: "send_to_user", id: "toolu_fixture_feedback", args: { message: feedback } };
const ask: Part = { tool: "quiz", id: "toolu_fixture_follow", args: optionalQuiz };
const hint = /NO_QUESTION|Your feedback is already visible/;
function anthropicSse(parts: Part[], round: number, stop?: string) {
	const events: Record<string, unknown>[] = [{ type:"message_start", message: { id:"msg_fixture_"+round, type:"message", role:"assistant",
		model:"claude-sonnet-4-6", content:[], stop_reason:null, stop_sequence:null, usage:{input_tokens:7,output_tokens:1} } }];
	for (const [index, p] of parts.entries()) {
		events.push({type:"content_block_start",index,content_block:"tool" in p ? {type:"tool_use",id:p.id,name:p.tool,input:{}} : {type:"text",text:""}});
		events.push({type:"content_block_delta",index,delta:"tool" in p ? {type:"input_json_delta",partial_json:JSON.stringify(p.args)} : {type:"text_delta",text:p.text}});
		events.push({type:"content_block_stop",index});
	}
	events.push({type:"message_delta",delta:{stop_reason:stop ?? (parts.some(p => "tool" in p) ? "tool_use" : "end_turn"),stop_sequence:null},usage:{output_tokens:3}},{type:"message_stop"});
	return new Response(events.map(e => "event: "+e.type+"\ndata: "+JSON.stringify(e)+"\n\n").join(""),{headers:{"content-type":"text/event-stream"}});
}
function googleSse(parts: Part[], round: number) {
	return new Response("data: "+JSON.stringify({responseId:"google_fixture_"+round,
		candidates:[{index:0,finishReason:"STOP",content:{role:"model",parts:parts.map(p => "tool" in p ? {functionCall:{name:p.tool,id:p.id,args:p.args}} : p)}}],
		usageMetadata:{promptTokenCount:7,candidatesTokenCount:3,totalTokenCount:10}})+"\n\n",{headers:{"content-type":"text/event-stream"}});
}
type Dict = Record<string, unknown>;
function envSwap(t: TestContext, key: string, value: string) {
	const original = process.env[key];
	process.env[key] = value;
	t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
}
function listDeclarations(value: unknown, key: string): string[] {
	if (Array.isArray(value)) return value.flatMap(x => listDeclarations(x,key));
	if (!value || typeof value !== "object") return [];
	const obj = value as Dict;
	if (key === "anthropic" && typeof obj.name === "string" && typeof obj.input_schema === "object") return [obj.name];
	if (key === "google" && Array.isArray(obj.functionDeclarations)) return obj.functionDeclarations.map((x: Dict) => String(x.name));
	return Object.values(obj).flatMap(x => listDeclarations(x,key));
}
// Only the route's provider prefix is significant. The dot and short length
// make these values unusable as Google credentials, including in the Vertex mock.
const offlineGoogleKeys = {
	initial: "AIza.invalid-fixture-initial",
	later: "AIza.invalid-fixture-rotated",
} as const;

test("Google wire fixtures cannot be mistaken for real keys", () => {
	for (const value of Object.values(offlineGoogleKeys)) {
		assert.ok(value.startsWith("AIza.") && value.length < 39, "expected a deliberately invalid fixture");
	}
});

const specs = [
	{ provider:"anthropic", model:"claude-sonnet-4-6", env:"ANTHROPIC_API_KEY", initial:"sk-ant-api03-fixture-primary-fake-key", later:"sk-ant-api03-fixture-later-fake-key",
		host:"api.anthropic.com", path:"/v1/messages", keyHeader:"x-api-key", main:2, response:anthropicSse },
	{ provider:"google", model:"gemini-2.5-flash", env:"GEMINI_API_KEY", ...offlineGoogleKeys,
		host:"generativelanguage.googleapis.com", path:"/v1beta/models/gemini-2.5-flash:streamGenerateContent", keyHeader:"x-goog-api-key", main:1, response:googleSse },
] as const;
const rateLimit = () => Response.json({type:"error",error:{ type:"rate_limit_error",status:"RESOURCE_EXHAUSTED",code:429,message:"Offline fixture throttle" }},{status:429,headers:{"retry-after":"0"}});
for (const spec of specs) for (const kind of ["plain baseline","pose","decline","existing","429","abort","key rotated","OAuth authority", ...(spec.provider === "google" ? ["paid API not confirmed", "paid API revoked"] as const : ["pause_turn", "stop_sequence"] as const)] as const) {
	test(spec.provider + " native-wire optional question: "+kind, { timeout:8000 }, async t => {
		assert.ok(piModels().getModel(spec.provider,spec.model));
		envSwap(t,spec.env,spec.initial);
		if (spec.provider === "google") envSwap(t, "LH_GEMINI_PAID_API", kind === "paid API not confirmed" ? "" : "1");
		if (kind === "OAuth authority") {
			const models = piModels(), prior = models.getAuth.bind(models);
			t.mock.method(models,"getAuth",async (...args: Parameters<typeof prior>) => {
				const provider = typeof args[0] === "string" ? args[0] : args[0].provider;
				return provider === spec.provider ? {source:"OAuth",auth:{apiKey:spec.provider === "anthropic" ? "sk-ant-oat01-fixture-not-a-key" : spec.later}} : prior(...args);
			});
		}
		const id = seed(spec.provider,spec.model);
		const calls: {path:string; query:string; credential:string|null; bearer:string|null; redirect:RequestRedirect; body:Dict}[]=[];
		const optionalExpected = ["pose","decline","429","abort"].includes(kind);
		const forceBaseline = kind === "plain baseline";
		const primaryCount = forceBaseline ? 1 : spec.main;
		let replay = false;
		dispatch = async (input,init) => {
			const req=new Request(input,init), url = new URL(req.url);
			calls.push({path:url.pathname,query:url.search,credential:req.headers.get(spec.keyHeader),bearer:req.headers.get("authorization"),redirect:req.redirect,body:await req.json()});
			assert.equal(url.origin,"https://"+spec.host,"network closed; never forward to unknown host");
			assert.equal(url.pathname,spec.path); assert.equal(req.method,"POST");
			const i = calls.length;
			if (replay) return spec.response([{text:"The next requested turn."}],i);
			if (forceBaseline) return spec.response(spec.provider === "anthropic" ? [] : [{text:feedback},ask],i);
			if (i===1 && spec.provider === "anthropic") {
				if (kind==="key rotated") process.env[spec.env]=spec.later;
				return spec.response([deliver], i);
			}
			if (i===spec.main) {
				if (kind==="key rotated" && spec.provider==="google") process.env[spec.env]=spec.later;
				if (kind==="paid API revoked") delete process.env.LH_GEMINI_PAID_API;
				if (kind==="pause_turn" || kind==="stop_sequence") return anthropicSse([], i, kind);
				return spec.response([...(spec.provider==="google" ? [{text:feedback}] : []), ...(kind==="existing" ? [ask] : [])],i);
			}
			assert.ok(optionalExpected, "no optional dispatch was authorized");
			assert.equal(i,spec.main+1, "same turn permits exactly one optional outbound request");
			if(kind==="429") return rateLimit();
			if(kind==="abort") runningTurn(id)?.abort();
			return spec.response(kind==="decline" ? [{text:"NO_QUESTION"}] : [ask],i);
		};
		t.after(() => { dispatch = closed; });
		const result = await submit(id);
		assert.equal(result.status,200);
		assert.equal(calls.length,primaryCount + Number(optionalExpected));
		assert.deepEqual(result.prose, forceBaseline && spec.provider==="anthropic" ? [] : [feedback]);
		assert.equal(result.pending?.toolCallId, kind==="pose" || kind==="existing" || forceBaseline && spec.provider==="google" ? ask.id : undefined);
		assert.equal(result.saved.messages.filter(m=>m.role==="toolResult" && m.toolCallId==="previous").length,1);
		assert.doesNotMatch(result.wire+JSON.stringify(result.saved.messages),hint);
		if (spec.provider==="anthropic" && !forceBaseline) {
			assert.match(JSON.stringify(calls[1]!.body),/Message received for display/);
			const acks=result.saved.messages.filter(m => m.role==="toolResult" && m.toolCallId===deliver.id);
			assert.equal(acks.length,1); assert.equal((acks[0] as {isError:boolean}).isError,false);
		}
		if (kind === "OAuth authority") {
			assert.equal(calls[0]!.credential,spec.provider==="google" ? spec.later : null);
			if (spec.provider==="anthropic") assert.match(calls[0]!.bearer ?? "",/^Bearer sk-ant-oat/);
		} else {
			assert.equal(calls[0]!.credential,spec.initial);
			assert.equal(calls[0]!.bearer,null);
		}
		if(kind==="key rotated" && spec.provider==="anthropic") assert.equal(calls[1]!.credential,spec.later);
		if(optionalExpected) {
			const opt=calls.at(-1)!;
			assert.equal(opt.path,calls[0]!.path);
			assert.equal(opt.query,calls[0]!.query);
			assert.equal(opt.credential,spec.initial); assert.equal(opt.bearer,null);
			assert.equal(opt.redirect,"error");
			assert.deepEqual(listDeclarations(opt.body,spec.provider),["quiz"],"one allowed declaration after all wire transformations");
			assert.match(JSON.stringify(opt.body),hint);
			for(const field of ["thread","thread_id","threadId","previous_response_id","conversation","cachedContent"]) assert.equal(opt.body[field],undefined);
		}
		if(kind==="decline") {
			replay = true;
			const response=await handleChatRequest(new Request("http://fixture.invalid/api/chat",{method:"POST",
				body:JSON.stringify({chatId:id,input:{type:"text",text:"My next real learner input."}})}));
			assert.equal(response.status,200);
			const turn=runningTurn(id); if(turn) await new Response(turn.subscribe()).text();
			const fresh=calls.at(-1)!.body;
			assert.match(JSON.stringify(fresh),/My next real learner input/);
			assert.doesNotMatch(JSON.stringify(fresh),hint);
		}
	});
}

for (const mode of ["pose", "decline", "429", "rotate key", "rotate tenant", "rotate deployment", "rotate version"] as const) {
	test("Azure Responses binds the actual resource, deployment, version and key: " + mode, async t => {
		const model = "gpt-4.1";
		const endpoint = "https://lh-offline-fixture.openai.azure.com/openai/v1/responses?api-version=2025-03-01-preview";
		const key = "fixture-authorized-azure-api-key";
		assert.equal(piModels().getModel("azure", model)?.api, "azure-openai-responses");
		envSwap(t, "AZURE_OPENAI_API_KEY", key);
		envSwap(t, "AZURE_OPENAI_RESOURCE_NAME", "lh-offline-fixture");
		envSwap(t, "AZURE_OPENAI_API_VERSION", "2025-03-01-preview");
		envSwap(t, "AZURE_OPENAI_DEPLOYMENT_NAME_MAP", model + "=lesson-deployment");
		const calls: Dict[] = [];
		dispatch = async (input, init) => {
			const req = new Request(input, init);
			assert.equal(req.url, endpoint);
			assert.equal(req.headers.get("api-key"), key);
			assert.equal(req.headers.get("authorization"), null);
			const body = await req.json() as Dict;
			assert.equal(body.model, "lesson-deployment");
			calls.push(body);
			if (calls.length === 1) {
				if (mode === "rotate key") process.env.AZURE_OPENAI_API_KEY = key + "-replaced";
				if (mode === "rotate tenant") process.env.AZURE_OPENAI_RESOURCE_NAME = "lh-other-tenant";
				if (mode === "rotate deployment") process.env.AZURE_OPENAI_DEPLOYMENT_NAME_MAP = model + "=other";
				if (mode === "rotate version") process.env.AZURE_OPENAI_API_VERSION = "v1";
				return modelSse(feedback, 1);
			}
			assert.equal(req.redirect, "error");
			assert.equal(body.store, false);
			assert.deepEqual((body.tools as Dict[]).map(tool => tool.name), ["quiz"]);
			assert.match(JSON.stringify(body), hint);
			return mode === "429" ? rateLimit() : modelSse(mode === "decline" ? "NO_QUESTION" : null, 2);
		};
		t.after(() => { dispatch = closed; });
		const r = await submit(seed("azure", model));
		assert.equal(r.status, 200);
		assert.deepEqual(r.prose, [feedback]);
		assert.equal(r.pending?.toolCallId, mode === "pose" ? "call_follow|fc_follow" : undefined);
		assert.equal(calls.length, mode.startsWith("rotate") ? 1 : 2);
		assert.doesNotMatch(r.wire + JSON.stringify(r.saved.messages), hint);
	});
}

for (const mode of ["pose", "decline", "429", "rotate key"] as const) {
	test("Vertex Express native API-key request stays on the same Google API: " + mode, async t => {
		const model = "gemini-3-flash-preview";
		const key = offlineGoogleKeys.initial;
		const endpoint = "https://aiplatform.googleapis.com/v1/publishers/google/models/" + model + ":streamGenerateContent?alt=sse";
		assert.equal(piModels().getModel("google-vertex", model)?.api, "google-vertex");
		envSwap(t, "GOOGLE_CLOUD_API_KEY", key);
		const calls: Dict[] = [];
		dispatch = async (input, init) => {
			const req = new Request(input, init);
			assert.equal(req.url, endpoint);
			assert.equal(req.headers.get("x-goog-api-key"), key);
			assert.equal(req.headers.get("authorization"), null);
			const body = await req.json() as Dict;
			calls.push(body);
			if (calls.length === 1) {
				if (mode === "rotate key") process.env.GOOGLE_CLOUD_API_KEY = key + "-replaced";
				return googleSse([{text: feedback}], 1);
			}
			assert.equal(req.redirect, "error");
			assert.deepEqual(listDeclarations(body, "google"), ["quiz"]);
			assert.match(JSON.stringify(body), hint);
			return mode === "429" ? rateLimit() : googleSse([mode === "decline" ? {text:"NO_QUESTION"} : ask], 2);
		};
		t.after(() => { dispatch = closed; });
		const r = await submit(seed("google-vertex", model));
		assert.equal(r.status, 200);
		assert.deepEqual(r.prose, [feedback]);
		assert.equal(r.pending?.toolCallId, mode === "pose" ? ask.id : undefined);
		assert.equal(calls.length, mode === "rotate key" ? 1 : 2);
		assert.doesNotMatch(r.wire + JSON.stringify(r.saved.messages), hint);
	});
}

for (const spec of [
	{ model: "gpt-5", api: "openai-responses", path: "/inference/openai/v1/responses", header: "authorization", stop: "call_follow|fc_follow" },
	{ model: "gemini-3.5-flash", api: "google-generative-ai", path: "/inference/google/v1beta/models/gemini-3.5-flash:streamGenerateContent", header: "x-goog-api-key", stop: ask.id },
]) {
	test("OpenCode's pay-as-you-go inference, never the Go plan: " + spec.api, async t => {
		const key = "fixture-authorized-zen-api-key";
		envSwap(t, "OPENCODE_API_KEY", key);
		assert.equal(piModels().getModel("opencode", spec.model)?.api, spec.api);
		let calls = 0;
		dispatch = async (input, init) => {
			const req = new Request(input, init), url = new URL(req.url);
			assert.equal(url.origin, "https://opencode.ai");
			assert.equal(url.pathname, spec.path);
			assert.equal(req.headers.get(spec.header), spec.header === "authorization" ? "Bearer " + key : key);
			const body = await req.json() as Dict;
			const main = ++calls === 1;
			if (!main) {
				assert.equal(req.headers.has("x-opencode-session"), false);
				assert.equal(req.redirect, "error");
				assert.match(JSON.stringify(body), hint);
				assert.deepEqual(spec.api === "openai-responses"
					? (body.tools as Dict[]).map(tool => tool.name)
					: listDeclarations(body, "google"), ["quiz"]);
			}
			return spec.api === "openai-responses"
				? modelSse(main ? feedback : null, calls)
				: googleSse([main ? {text:feedback} : ask], calls);
		};
		t.after(() => { dispatch = closed; });
		const r = await submit(seed("opencode", spec.model));
		assert.deepEqual(r.prose, [feedback]);
		assert.equal(r.pending?.toolCallId, spec.stop);
		assert.equal(calls, 2);
	});
}

for (const spec of [
	{ provider: "opencode", key: "OPENCODE_API_KEY", value: "fixture-zen-native-api-key", model: "claude-fable-5", base: "https://opencode.ai/inference/anthropic", nativeProse: true },
	{ provider: "openrouter", key: "OPENROUTER_API_KEY", value: "sk-or-fixture-native-api-key", model: "anthropic/claude-sonnet-4.6", base: "https://openrouter.ai/api", nativeProse: true },
	{ provider: "fireworks", key: "FIREWORKS_API_KEY", value: "fixture-fireworks-native-api-key", model: "accounts/fireworks/models/deepseek-v4p1-flash", base: "https://api.fireworks.ai/inference", nativeProse: false },
]) {
	test(spec.provider + " native Messages wire sends only a quiz after real feedback", async t => {
		envSwap(t, spec.key, spec.value);
		assert.equal(piModels().getModel(spec.provider, spec.model)?.api, "anthropic-messages");
		let calls = 0;
		const mainRequests = spec.nativeProse ? 2 : 1;
		dispatch = async (input, init) => {
			const req = new Request(input, init);
			assert.equal(req.url, spec.base + "/v1/messages?beta=true");
			assert.equal(req.headers.get("x-api-key"), spec.value);
			assert.equal(req.headers.get("authorization"), null);
			const body = await req.json() as Dict;
			++calls;
			if (calls > mainRequests) {
				assert.equal(req.redirect, "error");
				assert.match(JSON.stringify(body), hint);
				assert.deepEqual(listDeclarations(body, "anthropic"), ["quiz"]);
			}
			const parts = calls > mainRequests ? [ask]
				: spec.nativeProse ? calls === 1 ? [deliver] : [] : [{text: feedback}];
			return anthropicSse(parts, calls);
		};
		t.after(() => { dispatch = closed; });
		const r = await submit(seed(spec.provider, spec.model));
		assert.deepEqual(r.prose, [feedback]);
		assert.equal(r.pending?.toolCallId, ask.id);
		assert.equal(calls, mainRequests + 1);
	});
}
