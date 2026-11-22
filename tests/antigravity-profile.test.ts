import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test, type TestContext } from "node:test";
import { spawnAcpClient } from "../src/agent/antigravity/acp-client.ts";
import { ANTIGRAVITY_DEFAULT_SSH_CONNECTION } from "../src/agent/antigravity/constants.ts";
import {
	antigravityActiveSessionsDirPath,
	antigravityAuthStateFilePath,
	antigravityCliTokenFilePath,
	antigravityInFlightDirPath,
	antigravityKeyringUnavailablePath,
	antigravityProfileSettingsPath,
	buildAntigravityEnvironment,
	deleteAntigravityTokenFile,
	ensureAntigravityProfile,
	isAntigravityProfileSignedIn,
	isLivePid,
	readCrossProcessAntigravityOwnership,
	removeAntigravitySessionFiles,
	resolveAntigravityProfileDir,
	sweepUnassignedAntigravitySessionFiles,
	touchAntigravityKeyringUnavailable,
} from "../src/agent/antigravity/profile.ts";

const FAKE_ACP = path.resolve(import.meta.dirname, "fixtures", "antigravity", "fake-acp.mjs");

function makeTempDir(t: TestContext, prefix = "lh-agy-prof-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("Review Focus #2: buildAntigravityEnvironment strips mixed-case forbidden vars, enforces AGY_CLI_DISABLE_AUTO_UPDATE=1, handles win32 TEMP/TMP, Linux SSL_CERT_DIR, and acp vs login SSH_CONNECTION/DISPLAY", () => {
	const dirtyEnv: Record<string, string | undefined> = {
		PATH: "/usr/bin",
		gemini_api_key: "secret-lower",
		Google_Cloud_Project: "secret-mixed",
		AGY_CLI_DISABLE_AUTO_UPDATE: "0",
		agy_cli_disable_auto_update: "false",
		AGY_ACP_FORCE_FILE_STORAGE: "1",
		ELECTRON_RUN_AS_NODE: "1",
		PYTHONUNBUFFERED: "1",
		SSH_CLIENT: "1.2.3.4 100 22",
		ssh_tty: "/dev/pts/1",
		DISPLAY: ":0",
		wayland_display: "wayland-0",
		temp: "C:\\OldTemp",
		Tmp: "C:\\OldTmp",
		TmpDir: "/tmp/inherited-tmpdir",
	};

	// 1. Default mode="acp" on Linux: strips mixed-case keys, injects AGY_CLI_DISABLE_AUTO_UPDATE=1 and fallback SSH_CONNECTION
	const linuxAcp = buildAntigravityEnvironment({
		baseEnv: dirtyEnv,
		geminiHome: "/tmp/prof",
		tempDir: "/tmp/run-tmp",
		platform: "linux",
		fileExists: (p) => p === "/etc/ssl/certs/ca-certificates.crt",
	});
	assert.equal(linuxAcp.gemini_api_key, undefined);
	assert.equal(linuxAcp.Google_Cloud_Project, undefined);
	assert.equal(linuxAcp.agy_cli_disable_auto_update, undefined);
	assert.equal(linuxAcp.AGY_CLI_DISABLE_AUTO_UPDATE, "1");
	assert.equal(linuxAcp.AGY_ACP_FORCE_FILE_STORAGE, undefined);
	assert.equal(linuxAcp.ELECTRON_RUN_AS_NODE, undefined);
	assert.equal(linuxAcp.PYTHONUNBUFFERED, undefined);
	assert.equal(linuxAcp.SSH_CLIENT, undefined);
	assert.equal(linuxAcp.ssh_tty, undefined);
	assert.equal(linuxAcp.SSH_CONNECTION, ANTIGRAVITY_DEFAULT_SSH_CONNECTION);
	assert.equal(linuxAcp.TMPDIR, "/tmp/run-tmp");
	assert.equal(linuxAcp.SSL_CERT_FILE, "/etc/ssl/certs/ca-certificates.crt");

	// Preserves existing SSH_CONNECTION (even mixed-case) on mode="acp"
	const preserveSsh = buildAntigravityEnvironment({
		baseEnv: { PATH: "/usr/bin", ssh_connection: "alias", SSH_CONNECTION: "10.0.0.2 50000 10.0.0.1 22" },
		geminiHome: "/tmp/prof",
		tempDir: "/tmp/run-tmp",
		platform: "linux",
	});
	assert.equal(preserveSsh.ssh_connection, undefined);
	assert.equal(preserveSsh.SSH_CONNECTION, "10.0.0.2 50000 10.0.0.1 22");

	// Respects existing Linux SSL_CERT_DIR without overriding SSL_CERT_FILE
	const withCertDir = buildAntigravityEnvironment({
		baseEnv: { PATH: "/usr/bin", SSL_CERT_DIR: "/custom/certs" },
		geminiHome: "/tmp/prof",
		tempDir: "/tmp/run-tmp",
		platform: "linux",
		fileExists: () => true,
	});
	assert.equal(withCertDir.SSL_CERT_DIR, "/custom/certs");
	assert.equal(withCertDir.SSL_CERT_FILE, undefined);

	// 2. mode="login": strips DISPLAY, WAYLAND_DISPLAY, and SSH_CONNECTION case-insensitively
	const loginEnv = buildAntigravityEnvironment({
		baseEnv: { ...dirtyEnv, SSH_CONNECTION: "1.2.3.4 1 5.6.7.8 22" },
		geminiHome: "/tmp/prof",
		tempDir: "/tmp/run-tmp",
		mode: "login",
		platform: "linux",
	});
	assert.equal(loginEnv.DISPLAY, undefined);
	assert.equal(loginEnv.wayland_display, undefined);
	assert.equal(loginEnv.SSH_CONNECTION, undefined);
	assert.equal(loginEnv.AGY_CLI_DISABLE_AUTO_UPDATE, "1");

	// 3. Windows: strips mixed-case temp/Tmp and sets canonical TEMP + TMP (no TMPDIR)
	const winEnv = buildAntigravityEnvironment({
		baseEnv: dirtyEnv,
		geminiHome: "C:\\lh\\profile",
		tempDir: "C:\\lh\\tmp",
		platform: "win32",
	});
	assert.equal(winEnv.temp, undefined);
	assert.equal(winEnv.Tmp, undefined);
	assert.equal(winEnv.TEMP, "C:\\lh\\tmp");
	assert.equal(winEnv.TMP, "C:\\lh\\tmp");
	assert.equal(winEnv.TmpDir, undefined);
	assert.equal(winEnv.TMPDIR, undefined);
});

