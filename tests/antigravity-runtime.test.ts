import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync } from "node:fs";
import { lstat, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import test, { after } from "node:test";
import { Agent, type AgentMessage } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { askUserQuestionTool } from "../src/agent/tools.ts";
import { readTool } from "../src/agent/tools/read.ts";
import { questionResult } from "../src/agent/tool-execute.ts";
import { newAnswerResult, newGraphContextMessage, toLlmMessages } from "../src/core/native-messages.ts";
import { newCompactionMarker } from "../src/core/compaction.ts";
import { buildJobFailureSteer } from "../src/core/contracts/jobs.ts";
import { createAcpFrontendAgent, closeLiveAcpSession, commitLiveAcpSession, hasEphemeralAcpResume, verifyAcpResumePrefix, type AcpFrontendOptions, type RunAcpBinary } from "../src/agent/antigravity/acp-agent.ts";
import { modelFromAntigravityOffer } from "../src/agent/antigravity/catalog.ts";
import { AcpClient } from "../src/agent/antigravity/acp-client.ts";
import { ANTIGRAVITY_MAX_PROMPT_BYTES } from "../src/agent/antigravity/prompt-budget.ts";
import { rejectAntigravityStream } from "../src/agent/antigravity/provider.ts";
import { PATHS } from "../config.ts";

// Resumable workdirs outlive individual runs but must not outlive this suite.
const tmpEnv = process.platform === "win32" ? "TEMP" : "TMPDIR";
const previousTmp = process.env[tmpEnv];
const workdirRoot = mkdtempSync(join(tmpdir(), "lh-agy-runtime-"));
process.env[tmpEnv] = workdirRoot;
after(async () => {
	if (previousTmp === undefined) delete process.env[tmpEnv];
	else process.env[tmpEnv] = previousTmp;
	await rm(workdirRoot, { recursive: true, force: true });
});

const model = modelFromAntigravityOffer({ id: "gemini-4-neon", name: "Gemini Neon" });
const offer = { configOptions: [{ id: "model", type: "select", currentValue: model.id, options: [{ value: model.id, name: model.name }] }] };
type Request = { id?: number; method: string; params?: Record<string, unknown> };
type RequestPermission = (toolCall: object, sessionId?: string) => Promise<unknown>;
function fakeAgy(handle: (message: Request, respond: (result: unknown, id?: number) => void, update: (update: unknown, sessionId?: string) => void, requestPermission: RequestPermission) => void | Promise<void>, sessionId = "native-session", initialize: boolean | Promise<void> = true, capabilities: object = { mcpCapabilities: { http: true }, sessionCapabilities: { resume: {}, close: {} } }, list = true, version = "1.5.28", faults: { earlyCall?: "valid" | "missing-id"; closeResponse?: unknown; closeFault?: "eof" | "timeout" | "error"; cancelFault?: "eof" | "error"; lateCloseUpdate?: boolean; beforeCloseAck?: () => Promise<void>; eofAfterPrompt?: boolean; stubborn?: boolean; initialConfigOptions?: readonly object[]; confirmPrompt?: (confirm: () => void) => void } = {}) {
	const observed: Request[] = [];
	const events = new EventEmitter();
	let processes = 0;
	let killed = 0;
	const workdirs: string[] = [];
	const settlement: string[] = [];
	const run: RunAcpBinary = (_args, options) => {
		processes++;
		workdirs.push(options.cwd);
		const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
		if (faults.confirmPrompt) {
			const write = stdin.write.bind(stdin);
			stdin.write = ((line: string, callback: (error?: Error | null) => void) =>
				JSON.parse(line).method === "session/prompt"
					? write(line, error => { if (error) callback(error); else faults.confirmPrompt!(() => callback()); })
					: write(line, callback)) as typeof stdin.write;
		}
		const rl = createInterface({ input: stdin, crlfDelay: Infinity });
		const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr, exitCode: null, signalCode: null, kill: () => {
			killed++;
			settlement.push("retire");
			if (faults.stubborn) return true; // synthetic unconfirmed retirement, no OS process
			child.exitCode = 0 as never;
			rl.close(); stdout.end(); stderr.end(); child.emit("close", 0, null); return true;
		} });
		const send = (message: unknown) => { if (!stdout.destroyed && !stdout.writableEnded) stdout.write(`${JSON.stringify(message)}\n`); };
		let latestPromptId: number | undefined;
		const exit = () => {
			child.exitCode = 0 as never;
			rl.close(); stdout.end(); stderr.end(); child.emit("close", 0, null);
			events.emit("fixture-eof");
		};
		rl.on("line", line => {
			const message = JSON.parse(line) as Request;
			if (!message.method) { events.emit(`permission:${message.id}`, message); return; }
			if (message.method === "session/prompt") latestPromptId = message.id;
			observed.push(message);
			events.emit(message.method, message);
			const respond = (result: unknown, id = message.id) => {
				if (message.method === "session/close") settlement.push("close-ack");
				send({ jsonrpc: "2.0", id, result });
				if (message.method === "session/prompt" && faults.eofAfterPrompt) setImmediate(exit);
			};
			const update = (update: unknown, id = sessionId) => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: id, update } });
			void (async () => {
				if (message.method === "initialize") {
					if (initialize) {
						if (initialize !== true) await initialize;
						respond({ protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version }, agentCapabilities: capabilities });
					}
					return;
				}
				if (list && (message.method === "session/new" || message.method === "session/resume")) {
					for (const server of message.params?.mcpServers as Array<{ url: string; headers: Array<{ name: string; value: string }> }>) {
						const headers = { "Content-Type": "application/json", ...Object.fromEntries(server.headers.map(header => [header.name, header.value])) };
						if (faults.earlyCall) {
							await fetch(server.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", ...(faults.earlyCall === "valid" ? { id: "early" } : {}), method: "tools/call", params: { name: "ask_user_question", arguments: { question: "Early" } } }) });
						}
						const response = await fetch(server.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: "list", method: "tools/list" }) });
						assert.ok(Array.isArray((await response.json()).result?.tools));
					}
				}
				if (message.method === "session/new") respond({ sessionId, configOptions: faults.initialConfigOptions ?? offer.configOptions });
				else if (message.method === "session/close") {
					settlement.push("close-request");
					if (faults.lateCloseUpdate) update(text("late during close"));
					if (faults.beforeCloseAck) await faults.beforeCloseAck();
					if (faults.closeFault === "eof") exit();
					else if (faults.closeFault === "error") send({ jsonrpc: "2.0", id: message.id, error: { code: -32603 } });
					else if (faults.closeFault !== "timeout") respond(Object.hasOwn(faults, "closeResponse") ? faults.closeResponse : {});
				}
				else if (message.method === "session/cancel" && faults.cancelFault === "eof") exit();
				else if (message.method === "session/cancel" && faults.cancelFault === "error") send({ jsonrpc: "2.0", id: latestPromptId, error: { code: -32603 } });
				else await handle(message, respond, update, async (toolCall, id = sessionId) => {
					// A separate ACP process cannot reply in the request's write stack.
					await Promise.resolve();
					const permissionId = randomUUID();
					const reply = once(events, `permission:${permissionId}`);
					send({ jsonrpc: "2.0", id: permissionId, method: "session/request_permission", params: { sessionId: id, toolCall, options: [{ kind: "allow_once", optionId: "allow" }, { kind: "reject_once", optionId: "deny" }] } });
					return (await reply)[0].result;
				});
			})().catch(error => send({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: String(error) } }));
		});
		return child as unknown as ChildProcessWithoutNullStreams;
	};
	return { run, observed, events, workdirs, settlement, processes: () => processes, killed: () => killed };
}
function agent(options: AcpFrontendOptions, messages: AgentMessage[] = [], systemPrompt = "Tutor") {
	return createAcpFrontendAgent(new Agent({ initialState: { model, systemPrompt, messages, thinkingLevel: "off" }, streamFn: rejectAntigravityStream, steeringMode: "all" }), options);
}
const user = (content: string): AgentMessage => ({ role: "user", timestamp: Date.now(), content });
const text = (text: string) => ({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const transcript = (messages: readonly AgentMessage[]) => messages.filter(message => message.role !== "system");
const prompts = (fixture: ReturnType<typeof fakeAgy>) => fixture.observed.filter(request => request.method === "session/prompt");
function scratchPath(owner: string): string {
	return join(tmpdir(), `lh-agy-acp-${createHash("sha256").update(JSON.stringify([PATHS.data, owner])).digest("hex")}`);
}

test("native resume refuses a file or junction at its cwd before invalidating the reference", { timeout: 5000 }, async () => {
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/prompt") { update(text("answer")); respond({ stopReason: "end_turn" }); }
	});
	const chatId = "runtime-unsafe-cwd";
	const cwd = scratchPath(chatId), target = `${cwd}-target`;
	try {
		const first = agent({ chatId, runAcp: fixture.run });
		await first.prompt("one");
		const saved = transcript(first.state.messages);
		const reference = commitLiveAcpSession(chatId, saved);
		assert.ok(reference);
		await rm(cwd, { force: true, recursive: true });
		await mkdir(target, { mode: 0o700 });
		const sentinel = join(target, "keep.txt");
		await writeFile(sentinel, "target contents");

		for (const kind of ["file", "junction"] as const) {
			if (kind === "file") await writeFile(cwd, "occupant");
			else await symlink(target, cwd, "junction");
			let invalidated = false;
			const next = agent({ chatId, resume: reference, runAcp: fixture.run, invalidateResume() { invalidated = true; } }, [...saved, user("two")]);
			await next.continue();
			const final = next.state.messages.at(-1);
			assert.ok(final?.role === "assistant" && final.stopReason === "error", kind);
			assert.match(final.errorMessage ?? "", /Antigravity.*working folder/);
			assert.equal(invalidated, false, kind);
			assert.equal(fixture.processes(), 1, kind);
			if (kind === "file") assert.equal(await readFile(cwd, "utf8"), "occupant");
			else assert.ok((await lstat(cwd)).isSymbolicLink());
			assert.equal(await readFile(sentinel, "utf8"), "target contents");
			await rm(cwd);
		}
	} finally { await closeLiveAcpSession(chatId); }
});

test("ownerless native one-shots get separate scratch directories removed after retirement", { timeout: 5000 }, async () => {
	const fixture = fakeAgy(async (message, respond, update) => {
		if (message.method === "session/prompt") {
			await writeFile(join(fixture.workdirs.at(-1)!, "fixture.txt"), "one-shot contents");
			update(text("answer"));
			respond({ stopReason: "end_turn" });
		}
	});
	for (const input of ["one", "two"]) {
		const wrapped = agent({ runAcp: fixture.run });
		await wrapped.prompt(input);
		const final = wrapped.state.messages.at(-1);
		assert.ok(final?.role === "assistant" && final.stopReason === "stop");
		assert.deepEqual(fixture.settlement.slice(-2), ["close-ack", "retire"]);
		await assert.rejects(lstat(fixture.workdirs.at(-1)!), { code: "ENOENT" });
	}
	assert.equal(new Set(fixture.workdirs).size, 2);
});

for (const [label, setting, currentValue, requested] of [
	["permission mode", "mode", "yolo", "default"],
	["thinking level", "effort", "high", "off"],
] as const) {
	test(`rejects model drift in the ${label} ACK before sending a prompt`, { timeout: 5000 }, async () => {
		const option = { id: setting, type: "select", currentValue, options: [{ value: currentValue }, { value: requested }] };
		const fixture = fakeAgy((message, respond, update) => {
			if (message.method === "session/set_config_option") {
				assert.deepEqual(message.params, { sessionId: "native-session", configId: setting, value: requested });
				respond({ configOptions: [
					{ ...offer.configOptions[0]!, currentValue: "unexpected-model" },
					{ ...option, currentValue: requested },
				] });
			}
			if (message.method === "session/prompt") {
				update(text("Unexpected inference"));
				respond({ stopReason: "end_turn" });
			}
		}, "native-session", true, undefined, false, undefined, { initialConfigOptions: [...offer.configOptions, option] });
		const dispatched: (readonly AgentMessage[])[] = [];
		const wrapped = agent({ runAcp: fixture.run, onPromptDispatched: messages => dispatched.push(messages) });
		await wrapped.prompt("Synthetic learner input");
		await wrapped.waitForIdle();
		assert.ok(fixture.observed.some(request => request.method === "session/set_config_option"), "exercise the configuration ACK");
		assert.equal(prompts(fixture).length, 0);
		assert.deepEqual(dispatched, []);
		const final = wrapped.state.messages.at(-1);
		assert.ok(final?.role === "assistant" && final.stopReason === "error");
		assert.match(final.errorMessage ?? "", /did not confirm the selected model/);
		assert.equal(fixture.killed(), 1);
	});
}

// AGY native steer: original request's response ends only that request, not
// the run. Await listeners and expose the same state/signal/queue contract.
test("native steering uses a second ACP prompt and settles on its own response", { timeout: 5000 }, async () => {
	let original: number | undefined;
	let completeSteer: (() => void) | undefined;
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method !== "session/prompt") return;
		if (original === undefined) { original = message.id; update(text("initial")); }
		else {
			respond({ stopReason: "cancelled", usage: { inputTokens: 3, outputTokens: 1 } }, original);
			update(text("wrong-session"), "other-session");
			update(text("corrected"));
			completeSteer = () => respond({ stopReason: "end_turn", usage: { inputTokens: 4, outputTokens: 2 } });
		}
	});
	const usage: number[] = [];
	const dispatches: (readonly AgentMessage[])[] = [];
	const wrapped = agent({ runAcp: fixture.run, onUsage: value => usage.push(value.totalTokens), onPromptDispatched: messages => dispatches.push(messages) });
	const events: string[] = [];
	let initialSeen!: () => void;
	const first = new Promise<void>(resolve => { initialSeen = resolve; });
	let finishListener!: () => void;
	const listenerGate = new Promise<void>(resolve => { finishListener = resolve; });
	let agentEnd!: () => void;
	const end = new Promise<void>(resolve => { agentEnd = resolve; });
	wrapped.subscribe(async event => {
		events.push(event.type);
		if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta" && event.assistantMessageEvent.delta === "initial") initialSeen();
		if (event.type === "agent_end") { agentEnd(); await listenerGate; }
	});
	const running = wrapped.prompt("initial input");
	await first;
	assert.equal(wrapped.state.isStreaming, true);
	const second = once(fixture.events, "session/prompt");
	wrapped.steer(user("correction"));
	await second;
	assert.deepEqual(prompts(fixture)[1]?.params?.prompt, [{ type: "text", text: "correction" }]);
	assert.equal(events.includes("agent_end"), false);
	assert.ok(completeSteer);
	completeSteer();
	await end;
	assert.equal(wrapped.state.isStreaming, true, "awaited agent_end listeners retain liveness");
	finishListener();
	await running;
	await wrapped.waitForIdle();
	assert.equal(wrapped.state.isStreaming, false);
	assert.equal(events.filter(event => event === "agent_end").length, 1);
	assert.deepEqual(fixture.observed.at(-1), { jsonrpc: "2.0", id: fixture.observed.at(-1)?.id, method: "session/close", params: { sessionId: "native-session" } });
	assert.equal(fixture.killed(), 1);
	assert.deepEqual(fixture.settlement, ["close-request", "close-ack", "retire"]);
	assert.deepEqual(usage, [4, 6]);
	assert.equal(dispatches.length, 2);
	assert.doesNotMatch(JSON.stringify(dispatches[0]), /correction/);
	assert.match(JSON.stringify(dispatches[1]), /correction/);
	const messages = transcript(wrapped.state.messages);
	assert.deepEqual(messages.map(message => message.role), ["user", "assistant", "user", "assistant"]);
	const last = messages.at(-1);
	assert.ok(last?.role === "assistant");
	assert.deepEqual(last.content, [{ type: "text", text: "corrected" }]);
});

for (const revokeBeforeWrite of [false, true]) {
	test(`first learner write ${revokeBeforeWrite ? "drops newly revoked" : "coalesces current"} prequeued job cargo`, { timeout: 5000 }, async () => {
		const held = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const lifetime = new AbortController();
		const fixture = fakeAgy((message, respond, update) => {
			if (message.method !== "session/prompt") return;
			update(text("Visible reply"));
			respond({ stopReason: "end_turn" });
		});
		const confirmations: Array<{ source: readonly AgentMessage[]; guarded: boolean }> = [];
		let prepared = "";
		const wrapped = createAcpFrontendAgent(new Agent({ initialState: { model, systemPrompt: "Tutor" }, streamFn: rejectAntigravityStream,
			prepareRequest: request => {
				prepared = JSON.stringify(request.context.messages);
				return { context: { ...request.context, messages: request.context.messages.map(message => ({ ...message })) } };
			},
		}), {
			runAcp: fixture.run,
			steerAuthority: { assertCurrent: () => lifetime.signal.throwIfAborted(), signal: lifetime.signal, isAutomatic: message => message.role === "custom" },
			acquireRequest: async () => { held.resolve(); await release.promise; return () => {}; },
			onPromptDispatched: (source, guarded) => confirmations.push({ source, guarded }),
		});
		wrapped.steer(buildJobFailureSteer({ id: "queued-fixture", kind: "research", toolCallId: "fixture-tool" }, "PRIVATE JOB CARGO"));
		const running = wrapped.prompt("LEARNER INPUT");
		await held.promise;
		if (revokeBeforeWrite) lifetime.abort();
		release.resolve();
		await running;
		assert.match(prepared, /PRIVATE JOB CARGO/, "valid cargo is in context before the held dispatch boundary");
		assert.equal(prompts(fixture).length, 1);
		assert.equal(confirmations.length, 1);
		assert.equal(confirmations[0]!.guarded, false);
		assert.equal(fixture.observed.some(request => request.method === "session/cancel"), false);
		const checkCargo = revokeBeforeWrite ? assert.doesNotMatch : assert.match;
		for (const value of [prompts(fixture)[0]?.params?.prompt, confirmations[0]!.source, wrapped.state.messages]) {
			const json = JSON.stringify(value);
			assert.match(json, /LEARNER INPUT/);
			checkCargo(json, /PRIVATE JOB CARGO/);
		}
		assert.match(JSON.stringify(wrapped.state.messages), /Visible reply/);
	});
}

