import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const model = { provider: "openrouter", id: "z-ai/glm-5.3-flash" };
const endpoint = "/api/v1/chat/completions";

type WireMessage = { role: string; content: string | { text?: string }[] | null };
function conversation(messages: WireMessage[]) {
	return messages.filter(m => m.role !== "system").map(({ role, content }) => [
		role, Array.isArray(content) ? content.map(part => part.text ?? "").join("") : content,
	]);
}

test("an idle Pi job wake carries failed learner text once as history, not as Retry", { timeout: 15_000 }, async t => {
	assert.equal(process.env.NODE_ENV, "test");
	const scratch = mkdtempSync(join(tmpdir(), "lh-pi-wake-history-"));
	t.after(() => rmSync(scratch, { recursive: true, force: true }));
	process.env.LH_DATA_DIR = join(scratch, "data");
	process.env.LH_AUTH_FILE = join(scratch, "auth.json");
	writeFileSync(process.env.LH_AUTH_FILE, "{}");
	process.env.OPENROUTER_API_KEY = "local-fixture-key";
	const { handleChatRequest } = await import("../src/server/chat-handler.ts");
	const { stores: { chatStore, jobStore, settingsStore } } = await import("../src/server/stores.ts");
	const { buildSubagentSteer } = await import("../src/core/contracts/jobs.ts");
	const { deliverJobResult, discardChatDeliveries } = await import("../src/server/jobs.ts");
	const { runningTurn } = await import("../src/server/turn-runs.ts");
	const { endsInFailedTurn } = await import("../src/core/input-events.ts");

	const failedText = "Pi fixture: learner input before provider failure";
	const laterText = "Pi fixture: a separate new learner input";
	const providerError = "Pi fixture: initial provider refused";
	const wakeReply = "Pi fixture: idle job response";
	const laterReply = "Pi fixture: later learner response";
	const requests: WireMessage[][] = [];
	const enteredWake = Promise.withResolvers<void>();
	const releaseWake = Promise.withResolvers<void>();
	const server = createServer(async (req, res) => {
		const chunks: Buffer[] = [];
		for await (const chunk of req) chunks.push(chunk);
		const { messages } = JSON.parse(Buffer.concat(chunks).toString()) as { messages: WireMessage[] };
		const index = requests.push(messages);
		if (index === 1) {
			res.writeHead(400, { "content-type": "application/json" });
			res.end(JSON.stringify({ error: { message: providerError, type: "invalid_request_error" } }));
			return;
		}
		if (index === 2) {
			enteredWake.resolve();
			await releaseWake.promise;
		}
		const envelope = { id: `local-${index}`, object: "chat.completion.chunk", created: 1, model: model.id };
		const events = [
			{ ...envelope, choices: [{ index: 0, delta: { role: "assistant", content: index === 2 ? wakeReply : laterReply }, finish_reason: null }] },
			{ ...envelope, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 } },
		];
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.end(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n");
	});
	await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
	t.after(async () => {
		releaseWake.resolve();
		server.closeAllConnections();
		await new Promise<void>(resolve => server.close(() => resolve()));
	});
	const address = server.address();
	assert(address && typeof address !== "string");
	const fetchLocal = globalThis.fetch;
	// Use the real Pi adapter and serialized provider request, but send only to loopback.
	t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		assert.equal(request.url, `https://openrouter.ai${endpoint}`);
		assert.equal(request.method, "POST");
		return fetchLocal(`http://127.0.0.1:${address.port}${endpoint}`, {
			method: request.method, headers: request.headers, body: await request.arrayBuffer(), signal: request.signal, redirect: "error",
		});
	});

	settingsStore.writeSettings({ version: 1, graph: { enabled: false } });
	const { id } = chatStore.createChat("Pi idle job wake after a provider error");
	t.after(() => discardChatDeliveries(id));
	chatStore.saveSettings(id, { model });
	const post = (input: { type: "text"; text: string } | { type: "retry" }) => handleChatRequest(new Request("http://localhost/api/chat", {
		method: "POST", body: JSON.stringify({ chatId: id, input }),
	}));
	async function learnerTurn(text: string) {
		const ack = await post({ type: "text", text });
		assert.equal(ack.status, 200);
		const handle = runningTurn(id);
		assert(handle);
		return new Response(handle.subscribe()).text();
	}

	await learnerTurn(failedText);
	assert.equal(requests.length, 1);
	assert.deepEqual(conversation(requests[0]!), [["user", failedText]]);
	assert.equal(runningTurn(id), undefined, "job must wake an idle chat, not join the learner run");
	const failed = chatStore.getChat(id)!;
	assert.equal(failed.kind, undefined);
	assert.equal(failed.sessionKindBinding, undefined);
	assert(endsInFailedTurn(failed.messages));
	const failure = failed.messages.at(-1);
	assert(failure?.role === "assistant" && failure.stopReason === "error");
	assert(failure.errorMessage?.includes(providerError));
	assert.deepEqual(failed.messages.map(m => m.role), ["user", "assistant"]);

	const job = jobStore.createJob({ kind: "research", chatId: id, toolCallId: "pi-history-job" });
	const result = { brief: "Pi fixture: completed research", sources: [] };
	const completed = jobStore.updateJob(job.id, { status: "done", activity: "finished", result, delivery: { kind: "result", status: "pending" } });
	assert(completed);
	const marker = buildSubagentSteer(completed, result);
	const delivered = deliverJobResult(marker);
	await Promise.race([
		enteredWake.promise,
		delivered.then(() => enteredWake.promise),
		delay(5_000, undefined, { ref: false }).then(() => assert.fail("the real idle pump made no provider request")),
	]);
	const wake = runningTurn(id);
	assert(wake);
	const wire = new Response(wake.subscribe()).text();
	releaseWake.resolve();
	assert((await wire).includes(wakeReply));
	await delivered;

	assert.equal(requests.length, 2, "the job sends exactly one request");
	const wakeHistory = [["user", failedText], ["user", marker.content]];
	assert.deepEqual(conversation(requests[1]!), wakeHistory, "failed learner text is earlier history; only the job marker is current");
	assert(!JSON.stringify(requests[1]).includes(providerError));
	const settled = chatStore.getChat(id)!;
	assert.deepEqual(settled.messages.slice(0, 2), failed.messages, "the original failed attempt stays saved");
	assert.equal(settled.messages.filter(m => m.role === "user").length, 1);
	assert.equal(settled.messages.filter(m => m.id === marker.id).length, 1);
	assert.equal(jobStore.getJob(job.id)?.delivery?.status, "delivered");
	assert.equal(endsInFailedTurn(settled.messages), false, "the settled wake leaves no Retry action");
	const retry = await post({ type: "retry" });
	assert.equal(retry.status, 400);
	assert.match(await retry.text(), /retry input requires a failed turn/);
	assert.equal(requests.length, 2);
	assert.deepEqual(chatStore.getChat(id), settled);

	assert((await learnerTurn(laterText)).includes(laterReply));
	assert.equal(requests.length, 3);
	assert.deepEqual(conversation(requests[2]!), [...wakeHistory, ["assistant", wakeReply], ["user", laterText]],
		"the next Pi request keeps the failed text once at its historical position and sends only the new text as current input");
});