test("deleteAntigravityTokenFile removes antigravity-oauth-token and cache/acp-auth-state.json while keeping keyring marker refreshable", (t) => {
	const root = makeTempDir(t);
	const authFile = path.join(root, "secrets", "auth.json");
	const profileDir = ensureAntigravityProfile({ authFile, homeDir: root });
	const tokenPath = antigravityCliTokenFilePath(profileDir);
	const authStatePath = antigravityAuthStateFilePath(profileDir);

	fs.writeFileSync(tokenPath, JSON.stringify({ access_token: "tok" }), { mode: 0o600 });
	fs.mkdirSync(path.dirname(authStatePath), { recursive: true, mode: 0o700 });
	fs.writeFileSync(authStatePath, JSON.stringify({ method: "oauth-personal" }), { mode: 0o600 });

	assert.equal(isAntigravityProfileSignedIn({ profileDir }), true);
	assert.equal(deleteAntigravityTokenFile({ profileDir }), true);
	assert.equal(fs.existsSync(tokenPath), false);
	assert.equal(fs.existsSync(authStatePath), false);
	assert.equal(isAntigravityProfileSignedIn({ profileDir }), false);

	touchAntigravityKeyringUnavailable(profileDir);
	assert.equal(fs.existsSync(antigravityKeyringUnavailablePath(profileDir)), true);
});

