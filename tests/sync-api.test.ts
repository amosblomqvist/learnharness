import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sync-api-"));
const originalEnv = process.env;
const dataDir = path.join(scratch, "data");
const authFile = path.join(scratch, "auth.json");
fs.mkdirSync(dataDir, { recursive: true });

process.env = {
	...(originalEnv.NODE_TEST_CONTEXT ? { NODE_TEST_CONTEXT: originalEnv.NODE_TEST_CONTEXT } : {}),
	...(originalEnv.NODE_OPTIONS ? { NODE_OPTIONS: originalEnv.NODE_OPTIONS } : {}),
	NODE_ENV: "test",
	HOME: scratch,
	LH_DATA_DIR: dataDir,
	LH_AUTH_FILE: authFile,
	LH_IGNORE_ENV_KEYS: "1",
};

const { setRestoreBlocked } = await import("../src/core/restore-gate.ts");
const { readSyncAuth, writeSyncAuth } = await import("../src/store/auth.ts");
const { readSettings } = await import("../src/store/settings.ts");
const syncRoute = await import("../app/api/sync/route.ts");
const credentialsRoute = await import("../app/api/sync/credentials/route.ts");
const oauthStartRoute = await import("../app/api/sync/oauth/start/route.ts");
const oauthCancelRoute = await import("../app/api/sync/oauth/cancel/route.ts");
const syncNowRoute = await import("../app/api/sync/now/route.ts");
const resolveRoute = await import("../app/api/sync/resolve/route.ts");
const disconnectRoute = await import("../app/api/sync/disconnect/route.ts");
const settingsSectionRoute = await import("../app/api/settings/[section]/route.ts");
const directoryRoute = await import("../app/api/directory/route.ts");
const studyRoute = await import("../app/api/study/route.ts");
const themesRoute = await import("../app/api/themes/route.ts");

function jsonReq(url: string, method: string, body?: unknown): Request {
	return new Request(url, {
		method,
		headers: { "Content-Type": "application/json" },
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
	});
}

