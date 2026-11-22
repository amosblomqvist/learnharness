import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { getSupportedThinkingLevels, clampThinkingLevel } from "@earendil-works/pi-ai";
import { renderWithInteractionLayers as renderToStaticMarkup } from "./interaction-layer-render.tsx";

const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-models-test-"));
const testData = path.join(testRoot, "data");
const testAuthFile = path.join(testRoot, "secrets", "auth.json");
fs.mkdirSync(testData, { recursive: true });
fs.mkdirSync(path.dirname(testAuthFile), { recursive: true });
process.env.LH_DATA_DIR = testData;
process.env.LH_AUTH_FILE = testAuthFile;
after(() => fs.rmSync(testRoot, { recursive: true, force: true }));

import type { ResolvedAntigravityRuntime } from "../src/agent/antigravity/installation.ts";
const { ANTIGRAVITY_PROVIDER, isProviderKeyRefusal, providerKeyMissing } = await import("../src/core/index.ts");
const { createAntigravityAuthManager } = await import("../src/agent/antigravity/auth.ts");
const { createAntigravityInstallerManager } = await import("../src/agent/antigravity/installation.ts");
const {
	buildThinkingConfigFromRawValues,
	discoverAntigravityModels,
	hasCachedAntigravityModels,
	readAntigravityModelsCache,
} = await import("../src/agent/antigravity/models-discovery.ts");
const {
	antigravityActiveSessionsDirPath,
	antigravityCliTokenFilePath,
	antigravityModelsCachePath,
	antigravityTokenFilePath,
	ensureAntigravityProfile,
} = await import("../src/agent/antigravity/profile.ts");
const {
	getActiveAntigravityProcessCount,
	getAntigravityProfileSessionSnapshot,
	shutdownAntigravityProcessesSync,
} = await import("../src/agent/antigravity/live-processes.ts");
const { piModels } = await import("../src/agent/models.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const {
	antigravityAvailable,
	createAntigravityModelsManager,
	installAntigravityProviderSource,
} = await import("../src/server/antigravity-provider.ts");
const { antigravityModelsResponse } = await import("../src/server/antigravity.ts");
const { providerKeyPresent } = await import("../src/server/keys.ts");
const { catalogContextLimits, modelCatalog, toModelDto } = await import("../src/server/model-catalog.ts");
const { callCost, jobCost, sessionCost } = await import("../src/server/pricing.ts");
const { accumulateJobUsage } = await import("../src/core/contracts/jobs.ts");
const { ModelMenuList } = await import("../components/settings/model-menu.tsx");
const { StatsBar } = await import("../components/stats-bar.tsx");

const FAKE_ACP = path.resolve(import.meta.dirname, "fixtures", "antigravity", "fake-acp.mjs");

function fakeRuntime(overrides: Partial<ResolvedAntigravityRuntime> = {}): ResolvedAntigravityRuntime {
	return {
		source: "managed",
		executablePath: FAKE_ACP,
		args: ["acp"],
		version: "1.5.13",
		...overrides,
	};
}

test("buildThinkingConfigFromRawValues maps ACP values to 7-level map and handles non-reasoning models", () => {
	const mapped = buildThinkingConfigFromRawValues(["low", "medium", "very-high"]);
	assert.equal(mapped.reasoning, true);
	assert.deepEqual(mapped.supportedThinkingLevels, ["low", "medium", "xhigh"]);
	assert.deepEqual(mapped.thinkingLevelMap, {
		off: null,
		minimal: null,
		low: "low",
		medium: "medium",
		high: null,
		xhigh: "very-high",
		max: null,
	});

	const nonReasoning = buildThinkingConfigFromRawValues([]);
	assert.equal(nonReasoning.reasoning, false);
	assert.deepEqual(nonReasoning.supportedThinkingLevels, ["off"]);
	assert.equal(nonReasoning.thinkingLevelMap.off, null);
});

