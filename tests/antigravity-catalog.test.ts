import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getSupportedThinkingLevels, normalizeContext } from "@earendil-works/pi-ai";
import { acpModelOption, selectAntigravityModel, type AcpSelectionClient } from "../src/agent/antigravity/model-selection.ts";
import { surveyAntigravityModels, antigravityModels } from "../src/agent/antigravity/catalog.ts";
import { assertAntigravityRuntime } from "../src/agent/antigravity/installation.ts";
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
	for (const version of ["1.5.25", "1.5.26", "1.6.0", "2.0.0"]) {
		assert.doesNotThrow(() => assertAntigravityRuntime({ protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version } }));
	}
	for (const version of ["1.5.24", "1.5.16", "1.4.99", "unknown"]) {
		assert.throws(() => assertAntigravityRuntime({ protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version } }), /requires/);
	}
	assert.throws(() => assertAntigravityRuntime({ protocolVersion: 1, agentInfo: { name: "antigravity-acp", version: "1.5.25" } }), /native/);
	assert.throws(() => assertAntigravityRuntime({ protocolVersion: 2, agentInfo: { name: "Antigravity ACP Server", version: "1.5.25" } }), /native/);
});

// A synthetic CLI, never the installed command. Its log proves exactly
// which protocol operations the discovery path initiated end to end.
test("opt-in catalog hydrates the provider once, refreshes explicitly, and removes failed/outdated offers", { skip: process.platform === "win32", timeout: 15_000 }, async () => {
	const dir = await mkdtemp(join(tmpdir(), "lh-agy-catalog-test-"));
	const old = { ...process.env };
	const log = join(dir, "rpc.log");
	const binary = join(dir, "agy");
	const script = join(dir, "fixture.cjs");
	const fixture = `
const fs = require('node:fs');
const rl = require('node:readline');
const append = (method) => fs.appendFileSync(${JSON.stringify(log)}, method + '\\n');
if (process.env.AGY_CLI_DISABLE_AUTO_UPDATE !== 'true') process.exit(1);
if (process.argv[2] === '--version') { append('--version'); console.log(process.env.TEST_AGY_VERSION || '1.5.25'); process.exit(); }
append(process.argv[2]);
rl.createInterface({input:process.stdin}).on('line', line => {
  const {id,method,params} = JSON.parse(line); append(method);
  const result = method === 'initialize' ? { protocolVersion:1, agentInfo:{ name:'Antigravity ACP Server', version:process.env.TEST_AGY_RUNTIME_VERSION || '1.5.25' }, agentCapabilities:{promptCapabilities:{image:true}} }
    : method === 'session/new' ? ${JSON.stringify(initial)}
    : method === 'session/set_config_option' ? {configOptions: [ { id:'model',type:'select',currentValue:params.value,options:${JSON.stringify(offered)} } ]} : null;
  const error = !result || (method === 'session/new' && process.env.TEST_AGY_FAIL) ? {code:-1,message:'private sign-in URL: https://example.invalid/code?SECRET'} : undefined;
  console.log(JSON.stringify({jsonrpc:'2.0',id,result:error?undefined:result,error}));
});`;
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
		assert.equal(first.minimumVersion, "1.5.25");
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
		assert.deepEqual((await readFile(log, "utf8")).trim().split("\n"), ["--version", "acp", "initialize", "session/new", "session/set_config_option", "session/set_config_option"]);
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
		process.env.TEST_AGY_VERSION = "1.5.24";
		assert.equal((await refreshAntigravityCatalog({ force: true })).state, "update-required");
		assert.equal((await readFile(log, "utf8")).match(/session\/new/g)?.length, 2);
		assert.equal(antigravityAvailable(), false);
		process.env.TEST_AGY_VERSION = "1.5.26";
		process.env.TEST_AGY_RUNTIME_VERSION = "1.5.24";
		assert.ok((await refreshAntigravityCatalog({ force: true })).catalogError, "the actual ACP process must also meet minimum");
		assert.equal((await readFile(log, "utf8")).match(/session\/new/g)?.length, 2);
		assert.equal(antigravityAvailable(), false);
		process.env.TEST_AGY_RUNTIME_VERSION = "1.5.26";
		assert.equal((await refreshAntigravityCatalog({ force: true })).modelCount, 3);
		assert.equal(antigravityAvailable(), true);
		settingsStore.writeSettings({ version: 1, antigravity: { enabled: false } });
		assert.equal(antigravityAvailable(), false);
		assert.equal(antigravityRuntimeAllowed(), false, "cached metadata cannot re-enable a revoked opt-in");
		assert.equal((await antigravityInstallationResponse(statusRequest({ "x-learnharness-antigravity": "1" }))).status, 403);
		assert.equal(picker().length, 0);
		await refreshConnectionCatalog("antigravity");
		assert.equal(antigravityModels().length, 0);
		assert.equal((await readFile(log, "utf8")).match(/--version/g)?.length, 5);
	} finally {
		for (const key of Object.keys(process.env)) if (!(key in old)) delete process.env[key];
		Object.assign(process.env, old);
		await rm(dir, { recursive: true, force: true });
	}
});
