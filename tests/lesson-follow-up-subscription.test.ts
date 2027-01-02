// Exercise real ChatGPT admission and provider events without network or account access.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fauxAssistantMessage, fauxToolCall, type Model } from "@earendil-works/pi-ai";

assert.equal(process.env.NODE_ENV, "test");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-lesson-subscription-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => { throw new Error("Offline test"); };
after(() => {
	globalThis.fetch = originalFetch;
	fs.rmSync(scratch, { recursive: true, force: true });
});

const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { PUT: saveChatSettings } = await import("../app/api/chats/[id]/settings/route.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { steerLiveChat } = await import("../src/server/jobs.ts");
const { newUserMessage, needsContinuation, pendingQuestionOf, userFacingTextOf } = await import("../src/core/native-messages.ts");
const { refreshChatGPTModels } = await import("../src/agent/chatgpt-bridge.ts");
const { piModels } = await import("../src/agent/models.ts");
const model = piModels().getModel("openai", "gpt-5") as Model<"openai-responses">;
const quiz = {
	type: "check", nodeId: "parity", question: "Which number is even?",
	options: [{ label: "4", value: "a" }, { label: "5", value: "b" }],
	correctAnswer: "a", explanation: "Four is twice two.",
};
const feedback = "Four is twice two.";
const follow = "Let's pause here.";

function stream(text?: string, tool?: { name: string; args: object }) {
	const events: object[] = [{ type: "response.created", response: { id: "resp_fixture" } }];
	const output: object[] = [];
	if (text) {
		const item = { id: "msg_fixture", type: "message", role: "assistant", content: [{ type: "output_text", text, annotations: [] }] };
		events.push(
			{ type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } },
			{ type: "response.content_part.added", output_index: 0, content_index: 0, part: { type: "output_text", text: "", annotations: [] } },
			{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text },
			{ type: "response.output_item.done", output_index: 0, item },
		);
		output.push(item);
	}
	if (tool) {
		const item = { type: "function_call", id: "fc_fixture", call_id: "call_fixture", name: tool.name, namespace: "learnharness", arguments: JSON.stringify(tool.args), status: "completed" };
		for (const type of ["response.output_item.added", "response.output_item.done"]) events.push({ type, output_index: output.length, item });
		output.push(item);
	}
	events.push({ type: "response.completed", response: { status: "completed", output, usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 } } });
	return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
}

