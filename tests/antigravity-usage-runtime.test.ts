import assert from "node:assert/strict";
import { utimesSync } from "node:fs";
import { mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { Agent } from "@earendil-works/pi-agent-core";

test("the real usage route, installation discovery, and native prompt cannot overlap a usage child", { skip: process.platform === "win32", timeout: 15_000 }, async t => {
	const dir = await mkdtemp(join(tmpdir(), "lh-agy-usage-test-"));
	const log = join(dir, "calls.jsonl");
	const releaseUsage = join(dir, "usage-may-finish");
	const resumePrompt = join(dir, "prompt-may-finish");
	const former = { ...process.env };
	try {
		const fixture = fileURLToPath(new URL("./fixtures/antigravity-usage-cli.cjs", import.meta.url));
		await writeFile(join(dir, "agy"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fixture)} "$@"\n`, { mode: 0o700 });
		Object.assign(process.env, {
			PATH: `${dir}:${former.PATH}`, LH_DATA_DIR: join(dir, "data"), LH_AUTH_FILE: join(dir, "auth.json"),
			LH_USAGE_FIXTURE_LOG: log, LH_USAGE_FIXTURE_RELEASE: releaseUsage, LH_USAGE_FIXTURE_RESUME_PROMPT: resumePrompt,
			OPENROUTER_API_KEY: "synthetic-offline-do-not-send",
		});
		await writeFile(process.env.LH_AUTH_FILE!, "{}");
		const { settingsStore } = await import("../src/store/settings.ts");
		const { antigravityDiscoveryNeeded, refreshAntigravityCatalog } = await import("../src/server/antigravity-config.ts");
		const { antigravityModel } = await import("../src/agent/antigravity/catalog.ts");
		const { createAcpFrontendAgent } = await import("../src/agent/antigravity/acp-agent.ts");
		const { rejectAntigravityStream } = await import("../src/agent/antigravity/provider.ts");
		const { POST } = await import("../app/api/antigravity/usage/route.ts");
		const { handleChatInput } = await import("../src/server/chat-handler.ts");
		const { runningTurn } = await import("../src/server/turn-runs.ts");
		const { chatStore } = await import("../src/store/chats.ts");
		const check = () => POST(new Request("http://localhost:3000/api/antigravity/usage", {
			method: "POST", headers: { origin: "http://localhost:3000", "x-learnharness-antigravity": "1" },
		}));
		const events = async () => (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line) as { args?: string[]; method?: string });
		const waitFor = async (condition: (event: Awaited<ReturnType<typeof events>>) => boolean) => {
			const deadline = Date.now() + 3000;
			while (Date.now() < deadline) { if (condition(await events())) return; await sleep(15); }
			assert.fail("Synthetic CLI did not reach the expected operation");
		};

		settingsStore.writeSettings({ version: 1, antigravity: { enabled: true } });
		assert.equal((await (await check()).json()).state, "unavailable");
		await assert.rejects(readFile(log), "quota never performs installation discovery");
		assert.equal((await refreshAntigravityCatalog()).modelCount, 1);
		// Invalidate cached version evidence after admission but while the route
		// is preparing its directory. No executable contents or permissions change.
		const verifiedCalls = await events();
		await writeFile(releaseUsage, "");
		const outdated = check();
		utimesSync(join(dir, "agy"), new Date(), new Date("2024-01-02T03:04:05Z"));
		assert.deepEqual(await (await outdated).json(), { state: "unavailable" });
		assert.deepEqual(await (await check()).json(), { state: "unavailable" });
		assert.deepEqual(await events(), verifiedCalls, "neither usage nor an implicit version probe starts");
		assert.equal(antigravityDiscoveryNeeded(), true);
		assert.equal((await refreshAntigravityCatalog()).modelCount, 1, "same PATH with a new revision needs fresh installation evidence");
		assert.equal(antigravityDiscoveryNeeded(), false);
		await unlink(releaseUsage);
		const callsBefore = (await events()).length;
		const usage = check();
		await waitFor(calls => calls.length > callsBefore);
		const refresh = refreshAntigravityCatalog({ force: true });
		await sleep(35);
		assert.deepEqual((await events()).slice(callsBefore), [{ args: ["usage", "--json"] }], "version/ACP catalogue waits for the admitted usage child");
		await writeFile(releaseUsage, "");
		assert.equal((await (await usage).json()).state, "available");
		assert.equal((await refresh).modelCount, 1);

		await unlink(releaseUsage);
		const nextCalls = (await events()).length;
		const nextUsage = check();
		await waitFor(calls => calls.length > nextCalls);
		// The ordinary production handler and its real transport adapter
		// have no native reservation dependency. Only their network is fake.
		let quotaCompleted = false;
		void nextUsage.then(() => { quotaCompleted = true; });
		settingsStore.writeSettings({ version: 1, antigravity: { enabled: true }, models: { strong: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } } } });
		const ordinary = chatStore.createChat("Ordinary default fixture");
		const ordinaryRequests: string[] = [];
		const mockedFetch = t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
			const url = new URL(input instanceof Request ? input.url : input);
			ordinaryRequests.push(url.pathname);
			assert.equal(url.hostname, "openrouter.ai");
			assert.equal(url.pathname, "/api/v1/chat/completions");
			const chunk = { id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 1, model: "z-ai/glm-5.3-flash" };
			const events = [
				{ ...chunk, choices: [{ index: 0, delta: { role: "assistant", content: "A plain provider answered normally." }, finish_reason: null }] },
				{ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 } },
			];
			return new Response(events.map(event => "data: " + JSON.stringify(event) + "\n\n").join("") + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
		});
		try {
			const ordinaryAccepted = await handleChatInput(ordinary.id, { type: "text", text: "Ordinary provider input" });
			assert.equal(ordinaryAccepted.status, 200);
			const ordinaryTurn = runningTurn(ordinary.id);
			if (ordinaryTurn) await new Response(ordinaryTurn.subscribe()).text();
			assert.match(JSON.stringify(chatStore.getChat(ordinary.id)!.messages), /A plain provider answered normally/);
			assert.deepEqual(ordinaryRequests, ["/api/v1/chat/completions"]);
		} finally { mockedFetch.mock.restore(); }
		assert.equal(quotaCompleted, false, "an ordinary foreground chat never cancels the optional reader");
		assert.deepEqual((await events()).slice(nextCalls), [{ args: ["usage", "--json"] }]);

		const model = antigravityModel("fixture-model");
		assert.ok(model);
		const agent = createAcpFrontendAgent(new Agent({ initialState: { model, tools: [], thinkingLevel: "off" }, streamFn: rejectAntigravityStream }), { interruptUsageCheck: true });
		const tutoring = agent.prompt("Explain parity.");
		const preempted = await nextUsage;
		assert.equal(preempted.status, 409);
		assert.deepEqual(await preempted.json(), { state: "busy" });
		await waitFor(calls => calls.some(call => call.method === "session/prompt"));
		assert.equal((await check()).status, 409);
		await writeFile(resumePrompt, "");
		await tutoring;
		assert.equal(agent.state.messages.findLast(message => message.role === "assistant")?.stopReason, "stop");
		assert.match(JSON.stringify(agent.state.messages), /Synthetic answer/);
		const firstTurns = await events();
		assert.equal(firstTurns.filter(call => call.args?.[0] === "usage").length, 2);
		assert.equal(firstTurns.filter(call => call.method === "session/prompt").length, 1);

		// A stale catalogue may refresh before the ACP wrapper is created. The
		// production foreground entry must interrupt the quota process there too.
		const coldCheck = check();
		await waitFor(calls => calls.length > firstTurns.length);
		const now = Date.now;
		const staleCatalog = t.mock.method(Date, "now", () => now() + 6 * 60_000);
		try {
			const cold = chatStore.createChat("Stale catalogue fixture");
			chatStore.saveSettings(cold.id, { model: { provider: "antigravity", id: "fixture-model" } });
			const submitted = "Keep proceeding while the catalogue is stale.";
			const accepted = await handleChatInput(cold.id, { type: "text", text: submitted });
			assert.equal(accepted.status, 200);
			assert.equal((await coldCheck).status, 409);
			const turn = runningTurn(cold.id);
			if (turn) await new Response(turn.subscribe()).text();
			assert.match(JSON.stringify(chatStore.getChat(cold.id)!.messages), /Synthetic answer/);
		} finally { staleCatalog.mock.restore(); }
		// Refresh now that the synthetic clock is reset. A future cache
		// timestamp from the test cannot leak into subsequent real timings.
		await refreshAntigravityCatalog({ force: true });
		const all = await events();
		assert.deepEqual(all.slice(firstTurns.length, firstTurns.length+2), [{ args: ["usage", "--json"] }, { args: ["--version"] }]);
		assert.equal(all.filter(call => call.args?.[0] === "usage").length, 3);
		assert.equal(all.filter(call => call.method === "session/prompt").length, 2);

		const { reserveAntigravityUsage } = await import("../src/agent/antigravity/activity.ts");
		const hold = reserveAntigravityUsage();
		assert.ok(hold);
		try {
			const deadline = AbortSignal.timeout;
			let boundedWait = false;
			t.mock.method(AbortSignal, "timeout", (milliseconds: number) => {
				if (milliseconds === 10_000) { boundedWait = true; return deadline(35); }
				return deadline(milliseconds);
			});
			const { userFacingTextOf } = await import("../src/core/native-messages.ts");
			const { endsInFailedTurn } = await import("../src/core/input-events.ts");
			const chat = chatStore.createChat("Quota wait fixture");
			chatStore.saveSettings(chat.id, { model: { provider: "antigravity", id: "fixture-model" } });
			const submitted = "Keep this learner text for retry.";
			const accepted = await handleChatInput(chat.id, { type: "text", text: submitted });
			assert.equal(accepted.status, 200);
			const task = runningTurn(chat.id);
			assert.ok(task, "the native host owns the turn before the bounded wait ends");
			const wire = await new Response(task.subscribe()).text();
			assert(boundedWait, "used the production 10-second host wait");
			assert.match(wire, /Antigravity is still finishing a usage check/);
			const saved = chatStore.getChat(chat.id)!.messages;
			assert.equal(saved.filter(message => message.role === "user" && userFacingTextOf(message.content).join("") === submitted).length, 1);
			assert(endsInFailedTurn(saved), "the usual learner Retry remains available");
			assert.deepEqual(await events(), all, "No extra CLI launched or native prompt dispatched");

			assert.equal(hold.signal.aborted, true, "the native host interrupted quota without claiming it retired");
		} finally { hold.release(); }
	} finally {
		// If setup aborts unexpectedly, unblock only the synthetic children.
		await Promise.allSettled([writeFile(releaseUsage, ""), writeFile(resumePrompt, "")]);
		for (const key of Object.keys(process.env)) if (!(key in former)) delete process.env[key];
		Object.assign(process.env, former);
		await rm(dir, { recursive: true, force: true });
	}
});
