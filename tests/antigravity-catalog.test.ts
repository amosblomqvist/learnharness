import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getSupportedThinkingLevels, normalizeContext } from "@earendil-works/pi-ai";
import { acpModelOption, selectAntigravityModel, type AcpSelectionClient } from "../src/agent/antigravity/model-selection.ts";
import { surveyAntigravityModels, antigravityModels, probeAntigravityModels, AntigravityCatalogRetirementError } from "../src/agent/antigravity/catalog.ts";
import { assertAntigravityRuntime, inspectAntigravityInstallation } from "../src/agent/antigravity/installation.ts";
import { rejectAntigravityStream } from "../src/agent/antigravity/provider.ts";

const offered = [
	{ name: "Gemini", options: [{ value: "gemini-4-neon", name: "Gemini Neon" }, { value: "account-only-next", name: "Account Next" }] },
	{ name: "Fixed", options: [{ value: "fixed-model", name: "Fixed" }, { value: "gemini-4-neon", name: "duplicate" }] },
];
function config(current: string, effort: string[] = []) {
	return [
		{ id: "model", type: "select", currentValue: current, options: offered },
		...(effort.length ? [{ id: "thinking-config", category: "thought_level", type: "select", currentValue: effort[0], options: effort.map(value => ({ value, name: value })) }] : []),
	];
}
const initial = { sessionId: "discovery", configOptions: config("gemini-4-neon", ["low", "medium", "high", "xhigh"]) };
function fixtureClient(answer: (method: string, params: Record<string, unknown>) => unknown) {
	const calls: { method: string; params: Record<string, unknown> }[] = [];
	const client: AcpSelectionClient = {
		async request<T>(method: string, params = {}): Promise<T> {
			calls.push({ method, params });
			return answer(method, params) as T;
		},
	};
	return { client, calls };
}

test("ACP model and effort selectors are separate; the selected model's effort options are authoritative", async () => {
	const { client, calls } = fixtureClient((method, params) => {
		assert.equal(method, "session/set_config_option");
		return params.configId === "model"
			? { configOptions: config("account-only-next", ["MEDIUM", "HIGH"]) }
			: { configOptions: config("account-only-next", ["HIGH", "MEDIUM"]) };
	});
	await selectAntigravityModel(client, initial, "account-only-next", "xhigh");
	assert.deepEqual(calls.map(({ params }) => params), [
		{ sessionId: "discovery", configId: "model", value: "account-only-next" },
		{ sessionId: "discovery", configId: "thinking-config", value: "HIGH" },
	]);
	await assert.rejects(selectAntigravityModel(client, initial, "gemini-4-neon-low", "low"), /not advertised/);
	assert.equal(calls.length, 2, "never try a fabricated model id");
});

test("selection requires confirmation and respects the actual advertised legacy IDs", async () => {
	const { client, calls } = fixtureClient(() => ({}));
	await assert.rejects(selectAntigravityModel(client, initial, "account-only-next", "high"), /did not confirm/);
	await assert.rejects(selectAntigravityModel(client, initial, "gemini-4-neon", "high"), /did not confirm/);
	const legacy = { sessionId: "legacy", models: { currentModelId: "exact-a", availableModels: [{ modelId: "exact-a" }, { modelId: "exact-b" }] } };
	await selectAntigravityModel(client, legacy, "exact-b", "high");
	assert.deepEqual(calls.at(-1), { method: "session/set_model", params: { sessionId: "legacy", modelId: "exact-b" } });
	await assert.rejects(selectAntigravityModel(client, legacy, "exact-a-high", "high"), /not advertised/);
});

test("an advertised permission mode must be confirmed as default before invoking the model", async () => {
	const mode = { id: "mode", type: "select", currentValue: "yolo", options: [{ value: "yolo" }, { value: "default" }] };
	const session = { ...initial, configOptions: [...initial.configOptions, mode] };
	const { client, calls } = fixtureClient((_, params) => ({ configOptions: [...initial.configOptions, { ...mode, currentValue: params.value }] }));
	await selectAntigravityModel(client, session, "gemini-4-neon", "low");
	assert.deepEqual(calls.map(({ params }) => params), [{ sessionId: "discovery", configId: "mode", value: "default" }]);
	const refused = fixtureClient(() => session);
	await assert.rejects(selectAntigravityModel(refused.client, session, "gemini-4-neon", "low"), /did not confirm its default permission mode/);
});