let revision = 0;
for (const mode of ["success", "declined", "disabled", "denied", "changed account", "changed epoch", "changed authority", "model changed before check", "model changed before dispatch", "model changed during check", "interrupted"] as const) {
	test(`ChatGPT optional question: ${mode}`, { timeout: 5000 }, async t => {
		const { id } = chatStore.createChat("Offline subscription fixture");
		chatStore.saveSettings(id, { model: { provider: "chatgpt", id: model.id } });
		chatStore.saveTree(id, { nodes: [{ id: "parity", title: "Parity" }], edges: [], version: 1 });
		chatStore.saveMessages(id, [
			newUserMessage("Teach me parity."),
			{ ...fauxAssistantMessage(fauxToolCall("probe_done", {}, { id: "probe" }), { stopReason: "toolUse" }), id: "probing" },
			{ role: "toolResult", id: "probed", toolName: "probe_done", toolCallId: "probe", content: [], details: { ok: true }, timestamp: 1, isError: false },
			{ ...fauxAssistantMessage(fauxToolCall("quiz", quiz, { id: "previous" }), { stopReason: "toolUse" }), id: "initial" },
		]);

		// Use the same settings route as the learner's model picker.
		const changeModel = async () => {
			const response = await saveChatSettings(new Request(`http://fixture/api/chats/${id}/settings`, {
				method: "PUT", body: JSON.stringify({ model: { provider: "openai", id: model.id } }),
			}), { params: Promise.resolve({ id }) });
			assert.equal(response.status, 200);
		};

		const leases: boolean[] = [], tools: string[][] = [], payloads: string[] = [];
		let account = "fixture", allowed = mode !== "disabled";
		let denyLate: (() => void) | undefined;
		let epoch = ++revision, authorityRevision = epoch;
		for (const key of ["send", "connected"] as const) {
			const descriptor = Object.getOwnPropertyDescriptor(process, key);
			t.after(() => { if (descriptor) Object.defineProperty(process, key, descriptor); else Reflect.deleteProperty(process, key); });
		}
		for (const [key, value] of [["LH_DESKTOP_SERVER", "1"], ["LH_DESKTOP_API_SECRET", "d".repeat(64)]] as const) {
			const original = process.env[key];
			process.env[key] = value;
			t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
		}
		Object.defineProperty(process, "connected", { configurable: true, value: true });
		Object.defineProperty(process, "send", { configurable: true, value: (m: { id: string; op: string; background: boolean }, callback?: () => void) => {
			callback?.();
			const reply = (ok: boolean) => {
				const status = { available: true, allowBackgroundUse: allowed, activeId: account, accounts: [{ id: account, connected: true, planEnabled: true }] };
				const auth = m.op === "lease" ? { accessToken: "fake-offline" } : { status, models: [{ id: model.id, name: "Fixture" }] };
				const value = { epoch, authorityRevision, revision, accountId: account, ...auth };
				(process.emit as (name: string, value: unknown) => void)("message", { channel: "lh:chatgpt", id: m.id, op: m.op, ok, value });
			};
			if (m.op === "lease") {
				leases.push(m.background);
				if (m.background && mode === "model changed before dispatch") return void changeModel().then(() => reply(true));
				if (m.background && mode === "denied") { allowed = false; revision++; return queueMicrotask(() => reply(false)); }
				if (m.background && mode === "interrupted") {
					denyLate = () => reply(false);
					return queueMicrotask(() => { steerLiveChat(id, newUserMessage("Stop now.")); });
				}
				if (denyLate) {
					// The superseded denial arrives after the new foreground lease was
					// requested, before it resolves. It must not cancel the learner.
					denyLate();
					denyLate = undefined;
					return setImmediate(() => reply(true));
				}
			}
			queueMicrotask(() => reply(true));
		} });
		t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
			const body = await new Request(input, init).text();
			payloads.push(body);
			const names = JSON.parse(body).tools[0].tools.map((tool: { name: string }) => tool.name);
			tools.push(names);
			if ((mode === "model changed before check" && tools.length === 1) ||
				(mode === "model changed during check" && tools.length === 2)) await changeModel();
			if (tools.length === 1) {
				if (mode.startsWith("changed ")) {
					if (mode === "changed account") account = "other";
					if (mode === "changed epoch") epoch++;
					if (mode === "changed authority") authorityRevision++;
					revision++;
					await refreshChatGPTModels([model]);
				}
				return stream(mode === "declined" ? follow : feedback);
			}
			if (body.includes("Stop now.")) return stream(follow);
			if (mode === "declined") return stream("NO_QUESTION");
			return stream(undefined, { name: "quiz", args: { ...quiz, type: "predict", question: "What happens when you double two?" } });
		});

		const answer = { kind: "quiz", questionText: quiz.question, answers: [], dontKnow: true, answeredAt: "2026-01-01T00:00:00Z" };
		const response = await handleChatRequest(new Request("http://fixture/api/chat", {
			method: "POST", body: JSON.stringify({ chatId: id, input: { type: "answer", toolCallId: "previous", answer } }),
		}));
		assert.equal(response.status, 200);
		const turn = runningTurn(id);
		assert.ok(turn);
		const wire = await new Response(turn.subscribe()).text();
		const saved = chatStore.getChat(id)!;
		if (mode.startsWith("model changed")) assert.deepEqual(saved.settings?.model, { provider: "openai", id: model.id });
		const delivered = saved.messages.flatMap(m => m.role === "assistant" ? userFacingTextOf(m.content) : []);
		const interrupted = mode === "interrupted";
		const checked = mode === "success" || mode === "declined" || mode === "model changed during check";
		const requestedLease = checked || mode === "denied" || mode === "model changed before dispatch";
		assert.deepEqual(delivered, interrupted ? [feedback, follow] : mode === "declined" ? [follow] : [feedback]);
		assert.deepEqual(leases, interrupted ? [false, true, false] : requestedLease ? [false, true] : [false]);
		assert.equal(tools.length, checked || interrupted ? 2 : 1);
		assert.equal(saved.turns?.at(-1)?.steps?.length, tools.length);
		assert.doesNotMatch(payloads[0]!, /next_question|NO_QUESTION/);
		if (checked) {
			assert.deepEqual(tools[1], ["quiz"]);
			assert.match(payloads[1]!, /NO_QUESTION/);
		}
		if (interrupted) assert.doesNotMatch(payloads[1]!, /NO_QUESTION|Your feedback is already visible/);
		assert.equal(!!pendingQuestionOf(saved.messages), mode === "success");
		assert.equal(needsContinuation(saved.messages), false);
		assert.doesNotMatch(wire + JSON.stringify(saved.messages), /NO_QUESTION|Your feedback is already visible/);
	});
}
