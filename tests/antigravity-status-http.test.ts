import assert from "node:assert/strict";
import { AntigravityProfileBusyError } from "../src/agent/antigravity/process-gate.ts";
import { test } from "node:test";
import { createAntigravityInstallerManager } from "../src/agent/antigravity/installation.ts";
import type { AntigravityStatus } from "../src/core/contracts/antigravity.ts";
import {
	antigravityAuthResponse as rawAuthRespond,
	antigravityInstallResponse as rawInstallRespond,
	antigravityModelsResponse as rawModelsRespond,
	antigravityStatus,
	antigravityStatusResponse as rawStatusRespond,
	invalidateAntigravityAccountCache,
	type AntigravityAuthManager,
	type AntigravityModelsManager,
} from "../src/server/antigravity.ts";

const antigravityStatusResponse: typeof rawStatusRespond = (request, inspect) =>
	rawStatusRespond(request, inspect, () => true);

function statusReq(headers: Record<string, string> = {}, method = "GET") {
	return new Request("http://localhost:3000/api/antigravity", {
		method,
		headers: { "x-learnharness-antigravity": "1", ...headers },
	});
}

function installReq(method: "POST" | "DELETE" | "GET" = "POST", headers: Record<string, string> = {}) {
	return new Request("http://localhost:3000/api/antigravity/install", {
		method,
		headers: { "x-learnharness-antigravity": "1", ...headers },
	});
}

const sampleStatus: AntigravityStatus = {
	enabled: true,
	binaryPath: null,
	state: "not-installed",
	source: null,
	version: null,
	minimumCliVersion: "1.5.0",
	managedInstalled: false,
	busy: false,
	install: { phase: "idle" },
	auth: { signedIn: false, phase: "idle", attemptId: null, authUrl: null, error: null },
	error: null,
};

for (const headers of [
	{ origin: "https://attacker.invalid" },
	{ "sec-fetch-site": "cross-site" },
	{ origin: "http://localhost:3000", "sec-fetch-site": "cross-site" },
	{ origin: "null" },
	{ "x-learnharness-antigravity": "" },
] as Record<string, string>[]) {
	test(`unsafe status request ${JSON.stringify(headers)} is rejected with 403 without probing`, async () => {
		let probes = 0;
		const response = await antigravityStatusResponse(statusReq(headers), async () => {
			probes++;
			return sampleStatus;
		});
		assert.equal(response.status, 403);
		assert.equal(probes, 0);
		assert.equal(response.headers.get("access-control-allow-origin"), null);
	});

	test(`unsafe install/remove request ${JSON.stringify(headers)} is rejected with 403`, async () => {
		let started = 0;
		const installer = createAntigravityInstallerManager({
			resolveRuntime: async () => ({ runtime: null, managedInstalled: false, updateRequiredVersion: null, error: null }),
			installOfficial: async () => {
				started++;
			},
		});
		const res = await rawInstallRespond(installReq("POST", headers), {
			enabled: () => true,
			installer,
		});
		assert.equal(res.status, 403);
		assert.equal(started, 0);
	});
}

test("GET without x-learnharness-antigravity custom header is rejected with 403", async () => {
	const response = await antigravityStatusResponse(new Request("http://localhost:3000/api/antigravity"), async () =>
		assert.fail("must not probe"),
	);
	assert.equal(response.status, 403);
});

test("forged x-forwarded-host cannot authorize a foreign Origin header", async () => {
	const response = await antigravityStatusResponse(
		statusReq({
			origin: "https://attacker.invalid",
			"x-forwarded-host": "attacker.invalid",
			"x-forwarded-proto": "https",
		}),
		async () => assert.fail("must not probe"),
	);
	assert.equal(response.status, 403);
});

test("unsupported HTTP methods return 405", async () => {
	const s = await antigravityStatusResponse(statusReq({}, "POST"), async () => assert.fail("must not probe"));
	assert.equal(s.status, 405);

	const i = await rawInstallRespond(installReq("GET"), { enabled: () => true });
	assert.equal(i.status, 405);
});

