import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sync-auth-store-"));
const originalEnv = process.env;
const authFile = path.join(scratch, "auth.json");
process.env = {
	...(originalEnv.NODE_TEST_CONTEXT ? { NODE_TEST_CONTEXT: originalEnv.NODE_TEST_CONTEXT } : {}),
	...(originalEnv.NODE_OPTIONS ? { NODE_OPTIONS: originalEnv.NODE_OPTIONS } : {}),
	NODE_ENV: "test",
	HOME: scratch,
	LH_DATA_DIR: scratch,
	LH_AUTH_FILE: authFile,
	LH_IGNORE_ENV_KEYS: "1",
};

const {
	CUSTOM_PROVIDER,
	isHiddenSystemAuthKey,
	isReservedAuthWriteKey,
} = await import("../src/core/auth-keys.ts");
const { CUSTOM_AUTH_BINDING } = await import("../src/core/custom-provider-auth.ts");
const {
	authStore,
	deleteSyncAuth,
	readSyncAuth,
	syncAuthKey,
	writeSyncAuth,
} = await import("../src/store/auth.ts");
const keys = await import("../src/server/keys.ts");

beforeEach(() => {
	fs.writeFileSync(authFile, "{}\n", { mode: 0o600 });
	delete process.env.SYNC_GOOGLE_DRIVE_AUTH;
});

after(() => {
	process.env = originalEnv;
	fs.rmSync(scratch, { recursive: true, force: true });
});

test("isHiddenSystemAuthKey vs isReservedAuthWriteKey classification", () => {
	assert.equal(isHiddenSystemAuthKey(CUSTOM_AUTH_BINDING), true);
	assert.equal(isHiddenSystemAuthKey("SYNC_GOOGLE_DRIVE_AUTH"), true);
	assert.equal(isHiddenSystemAuthKey("SYNC_OTHER_KEY"), true);
	assert.equal(isHiddenSystemAuthKey(CUSTOM_PROVIDER.envVar), false);
	assert.equal(isHiddenSystemAuthKey("OPENAI_API_KEY"), false);

	assert.equal(isReservedAuthWriteKey(CUSTOM_AUTH_BINDING), true);
	assert.equal(isReservedAuthWriteKey(CUSTOM_PROVIDER.envVar), true);
	assert.equal(isReservedAuthWriteKey("SYNC_GOOGLE_DRIVE_AUTH"), true);
	assert.equal(isReservedAuthWriteKey("OPENAI_API_KEY"), false);
	assert.equal(isReservedAuthWriteKey("TAVILY_API_KEY"), false);
});

test("writeSyncAuth / readSyncAuth / deleteSyncAuth round-trip and preserve ordinary keys", () => {
	assert.equal(syncAuthKey("google-drive"), "SYNC_GOOGLE_DRIVE_AUTH");
	assert.equal(readSyncAuth("google-drive"), undefined);

	authStore.setAuthVar("OPENAI_API_KEY", "sk-ordinary-key-123456");
	const record = {
		clientId: "cid-123",
		clientSecret: "csec-456",
		tokens: {
			access_token: "at-1",
			refresh_token: "rt-1",
			expiry_date: 1_800_000_000_000,
			token_type: "Bearer",
			scope: "https://www.googleapis.com/auth/drive.appdata",
		},
		accountEmail: "learner@example.com",
		accountName: "Learner",
	};
	writeSyncAuth("google-drive", record);

	assert.deepEqual(readSyncAuth("google-drive"), record);
	assert.equal(authStore.authVars().OPENAI_API_KEY, "sk-ordinary-key-123456");

	deleteSyncAuth("google-drive");
	assert.equal(readSyncAuth("google-drive"), undefined);
	assert.equal(authStore.authVars().OPENAI_API_KEY, "sk-ordinary-key-123456");

	// Idempotent delete when absent
	deleteSyncAuth("google-drive");
	assert.equal(readSyncAuth("google-drive"), undefined);
});

test("strict error semantics on corrupt auth.json and invalid sync records", () => {
	fs.writeFileSync(authFile, "{not-valid-json");
	assert.throws(() => readSyncAuth("google-drive"), { message: "Sync authorization storage unavailable" });
	assert.throws(() => writeSyncAuth("google-drive", { clientId: "x" }), /unavailable/i);
	assert.throws(() => deleteSyncAuth("google-drive"), /unavailable/i);
	assert.equal(fs.readFileSync(authFile, "utf8"), "{not-valid-json");

	fs.writeFileSync(authFile, JSON.stringify({ SYNC_GOOGLE_DRIVE_AUTH: "{bad-json" }));
	assert.throws(() => readSyncAuth("google-drive"), /Invalid sync authorization record/);

	fs.writeFileSync(authFile, JSON.stringify({ SYNC_GOOGLE_DRIVE_AUTH: { clientId: 123 } }));
	assert.throws(() => readSyncAuth("google-drive"), /Invalid sync authorization record/);
});

test("ordinary authStore and server/keys.ts isolate SYNC_* from env, GET /api/keys, and writes", () => {
	assert.throws(() => authStore.setAuthVar("SYNC_GOOGLE_DRIVE_AUTH", "secret"), /Reserved authorization key/);
	assert.throws(() => authStore.deleteAuthVar("SYNC_GOOGLE_DRIVE_AUTH"), /Reserved authorization key/);

	writeSyncAuth("google-drive", { clientId: "cid", accountEmail: "user@example.com" });
	process.env.SYNC_GOOGLE_DRIVE_AUTH = "leaked-env";
	keys.initAuthEnv();

	assert.equal(keys.keyValue("SYNC_GOOGLE_DRIVE_AUTH"), undefined);
	assert.equal(keys.isWritableAuthKey("SYNC_GOOGLE_DRIVE_AUTH"), false);
	assert.equal(keys.saveKey("SYNC_GOOGLE_DRIVE_AUTH", "anything").ok, false);
	assert.throws(() => keys.deleteKey("SYNC_GOOGLE_DRIVE_AUTH"), /Reserved authorization key/);

	const statuses = keys.resolveKeyStatuses(
		{ OPENAI_API_KEY: "sk-ordinary-123456", SYNC_GOOGLE_DRIVE_AUTH: "hidden" },
		{ SYNC_GOOGLE_DRIVE_AUTH: "hidden-env" },
		new Set(["SYNC_GOOGLE_DRIVE_AUTH"]),
	);
	assert.equal(statuses.some((row) => row.id.startsWith("SYNC_")), false);
	assert.equal(statuses.some((row) => row.id === "OPENAI_API_KEY"), true);
});