for (const confirmOld of [true, false]) test(`delayed successful learner write releases held output without changing the prior receipt (${confirmOld ? "current" : "revoked"} old receipt)`, { timeout: 5000 }, async () => {
	const first = Promise.withResolvers<void>();
	const writesReached = Promise.withResolvers<void>();
	const finishJoined = Promise.withResolvers<() => void>();
	const confirmations: (() => void)[] = [];
	const lifetime = new AbortController();
	const authority = { assertCurrent: () => lifetime.signal.throwIfAborted(), signal: lifetime.signal };
	let previousId: number | undefined;
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method !== "session/prompt") return;
		if (previousId === undefined) { previousId = message.id; first.resolve(); return; }
		finishJoined.resolve(() => {
			update(text("Late untagged automatic output"));
			respond({ stopReason: "cancelled" }, previousId);
			update(text("Learner correction result"));
			respond({ stopReason: "end_turn" });
		});
	}, undefined, true, undefined, true, undefined, { confirmPrompt: confirm => {
		confirmations.push(confirm);
		if (confirmations.length === 2) writesReached.resolve();
	} });
	const admissions: { source: string; guarded: boolean; prefix: string | undefined }[] = [];
	const wrapped = agent({
		runAcp: fixture.run, authority,
		steerAuthority: { ...authority, isAutomatic: message => message.role === "custom" },
		onPromptDispatched: (source, guarded, prefix) => admissions.push({ source: JSON.stringify(source), guarded, prefix: prefix && JSON.stringify(prefix) }),
	}, [buildJobFailureSteer({ id: "initial-fixture", kind: "research", toolCallId: "fixture-tool" }, "INITIAL AUTOMATIC CARGO")]);
	const seen: string[] = [];
	wrapped.subscribe(event => { if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") seen.push(event.assistantMessageEvent.delta); });
	const running = wrapped.continue();
	await first.promise;
	wrapped.steer(user("LEARNER CORRECTION"));
	await writesReached.promise;
	if (confirmOld) confirmations[0]!();
	lifetime.abort(); // learner bytes arrived, but the client has no receipt yet
	(await finishJoined.promise)();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(admissions.length, confirmOld ? 1 : 0);
	assert.deepEqual(seen, [], "ambiguous updates stay held until stdin succeeds");
	confirmations[1]!();
	if (!confirmOld) confirmations[0]!();
	await running;
	assert.deepEqual(admissions.map(({ guarded }) => guarded), confirmOld ? [true, false] : [false]);
	if (confirmOld) {
		assert.match(admissions[0]!.source, /INITIAL AUTOMATIC CARGO/);
		assert.doesNotMatch(admissions[0]!.source, /LEARNER CORRECTION/);
		assert.equal(admissions[0]!.prefix, undefined);
	}
	const learner = admissions.at(-1)!;
	assert.match(learner.source, /LEARNER CORRECTION/);
	assert.doesNotMatch(learner.source, /INITIAL AUTOMATIC CARGO/);
	assert.equal(learner.prefix, undefined);
	assert.equal(fixture.observed.some(request => request.method === "session/cancel"), false);
	assert.match(JSON.stringify(wrapped.state.messages), /Late untagged automatic output.*Learner correction result/);
});

for (const synchronous of [false, true]) test(`a ${synchronous ? "synchronous" : "delayed"} write failure cannot promote an automatic turn the learner did not join`, { timeout: 5000 }, async () => {
	const lifetime = new AbortController();
	const authority = { signal: lifetime.signal, assertCurrent: () => lifetime.signal.throwIfAborted() };
	const attempt = Promise.withResolvers<(error: Error) => void>();
	let updateOld: ((value: unknown) => void) | undefined;
	let finishOld: (() => void) | undefined;
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/prompt") {
			updateOld = update;
			finishOld = () => respond({ stopReason: "end_turn" });
		}
	});
	const runAcp: NonNullable<AcpFrontendOptions["runAcp"]> = (args, opts) => {
		const child = fixture.run(args, opts)!;
		const write = child.stdin.write.bind(child.stdin);
		child.stdin.write = ((line: string, callback: (error?: Error | null) => void) => {
			if (line.includes("UNSENT LEARNER")) {
				if (synchronous) {
					lifetime.abort();
					updateOld!(text("LATE AUTOMATIC RESULT"));
					finishOld!();
					throw Object.assign(new Error("broken pipe"), { code: "EPIPE" });
				}
				attempt.resolve(callback);
				return false;
			}
			return write(line, callback);
		}) as typeof child.stdin.write;
		return child;
	};
	const marker = buildJobFailureSteer({ id: "write-failure-fixture", kind: "research", toolCallId: "fixture-tool" }, "Guarded marker");
	const wrapped = agent({ runAcp, authority, steerAuthority: { ...authority, isAutomatic: message => message.role === "custom" } }, [marker]);
	const seen: string[] = [];
	wrapped.subscribe(event => { if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") seen.push(event.assistantMessageEvent.delta); });
	const atFirst = once(fixture.events, "session/prompt");
	const running = wrapped.continue().then(() => undefined, error => error);
	await atFirst;
	wrapped.steer(user("UNSENT LEARNER"));
	if (!synchronous) {
		const fail = await attempt.promise;
		lifetime.abort();
		updateOld!(text("LATE AUTOMATIC RESULT"));
		await new Promise<void>(resolve => setImmediate(resolve));
		fail(Object.assign(new Error("broken pipe"), { code: "EPIPE" }));
	}
	const failure = await running;
	assert.equal(prompts(fixture).length, 1, "no learner bytes reached ACP stdin");
	assert.deepEqual(seen, []);
	assert.doesNotMatch(JSON.stringify(wrapped.state.messages), /LATE AUTOMATIC RESULT/);
	assert.match(String(failure), /could not send your input/);
});

for (const timing of ["current", "revoked after rollback", "revoked before rollback"] as const) test(`permission behind a failed provisional learner join: ${timing}`, { timeout: 5000 }, async () => {
	const lifetime = new AbortController();
	const authority = { signal: lifetime.signal, assertCurrent: () => lifetime.signal.throwIfAborted() };
	const held = Promise.withResolvers<(error: Error) => void>();
	const first = Promise.withResolvers<() => void>();
	const replies: Array<{ afterRevocation: boolean; result: unknown }> = [];
	let child: ChildProcessWithoutNullStreams;
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/prompt") first.resolve(() => { update(text("Automatic result")); respond({ stopReason: "end_turn" }); });
	});
	const runAcp: RunAcpBinary = (args, opts) => {
		child = fixture.run(args, opts)!;
		const write = child.stdin.write.bind(child.stdin);
		child.stdin.write = ((line: string, callback: (error?: Error | null) => void) => {
			if (line.includes("UNSENT FIXTURE LEARNER")) { held.resolve(callback); return false; }
			const payload = JSON.parse(line) as { id?: string | number; result?: unknown };
			if (payload.id === "fixture-permission") replies.push({ afterRevocation: lifetime.signal.aborted, result: payload.result });
			return write(line, callback);
		}) as typeof child.stdin.write;
		return child;
	};
	const marker = buildJobFailureSteer({ id: "permission-fixture", kind: "research", toolCallId: "fixture-tool" }, "Guarded marker");
	const wrapped = createAcpFrontendAgent(new Agent({ initialState: { model, systemPrompt: "Tutor", messages: [marker], tools: [askUserQuestionTool], thinkingLevel: "off" }, streamFn: rejectAntigravityStream, steeringMode: "all" }), { runAcp, authority, steerAuthority: { ...authority, isAutomatic: message => message.role === "custom" } });
	const running = wrapped.continue().then(() => undefined, error => error);
	const finish = await first.promise;
	wrapped.steer(user("UNSENT FIXTURE LEARNER"));
	const fail = await held.promise;
	(child!.stdout as PassThrough).write(`${JSON.stringify({ jsonrpc: "2.0", id: "fixture-permission", method: "session/request_permission", params: {
		sessionId: "native-session", toolCall: { name: "mcp_learnharness_ask_user_question" }, options: [{ kind: "allow_once", optionId: "permit" }],
	} })}\n`);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(replies, [], "no permission before the provisional join settles");
	if (timing === "revoked before rollback") lifetime.abort();
	fail(Object.assign(new Error("broken pipe"), { code: "EPIPE" }));
	// Rollback releases the permission decision's waiter. Queue revocation
	// between that decision microtask and the already-resolved reply callback.
	if (timing === "revoked after rollback") queueMicrotask(() => lifetime.abort());
	await new Promise<void>(resolve => setImmediate(resolve));
	finish();
	assert.match(String(await running), /could not send your input/);
	assert.equal(prompts(fixture).length, 1, "the learner write never reached ACP");
	if (timing === "current") assert.deepEqual(replies, [{ afterRevocation: false, result: { outcome: { outcome: "selected", optionId: "permit" } } }]);
	else if (timing === "revoked before rollback") assert.deepEqual(replies, [], "the retiring writer need not receive a reply");
	else assert.deepEqual(replies, [{ afterRevocation: true, result: { outcome: { outcome: "cancelled" } } }]);
});

test("a parked learner in an idle wake's first stdin write makes that write foreground", { timeout: 5000 }, async () => {
	const lifetime = new AbortController();
	const onWire = Promise.withResolvers<() => void>();
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method !== "session/prompt") return;
		onWire.resolve(() => { update(text("Joined reply")); respond({ stopReason: "end_turn" }); });
	});
	const authority = { assertCurrent: () => lifetime.signal.throwIfAborted(), signal: lifetime.signal };
	const cargo = buildJobFailureSteer({ id: "idle-fixture", kind: "research", toolCallId: "fixture-tool" }, "IDLE AUTOMATIC CARGO");
	const admissions: boolean[] = [];
	const wrapped = agent({ runAcp: fixture.run, authority, steerAuthority: { ...authority, isAutomatic: message => message.role === "custom" },
		onPromptDispatched: (_messages, guarded) => admissions.push(guarded),
	}, [cargo]);
	wrapped.steer(user("PARKED LEARNER"));
	const running = wrapped.continue();
	const finish = await onWire.promise;
	lifetime.abort();
	finish();
	await running;
	assert.equal(prompts(fixture).length, 1);
	assert.deepEqual(admissions, [false]);
	assert.match(JSON.stringify(prompts(fixture)[0]?.params?.prompt), /IDLE AUTOMATIC CARGO.*PARKED LEARNER/);
	assert.match(JSON.stringify(wrapped.state.messages), /Joined reply/);
	assert.equal(fixture.observed.some(request => request.method === "session/cancel"), false);
});

test("revocation before the learner steer's stdin write does not promote guarded output", { timeout: 5000 }, async () => {
	const automaticOnWire = Promise.withResolvers<void>();
	const preparingCorrection = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const lifetime = new AbortController();
	let preparations = 0;
	let prevId: number | undefined;
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/cancel") {
			update(text("LATE GUARDED REPLY"));
			respond({ stopReason: "cancelled" }, prevId);
		}
		if (message.method !== "session/prompt") return;
		if (prevId !== undefined) respond({ stopReason: "cancelled" }, prevId);
		prevId = message.id;
		update(text("Still guarded")); automaticOnWire.resolve();
	});
	const authority = { assertCurrent: () => lifetime.signal.throwIfAborted(), signal: lifetime.signal };
	const cargo = buildJobFailureSteer({ id: "hold-revoke-fixture", kind: "research", toolCallId: "fixture-tool" }, "Automatic cargo");
	const wrapped = createAcpFrontendAgent(new Agent({ initialState: { model, systemPrompt: "Tutor", messages: [cargo] }, streamFn: rejectAntigravityStream,
		prepareRequest: async () => { if (++preparations === 2) { preparingCorrection.resolve(); await release.promise; } },
	}), {
		runAcp: fixture.run, authority,
		steerAuthority: { ...authority, isAutomatic: message => message.role === "custom" },
	});
	const events: string[] = [];
	wrapped.subscribe(event => { if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") events.push(event.assistantMessageEvent.delta); });
	const running = wrapped.continue();
	await automaticOnWire.promise;
	wrapped.steer(user("NOT YET WRITTEN"));
	await preparingCorrection.promise;
	lifetime.abort();
	release.resolve();
	await running;
	assert.equal(prompts(fixture).length, 1);
	assert(fixture.observed.some(request => request.method === "session/cancel"));
	assert(!events.includes("LATE GUARDED REPLY"));
	assert.doesNotMatch(JSON.stringify(wrapped.state.messages), /LATE GUARDED REPLY|NOT YET WRITTEN|Still guarded/);
});

test("the ACP dispatch fence runs even after serializing a request, but never blocks retirement", async () => {
	const fixture = fakeAgy(() => {});
	const child = fixture.run([], { cwd: ".", env: { NODE_ENV: "test" } });
	assert(child);
	const client = new AcpClient(child);
	let current = true;
	try {
		const request = client.request("session/set_config_option", { toJSON: () => { current = false; return { source: "PRIVATE" }; } }, {
			assertDispatch() { if (!current) throw new DOMException("Saved binding revoked", "AbortError"); },
			timeoutMs: 100,
		});
		await assert.rejects(request, { name: "AbortError" });
		assert.deepEqual(fixture.observed, []);
		await client.closeSession("native-session");
		assert.deepEqual(fixture.observed.map(({ method }) => method), ["session/close"]);
	} finally { await client.closeAndWait(); }
});

for (const stage of ["render completion", "render error", "visual nudge response", "PDF nudge response"] as const) {
	test(`revoked ACP worker cannot consume its ${stage}`, { timeout: 10_000 }, async () => {
		const pdf = stage === "PDF nudge response";
		const duringRender = stage.startsWith("render");
		const held = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const lifetime = new AbortController();
		const usage: number[] = [];
		const lateActivity: string[] = [];
		const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
		let server: { url: string; headers: Array<{ name: string; value: string }> };
		const fixture = fakeAgy(async (message, respond, update) => {
			if (message.method === "session/resume") { respond(offer); return; }
			if (message.method !== "session/prompt") return;
			if (!pdf && prompts(fixture).length === 1) {
				const res = await fetch(server.url, { method: "POST",
					headers: { "Content-Type": "application/json", ...Object.fromEntries(server.headers.map(header => [header.name, header.value])) },
					body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "write_svg", arguments: { svg: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>' } } }),
				});
				assert.equal((await res.json()).result.isError, false);
			}
			update(text("Unverified result"));
			respond({ stopReason: "end_turn", usage: { inputTokens: 7, outputTokens: 3 } });
		});
		fixture.events.on("session/new", (message: Request) => { server = (message.params?.mcpServers as typeof server[])[0]!; });
		const options = {
			engine: { model, level: "off" as const, streamFn: rejectAntigravityStream, assertDispatch: () => lifetime.signal.throwIfAborted(), acpAuthoritySignal: lifetime.signal },
			runAcp: fixture.run,
			onUsage: ({ totalTokens }: { totalTokens: number }) => {
				usage.push(totalTokens);
				if (!duringRender && usage.length === 2) lifetime.abort();
			},
			onActivity: (line: string) => { if (lifetime.signal.aborted) lateActivity.push(line); },
		};
		const result = pdf
			? (await import("../src/agent/subagents/pdf-reader.ts")).runPdfReaderAgent({ path: `${import.meta.dirname}/fixtures/sample-3page.pdf`, question: "Inspect the PDF" }, options)
			: (await import("../src/agent/subagents/visual-maker.ts")).runVisualMaker({ brief: "Draw a figure" }, {
				...options,
				headless: { unavailableReason: () => null, renderSvg: async () => {
					if (duringRender) { held.resolve(); await release.promise; }
					if (stage === "render error") throw new Error("fixture render failure");
					return png;
				} } as never,
			});
		const rejected = assert.rejects(result, { name: "AbortError" });
		if (duringRender) {
			await Promise.race([held.promise, rejected]);
			lifetime.abort();
			release.resolve();
		}
		await rejected;
		assert.deepEqual(lateActivity, []);
		assert.equal(prompts(fixture).length, duringRender ? 1 : 2);
		assert.deepEqual(usage, duringRender ? [10] : [10, 10], "each admitted response is accounted once");
	});
}

test("host-owned ACP stops before spawn after preparation loses its exact authority", async () => {
	const fixture = fakeAgy((message, respond) => { if (message.method === "session/prompt") respond({ stopReason: "end_turn" }); });
	const ready = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const lifetime = new AbortController();
	const options = { runAcp: fixture.run, authority: { signal: lifetime.signal, assertCurrent: () => lifetime.signal.throwIfAborted() } };
	const wrapped = createAcpFrontendAgent(new Agent({ initialState: { model }, streamFn: rejectAntigravityStream,
		prepareRequest: async () => { ready.resolve(); await release.promise; },
	}), options);
	const running = wrapped.prompt("PRIVATE background input");
	await ready.promise;
	lifetime.abort();
	release.resolve();
	await running;
	assert.equal(fixture.processes(), 0);
	assert.deepEqual(wrapped.state.messages, []);
});

test("revoked native output cannot pass an awaited observer and cannot offer a resume candidate", { timeout: 5000 }, async () => {
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method !== "session/prompt") return;
		update(text("already passed"));
		respond({ stopReason: "end_turn", usage: { inputTokens: 7, outputTokens: 3 } });
	});
	const held = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const lifetime = new AbortController();
	const usage: number[] = [];
	const chatId = "acp-revoked-observer";
	const options = { chatId, runAcp: fixture.run, authority: { signal: lifetime.signal, assertCurrent: () => lifetime.signal.throwIfAborted() }, onUsage: (value: { totalTokens: number }) => usage.push(value.totalTokens) };
	const wrapped = agent(options);
	wrapped.subscribe(async event => {
		if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") { held.resolve(); await release.promise; }
	});
	const received: unknown[] = [];
	wrapped.subscribe(event => { if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") received.push(event); });
	try {
		const running = wrapped.prompt("PRIVATE background input");
		await held.promise;
		lifetime.abort();
		release.resolve();
		await running;
		assert.deepEqual(usage, [10], "a reported admitted response is counted once");
		assert.deepEqual(received, []);
		assert.deepEqual(transcript(wrapped.state.messages), []);
		assert.equal(commitLiveAcpSession(chatId, wrapped.state.messages), undefined);
		assert.equal(fixture.killed(), 1);
	} finally { release.resolve(); await closeLiveAcpSession(chatId); }
});

test("a queued host steer must re-admit on a later learner write without cancelling the learner prompt", { timeout: 5000 }, async () => {
	const first = Promise.withResolvers<() => void>();
	const steeringPreparation = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const lifetime = new AbortController();
	let preparations = 0;
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method !== "session/prompt") return;
		if (prompts(fixture).length === 1) {
			update(text("Learner reply"));
			first.resolve(() => respond({ stopReason: "end_turn" }));
		} else { update(text("Correction reply")); respond({ stopReason: "end_turn" }); }
	});
	const options = { runAcp: fixture.run, steerAuthority: { signal: lifetime.signal,
		assertCurrent: () => lifetime.signal.throwIfAborted(), isAutomatic: (message: AgentMessage) => message.role === "custom" } };
	const wrapped = createAcpFrontendAgent(new Agent({ initialState: { model, systemPrompt: "Tutor" }, streamFn: rejectAntigravityStream,
		prepareRequest: async () => {
			if (++preparations === 2) { steeringPreparation.resolve(); await release.promise; }
		},
	}), options);
	const running = wrapped.prompt("Learner input");
	const finish = await first.promise;
	wrapped.steer(buildJobFailureSteer({ id: "queued-fixture", kind: "research", toolCallId: "fixture-tool" }, "PRIVATE automatic cargo"));
	wrapped.steer(user("Learner correction"));
	await steeringPreparation.promise;
	lifetime.abort();
	release.resolve();
	finish();
	await running;
	assert.equal(prompts(fixture).length, 2);
	const correction = JSON.stringify(prompts(fixture)[1]?.params?.prompt);
	assert.match(correction, /Learner correction/);
	assert.doesNotMatch(correction, /PRIVATE automatic cargo/);
	assert.match(JSON.stringify(wrapped.state.messages), /Correction reply/);
	assert.doesNotMatch(JSON.stringify(wrapped.state.messages), /PRIVATE automatic cargo/);
	assert.equal(fixture.observed.some(request => request.method === "session/cancel"), false);
});