test("discoverAntigravityModels probes session/new + per-model setConfigOption and falls back cleanly on timeout or error", async () => {
	const profileDir = ensureAntigravityProfile({ authFile: testAuthFile });
	fs.writeFileSync(antigravityTokenFilePath(profileDir), JSON.stringify({ token: "tok" }), { mode: 0o600 });

	const customModels = JSON.stringify([
		{ value: "gemini-3.1-pro", name: "Gemini 3.1 Pro", contextWindow: 1000000, thoughtValues: ["low", "high"] },
		{ value: "gemini-hang", name: "Hanging Model", thoughtValues: ["off", "low"] },
		{ value: "gemini-err", name: "Error Model", thoughtValues: ["off", "max"] },
		{ value: "gemini-flash", name: "Gemini Flash", thoughtValues: ["off", "minimal", "medium"] },
	]);

	const cache = await discoverAntigravityModels(fakeRuntime(), {
		authFile: testAuthFile,
		dataDir: testData,
		modelProbeTimeoutMs: 120,
		env: {
			...process.env,
			FAKE_ACP_MODELS_JSON: customModels,
			FAKE_ACP_HANG_CONFIG_VALUE: "gemini-hang",
			FAKE_ACP_ERROR_CONFIG_VALUE: "gemini-err",
			FAKE_ACP_CONFIG_VIA_NOTIFICATION: "1",
		},
	});

	assert.equal(cache.version, 2);
	assert.equal(cache.models.length, 4);
	assert.equal(hasCachedAntigravityModels({ dataDir: testData }), true);

	const pro = cache.models.find((m) => m.id === "gemini-3.1-pro")!;
	assert.equal(pro.contextWindow, 1000000);
	assert.deepEqual(pro.supportedThinkingLevels, ["low", "high"]);

	const flash = cache.models.find((m) => m.id === "gemini-flash")!;
	assert.equal(flash.contextWindow, null);
	assert.deepEqual(flash.supportedThinkingLevels, ["off", "minimal", "medium"]);

	// Timed-out & errored models still register with fallback thought_level values
	const hung = cache.models.find((m) => m.id === "gemini-hang")!;
	assert.equal(hung.reasoning, true);
	assert.ok(readAntigravityModelsCache({ dataDir: testData }));
});