test("permission mode confirmation must not change the active model", async () => {
	const mode = { id: "mode", type: "select", currentValue: "yolo", options: [{ value: "yolo" }, { value: "default" }] };
	const session = { ...initial, configOptions: [...initial.configOptions, mode] };
	const confirmed = { ...mode, currentValue: "default" };
	const { client, calls } = fixtureClient((_, params) => ({
		configOptions: [...config("account-only-next", params.configId === "mode" ? ["low", "high"] : ["high", "low"]), confirmed],
	}));
	await assert.rejects(selectAntigravityModel(client, session, "gemini-4-neon", "high"), /selected model/);
	assert.deepEqual(calls.map(({ params }) => params.configId), ["mode"], "stop before selecting effort");
	const partial = fixtureClient(() => ({ configOptions: [confirmed] }));
	await selectAntigravityModel(partial.client, session, "gemini-4-neon", "low");
});

test("thinking confirmation must not undo the selected model, but may omit it", async () => {
	const { client, calls } = fixtureClient((_, params) => ({
		configOptions: params.configId === "model"
			? config("account-only-next", ["low", "high"])
			: config("gemini-4-neon", ["high", "low"]),
	}));
	await assert.rejects(selectAntigravityModel(client, initial, "account-only-next", "high"), /selected model/);
	assert.deepEqual(calls.map(({ params }) => params.configId), ["model", "thinking-config"]);
	const partial = fixtureClient(() => ({ configOptions: config("gemini-4-neon", ["high", "low"]).slice(1) }));
	await selectAntigravityModel(partial.client, initial, "gemini-4-neon", "high");
});

test("legacy permission ACKs accept omission but reject a partial active model report that differs", async () => {
	const mode = { id: "mode", type: "select", currentValue: "yolo", options: [{ value: "yolo" }, { value: "default" }] };
	const legacy = {
		sessionId: "legacy",
		models: { currentModelId: "exact-a", availableModels: [{ modelId: "exact-a" }, { modelId: "exact-b" }] },
		configOptions: [mode],
	};
	for (const currentModelId of ["exact-a", "exact-b", undefined]) {
		const { client, calls } = fixtureClient(method => method === "session/set_model" ? undefined : {
			configOptions: [{ ...mode, currentValue: "default" }],
			...(currentModelId === undefined ? {} : { models: { currentModelId } }),
		});
		const selecting = selectAntigravityModel(client, legacy, "exact-b", "high");
		if (currentModelId === "exact-a") await assert.rejects(selecting, /selected model/);
		else await selecting;
		assert.deepEqual(calls.map(call => call.method), ["session/set_model", "session/set_config_option"]);
	}
});

test("survey reads grouped model offers without inference, exposing only each model's own confirmed thinking levels", async () => {
	assert.deepEqual(acpModelOption(initial)?.values, [
		{ id: "gemini-4-neon", name: "Gemini Neon" }, { id: "account-only-next", name: "Account Next" }, { id: "fixed-model", name: "Fixed" },
	]);
	const { client, calls } = fixtureClient((method, params) => {
		assert.equal(method, "session/set_config_option");
		return { configOptions: config(String(params.value), params.value === "account-only-next" ? ["medium", "high"] : []) };
	});
	const models = await surveyAntigravityModels(client, initial, false);
	assert.deepEqual(models.map(({ id, input }) => [id, input]), [["gemini-4-neon", ["text"]], ["account-only-next", ["text"]], ["fixed-model", ["text"]]]);
	assert.deepEqual(models.map(getSupportedThinkingLevels), [["low", "medium", "high", "xhigh"], ["medium", "high"], ["off"]]);
	assert.equal(calls.length, 2);
	assert.deepEqual(calls.map(({ params }) => params.value), ["account-only-next", "fixed-model"]);
	const unsurveyed = await surveyAntigravityModels(client, initial, true, 0);
	assert.deepEqual(unsurveyed.map(getSupportedThinkingLevels), [["low", "medium", "high", "xhigh"], ["off"], ["off"]]);
});