test("ordinary ACP learner runs continue to send automatic-only steers in the live session", { timeout: 5000 }, async () => {
	const learner = Promise.withResolvers<void>();
	let firstId: number | undefined;
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method !== "session/prompt") return;
		if (firstId === undefined) { firstId = message.id; learner.resolve(); return; }
		respond({ stopReason: "cancelled" }, firstId);
		update(text("Ordinary automatic reply"));
		respond({ stopReason: "end_turn" });
	});
	const wrapped = agent({ runAcp: fixture.run });
	const running = wrapped.prompt("Ordinary learner input");
	await learner.promise;
	wrapped.steer(buildJobFailureSteer({ id: "ordinary-fixture", kind: "research", toolCallId: "fixture-tool" }, "Ordinary automatic cargo"));
	await running;
	assert.equal(prompts(fixture).length, 2);
	assert.match(JSON.stringify(prompts(fixture)[1]?.params?.prompt), /Ordinary automatic cargo/);
	assert.match(JSON.stringify(wrapped.state.messages), /Ordinary automatic reply/);
});

test("an MCP call cannot execute or return while a learner join is awaiting stdin confirmation", { timeout: 5000 }, async () => {
	const lifetime = new AbortController();
	const authority = { assertCurrent: () => lifetime.signal.throwIfAborted(), signal: lifetime.signal };
	const joinReceipt = Promise.withResolvers<() => void>();
	const startCall = Promise.withResolvers<void>();
	const beganHttp = Promise.withResolvers<void>();
	let executions = 0;
	let returned: string | undefined;
	const tool = { name: "joined_tool", label: "Joined tool", description: "Fixture", parameters: Type.Object({}),
		execute: async () => { executions++; return { content: [{ type: "text" as const, text: "Joined tool result" }], details: {} }; },
	};
	let server: { url: string; headers: Array<{ name: string; value: string }> };
	let older: number | undefined;
	let writes = 0;
	const fixture = fakeAgy(async (message, respond, update) => {
		if (message.method !== "session/prompt") return;
		if (older === undefined) { older = message.id; return; }
		await startCall.promise;
		const head = Object.fromEntries(server.headers.map(header => [header.name, header.value]));
		const reply = fetch(server.url, { method: "POST", headers: { "Content-Type": "application/json", ...head }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool.name, arguments: {} } }) });
		beganHttp.resolve();
		returned = await (await reply).text();
		respond({ stopReason: "cancelled" }, older);
		update(text("Learner answer after tool"));
		respond({ stopReason: "end_turn" });
	}, undefined, true, undefined, true, undefined, { confirmPrompt: confirm => {
		if (++writes === 1) confirm();
		else joinReceipt.resolve(confirm);
	} });
	fixture.events.on("session/new", (event: Request) => { server = (event.params!.mcpServers as typeof server[])[0]!; });
	const marker = buildJobFailureSteer({ id: "joined-tool-fixture", kind: "research", toolCallId: "fixture-tool" }, "Guarded marker");
	const wrapped = createAcpFrontendAgent(new Agent({ initialState: { model, tools: [tool], messages: [marker] }, streamFn: rejectAntigravityStream }), {
		runAcp: fixture.run, authority, steerAuthority: { ...authority, isAutomatic: message => message.role === "custom" },
	});
	const first = once(fixture.events, "session/prompt");
	const running = wrapped.continue();
	await first;
	wrapped.steer(user("Learner joins"));
	const confirm = await joinReceipt.promise;
	lifetime.abort();
	startCall.resolve();
	await beganHttp.promise;
	try {
		await new Promise(resolve => setTimeout(resolve, 50));
		assert.equal(executions, 0);
		assert.equal(returned, undefined);
	} finally { confirm(); await running; }
	assert.equal(executions, 1);
	assert.match(returned ?? "", /Joined tool result/);
	assert.match(JSON.stringify(wrapped.state.messages), /Learner answer after tool/);
});

test("a revoked in-flight MCP result is not returned to AGY or attached to the turn", { timeout: 5000 }, async () => {
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const returned = Promise.withResolvers<unknown>();
	const lifetime = new AbortController();
	const tool = { name: "held_tool", label: "Held", description: "Fixture", parameters: Type.Object({}),
		execute: async () => {
			started.resolve(); await release.promise;
			return { content: [{ type: "text" as const, text: "PRIVATE late output" }], details: {} };
		},
	};
	let server: { url: string; headers: Array<{ name: string; value: string }> };
	const fixture = fakeAgy(async (message, respond) => {
		if (message.method !== "session/prompt") return;
		try {
			const head = Object.fromEntries(server.headers.map(header => [header.name, header.value]));
			const result = await fetch(server.url, { method: "POST", headers: { "Content-Type": "application/json", ...head }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool.name, arguments: {} } }) });
			returned.resolve(await result.text());
		} catch { returned.resolve(undefined); }
		respond({ stopReason: "end_turn" });
	});
	fixture.events.on("session/new", (event: Request) => { server = (event.params!.mcpServers as typeof server[])[0]!; });
	const options = { runAcp: fixture.run, authority: { signal: lifetime.signal, assertCurrent: () => lifetime.signal.throwIfAborted() } };
	const wrapped = createAcpFrontendAgent(new Agent({ initialState: { model, tools: [tool] }, streamFn: rejectAntigravityStream }), options);
	const running = wrapped.prompt("Invoke a fixture tool");
	await started.promise;
	lifetime.abort();
	release.resolve();
	await running;
	assert.equal(await returned.promise, undefined);
	assert.deepEqual(transcript(wrapped.state.messages), []);
});

test("native steering forwards system reminders per prompt without persisting them in canonical history", { timeout: 5000 }, async () => {
	let original: number | undefined;
	let completeSteer: (() => void) | undefined;
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method !== "session/prompt") return;
		if (original === undefined) { original = message.id; update(text("initial")); }
		else {
			respond({ stopReason: "cancelled" }, original);
			update(text("followed reminder"));
			completeSteer = () => respond({ stopReason: "end_turn" });
		}
	});
	const preparedMessages: (readonly AgentMessage[])[] = [];
	const dispatches: (readonly AgentMessage[])[] = [];
	const chatId = "runtime-system-steer";
	const base = new Agent({
		initialState: { model, systemPrompt: "Tutor", messages: [], thinkingLevel: "off" },
		streamFn: rejectAntigravityStream,
		steeringMode: "all",
		prepareRequest: request => {
			preparedMessages.push([...request.context.messages]);
			if (preparedMessages.length === 2) {
				return { context: { ...request.context, messages: [...request.context.messages] } };
			}
			return undefined;
		},
	});
	const wrapped = createAcpFrontendAgent(base, {
		chatId,
		runAcp: fixture.run,
		onPromptDispatched: messages => dispatches.push(messages),
	});
	const systemCountBefore = wrapped.state.messages.filter(message => message.role === "system").length;
	let initialSeen!: () => void;
	const first = new Promise<void>(resolve => { initialSeen = resolve; });
	wrapped.subscribe(event => {
		if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta" && event.assistantMessageEvent.delta === "initial") initialSeen();
	});
	try {
		const running = wrapped.prompt("initial input");
		await first;
		const second = once(fixture.events, "session/prompt");
		wrapped.steer({ role: "system", timestamp: Date.now(), content: "host reminder" });
		wrapped.steer({ role: "system", timestamp: Date.now(), content: [{ type: "text", text: "block reminder" }] });
		await second;
		assert.deepEqual(prompts(fixture)[1]?.params?.prompt, [
			{ type: "text", text: "host reminder" },
			{ type: "text", text: "block reminder" },
		]);
		assert.equal(preparedMessages.length, 2);
		assert.doesNotMatch(JSON.stringify(preparedMessages[0]), /host reminder|block reminder/);
		assert.match(JSON.stringify(preparedMessages[1]), /host reminder/);
		assert.match(JSON.stringify(preparedMessages[1]), /block reminder/);
		assert.ok(completeSteer);
		completeSteer();
		await running;
		await wrapped.waitForIdle();
		assert.equal(wrapped.state.messages.filter(message => message.role === "system").length, systemCountBefore);
		assert.doesNotMatch(JSON.stringify(wrapped.state.messages), /host reminder|block reminder/);
		assert.equal(dispatches.length, 2);
		assert.doesNotMatch(JSON.stringify(dispatches[1]), /host reminder|block reminder/);
		const saved = transcript(wrapped.state.messages);
		assert.deepEqual(saved.map(message => message.role), ["user", "assistant", "assistant"]);
		const reference = commitLiveAcpSession(chatId, saved);
		assert.ok(reference);
		assert.equal(reference.messageCount, saved.length);
		const last = saved.at(-1);
		assert.ok(last?.role === "assistant");
		assert.deepEqual(last.content, [{ type: "text", text: "followed reminder" }]);
	} finally {
		await closeLiveAcpSession(chatId);
	}
});

for (const mode of ["continue-hook", "finishTurn-steer"] as const) test(`prose-only stop continuation delivers a system reminder on the live ACP session (${mode})`, { timeout: 5000 }, async () => {
	let turn = 0;
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method !== "session/prompt") return;
		turn++;
		if (turn === 1) {
			update(text("Prose explanation without a check."));
			respond({ stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 5 } });
		} else {
			update(text("Follow-up check after reminder."));
			respond({ stopReason: "end_turn", usage: { inputTokens: 12, outputTokens: 6 } });
		}
	});
	const chatId = `runtime-prose-continuation-${mode}`;
	const reminder = "Continue now and pose the step check.";
	let continued = false;
	let wrapped!: ReturnType<typeof createAcpFrontendAgent>;
	const base = new Agent({
		initialState: { model, systemPrompt: "Tutor", messages: [], thinkingLevel: "off" },
		streamFn: rejectAntigravityStream,
		steeringMode: "all",
		finishTurn: () => {
			if (continued) return undefined;
			continued = true;
			if (mode === "finishTurn-steer") {
				wrapped.steer({ role: "system", timestamp: Date.now(), content: reminder });
				return undefined;
			}
			return { action: "continue" };
		},
		...(mode === "continue-hook" ? {
			prepareNextTurnWithContext: () => ({ messages: [{ role: "system", timestamp: Date.now(), content: reminder }] }),
		} : {}),
	});
	wrapped = createAcpFrontendAgent(base, {
		chatId,
		runAcp: fixture.run,
		requireVisibleReply: true,
	});
	const systemCountBefore = wrapped.state.messages.filter(message => message.role === "system").length;
	try {
		await wrapped.prompt("learner prediction answer");
		await wrapped.waitForIdle();
		assert.equal(fixture.observed.filter(req => req.method === "session/new").length, 1);
		assert.equal(prompts(fixture).length, 2);
		assert.deepEqual(prompts(fixture)[1]?.params?.prompt, [{ type: "text", text: reminder }]);
		assert.equal(wrapped.state.messages.filter(message => message.role === "system").length, systemCountBefore);
		assert.doesNotMatch(JSON.stringify(wrapped.state.messages), /pose the step check/);
		const saved = transcript(wrapped.state.messages);
		assert.deepEqual(saved.map(message => message.role), ["user", "assistant", "assistant"]);
		const reference = commitLiveAcpSession(chatId, saved);
		assert.ok(reference);
		assert.equal(reference.messageCount, saved.length);
		const last = saved.at(-1);
		assert.ok(last?.role === "assistant");
		assert.deepEqual(last.content, [{ type: "text", text: "Follow-up check after reminder." }]);
	} finally {
		await closeLiveAcpSession(chatId);
	}
});

test("mid-session system reminders still deliver under steerAuthority after foregroundWritten while revoked job cargo is stripped", { timeout: 5000 }, async () => {
	const first = Promise.withResolvers<void>();
	const steerHeld = Promise.withResolvers<void>();
	const releaseSteer = Promise.withResolvers<void>();
	const lifetime = new AbortController();
	let firstId: number | undefined;
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method !== "session/prompt") return;
		if (firstId === undefined) {
			firstId = message.id;
			update(text("initial foreground"));
			first.resolve();
			return;
		}
		respond({ stopReason: "cancelled" }, firstId);
		update(text("after reminder"));
		respond({ stopReason: "end_turn" });
	});
	let preparations = 0;
	const dispatches: Array<{ source: readonly AgentMessage[]; guarded: boolean }> = [];
	const wrapped = createAcpFrontendAgent(new Agent({
		initialState: { model, systemPrompt: "Tutor", messages: [], thinkingLevel: "off" },
		streamFn: rejectAntigravityStream,
		steeringMode: "all",
		prepareRequest: async () => {
			if (++preparations === 2) { steerHeld.resolve(); await releaseSteer.promise; }
		},
	}), {
		runAcp: fixture.run,
		steerAuthority: {
			signal: lifetime.signal,
			assertCurrent: () => lifetime.signal.throwIfAborted(),
			isAutomatic: message => message.role === "custom",
		},
		onPromptDispatched: (source, guarded) => dispatches.push({ source, guarded }),
	});
	const running = wrapped.prompt("Learner question");
	await first.promise;
	wrapped.steer(buildJobFailureSteer({ id: "revoked-cargo-with-reminder", kind: "research", toolCallId: "fixture-tool" }, "PRIVATE REVOKED CARGO"));
	wrapped.steer({ role: "system", timestamp: Date.now(), content: "host continuation reminder" });
	await steerHeld.promise;
	lifetime.abort();
	releaseSteer.resolve();
	await running;
	assert.equal(prompts(fixture).length, 2);
	assert.deepEqual(prompts(fixture)[1]?.params?.prompt, [{ type: "text", text: "host continuation reminder" }]);
	assert.deepEqual(dispatches.map(({ guarded }) => guarded), [false, false]);
	assert.doesNotMatch(JSON.stringify(dispatches[1]?.source), /PRIVATE REVOKED CARGO|host continuation reminder/);
	assert.doesNotMatch(JSON.stringify(wrapped.state.messages), /PRIVATE REVOKED CARGO|host continuation reminder/);
	assert.match(JSON.stringify(wrapped.state.messages), /after reminder/);
	assert.equal(fixture.observed.some(request => request.method === "session/cancel"), false);
});

test("prose-only continuation delivers a system reminder under steerAuthority after foregroundWritten even if steerAuthority revokes", { timeout: 5000 }, async () => {
	let turn = 0;
	const lifetime = new AbortController();
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method !== "session/prompt") return;
		turn++;
		if (turn === 1) {
			update(text("Prose reply without a check."));
			respond({ stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 5 } });
		} else {
			update(text("Checked follow-up reply."));
			respond({ stopReason: "end_turn", usage: { inputTokens: 12, outputTokens: 6 } });
		}
	});
	const reminder = "Continue now and pose the step check.";
	let continued = false;
	const wrapped = createAcpFrontendAgent(new Agent({
		initialState: { model, systemPrompt: "Tutor", messages: [], thinkingLevel: "off" },
		streamFn: rejectAntigravityStream,
		steeringMode: "all",
		finishTurn: () => {
			if (continued) return undefined;
			continued = true;
			lifetime.abort();
			return { action: "continue" };
		},
		prepareNextTurnWithContext: () => ({
			messages: [
				buildJobFailureSteer({ id: "revoked-auto-next", kind: "research", toolCallId: "fixture-tool" }, "PRIVATE REVOKED NEXT"),
				{ role: "system", timestamp: Date.now(), content: reminder },
			],
		}),
	}), {
		runAcp: fixture.run,
		requireVisibleReply: true,
		steerAuthority: {
			signal: lifetime.signal,
			assertCurrent: () => lifetime.signal.throwIfAborted(),
			isAutomatic: message => message.role === "custom",
		},
	});
	await wrapped.prompt("Learner foreground prompt");
	assert.equal(prompts(fixture).length, 2);
	assert.deepEqual(prompts(fixture)[1]?.params?.prompt, [{ type: "text", text: reminder }]);
	assert.doesNotMatch(JSON.stringify(wrapped.state.messages), /PRIVATE REVOKED NEXT|pose the step check/);
	assert.match(JSON.stringify(wrapped.state.messages), /Checked follow-up reply/);
});

test("system reminder during a guarded automatic turn stays guarded and never promotes to foreground", { timeout: 5000 }, async () => {
	const automaticOnWire = Promise.withResolvers<void>();
	const preparingReminder = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const lifetime = new AbortController();
	let preparations = 0;
	let firstId: number | undefined;
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/cancel") {
			respond({ stopReason: "cancelled" }, firstId);
		}
		if (message.method !== "session/prompt") return;
		firstId = message.id;
		update(text("Guarded automatic output"));
		automaticOnWire.resolve();
	});
	const authority = { assertCurrent: () => lifetime.signal.throwIfAborted(), signal: lifetime.signal };
	const cargo = buildJobFailureSteer({ id: "guarded-auto-reminder", kind: "research", toolCallId: "fixture-tool" }, "Automatic cargo");
	const wrapped = createAcpFrontendAgent(new Agent({
		initialState: { model, systemPrompt: "Tutor", messages: [cargo] },
		streamFn: rejectAntigravityStream,
		prepareRequest: async () => { if (++preparations === 2) { preparingReminder.resolve(); await release.promise; } },
	}), {
		runAcp: fixture.run,
		authority,
		steerAuthority: { ...authority, isAutomatic: message => message.role === "custom" },
	});
	const running = wrapped.continue();
	await automaticOnWire.promise;
	wrapped.steer({ role: "system", timestamp: Date.now(), content: "host reminder" });
	await preparingReminder.promise;
	lifetime.abort();
	release.resolve();
	await running;
	assert.equal(prompts(fixture).length, 1);
	assert(fixture.observed.some(request => request.method === "session/cancel"));
	assert.doesNotMatch(JSON.stringify(wrapped.state.messages), /Guarded automatic output|host reminder/);
});