test("model catalog surfaces Antigravity only when all 4 readiness gates hold, never probes ACP on boot/GET, and keeps pricing CLI billing", async () => {
	const profileDir = ensureAntigravityProfile({ authFile: testAuthFile });
	fs.writeFileSync(antigravityTokenFilePath(profileDir), JSON.stringify({ token: "tok" }), { mode: 0o600 });

	// Seed models.json cleanly without hitting fake-acp
	const cache = await discoverAntigravityModels(fakeRuntime(), {
		authFile: testAuthFile,
		dataDir: testData,
		env: {
			...process.env,
			FAKE_ACP_INCLUDE_CONTEXT: "1",
		},
	});
	assert.equal(cache.models.length, 3);

	let runtimeAvailable = true;
	const spawnMarker = path.join(testRoot, "unexpected-spawn.txt");
	const noSpawnBin = path.join(testRoot, "no-spawn-acp.sh");
	fs.writeFileSync(
		noSpawnBin,
		`#!/bin/sh\necho "spawned" > "${spawnMarker}"\nexit 1\n`,
		{ mode: 0o755 },
	);
	const { resolveAntigravityRuntimeSync } = await import("../src/agent/antigravity/installation.ts");
	assert.equal(typeof resolveAntigravityRuntimeSync, "function");

	// Point installAntigravityProviderSource at current test root with stubbed runtime resolution
	installAntigravityProviderSource({
		resolveRuntimeSync: () => (runtimeAvailable ? fakeRuntime({ executablePath: noSpawnBin }) : null),
	});

	// 1) Disabled -> hidden
	writeSettings({ version: 1, antigravity: { enabled: false } });
	assert.equal(antigravityAvailable({ resolveRuntimeSync: () => fakeRuntime({ executablePath: noSpawnBin }) }), false);
	assert.equal(piModels().getModels(ANTIGRAVITY_PROVIDER).length, 0);
	assert.equal(modelCatalog().models.some((m) => m.provider === ANTIGRAVITY_PROVIDER), false);
	const refusal = providerKeyMissing(ANTIGRAVITY_PROVIDER, ["strong"]);
	assert.match(refusal.error, /Settings → Providers/);
	assert.equal(isProviderKeyRefusal(refusal.error), true);

	// 2) Enabled, signed in, models.json non-empty, runtime absent -> hidden
	writeSettings({ version: 1, antigravity: { enabled: true } });
	runtimeAvailable = false;
	assert.equal(piModels().getModels(ANTIGRAVITY_PROVIDER).length, 0);

	// 3) Enabled, signed in, models.json missing, runtime present -> hidden
	runtimeAvailable = true;
	const savedCache = fs.readFileSync(antigravityModelsCachePath({ dataDir: testData }), "utf8");
	fs.rmSync(antigravityModelsCachePath({ dataDir: testData }), { force: true });
	assert.equal(piModels().getModels(ANTIGRAVITY_PROVIDER).length, 0);

	// 4) Enabled, signed out -> hidden
	fs.writeFileSync(antigravityModelsCachePath({ dataDir: testData }), savedCache);
	fs.rmSync(antigravityTokenFilePath(profileDir), { force: true });
	fs.rmSync(antigravityCliTokenFilePath(profileDir), { force: true });
	assert.equal(piModels().getModels(ANTIGRAVITY_PROVIDER).length, 0);

	// 5) All 4 hold -> models appear in piModels & GET /api/models DTOs without spawning discovery!
	fs.writeFileSync(antigravityTokenFilePath(profileDir), JSON.stringify({ token: "tok" }), { mode: 0o600 });
	const piAgy = piModels().getModels(ANTIGRAVITY_PROVIDER);
	assert.equal(piAgy.length, 3);
	assert.equal(fs.existsSync(spawnMarker), false, "readiness gates and piModels() must never spawn ACP");

	const proPi = piAgy.find((m) => m.id === "gemini-3.1-pro")!;
	const flashPi = piAgy.find((m) => m.id === "gemini-3-flash")!;
	const miniPi = piAgy.find((m) => m.id === "non-reasoning-mini")!;
	assert.deepEqual(getSupportedThinkingLevels(proPi), ["low", "medium", "high"]);
	assert.equal(clampThinkingLevel(proPi, "off"), "low");
	assert.deepEqual(getSupportedThinkingLevels(flashPi), ["off", "minimal", "low", "medium", "high"]);
	assert.deepEqual(getSupportedThinkingLevels(miniPi), ["off"]);

	const proDto = toModelDto(proPi);
	const flashDto = toModelDto(flashPi);
	assert.equal(proDto.cost, null);
	assert.equal(proDto.contextWindow, 1000000);
	assert.equal(flashDto.cost, null);
	assert.equal(flashDto.contextWindow, null, "unknown contextWindow must project as null, never a guessed fallback");
	assert.equal(flashDto.maxTokens, null);

	// Verify modelCatalog & pricing when providerKeyPresent reads real antigravityAvailable()
	process.env.LH_ANTIGRAVITY_BIN = FAKE_ACP;
	try {
		installAntigravityProviderSource();
		assert.equal(providerKeyPresent(ANTIGRAVITY_PROVIDER), true);
		const catalog = modelCatalog();
		assert.equal(
			catalog.providers.find((p) => p.id === ANTIGRAVITY_PROVIDER)?.keyPresent,
			true,
		);
		const agyDtos = catalog.models.filter((m) => m.provider === ANTIGRAVITY_PROVIDER);
		assert.equal(agyDtos.length, 3);
		const limits = catalogContextLimits();
		assert.equal(limits.get(`${ANTIGRAVITY_PROVIDER}:gemini-3.1-pro`), 1000000);
		assert.equal(limits.has(`${ANTIGRAVITY_PROVIDER}:gemini-3-flash`), false);

		// Pricing checks: unpriced / CLI billing
		const step = { inputTokens: 1000, outputTokens: 100, reasoningTokens: undefined, cacheReadTokens: 0, cacheWriteTokens: 0 };
		const agyModelId = `${ANTIGRAVITY_PROVIDER}:gemini-3.1-pro`;
		assert.equal(callCost(step, agyModelId), null);
		const turn = { id: "t1", messageId: "m1", at: "2026-11-15T00:00:00Z", model: agyModelId, steps: [step] };
		const pricing = sessionCost({ turns: [turn] });
		assert.equal(pricing.unpriced, 1);
		assert.equal(jobCost({ usage: accumulateJobUsage(undefined, agyModelId, step) }), null);

		const menuHtml = renderToStaticMarkup(
			<ModelMenuList models={[proDto, flashDto]} effectiveId={undefined} onPick={() => {}} />,
		);
		assert.equal((menuHtml.match(/>CLI billing<\/span>/g) ?? []).length, 2);
		assert.match(menuHtml, /Antigravity account; LearnHarness does not estimate it/);
		assert.match(menuHtml, />—<\/span>/);

		const statsHtml = renderToStaticMarkup(<StatsBar turns={[turn]} pricing={pricing} />);
		assert(!statsHtml.includes("$0"));
		assert.match(statsHtml, /data-testid="stats-cost">CLI<\/span>/);
	} finally {
		delete process.env.LH_ANTIGRAVITY_BIN;
		writeSettings({ version: 1 });
	}
});