test("the advertised current model and thinking option need no redundant selection", async () => {
	const { client, calls } = fixtureClient(() => { throw new Error("Redundant selection"); });
	await selectAntigravityModel(client, initial, "gemini-4-neon", "low");
	await selectAntigravityModel(client, initial, "gemini-4-neon");
	assert.deepEqual(calls, []);
});

test("unsupported effort leaves a fixed model at its advertised default", async () => {
	const { client, calls } = fixtureClient(() => ({ configOptions: config("fixed-model", ["adaptive"]) }));
	await selectAntigravityModel(client, initial, "fixed-model", "high");
	assert.equal(calls.length, 1);
});

test("native runtime needs an advertised ACP identity and minimum version before session/new", () => {
	for (const version of ["1.5.28", "1.5.28+build.01", "1.5.29", "1.5.29-rc.1", "1.6.0", "2.0.0"]) {
		assert.doesNotThrow(() => assertAntigravityRuntime({ protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version } }));
	}
	for (const version of ["1.5.27", "1.5.25", "1.5.16", "1.4.99", "1.5.28-rc.1", "1.5.28-rc.1+build", "unknown", "agy 1.5.28", "v1.5.28", "1.5.28.1", "1.5.28!", "01.5.28", "1.05.28", "1.5.028", "1.5.29-rc.01", "1.5.29+", "1.5.28\n", " 1.5.28", null, 1.5]) {
		assert.throws(() => assertAntigravityRuntime({ protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version } }), /requires/);
	}
	assert.throws(() => assertAntigravityRuntime({ protocolVersion: 1, agentInfo: { name: "antigravity-acp", version: "1.5.28" } }), /native/);
	assert.throws(() => assertAntigravityRuntime({ protocolVersion: 2, agentInfo: { name: "Antigravity ACP Server", version: "1.5.28" } }), /native/);
});

test("installation output accepts the official bare version line, not substring matches", async () => {
	for (const [output, state, version] of [
		["1.5.28\n", "meets-minimum", "1.5.28"],
		["1.5.28+build.01\r\n", "meets-minimum", "1.5.28+build.01"],
		["1.5.28-rc.1\n", "update-required", "1.5.28-rc.1"],
		["1.5.29-rc.1\n", "meets-minimum", "1.5.29-rc.1"],
		["1.5.27\n", "update-required", "1.5.27"],
		["1.5.25\n", "update-required", "1.5.25"],
		["unparseable 1.5.28\n", "version-unchecked", null],
		["1.5.28.1\n", "version-unchecked", null],
		["1.5.29-rc.01\n", "version-unchecked", null],
	] as const) {
		const status = await inspectAntigravityInstallation(() => "/synthetic/agy", async () => output);
		assert.equal(status.state, state, output);
		assert.equal(status.version, version, output);
	}
});