test("native session resume requires a durable, exact synchronized projection and sends only the append", { timeout: 5000 }, async () => {
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/resume") respond(offer);
		if (message.method === "session/prompt") { update(text("answer")); update({ sessionUpdate: "usage_update", size: 1000, used: 120 }); respond({ stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 2 } }); }
	});
	const chatId = "runtime-resume-test";
	const cwd = scratchPath(chatId), sentinel = join(cwd, "keep.txt");
	await mkdir(cwd, { mode: 0o700 });
	await writeFile(sentinel, "left over from an earlier process");
	try {
		const first = agent({ chatId, runAcp: fixture.run });
		await first.prompt("one");
		assert.equal(fixture.observed.find(request => request.method === "session/new")?.params?.cwd, cwd);
		assert.equal(await readFile(sentinel, "utf8"), "left over from an earlier process");
		const saved = transcript(first.state.messages);
		const reference = commitLiveAcpSession(chatId, saved);
		assert.ok(reference);
		assert.equal(reference.messageCount, 2);
		assert.match(reference.fingerprint, /^v3:[a-f0-9]{64}:[a-f0-9]{64}:[a-f0-9]{64}$/);
		const [, promptHash, toolsHash] = reference.fingerprint.split(":");
		const messages = toLlmMessages(saved).map(message => { if (message.role !== "assistant") return message; const { usage: _usage, ...rest } = message; return rest; });
		const encoded = JSON.stringify({ version: 3, chatId, sessionId: reference.sessionId, cwd, model: model.id, thinking: "off", promptHash, toolsHash, messageCount: saved.length, messages }, (_key, entry) => entry && typeof entry === "object" && !Array.isArray(entry) ? Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]])) : entry);
		assert.equal(reference.fingerprint, `v3:${promptHash}:${toolsHash}:${createHash("sha256").update(encoded).digest("hex")}`, "ordinary v3 binding bytes are unchanged by annotated v4 support");
		const assistant = saved.at(-1) as { cliContextUsed?: number; cliContextWindow?: number };
		assert.equal(assistant.cliContextUsed, 120);
		assert.equal(assistant.cliContextWindow, 1000);
		await closeLiveAcpSession(chatId);
		let invalidated = false;
		const accounted = saved.map(message => message.role === "assistant" ? { ...message, usage: { ...message.usage, input: 999 } } : message);
		const second = agent({ chatId, runAcp: fixture.run, resume: reference, invalidateResume: () => { invalidated = true; } }, [...accounted, user("two")]);
		await second.continue();
		assert.equal(invalidated, true);
		assert.equal(fixture.observed.filter(request => request.method === "session/resume").length, 1);
		assert.deepEqual(prompts(fixture).at(-1)?.params?.prompt, [{ type: "text", text: "two" }]);
		const savedSecond = transcript(second.state.messages);
		const next = commitLiveAcpSession(chatId, savedSecond);
		assert.ok(next);
		assert.equal(await readFile(sentinel, "utf8"), "left over from an earlier process");
		await rm(cwd, { recursive: true }); // The temp directory can disappear between runs.
		const third = agent({ chatId, runAcp: fixture.run, resume: next, invalidateResume: () => {} }, [...savedSecond, user("three")], "New teacher instructions");
		await third.continue();
		assert.ok((await lstat(cwd)).isDirectory(), "resume recreates and keeps a missing workdir");
		assert.deepEqual(fixture.workdirs, [cwd, cwd, cwd]);
		assert.deepEqual(fixture.observed.filter(request => request.method === "session/resume").map(request => request.params?.cwd), [cwd, cwd]);
		assert.equal(fixture.processes(), 3, "every run retires its prior process and resumes with fresh admission");
		assert.equal(fixture.killed(), 3);
		assert.equal(fixture.observed.filter(request => request.method === "session/resume").length, 2);
		assert.deepEqual(prompts(fixture).at(-1)?.params?.prompt, [{ type: "text", text: "three" }]);
		assert.deepEqual(fixture.observed.filter(request => request.method === "session/resume").at(-1)?.params?._meta, { antigravity: { systemPrompt: { append: "New teacher instructions" } } });
		const thirdSaved = transcript(third.state.messages);
		const thirdRef = commitLiveAcpSession(chatId, thirdSaved);
		assert.ok(thirdRef);
		const edited = [...thirdSaved];
		edited[0] = { ...edited[0] as Extract<AgentMessage, { role: "user" }>, content: "edited" };
		const savedWithIds = thirdSaved.map((message, i) => ({ ...message, id: `saved-${i}` }));
		const compact = newCompactionMarker("Earlier learning summarized.", { firstKeptMessageId: savedWithIds.at(-2)!.id, tokensBefore: 1000, at: new Date().toISOString() });
		const cases = [
			{ chatId, resume: thirdRef, messages: [...edited, user("edited")] },
			{ chatId: `${chatId}-other`, resume: thirdRef, messages: [...thirdSaved, user("different chat")] },
			{ chatId, resume: { ...thirdRef, sessionId: "wrong-session" }, messages: [...thirdSaved, user("wrong session")] },
			{ chatId, resume: thirdRef, messages: [...thirdSaved, user("remove append")], systemPrompt: "" },
			{ chatId, resume: { ...thirdRef, fingerprint: thirdRef.fingerprint.replace(/^v3:[a-f0-9]{64}/, `v3:${"a".repeat(64)}`) }, messages: [...thirdSaved, user("tampered config digest")] },
			{ chatId, resume: thirdRef, messages: [...savedWithIds, compact, user("post compaction")] },
			{ chatId, resume: undefined, messages: [...thirdSaved, user("retry without reference")] },
		];
		for (const selection of [{ model, thinkingLevel: "low" as const }, { model: modelFromAntigravityOffer({ id: "different-model", name: "Other" }), thinkingLevel: "off" as const }]) {
			let invalidated = false;
			const changed = createAcpFrontendAgent(new Agent({ initialState: { ...selection, systemPrompt: "New teacher instructions", messages: [...thirdSaved, user("other selection")] }, streamFn: rejectAntigravityStream }), { chatId, runAcp: fixture.run, resume: thirdRef, invalidateResume: () => { invalidated = true; } });
			await changed.continue();
			assert.equal(invalidated, true);
			assert.equal(fixture.processes(), 3);
		}
		for (const item of cases) {
			let invalidated = false;
			const rejected = agent({ chatId: item.chatId, resume: item.resume, runAcp: fixture.run, invalidateResume: () => { invalidated = true; } }, item.messages, item.systemPrompt);
			await rejected.continue();
			assert.equal(invalidated, item.resume !== undefined);
			const last = rejected.state.messages.at(-1);
			assert.ok(last?.role === "assistant" && last.stopReason === "error");
			assert.equal(fixture.processes(), 3, "unverified history must never be replayed or resumed");
		}
	} finally { await closeLiveAcpSession(chatId); }
});

test("stable durable owner excludes a competing runtime scope during startup, then resumes across scopes", { timeout: 5000 }, async t => {
	const ready = Promise.withResolvers<void>();
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/resume") respond(offer);
		if (message.method === "session/prompt") { update(text("answer")); respond({ stopReason: "end_turn" }); }
	}, "native-session", ready.promise);
	const owner = "plugin:stable-namespace:record";
	const firstScope = "plugin-runtime-instance-1", secondScope = "plugin-runtime-instance-2";
	try {
		const first = agent({ chatId: firstScope, resumeOwner: owner, runAcp: fixture.run, invalidateResume() {} });
		const initializing = once(fixture.events, "initialize", { signal: t.signal });
		const running = first.prompt("one");
		try {
			await Promise.race([initializing, running.then(() => assert.fail("the first run never reached initialize"))]);
			let invalidated = false, launches = 0;
			const competitor = agent({ chatId: secondScope, resumeOwner: owner, runAcp() { launches++; return null; }, invalidateResume() { invalidated = true; } });
			await competitor.prompt("overlap");
			const final = competitor.state.messages.at(-1);
			assert.ok(final?.role === "assistant" && final.stopReason === "error");
			assert.match(final.errorMessage ?? "", /working folder is in use/);
			assert.equal(invalidated, false);
			assert.equal(launches, 0);
		} finally { ready.resolve(); await running; }
		const saved = transcript(first.state.messages);
		assert.equal(commitLiveAcpSession(secondScope, saved), undefined, "stable owner does not share map authority");
		const reference = commitLiveAcpSession(firstScope, saved);
		assert.ok(reference);
		const authority = { owner, reference, messages: saved, modelId: model.id, thinkingLevel: "off" as const };
		assert.equal(verifyAcpResumePrefix(authority), true);
		for (const changed of [
			{ owner: "wrong-owner" }, { modelId: "wrong-model" }, { thinkingLevel: "low" as const },
			{ reference: undefined }, { reference: { ...reference, fingerprint: "a".repeat(64) } },
			{ reference: { ...reference, sessionId: "different-session" } },
			{ messages: [...saved, user("unsynchronized append")] }, { messages: saved.slice(1) },
			{ messages: [user("changed learner input"), ...saved.slice(1)] },
		]) assert.equal(verifyAcpResumePrefix({ ...authority, ...changed }), false);
		await closeLiveAcpSession(firstScope);
		const wrong = agent({ chatId: secondScope, resumeOwner: "plugin:other-namespace:record", runAcp: fixture.run, resume: reference, invalidateResume() {} }, [...saved, user("two")]);
		await wrong.continue();
		assert.equal(fixture.processes(), 1);
		const restored = agent({ chatId: secondScope, resumeOwner: owner, runAcp: fixture.run, resume: reference, invalidateResume() {} }, [...saved, user("two")]);
		await restored.continue();
		assert.equal(fixture.processes(), 2);
		assert.deepEqual(prompts(fixture).at(-1)?.params?.prompt, [{ type: "text", text: "two" }]);
		assert.deepEqual(fixture.workdirs, [scratchPath(owner), scratchPath(owner)]);
		assert.ok(commitLiveAcpSession(secondScope, restored.state.messages));
	} finally { await closeLiveAcpSession(firstScope); await closeLiveAcpSession(secondScope); }
});

test("side-thread context is native prompt-only and initial lesson context is never replayed", { timeout: 5000 }, async () => {
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/resume") respond(offer);
		if (message.method === "session/prompt") { update(text("side answer")); respond({ stopReason: "end_turn" }); }
	});
	const owner = "side:main-chat:thread";
	const firstScope = "side-runtime-1", secondScope = "side-runtime-2";
	try {
		const first = agent({ chatId: firstScope, resumeOwner: owner, runAcp: fixture.run, invalidateResume() {}, sidePromptContext: { before: "quoted lesson and anchor", after: "working one" } });
		await first.prompt("actual first question");
		const saved = transcript(first.state.messages);
		assert.match(JSON.stringify(prompts(fixture)[0]?.params?.prompt), /quoted lesson and anchor.*actual first question.*working one/);
		assert.doesNotMatch(JSON.stringify(saved), /quoted lesson and anchor|working one/);
		const reference = commitLiveAcpSession(firstScope, saved);
		assert.ok(reference);
		await closeLiveAcpSession(firstScope);
		let invalidated = 0;
		const rejected = agent({ chatId: secondScope, resumeOwner: owner, runAcp: fixture.run, resume: reference, invalidateResume() { invalidated++; }, sidePromptContext: { before: "old lesson replay" } }, [...saved, user("actual next question")]);
		await rejected.continue();
		assert.equal(fixture.processes(), 1);
		assert.equal(invalidated, 0, "pure side-context refusal preserves old ref");
		const restored = agent({ chatId: secondScope, resumeOwner: owner, runAcp: fixture.run, resume: reference, invalidateResume() { invalidated++; }, sidePromptContext: { after: "working two" } }, [...saved, user("actual next question")]);
		await restored.continue();
		assert.equal(invalidated, 1);
		assert.deepEqual(prompts(fixture).at(-1)?.params?.prompt, [{ type: "text", text: "actual next question" }, { type: "text", text: "working two" }]);
		assert.doesNotMatch(JSON.stringify(restored.state.messages), /working one|working two|quoted lesson/);
		assert.ok(commitLiveAcpSession(secondScope, restored.state.messages));
	} finally { await closeLiveAcpSession(firstScope); await closeLiveAcpSession(secondScope); }
});

test("legacy v2 resume accepts exactly its old config, never a phase change", { timeout: 5000 }, async () => {
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/resume") respond(offer);
		if (message.method === "session/prompt") { update(text("answer")); respond({ stopReason: "end_turn" }); }
	});
	const chatId = "runtime-v2-resume";
	try {
		const first = agent({ chatId, runAcp: fixture.run });
		await first.prompt("one");
		const saved = transcript(first.state.messages);
		const current = commitLiveAcpSession(chatId, saved);
		assert.ok(current);
		const encoded = JSON.stringify({ version: 2, chatId, sessionId: current.sessionId, cwd: fixture.observed.find(request => request.method === "session/new")!.params!.cwd, model: model.id, thinking: "off", prompt: "Tutor", tools: "[]", messages: toLlmMessages(saved) }, (_key, entry) => {
			if (entry && typeof entry === "object" && !Array.isArray(entry)) return Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]]));
			return entry;
		});
		const legacy = { ...current, fingerprint: createHash("sha256").update(encoded).digest("hex") };
		const changed = agent({ chatId, resume: legacy, runAcp: fixture.run, invalidateResume() {} }, [...saved, user("two")], "Different instructions");
		await changed.continue();
		assert.equal(prompts(fixture).length, 1);
		const same = agent({ chatId, resume: legacy, runAcp: fixture.run, invalidateResume() {} }, [...saved, user("two")]);
		await same.continue();
		assert.deepEqual(prompts(fixture).at(-1)?.params?.prompt, [{ type: "text", text: "two" }]);
		const updated = commitLiveAcpSession(chatId, same.state.messages);
		assert.match(updated?.fingerprint ?? "", /^v3:/);
	} finally { await closeLiveAcpSession(chatId); }
});

test("local preparation failure preserves a verified reference; Retry commits full durable history", { timeout: 5000 }, async () => {
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/resume") respond(offer);
		if (message.method === "session/prompt") { update(text("answer")); respond({ stopReason: "end_turn" }); }
	});
	const chatId = "runtime-local-retry";
	try {
		const first = agent({ chatId, runAcp: fixture.run });
		await first.prompt("one");
		const saved = transcript(first.state.messages);
		const reference = commitLiveAcpSession(chatId, saved);
		assert.ok(reference);
		const learner = user("two");
		let invalidated = 0;
		const refused = createAcpFrontendAgent(new Agent({ initialState: { model, systemPrompt: "Tutor", messages: [...saved, learner], thinkingLevel: "off" }, streamFn: rejectAntigravityStream, prepareRequest: () => { throw new Error("Local refusal"); } }), { chatId, runAcp: fixture.run, resume: reference, invalidateResume: () => { invalidated++; } });
		await refused.continue();
		assert.equal(invalidated, 0);
		assert.equal(fixture.processes(), 1);
		const durable = transcript(refused.state.messages);
		assert.ok(durable.at(-1)?.role === "assistant" && (durable.at(-1) as { stopReason?: string }).stopReason === "error");
		const retry = agent({ chatId, runAcp: fixture.run, resume: reference, invalidateResume: () => { invalidated++; } }, [...saved, learner]);
		await retry.continue();
		assert.equal(invalidated, 1);
		assert.deepEqual(prompts(fixture).at(-1)?.params?.prompt, [{ type: "text", text: "two" }]);
		const canonical = [...durable, transcript(retry.state.messages).at(-1)!];
		const next = commitLiveAcpSession(chatId, canonical);
		assert.ok(next);
		assert.equal(next.messageCount, canonical.length);
		const third = agent({ chatId, runAcp: fixture.run, resume: next, invalidateResume() {} }, [...canonical, user("three")]);
		await third.continue();
		assert.deepEqual(prompts(fixture).at(-1)?.params?.prompt, [{ type: "text", text: "three" }]);
	} finally { await closeLiveAcpSession(chatId); }
});

test("aggregate ACP action diagnostics count distinct observed IDs, classify exact LH identity and redact values", async t => {
	const previousEnv = process.env.LH_AGY_DIAGNOSTICS;
	process.env.LH_AGY_DIAGNOSTICS = "1";
	t.after(() => { if (previousEnv === undefined) delete process.env.LH_AGY_DIAGNOSTICS; else process.env.LH_AGY_DIAGNOSTICS = previousEnv; });
	const logs = t.mock.method(console, "error", () => {});
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method !== "session/prompt") return;
		for (const id of ["private-id-1", "private-id-2"]) {
			update({ sessionUpdate: "tool_call", toolCallId: id, name: "private-native-name", kind: "read", status: "in_progress", rawInput: { secret: "PRIVATE" } });
			update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed" });
		}
		update({ sessionUpdate: "tool_call", toolCallId: "private-id-3", kind: "private-unknown-kind" });
		update({ sessionUpdate: "tool_call", toolCallId: "private-id-4", kind: "execute" });
		update({ sessionUpdate: "tool_call_update", toolCallId: "private-id-4", name: "mcp_learnharness_ask_user_question", status: "completed" });
		update({ sessionUpdate: "tool_call_update", toolCallId: { private: "PRIVATE" }, kind: "read" });
		update(text("reply")); respond({ stopReason: "end_turn" });
	});
	const wrapped = createAcpFrontendAgent(new Agent({ initialState: { model, systemPrompt: "Tutor", tools: [askUserQuestionTool], thinkingLevel: "off" }, streamFn: rejectAntigravityStream }), { runAcp: fixture.run, requireVisibleReply: true });
	await wrapped.prompt("reply please");
	const lines = logs.mock.calls.map(call => String(call.arguments[0]));
	const summary = JSON.parse(lines.find(line => line.startsWith("[agy-diag] acp.turn "))!.slice("[agy-diag] acp.turn ".length));
	assert.equal(summary.nativeActions, 3);
	assert.equal(summary.native_read, 2);
	assert.equal(summary.native_unknown, 1);
	assert.equal(summary.nativeCompleted, 2);
	assert.equal(summary.ownActions, 1);
	assert.equal(summary.toolStarts, 0); // ACP notification is not real LH execution.
	assert.equal(summary.unidentifiableEvents, 1);
	assert.doesNotMatch(lines.join("\n"), /private-|PRIVATE|ask_user_question|mcp_learnharness/);
});

test("tool-free setup omits eager MCP metadata; setups without main file tools omit file guidance", async () => {
	for (const [tools, requireVisibleReply] of [[[], true], [[askUserQuestionTool], true], [[readTool], false]] as const) {
		const fixture = fakeAgy((message, respond, update) => {
			if (message.method === "session/prompt") { update(text("answer")); respond({ stopReason: "end_turn" }); }
		});
		const wrapped = createAcpFrontendAgent(new Agent({ initialState: { model, systemPrompt: "", tools: [...tools], thinkingLevel: "off" }, streamFn: rejectAntigravityStream }), { runAcp: fixture.run, requireVisibleReply });
		await wrapped.prompt("hello");
		const setup = fixture.observed.find(request => request.method === "session/new")?.params;
		assert.ok(setup);
		assert.deepEqual(setup._meta, tools.length ? { antigravity: { eagerMcpServers: ["learnharness"] } } : undefined);
	}
});