test("POST /api/antigravity/models enforces guards, refreshes models, and sign-in/logout manage models.json", async () => {
	const modelsPath = antigravityModelsCachePath({ dataDir: testData });
	fs.rmSync(modelsPath, { force: true });

	const installer = createAntigravityInstallerManager({
		resolveRuntime: async () => ({
			runtime: fakeRuntime(),
			managedInstalled: true,
			updateRequiredVersion: null,
			error: null,
		}),
	});
	const models = createAntigravityModelsManager({
		discover: (rt, opts) =>
			discoverAntigravityModels(rt, {
				...opts,
				authFile: testAuthFile,
				dataDir: testData,
			}),
		readCache: () => readAntigravityModelsCache({ dataDir: testData }),
		onUpdated: () => piModels(),
	});
	const auth = createAntigravityAuthManager({
		authFile: testAuthFile,
		dataDir: testData,
		onSignedIn: async (rt) => {
			await models.refresh(rt);
		},
	});
	const deps = {
		enabled: () => true,
		installer,
		auth,
		models,
		resolveRuntime: async () => ({
			runtime: fakeRuntime(),
			managedInstalled: true,
			updateRequiredVersion: null,
			error: null,
		}),
	};

	const modelsReq = (method = "POST", headers: Record<string, string> = {}) =>
		new Request("http://localhost:3000/api/antigravity/models", {
			method,
			headers: { "x-learnharness-antigravity": "1", ...headers },
		});

	// Guards: 405, 403 CSRF, 403 disabled, 409 signed out
	assert.equal((await antigravityModelsResponse(modelsReq("GET"), deps)).status, 405);
	assert.equal(
		(await antigravityModelsResponse(modelsReq("POST", { "x-learnharness-antigravity": "" }), deps)).status,
		403,
	);
	assert.equal((await antigravityModelsResponse(modelsReq("POST"), { ...deps, enabled: () => false })).status, 403);
	const profileDir = ensureAntigravityProfile({ authFile: testAuthFile });
	fs.rmSync(antigravityTokenFilePath(profileDir), { force: true });
	fs.rmSync(antigravityCliTokenFilePath(profileDir), { force: true });
	assert.equal((await antigravityModelsResponse(modelsReq("POST"), deps)).status, 409);

	// Complete Google sign-in via uniform acp --login code entry -> onSignedIn automatically populates models.json
	const state = await auth.startAuth(fakeRuntime());
	assert.equal(state.phase, "waiting");
	assert.ok(state.attemptId);
	await auth.submitCode("auth-code-models", state.attemptId);
	await auth.waitForIdle();
	assert.equal(auth.getState().phase, "succeeded");
	assert.equal(fs.existsSync(modelsPath), true);
	assert.equal(models.getStatus().count, 3);

	// Manual Refresh models returns 200 and updated models count
	const refreshRes = await antigravityModelsResponse(modelsReq("POST"), deps);
	assert.equal(refreshRes.status, 200);
	const refreshBody = (await refreshRes.json()) as { models?: { count: number; discovering: boolean; error: string | null } };
	assert.equal(refreshBody.models?.count, 3);
	assert.equal(refreshBody.models?.discovering, false);
	assert.equal(refreshBody.models?.error, null);

	// Logout clears token + models.json
	await auth.logout(fakeRuntime());
	assert.equal(fs.existsSync(modelsPath), false);
	assert.equal(models.getStatus().count, 0);
});