for (const headers of [
	{},
	{ origin: "http://localhost:3000", "sec-fetch-site": "same-origin" },
] as Record<string, string>[]) {
	test(`same-origin status request ${JSON.stringify(headers)} returns status with no-store`, async () => {
		let probes = 0;
		const response = await antigravityStatusResponse(statusReq(headers), async () => {
			probes++;
			return sampleStatus;
		});
		assert.equal(response.status, 200);
		assert.equal(probes, 1);
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.deepEqual(await response.json(), sampleStatus);
	});
}

test("POST /install installs the official CLI and DELETE removes only the legacy runtime", async () => {
	let finishInstall!: () => void;
	let installed = false;
	let managedInstalled = true;
	let removedCalls = 0;

	const installer = createAntigravityInstallerManager({
		resolveRuntime: async () =>
			installed
				? {
						runtime: {
							source: "cli",
							kind: "cli",
							executablePath: "/home/user/.local/bin/agy",
							args: ["acp"],
							version: "1.5.20",
						},
						managedInstalled,
						updateRequiredVersion: null,
						error: null,
					}
				: {
						runtime: null,
						managedInstalled,
						updateRequiredVersion: null,
						error: null,
					},
		installOfficial: async (onProgress) => {
			onProgress({ phase: "downloading" });
			await new Promise<void>((resolve) => {
				finishInstall = () => {
					installed = true;
					resolve();
				};
			});
		},
		removeManaged: () => {
			removedCalls++;
			const wasInstalled = managedInstalled;
			managedInstalled = false;
			return { removed: wasInstalled };
		},
	});

	const postRes = await rawInstallRespond(installReq("POST"), {
		enabled: () => true,
		binaryPath: () => undefined,
		installer,
	});
	assert.equal(postRes.status, 202);
	const postBody = (await postRes.json()) as AntigravityStatus;
	assert.equal(postBody.busy, true);
	assert.equal(postBody.install.phase, "downloading");

	const conflictRes = await rawInstallRespond(installReq("DELETE"), {
		enabled: () => true,
		binaryPath: () => undefined,
		installer,
	});
	assert.equal(conflictRes.status, 409);
	assert.equal(removedCalls, 0);

	finishInstall();
	await installer.waitForIdle();
	const ready = await installer.getStatus({ enabled: true });
	assert.equal(ready.source, "cli");
	assert.equal(ready.install.phase, "installed");
	assert.equal(ready.managedInstalled, true);

	const deleteRes = await rawInstallRespond(installReq("DELETE"), {
		enabled: () => true,
		binaryPath: () => undefined,
		installer,
	});
	assert.equal(deleteRes.status, 200);
	const deleteBody = (await deleteRes.json()) as AntigravityStatus & { removed: boolean };
	assert.equal(deleteBody.removed, true);
	assert.equal(deleteBody.managedInstalled, false);
	assert.equal(deleteBody.source, "cli");
	assert.equal(removedCalls, 1);
});

test("POST /install during an active installation stays idempotent 202 and DELETE returns installation conflict 409", async () => {
	let releaseInstall!: () => void;
	const installer = createAntigravityInstallerManager({
		resolveRuntime: async () => ({
			runtime: null,
			managedInstalled: false,
			updateRequiredVersion: null,
			error: null,
		}),
		installOfficial: async (onProgress) => {
			onProgress({ phase: "downloading" });
			await new Promise<void>((resolve) => {
				releaseInstall = resolve;
			});
		},
	});
	const first = await rawInstallRespond(installReq("POST"), {
		enabled: () => true,
		binaryPath: () => undefined,
		installer,
	});
	assert.equal(first.status, 202);

	const duplicate = await rawInstallRespond(installReq("POST"), {
		enabled: () => true,
		binaryPath: () => undefined,
		installer,
	});
	assert.equal(duplicate.status, 202);

	const delConflict = await rawInstallRespond(installReq("DELETE"), {
		enabled: () => true,
		binaryPath: () => undefined,
		installer,
	});
	assert.equal(delConflict.status, 409);
	assert.match((await delConflict.json() as { error: string }).error, /Installation is currently in progress/);

	releaseInstall();
	await installer.waitForIdle();
});