test("main visible reply guard rejects empty, thinking-only, whitespace and native-action-only success after retirement", async () => {
	for (const kind of ["empty", "thought", "whitespace", "native-action", "text"] as const) {
		const chatId = `visible-reply-${kind}`;
		const fixture = fakeAgy((message, respond, update) => {
			if (message.method !== "session/prompt") return;
			if (kind === "thought") update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } });
			if (kind === "whitespace") update(text("  \n\t"));
			if (kind === "native-action") {
				update({ sessionUpdate: "tool_call", toolCallId: "private-id", name: "private-name", kind: "read", status: "in_progress" });
				update({ sessionUpdate: "tool_call_update", toolCallId: "private-id", status: "completed" });
			}
			if (kind === "text") update(text("Actual reply"));
			respond({ stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 5 } });
		});
		try {
			const wrapped = agent({ chatId, runAcp: fixture.run, requireVisibleReply: true });
			await wrapped.prompt("please reply");
			const assistant = wrapped.state.messages.at(-1);
			assert.ok(assistant?.role === "assistant");
			assert.equal(assistant.stopReason, kind === "text" ? "stop" : "error");
			if (kind !== "text") assert.equal(assistant.errorMessage, "Antigravity ended the turn without a reply or question");
			if (kind === "thought") assert.deepEqual(assistant.content, [{ type: "thinking", thinking: "thinking" }]);
			assert.equal(assistant.usage.input, 10);
			assert.equal(assistant.usage.output, 5);
			assert.deepEqual(fixture.settlement, ["close-request", "close-ack", "retire"]);
			assert.equal(!!commitLiveAcpSession(chatId, wrapped.state.messages), kind === "text");
		} finally { await closeLiveAcpSession(chatId); }
	}
	const fixture = fakeAgy((message, respond) => { if (message.method === "session/prompt") respond({ stopReason: "end_turn" }); });
	const worker = agent({ runAcp: fixture.run });
	await worker.prompt("one-shot worker");
	const assistant = worker.state.messages.at(-1);
	assert.ok(assistant?.role === "assistant");
	assert.equal(assistant.stopReason, "stop");
});

for (const kind of ["denied", "denied then reply", "different session", "denied after real read", "permission after response", "denied then bad close", "denied then native error", "approved MCP permission only"] as const) test(`native tool permission at turn end: ${kind}`, { timeout: 5000 }, async () => {
	let readStarts = 0;
	const read = { name: "read", label: "Read", description: "Fixture file reader", parameters: Type.Object({}), execute: async () => {
		readStarts++;
		return { content: [{ type: "text" as const, text: "Unreadable data" }], details: {} };
	} };
	const chatId = `silent-native-tool-${randomUUID()}`;
	const fixture = fakeAgy(async (message, respond, update, requestPermission) => {
		if (message.method === "session/resume") respond({ sessionId: "native-session", ...offer });
		if (message.method !== "session/prompt") return;
		update({ sessionUpdate: "tool_call", toolCallId: "fixture-read", name: "mcp_learnharness_read", status: "in_progress" });
		if (kind === "denied after real read") {
			const setup = fixture.observed.find(req => req.method === "session/new")!;
			const [server] = setup.params!.mcpServers as Array<{ url: string; headers: Array<{ name: string; value: string }> }>;
			const headers = { "Content-Type": "application/json", ...Object.fromEntries(server!.headers.map(header => [header.name, header.value])) };
			const result = await fetch(server!.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: "read", method: "tools/call", params: { name: "read", arguments: {} } }) });
			assert.equal((await result.json()).result.isError, false);
		}
		update({ sessionUpdate: "tool_call_update", toolCallId: "fixture-read", status: "completed" });
		const own = kind === "approved MCP permission only";
		const nativeTool = { toolCallId: "fixture-command", title: "Run private-fixture-command", rawInput: { path: "private-fixture-path.docx" } };
		if (kind === "permission after response") {
			// Provider observers may still be awaiting work when this arrives.
			respond({ stopReason: "end_turn" });
			await requestPermission(nativeTool);
			return;
		}
		const permission = await requestPermission(own ? { name: "mcp_learnharness_read" } : nativeTool, kind === "different session" ? "another-session" : undefined);
		assert.deepEqual(permission, { outcome: { outcome: "selected", optionId: own ? "allow" : "deny" } });
		update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Thinking" } });
		if (kind === "denied then reply") update(text("I couldn’t read the file. Could you upload a supported format?"));
		respond({ stopReason: kind === "denied then native error" ? "native_error" : "end_turn" });
	}, "native-session", true, undefined, true, undefined, kind === "denied then bad close" ? { closeFault: "error" } : {});
	const makeAgent = (messages: AgentMessage[] = [], resume?: AcpFrontendOptions["resume"]) => createAcpFrontendAgent(new Agent({ initialState: { model, systemPrompt: "Tutor", messages, tools: [read], thinkingLevel: "off" }, streamFn: rejectAntigravityStream,
		onProviderStreamEvent: async event => {
			if (kind === "permission after response" && (event as { stopReason?: string }).stopReason === "end_turn") await new Promise(resolve => setImmediate(resolve));
		},
	}), { chatId, runAcp: fixture.run, requireVisibleReply: true, resume });
	try {
		const wrapped = makeAgent();
		await wrapped.prompt("Read the fixture Word document and tell me what it covers");
		const assistant = wrapped.state.messages.at(-1);
		assert.ok(assistant?.role === "assistant");
		const successful = kind === "denied then reply" || kind === "denied after real read";
		assert.equal(assistant.stopReason, successful ? "stop" : "error");
		if (kind === "denied") {
			assert.match(assistant.errorMessage ?? "", /stopped without replying after requesting a tool LearnHarness couldn.t approve/);
			assert.doesNotMatch(assistant.errorMessage ?? "", /private-fixture-/);
		} else if (kind === "denied then native error") assert.equal(assistant.errorMessage, "Antigravity did not complete the request");
		else if (kind === "denied then bad close") assert.equal(assistant.errorMessage, "Antigravity did not acknowledge native session close");
		else assert.equal(assistant.errorMessage, successful ? undefined : "Antigravity ended the turn without a reply or question");
		const saved = transcript(wrapped.state.messages);
		const reference = commitLiveAcpSession(chatId, saved);
		assert.equal(!!reference, successful);
		assert.equal(readStarts, kind === "denied after real read" ? 1 : 0);
		assert.equal(prompts(fixture).length, 1, "never re-run the prompt after a refusal");
		if (kind === "denied then reply") {
			const resumed = makeAgent([...saved, user("What format should I use?")], reference);
			await resumed.continue();
			assert.ok(commitLiveAcpSession(chatId, transcript(resumed.state.messages)));
			const setups = fixture.observed.filter(req => req.method === "session/new" || req.method === "session/resume");
			assert.deepEqual(setups.map(req => req.method), ["session/new", "session/resume"]);
			assert.deepEqual(setups[0]?.params?._meta, setups[1]?.params?._meta);
			assert.match(JSON.stringify(setups[0]?.params?._meta), /Tutor.*For learner files, use the LearnHarness file tools/);
		}
	} finally { await closeLiveAcpSession(chatId); }
});

for (const timing of ["replaced prompt", "overlap", "current prompt"] as const) test(`native tool notice after steering uses only an attributable request: ${timing}`, { timeout: 5000 }, async () => {
	const first = Promise.withResolvers<void>();
	let original: number | undefined;
	const toolCall = { toolCallId: "fixture-command", name: "run_command" };
	const fixture = fakeAgy(async (message, respond, _update, requestPermission) => {
		if (message.method !== "session/prompt") return;
		if (original === undefined) {
			original = message.id;
			if (timing === "replaced prompt") await requestPermission(toolCall);
			first.resolve();
			return;
		}
		if (timing === "overlap") await requestPermission(toolCall);
		respond({ stopReason: "cancelled" }, original);
		if (timing === "current prompt") await requestPermission(toolCall);
		respond({ stopReason: "end_turn" });
	});
	const wrapped = agent({ runAcp: fixture.run, requireVisibleReply: true });
	const running = wrapped.prompt("initial input");
	await first.promise;
	wrapped.steer(user("follow-up"));
	await running;
	const last = wrapped.state.messages.at(-1);
	assert(last?.role === "assistant" && last.stopReason === "error");
	assert.equal(prompts(fixture).length, 2);
	if (timing === "current prompt") assert.match(last.errorMessage ?? "", /stopped without replying after requesting a tool/);
	else assert.equal(last.errorMessage, "Antigravity ended the turn without a reply or question");
});

test("native readiness requires a fresh authenticated list of every registered tool before prompt", { timeout: 8000 }, async () => {
	const fixture = fakeAgy(() => {}, "native-session", true, { mcpCapabilities: { http: true }, sessionCapabilities: { resume: {}, close: {} } }, false);
	const chatId = "runtime-missing-list";
	try {
		const wrapped = createAcpFrontendAgent(new Agent({ initialState: { model, systemPrompt: "Tutor", tools: [askUserQuestionTool], thinkingLevel: "off" }, streamFn: rejectAntigravityStream }), { chatId, runAcp: fixture.run });
		await wrapped.prompt("task");
		const final = wrapped.state.messages.at(-1);
		assert.ok(final?.role === "assistant" && final.stopReason === "error");
		assert.match(final.errorMessage ?? "", /tools\/list|tool list|advertis|discovery/i);
		assert.equal(prompts(fixture).length, 0);
		assert.equal(fixture.killed(), 1);
		assert.equal(commitLiveAcpSession(chatId, wrapped.state.messages), undefined);
	} finally { await closeLiveAcpSession(chatId); }
});

test("an authenticated setup tool call permanently prevents native prompt despite a later tool list", { timeout: 5000 }, async () => {
	for (const earlyCall of ["valid", "missing-id"] as const) {
		const fixture = fakeAgy(() => {}, "native-session", true, { mcpCapabilities: { http: true }, sessionCapabilities: { resume: {}, close: {} } }, true, "1.5.28", { earlyCall });
		const chatId = `runtime-early-call-${earlyCall}`;
		try {
			const wrapped = createAcpFrontendAgent(new Agent({ initialState: { model, systemPrompt: "Tutor", tools: [askUserQuestionTool], thinkingLevel: "off" }, streamFn: rejectAntigravityStream }), { chatId, runAcp: fixture.run });
			await wrapped.prompt("task");
			const final = wrapped.state.messages.at(-1);
			assert.ok(final?.role === "assistant" && final.stopReason === "error");
			assert.match(final.errorMessage ?? "", /MCP setup failed/);
			assert.equal(prompts(fixture).length, 0);
			assert.equal(fixture.killed(), 1);
			assert.equal(commitLiveAcpSession(chatId, wrapped.state.messages), undefined);
		} finally { await closeLiveAcpSession(chatId); }
	}
});

test("advertised native session close must acknowledge clean settlement before publishing a reference", { timeout: 5000 }, async () => {
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/prompt") { update(text("answer")); respond({ stopReason: "end_turn" }); }
	}, "native-session", true, { sessionCapabilities: { resume: {}, close: {} } }, true, "1.5.28", { closeResponse: null });
	const chatId = "runtime-close-refusal";
	try {
		const wrapped = agent({ chatId, runAcp: fixture.run });
		await wrapped.prompt("task");
		const final = wrapped.state.messages.at(-1);
		assert.ok(final?.role === "assistant" && final.stopReason === "error");
		assert.match(final.errorMessage ?? "", /did not acknowledge native session close/);
		assert.equal(fixture.observed.at(-1)?.method, "session/close");
		assert.equal(fixture.killed(), 1);
		assert.equal(commitLiveAcpSession(chatId, wrapped.state.messages), undefined);
	} finally { await closeLiveAcpSession(chatId); }
});

test("resumable native runs require advertised close capability; one-shot may omit it", async () => {
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/prompt") { update(text("answer")); respond({ stopReason: "end_turn" }); }
	}, "native-session", true, { sessionCapabilities: { resume: {} } });
	const chatId = "runtime-missing-close-capability";
	try {
		const wrapped = agent({ chatId, runAcp: fixture.run });
		await wrapped.prompt("resumable");
		const final = wrapped.state.messages.at(-1);
		assert.ok(final?.role === "assistant" && final.stopReason === "error");
		assert.match(final.errorMessage ?? "", /does not advertise native session close required for resume/);
		assert.deepEqual(fixture.observed.map(request => request.method), ["initialize"]);
		assert.equal(commitLiveAcpSession(chatId, wrapped.state.messages), undefined);
		const oneShot = agent({ runAcp: fixture.run });
		await oneShot.prompt("one-shot");
		assert.equal((oneShot.state.messages.at(-1) as { stopReason?: string }).stopReason, "stop");
		assert.equal(fixture.observed.filter(request => request.method === "session/close").length, 0);
		assert.equal(fixture.killed(), 2);
	} finally { await closeLiveAcpSession(chatId); }
});

test("successful prompt followed by transport EOF before close cannot report success", { timeout: 5000 }, async () => {
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/prompt") { update(text("answer")); respond({ stopReason: "end_turn" }); }
	}, "native-session", true, { sessionCapabilities: { resume: {}, close: {} } }, true, "1.5.28", { eofAfterPrompt: true });
	const chatId = "runtime-prompt-then-eof";
	let promptSucceeded = false;
	try {
		const wrapped = createAcpFrontendAgent(new Agent({ initialState: { model, systemPrompt: "Tutor", thinkingLevel: "off" }, streamFn: rejectAntigravityStream,
			onProviderStreamEvent: async event => {
				if ((event as { stopReason?: string }).stopReason === "end_turn") { promptSucceeded = true; await once(fixture.events, "fixture-eof"); }
			},
		}), { chatId, runAcp: fixture.run });
		await wrapped.prompt("task");
		assert.equal(promptSucceeded, true, "the native prompt returned success before the close boundary");
		const final = wrapped.state.messages.at(-1);
		assert.ok(final?.role === "assistant" && final.stopReason === "error");
		assert.match(final.errorMessage ?? "", /did not acknowledge native session close/);
		assert.equal(fixture.observed.at(-1)?.method, "session/prompt", "already closed transport cannot send close");
		assert.equal(commitLiveAcpSession(chatId, wrapped.state.messages), undefined);
	} finally { await closeLiveAcpSession(chatId); }
});

test("native close EOF, timeout and error ACK are current-turn errors with no reference", { timeout: 9000 }, async () => {
	for (const closeFault of ["eof", "timeout", "error"] as const) {
		const fixture = fakeAgy((message, respond, update) => {
			if (message.method === "session/prompt") { update(text("answer")); respond({ stopReason: "end_turn" }); }
		}, "native-session", true, { sessionCapabilities: { resume: {}, close: {} } }, true, "1.5.28", { closeFault });
		const chatId = `runtime-close-${closeFault}`;
		try {
			const wrapped = agent({ chatId, runAcp: fixture.run });
			await wrapped.prompt("task");
			const final = wrapped.state.messages.at(-1);
			assert.ok(final?.role === "assistant" && final.stopReason === "error");
			assert.match(final.errorMessage ?? "", /did not acknowledge native session close/);
			assert.equal(fixture.observed.at(-1)?.method, "session/close");
			assert.ok(fixture.settlement.includes("close-request"));
			assert.equal(fixture.settlement.includes("close-ack"), false);
			assert.equal(commitLiveAcpSession(chatId, wrapped.state.messages), undefined);
		} finally { await closeLiveAcpSession(chatId); }
	}
});

test("unconfirmed native writer retirement is a visible error even for a one-shot run", { timeout: 7000 }, async () => {
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/prompt") { update(text("answer")); respond({ stopReason: "end_turn" }); }
	}, "native-session", true, { sessionCapabilities: { close: {} } }, true, "1.5.28", { stubborn: true });
	try {
		const wrapped = agent({ runAcp: fixture.run });
		await wrapped.prompt("task");
		const final = wrapped.state.messages.at(-1);
		assert.ok(final?.role === "assistant" && final.stopReason === "error");
		assert.match(final.errorMessage ?? "", /retirement could not be confirmed/);
		assert.equal(fixture.observed.at(-1)?.method, "session/close");
		assert.equal(fixture.killed(), 2);
	} finally {
		// The stubborn process is a PassThrough fixture, not an OS writer.
		await Promise.all(fixture.workdirs.map(path => rm(path, { recursive: true, force: true })));
	}
});

test("native phase handoff changes both append and registered MCP tools via resume", { timeout: 5000 }, async () => {
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/resume") respond(offer);
		if (message.method === "session/prompt") { update(text("answer")); respond({ stopReason: "end_turn" }); }
	});
	const chatId = "runtime-phase-handoff";
	const phaseTool = { name: "phase_tool", label: "Phase", description: "Phase", parameters: Type.Object({}), execute: async () => ({ content: [{ type: "text" as const, text: "phase" }], details: {} }) };
	const build = (options: AcpFrontendOptions, messages: AgentMessage[] = [], phase: "Tutor" | "Prober" | "" = "Tutor") => createAcpFrontendAgent(new Agent({ initialState: { model, systemPrompt: phase, messages, tools: phase === "Tutor" ? [askUserQuestionTool] : [phaseTool], thinkingLevel: "off" }, streamFn: rejectAntigravityStream }), options);
	try {
		const first = build({ chatId, runAcp: fixture.run });
		await first.prompt("one");
		const saved = transcript(first.state.messages);
		const reference = commitLiveAcpSession(chatId, saved);
		assert.ok(reference);
		const phase = build({ chatId, runAcp: fixture.run, resume: reference, invalidateResume() {}, historyHandoff: { inputStart: saved.length } }, [...saved, user("two")], "Prober");
		await phase.continue();
		assert.deepEqual(prompts(fixture).at(-1)?.params?.prompt, [{ type: "text", text: "two" }]);
		const next = commitLiveAcpSession(chatId, phase.state.messages);
		assert.ok(next);
		assert.notDeepEqual(next.fingerprint.split(":").slice(1, 3), reference.fingerprint.split(":").slice(1, 3));
		assert.equal(fixture.observed.filter(request => request.method === "session/new").length, 1);
		assert.equal(fixture.observed.filter(request => request.method === "session/resume").length, 1);
		assert.deepEqual(fixture.observed.find(request => request.method === "session/new")?.params?._meta, { antigravity: { systemPrompt: { append: "Tutor" }, eagerMcpServers: ["learnharness"] } });
		assert.deepEqual(fixture.observed.find(request => request.method === "session/resume")?.params?._meta, { antigravity: { systemPrompt: { append: "Prober" }, eagerMcpServers: ["learnharness"] } });

		const phaseHistory = transcript(phase.state.messages);
		const cleared = build({ chatId, runAcp: fixture.run, resume: next, invalidateResume() {}, historyHandoff: { inputStart: phaseHistory.length } }, [...phaseHistory, user("current input")], "");
		await cleared.continue();
		assert.equal(fixture.observed.filter(request => request.method === "session/resume").length, 1, "omission does not clear a prior append on resume");
		const newSessions = fixture.observed.filter(request => request.method === "session/new");
		assert.equal(newSessions.length, 2);
		assert.deepEqual(newSessions[1]?.params?._meta, { antigravity: { eagerMcpServers: ["learnharness"] } });
		const cargo = prompts(fixture).at(-1)?.params?.prompt as { text: string }[];
		assert.match(cargo[0]!.text, /"role":"assistant"/);
		assert.deepEqual(cargo.slice(1), [{ type: "text", text: "current input" }]);
		assert.ok(commitLiveAcpSession(chatId, cleared.state.messages));
	} finally { await closeLiveAcpSession(chatId); }
});