test("discoverAntigravityModels works with agy 1.5.13 using --gemini-dir/--app-data-dir isolation", async () => {
	const profileDir = ensureAntigravityProfile({ authFile: testAuthFile });
	fs.rmSync(antigravityTokenFilePath(profileDir), { force: true });
	const cache = await discoverAntigravityModels(
		fakeRuntime({ source: "cli", args: ["acp"], version: "1.5.13" }),
		{
			authFile: testAuthFile,
			dataDir: testData,
			env: {
				...process.env,
				FAKE_ACP_MODE: "cli-1510",
				FAKE_ACP_RECORD_EVENTS: "1",
			},
		},
	);
	assert.equal(cache.models.length, 3);
	const recordedArgv = JSON.parse(
		fs.readFileSync(path.join(profileDir, "antigravity-acp", "last-argv.json"), "utf8"),
	) as { argv: string[] };
	assert.deepEqual(recordedArgv.argv, ["acp", "--gemini-dir", profileDir, "--app-data-dir", "antigravity-acp"]);
});

test("discoverAntigravityModels disambiguates duplicate names, supports models.availableModels fallback, matches category='thinking', cleans session files, and classifies RPC errors", async () => {
	const profileDir = ensureAntigravityProfile({ authFile: testAuthFile });
	fs.writeFileSync(antigravityCliTokenFilePath(profileDir), JSON.stringify({ access_token: "tok" }), { mode: 0o600 });

	// 1. Duplicate display names + category="thinking" + disposable session file cleanup
	const dupModels = JSON.stringify([
		{ value: "gemini-pro-a", name: "Gemini Pro", thoughtValues: ["low", "high"] },
		{ value: "gemini-pro-b", name: "Gemini Pro", thoughtValues: ["medium"] },
	]);
	const dupCache = await discoverAntigravityModels(fakeRuntime(), {
		authFile: testAuthFile,
		dataDir: testData,
		env: {
			...process.env,
			FAKE_ACP_MODELS_JSON: dupModels,
			FAKE_ACP_THOUGHT_CATEGORY: "thinking",
			FAKE_ACP_CREATE_SESSION_FILES: "1",
		},
	});
	assert.deepEqual(
		dupCache.models.map((m) => ({ id: m.id, name: m.name, levels: m.supportedThinkingLevels })),
		[
			{ id: "gemini-pro-a", name: "Gemini Pro", levels: ["low", "high"] },
			{ id: "gemini-pro-b", name: "Gemini Pro (gemini-pro-b)", levels: ["medium"] },
		],
	);
	const convDir = path.join(profileDir, "antigravity-acp", "conversations");
	assert.deepEqual(fs.existsSync(convDir) ? fs.readdirSync(convDir) : [], []);

	// 2. Fallback to sessionResult.models.availableModels when configOptions omits model option
	const fallbackCache = await discoverAntigravityModels(fakeRuntime(), {
		authFile: testAuthFile,
		dataDir: testData,
		env: {
			...process.env,
			FAKE_ACP_MODELS_FALLBACK_ONLY: "1",
			FAKE_ACP_MODELS_JSON: JSON.stringify([
				{ value: "claude-sonnet", name: "Claude Sonnet", _meta: { contextWindow: 200000 }, thoughtValues: ["low"] },
			]),
		},
	});
	assert.equal(fallbackCache.models.length, 1);
	assert.equal(fallbackCache.models[0]?.id, "claude-sonnet");
	assert.equal(fallbackCache.models[0]?.contextWindow, 200000);

	// 3. Classified RPC errors (-32000 & SUBSCRIPTION_REQUIRED)
	await assert.rejects(
		discoverAntigravityModels(fakeRuntime(), {
			authFile: testAuthFile,
			dataDir: testData,
			env: { ...process.env, FAKE_ACP_SESSION_NEW_ERROR_CODE: "-32000", FAKE_ACP_SESSION_NEW_ERROR_MSG: "Authentication required" },
		}),
		/sign-in is required or expired/i,
	);
	await assert.rejects(
		discoverAntigravityModels(fakeRuntime(), {
			authFile: testAuthFile,
			dataDir: testData,
			env: { ...process.env, FAKE_ACP_SESSION_NEW_ERROR_CODE: "-32603", FAKE_ACP_SESSION_NEW_ERROR_MSG: "SUBSCRIPTION_REQUIRED" },
		}),
		/eligible Antigravity subscription/i,
	);
});