test("GET /api/antigravity passes forceRefresh on ?refresh=1 query or refresh header, and stale on refresh: stale", async () => {
	const seen: Array<boolean | "stale" | undefined> = [];
	const inspect = async (forceRefresh?: boolean | "stale") => {
		seen.push(forceRefresh);
		return sampleStatus;
	};
	const normal = await antigravityStatusResponse(statusReq(), inspect);
	assert.equal(normal.status, 200);
	const byQuery = await antigravityStatusResponse(
		new Request("http://localhost:3000/api/antigravity?refresh=1", {
			headers: { "x-learnharness-antigravity": "1" },
		}),
		inspect,
	);
	assert.equal(byQuery.status, 200);
	const byHeader = await antigravityStatusResponse(
		statusReq({ "x-learnharness-antigravity-refresh": "1" }),
		inspect,
	);
	assert.equal(byHeader.status, 200);
	const stale = await antigravityStatusResponse(statusReq({ "x-learnharness-antigravity-refresh": "stale" }), inspect);
	assert.equal(stale.status, 200);
	assert.deepEqual(seen, [false, true, true, "stale"]);
});

test("antigravityStatus avoids cold CLI probes, caches manual refreshes for 15 minutes, and expires without auto-probing", async () => {
	invalidateAntigravityAccountCache();
	try {
		let nowMs = 1_000_000;
		let emailCalls = 0;
		let usageCalls = 0;
		let runtime = {
			source: "cli" as const,
			kind: "cli" as const,
			executablePath: "/usr/local/bin/agy",
			args: ["acp"],
			version: "1.5.28",
		};
		const installer = createAntigravityInstallerManager({
			resolveRuntime: async () => ({
				runtime,
				managedInstalled: false,
				updateRequiredVersion: null,
				error: null,
			}),
		});
		const auth = {
			getState: () => ({
				signedIn: true,
				phase: "idle" as const,
				attemptId: "att-1",
				authUrl: null,
				error: null,
			}),
			isSigningOut: () => false,
		} as unknown as AntigravityAuthManager;
		const models = {
			getStatus: () => ({ count: 3, updatedAt: "2026-12-10T10:00:00Z", discovering: false, error: null }),
		} as unknown as AntigravityModelsManager;
		const sampleUsage = [
			{
				name: "Gemini",
				models: [],
				buckets: [{ id: "g-5h", name: "5 hours", window: "5h", remainingFraction: 0.9, resetAt: null }],
			},
		];
		const sharedOpts = {
			enabled: () => true,
			binaryPath: () => undefined,
			disableTelemetry: () => true,
			profileDir: "/tmp/lh-test-agy-profile",
			resolveRuntimeSync: () => runtime,
			readAccountEmail: async () => {
				emailCalls++;
				return "learner@example.com";
			},
			readUsage: async () => {
				usageCalls++;
				return sampleUsage;
			},
			now: () => nowMs,
		};

		// Chat-ready ACP and account metadata have deliberately different minimums.
		for (const version of ["1.5.0", "1.5.22", "1.5.27"]) {
			runtime = { ...runtime, version };
			for (const forceRefresh of [false, true, "stale"] as const) {
				const older = await antigravityStatus(installer, auth, models, { ...sharedOpts, forceRefresh });
				assert.equal(older.state, "ready");
				assert.equal(older.usageUnavailableReason, "cli-version");
				assert.equal(older.auth.accountEmail, null);
				assert.equal(older.usage, null);
			}
		}
		assert.equal(emailCalls, 0, "older CLI must never call the unsupported login status command");
		assert.equal(usageCalls, 0, "account usage cannot run without verified account status");
		runtime = { ...runtime, version: "1.5.28" };
		const cold = await antigravityStatus(installer, auth, models, { ...sharedOpts, forceRefresh: false });
		assert.equal(cold.usageUnavailableReason, undefined);
		assert.equal(emailCalls, 0);
		assert.equal(usageCalls, 0);
		assert.equal(cold.auth.accountEmail, null);
		assert.equal(cold.usage, null);

		const manual = await antigravityStatus(installer, auth, models, { ...sharedOpts, forceRefresh: true });
		assert.equal(emailCalls, 1);
		assert.equal(usageCalls, 1);
		assert.equal(manual.auth.accountEmail, "learner@example.com");
		assert.deepEqual(manual.usage, sampleUsage);

		const duringTurn = await antigravityStatus(installer, auth, models, {
			...sharedOpts, forceRefresh: true,
			readAccountEmail: async () => { throw new AntigravityProfileBusyError(); },
		});
		assert.equal(duringTurn.auth.accountEmail, "learner@example.com", "busy probes do not invalidate cached account status");
		assert.deepEqual(duringTurn.usage, sampleUsage);

		nowMs += 14 * 60_000;
		const warm = await antigravityStatus(installer, auth, models, { ...sharedOpts, forceRefresh: false });
		assert.equal(emailCalls, 1);
		assert.equal(usageCalls, 1);
		assert.equal(warm.auth.accountEmail, "learner@example.com");
		assert.deepEqual(warm.usage, sampleUsage);

		nowMs += 60_001;
		const expired = await antigravityStatus(installer, auth, models, { ...sharedOpts, forceRefresh: false });
		assert.equal(emailCalls, 1);
		assert.equal(usageCalls, 1);
		assert.equal(expired.auth.accountEmail, null);
		assert.equal(expired.usage, null);

		await antigravityStatus(installer, auth, models, { ...sharedOpts, forceRefresh: true });
		assert.equal(emailCalls, 2);
		assert.equal(usageCalls, 2);
		invalidateAntigravityAccountCache();
		const invalidated = await antigravityStatus(installer, auth, models, { ...sharedOpts, forceRefresh: false });
		assert.equal(emailCalls, 2);
		assert.equal(usageCalls, 2);
		assert.equal(invalidated.auth.accountEmail, null);
		assert.equal(invalidated.usage, null);

		// Session stats ask with "stale": the CLI re-reads only a missing or 5-minute-old cache.
		const coldStale = await antigravityStatus(installer, auth, models, { ...sharedOpts, forceRefresh: "stale" });
		assert.equal(usageCalls, 3, "a missing cache is read");
		assert.deepEqual(coldStale.usage, sampleUsage);
		nowMs += 4 * 60_000;
		const fresh = await antigravityStatus(installer, auth, models, { ...sharedOpts, forceRefresh: "stale" });
		assert.equal(usageCalls, 3, "a cache under 5 minutes is served as is");
		assert.deepEqual(fresh.usage, sampleUsage);
		nowMs += 60_000;
		await antigravityStatus(installer, auth, models, { ...sharedOpts, forceRefresh: "stale" });
		assert.equal(usageCalls, 4, "a 5-minute-old cache is re-read");
	} finally {
		invalidateAntigravityAccountCache();
	}
});

