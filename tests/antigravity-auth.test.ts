import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { AUTH_FILE } from "../config.ts";
import {
	AntigravityAuthError,
	createAntigravityAuthManager,
	extractAntigravityLoginUrlFromLine,
	parseAndValidateAntigravityOAuthUrl,
	validateAntigravityLoginResponse,
} from "../src/agent/antigravity/auth.ts";
import {
	createAntigravityInstallerManager,
	type ResolvedAntigravityRuntime,
} from "../src/agent/antigravity/installation.ts";
import {
	antigravityAuthStateFilePath,
	antigravityCliTokenFilePath,
	antigravityKeyringUnavailablePath,
	antigravityModelsCachePath,
	antigravityProfileSettingsPath,
	assertAntigravityProfileBoundary,
	ensureAntigravityProfile,
	isAntigravityProfileSignedIn,
	resolveAntigravityProfileDir,
	touchAntigravityKeyringUnavailable,
} from "../src/agent/antigravity/profile.ts";
import { isSensitivePath, resolveSourcePath } from "../src/agent/tools/fs-shared.ts";
import type { AntigravityStatus } from "../src/core/contracts/antigravity.ts";
import { antigravityAuthResponse } from "../src/server/antigravity.ts";

const FAKE_ACP = path.resolve(import.meta.dirname, "fixtures", "antigravity", "fake-acp.mjs");
const BUILD_SERVER_SCRIPT = path.resolve(import.meta.dirname, "..", "scripts", "build-server.mjs");
const GITIGNORE_PATH = path.resolve(import.meta.dirname, "..", ".gitignore");
const NEXT_CONFIG_PATH = path.resolve(import.meta.dirname, "..", "next.config.ts");

function fakeRuntime(overrides: Partial<ResolvedAntigravityRuntime> = {}): ResolvedAntigravityRuntime {
	return {
		source: "managed",
		kind: "cli",
		executablePath: FAKE_ACP,
		args: ["acp"],
		version: "1.5.13",
		...overrides,
	};
}

function makeTempRoot(prefix = "lh-agy-auth-"): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function authReq(method: "POST" | "DELETE" | "GET", body?: unknown, headers: Record<string, string> = {}) {
	return new Request("http://localhost:3000/api/antigravity/auth", {
		method,
		headers: {
			"x-learnharness-antigravity": "1",
			...(body !== undefined ? { "content-type": "application/json" } : {}),
			...headers,
		},
		...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
	});
}

test("Review Focus #4: parseAndValidateAntigravityOAuthUrl and validateAntigravityLoginResponse strictly validate Google OAuth URLs and pasted codes/URLs", () => {
	const validOAuth =
		"https://accounts.google.com/o/oauth2/auth?response_type=code&client_id=abc&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=secret-state";
	assert.equal(extractAntigravityLoginUrlFromLine(`  ${validOAuth}  `), validOAuth);
	assert.equal(extractAntigravityLoginUrlFromLine("Open this link in a browser:"), null);
	assert.deepEqual(parseAndValidateAntigravityOAuthUrl(validOAuth), {
		authUrl: validOAuth,
		state: "secret-state",
		redirectUri: "https://antigravity.google/oauth-callback",
	});

	for (const badOAuth of [
		"https://accounts.google.com/o/oauth2/v2/auth?response_type=code&state=s&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback",
		"https://accounts.google.com/o/oauth2/auth?response_type=code&state=s&redirect_uri=http%3A%2F%2F127.0.0.1%3A43210%2F",
		"https://evil.example.com/o/oauth2/auth?response_type=code&state=s&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback",
		"https://user:pass@accounts.google.com/o/oauth2/auth?response_type=code&state=s&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback",
		"https://accounts.google.com/o/oauth2/auth?response_type=code&state=s1&state=s2&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback",
		`${validOAuth}#frag`,
	]) {
		assert.equal(parseAndValidateAntigravityOAuthUrl(badOAuth), null, `must reject ${badOAuth}`);
	}

	assert.deepEqual(validateAntigravityLoginResponse("4/0AX4XfWh_abc-123.~", { state: "secret-state" }), {
		ok: true,
		value: "4/0AX4XfWh_abc-123.~",
	});
	const cbUrl = "https://antigravity.google/oauth-callback?state=secret-state&code=4%2Fxyz";
	assert.deepEqual(validateAntigravityLoginResponse(cbUrl, { state: "secret-state" }), {
		ok: true,
		value: cbUrl,
	});

	for (const badPaste of [
		"",
		"   ",
		"valid-code\ninjected-line",
		"valid-code\rinjected",
		"code with spaces",
		"https://evil.invalid/oauth-callback?state=secret-state&code=abc",
		"https://antigravity.google/wrong?state=secret-state&code=abc",
		"https://antigravity.google/oauth-callback?state=wrong&code=abc",
		"https://antigravity.google/oauth-callback?state=secret-state&state=secret-state&code=abc",
		"https://antigravity.google/oauth-callback?state=secret-state&code=a&code=b",
		"https://antigravity.google/oauth-callback?state=secret-state&error=access_denied",
		"https://antigravity.google/oauth-callback?error=&state=secret-state&code=abc",
		"https://antigravity.google/oauth-callback?error&state=secret-state&code=abc",
		"https://antigravity.google/extra/../oauth-callback?state=secret-state&code=abc",
		"https://ANTIGRAVITY.GOOGLE/oauth-callback?state=secret-state&code=abc",
		"https://antigravity.google/oauth-callback?state=secret-state&code=abc\\def",
		"https://antigravity.google/oauth-callback?state=secret-state",
	]) {
		assert.equal(
			validateAntigravityLoginResponse(badPaste, { state: "secret-state" }).ok,
			false,
			`must reject ${JSON.stringify(badPaste)}`,
		);
	}
});