test("Review Focus #3: removeAntigravitySessionFiles removes session db/wal/shm/journal/meta/brain/annotations without following symlinks or accepting unsafe sessionIds", (t) => {
	const root = makeTempDir(t);
	const authFile = path.join(root, "secrets", "auth.json");
	const profileDir = ensureAntigravityProfile({ authFile, homeDir: root });
	const acpDir = path.join(profileDir, "antigravity-acp");
	const convDir = path.join(acpDir, "conversations");
	const brainDir = path.join(acpDir, "brain");
	const annDir = path.join(acpDir, "annotations");
	fs.mkdirSync(convDir, { recursive: true });
	fs.mkdirSync(brainDir, { recursive: true });
	fs.mkdirSync(annDir, { recursive: true });

	// 1. Valid disposable session artifacts are cleaned up completely
	const sid = "sess_123-abc";
	const disposableCwd = path.join(root, "run-cwd");
	fs.mkdirSync(disposableCwd, { recursive: true });
	for (const ext of [".db", ".db-wal", ".db-shm", ".db-journal"]) {
		fs.writeFileSync(path.join(convDir, `${sid}${ext}`), "data");
	}
	fs.writeFileSync(path.join(convDir, `${sid}.meta`), JSON.stringify({ cwd: disposableCwd }));
	fs.mkdirSync(path.join(brainDir, sid), { recursive: true });
	fs.writeFileSync(path.join(brainDir, sid, "notes.md"), "scratch");
	fs.writeFileSync(path.join(annDir, `${sid}.pbtxt`), "ann");

	// Unrelated session must survive
	fs.writeFileSync(path.join(convDir, "other-sess.db"), "keep");

	removeAntigravitySessionFiles(profileDir, sid, { expectedCwd: disposableCwd });
	for (const ext of [".db", ".db-wal", ".db-shm", ".db-journal", ".meta"]) {
		assert.equal(fs.existsSync(path.join(convDir, `${sid}${ext}`)), false, `${ext} must be deleted`);
	}
	assert.equal(fs.existsSync(path.join(brainDir, sid)), false);
	assert.equal(fs.existsSync(path.join(annDir, `${sid}.pbtxt`)), false);
	assert.equal(fs.existsSync(path.join(convDir, "other-sess.db")), true);

	// 2. Mismatched .meta cwd aborts deletion
	const foreignSid = "sess-foreign";
	fs.writeFileSync(path.join(convDir, `${foreignSid}.db`), "foreign");
	fs.writeFileSync(path.join(convDir, `${foreignSid}.meta`), JSON.stringify({ cwd: "/some/other/workspace" }));
	removeAntigravitySessionFiles(profileDir, foreignSid, { expectedCwd: disposableCwd });
	assert.equal(fs.existsSync(path.join(convDir, `${foreignSid}.db`)), true);

	// 3. Invalid/traversal sessionIds are rejected silently without deleting external files
	const outsideCanary = path.join(root, "outside-canary.db");
	fs.writeFileSync(outsideCanary, "do-not-delete");
	removeAntigravitySessionFiles(profileDir, "../../outside-canary");
	removeAntigravitySessionFiles(profileDir, "a/b");
	removeAntigravitySessionFiles(profileDir, "");
	assert.equal(fs.existsSync(outsideCanary), true);

	// 4. Symlinks inside conversations/ or brain/ are NEVER followed or deleted outside profileDir
	const externalFile = path.join(root, "external-target.txt");
	const externalDir = path.join(root, "external-dir");
	fs.writeFileSync(externalFile, "precious");
	fs.mkdirSync(externalDir, { recursive: true });
	fs.writeFileSync(path.join(externalDir, "keep.txt"), "precious");

	fs.symlinkSync(externalFile, path.join(convDir, "sess-sym.db"));
	fs.symlinkSync(externalDir, path.join(brainDir, "sess-sym"), process.platform === "win32" ? "junction" : "dir");

	removeAntigravitySessionFiles(profileDir, "sess-sym");
	assert.equal(fs.readFileSync(externalFile, "utf8"), "precious");
	assert.equal(fs.readFileSync(path.join(externalDir, "keep.txt"), "utf8"), "precious");
});


test("cleanup refuses symlinked profile and cache directories", (t) => {
	const root = makeTempDir(t);
	const profile = path.join(root, "profile");
	const external = path.join(root, "external");
	fs.mkdirSync(path.join(profile, "antigravity-acp", "conversations"), { recursive: true });
	fs.mkdirSync(external);
	const session = path.join(profile, "antigravity-acp", "conversations", "session.db");
	fs.writeFileSync(session, "keep");
	const alias = path.join(root, "alias");
	fs.symlinkSync(profile, alias, "dir");
	removeAntigravitySessionFiles(alias + path.sep, "session");
	assert.equal(fs.readFileSync(session, "utf8"), "keep");
	const token = path.join(external, "acp-auth-state.json");
	fs.writeFileSync(token, "keep");
	fs.symlinkSync(external, path.join(profile, "antigravity-acp", "cache"), "dir");
	deleteAntigravityTokenFile({ profileDir: profile });
	assert.equal(fs.readFileSync(token, "utf8"), "keep");
});