describe("Sync API Routes & Mutating Route Guards", () => {
	beforeEach(() => {
		setRestoreBlocked(false);
		fs.rmSync(authFile, { force: true });
		fs.rmSync(path.join(dataDir, "sync"), { recursive: true, force: true });
		fs.rmSync(path.join(dataDir, "settings.json"), { force: true });
	});

	after(() => {
		process.env = originalEnv;
		fs.rmSync(scratch, { recursive: true, force: true });
	});

	it("PUT/GET/DELETE /api/sync/credentials & /api/sync mask secrets and never expose clientSecret or tokens", async () => {
		const putRes = await credentialsRoute.PUT(
			jsonReq("http://localhost/api/sync/credentials", "PUT", {
				provider: "google-drive",
				clientId: "1234567890-abcdef.apps.googleusercontent.com",
				clientSecret: "GOCSPX-super-secret-value",
			}),
		);
		assert.equal(putRes.status, 200);
		const putBody = (await putRes.json()) as {
			ok: boolean;
			credentials: { clientId: string | null; hasClientSecret: boolean; shadowedByEnv: boolean };
		};
		assert.equal(putBody.ok, true);
		assert.equal(putBody.credentials.hasClientSecret, true);
		assert.equal(putBody.credentials.clientId, "….com");
		assert.ok(!JSON.stringify(putBody).includes("GOCSPX-super-secret-value"));

		// Seed tokens in auth.json and verify GET /api/sync never leaks them
		const existing = readSyncAuth("google-drive");
		assert.ok(existing);
		writeSyncAuth("google-drive", {
			...existing,
			tokens: { access_token: "ya29.secret", refresh_token: "1//secret-refresh" },
			accountEmail: "learner@example.com",
		});

		const getRes = await syncRoute.GET();
		assert.equal(getRes.status, 200);
		const getText = await getRes.text();
		assert.ok(!getText.includes("GOCSPX-super-secret-value"));
		assert.ok(!getText.includes("ya29.secret"));
		assert.ok(!getText.includes("1//secret-refresh"));

		const getData = JSON.parse(getText) as {
			providers: Array<{ id: string }>;
			status: { auth: { accountEmail?: string; connected: boolean } };
			credentials: { hasClientSecret: boolean };
		};
		assert.equal(getData.providers[0]?.id, "google-drive");
		assert.equal(getData.status.auth.accountEmail, "learner@example.com");
		assert.equal(getData.credentials.hasClientSecret, true);

		const delRes = await credentialsRoute.DELETE(
			new Request("http://localhost/api/sync/credentials?provider=google-drive", { method: "DELETE" }),
		);
		assert.equal(delRes.status, 200);
		assert.equal(readSyncAuth("google-drive"), undefined);
	});

	it("POST /api/sync/oauth/start & /api/sync/oauth/cancel start and cancel loopback OAuth", async () => {
		await credentialsRoute.PUT(
			jsonReq("http://localhost/api/sync/credentials", "PUT", {
				provider: "google-drive",
				clientId: "client-id-1234",
				clientSecret: "client-secret-1234",
			}),
		);
		const startRes = await oauthStartRoute.POST(
			jsonReq("http://localhost/api/sync/oauth/start", "POST", { provider: "google-drive" }),
		);
		assert.equal(startRes.status, 200);
		const startBody = (await startRes.json()) as { authorizeUrl: string; attemptId: string };
		assert.ok(startBody.authorizeUrl.startsWith("https://"));
		assert.ok(startBody.attemptId.length > 0);

		const cancelRes = await oauthCancelRoute.POST(
			jsonReq("http://localhost/api/sync/oauth/cancel", "POST", {
				provider: "google-drive",
				attemptId: startBody.attemptId,
			}),
		);
		assert.equal(cancelRes.status, 200);
	});

	it("POST /api/sync/disconnect clears tokens while preserving clientId/clientSecret", async () => {
		writeSyncAuth("google-drive", {
			clientId: "cid-1",
			clientSecret: "csec-1",
			tokens: { access_token: "tok", refresh_token: "ref" },
		});
		const res = await disconnectRoute.POST();
		assert.equal(res.status, 200);
		const saved = readSyncAuth("google-drive");
		assert.equal(saved?.clientId, "cid-1");
		assert.equal(saved?.clientSecret, "csec-1");
		assert.equal(saved?.tokens, undefined);
	});

	it("PUT /api/settings/sync validates and persists sync settings", async () => {
		const res = await settingsSectionRoute.PUT(
			jsonReq("http://localhost/api/settings/sync", "PUT", {
				enabled: true,
				provider: "google-drive",
				autoSync: false,
			}),
			{ params: Promise.resolve({ section: "sync" }) },
		);
		assert.equal(res.status, 200);
		const stored = readSettings();
		assert.deepEqual(stored?.sync, {
			enabled: true,
			provider: "google-drive",
			autoSync: false,
		});
	});

	it("returns 409 Conflict across sync and mutating REST routes while restore is blocked", async () => {
		setRestoreBlocked(true);
		try {
			const r1 = await syncNowRoute.POST(jsonReq("http://localhost/api/sync/now", "POST", {}));
			assert.equal(r1.status, 409);

			const r2 = await resolveRoute.POST(
				jsonReq("http://localhost/api/sync/resolve", "POST", { choice: "use_remote" }),
			);
			assert.equal(r2.status, 409);

			const r3 = await settingsSectionRoute.PUT(
				jsonReq("http://localhost/api/settings/sync", "PUT", { enabled: true }),
				{ params: Promise.resolve({ section: "sync" }) },
			);
			assert.equal(r3.status, 409);

			const r4 = await directoryRoute.POST(
				jsonReq("http://localhost/api/directory", "POST", {}),
			);
			assert.equal(r4.status, 409);

			const r5 = await studyRoute.GET(
				new Request("http://localhost/api/study?tz=UTC&range=week"),
			);
			assert.equal(r5.status, 409);

			const r6 = await studyRoute.POST(
				jsonReq("http://localhost/api/study", "POST", {}),
			);
			assert.equal(r6.status, 409);

			const r7 = await themesRoute.POST(
				jsonReq("http://localhost/api/themes", "POST", {}),
			);
			assert.equal(r7.status, 409);
		} finally {
			setRestoreBlocked(false);
		}
	});
});