test("Review Focus #4 (live): acp --login start -> rejected invalid paste stays waiting -> valid paste succeeds -> logout clears token, acp-auth-state.json, and models.json", async () => {
	const root = makeTempRoot();
	try {
		const authFile = path.join(root, "secrets", "auth.json");
		const dataDir = path.join(root, "data");
		const modelsCache = antigravityModelsCachePath({ dataDir });
		fs.mkdirSync(path.dirname(modelsCache), { recursive: true });
		fs.writeFileSync(modelsCache, JSON.stringify({ version: 1, updatedAt: "2026-11-21T00:00:00Z", models: [] }));

		let onSignedInCalled = 0;
		const manager = createAntigravityAuthManager({
			authFile,
			dataDir,
			homeDir: root,
			env: {
				...process.env,
				DISPLAY: ":0",
				WAYLAND_DISPLAY: "wayland-0",
				SSH_CONNECTION: "1.2.3.4 100 5.6.7.8 22",
				FAKE_ACP_STATE: "login-state-1",
			},
			onSignedIn: async () => {
				onSignedInCalled++;
			},
		});

		const started = await manager.startAuth(fakeRuntime());
		assert.equal(started.phase, "waiting");
		assert.ok(started.attemptId);
		assert.ok(started.authUrl?.includes("https%3A%2F%2Fantigravity.google%2Foauth-callback"));

		// Invalid newline-bearing paste rejects with 400 and leaves attempt in "waiting"
		await assert.rejects(
			() => manager.submitCode("bad\ncode", started.attemptId!),
			(err: unknown) => err instanceof AntigravityAuthError && err.statusCode === 400,
		);
		assert.equal(manager.getState().phase, "waiting");

		// Valid callback URL paste completes sign-in
		const completed = await manager.submitCode(
			"https://antigravity.google/oauth-callback?state=login-state-1&code=4%2Freal-code",
			started.attemptId!,
		);
		assert.equal(completed.phase, "succeeded");
		assert.equal(completed.signedIn, true);
		assert.equal(onSignedInCalled, 1);

		const profileDir = resolveAntigravityProfileDir({ authFile });
		assert.equal(fs.existsSync(antigravityCliTokenFilePath(profileDir)), true);
		assert.equal(fs.existsSync(antigravityAuthStateFilePath(profileDir)), true);

		const afterLogout = await manager.logout(fakeRuntime());
		assert.equal(afterLogout.phase, "idle");
		assert.equal(afterLogout.signedIn, false);
		assert.equal(isAntigravityProfileSignedIn({ authFile }), false);
		assert.equal(fs.existsSync(antigravityCliTokenFilePath(profileDir)), false);
		assert.equal(fs.existsSync(antigravityAuthStateFilePath(profileDir)), false);
		assert.equal(fs.existsSync(modelsCache), false);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("acp --login handles cancel, invalid URL, SUBSCRIPTION_REQUIRED, access_denied, and HTTP /api/antigravity/auth submit/delete flow", async () => {
	const root = makeTempRoot();
	try {
		const authFile = path.join(root, "auth.json");
		const dataDir = path.join(root, "data");

		// Cancel during waiting
		const cancelMgr = createAntigravityAuthManager({ authFile, dataDir, homeDir: root });
		const active = await cancelMgr.startAuth(fakeRuntime());
		assert.equal(active.phase, "waiting");
		const cancelled = await cancelMgr.cancelAuth(active.attemptId!);
		assert.equal(cancelled.phase, "cancelled");

		// Invalid OAuth URL emitted on stdout fails attempt immediately
		const invalidUrlMgr = createAntigravityAuthManager({
			authFile,
			dataDir,
			homeDir: root,
			env: { ...process.env, FAKE_ACP_AUTH_MODE: "invalid-url" },
		});
		const invalidStart = await invalidUrlMgr.startAuth(fakeRuntime());
		await invalidUrlMgr.waitForIdle();
		assert.equal(invalidStart.phase, "failed");
		assert.match(invalidStart.error ?? "", /invalid OAuth authorization URL/i);

		// SUBSCRIPTION_REQUIRED classified
		const subMgr = createAntigravityAuthManager({
			authFile,
			dataDir,
			homeDir: root,
			env: { ...process.env, FAKE_ACP_AUTH_MODE: "subscription-required", FAKE_ACP_STATE: "sub-s" },
		});
		const subStart = await subMgr.startAuth(fakeRuntime());
		const subDone = await subMgr.submitCode("valid-bare-code", subStart.attemptId!);
		assert.equal(subDone.phase, "failed");
		assert.match(subDone.error ?? "", /eligible Antigravity subscription/i);

		// access_denied classified
		const deniedMgr = createAntigravityAuthManager({
			authFile,
			dataDir,
			homeDir: root,
			env: { ...process.env, FAKE_ACP_AUTH_MODE: "access-denied", FAKE_ACP_STATE: "denied-s" },
		});
		const deniedStart = await deniedMgr.startAuth(fakeRuntime());
		const deniedDone = await deniedMgr.submitCode("valid-bare-code", deniedStart.attemptId!);
		assert.equal(deniedDone.phase, "failed");
		assert.match(deniedDone.error ?? "", /not approved/i);

		// HTTP route test: start (202) -> bad submit (400) -> wrong attemptId (409) -> valid submit (200) -> DELETE (200)
		const installer = createAntigravityInstallerManager({
			resolveRuntime: async () => ({
				runtime: fakeRuntime(),
				managedInstalled: true,
				updateRequiredVersion: null,
				error: null,
			}),
		});
		const auth = createAntigravityAuthManager({
			authFile,
			dataDir,
			homeDir: root,
			env: { ...process.env, FAKE_ACP_STATE: "http-s" },
		});
		const deps = {
			enabled: () => true,
			installer,
			auth,
			resolveRuntime: async () => ({
				runtime: fakeRuntime(),
				managedInstalled: true,
				updateRequiredVersion: null,
				error: null,
			}),
		};

		assert.equal((await antigravityAuthResponse(authReq("GET"), deps)).status, 405);
		assert.equal((await antigravityAuthResponse(authReq("POST", { action: "start" }, { origin: "https://evil.invalid" }), deps)).status, 403);

		const startRes = await antigravityAuthResponse(authReq("POST", { action: "start" }), deps);
		assert.equal(startRes.status, 202);
		const startedStatus = (await startRes.json()) as AntigravityStatus;

		const badRes = await antigravityAuthResponse(
			authReq("POST", { action: "submit", code: "bad\nline", attemptId: startedStatus.auth.attemptId }),
			deps,
		);
		assert.equal(badRes.status, 400);
		assert.equal(auth.getState().phase, "waiting");

		const traversalRes = await antigravityAuthResponse(
			authReq("POST", {
				action: "submit",
				code: "https://antigravity.google/extra/../oauth-callback?state=http-s&code=abc",
				attemptId: startedStatus.auth.attemptId,
			}),
			deps,
		);
		assert.equal(traversalRes.status, 400);
		assert.equal(auth.getState().phase, "waiting");

		const emptyErrorRes = await antigravityAuthResponse(
			authReq("POST", {
				action: "submit",
				code: "https://antigravity.google/oauth-callback?error=&state=http-s&code=abc",
				attemptId: startedStatus.auth.attemptId,
			}),
			deps,
		);
		assert.equal(emptyErrorRes.status, 400);
		assert.equal(auth.getState().phase, "waiting");

		const wrongAttempt = await antigravityAuthResponse(
			authReq("POST", { action: "submit", code: "valid-code", attemptId: "wrong-id" }),
			deps,
		);
		assert.equal(wrongAttempt.status, 409);

		const okRes = await antigravityAuthResponse(
			authReq("POST", { action: "submit", code: "valid-code-123", attemptId: startedStatus.auth.attemptId }),
			deps,
		);
		assert.equal(okRes.status, 200);
		assert.equal(((await okRes.json()) as AntigravityStatus).auth.signedIn, true);

		const delRes = await antigravityAuthResponse(authReq("DELETE"), deps);
		assert.equal(delRes.status, 200);
		assert.equal(((await delRes.json()) as AntigravityStatus).auth.signedIn, false);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("acp --login uses buildAntigravitySpawnTarget for win32 .cmd paths with spaces", async () => {
	const root = makeTempRoot();
	try {
		const authFile = path.join(root, "auth.json");
		const dataDir = path.join(root, "data");
		const captured: { command?: string; args?: readonly string[]; options?: Record<string, unknown> } = {};

		const fakeSpawn = ((command: string, args: readonly string[], options: Record<string, unknown>) => {
			captured.command = command;
			captured.args = args;
			captured.options = options;
			const emitter = new EventEmitter() as EventEmitter & {
				stdin: PassThrough;
				stdout: PassThrough;
				stderr: PassThrough;
				exitCode: number | null;
				signalCode: NodeJS.Signals | null;
				kill: () => boolean;
			};
			emitter.stdin = new PassThrough();
			emitter.stdout = new PassThrough();
			emitter.stderr = new PassThrough();
			emitter.exitCode = null;
			emitter.signalCode = null;
			emitter.kill = () => {
				if (emitter.exitCode === null) {
					emitter.exitCode = 1;
					emitter.emit("exit", 1, null);
					emitter.emit("close", 1, null);
				}
				return true;
			};
			queueMicrotask(() => {
				emitter.exitCode = 1;
				emitter.emit("close", 1, null);
			});
			return emitter;
		}) as unknown as NonNullable<Parameters<typeof createAntigravityAuthManager>[0]>["spawnProcess"];

		const mgr = createAntigravityAuthManager({
			authFile,
			dataDir,
			homeDir: root,
			platform: "win32",
			env: { COMSPEC: "C:\\Windows\\System32\\cmd.exe", PATH: "C:\\Windows\\System32" },
			spawnProcess: fakeSpawn,
		});
		await mgr.startAuth(
			fakeRuntime({
				executablePath: "C:\\Program Files\\Antigravity\\agy.cmd",
				args: ["acp"],
			}),
		);
		await mgr.waitForIdle();

		assert.equal(captured.command, "C:\\Windows\\System32\\cmd.exe");
		assert.equal(captured.options?.shell, false);
		assert.equal(captured.options?.windowsVerbatimArguments, true);
		assert.deepEqual(captured.args?.slice(0, 3), ["/d", "/s", "/c"]);
		assert.match(captured.args?.[3] ?? "", /"C:\\Program Files\\Antigravity\\agy\.cmd" acp --login --gemini-dir/);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("Secret boundaries: .gitignore, next.config.ts, and scripts/build-server.mjs exclude and refuse antigravity-profile", () => {
	assert.match(fs.readFileSync(GITIGNORE_PATH, "utf8"), /^antigravity-profile\/$/m);
	assert.match(fs.readFileSync(NEXT_CONFIG_PATH, "utf8"), /\*\*\/antigravity-profile\/\*\*\/\*/);
	const buildServerSource = fs.readFileSync(BUILD_SERVER_SCRIPT, "utf8");
	assert.match(buildServerSource, /antigravity-profile/);
	assert.match(buildServerSource, /REFUSING: standalone contains/);

	const customHome = "/tmp/lh-learner-home";
	const customAuthFile = "/tmp/lh-custom-user-data/auth.json";
	assert.equal(
		isSensitivePath("/tmp/lh-custom-user-data/antigravity-profile/antigravity-acp/antigravity-oauth-token", customHome, customAuthFile),
		true,
	);
	const runtimeProfileToken = path.join(path.dirname(AUTH_FILE), "antigravity-profile", "antigravity-acp", "antigravity-oauth-token");
	assert.throws(() => resolveSourcePath(runtimeProfileToken), /Access denied/);
});

test("Profile symlink boundary: startAuth, ensureAntigravityProfile, and touchAntigravityKeyringUnavailable fail closed without spawning or writing to symlink targets", async () => {
	const root = makeTempRoot("lh-agy-symlink-");
	try {
		const secretsDir = path.join(root, "secrets");
		const externalTarget = path.join(root, "external-target");
		fs.mkdirSync(secretsDir, { recursive: true });
		fs.mkdirSync(externalTarget, { recursive: true });

		const authFile = path.join(secretsDir, "auth.json");
		const profileDir = resolveAntigravityProfileDir({ authFile });
		fs.symlinkSync(externalTarget, profileDir, process.platform === "win32" ? "junction" : "dir");

		let spawnCalls = 0;
		const spySpawn = (() => {
			spawnCalls++;
			throw new Error("spawnProcess must not be invoked when profileDir is a symlink");
		}) as unknown as NonNullable<Parameters<typeof createAntigravityAuthManager>[0]>["spawnProcess"];

		const mgr = createAntigravityAuthManager({
			authFile,
			dataDir: path.join(root, "data"),
			homeDir: root,
			spawnProcess: spySpawn,
		});

		const started = await mgr.startAuth(fakeRuntime());
		await mgr.waitForIdle();
		assert.equal(started.phase, "failed");
		assert.match(started.error ?? "", /symlink/i);
		assert.equal(spawnCalls, 0);
		assert.deepEqual(fs.readdirSync(externalTarget), [], "nothing must be written to symlink target");

		// Trailing-separator symlink must also fail closed in touchAntigravityKeyringUnavailable
		assert.throws(() => touchAntigravityKeyringUnavailable(`${profileDir}${path.sep}`), /symlink/i);
		assert.deepEqual(fs.readdirSync(externalTarget), []);

		// Nested symlinks (antigravity-acp, cache, settings.json, keyring marker, token, auth-state) must fail closed
		const realAuthFile = path.join(root, "real-secrets", "auth.json");
		const realProfileDir = ensureAntigravityProfile({ authFile: realAuthFile, homeDir: root });
		const decoyFile = path.join(root, "decoy.txt");
		fs.writeFileSync(decoyFile, "untouched", "utf8");

		fs.rmSync(antigravityProfileSettingsPath(realProfileDir), { force: true });
		fs.symlinkSync(decoyFile, antigravityProfileSettingsPath(realProfileDir));
		assert.throws(() => ensureAntigravityProfile({ authFile: realAuthFile, homeDir: root }), /symlink/i);
		assert.equal(fs.readFileSync(decoyFile, "utf8"), "untouched");

		fs.rmSync(antigravityProfileSettingsPath(realProfileDir), { force: true });
		fs.rmSync(antigravityKeyringUnavailablePath(realProfileDir), { force: true });
		fs.symlinkSync(decoyFile, antigravityKeyringUnavailablePath(realProfileDir));
		assert.throws(() => touchAntigravityKeyringUnavailable(realProfileDir), /symlink/i);
		assert.equal(fs.readFileSync(decoyFile, "utf8"), "untouched");

		// Symlinked config, config/skills, antigravity-cli, and antigravity-cli/antigravity-oauth-token fail closed
		const homeWithSkills = path.join(root, "home-with-skills");
		fs.mkdirSync(path.join(homeWithSkills, ".gemini", "config", "skills"), { recursive: true });
		fs.mkdirSync(path.join(homeWithSkills, ".gemini", "antigravity-cli", "skills"), { recursive: true });

		for (const subdir of ["config", "antigravity-cli"] as const) {
			const caseRoot = path.join(root, `case-${subdir}`);
			const caseAuthFile = path.join(caseRoot, "secrets", "auth.json");
			const caseProfileDir = resolveAntigravityProfileDir({ authFile: caseAuthFile });
			const caseTarget = path.join(caseRoot, "target");
			fs.mkdirSync(caseProfileDir, { recursive: true });
			fs.mkdirSync(caseTarget, { recursive: true });
			fs.symlinkSync(
				caseTarget,
				path.join(caseProfileDir, subdir),
				process.platform === "win32" ? "junction" : "dir",
			);

			let caseSpawns = 0;
			const caseMgr = createAntigravityAuthManager({
				authFile: caseAuthFile,
				dataDir: path.join(caseRoot, "data"),
				homeDir: homeWithSkills,
				spawnProcess: (() => {
					caseSpawns++;
					throw new Error(`spawnProcess must not be invoked when ${subdir} is a symlink`);
				}) as unknown as NonNullable<Parameters<typeof createAntigravityAuthManager>[0]>["spawnProcess"],
			});

			const res = await caseMgr.startAuth(fakeRuntime());
			await caseMgr.waitForIdle();
			assert.equal(res.phase, "failed");
			assert.match(res.error ?? "", /symlink/i);
			assert.equal(caseSpawns, 0);
			assert.deepEqual(
				fs.readdirSync(caseTarget),
				[],
				`nothing must be written into symlinked ${subdir} target`,
			);
		}

		// Untrusted symlink at config/skills fails closed
		const skillsCaseRoot = path.join(root, "case-config-skills");
		const skillsAuthFile = path.join(skillsCaseRoot, "secrets", "auth.json");
		const skillsProfileDir = resolveAntigravityProfileDir({ authFile: skillsAuthFile });
		const skillsTarget = path.join(skillsCaseRoot, "target");
		fs.mkdirSync(path.join(skillsProfileDir, "config"), { recursive: true });
		fs.mkdirSync(skillsTarget, { recursive: true });
		fs.symlinkSync(
			skillsTarget,
			path.join(skillsProfileDir, "config", "skills"),
			process.platform === "win32" ? "junction" : "dir",
		);
		let skillsSpawns = 0;
		const skillsMgr = createAntigravityAuthManager({
			authFile: skillsAuthFile,
			dataDir: path.join(skillsCaseRoot, "data"),
			homeDir: homeWithSkills,
			spawnProcess: (() => {
				skillsSpawns++;
				throw new Error("spawnProcess must not be invoked when config/skills is an untrusted symlink");
			}) as unknown as NonNullable<Parameters<typeof createAntigravityAuthManager>[0]>["spawnProcess"],
		});
		const skillsRes = await skillsMgr.startAuth(fakeRuntime());
		await skillsMgr.waitForIdle();
		assert.equal(skillsRes.phase, "failed");
		assert.match(skillsRes.error ?? "", /symlink/i);
		assert.equal(skillsSpawns, 0);
		assert.deepEqual(fs.readdirSync(skillsTarget), []);

		// Symlinked antigravity-cli/antigravity-oauth-token fails closed
		const cliTokenCaseRoot = path.join(root, "case-cli-token");
		const cliTokenAuthFile = path.join(cliTokenCaseRoot, "secrets", "auth.json");
		const cliTokenProfileDir = resolveAntigravityProfileDir({ authFile: cliTokenAuthFile });
		fs.mkdirSync(path.join(cliTokenProfileDir, "antigravity-cli"), { recursive: true });
		fs.symlinkSync(decoyFile, path.join(cliTokenProfileDir, "antigravity-cli", "antigravity-oauth-token"));
		let cliTokenSpawns = 0;
		const cliTokenMgr = createAntigravityAuthManager({
			authFile: cliTokenAuthFile,
			dataDir: path.join(cliTokenCaseRoot, "data"),
			homeDir: homeWithSkills,
			spawnProcess: (() => {
				cliTokenSpawns++;
				throw new Error("spawnProcess must not be invoked when antigravity-cli/antigravity-oauth-token is a symlink");
			}) as unknown as NonNullable<Parameters<typeof createAntigravityAuthManager>[0]>["spawnProcess"],
		});
		const cliTokenRes = await cliTokenMgr.startAuth(fakeRuntime());
		await cliTokenMgr.waitForIdle();
		assert.equal(cliTokenRes.phase, "failed");
		assert.match(cliTokenRes.error ?? "", /symlink/i);
		assert.equal(cliTokenSpawns, 0);
		assert.equal(fs.readFileSync(decoyFile, "utf8"), "untouched");

		// Legitimate managed skills symlink created by ensureAntigravityProfile still passes boundary checks
		const legitAuthFile = path.join(root, "legit-skills", "auth.json");
		const legitProfileDir = ensureAntigravityProfile({ authFile: legitAuthFile, homeDir: homeWithSkills });
		assert.equal(
			assertAntigravityProfileBoundary(legitProfileDir, process.platform, {
				requireProfileDir: true,
			}),
			legitProfileDir,
		);
		assert.equal(ensureAntigravityProfile({ authFile: legitAuthFile, homeDir: homeWithSkills }), legitProfileDir);
		assert.doesNotThrow(() => touchAntigravityKeyringUnavailable(legitProfileDir));

		// Intermediate symlink inside ~/.gemini/config resolving outside ~/.gemini/ fails closed in startAuth
		const interHome = path.join(root, "home-inter");
		const interOutside = path.join(root, "inter-outside");
		fs.mkdirSync(path.join(interHome, ".gemini", "config", "skills"), { recursive: true });
		fs.mkdirSync(interOutside, { recursive: true });
		const interBounce = path.join(interHome, ".gemini", "config", "bounce");
		fs.symlinkSync(interOutside, interBounce, process.platform === "win32" ? "junction" : "dir");
		const interAuthFile = path.join(root, "case-inter-skills", "secrets", "auth.json");
		const interProfileDir = resolveAntigravityProfileDir({ authFile: interAuthFile });
		fs.mkdirSync(path.join(interProfileDir, "config"), { recursive: true });
		fs.symlinkSync(
			interBounce,
			path.join(interProfileDir, "config", "skills"),
			process.platform === "win32" ? "junction" : "dir",
		);
		let interSpawns = 0;
		const interMgr = createAntigravityAuthManager({
			authFile: interAuthFile,
			dataDir: path.join(root, "case-inter-skills", "data"),
			homeDir: interHome,
			spawnProcess: (() => {
				interSpawns++;
				throw new Error("spawnProcess must not be invoked when config/skills resolves outside ~/.gemini/");
			}) as unknown as NonNullable<Parameters<typeof createAntigravityAuthManager>[0]>["spawnProcess"],
		});
		const interRes = await interMgr.startAuth(fakeRuntime());
		await interMgr.waitForIdle();
		assert.equal(interRes.phase, "failed");
		assert.match(interRes.error ?? "", /symlink/i);
		assert.equal(interSpawns, 0);
		assert.deepEqual(fs.readdirSync(interOutside), []);

		// Moving/deleting ~/.gemini/skills after ensureAntigravityProfile leaves startAuth & keyring touch working
		const movedHome = path.join(root, "home-moved-skills");
		const movedRootSkills = path.join(movedHome, ".gemini", "skills");
		const movedConfigSkills = path.join(movedHome, ".gemini", "config", "skills");
		fs.mkdirSync(movedRootSkills, { recursive: true });
		fs.mkdirSync(movedConfigSkills, { recursive: true });
		const movedAuthFile = path.join(root, "case-moved-skills", "secrets", "auth.json");
		const movedProfileDir = ensureAntigravityProfile({ authFile: movedAuthFile, homeDir: movedHome });
		assert.equal(fs.lstatSync(path.join(movedProfileDir, "skills")).isSymbolicLink(), true);
		assert.equal(fs.lstatSync(path.join(movedProfileDir, "config", "skills")).isSymbolicLink(), true);

		fs.rmSync(movedRootSkills, { recursive: true, force: true });
		fs.rmSync(movedConfigSkills, { recursive: true, force: true });

		assert.doesNotThrow(() => touchAntigravityKeyringUnavailable(movedProfileDir));
		const movedMgr = createAntigravityAuthManager({
			authFile: movedAuthFile,
			dataDir: path.join(root, "case-moved-skills", "data"),
			homeDir: movedHome,
		});
		const movedStart = await movedMgr.startAuth(fakeRuntime());
		assert.equal(movedStart.phase, "waiting");
		assert.throws(() => fs.lstatSync(path.join(movedProfileDir, "skills")), { code: "ENOENT" });
		assert.throws(() => fs.lstatSync(path.join(movedProfileDir, "config", "skills")), { code: "ENOENT" });
		await movedMgr.cancelAuth(movedStart.attemptId!);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("Bounded child cleanup: cancelAuth settles quickly when wrapper emits exit while stdout/stderr pipes remain open", async () => {
	const root = makeTempRoot("lh-agy-bounded-cancel-");
	try {
		const authFile = path.join(root, "auth.json");
		const dataDir = path.join(root, "data");
		const oauthUrl =
			"https://accounts.google.com/o/oauth2/auth?response_type=code&client_id=test&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=linger-state";

		let fakeChild:
			| (EventEmitter & {
					stdin: PassThrough;
					stdout: PassThrough;
					stderr: PassThrough;
					exitCode: number | null;
					signalCode: NodeJS.Signals | null;
					pid: number;
					unrefCalled: boolean;
					kill: () => boolean;
					unref: () => void;
			  })
			| null = null;

		const fakeSpawn = (() => {
			const emitter = new EventEmitter() as NonNullable<typeof fakeChild>;
			emitter.stdin = new PassThrough();
			emitter.stdout = new PassThrough();
			emitter.stderr = new PassThrough();
			emitter.exitCode = null;
			emitter.signalCode = null;
			emitter.pid = 999_999;
			emitter.unrefCalled = false;
			emitter.unref = () => {
				emitter.unrefCalled = true;
			};
			emitter.kill = () => {
				if (emitter.exitCode === null) {
					emitter.exitCode = 1;
					// Emit "exit" WITHOUT emitting "close" and WITHOUT ending stdout/stderr pipes.
					emitter.emit("exit", 1, null);
				}
				return true;
			};
			fakeChild = emitter;
			queueMicrotask(() => {
				emitter.stdout.write(`  ${oauthUrl}\n`);
			});
			return emitter;
		}) as unknown as NonNullable<Parameters<typeof createAntigravityAuthManager>[0]>["spawnProcess"];

		const mgr = createAntigravityAuthManager({
			authFile,
			dataDir,
			homeDir: root,
			spawnProcess: fakeSpawn,
		});

		const started = await mgr.startAuth(fakeRuntime());
		assert.equal(started.phase, "waiting");

		const t0 = Date.now();
		const cancelled = await mgr.cancelAuth(started.attemptId!);
		const elapsedMs = Date.now() - t0;

		assert.equal(cancelled.phase, "cancelled");
		assert.ok(elapsedMs < 3_000, `cancelAuth must settle well under 3s even with lingering pipes (took ${elapsedMs}ms)`);
		assert.equal(fakeChild!.stdin.destroyed, true);
		assert.equal(fakeChild!.stdout.destroyed, true);
		assert.equal(fakeChild!.stderr.destroyed, true);
		assert.equal(fakeChild!.unrefCalled, true);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("Failed stdin write on submitCode transitions attempt to failed, cleans up child, and allows a subsequent startAuth", async () => {
	const root = makeTempRoot("lh-agy-stdin-fail-");
	try {
		const authFile = path.join(root, "auth.json");
		const dataDir = path.join(root, "data");
		const oauthUrl =
			"https://accounts.google.com/o/oauth2/auth?response_type=code&client_id=test&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=broken-stdin-state";

		let spawnCount = 0;
		const fakeSpawn = (() => {
			spawnCount++;
			const attemptNumber = spawnCount;
			const emitter = new EventEmitter() as EventEmitter & {
				stdin: PassThrough;
				stdout: PassThrough;
				stderr: PassThrough;
				exitCode: number | null;
				signalCode: NodeJS.Signals | null;
				kill: () => boolean;
				unref: () => void;
			};
			const stdin = new PassThrough();
			if (attemptNumber === 1) {
				stdin.write = ((_chunk: unknown, cb?: (err?: Error | null) => void) => {
					const err = new Error("write EPIPE");
					if (typeof cb === "function") {
						queueMicrotask(() => cb(err));
					}
					return false;
				}) as typeof stdin.write;
			}
			emitter.stdin = stdin;
			emitter.stdout = new PassThrough();
			emitter.stderr = new PassThrough();
			emitter.exitCode = null;
			emitter.signalCode = null;
			emitter.unref = () => {};
			emitter.kill = () => {
				if (emitter.exitCode === null) {
					emitter.exitCode = 1;
					emitter.emit("exit", 1, null);
					emitter.emit("close", 1, null);
				}
				return true;
			};
			queueMicrotask(() => {
				emitter.stdout.write(`  ${oauthUrl}\n`);
			});
			return emitter;
		}) as unknown as NonNullable<Parameters<typeof createAntigravityAuthManager>[0]>["spawnProcess"];

		const mgr = createAntigravityAuthManager({
			authFile,
			dataDir,
			homeDir: root,
			spawnProcess: fakeSpawn,
		});

		const first = await mgr.startAuth(fakeRuntime());
		assert.equal(first.phase, "waiting");

		await assert.rejects(
			() => mgr.submitCode("valid-auth-code", first.attemptId!),
			(err: unknown) => err instanceof AntigravityAuthError && err.statusCode === 502 && /EPIPE/i.test(err.message),
		);

		const afterFail = mgr.getState();
		assert.equal(afterFail.phase, "failed");
		assert.match(afterFail.error ?? "", /EPIPE/i);

		// A fresh startAuth must succeed cleanly (no stuck 409 / stale waiting attempt)
		const second = await mgr.startAuth(fakeRuntime());
		assert.equal(second.phase, "waiting");
		assert.notEqual(second.attemptId, first.attemptId);
		assert.equal(spawnCount, 2);

		await mgr.cancelAuth(second.attemptId!);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("Windows .cmd cancel runs and awaits taskkill /pid <pid> /t /f BEFORE child.kill() or closing stdin", async () => {
	const root = makeTempRoot("lh-agy-win-treekill-");
	try {
		const oauthUrl =
			"https://accounts.google.com/o/oauth2/auth?response_type=code&client_id=test&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=win-tree-state";

		// Case A: taskkill terminates the wrapper cleanly — child.kill() is never called
		{
			const events: string[] = [];
			const taskkillCalls: Array<{ command: string; args: readonly string[] }> = [];
			let wrapperChild:
				| (EventEmitter & {
						stdin: PassThrough;
						stdout: PassThrough;
						stderr: PassThrough;
						exitCode: number | null;
						signalCode: NodeJS.Signals | null;
						pid: number;
						kill: () => boolean;
						unref: () => void;
				  })
				| null = null;

			const fakeSpawn = ((command: string, args: readonly string[]) => {
				if (command === "taskkill") {
					taskkillCalls.push({ command, args });
					events.push("taskkill:spawn");
					assert.equal(wrapperChild!.stdin.writableEnded, false, "stdin must stay open while taskkill runs");
					assert.equal(wrapperChild!.stdout.destroyed, false, "stdout must stay open while taskkill runs");
					const killer = new EventEmitter() as EventEmitter & { kill: () => boolean; unref: () => void };
					killer.kill = () => true;
					killer.unref = () => {};
					setTimeout(() => {
						events.push("taskkill:terminate-wrapper");
						wrapperChild!.exitCode = 1;
						wrapperChild!.emit("exit", 1, null);
						wrapperChild!.emit("close", 1, null);
						events.push("taskkill:exit");
						killer.emit("exit", 0, null);
						killer.emit("close", 0, null);
					}, 25);
					return killer;
				}

				const emitter = new EventEmitter() as NonNullable<typeof wrapperChild>;
				emitter.stdin = new PassThrough();
				const origEnd = emitter.stdin.end.bind(emitter.stdin);
				emitter.stdin.end = ((...endArgs: Parameters<PassThrough["end"]>) => {
					events.push("wrapper:stdin.end");
					return origEnd(...endArgs);
				}) as PassThrough["end"];
				emitter.stdout = new PassThrough();
				emitter.stderr = new PassThrough();
				emitter.exitCode = null;
				emitter.signalCode = null;
				emitter.pid = 42_424;
				emitter.unref = () => {};
				emitter.kill = () => {
					events.push("wrapper:kill");
					return true;
				};
				wrapperChild = emitter;
				queueMicrotask(() => {
					emitter.stdout.write(`  ${oauthUrl}\n`);
				});
				return emitter;
			}) as unknown as NonNullable<Parameters<typeof createAntigravityAuthManager>[0]>["spawnProcess"];

			const mgr = createAntigravityAuthManager({
				authFile: path.join(root, "case-a", "auth.json"),
				dataDir: path.join(root, "case-a", "data"),
				homeDir: root,
				platform: "win32",
				env: { COMSPEC: "C:\\Windows\\System32\\cmd.exe", PATH: "C:\\Windows\\System32" },
				spawnProcess: fakeSpawn,
			});

			const started = await mgr.startAuth(
				fakeRuntime({ executablePath: "C:\\Program Files\\Antigravity\\agy.cmd", args: ["acp"] }),
			);
			assert.equal(started.phase, "waiting");

			const cancelled = await mgr.cancelAuth(started.attemptId!);
			assert.equal(cancelled.phase, "cancelled");
			assert.deepEqual(taskkillCalls, [{ command: "taskkill", args: ["/pid", "42424", "/t", "/f"] }]);
			assert.deepEqual(events, ["taskkill:spawn", "taskkill:terminate-wrapper", "taskkill:exit"]);
		}

		// Case B: taskkill exits without terminating wrapper — falls back to child.kill() AFTER taskkill completes
		{
			const events: string[] = [];
			let wrapperChild:
				| (EventEmitter & {
						stdin: PassThrough;
						stdout: PassThrough;
						stderr: PassThrough;
						exitCode: number | null;
						signalCode: NodeJS.Signals | null;
						pid: number;
						kill: () => boolean;
						unref: () => void;
				  })
				| null = null;

			const fakeSpawn = ((command: string, args: readonly string[]) => {
				if (command === "taskkill") {
					events.push(`taskkill:spawn:${args.join(" ")}`);
					assert.equal(wrapperChild!.stdin.writableEnded, false);
					const killer = new EventEmitter() as EventEmitter & { kill: () => boolean; unref: () => void };
					killer.kill = () => true;
					killer.unref = () => {};
					setTimeout(() => {
						events.push("taskkill:exit");
						killer.emit("exit", 128, null);
						killer.emit("close", 128, null);
					}, 25);
					return killer;
				}

				const emitter = new EventEmitter() as NonNullable<typeof wrapperChild>;
				emitter.stdin = new PassThrough();
				const origEnd = emitter.stdin.end.bind(emitter.stdin);
				emitter.stdin.end = ((...endArgs: Parameters<PassThrough["end"]>) => {
					events.push("wrapper:stdin.end");
					return origEnd(...endArgs);
				}) as PassThrough["end"];
				emitter.stdout = new PassThrough();
				emitter.stderr = new PassThrough();
				emitter.exitCode = null;
				emitter.signalCode = null;
				emitter.pid = 51_515;
				emitter.unref = () => {};
				emitter.kill = () => {
					events.push("wrapper:kill");
					if (emitter.exitCode === null) {
						emitter.exitCode = 1;
						emitter.emit("exit", 1, null);
						emitter.emit("close", 1, null);
					}
					return true;
				};
				wrapperChild = emitter;
				queueMicrotask(() => {
					emitter.stdout.write(`  ${oauthUrl}\n`);
				});
				return emitter;
			}) as unknown as NonNullable<Parameters<typeof createAntigravityAuthManager>[0]>["spawnProcess"];

			const mgr = createAntigravityAuthManager({
				authFile: path.join(root, "case-b", "auth.json"),
				dataDir: path.join(root, "case-b", "data"),
				homeDir: root,
				platform: "win32",
				env: { COMSPEC: "C:\\Windows\\System32\\cmd.exe", PATH: "C:\\Windows\\System32" },
				spawnProcess: fakeSpawn,
			});

			const started = await mgr.startAuth(
				fakeRuntime({ executablePath: "C:\\Program Files\\Antigravity\\agy.cmd", args: ["acp"] }),
			);
			assert.equal(started.phase, "waiting");

			const cancelled = await mgr.cancelAuth(started.attemptId!);
			assert.equal(cancelled.phase, "cancelled");
			assert.deepEqual(events, [
				"taskkill:spawn:/pid 51515 /t /f",
				"taskkill:exit",
				"wrapper:kill",
				"wrapper:stdin.end",
			]);
		}
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("Windows taskkill hang past taskkillTimeoutMs kills taskkillChild BEFORE child.kill() and stdin.end()", async () => {
	const root = makeTempRoot("lh-agy-win-taskkill-hang-");
	try {
		const oauthUrl =
			"https://accounts.google.com/o/oauth2/auth?response_type=code&client_id=test&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=win-hang-state";

		for (const killerExitsOnKill of [true, false]) {
			const events: string[] = [];
			let killerChild:
				| (EventEmitter & {
						stdin: PassThrough;
						stdout: PassThrough;
						stderr: PassThrough;
						exitCode: number | null;
						signalCode: NodeJS.Signals | null;
						unrefCalled: boolean;
						kill: (sig?: NodeJS.Signals | number) => boolean;
						unref: () => void;
				  })
				| null = null;
			let wrapperChild:
				| (EventEmitter & {
						stdin: PassThrough;
						stdout: PassThrough;
						stderr: PassThrough;
						exitCode: number | null;
						signalCode: NodeJS.Signals | null;
						pid: number;
						kill: () => boolean;
						unref: () => void;
				  })
				| null = null;

			const fakeSpawn = ((command: string) => {
				if (command === "taskkill") {
					events.push("taskkill:spawn");
					const killer = new EventEmitter() as NonNullable<typeof killerChild>;
					killer.stdin = new PassThrough();
					killer.stdout = new PassThrough();
					killer.stderr = new PassThrough();
					killer.exitCode = null;
					killer.signalCode = null;
					killer.unrefCalled = false;
					killer.unref = () => {
						killer.unrefCalled = true;
					};
					killer.kill = () => {
						events.push("taskkill:kill");
						if (killerExitsOnKill && killer.exitCode === null) {
							killer.exitCode = 1;
							queueMicrotask(() => {
								killer.emit("exit", 1, null);
								killer.emit("close", 1, null);
							});
						}
						return true;
					};
					killerChild = killer;
					// Deliberately never exits on its own — hangs past taskkillTimeoutMs.
					return killer;
				}

				const emitter = new EventEmitter() as NonNullable<typeof wrapperChild>;
				emitter.stdin = new PassThrough();
				const origEnd = emitter.stdin.end.bind(emitter.stdin);
				emitter.stdin.end = ((...endArgs: Parameters<PassThrough["end"]>) => {
					events.push("wrapper:stdin.end");
					return origEnd(...endArgs);
				}) as PassThrough["end"];
				emitter.stdout = new PassThrough();
				emitter.stderr = new PassThrough();
				emitter.exitCode = null;
				emitter.signalCode = null;
				emitter.pid = 53_535;
				emitter.unref = () => {};
				emitter.kill = () => {
					events.push("wrapper:kill");
					if (emitter.exitCode === null) {
						emitter.exitCode = 1;
						emitter.emit("exit", 1, null);
						emitter.emit("close", 1, null);
					}
					return true;
				};
				wrapperChild = emitter;
				queueMicrotask(() => {
					emitter.stdout.write(`  ${oauthUrl}\n`);
				});
				return emitter;
			}) as unknown as NonNullable<Parameters<typeof createAntigravityAuthManager>[0]>["spawnProcess"];

			const mgr = createAntigravityAuthManager({
				authFile: path.join(root, `hang-${killerExitsOnKill}`, "auth.json"),
				dataDir: path.join(root, `hang-${killerExitsOnKill}`, "data"),
				homeDir: root,
				platform: "win32",
				env: { COMSPEC: "C:\\Windows\\System32\\cmd.exe", PATH: "C:\\Windows\\System32" },
				taskkillTimeoutMs: 40,
				spawnProcess: fakeSpawn,
			});

			const started = await mgr.startAuth(
				fakeRuntime({ executablePath: "C:\\Program Files\\Antigravity\\agy.cmd", args: ["acp"] }),
			);
			assert.equal(started.phase, "waiting");

			const t0 = Date.now();
			const cancelled = await mgr.cancelAuth(started.attemptId!);
			const elapsedMs = Date.now() - t0;

			assert.equal(cancelled.phase, "cancelled");
			assert.ok(elapsedMs < 2_000, `cancelAuth must settle promptly after taskkill timeout (took ${elapsedMs}ms)`);
			assert.deepEqual(events, ["taskkill:spawn", "taskkill:kill", "wrapper:kill", "wrapper:stdin.end"]);
			assert.equal(killerChild!.stdin.destroyed, true);
			assert.equal(killerChild!.stdout.destroyed, true);
			assert.equal(killerChild!.stderr.destroyed, true);
			assert.equal(killerChild!.unrefCalled, true);
		}
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("Exit-grace timeout skips futile tree kill on already-exited wrapper PID, destroys lingering pipes, and preserves non-zero exit failures", async () => {
	const root = makeTempRoot("lh-agy-exit-grace-");
	try {
		const oauthUrl =
			"https://accounts.google.com/o/oauth2/auth?response_type=code&client_id=test&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=exit-grace-state";

		for (const scenario of [
			{ name: "waiting-nonzero", exitCode: 1, submitBeforeExit: false },
			{ name: "verifying-nonzero", exitCode: 1, submitBeforeExit: true },
			{ name: "zero-signed-in", exitCode: 0, submitBeforeExit: false },
		]) {
			const events: string[] = [];
			const treeKillPids: number[] = [];
			let fakeChild:
				| (EventEmitter & {
						stdin: PassThrough;
						stdout: PassThrough;
						stderr: PassThrough;
						exitCode: number | null;
						signalCode: NodeJS.Signals | null;
						pid: number;
						unrefCalled: boolean;
						kill: () => boolean;
						unref: () => void;
				  })
				| null = null;

			const fakeSpawn = (() => {
				const emitter = new EventEmitter() as NonNullable<typeof fakeChild>;
				emitter.stdin = new PassThrough();
				emitter.stdout = new PassThrough();
				emitter.stderr = new PassThrough();
				const origStdoutDestroy = emitter.stdout.destroy.bind(emitter.stdout);
				emitter.stdout.destroy = ((...args: Parameters<PassThrough["destroy"]>) => {
					events.push("stdout:destroy");
					return origStdoutDestroy(...args);
				}) as PassThrough["destroy"];
				emitter.exitCode = null;
				emitter.signalCode = null;
				emitter.pid = 61_000 + scenario.exitCode;
				emitter.unrefCalled = false;
				emitter.unref = () => {
					emitter.unrefCalled = true;
				};
				emitter.kill = () => {
					events.push("wrapper:kill");
					return true;
				};
				fakeChild = emitter;
				queueMicrotask(() => {
					emitter.stdout.write(`  ${oauthUrl}\n`);
				});
				return emitter;
			}) as unknown as NonNullable<Parameters<typeof createAntigravityAuthManager>[0]>["spawnProcess"];

			const mgr = createAntigravityAuthManager({
				authFile: path.join(root, scenario.name, "auth.json"),
				dataDir: path.join(root, scenario.name, "data"),
				homeDir: root,
				platform: "win32",
				env: { COMSPEC: "C:\\Windows\\System32\\cmd.exe", PATH: "C:\\Windows\\System32" },
				cleanupGraceMs: 40,
				isSignedIn: () => scenario.exitCode === 0,
				spawnProcess: fakeSpawn,
				killProcessTree: async (pid) => {
					treeKillPids.push(pid);
					events.push("tree-kill:start");
				},
			});

			const started = await mgr.startAuth(
				fakeRuntime({ executablePath: "C:\\Program Files\\Antigravity\\agy.cmd", args: ["acp"] }),
			);
			assert.equal(started.phase, "waiting");

			if (scenario.submitBeforeExit) {
				// Submit a valid code so the attempt enters "verifying", then wrapper exits non-zero with lingering pipes.
				const submitPromise = mgr.submitCode("valid-code-123", started.attemptId!);
				fakeChild!.stderr.write("OAuth token exchange failed\n");
				fakeChild!.exitCode = scenario.exitCode;
				fakeChild!.emit("exit", scenario.exitCode, null);
				const submitState = await submitPromise;
				assert.equal(submitState.phase, "failed");
				assert.match(submitState.error ?? "", /code 1|OAuth token exchange failed/i);
			} else {
				// Wrapper exits while descendant keeps stdout/stderr open (no "close" event).
				fakeChild!.exitCode = scenario.exitCode;
				fakeChild!.emit("exit", scenario.exitCode, null);
				await mgr.waitForIdle();
			}
			events.push("settled");

			assert.deepEqual(treeKillPids, [], "must NOT run futile killProcessTree on an already-exited wrapper PID");
			assert.deepEqual(events, ["stdout:destroy", "settled"]);
			assert.equal(fakeChild!.stdin.destroyed, true);
			assert.equal(fakeChild!.stdout.destroyed, true);
			assert.equal(fakeChild!.stderr.destroyed, true);
			assert.equal(fakeChild!.unrefCalled, true);
			assert.equal(mgr.getState().phase, scenario.exitCode === 0 ? "succeeded" : "failed");
			if (scenario.exitCode !== 0) {
				assert.match(mgr.getState().error ?? "", /code 1/i);
			}
		}
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("Overall OAuth timeout cleans up the process tree before destroying streams and settling", async () => {
	const root = makeTempRoot("lh-agy-oauth-timeout-");
	const keepAlive = setInterval(() => {}, 50);
	try {
		const oauthUrl =
			"https://accounts.google.com/o/oauth2/auth?response_type=code&client_id=test&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=timeout-state";
		const events: string[] = [];
		const killedPids: number[] = [];
		let capturedRunCwd: string | null = null;
		let fakeChild:
			| (EventEmitter & {
					stdin: PassThrough;
					stdout: PassThrough;
					stderr: PassThrough;
					exitCode: number | null;
					signalCode: NodeJS.Signals | null;
					pid: number;
					unrefCalled: boolean;
					kill: () => boolean;
					unref: () => void;
			  })
			| null = null;

		const fakeSpawn = ((_cmd: string, _args: readonly string[], opts: { cwd?: string }) => {
			capturedRunCwd = opts.cwd ?? null;
			const emitter = new EventEmitter() as NonNullable<typeof fakeChild>;
			emitter.stdin = new PassThrough();
			emitter.stdout = new PassThrough();
			emitter.stderr = new PassThrough();
			const origStdoutDestroy = emitter.stdout.destroy.bind(emitter.stdout);
			emitter.stdout.destroy = ((...args: Parameters<PassThrough["destroy"]>) => {
				events.push("stdout:destroy");
				return origStdoutDestroy(...args);
			}) as PassThrough["destroy"];
			emitter.exitCode = null;
			emitter.signalCode = null;
			emitter.pid = 72_727;
			emitter.unrefCalled = false;
			emitter.unref = () => {
				emitter.unrefCalled = true;
			};
			emitter.kill = () => {
				events.push("wrapper:kill");
				if (emitter.exitCode === null) {
					emitter.exitCode = 1;
					emitter.emit("exit", 1, null);
					emitter.emit("close", 1, null);
				}
				return true;
			};
			fakeChild = emitter;
			queueMicrotask(() => {
				emitter.stdout.write(`  ${oauthUrl}\n`);
			});
			return emitter;
		}) as unknown as NonNullable<Parameters<typeof createAntigravityAuthManager>[0]>["spawnProcess"];

		const mgr = createAntigravityAuthManager({
			authFile: path.join(root, "auth.json"),
			dataDir: path.join(root, "data"),
			homeDir: root,
			platform: "win32",
			env: { COMSPEC: "C:\\Windows\\System32\\cmd.exe", PATH: "C:\\Windows\\System32" },
			oauthTimeoutMs: 60,
			cleanupGraceMs: 40,
			spawnProcess: fakeSpawn,
			killProcessTree: async (pid) => {
				killedPids.push(pid);
				events.push("tree-kill:start");
				assert.equal(fakeChild!.stdout.destroyed, false);
				await new Promise((r) => setTimeout(r, 20));
				events.push("tree-kill:end");
			},
		});

		const started = await mgr.startAuth(
			fakeRuntime({ executablePath: "C:\\Program Files\\Antigravity\\agy.cmd", args: ["acp"] }),
		);
		assert.equal(started.phase, "waiting");

		await mgr.waitForIdle();
		events.push("settled");

		const finalState = mgr.getState();
		assert.equal(finalState.phase, "failed");
		assert.match(finalState.error ?? "", /timed out/i);
		assert.deepEqual(killedPids, [72_727]);
		assert.deepEqual(events, ["tree-kill:start", "tree-kill:end", "wrapper:kill", "stdout:destroy", "settled"]);
		assert.equal(fakeChild!.stdin.destroyed, true);
		assert.equal(fakeChild!.stdout.destroyed, true);
		assert.equal(fakeChild!.stderr.destroyed, true);
		assert.equal(fakeChild!.unrefCalled, true);
		assert.ok(capturedRunCwd, "spawn should receive runDir/cwd");
		assert.equal(fs.existsSync(path.dirname(capturedRunCwd)), false, "runDir must be removed after timeout cleanup");
	} finally {
		clearInterval(keepAlive);
		fs.rmSync(root, { recursive: true, force: true });
	}
});