test("logout rejects a trailing-slash symlinked profile", (t) => {
 const root = makeTempDir(t);
 const profile = path.join(root, "profile");
 fs.mkdirSync(path.join(profile, "antigravity-acp"), { recursive: true });
 const token = antigravityCliTokenFilePath(profile);
 fs.writeFileSync(token, "keep");
 const alias = path.join(root, "alias");
 fs.symlinkSync(profile, alias, "dir");
 deleteAntigravityTokenFile({ profileDir: alias + path.sep });
 assert.equal(fs.readFileSync(token, "utf8"), "keep");
});

test("logout unlinks a symlinked token without touching its target", (t) => {
 const root = makeTempDir(t);
 const profile = path.join(root, "profile");
 fs.mkdirSync(path.join(profile, "antigravity-acp"), { recursive: true });
 const external = path.join(root, "external");
 const tokenJson = JSON.stringify({ access_token: "tok" });
 fs.writeFileSync(external, tokenJson);
 const token = antigravityCliTokenFilePath(profile);
 fs.symlinkSync(external, token);
 assert.equal(isAntigravityProfileSignedIn({ profileDir: profile }), true);
 assert.equal(deleteAntigravityTokenFile({ profileDir: profile }), true);
 assert.equal(isAntigravityProfileSignedIn({ profileDir: profile }), false);
 assert.equal(fs.existsSync(token), false);
 assert.equal(fs.readFileSync(external, "utf8"), tokenJson);
});

test("ensureAntigravityProfile rejects config/skills symlinks using lexical prefix or intermediate symlinks resolving outside ~/.gemini/", (t) => {
	const root = makeTempDir(t);
	const linkType = process.platform === "win32" ? "junction" : "dir";

	// Case A: lexical path prefix under ~/.gemini/config/skills-outside
	{
		const customHome = path.join(root, "home-prefix");
		const expectedSkills = path.join(customHome, ".gemini", "config", "skills");
		const prefixSibling = path.join(customHome, ".gemini", "config", "skills-outside");
		fs.mkdirSync(expectedSkills, { recursive: true });
		fs.mkdirSync(prefixSibling, { recursive: true });

		const authFile = path.join(root, "case-prefix", "auth.json");
		const profileDir = resolveAntigravityProfileDir({ authFile });
		fs.mkdirSync(path.join(profileDir, "config"), { recursive: true });
		fs.symlinkSync(prefixSibling, path.join(profileDir, "config", "skills"), linkType);

		assert.throws(() => ensureAntigravityProfile({ authFile, homeDir: customHome }), /symlink/i);
		assert.equal(fs.existsSync(antigravityProfileSettingsPath(profileDir)), false);
	}

	// Case B: intermediate symlink inside ~/.gemini/config/ resolving outside ~/.gemini/
	{
		const customHome = path.join(root, "home-intermediate");
		const expectedSkills = path.join(customHome, ".gemini", "config", "skills");
		const outsideDir = path.join(root, "outside-target");
		fs.mkdirSync(expectedSkills, { recursive: true });
		fs.mkdirSync(outsideDir, { recursive: true });
		const bounceLink = path.join(customHome, ".gemini", "config", "bounce");
		fs.symlinkSync(outsideDir, bounceLink, linkType);

		const authFile = path.join(root, "case-intermediate", "auth.json");
		const profileDir = resolveAntigravityProfileDir({ authFile });
		fs.mkdirSync(path.join(profileDir, "config"), { recursive: true });
		fs.symlinkSync(bounceLink, path.join(profileDir, "config", "skills"), linkType);

		assert.throws(() => ensureAntigravityProfile({ authFile, homeDir: customHome }), /symlink/i);
		assert.equal(fs.existsSync(antigravityProfileSettingsPath(profileDir)), false);
	}

	// Case C: intermediate symlink at ~/.gemini/config pointing outside ~/.gemini/
	{
		const customHome = path.join(root, "home-escape-parent");
		const outsideConfig = path.join(root, "outside-config");
		fs.mkdirSync(path.join(customHome, ".gemini"), { recursive: true });
		fs.mkdirSync(path.join(outsideConfig, "skills"), { recursive: true });
		fs.symlinkSync(outsideConfig, path.join(customHome, ".gemini", "config"), linkType);

		const authFile = path.join(root, "case-escape-parent", "auth.json");
		const profileDir = resolveAntigravityProfileDir({ authFile });
		fs.mkdirSync(path.join(profileDir, "config"), { recursive: true });
		fs.symlinkSync(path.join(customHome, ".gemini", "config", "skills"), path.join(profileDir, "config", "skills"), linkType);

		assert.throws(() => ensureAntigravityProfile({ authFile, homeDir: customHome }), /symlink/i);
		assert.equal(fs.existsSync(antigravityProfileSettingsPath(profileDir)), false);
	}
});