test("readAntigravityModelsCache rejects legacy v1 caches so stale 1.4.5 contextWindow entries are never published", () => {
	const profileDir = ensureAntigravityProfile({ authFile: testAuthFile });
	fs.writeFileSync(antigravityCliTokenFilePath(profileDir), JSON.stringify({ access_token: "tok" }), { mode: 0o600 });
	writeSettings({ version: 1, antigravity: { enabled: true } });

	const cachePath = antigravityModelsCachePath({ dataDir: testData });
	fs.mkdirSync(path.dirname(cachePath), { recursive: true });
	fs.writeFileSync(
		cachePath,
		JSON.stringify({
			version: 1,
			updatedAt: "2026-11-18T00:00:00Z",
			models: [
				{
					id: "gemini-3.1-pro",
					name: "Gemini 3.1 Pro",
					reasoning: true,
					supportedThinkingLevels: ["low", "high"],
					thinkingLevelMap: { off: null, minimal: null, low: "low", medium: null, high: "high", xhigh: null, max: null },
					input: ["text", "image"],
					contextWindow: 1_048_576,
					contextWindowSource: "usage_update",
					maxTokens: null,
				},
			],
		}),
	);

	try {
		assert.equal(readAntigravityModelsCache({ dataDir: testData }), null);
		assert.equal(hasCachedAntigravityModels({ dataDir: testData }), false);
		installAntigravityProviderSource({
			resolveRuntimeSync: () => fakeRuntime(),
		});
		assert.equal(antigravityAvailable({ resolveRuntimeSync: () => fakeRuntime() }), false);
		assert.deepEqual(piModels().getModels(ANTIGRAVITY_PROVIDER), []);
	} finally {
		writeSettings({ version: 1 });
	}
});