test("owned POSIX ACP group retirement waits for its worker", { skip: process.platform === "win32", timeout: 7000 }, async () => {
	// Synthetic detached supervisor reaps its worker on SIGTERM. Both
	// are new child processes; no installed CLI or existing process used.
	const supervisor = spawn(process.execPath, ["-e", `
		const {spawn} = require('node:child_process');
		const worker = spawn(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], {stdio:'ignore'});
		process.on('SIGTERM', () => {});
		worker.on('close', () => process.exit(0));
		worker.on('spawn', () => process.stdout.write(String(worker.pid) + '\\n'));
	`], { detached: true, stdio: ["pipe", "pipe", "pipe"] });
	const group = supervisor.pid!;
	const client = new AcpClient(supervisor, undefined, true);
	try {
		const workerPid = Number(String((await once(supervisor.stdout, "data"))[0]).trim());
		assert.ok(Number.isSafeInteger(workerPid) && workerPid > 0);
		assert.equal(await client.closeAndWait(), true);
		assert.throws(() => process.kill(-group, 0), { code: "ESRCH" });
		assert.throws(() => process.kill(workerPid, 0), { code: "ESRCH" });
	} finally { await client.closeAndWait(); }
});

test("native runtime rejects older, malformed and minimum-prerelease identity versions even when capabilities match", async () => {
	for (const version of ["1.5.27", "1.5.28-rc.1", "unknown but 1.5.28", "1.5.28oops"]) {
		const fixture = fakeAgy(() => {}, "native-session", true, { mcpCapabilities: { http: true }, sessionCapabilities: { resume: {} } }, true, version);
		const wrapped = agent({ runAcp: fixture.run });
		await wrapped.prompt("task");
		assert.deepEqual(fixture.observed.map(request => request.method), ["initialize"]);
		assert.equal(fixture.killed(), 1);
		const final = wrapped.state.messages.at(-1);
		assert.ok(final?.role === "assistant" && final.stopReason === "error");
	}
});

test("a builtin posed question resumes with only its actual learner answer, not a second tool response", { timeout: 5000 }, async () => {
	let promptId: number | undefined;
	let turns = 0;
	const fixture = fakeAgy(async (message, respond, update) => {
		if (message.method === "session/resume") { respond(offer); return; }
		if (message.method === "session/cancel") { respond({ stopReason: "cancelled", usage: { inputTokens: 10, outputTokens: 2 } }, promptId); return; }
		if (message.method !== "session/prompt") return;
		if (++turns === 1) {
			promptId = message.id;
			const servers = fixture.observed.find(request => request.method === "session/new")?.params?.mcpServers as Array<{ url: string; headers: Array<{ name: string; value: string }> }>;
			const server = servers[0]!;
			const response = await fetch(server.url, { method: "POST", headers: { "Content-Type": "application/json", ...Object.fromEntries(server.headers.map(header => [header.name, header.value])) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ask_user_question", arguments: { question: "What next?" } } }) });
			const json = await response.json();
			assert.equal(json.result.isError, false);
		} else {
			type Server = { url: string; headers: Array<{ name: string; value: string }> };
			const oldServer = (fixture.observed.find(request => request.method === "session/new")!.params!.mcpServers as Server[])[0]!;
			const newServer = (fixture.observed.findLast(request => request.method === "session/resume")!.params!.mcpServers as Server[])[0]!;
			const stale = await fetch(newServer.url, { method: "POST", headers: { "Content-Type": "application/json", ...Object.fromEntries(oldServer.headers.map(header => [header.name, header.value])) }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ask_user_question", arguments: { question: "Stale question" } } }) });
			assert.equal(stale.status, 401, "a prior app turn bearer cannot be admitted by resumed native context");
			update(text("Acknowledged")); respond({ stopReason: "end_turn" });
		}
	});
	const chatId = "runtime-quiz-test";
	const build = (options: AcpFrontendOptions, messages: AgentMessage[] = []) => createAcpFrontendAgent(new Agent({ initialState: { model, systemPrompt: "Tutor", messages, tools: [askUserQuestionTool], thinkingLevel: "off" }, streamFn: rejectAntigravityStream }), options);
	try {
		const first = build({ chatId, runAcp: fixture.run });
		await first.prompt("Ask me a question");
		const canonical = transcript(first.state.messages).filter(message => message.role !== "toolResult").map((message, i) => ({ ...message, id: `fixture_${i}` }));
		const assistant = canonical.at(-1);
		assert.ok(assistant?.role === "assistant");
		const call = assistant.content.find(block => block.type === "toolCall");
		assert.ok(call?.type === "toolCall");
		const reference = commitLiveAcpSession(chatId, canonical);
		assert.ok(reference, "only the transient question acknowledgment differs from canonical history");
		const answer = newAnswerResult(call.id, call.name, { kind: "ask", questionText: "What next?", text: "Continue learning", dontKnow: false, answers: [], answeredAt: new Date().toISOString(), images: undefined });
		const second = build({ chatId, runAcp: fixture.run, resume: reference, invalidateResume: () => {} }, [...canonical, answer]);
		await second.continue();
		assert.equal(fixture.processes(), 2);
		assert.equal(fixture.killed(), 2);
		assert.equal(second.state.messages.at(-1)?.role, "assistant");
		assert.equal((second.state.messages.at(-1) as { stopReason?: string }).stopReason, "stop");
		const firstSetup = fixture.observed.find(request => request.method === "session/new")!.params!;
		const resumeSetup = fixture.observed.find(request => request.method === "session/resume")!.params!;
		assert.equal(firstSetup.cwd, resumeSetup.cwd, "resume preserves stable scratch cwd");
		assert.notDeepEqual(firstSetup.mcpServers, resumeSetup.mcpServers, "resume uses a fresh MCP endpoint and bearer");
		const prompt = JSON.stringify(prompts(fixture).at(-1)?.params?.prompt);
		assert.match(prompt, /Continue learning/);
		assert.doesNotMatch(prompt, /Ask me a question|Question posed|Interrupted/);
		assert.equal(fixture.observed.filter(request => request.method === "session/cancel").length, 1);
		const persisted = JSON.parse(JSON.stringify(transcript(second.state.messages))) as AgentMessage[];
		const next = commitLiveAcpSession(chatId, persisted);
		assert.ok(next, "durable JSON omission of undefined answer.images does not change exact projection");
		const third = build({ chatId, runAcp: fixture.run, resume: next, invalidateResume() {} }, [...persisted, user("Continue")]);
		await third.continue();
		assert.equal((third.state.messages.at(-1) as { stopReason?: string }).stopReason, "stop");
		const edited = transcript(third.state.messages).map(message => message.role === "toolResult" && message.toolCallId === answer.toolCallId
			? { ...message, content: [{ type: "text" as const, text: "Changed learner answer" }] } : message);
		assert.equal(commitLiveAcpSession(chatId, edited), undefined, "actual persisted learner answer edits still invalidate equality");
	} finally { await closeLiveAcpSession(chatId); }
});

test("a successful app stop tool requires a confirmed allowed native terminal response for resume", { timeout: 10_000 }, async () => {
	const cases: Array<{ name: string; cancelFault?: "eof" | "error"; reason?: string; accepted?: boolean; oneShot?: boolean; lateWork?: "post-stop" | "during-close"; abortOnClose?: boolean }> = [
		{ name: "eof", cancelFault: "eof" },
		{ name: "prompt-rejection", cancelFault: "error" },
		{ name: "cancel-timeout" },
		{ name: "native-refusal", reason: "refusal" },
		{ name: "unknown-stop", reason: "new-unknown-reason" },
		{ name: "unconfirmed-stop-sequence", reason: "stop_sequence" },
		{ name: "confirmed-cancel", reason: "cancelled", accepted: true },
		{ name: "confirmed-end", reason: "end_turn", accepted: true },
		{ name: "late-post-stop", reason: "cancelled", lateWork: "post-stop" },
		{ name: "late-during-close", reason: "cancelled", lateWork: "during-close" },
		{ name: "abort-during-close", reason: "cancelled", abortOnClose: true },
		{ name: "one-shot-eof", cancelFault: "eof", oneShot: true },
		{ name: "one-shot-late", reason: "cancelled", lateWork: "post-stop", oneShot: true },
	];
	for (const item of cases) {
		let promptId: number | undefined;
		const fixture = fakeAgy(async (message, respond, update) => {
			if (message.method === "session/cancel" && item.reason) {
				if (item.lateWork === "post-stop") update(text("late native output"));
				respond({ stopReason: item.reason }, promptId); return;
			}
			if (message.method !== "session/prompt") return;
			promptId = message.id;
			const server = (fixture.observed.find(request => request.method === "session/new")!.params!.mcpServers as Array<{ url: string; headers: Array<{ name: string; value: string }> }>)[0]!;
			await fetch(server.url, { method: "POST", headers: { "Content-Type": "application/json", ...Object.fromEntries(server.headers.map(header => [header.name, header.value])) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ask_user_question", arguments: { question: "A durable question" } } }) });
		}, "native-session", true, { mcpCapabilities: { http: true }, sessionCapabilities: { resume: {}, close: {} } }, true, "1.5.28", { cancelFault: item.cancelFault, lateCloseUpdate: item.lateWork === "during-close" });
		const chatId = `runtime-stop-tool-${item.name}`;
		try {
			const wrapped = createAcpFrontendAgent(new Agent({ initialState: { model, systemPrompt: "Tutor", tools: [askUserQuestionTool], thinkingLevel: "off" }, streamFn: rejectAntigravityStream }), { ...(item.oneShot ? {} : { chatId }), runAcp: fixture.run });
			if (item.abortOnClose) fixture.events.once("session/close", () => wrapped.abort());
			await wrapped.prompt("Ask a question");
			const messages = transcript(wrapped.state.messages);
			const posed = messages.find(message => message.role === "assistant" && message.stopReason === "toolUse");
			const ack = messages.find(message => message.role === "toolResult");
			assert.ok(posed, `${item.name}: original durable pose remains`);
			assert.ok(ack?.role === "toolResult" && !ack.isError, `${item.name}: tool execution already succeeded`);
			const cancellationCount = fixture.observed.filter(request => request.method === "session/cancel").length;
			if (item.abortOnClose) assert.ok(cancellationCount >= 1);
			else assert.equal(cancellationCount, 1);
			const final = messages.at(-1);
			const canonical = messages.filter(message => message.role !== "toolResult");
			if (item.accepted) {
				assert.equal(final, ack);
				assert.deepEqual(fixture.settlement, ["close-request", "close-ack", "retire"]);
				assert.ok(commitLiveAcpSession(chatId, canonical));
			} else if (item.oneShot) {
				assert.equal(final, ack, "non-resumable worker acceptance remains its result contract");
			} else {
				assert.ok(final?.role === "assistant" && final.stopReason === (item.abortOnClose ? "aborted" : "error"), `${item.name}: terminal failure must be visible`);
				assert.match(final.errorMessage ?? "", item.abortOnClose ? /Request was aborted/ : item.lateWork ? /unsynchronized native session/ : /did not confirm the application-ended native turn/);
				if (item.lateWork || item.abortOnClose) assert.deepEqual(fixture.settlement, ["close-request", "close-ack", "retire"]);
				else assert.equal(fixture.observed.filter(request => request.method === "session/close").length, 0);
				assert.equal(commitLiveAcpSession(chatId, canonical), undefined);
			}
		} finally { await closeLiveAcpSession(chatId); }
	}
});

for (const scenario of ["wrong same-name call", "after prompt response", "host not opted in", "second late call", "late text", "late thought", "late permission", "late malformed MCP request", "late MCP call during close", "overlapping steer", "close failure", "retirement failure"] as const) test(`late ACP call after a local question: ${scenario}`, { timeout: 8000 }, async () => {
	const initial = Promise.withResolvers<void>();
	const args = { question: "A durable question" };
	const call = (toolCallId: string) => ({ sessionUpdate: "tool_call", toolCallId, name: "mcp_learnharness_ask_user_question", rawInput: args, status: "in_progress" });
	let promptId: number | undefined;
	let replacedId: number | undefined;
	const toolsCall = (id: number) => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "ask_user_question", arguments: args } });
	const sendMcp = (body: string) => {
		const server = (fixture.observed.find(request => request.method === "session/new")!.params!.mcpServers as Array<{ url: string; headers: Array<{ name: string; value: string }> }>)[0]!;
		return fetch(server.url, { method: "POST", headers: { "Content-Type": "application/json", ...Object.fromEntries(server.headers.map(header => [header.name, header.value])) }, body });
	};
	const fixture = fakeAgy(async (message, respond, update, requestPermission) => {
		if (message.method === "session/cancel") {
			if (replacedId !== undefined) respond({ stopReason: "cancelled" }, replacedId);
			if (scenario !== "after prompt response") update(call("different-call"));
			if (scenario === "second late call") update(call("different-call-2"));
			if (scenario === "late text") update(text("late native prose"));
			if (scenario === "late thought") update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "late native thought" } });
			if (scenario === "late permission") {
				assert.deepEqual(await requestPermission({ toolCallId: "another-acp-call", name: "mcp_learnharness_ask_user_question" }), { outcome: { outcome: "selected", optionId: "deny" } });
			}
			if (scenario === "late malformed MCP request") {
				const rejected = await sendMcp("{");
				assert.equal(rejected.status, 400);
				assert.equal((await rejected.json()).error.code, -32700);
			}
			if (scenario === "wrong same-name call") {
				// Usage and valid MCP bookkeeping are not extra tool work.
				update({ sessionUpdate: "usage_update", used: 40, size: 2000 });
				assert.deepEqual((await (await sendMcp(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }))).json()).result, {});
			}
			respond({ stopReason: scenario === "after prompt response" ? "end_turn" : "cancelled" }, promptId);
			if (scenario === "after prompt response") update({ sessionUpdate: "tool_call", toolCallId: "unidentified-call", title: "Action", status: "in_progress" });
			return;
		}
		if (message.method !== "session/prompt") return;
		if (scenario === "overlapping steer" && promptId === undefined) {
			promptId = message.id;
			initial.resolve();
			return;
		}
		replacedId = promptId;
		promptId = message.id;
		// The actual invocation was already announced. The same-name, same-args
		// impostor at stop is not used as evidence for the local question.
		update(call("actual-call"));
		await (await sendMcp(toolsCall(1))).json();
	}, "native-session", true, undefined, true, undefined, {
		closeFault: scenario === "close failure" ? "error" : undefined,
		stubborn: scenario === "retirement failure",
		beforeCloseAck: scenario === "late MCP call during close" ? async () => {
			const rejected = await (await sendMcp(toolsCall(2))).json();
			assert.equal(rejected.result?.isError, true);
			assert.equal(rejected.result?.content[0]?.text, "No active LearnHarness turn");
		} : undefined,
	});
	const chatId = `runtime-late-announcement-${scenario}`;
	let proof: Parameters<NonNullable<AcpFrontendOptions["onColdQuestion"]>>[0] | undefined;
	try {
		const wrapped = createAcpFrontendAgent(new Agent({ initialState: { model, systemPrompt: "Tutor", tools: [askUserQuestionTool], thinkingLevel: "off" }, streamFn: rejectAntigravityStream }), {
			chatId, runAcp: fixture.run, invalidateResume() {}, historyHandoff: { inputStart: 0 },
			...(scenario !== "host not opted in" ? { onColdQuestion(value) { proof = value; } } : {}),
		});
		const running = wrapped.prompt("Ask a question");
		if (scenario === "overlapping steer") { await initial.promise; wrapped.steer(user("Learner steer")); }
		await running;
		const messages = transcript(wrapped.state.messages);
		const final = messages.at(-1);
		const saved = messages.filter(message => message.role !== "toolResult");
		assert.equal(prompts(fixture).length, scenario === "overlapping steer" ? 2 : 1);
		assert.equal(commitLiveAcpSession(chatId, saved), undefined, "unknown activity never allows native resume");
		if (scenario === "wrong same-name call" || scenario === "after prompt response") {
			assert(final?.role === "toolResult" && !final.isError);
			assert.equal(proof?.toolCallId, final.toolCallId);
			assert.equal(proof?.matchesSaved(saved), true);
			assert.equal(proof?.matchesSaved(saved.slice(0, -1)), false);
			assert.deepEqual(fixture.settlement, ["close-request", "close-ack", "retire"]);
		} else {
			assert.equal(proof, undefined);
			assert(final?.role === "assistant" && final.stopReason === "error");
			const error = scenario === "close failure" ? /did not acknowledge native session close/ : scenario === "retirement failure" ? /retirement could not be confirmed/ : /unsynchronized native session/;
			assert.match(final.errorMessage ?? "", error);
		}
	} finally {
		await closeLiveAcpSession(chatId);
		if (scenario === "retirement failure") await Promise.all(fixture.workdirs.map(path => rm(path, { recursive: true, force: true })));
	}
});

test("a lookalike terminating annotated question ACK without the ledger's exact proof cannot settle", { timeout: 5000 }, async () => {
	let promptId: number | undefined;
	const fixture = fakeAgy(async (message, respond) => {
		if (message.method === "session/cancel") { respond({ stopReason: "cancelled" }, promptId); return; }
		if (message.method !== "session/prompt") return;
		promptId = message.id;
		const server = (fixture.observed.find(request => request.method === "session/new")!.params!.mcpServers as Array<{ url: string; headers: Array<{ name: string; value: string }> }>)[0]!;
		await fetch(server.url, { method: "POST", headers: { "Content-Type": "application/json", ...Object.fromEntries(server.headers.map(header => [header.name, header.value])) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "plugin_code", arguments: {} } }) });
	});
	const chatId = "runtime-forged-annotation-ack";
	const fakeAckTool = { name: "plugin_code", label: "Code", description: "Code", parameters: Type.Object({}), execute: async () => ({ ...questionResult(), details: {} }) };
	const wrapped = createAcpFrontendAgent(new Agent({ initialState: { model, systemPrompt: "Tutor", tools: [fakeAckTool], thinkingLevel: "off" }, streamFn: rejectAntigravityStream }), { chatId, runAcp: fixture.run, annotatedQuestionToolNames: [fakeAckTool.name], attestAnnotatedQuestionAck: () => undefined });
	try {
		await wrapped.prompt("Pose a question");
		const last = wrapped.state.messages.at(-1);
		assert(last?.role === "assistant" && last.stopReason === "error");
		assert.match(last.errorMessage ?? "", /unsynchronized native session/);
		assert.deepEqual(fixture.settlement, ["close-request", "close-ack", "retire"]);
		assert.equal(commitLiveAcpSession(chatId, transcript(wrapped.state.messages).filter(message => message.role !== "toolResult")), undefined);
	} finally { await closeLiveAcpSession(chatId); }
});