test("rejects skills links with dot-dot after an intermediate symlink", (t) => {
	if (process.platform === "win32") return t.skip("POSIX symlink traversal semantics");
	const root = makeTempDir(t);
	const homeDir = path.join(root, "home");
	const config = path.join(homeDir, ".gemini", "config");
	const outside = path.join(root, "outside");
	fs.mkdirSync(path.join(config, "skills"), { recursive: true });
	fs.mkdirSync(path.join(outside, "subdir"), { recursive: true });
	fs.mkdirSync(path.join(outside, "skills"), { recursive: true });
	const intermediate = path.join(config, "bounce");
	fs.symlinkSync(path.join(outside, "subdir"), intermediate, "dir");
	const authFile = path.join(root, "case-dotdot", "auth.json");
	const profileDir = resolveAntigravityProfileDir({ authFile });
	fs.mkdirSync(path.join(profileDir, "config"), { recursive: true });
	fs.symlinkSync(`${intermediate}/../skills`, path.join(profileDir, "config", "skills"), "dir");
	assert.throws(() => ensureAntigravityProfile({ authFile, homeDir }), /symlink/i);
	assert.equal(fs.existsSync(antigravityProfileSettingsPath(profileDir)), false);
});

test("Moving/deleting ~/.gemini/skills after ensureAntigravityProfile leaves keyring touch working and cleanly unlinks stale app symlinks", (t) => {
	const root = makeTempDir(t);
	const customHome = path.join(root, "custom-home");
	const rootSkills = path.join(customHome, ".gemini", "skills");
	const configSkills = path.join(customHome, ".gemini", "config", "skills");
	fs.mkdirSync(rootSkills, { recursive: true });
	fs.mkdirSync(configSkills, { recursive: true });

	const authFile = path.join(root, "secrets", "auth.json");
	const profileDir = ensureAntigravityProfile({ authFile, homeDir: customHome });
	assert.equal(fs.lstatSync(path.join(profileDir, "skills")).isSymbolicLink(), true);
	assert.equal(fs.lstatSync(path.join(profileDir, "config", "skills")).isSymbolicLink(), true);

	// Delete user's ~/.gemini skills directories so profile symlinks become dangling.
	fs.rmSync(rootSkills, { recursive: true, force: true });
	fs.rmSync(configSkills, { recursive: true, force: true });

	// touchAntigravityKeyringUnavailable must NOT fail when skills links are dangling.
	assert.doesNotThrow(() => touchAntigravityKeyringUnavailable(profileDir));

	// Re-running ensureAntigravityProfile cleanly unlinks stale app-created symlinks inside ~/.gemini.
	assert.equal(ensureAntigravityProfile({ authFile, homeDir: customHome }), profileDir);
	assert.throws(() => fs.lstatSync(path.join(profileDir, "skills")), { code: "ENOENT" });
	assert.throws(() => fs.lstatSync(path.join(profileDir, "config", "skills")), { code: "ENOENT" });

	// A dangling symlink pointing OUTSIDE ~/.gemini must still be rejected and never silently unlinked.
	const outsideDangling = path.join(root, "nonexistent-outside");
	const configSkillsLink = path.join(profileDir, "config", "skills");
	fs.symlinkSync(outsideDangling, configSkillsLink, process.platform === "win32" ? "junction" : "dir");
	assert.throws(() => ensureAntigravityProfile({ authFile, homeDir: customHome }), /symlink/i);
	assert.equal(fs.lstatSync(configSkillsLink).isSymbolicLink(), true);
});