test("POST /api/antigravity/auth and /models omit uncached account fields cleanly when cache is empty", async () => {
	invalidateAntigravityAccountCache();
	const installer = createAntigravityInstallerManager({
		resolveRuntime: async () => ({
			runtime: null,
			managedInstalled: false,
			updateRequiredVersion: null,
			error: null,
		}),
	});
	const auth = {
		getState: () => ({
			signedIn: true,
			phase: "succeeded" as const,
			attemptId: "att-2",
			authUrl: null,
			error: null,
		}),
		isSigningOut: () => false,
		cancelAuth: async () => ({
			signedIn: true,
			phase: "succeeded" as const,
			attemptId: "att-2",
			authUrl: null,
			error: null,
		}),
	} as unknown as AntigravityAuthManager;
	const models = {
		getStatus: () => ({ count: 1, updatedAt: null, discovering: false, error: null }),
		refresh: async () => ({
			ok: true as const,
			status: { count: 1, updatedAt: null, discovering: false, error: null },
			cache: { schema: 1, updatedAt: "2026-12-10T00:00:00Z", runtime: { source: "cli", kind: "cli", executablePath: "/bin/agy", args: ["acp"], version: "1.5.27" }, models: [] },
		}),
	} as unknown as AntigravityModelsManager;

	const authRes = await rawAuthRespond(
		new Request("http://localhost:3000/api/antigravity/auth", {
			method: "POST",
			headers: { "content-type": "application/json", "x-learnharness-antigravity": "1" },
			body: JSON.stringify({ action: "cancel" }),
		}),
		{ enabled: () => true, installer, auth, models },
	);
	assert.equal(authRes.status, 200);
	const authJson = (await authRes.json()) as AntigravityStatus;
	assert.equal(authJson.auth.accountEmail, undefined);

	const modelsRes = await rawModelsRespond(
		new Request("http://localhost:3000/api/antigravity/models", {
			method: "POST",
			headers: { "x-learnharness-antigravity": "1" },
		}),
		{
			enabled: () => true,
			installer,
			auth,
			models,
			resolveRuntime: async () => ({
				runtime: { source: "cli", kind: "cli", executablePath: "/bin/agy", args: ["acp"], version: "1.5.27" },
				managedInstalled: false,
				updateRequiredVersion: null,
				error: null,
			}),
		},
	);
	assert.equal(modelsRes.status, 200);
	const modelsJson = (await modelsRes.json()) as AntigravityStatus;
	assert.equal(modelsJson.usage, undefined);
});