test("discoverAntigravityModels prevents duplicate display names even when an existing name collides with a disambiguated label", async () => {
	const profileDir = ensureAntigravityProfile({ authFile: testAuthFile });
	fs.writeFileSync(antigravityCliTokenFilePath(profileDir), JSON.stringify({ access_token: "tok" }), { mode: 0o600 });

	// Order 1: a ("Model"), b ("Model"), c ("Model (b)") -> must never produce two "Model (b)" labels
	const order1 = await discoverAntigravityModels(fakeRuntime(), {
		authFile: testAuthFile,
		dataDir: testData,
		env: {
			...process.env,
			FAKE_ACP_MODELS_JSON: JSON.stringify([
				{ value: "a", name: "Model", thoughtValues: [] },
				{ value: "b", name: "Model", thoughtValues: [] },
				{ value: "c", name: "Model (b)", thoughtValues: [] },
			]),
		},
	});
	const names1 = order1.models.map((m) => m.name);
	assert.equal(new Set(names1).size, names1.length, `expected unique display names, got: ${JSON.stringify(names1)}`);
	assert.deepEqual(names1, ["Model", "Model (b)", "Model (b) (c)"]);

	// Order 2: c ("Model (b)"), a ("Model"), b ("Model") -> b's fallback "Model (b)" collides with c, must still disambiguate cleanly
	const order2 = await discoverAntigravityModels(fakeRuntime(), {
		authFile: testAuthFile,
		dataDir: testData,
		env: {
			...process.env,
			FAKE_ACP_MODELS_JSON: JSON.stringify([
				{ value: "c", name: "Model (b)", thoughtValues: [] },
				{ value: "a", name: "Model", thoughtValues: [] },
				{ value: "b", name: "Model", thoughtValues: [] },
			]),
		},
	});
	const names2 = order2.models.map((m) => m.name);
	assert.equal(new Set(names2).size, names2.length, `expected unique display names, got: ${JSON.stringify(names2)}`);
	assert.deepEqual(names2, ["Model (b)", "Model", "Model (b #2)"]);
});