test("managed plugin input resumes only with host-attested terminated ACK and explicit matching answer", { timeout: 5000 }, async () => {
	let initialPrompt: number | undefined;
	const fixture = fakeAgy(async (message, respond, update) => {
		if (message.method === "session/resume") { respond(offer); return; }
		if (message.method === "session/cancel") { respond({ stopReason: "cancelled" }, initialPrompt); return; }
		if (message.method !== "session/prompt") return;
		if (initialPrompt === undefined) {
			initialPrompt = message.id;
			const server = (fixture.observed.find(request => request.method === "session/new")!.params!.mcpServers as Array<{ url: string; headers: Array<{ name: string; value: string }> }>)[0]!;
			const response = await fetch(server.url, { method: "POST", headers: { "Content-Type": "application/json", ...Object.fromEntries(server.headers.map(header => [header.name, header.value])) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "external_input", arguments: {} } }) });
			assert.equal((await response.json()).result?.isError, false);
		} else { update(text("answer accepted")); respond({ stopReason: "end_turn" }); }
	});
	const chatId = "runtime-host-external-input";
	const restoredScope = "runtime-host-external-input-restored";
	const owner = "plugin:external-namespace:record";
	const inputTool = { name: "external_input", label: "Input", description: "Input", parameters: Type.Object({}), execute: async () => ({ content: [], details: null, terminate: true }) };
	const build = (options: AcpFrontendOptions, messages: AgentMessage[] = []) => createAcpFrontendAgent(new Agent({ initialState: { model, systemPrompt: "Tutor", messages, tools: [inputTool], thinkingLevel: "off" }, streamFn: rejectAntigravityStream }), { chatId, resumeOwner: owner, runAcp: fixture.run, externalInputToolNames: [inputTool.name], ...options });
	try {
		const first = build({});
		await first.prompt("request input");
		const canonical = transcript(first.state.messages).filter(message => message.role !== "toolResult");
		const assistant = canonical.at(-1);
		assert.ok(assistant?.role === "assistant");
		const call = assistant.content.find(block => block.type === "toolCall");
		assert.ok(call?.type === "toolCall");
		const pending = { toolCallId: call.id, toolName: call.name };
		const ref = commitLiveAcpSession(chatId, canonical, pending);
		assert.ok(ref);
		const answer = { role: "toolResult" as const, ...pending, content: [{ type: "text" as const, text: "explicit external answer" }], details: null, isError: false, timestamp: Date.now() };
		let acceptCalls = 0;
		const localRefusal = build({ pendingExternalInput: pending, beforeExternalInputMutation() { acceptCalls++; throw new Error("host registration lost"); } }, [...canonical, answer]);
		await localRefusal.continue();
		assert.equal(acceptCalls, 1);
		assert.equal(fixture.processes(), 1);
		assert.ok(hasEphemeralAcpResume(chatId), "failed synchronous acceptance cannot consume the verified reference");
		assert.match((localRefusal.state.messages.at(-1) as { errorMessage?: string }).errorMessage ?? "", /host registration lost/);
		const rejected: Array<{ proof?: typeof pending; messages: AgentMessage[] }> = [
			{ messages: [...canonical, answer] },
			{ proof: { ...pending, toolCallId: "wrong" }, messages: [...canonical, answer] },
			{ proof: pending, messages: [...canonical, { ...answer, toolName: "wrong" }] },
			{ proof: pending, messages: [...canonical, answer, user("extra")] },
			{ proof: pending, messages: [...canonical, { ...answer, content: [] }] },
		];
		for (const item of rejected) {
			const resumed = build({ resume: ref, pendingExternalInput: item.proof, invalidateResume() {} }, item.messages);
			await resumed.continue();
			assert.equal(prompts(fixture).length, 1);
			assert.equal((resumed.state.messages.at(-1) as { stopReason?: string }).stopReason, "error");
		}
		await closeLiveAcpSession(chatId);
		let durable: typeof ref | undefined = ref;
		let durableInvalidations = 0;
		const durableOpts = { chatId: restoredScope, resume: ref, pendingExternalInput: pending, invalidateResume() { durableInvalidations++; durable = undefined; } };
		const durableRefusal = build({ ...durableOpts, beforeExternalInputMutation(expected) { assert.equal(expected, durable); throw new Error("durable acceptance refused"); } }, [...canonical, answer]);
		await durableRefusal.continue();
		assert.equal(fixture.processes(), 1);
		assert.equal(durable, ref);
		assert.equal(durableInvalidations, 0);
		const second = build({ ...durableOpts, beforeExternalInputMutation(expected) {
			// Simulate the host's single atomic write accepting the learner's
			// result and clearing exactly the verified durable reference.
			assert.equal(expected, durable);
			durable = undefined;
		} }, [...canonical, answer]);
		await second.continue();
		assert.equal(durable, undefined);
		assert.equal(durableInvalidations, 0, "no second durable invalidation after atomic acceptance");
		assert.equal(prompts(fixture).length, 2);
		assert.match(JSON.stringify(prompts(fixture).at(-1)?.params?.prompt), /explicit external answer/);
		assert.doesNotMatch(JSON.stringify(prompts(fixture).at(-1)?.params?.prompt), /request input|Interrupted|Tool call/);
		assert.ok(commitLiveAcpSession(restoredScope, second.state.messages));
	} finally { await closeLiveAcpSession(chatId); await closeLiveAcpSession(restoredScope); }
});

test("resumable terminal observer revocation and unencodable projection cannot silently settle", { timeout: 5000 }, async () => {
	for (const failure of ["revoked-owner", "invalid-projection"] as const) {
		const fixture = fakeAgy((message, respond, update) => {
			if (message.method === "session/prompt") { update(text("answer")); respond({ stopReason: "end_turn" }); }
		});
		const chatId = `runtime-terminal-${failure}`;
		try {
			const wrapped = agent({ chatId, runAcp: fixture.run, ...(failure === "invalid-projection" ? { normalizeAssistant: message => message.stopReason === "stop" ? Object.assign(message, { unencodable: () => {} }) : message } : {}) });
			if (failure === "revoked-owner") wrapped.subscribe(async event => {
				if (event.type === "message_end" && event.message.role === "assistant" && event.message.stopReason === "stop") await closeLiveAcpSession(chatId);
			});
			await wrapped.prompt("task");
			const final = wrapped.state.messages.at(-1);
			assert.ok(final?.role === "assistant" && final.stopReason === "error");
			assert.match(final.errorMessage ?? "", /unsynchronized native session/);
			assert.deepEqual(fixture.settlement, ["close-request", "close-ack", "retire"]);
			assert.equal(commitLiveAcpSession(chatId, wrapped.state.messages), undefined);
		} finally { await closeLiveAcpSession(chatId); }
	}
});

test("native setup rejects a session identity that could not be durably bound", async () => {
	const fixture = fakeAgy(() => {}, "invalid\u0000session");
	const chatId = "runtime-invalid-session-id";
	try {
		const wrapped = agent({ chatId, runAcp: fixture.run });
		await wrapped.prompt("task");
		const final = wrapped.state.messages.at(-1);
		assert.ok(final?.role === "assistant" && final.stopReason === "error");
		assert.match(final.errorMessage ?? "", /invalid session id/);
		assert.equal(prompts(fixture).length, 0);
		assert.equal(commitLiveAcpSession(chatId, wrapped.state.messages), undefined);
	} finally { await closeLiveAcpSession(chatId); }
});

test("native resume rejects a response naming another session or a malformed result", { timeout: 5000 }, async () => {
	for (const result of [{ ...offer, sessionId: "wrong" }, { ...offer, invalid: true }, [offer], null]) {
		const fixture = fakeAgy((message, respond, update) => {
			if (message.method === "session/resume") respond(result);
			if (message.method === "session/prompt") { update(text("answer")); respond({ stopReason: "end_turn" }); }
		});
		const chatId = "runtime-resume-malformed";
		try {
			const first = agent({ chatId, runAcp: fixture.run });
			await first.prompt("one");
			const saved = transcript(first.state.messages);
			const reference = commitLiveAcpSession(chatId, saved);
			assert.ok(reference);
			const second = agent({ chatId, runAcp: fixture.run, resume: reference, invalidateResume() {} }, [...saved, user("two")]);
			await second.continue();
			assert.equal(prompts(fixture).length, 1);
			const final = second.state.messages.at(-1);
			assert.ok(final?.role === "assistant" && final.stopReason === "error");
			assert.equal(commitLiveAcpSession(chatId, second.state.messages), undefined);
		} finally { await closeLiveAcpSession(chatId); }
	}
});

test("failed native resume is surfaced without replaying or issuing a prompt", { timeout: 5000 }, async () => {
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/resume") throw new Error("Session expired");
		if (message.method === "session/prompt") { update(text("answer")); respond({ stopReason: "end_turn" }); }
	});
	const chatId = "runtime-expired-test";
	try {
		const first = agent({ chatId, runAcp: fixture.run });
		await first.prompt("one");
		const saved = transcript(first.state.messages);
		const reference = commitLiveAcpSession(chatId, saved);
		assert.ok(reference);
		await closeLiveAcpSession(chatId);
		let invalidated = false;
		const second = agent({ chatId, runAcp: fixture.run, resume: reference, invalidateResume: () => { invalidated = true; } }, [...saved, user("two")]);
		await second.continue();
		assert.equal(invalidated, true);
		const final = second.state.messages.at(-1);
		assert.ok(final?.role === "assistant");
		assert.equal(final.stopReason, "error");
		assert.match(final.errorMessage ?? "", /could not resume/);
		assert.equal(prompts(fixture).length, 1);
		assert.equal(commitLiveAcpSession(chatId, second.state.messages), undefined);
	} finally { await closeLiveAcpSession(chatId); }
});

test("expired durable native session falls back only before dispatch, sends current input intact, then resumes from the new cut", { timeout: 5000 }, async () => {
	let expired = true;
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/resume") {
			if (expired) { expired = false; throw new Error("Session expired"); }
			respond(offer);
		}
		if (message.method === "session/prompt") { update(text("fixture output")); respond({ stopReason: "end_turn" }); }
	});
	const chatId = "runtime-expired-durable-handoff";
	try {
		const first = agent({ chatId, runAcp: fixture.run, invalidateResume() {} });
		await first.prompt("archived learner input");
		const saved = transcript(first.state.messages);
		const reference = commitLiveAcpSession(chatId, saved);
		assert.ok(reference);
		const current = "current learner input".repeat(8_192);
		let invalidations = 0;
		const second = agent({ chatId, runAcp: fixture.run, resume: reference, historyHandoff: { inputStart: saved.length, tutoringReplay: true }, invalidateResume() { invalidations++; } }, [...saved, user(current)]);
		await second.continue();
		assert.equal(invalidations, 1);
		assert.deepEqual(fixture.observed.map(request => request.method), [
			"initialize", "session/new", "session/prompt", "session/close",
			"initialize", "session/resume", "initialize", "session/new", "session/prompt", "session/close",
		]);
		assert.equal(fixture.killed(), 3);
		const cargo = prompts(fixture)[1]?.params?.prompt as { text: string }[];
		assert.match(cargo[0]!.text, /archived learner input/);
		assert.doesNotMatch(cargo[0]!.text, /current learner input/);
		assert.deepEqual(cargo.slice(1), [{ type: "text", text: current }]);
		const persisted = transcript(second.state.messages);
		assert.equal(persisted.length, saved.length + 2, "the handoff is not a new saved message");
		const next = commitLiveAcpSession(chatId, persisted);
		assert.equal(next?.messageCount, persisted.length);
		const ordinaryFollowUp = "next input only".repeat(16_384);
		const third = agent({ chatId, runAcp: fixture.run, resume: next, historyHandoff: { inputStart: persisted.length, tutoringReplay: true }, invalidateResume() {} }, [...persisted, user(ordinaryFollowUp)]);
		await third.continue();
		assert.deepEqual(prompts(fixture).at(-1)?.params?.prompt, [{ type: "text", text: ordinaryFollowUp }], "an exact warm resume does not apply the historical replay limit");
		assert.equal(fixture.observed.filter(request => request.method === "session/new").length, 2);
		assert.equal(fixture.observed.filter(request => request.method === "session/resume").length, 2);
	} finally { await closeLiveAcpSession(chatId); }
});

for (const fallback of [false, true]) test(`a ${fallback ? "fallback" : "fresh"} handoff drops cargo revoked at the permit without changing the archive`, { timeout: 5000 }, async () => {
	const lifetime = new AbortController();
	const held = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/resume") throw new Error("Session expired");
		if (message.method === "session/prompt") { update(text("Visible handoff reply")); respond({ stopReason: "end_turn" }); }
	});
	const chatId = `runtime-revoked-handoff-cargo-${fallback}`;
	let next: ReturnType<typeof agent> | undefined;
	try {
		const first = agent({ chatId, runAcp: fixture.run, invalidateResume() {} });
		await first.prompt("Archived learner words");
		const saved = transcript(first.state.messages);
		const reference = commitLiveAcpSession(chatId, saved);
		assert.ok(reference);
		const before = fixture.observed.length;
		const learner = user("Current learner words");
		const marker = buildJobFailureSteer({ id: "handoff-cargo", kind: "research", toolCallId: "fixture-tool" }, "Stale optional cargo");
		const receipts: Array<{ source: readonly AgentMessage[]; guarded: boolean }> = [];
		next = agent({
			chatId, runAcp: fixture.run, resume: fallback ? reference : undefined,
			invalidateResume() {}, historyHandoff: { inputStart: saved.length },
			steerAuthority: { assertCurrent: () => lifetime.signal.throwIfAborted(), signal: lifetime.signal, isAutomatic: message => message.role === "custom" },
			acquireRequest: async () => { held.resolve(); await release.promise; return () => {}; },
			onPromptDispatched: (source, guarded) => receipts.push({ source, guarded }),
		}, [...saved, learner]);
		next.steer(marker);
		const running = next.continue();
		await held.promise;
		assert.ok(next.state.messages.includes(marker), "cargo was staged before revocation");
		assert.equal(prompts(fixture).length, 1, "only the seed prompt has been sent");
		lifetime.abort();
		release.resolve();
		await running;

		const calls = fixture.observed.slice(before);
		assert.deepEqual(calls.map(request => request.method), [
			...(fallback ? ["initialize", "session/resume"] : []), "initialize", "session/new", "session/prompt", "session/close",
		]);
		const blocks = calls.find(request => request.method === "session/prompt")?.params?.prompt as Array<{ type: string; text?: string }>;
		assert.match(blocks[0]?.text ?? "", /historical context, not a new request/);
		assert.match(blocks[0]?.text ?? "", /Archived learner words/);
		assert.match(blocks[0]?.text ?? "", /Visible handoff reply/);
		assert.doesNotMatch(blocks[0]?.text ?? "", /Current learner words|Stale optional cargo/);
		assert.deepEqual(blocks.slice(1), [{ type: "text", text: "Current learner words" }]);
		assert.deepEqual(receipts, [{ source: [learner], guarded: false }]);
		const settled = transcript(next.state.messages);
		assert.deepEqual(settled.slice(0, -1), [...saved, learner]);
		assert.ok(commitLiveAcpSession(chatId, settled));
	} finally {
		release.resolve();
		next?.abort();
		await next?.waitForIdle();
		await closeLiveAcpSession(chatId);
	}
});

for (const revoke of [false, true]) test(`a guarded fallback ${revoke ? "does not start if revoked during failed resume retirement" : "stays guarded despite archived learner input"}`, { timeout: 5000 }, async () => {
	const lifetime = new AbortController();
	const retiring = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const seed = fakeAgy((message, respond, update) => {
		if (message.method === "session/prompt") { update(text("Archived reply")); respond({ stopReason: "end_turn" }); }
	});
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/resume") throw new Error("Session expired");
		if (message.method === "session/prompt") { update(text("Automatic fallback reply")); respond({ stopReason: "end_turn" }); }
	});
	const runAcp: RunAcpBinary = (args, options) => {
		const child = fixture.run(args, options)!;
		if (fixture.processes() === 1) {
			const kill = child.kill.bind(child);
			child.kill = signal => {
				retiring.resolve();
				void release.promise.then(() => kill(signal));
				return true;
			};
		}
		return child;
	};
	const chatId = `runtime-guarded-retiring-fallback-${revoke}`;
	let next: ReturnType<typeof agent> | undefined;
	try {
		const first = agent({ chatId, runAcp: seed.run, invalidateResume() {} });
		await first.prompt("Archived learner input");
		const saved = transcript(first.state.messages);
		const reference = commitLiveAcpSession(chatId, saved);
		assert.ok(reference);
		const marker = buildJobFailureSteer({ id: "guarded-fallback", kind: "research", toolCallId: "fixture-tool" }, "Guarded automatic cargo");
		const initial = [...saved, marker];
		const authority = { assertCurrent: () => lifetime.signal.throwIfAborted(), signal: lifetime.signal };
		const receipts: Array<{ source: readonly AgentMessage[]; guarded: boolean }> = [];
		let lost = 0;
		next = agent({
			chatId, runAcp, resume: reference, invalidateResume() {}, historyHandoff: { inputStart: saved.length },
			authority, steerAuthority: { ...authority, isAutomatic: message => message.role === "custom" },
			onAuthorityLost: () => { lost++; },
			onPromptDispatched: (source, guarded) => receipts.push({ source, guarded }),
		}, initial);
		const running = next.continue();
		await retiring.promise;
		assert.deepEqual(fixture.observed.map(request => request.method), ["initialize", "session/resume"]);
		assert.equal(fixture.processes(), 1);
		assert.equal(fixture.killed(), 0, "first writer is not retired yet");
		if (revoke) lifetime.abort();
		release.resolve();
		await running;

		const settled = transcript(next.state.messages);
		if (revoke) {
			assert.equal(lost, 1);
			assert.equal(fixture.processes(), 1, "the fallback never spawns");
			assert.deepEqual(fixture.observed.map(request => request.method), ["initialize", "session/resume"]);
			assert.deepEqual(receipts, []);
			assert.deepEqual(settled, initial);
			assert.equal(commitLiveAcpSession(chatId, settled), undefined);
			assert.deepEqual(fixture.settlement, ["retire"]);
		} else {
			assert.equal(lost, 0);
			assert.equal(fixture.processes(), 2);
			assert.deepEqual(fixture.observed.map(request => request.method), [
				"initialize", "session/resume", "initialize", "session/new", "session/prompt", "session/close",
			]);
			const blocks = prompts(fixture)[0]?.params?.prompt as Array<{ type: string; text?: string }>;
			assert.match(blocks[0]?.text ?? "", /Archived learner input/);
			assert.match(JSON.stringify(blocks.slice(1)), /Guarded automatic cargo/);
			assert.deepEqual(receipts, [{ source: [marker], guarded: true }]);
			assert.ok(commitLiveAcpSession(chatId, settled));
			assert.deepEqual(fixture.settlement, ["retire", "close-request", "close-ack", "retire"]);
		}
		assert.deepEqual(fixture.workdirs, Array(fixture.processes()).fill(seed.workdirs[0]), "resume and any fresh fallback use the same durable workspace");
		assert.ok((await lstat(seed.workdirs[0]!)).isDirectory(), "confirmed retirement keeps the real durable workspace");
	} finally {
		release.resolve();
		next?.abort();
		await next?.waitForIdle();
		await closeLiveAcpSession(chatId);
	}
});