test("metadata discovery refuses offers and preserves scratch cwd on unconfirmed retirement", { timeout: 8_000 }, async () => {
	const child = Object.assign(new EventEmitter(), {
		stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
		// This inert test double has no process and never emits a close event.
		kill: () => true,
	});
	child.stdin.on("data", (data: Buffer) => {
		const { id, method } = JSON.parse(data.toString());
		const result = method === "initialize"
			? { protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.28" } }
			: method === "session/new"
				? { sessionId: "fixture", configOptions: [{ id: "model", type: "select", currentValue: "fixed", options: [{ value: "fixed", name: "Fixture" }] }] }
				: assert.fail(`Unexpected metadata RPC ${method}`);
		queueMicrotask(() => child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n"));
	});
	let cwd: string | undefined;
	try {
		await assert.rejects(probeAntigravityModels("fixture", (_binary, _args, options) => {
			cwd = options.cwd;
			return child as unknown as ChildProcessWithoutNullStreams;
		}), AntigravityCatalogRetirementError);
		assert(cwd && (await stat(cwd)).isDirectory(), "possible writer's scratch directory must remain");
	} finally {
		child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy();
		if (cwd) await rm(cwd, { recursive: true, force: true });
	}
});

// A synthetic CLI, never the installed command. Its log proves exactly
// which protocol operations the discovery path initiated end to end.
test("opt-in catalog hydrates the provider once, refreshes explicitly, and removes failed/outdated offers", { skip: process.platform === "win32", timeout: 15_000 }, async t => {
	const dir = await mkdtemp(join(tmpdir(), "lh-agy-catalog-test-"));
	const old = { ...process.env };
	const log = join(dir, "rpc.log");
	const binary = join(dir, "agy");
	const script = join(dir, "fixture.cjs");
	const workerStopped = join(dir, "worker-stopped.log");
	const workerSource = `const fs = require('node:fs');
process.on('SIGTERM', () => { fs.appendFileSync(${JSON.stringify(workerStopped)}, 'stopped\\n'); process.exit(0); });
console.log('ready');
setInterval(() => { if (process.ppid === 1) process.exit(1); }, 100);`;
	const fixture = `
const fs = require('node:fs');
const rl = require('node:readline');
const append = (method) => fs.appendFileSync(${JSON.stringify(log)}, method + '\\n');
if (process.env.AGY_CLI_DISABLE_AUTO_UPDATE !== 'true') process.exit(1);
if (process.argv[2] === '--version') { append('--version'); console.log(process.env.TEST_AGY_VERSION || '1.5.28'); process.exit(); }
append(process.argv[2]);
// Simulate the CLI's owned worker. Its supervisor does not respond to
// SIGTERM until its worker stops; a child-only signal cannot retire both.
const worker = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(workerSource)}], {stdio:['ignore','pipe','ignore']});
process.on('SIGTERM', () => {});
worker.on('close', code => process.exit(code ?? 1));
worker.stdout.once('data', () => rl.createInterface({input:process.stdin}).on('line', line => {
  const {id,method,params} = JSON.parse(line); append(method);
  const result = method === 'initialize' ? { protocolVersion:1, agentInfo:{ name:'Antigravity ACP Server', version:process.env.TEST_AGY_RUNTIME_VERSION || '1.5.28' }, agentCapabilities:{promptCapabilities:{image:true},sessionCapabilities: process.env.TEST_AGY_NO_CLOSE ? {} : {close:{}}} }
    : method === 'session/new' ? ${JSON.stringify(initial)}
    : method === 'session/set_config_option' ? {configOptions: [ { id:'model',type:'select',currentValue:params.value,options:${JSON.stringify(offered)} } ]}
    : method === 'session/close' && params.sessionId === 'discovery' ? process.env.TEST_AGY_CLOSE_FAIL ? {status:'invalid-ack'} : {} : null;
  const error = !result || (method === 'session/new' && process.env.TEST_AGY_FAIL) ? {code:-1,message:'private sign-in URL: https://example.invalid/code?SECRET'} : undefined;
  console.log(JSON.stringify({jsonrpc:'2.0',id,result:error?undefined:result,error}));
}));`;
	try {
		await writeFile(script, fixture);
		await writeFile(binary, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`, { mode: 0o700 });
		process.env.PATH = `${dir}:${old.PATH}`;
		process.env.LH_DATA_DIR = join(dir, "data");
		process.env.LH_AUTH_FILE = join(dir, "auth.json");
		await writeFile(process.env.LH_AUTH_FILE, "{}");
		const { settingsStore } = await import("../src/store/settings.ts");
		const { antigravityRuntimeAllowed } = await import("../src/agent/antigravity/catalog.ts");
		assert.equal(antigravityRuntimeAllowed(), false, "unconfigured runtime is denied by default");
		const { refreshAntigravityCatalog, antigravityAvailable } = await import("../src/server/antigravity-config.ts");
		const { modelCatalogHttp, validateChatSettings, refreshConnectionCatalog } = await import("../src/server/model-catalog.ts");
		const { antigravityInstallationResponse } = await import("../src/server/antigravity.ts");
		const statusRequest = (headers: Record<string, string>) => new Request("http://localhost:3000/api/antigravity", { headers });
		assert.equal((await antigravityInstallationResponse(statusRequest({ "x-learnharness-antigravity": "1" }))).status, 403);
		const { piEngineForSpec, piModels } = await import("../src/agent/models.ts");
		const { GET } = await import("../app/api/models/route.ts");
		const picker = () => modelCatalogHttp().models.filter(model => model.provider === "antigravity");
		await refreshAntigravityCatalog();
		await refreshConnectionCatalog("antigravity");
		await assert.rejects(readFile(log), "missing opt-in prevents discovery and named admission");
		assert.equal(antigravityAvailable(), false);
		assert.equal((await (await GET()).json()).antigravityDiscoveryNeeded, undefined);
		settingsStore.writeSettings({ version: 1, antigravity: { enabled: true } });
		assert.equal((await antigravityInstallationResponse(statusRequest({ "x-learnharness-antigravity": "1", "sec-fetch-site": "cross-site" }))).status, 403);
		assert.equal((await antigravityInstallationResponse(statusRequest({}))).status, 403);
		await assert.rejects(readFile(log), "unauthorized status reads cannot launch the CLI");
		const cold = await (await GET()).json();
		assert.equal(cold.antigravityDiscoveryNeeded, true, "opted-in cold discovery hydrates independently");
		assert.equal(picker().length, 0);
		await assert.rejects(readFile(log), "shared picker GET must not launch AGY");
		const [first, second] = await Promise.all([
			antigravityInstallationResponse(new Request("http://localhost:3000/api/antigravity?refresh=cached", { headers: { "x-learnharness-antigravity": "1" } })).then(response => response.json()),
			refreshConnectionCatalog("antigravity").then(() => refreshAntigravityCatalog()),
		]);
		assert.deepEqual(first, second);
		assert.equal(first.modelCount, 3);
		assert.equal(await readFile(workerStopped, "utf8"), "stopped\n", "catalog group includes its worker and waits for retirement");
		assert.equal(first.minimumVersion, "1.5.28");
		assert.equal(first.catalogError, undefined);
		assert.equal(antigravityAvailable(), true);
		assert.equal(antigravityRuntimeAllowed(), true);
		assert.equal(antigravityModels().length, 3);
		assert.equal(modelCatalogHttp().antigravityDiscoveryNeeded, undefined);
		assert.deepEqual(modelCatalogHttp().providers.find(provider => provider.id === "antigravity"), { id: "antigravity", envVar: "", keyPresent: true });
		assert.equal(piModels().getProvider("antigravity"), undefined, "metadata must not register a raw Pi provider");
		assert.deepEqual(antigravityModels().map(({ id }) => id).sort(), ["account-only-next", "fixed-model", "gemini-4-neon"]);
		assert.deepEqual(picker().map(({ id }) => id), ["account-only-next", "fixed-model", "gemini-4-neon"]);
		assert(picker().every(({ cost, contextWindow }) => cost === null && contextWindow === null));
		assert.deepEqual(validateChatSettings({ model: { provider: "antigravity", id: "account-only-next" } }), { ok: true });
		const engine = piEngineForSpec({ provider: "antigravity", id: "gemini-4-neon", thinkingLevel: "xhigh" });
		assert.equal(engine.level, "xhigh");
		assert.equal(engine.streamFn, rejectAntigravityStream);
		const refused = await (await engine.streamFn(engine.model, normalizeContext({ messages: [] }))).result();
		assert.equal(refused.stopReason, "error");
		assert.match(refused.errorMessage!, /managed native ACP tasks/);
		const unregistered = await piModels().streamSimple(engine.model, { messages: [] }).result();
		assert.equal(unregistered.stopReason, "error");
		assert.deepEqual((await readFile(log, "utf8")).trim().split("\n"), ["--version", "acp", "initialize", "session/new", "session/set_config_option", "session/set_config_option", "session/close"]);
		await refreshAntigravityCatalog();
		assert.equal((await readFile(log, "utf8")).match(/--version/g)?.length, 1);
		process.env.TEST_AGY_FAIL = "1";
		const failed = await refreshAntigravityCatalog({ force: true });
		assert.match(failed.catalogError!, /Check that the installed CLI is signed in/);
		assert(!failed.catalogError!.includes("SECRET"));
		assert.equal(antigravityModels().length, 0);
		assert.equal(antigravityAvailable(), false);
		assert.equal(picker().length, 0);
		assert.equal(modelCatalogHttp().antigravityDiscoveryNeeded, undefined, "failed probe must not trigger automatic loops");
		assert.equal(validateChatSettings({ model: { provider: "antigravity", id: "account-only-next" } }).ok, false);
		delete process.env.TEST_AGY_FAIL;
		process.env.TEST_AGY_VERSION = "1.5.27";
		assert.equal((await refreshAntigravityCatalog({ force: true })).state, "update-required");
		assert.equal((await readFile(log, "utf8")).match(/session\/new/g)?.length, 2);
		assert.equal(antigravityAvailable(), false);
		process.env.TEST_AGY_VERSION = "1.5.29";
		process.env.TEST_AGY_RUNTIME_VERSION = "1.5.27";
		assert.ok((await refreshAntigravityCatalog({ force: true })).catalogError, "the actual ACP process must also meet minimum");
		assert.equal((await readFile(log, "utf8")).match(/session\/new/g)?.length, 2);
		assert.equal(antigravityAvailable(), false);
		process.env.TEST_AGY_RUNTIME_VERSION = "1.5.29";
		assert.equal((await refreshAntigravityCatalog({ force: true })).modelCount, 3);
		assert.equal(antigravityAvailable(), true);
		const stoppedBefore = await readFile(workerStopped, "utf8");
		process.env.TEST_AGY_CLOSE_FAIL = "1";
		assert.ok((await refreshAntigravityCatalog({ force: true })).catalogError, "invalid advertised close acknowledgement invalidates metadata");
		assert.equal(antigravityAvailable(), false);
		assert.equal(picker().length, 0);
		assert.equal(await readFile(workerStopped, "utf8"), stoppedBefore + "stopped\n", "failed close still retires owned worker");
		delete process.env.TEST_AGY_CLOSE_FAIL;
		process.env.TEST_AGY_NO_CLOSE = "1";
		const closes = (await readFile(log, "utf8")).match(/session\/close/g)?.length;
		assert.equal((await refreshAntigravityCatalog({ force: true })).modelCount, 3);
		assert.equal((await readFile(log, "utf8")).match(/session\/close/g)?.length, closes, "unadvertised close must not be called");
		assert.equal(antigravityAvailable(), true);
		const { reserveAntigravityUsage } = await import("../src/agent/antigravity/activity.ts");
		const hold = reserveAntigravityUsage();
		assert.ok(hold);
		try {
			const check = () => antigravityInstallationResponse(statusRequest({ "x-learnharness-antigravity": "1" })).then(r => r.json());
			const cached = await refreshAntigravityCatalog();
			const deadline = new AbortController();
			const timeout = AbortSignal.timeout;
			const timer = t.mock.method(AbortSignal, "timeout", (ms: number) => ms === 10_000 ? deadline.signal : timeout(ms));
			const busy = check();
			deadline.abort();
			assert.deepEqual(await busy, { ...cached, catalogError: "Antigravity is still finishing a usage check. Try again when it is idle." });
			timer.mock.restore();

			const pending = check();
			settingsStore.writeSettings({ version: 1, antigravity: { enabled: false } });
			await refreshConnectionCatalog("antigravity"); // invalidates and aborts the pending check
			assert.deepEqual(await pending, { minimumVersion: first.minimumVersion, version: null, state: "version-unchecked" });
		} finally { hold.release(); }
		assert.equal(antigravityAvailable(), false);
		assert.equal(antigravityRuntimeAllowed(), false, "cached metadata cannot re-enable a revoked opt-in");
		assert.equal((await antigravityInstallationResponse(statusRequest({ "x-learnharness-antigravity": "1" }))).status, 403);
		assert.equal(picker().length, 0);
		await refreshConnectionCatalog("antigravity");
		assert.equal(antigravityModels().length, 0);
		assert.equal((await readFile(log, "utf8")).match(/--version/g)?.length, 7);
	} finally {
		for (const key of Object.keys(process.env)) if (!(key in old)) delete process.env[key];
		Object.assign(process.env, old);
		await rm(dir, { recursive: true, force: true });
	}
});