test("discoverAntigravityModels retains child registration, session ownership, session files, and runDir when child survives close timeout, then cleans up on late exit or shutdownAntigravityProcessesSync", async () => {
	const localRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-models-delayed-"));
	const localAuthFile = path.join(localRoot, "auth.json");
	const localDataDir = path.join(localRoot, "data");
	const profileDir = ensureAntigravityProfile({ authFile: localAuthFile });
	fs.writeFileSync(antigravityCliTokenFilePath(profileDir), JSON.stringify({ access_token: "tok" }), { mode: 0o600 });
	const acpDir = path.join(profileDir, "antigravity-acp");

	const makeSurvivingSpawner = () => {
		const state: {
			child: ChildProcess | null;
			runDir: string;
			realKill: ChildProcess["kill"] | null;
			killSignals: Array<NodeJS.Signals | number | undefined>;
		} = { child: null, runDir: "", realKill: null, killSignals: [] };
		const spawnProcess = ((cmd: string, args: readonly string[], options: Parameters<typeof spawn>[2]) => {
			const child = spawn(cmd, args, options);
			state.child = child;
			state.runDir = path.dirname(String(options?.cwd ?? ""));
			const realKill = child.kill.bind(child);
			state.realKill = realKill;
			let ignoredFirstSigkill = false;
			child.kill = ((signal?: NodeJS.Signals | number) => {
				state.killSignals.push(signal);
				if (signal === "SIGKILL" && !ignoredFirstSigkill) {
					ignoredFirstSigkill = true;
					return true;
				}
				return realKill(signal);
			}) as ChildProcess["kill"];
			return child;
		}) as typeof spawn;
		return { state, spawnProcess };
	};

	try {
		// Scenario 1: surviving child exits late on its own -> post-exit callback cleans up files, ownership, and registration.
		{
			const { state, spawnProcess } = makeSurvivingSpawner();
			const sessionId = "disc-surviving-late-exit";
			const cache = await discoverAntigravityModels(fakeRuntime(), {
				authFile: localAuthFile,
				dataDir: localDataDir,
				eofGraceMs: 30,
				stdoutDrainMs: 30,
				spawnProcess,
				env: {
					...process.env,
					LH_AUTH_FILE: localAuthFile,
					FAKE_ACP_IGNORE_EOF: "1",
					FAKE_ACP_CREATE_SESSION_FILES: "1",
					FAKE_ACP_SESSION_ID: sessionId,
				},
			});
			assert.ok(cache.models.length > 0);
			assert.ok(state.child);
			assert.ok(state.realKill);
			assert.equal(state.killSignals.filter((s) => s === "SIGKILL").length, 1);
			assert.equal(state.child.exitCode, null, "child should still be alive after ignored first SIGKILL");
			assert.equal(getActiveAntigravityProcessCount(), 1, "surviving discovery child must stay registered");
			assert.equal(
				getAntigravityProfileSessionSnapshot(profileDir).ownedSessionIds.has(sessionId),
				true,
				"session ownership must remain registered while discovery child is alive",
			);
			assert.equal(
				fs.existsSync(path.join(antigravityActiveSessionsDirPath(profileDir), `${sessionId}.json`)),
				true,
				"cross-process active session marker must remain while discovery child is alive",
			);
			assert.equal(fs.existsSync(path.join(acpDir, "conversations", `${sessionId}.db`)), true);
			assert.equal(fs.existsSync(path.join(acpDir, "brain", sessionId)), true);
			assert.equal(fs.existsSync(path.join(acpDir, "annotations", `${sessionId}.pbtxt`)), true);
			assert.equal(fs.existsSync(state.runDir), true);

			// Now actually terminate the child -> delayed exit/close must clean everything up.
			state.realKill("SIGKILL");
			await once(state.child, "close");
			const deadline = Date.now() + 2_000;
			while (getActiveAntigravityProcessCount() > 0 && Date.now() < deadline) {
				await sleep(15);
			}
			assert.equal(getActiveAntigravityProcessCount(), 0);
			assert.equal(getAntigravityProfileSessionSnapshot(profileDir).ownedSessionIds.has(sessionId), false);
			assert.equal(fs.existsSync(path.join(antigravityActiveSessionsDirPath(profileDir), `${sessionId}.json`)), false);
			assert.equal(fs.existsSync(path.join(acpDir, "conversations", `${sessionId}.db`)), false);
			assert.equal(fs.existsSync(path.join(acpDir, "brain", sessionId)), false);
			assert.equal(fs.existsSync(path.join(acpDir, "annotations", `${sessionId}.pbtxt`)), false);
			assert.equal(fs.existsSync(state.runDir), false);
		}

		// Scenario 2: surviving discovery child is killed via shutdownAntigravityProcessesSync().
		{
			const { state, spawnProcess } = makeSurvivingSpawner();
			const sessionId = "disc-surviving-sync-kill";
			const cache = await discoverAntigravityModels(fakeRuntime(), {
				authFile: localAuthFile,
				dataDir: localDataDir,
				eofGraceMs: 30,
				stdoutDrainMs: 30,
				spawnProcess,
				env: {
					...process.env,
					LH_AUTH_FILE: localAuthFile,
					FAKE_ACP_IGNORE_EOF: "1",
					FAKE_ACP_CREATE_SESSION_FILES: "1",
					FAKE_ACP_SESSION_ID: sessionId,
				},
			});
			assert.ok(cache.models.length > 0);
			assert.ok(state.child);
			assert.equal(getActiveAntigravityProcessCount(), 1);
			assert.equal(fs.existsSync(path.join(acpDir, "conversations", `${sessionId}.db`)), true);
			assert.equal(fs.existsSync(state.runDir), true);

			shutdownAntigravityProcessesSync();
			assert.equal(state.killSignals.filter((s) => s === "SIGKILL").length, 2);
			assert.equal(getActiveAntigravityProcessCount(), 0);
			assert.equal(getAntigravityProfileSessionSnapshot(profileDir).ownedSessionIds.has(sessionId), false);
			assert.equal(fs.existsSync(path.join(antigravityActiveSessionsDirPath(profileDir), `${sessionId}.json`)), false);
			assert.equal(fs.existsSync(path.join(acpDir, "conversations", `${sessionId}.db`)), false);
			assert.equal(fs.existsSync(path.join(acpDir, "brain", sessionId)), false);
			assert.equal(fs.existsSync(path.join(acpDir, "annotations", `${sessionId}.pbtxt`)), false);
			assert.equal(fs.existsSync(state.runDir), false);
			if (state.child.exitCode === null && state.child.signalCode === null) {
				await once(state.child, "close");
			}
			assert.equal(state.child.signalCode, "SIGKILL");
		}
	} finally {
		shutdownAntigravityProcessesSync();
		fs.rmSync(localRoot, { recursive: true, force: true });
	}
});