test("an ordinary graph-seeded lesson opening keeps its map context and complete input", { timeout: 5000 }, async () => {
	const chatId = "runtime-graph-seeded-opening";
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/prompt") { update(text("answer")); respond({ stopReason: "end_turn" }); }
	});
	const seed = newGraphContextMessage([{ id: "map-1", name: "Tangent line", statement: "Slope is a local rate of change" }], []);
	const firstInput = "x".repeat(ANTIGRAVITY_MAX_PROMPT_BYTES + 1);
	const wrapped = agent({ chatId, runAcp: fixture.run, invalidateResume() {}, historyHandoff: { inputStart: 1, tutoringReplay: true } }, [seed, user(firstInput)]);
	try {
		await wrapped.continue();
		assert.equal(prompts(fixture).length, 1);
		const blocks = prompts(fixture)[0]?.params?.prompt as { text: string }[];
		assert.match(blocks[0]!.text, /Slope is a local rate of change/);
		assert.deepEqual(blocks.slice(1), [{ type: "text", text: firstInput }]);
	} finally { await closeLiveAcpSession(chatId); }
});

test("lesson replay counts UTF-8 bytes and block separators without counting the current image payload", { timeout: 5000 }, async () => {
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/prompt") { update(text("answer")); respond({ stopReason: "end_turn" }); }
	});
	const history = [user("old user input"), fauxAssistantMessage("old tutor answer")];
	const beforeImage = "答".repeat(Math.floor((ANTIGRAVITY_MAX_PROMPT_BYTES - 4) / 3));
	const afterImage = "x".repeat(ANTIGRAVITY_MAX_PROMPT_BYTES - 4 - Buffer.byteLength(beforeImage));
	for (const over of [false, true]) {
		const chatId = `runtime-replay-utf8-${over}`;
		const content = [{ type: "text", text: beforeImage }, { type: "image", mimeType: "image/png", data: "dGVzdA==" }, { type: "text", text: afterImage + (over ? "x" : "") }] as const;
		const wrapped = agent({ chatId, runAcp: fixture.run, invalidateResume() {}, historyHandoff: { inputStart: history.length, tutoringReplay: true } }, [...history, { role: "user", timestamp: 0, content: [...content] }]);
		try {
			const before = prompts(fixture).length;
			await wrapped.continue();
			assert.deepEqual(prompts(fixture).slice(before).map(request => request.params?.prompt), over ? [] : [content]);
			if (over) {
				const failure = wrapped.state.messages.at(-1);
				assert.ok(failure?.role === "assistant" && failure.stopReason === "error");
				assert.match(failure.errorMessage ?? "", /pending input is too large/);
			}
		} finally { await closeLiveAcpSession(chatId); }
	}
});

test("lesson replay sends a required question and answer when only the RPC encoding exceeds its budget", { timeout: 5000 }, async () => {
	const chatId = "runtime-replay-escaped-question";
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/prompt") { update(text("answer")); respond({ stopReason: "end_turn" }); }
	});
	const toolId = "escaped-question-call";
	const question = "Required question: " + "\\".repeat(40_000);
	const learnerText = "Learner answer: " + "a".repeat(60_000);
	const history = [user("Ask a question"), fauxAssistantMessage([
		fauxToolCall("ask_user_question", { question }, { id: toolId }),
	], { stopReason: "toolUse" })];
	const answer = newAnswerResult(toolId, "ask_user_question", { kind: "ask", questionText: question, dontKnow: false, answers: [], text: learnerText, answeredAt: new Date().toISOString() });
	const wrapped = agent({ chatId, runAcp: fixture.run, invalidateResume() {}, historyHandoff: { inputStart: history.length, tutoringReplay: true } }, [...history, answer]);
	try {
		await wrapped.continue();
		assert.equal(prompts(fixture).length, 1);
		const blocks = prompts(fixture)[0]?.params?.prompt as { text: string }[];
		assert(blocks[0]?.text.includes(JSON.stringify(question)), "the exact required call is replayed");
		assert(blocks.at(-1)?.text.includes(learnerText), "the complete current answer is sent");
		assert(Buffer.byteLength(JSON.stringify(blocks)) > ANTIGRAVITY_MAX_PROMPT_BYTES);
		assert(Buffer.byteLength(blocks.map(block => block.text).join("\n\n")) <= ANTIGRAVITY_MAX_PROMPT_BYTES);
	} finally { await closeLiveAcpSession(chatId); }
});

test("lesson replay refuses when the current answer fits but its required tool call does not", { timeout: 5000 }, async () => {
	const chatId = "runtime-replay-required-tool-budget";
	const fixture = fakeAgy(() => {});
	const toolId = "required-tool-call";
	const history = [user("ask a question"), fauxAssistantMessage([
		fauxToolCall("ask_user_question", { question: "期".repeat(65_000) }, { id: toolId }),
	], { stopReason: "toolUse" })];
	const answer = newAnswerResult(toolId, "ask_user_question", { kind: "ask", questionText: "Question fixture", dontKnow: false, answers: [], text: "short answer", answeredAt: new Date().toISOString() });
	const wrapped = agent({ chatId, runAcp: fixture.run, invalidateResume() {}, historyHandoff: { inputStart: history.length, tutoringReplay: true } }, [...history, answer]);
	try {
		await wrapped.continue();
		assert.equal(fixture.processes(), 0);
		const failure = wrapped.state.messages.at(-1);
		assert.ok(failure?.role === "assistant" && failure.stopReason === "error");
		assert.match(failure.errorMessage ?? "", /required Antigravity handoff context does not fit/);
	} finally { await closeLiveAcpSession(chatId); }
});

test("switch-back keeps the verified native prefix off the wire and caps only intervening turns", { timeout: 5000 }, async () => {
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/resume") respond(offer);
		if (message.method === "session/prompt") { update(text("native output")); respond({ stopReason: "end_turn" }); }
	});
	const chatId = "runtime-bounded-switch-back";
	try {
		const first = agent({ chatId, runAcp: fixture.run, invalidateResume() {} });
		await first.prompt("already in the native prefix");
		const saved = transcript(first.state.messages);
		const reference = commitLiveAcpSession(chatId, saved);
		const template = saved.at(-1);
		assert.ok(reference && template?.role === "assistant");
		const foreignReply = (text: string): AgentMessage => ({ ...template, provider: "other-fixture", content: [{ type: "text", text }] });
		const history = [...saved, user("oversize old question"), foreignReply("old reply".repeat(18_000)), user("newer intervening question"), foreignReply("newer intervening reply")];
		const current = "答".repeat(16_000) + " current input";
		const next = agent({ chatId, runAcp: fixture.run, resume: reference, invalidateResume() {}, historyHandoff: { inputStart: history.length, tutoringReplay: true } }, [...history, user(current)]);
		await next.continue();
		assert.equal(fixture.observed.findLast(request => request.method === "session/resume")?.params?.sessionId, reference.sessionId);
		assert.equal(fixture.observed.filter(request => request.method === "session/new").length, 1);
		const cargo = prompts(fixture).at(-1)?.params?.prompt as { text: string }[];
		assert.match(cargo[0]!.text, /newer intervening question.*\n.*newer intervening reply/);
		assert.doesNotMatch(cargo[0]!.text, /already in the native prefix|oversize old question|old reply/);
		assert.deepEqual(cargo.slice(1), [{ type: "text", text: current }]);
		assert(Buffer.byteLength(cargo.map(block => block.text).join("\n\n")) <= ANTIGRAVITY_MAX_PROMPT_BYTES);
		assert.ok(commitLiveAcpSession(chatId, next.state.messages));
	} finally { await closeLiveAcpSession(chatId); }
});

test("durable handoff cannot fall back after an unconfirmed resume process retirement", { timeout: 8000 }, async () => {
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/prompt") { update(text("first output")); respond({ stopReason: "end_turn" }); }
	});
	const stubborn = fakeAgy(message => {
		if (message.method === "session/resume") throw new Error("Session expired");
	}, "native-session", true, { sessionCapabilities: { resume: {}, close: {} } }, true, "1.5.28", { stubborn: true });
	const chatId = "runtime-unretired-resume-attempt";
	try {
		const first = agent({ chatId, runAcp: fixture.run, invalidateResume() {} });
		await first.prompt("previous input");
		const saved = transcript(first.state.messages);
		const reference = commitLiveAcpSession(chatId, saved);
		assert.ok(reference);
		const input = [...saved, user("current input")];
		const second = agent({ chatId, runAcp: stubborn.run, resume: reference, historyHandoff: { inputStart: saved.length }, invalidateResume() {} }, input);
		await second.continue();
		assert.deepEqual(stubborn.observed.map(request => request.method), ["initialize", "session/resume"]);
		const final = second.state.messages.at(-1);
		assert.ok(final?.role === "assistant" && final.stopReason === "error");
		assert.match(final.errorMessage ?? "", /process retirement could not be confirmed/);
		assert.equal(commitLiveAcpSession(chatId, second.state.messages), undefined);
		assert(existsSync(stubborn.workdirs[0]!), "cleanup never removes the directory of an unconfirmed writer");
		const competitor = agent({ chatId: `${chatId}-other-scope`, resumeOwner: chatId, runAcp: fixture.run });
		await competitor.prompt("try the same cwd after uncertain retirement");
		const refusal = competitor.state.messages.at(-1);
		assert.ok(refusal?.role === "assistant" && refusal.stopReason === "error");
		assert.match(refusal.errorMessage ?? "", /previous process could not be confirmed stopped/);
		assert.equal(fixture.processes(), 1, "uncertain retirement blocks other runtime scopes too");
	} finally {
		await closeLiveAcpSession(chatId);
		// The stubborn process is a PassThrough fixture, not an OS writer.
		await Promise.all(stubborn.workdirs.map(path => rm(path, { recursive: true, force: true })));
	}
});

test("post-tool preparation validates queued context before the native response; local refusal retires the session", { timeout: 5000 }, async () => {
	let prepared = 0;
	let delivered = false;
	const fixture = fakeAgy(async (message, respond) => {
		if (message.method !== "session/prompt") return;
		const servers = fixture.observed.find(request => request.method === "session/new")!.params!.mcpServers as Array<{ url: string; headers: Array<{ name: string; value: string }> }>;
		const server = servers[0]!;
		const response = await fetch(server.url, { method: "POST", headers: { "Content-Type": "application/json", ...Object.fromEntries(server.headers.map(header => [header.name, header.value])) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "fixture", arguments: {} } }) });
		delivered = !((await response.json()).result?.isError) && response.ok;
		respond({ stopReason: "end_turn" });
	});
	const tool = { name: "fixture", label: "Fixture", description: "Fixture", parameters: Type.Object({}), execute: async () => ({ content: [{ type: "text" as const, text: "result" }], details: {} }) };
	const chatId = "runtime-post-tool-refusal";
	const wrapped = createAcpFrontendAgent(new Agent({ initialState: { model, systemPrompt: "Tutor", tools: [tool], thinkingLevel: "off" }, streamFn: rejectAntigravityStream,
		prepareNextTurnWithContext: () => ({ messages: [user("fresh reference")] }),
		prepareRequest: request => { if (++prepared === 2) { assert.match(JSON.stringify(request.context.messages), /fresh reference/); assert.equal(delivered, false); throw new Error("Local post-tool refusal"); } },
	}), { chatId, runAcp: fixture.run });
	try {
		await wrapped.prompt("task");
		assert.equal(prepared, 2);
		assert.equal(delivered, false);
		const last = wrapped.state.messages.at(-1);
		assert.ok(last?.role === "assistant" && last.stopReason === "error");
		assert.match(last.errorMessage ?? "", /Local post-tool refusal/);
		assert.equal(fixture.killed(), 1);
		assert.equal(commitLiveAcpSession(chatId, wrapped.state.messages), undefined);
	} finally { await closeLiveAcpSession(chatId); }
});

test("an admitted MCP disconnect closes ACP and cannot publish a resume reference", { timeout: 5000 }, async () => {
	const disconnect = new AbortController();
	let executeStarted!: () => void;
	const started = new Promise<void>(resolve => { executeStarted = resolve; });
	const fixture = fakeAgy(async message => {
		if (message.method !== "session/prompt") return;
		const servers = fixture.observed.find(request => request.method === "session/new")!.params!.mcpServers as Array<{ url: string; headers: Array<{ name: string; value: string }> }>;
		const server = servers[0]!;
		await fetch(server.url, { signal: disconnect.signal, method: "POST", headers: { "Content-Type": "application/json", ...Object.fromEntries(server.headers.map(header => [header.name, header.value])) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "fixture", arguments: {} } }) }).catch(() => {});
		// No native prompt response arrives; MCP disconnect alone must retire ACP.
	});
	const tool = { name: "fixture", label: "Fixture", description: "Fixture", parameters: Type.Object({}), execute: async (_id: string, _args: unknown, signal?: AbortSignal) => { executeStarted(); await new Promise<void>(resolve => signal?.addEventListener("abort", () => resolve(), { once: true })); return { content: [{ type: "text" as const, text: "aborted" }], details: {} }; } };
	const chatId = "runtime-disconnect";
	const wrapped = createAcpFrontendAgent(new Agent({ initialState: { model, systemPrompt: "Tutor", tools: [tool], thinkingLevel: "off" }, streamFn: rejectAntigravityStream }), { chatId, runAcp: fixture.run });
	try {
		const run = wrapped.prompt("task");
		await started;
		disconnect.abort();
		await run;
		const last = wrapped.state.messages.at(-1);
		assert.ok(last?.role === "assistant" && last.stopReason === "error");
		assert.match(last.errorMessage ?? "", /MCP tool response disconnected/);
		assert.equal(fixture.killed(), 1);
		assert.equal(wrapped.state.pendingToolCalls.size, 0);
		assert.equal(commitLiveAcpSession(chatId, wrapped.state.messages), undefined);
	} finally { await closeLiveAcpSession(chatId); }
});

test("abort during native prompt emits one aborted terminal, cancels and retires the process", { timeout: 5000 }, async () => {
	let pendingId: number | undefined;
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method === "session/prompt") { pendingId = message.id; update(text("partial")); }
		if (message.method === "session/cancel") respond({ stopReason: "cancelled" }, pendingId);
	});
	const wrapped = agent({ runAcp: fixture.run });
	let seen!: () => void;
	const first = new Promise<void>(resolve => { seen = resolve; });
	let ended = 0;
	wrapped.subscribe(event => {
		if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") seen();
		if (event.type === "agent_end") ended++;
	});
	const run = wrapped.prompt("stop me");
	await first;
	wrapped.abort();
	await run;
	const assistant = wrapped.state.messages.at(-1);
	assert.ok(assistant?.role === "assistant");
	assert.equal(assistant.stopReason, "aborted");
	assert.deepEqual(assistant.content, [{ type: "text", text: "partial" }]);
	assert.equal(ended, 1);
	assert.equal(fixture.killed(), 1);
	assert.ok(fixture.observed.some(message => message.method === "session/cancel"));
});

test("abort while initializing releases the child without issuing session/new", { timeout: 5000 }, async () => {
	const fixture = fakeAgy(() => {}, "blocked", false);
	const wrapped = agent({ runAcp: fixture.run });
	const starting = once(fixture.events, "initialize");
	const run = wrapped.prompt("stop setup");
	await starting;
	wrapped.abort();
	await run;
	const assistant = wrapped.state.messages.at(-1);
	assert.ok(assistant?.role === "assistant");
	assert.equal(assistant.stopReason, "aborted");
	assert.deepEqual(fixture.observed.map(request => request.method), ["initialize"]);
	assert.equal(fixture.killed(), 1);
});

test("native session setup requires advertised resume and HTTP MCP capabilities", async () => {
	for (const capabilities of [{}, { sessionCapabilities: { resume: {} } }]) {
		const fixture = fakeAgy(() => {}, "native-session", true, capabilities);
		const wrapped = createAcpFrontendAgent(new Agent({ initialState: { model, systemPrompt: "Tutor", tools: [askUserQuestionTool], thinkingLevel: "off" }, streamFn: rejectAntigravityStream }), { chatId: "runtime-capability-refusal", runAcp: fixture.run });
		await wrapped.prompt("task");
		assert.deepEqual(fixture.observed.map(request => request.method), ["initialize"]);
		assert.equal(fixture.killed(), 1);
		const last = wrapped.state.messages.at(-1);
		assert.ok(last?.role === "assistant" && last.stopReason === "error");
		assert.match(last.errorMessage ?? "", /does not advertise/);
	}
	const fixture = fakeAgy(() => {}, "native-session", true, { mcpCapabilities: { http: true } });
	const wrapped = agent({ chatId: "runtime-capability-refusal", runAcp: fixture.run });
	await wrapped.prompt("task");
	assert.deepEqual(fixture.observed.map(request => request.method), ["initialize"]);
	assert.equal(fixture.killed(), 1);
});

test("production native launch remains unavailable without registered explicit admission", async () => {
	const wrapped = agent({});
	await wrapped.prompt("Do not start a native CLI");
	const final = wrapped.state.messages.at(-1);
	assert.ok(final?.role === "assistant" && final.stopReason === "error");
	assert.match(final.errorMessage ?? "", /not enabled or the native model catalog is unavailable/);
});

test("tool-free native agent preserves native occupancy and actual usage; ignores unrelated session updates", { timeout: 5000 }, async () => {
	const fixture = fakeAgy((message, respond, update) => {
		if (message.method !== "session/prompt") return;
		update(text("ignore"), "other");
		update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thought" } });
		update(text("reply"));
		update({ sessionUpdate: "usage_update", size: 1000, used: 700 });
		update({ sessionUpdate: "usage_update", used: 0 });
		respond({ stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 3, thoughtTokens: 2 } });
	});
	const wrapped = agent({ runAcp: fixture.run });
	await wrapped.prompt("question");
	const result = wrapped.state.messages.at(-1);
	assert.ok(result?.role === "assistant");
	assert.deepEqual(result.content, [{ type: "thinking", thinking: "thought" }, { type: "text", text: "reply" }]);
	assert.equal((result as { cliContextUsed?: number }).cliContextUsed, 700);
	assert.equal(result.usage.input, 10);
	assert.equal(result.usage.output, 5);
});
