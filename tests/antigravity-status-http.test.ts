import assert from "node:assert/strict";
import { test } from "node:test";
import { createAntigravityInstallerManager } from "../src/agent/antigravity/installation.ts";
import type { AntigravityStatus } from "../src/core/contracts/antigravity.ts";
import {
	antigravityInstallResponse as rawInstallRespond,
	antigravityStatusResponse as rawStatusRespond,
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

test("GET /api/antigravity passes forceRefresh on ?refresh=1 query or refresh header", async () => {
	const seen: Array<boolean | undefined> = [];
	const inspect = async (forceRefresh?: boolean) => {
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
	assert.deepEqual(seen, [false, true, true]);
});