test("Profile created with custom homeDir works cleanly with touchAntigravityKeyringUnavailable and spawnAcpClient using default os.homedir()", async (t) => {
	const root = makeTempDir(t);
	const customHome = path.join(root, "isolated-home");
	fs.mkdirSync(path.join(customHome, ".gemini", "skills"), { recursive: true });
	fs.mkdirSync(path.join(customHome, ".gemini", "config", "skills"), { recursive: true });

	const authFile = path.join(root, "secrets", "auth.json");
	const profileDir = ensureAntigravityProfile({ authFile, homeDir: customHome });
	assert.equal(fs.lstatSync(path.join(profileDir, "skills")).isSymbolicLink(), true);
	assert.equal(fs.lstatSync(path.join(profileDir, "config", "skills")).isSymbolicLink(), true);

	// Uses default os.homedir() (distinct from customHome) — must succeed cleanly.
	assert.doesNotThrow(() => touchAntigravityKeyringUnavailable(profileDir));

	const cwd = path.join(root, "cwd");
	const tempDir = path.join(root, "tmp");
	fs.mkdirSync(cwd, { recursive: true });
	fs.mkdirSync(tempDir, { recursive: true });
	const env = buildAntigravityEnvironment({
		baseEnv: process.env,
		geminiHome: profileDir,
		tempDir,
		mode: "acp",
	});
	const client = spawnAcpClient({
		cwd,
		env,
		profileDir,
		runtime: {
			executablePath: FAKE_ACP,
			args: ["acp"],
			version: "1.5.13",
		},
	});
	try {
		const init = await client.initialize(5_000);
		assert.ok(init);
	} finally {
		await client.close();
	}
});

test("cross-process ownership markers prune dead-PID markers safely and refuse symlinks inside cache/ without following them", (t) => {
	const root = makeTempDir(t, "lh-agy-xproc-markers-");
	const authFile = path.join(root, "secrets", "auth.json");
	const profileDir = ensureAntigravityProfile({ authFile, homeDir: root });
	const acpDir = path.join(profileDir, "antigravity-acp");
	const convDir = path.join(acpDir, "conversations");
	const inflightDir = antigravityInFlightDirPath(profileDir);
	const activeDir = antigravityActiveSessionsDirPath(profileDir);
	fs.mkdirSync(convDir, { recursive: true });
	fs.mkdirSync(inflightDir, { recursive: true });
	fs.mkdirSync(activeDir, { recursive: true });

	// Obtain a guaranteed-dead PID by spawning and reaping a short-lived child process.
	const deadChild = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
	const deadPid = deadChild.pid!;
	assert.equal(isLivePid(process.pid), true);
	assert.equal(isLivePid(deadPid), false);

	const staleInFlight = path.join(inflightDir, `${deadPid}-deadnonce.json`);
	const staleActive = path.join(activeDir, "dead-sess.json");
	fs.writeFileSync(staleInFlight, JSON.stringify({ pid: deadPid, nonce: "deadnonce" }));
	fs.writeFileSync(staleActive, JSON.stringify({ pid: deadPid, nonce: "deadnonce" }));
	fs.writeFileSync(path.join(convDir, "dead-sess.db"), "orphan");

	// Dead-PID markers must be pruned and must not block sweeping the orphaned session.
	sweepUnassignedAntigravitySessionFiles(profileDir, {
		preExistingSessionIds: new Set(),
		allowNewSessionSweep: true,
	});
	assert.equal(fs.existsSync(staleInFlight), false, "dead-PID inflight marker must be pruned");
	assert.equal(fs.existsSync(staleActive), false, "dead-PID active marker must be pruned");
	assert.equal(fs.existsSync(path.join(convDir, "dead-sess.db")), false, "orphaned session must be swept");

	// Symlink inside lh-active-sessions must never be followed or unlinked, and must disable snapshot-diff safely.
	const externalTarget = path.join(root, "external-secret.json");
	fs.writeFileSync(externalTarget, JSON.stringify({ pid: deadPid, nonce: "ext" }));
	fs.symlinkSync(externalTarget, path.join(activeDir, "sym-sess.json"));
	fs.writeFileSync(path.join(convDir, "other-sess.db"), "keep-when-unsafe");

	const ownership = readCrossProcessAntigravityOwnership(profileDir);
	assert.equal(ownership.unsafeBoundary, true);
	assert.equal(fs.existsSync(externalTarget), true);
	assert.equal(fs.lstatSync(path.join(activeDir, "sym-sess.json")).isSymbolicLink(), true);

	sweepUnassignedAntigravitySessionFiles(profileDir, {
		preExistingSessionIds: new Set(),
		allowNewSessionSweep: true,
	});
	assert.equal(fs.existsSync(path.join(convDir, "other-sess.db")), true, "unsafe symlink boundary must skip snapshot-diff");
	assert.equal(fs.readFileSync(externalTarget, "utf8"), JSON.stringify({ pid: deadPid, nonce: "ext" }));
});