test("DELETE /api/antigravity/install checks update busy before removing managed runtime", async () => {
	let removedCalls = 0;
	const installer = createAntigravityInstallerManager({
		resolveRuntime: async () => ({
			runtime: null,
			managedInstalled: true,
			updateRequiredVersion: null,
			error: null,
		}),
		removeManaged: () => {
			removedCalls++;
			return { removed: true };
		},
	});

	const res = await rawInstallRespond(installReq("DELETE"), {
		enabled: () => true,
		binaryPath: () => undefined,
		installer,
		updates: () => ({
			getStatus: () => ({
				busy: true,
				eligible: true,
				lastAttemptAt: null,
				lastSuccessAt: null,
				error: null,
			}),
		}),
	});
	assert.equal(res.status, 409);
	assert.match((await res.json() as { error: string }).error, /update is in progress/i);
	assert.equal(removedCalls, 0);
});

test("DELETE /api/antigravity/install preserves account cache when active CLI runtime stays unchanged and clears it when active managed runtime is removed", async () => {
	invalidateAntigravityAccountCache();
	try {
		const cliRuntime = {
			source: "cli" as const,
			kind: "cli" as const,
			executablePath: "/usr/local/bin/agy",
			args: ["acp"],
			version: "1.5.28",
		};
		const managedRuntime = {
			source: "managed" as const,
			kind: "acp-server" as const,
			executablePath: "/tmp/managed/agy_acp_server",
			args: [],
			version: "1.4.5",
		};
		const sampleUsage = [
			{
				name: "Gemini",
				models: [],
				buckets: [{ id: "g-5h", name: "5 hours", window: "5h", remainingFraction: 0.85, resetAt: null }],
			},
		];
		const auth = {
			getState: () => ({
				signedIn: true,
				phase: "idle" as const,
				attemptId: "att-del",
				authUrl: null,
				error: null,
			}),
			isSigningOut: () => false,
		} as unknown as AntigravityAuthManager;
		const models = {
			getStatus: () => ({ count: 2, updatedAt: "2026-12-10T10:00:00Z", discovering: false, error: null }),
		} as unknown as AntigravityModelsManager;
		const idleUpdates = () => ({
			getStatus: () => ({
				busy: false,
				eligible: false,
				lastAttemptAt: null,
				lastSuccessAt: null,
				error: null,
			}),
		});

		let activeRuntime: typeof cliRuntime | typeof managedRuntime | null = cliRuntime;
		let managedInstalled = true;
		const installer = createAntigravityInstallerManager({
			resolveRuntime: async () => ({
				runtime: activeRuntime,
				managedInstalled,
				updateRequiredVersion: null,
				error: null,
			}),
			removeManaged: () => {
				const was = managedInstalled;
				managedInstalled = false;
				return { removed: was };
			},
		});

		await antigravityStatus(installer, auth, models, {
			forceRefresh: true,
			enabled: () => true,
			binaryPath: () => undefined,
			disableTelemetry: () => true,
			profileDir: "/tmp/lh-test-agy-profile",
			resolveRuntimeSync: () => activeRuntime,
			readAccountEmail: async () => "learner@example.com",
			readUsage: async () => sampleUsage,
		});

		const preserveRes = await rawInstallRespond(installReq("DELETE"), {
			enabled: () => true,
			binaryPath: () => undefined,
			installer,
			auth,
			models,
			updates: idleUpdates,
			profileDir: "/tmp/lh-test-agy-profile",
			disableTelemetry: () => true,
			resolveRuntimeSync: () => activeRuntime,
		});
		assert.equal(preserveRes.status, 200);
		const preserveBody = (await preserveRes.json()) as AntigravityStatus & { removed: boolean };
		assert.equal(preserveBody.removed, true);
		assert.equal(preserveBody.auth.accountEmail, "learner@example.com");
		assert.deepEqual(preserveBody.usage, sampleUsage);

		// Now test when the removed managed runtime WAS the active runtime -> cache must clear.
		activeRuntime = managedRuntime;
		managedInstalled = true;
		await antigravityStatus(installer, auth, models, {
			forceRefresh: true,
			enabled: () => true,
			binaryPath: () => undefined,
			disableTelemetry: () => true,
			profileDir: "/tmp/lh-test-agy-profile",
			resolveRuntimeSync: () => activeRuntime,
			readAccountEmail: async () => "learner@example.com",
			readUsage: async () => sampleUsage,
		});

		const installerActiveManaged = createAntigravityInstallerManager({
			resolveRuntime: async () => ({
				runtime: activeRuntime,
				managedInstalled,
				updateRequiredVersion: null,
				error: null,
			}),
			removeManaged: () => {
				const was = managedInstalled;
				managedInstalled = false;
				activeRuntime = null;
				return { removed: was };
			},
		});

		const clearRes = await rawInstallRespond(installReq("DELETE"), {
			enabled: () => true,
			binaryPath: () => undefined,
			installer: installerActiveManaged,
			auth,
			models,
			updates: idleUpdates,
			profileDir: "/tmp/lh-test-agy-profile",
			disableTelemetry: () => true,
			resolveRuntimeSync: () => activeRuntime,
		});
		assert.equal(clearRes.status, 200);
		const clearBody = (await clearRes.json()) as AntigravityStatus & { removed: boolean };
		assert.equal(clearBody.removed, true);
		assert.equal(clearBody.auth.accountEmail, undefined);
		assert.equal(clearBody.usage, undefined);

		// Confirm global cache was cleared even if the runtime later became available again.
		activeRuntime = managedRuntime;
		const postClearStatus = await antigravityStatus(installerActiveManaged, auth, models, {
			forceRefresh: false,
			enabled: () => true,
			binaryPath: () => undefined,
			disableTelemetry: () => true,
			profileDir: "/tmp/lh-test-agy-profile",
			resolveRuntimeSync: () => activeRuntime,
		});
		assert.equal(postClearStatus.auth.accountEmail, null);
		assert.equal(postClearStatus.usage, null);
	} finally {
		invalidateAntigravityAccountCache();
	}
});
