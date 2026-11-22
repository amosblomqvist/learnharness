import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { AUTH_FILE, PATHS } from "../../../config.ts";
import { externalCliEnv } from "../../core/auth-env.ts";
import {
	ANTIGRAVITY_DEFAULT_SSH_CONNECTION,
	ANTIGRAVITY_ENV_STRIP_KEYS_UPPER,
	ANTIGRAVITY_LOGIN_STRIP_KEYS_UPPER,
	ANTIGRAVITY_PROFILE_DIRNAME,
	LINUX_CA_BUNDLE_PATHS,
} from "./constants.ts";

function defaultFileExists(filePath: string): boolean {
	try {
		return fs.statSync(filePath).isFile();
	} catch {
		return false;
	}
}

function writeFileAtomic(filePath: string, content: string, mode = 0o600): void {
	const dir = path.dirname(filePath);
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}.${randomBytes(6).toString("hex")}`;
	fs.writeFileSync(tmp, content, { encoding: "utf8", mode, flag: "wx" });
	fs.renameSync(tmp, filePath);
}

function stripTrailingSeparators(targetPath: string, platform: NodeJS.Platform = process.platform): string {
	const pathMod = platform === "win32" ? path.win32 : path.posix;
	const root = pathMod.parse(targetPath).root;
	const trailingSepRe = platform === "win32" ? /[\\/]+$/ : /\/+$/;
	const stripped = targetPath.replace(trailingSepRe, "");
	return stripped.length < root.length ? root : stripped || targetPath;
}

function lstatOptional(targetPath: string): fs.Stats | null {
	try {
		return fs.lstatSync(targetPath);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") {
			return null;
		}
		throw err;
	}
}

function assertOptionalRealDirectory(dirPath: string, label: string, platform: NodeJS.Platform): boolean {
	const target = stripTrailingSeparators(dirPath, platform);
	const stat = lstatOptional(target);
	if (!stat) return false;
	if (stat.isSymbolicLink() || !stat.isDirectory()) {
		throw new Error(`Antigravity ${label} must be a real, non-symlink directory.`);
	}
	return true;
}

function assertOptionalRealFile(filePath: string, label: string, platform: NodeJS.Platform): void {
	const target = stripTrailingSeparators(filePath, platform);
	const stat = lstatOptional(target);
	if (!stat) return;
	if (stat.isSymbolicLink() || !stat.isFile()) {
		throw new Error(`Antigravity ${label} must be a real, non-symlink file.`);
	}
}

function isPathInsideDir(candidatePath: string, rootDir: string, platform: NodeJS.Platform): boolean {
	const resolvedCandidate = stripTrailingSeparators(path.resolve(candidatePath), platform);
	const resolvedRoot = stripTrailingSeparators(path.resolve(rootDir), platform);
	const rel = path.relative(resolvedRoot, resolvedCandidate);
	return rel.length > 0 && !/^\.\.(?:[\\/]|$)/.test(rel) && !path.isAbsolute(rel);
}

function isSafeRealSkillsSource(src: string, geminiRoot: string, platform: NodeJS.Platform): boolean {
	const stat = lstatOptional(stripTrailingSeparators(src, platform));
	if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return false;
	try {
		const realSrc = fs.realpathSync.native(src);
		const realGeminiRoot = fs.realpathSync.native(geminiRoot);
		return isPathInsideDir(realSrc, realGeminiRoot, platform);
	} catch {
		return false;
	}
}

function inspectExistingSkillLink(
	linkPath: string,
	expectedSource: string,
	geminiRoot: string,
	label: string,
	platform: NodeJS.Platform,
): "ok" | "unlink" {
	const target = stripTrailingSeparators(linkPath, platform);
	const stat = lstatOptional(target);
	if (!stat) return "ok";

	if (!stat.isSymbolicLink()) {
		if (!stat.isDirectory()) {
			throw new Error(`Antigravity ${label} must be a real, non-symlink directory.`);
		}
		return "ok";
	}

	let rawLink: string;
	try {
		rawLink = fs.readlinkSync(target);
	} catch {
		throw new Error(`Antigravity ${label} must be a real, non-symlink directory.`);
	}
	const lexicalTarget = stripTrailingSeparators(path.resolve(path.dirname(target), rawLink), platform);
	const resolvedExpected = stripTrailingSeparators(path.resolve(expectedSource), platform);
	const expectedIsRealDir = isSafeRealSkillsSource(expectedSource, geminiRoot, platform);

	let realLink: string | null = null;
	let isDangling = false;
	try {
		realLink = fs.realpathSync.native(target);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") {
			isDangling = true;
		} else {
			throw new Error(`Antigravity ${label} symlink could not be resolved safely.`);
		}
	}

	if (!expectedIsRealDir || isDangling) {
		if (!isPathInsideDir(lexicalTarget, geminiRoot, platform)) {
			throw new Error(`Antigravity ${label} must be a real, non-symlink directory.`);
		}
		if (!isDangling && realLink !== null) {
			let realGeminiRoot: string | null = null;
			try {
				realGeminiRoot = fs.realpathSync.native(geminiRoot);
			} catch {
				realGeminiRoot = null;
			}
			if (
				!realGeminiRoot ||
				!isPathInsideDir(realLink, realGeminiRoot, platform) ||
				lexicalTarget !== resolvedExpected
			) {
				throw new Error(`Antigravity ${label} symlink resolves outside the expected skills directory.`);
			}
		}
		return "unlink";
	}

	let realExpected: string;
	try {
		realExpected = fs.realpathSync.native(expectedSource);
	} catch {
		throw new Error(`Antigravity ${label} symlink could not be resolved safely.`);
	}
	if (realLink !== realExpected) {
		throw new Error(`Antigravity ${label} symlink resolves outside the expected skills directory.`);
	}
	return "ok";
}

/** Validates that `profileDir` and every existing core directory/file in its
 *  `antigravity-acp`, `config`, and `antigravity-cli` boundaries are real
 *  (non-symlink) directories or regular files. Optional skills symlinks are
 *  validated separately inside `ensureAntigravityProfile`. */
export function assertAntigravityProfileBoundary(
	profileDir: string,
	platform: NodeJS.Platform = process.platform,
	options: { requireProfileDir?: boolean } = {},
): string {
	if (!profileDir || !profileDir.trim()) {
		throw new Error("Antigravity profile directory is required.");
	}
	const cleanProfileDir = stripTrailingSeparators(profileDir, platform);
	const profileExists = assertOptionalRealDirectory(cleanProfileDir, "profile directory", platform);
	if (!profileExists) {
		if (options.requireProfileDir) {
			throw new Error("Antigravity profile directory does not exist.");
		}
		return cleanProfileDir;
	}

	const acpDir = path.join(cleanProfileDir, "antigravity-acp");
	if (assertOptionalRealDirectory(acpDir, "antigravity-acp directory", platform)) {
		assertOptionalRealFile(path.join(acpDir, "settings.json"), "settings.json", platform);
		assertOptionalRealFile(path.join(acpDir, "antigravity-oauth-token"), "antigravity-oauth-token", platform);
		assertOptionalRealFile(path.join(acpDir, "acp_token.json"), "acp_token.json", platform);

		const cacheDir = path.join(acpDir, "cache");
		if (assertOptionalRealDirectory(cacheDir, "cache directory", platform)) {
			assertOptionalRealFile(
				path.join(cacheDir, "antigravity-keyring-unavailable"),
				"antigravity-keyring-unavailable",
				platform,
			);
			assertOptionalRealFile(path.join(cacheDir, "acp-auth-state.json"), "acp-auth-state.json", platform);
		}
	}

	const configDir = path.join(cleanProfileDir, "config");
	assertOptionalRealDirectory(configDir, "config directory", platform);

	const cliDir = path.join(cleanProfileDir, "antigravity-cli");
	if (assertOptionalRealDirectory(cliDir, "antigravity-cli directory", platform)) {
		assertOptionalRealFile(
			path.join(cliDir, "antigravity-oauth-token"),
			"antigravity-cli/antigravity-oauth-token",
			platform,
		);
	}

	return cleanProfileDir;
}

/** Resolves the isolated Antigravity Profile (`GEMINI_HOME`) beside `LH_AUTH_FILE`
 *  so OAuth tokens never land in `LH_DATA_DIR` or packaged builds (ADR-0002). */
export function resolveAntigravityProfileDir(options: {
	authFile?: string;
	env?: Record<string, string | undefined>;
} = {}): string {
	const env = options.env ?? process.env;
	const authFile = options.authFile?.trim()
		? path.resolve(options.authFile.trim())
		: env.LH_AUTH_FILE?.trim()
			? path.resolve(env.LH_AUTH_FILE.trim())
			: AUTH_FILE;
	return path.join(path.dirname(authFile), ANTIGRAVITY_PROFILE_DIRNAME);
}

export function antigravityProfileSettingsPath(profileDir: string): string {
	return path.join(profileDir, "antigravity-acp", "settings.json");
}

export function antigravityTokenFilePath(profileDir: string): string {
	return path.join(profileDir, "antigravity-acp", "acp_token.json");
}

export function antigravityCliTokenFilePath(profileDir: string): string {
	return path.join(profileDir, "antigravity-acp", "antigravity-oauth-token");
}

export function antigravityAuthStateFilePath(profileDir: string): string {
	return path.join(profileDir, "antigravity-acp", "cache", "acp-auth-state.json");
}

export function antigravityKeyringUnavailablePath(profileDir: string): string {
	return path.join(profileDir, "antigravity-acp", "cache", "antigravity-keyring-unavailable");
}

/** Keeps `antigravity-acp/cache/antigravity-keyring-unavailable` fresh so `agy`
 *  1.5+ uses profile-local file token storage rather than the host OS keyring. */
export function touchAntigravityKeyringUnavailable(
	profileDir: string,
	platform: NodeJS.Platform = process.platform,
): void {
	const safeProfileDir = assertAntigravityProfileBoundary(profileDir, platform);
	const markerPath = antigravityKeyringUnavailablePath(safeProfileDir);
	const cacheDir = path.dirname(markerPath);
	fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
	if (platform !== "win32") {
		fs.chmodSync(cacheDir, 0o700);
	}
	writeFileAtomic(markerPath, "1\n", 0o600);
}

export function antigravityModelsCachePath(options: {
	dataDir?: string;
	env?: Record<string, string | undefined>;
} = {}): string {
	const env = options.env ?? process.env;
	const dataDir = options.dataDir?.trim()
		? path.resolve(options.dataDir.trim())
		: env.LH_DATA_DIR?.trim()
			? path.resolve(env.LH_DATA_DIR.trim())
			: PATHS.data;
	return path.join(dataDir, "antigravity", "models.json");
}

function readJsonTokenObject(filePath: string): Record<string, unknown> | null {
	try {
		const stat = fs.statSync(filePath);
		if (!stat.isFile()) return null;
		const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
		return parsed as Record<string, unknown>;
	} catch {
		return null;
	}
}

function hasNonEmptyCliTokenField(parsed: Record<string, unknown>): boolean {
	for (const key of ["access_token", "refresh_token", "id_token", "api_key", "token", "accessToken", "refreshToken"]) {
		const val = parsed[key];
		if (typeof val === "string" && val.trim().length > 0) return true;
	}
	const nestedToken = parsed.token;
	if (nestedToken && typeof nestedToken === "object" && !Array.isArray(nestedToken)) {
		const inner = nestedToken as Record<string, unknown>;
		for (const key of ["access_token", "refresh_token", "token", "accessToken", "refreshToken"]) {
			const val = inner[key];
			if (typeof val === "string" && val.trim().length > 0) return true;
		}
	}
	return false;
}

/** Checks whether the isolated Antigravity profile holds a persisted OAuth token blob. */
export function isAntigravityProfileSignedIn(options: {
	profileDir?: string;
	authFile?: string;
	env?: Record<string, string | undefined>;
} = {}): boolean {
	const profileDir = options.profileDir ?? resolveAntigravityProfileDir(options);
	const acpToken = readJsonTokenObject(antigravityTokenFilePath(profileDir));
	if (
		acpToken &&
		Object.values(acpToken).some((val) => typeof val === "string" && val.trim().length > 0)
	) {
		return true;
	}
	const cliToken = readJsonTokenObject(antigravityCliTokenFilePath(profileDir));
	if (cliToken && hasNonEmptyCliTokenField(cliToken)) {
		return true;
	}
	return false;
}

/** Creates and hardens `antigravity-profile/` (`0700`), writes `oauth-personal`
 *  settings, and optionally symlinks user skills from `~/.gemini` if present. */
export function ensureAntigravityProfile(options: {
	authFile?: string;
	env?: Record<string, string | undefined>;
	homeDir?: string;
	platform?: NodeJS.Platform;
} = {}): string {
	const platform = options.platform ?? process.platform;
	const homeDir = options.homeDir ?? os.homedir();
	const profileDir = assertAntigravityProfileBoundary(resolveAntigravityProfileDir(options), platform);
	const geminiRoot = path.join(homeDir, ".gemini");
	const skillLinks: Array<{ src: string; dest: string; label: string; parentLabel: string }> = [
		{
			src: path.join(geminiRoot, "config", "skills"),
			dest: path.join(profileDir, "config", "skills"),
			label: "config/skills directory",
			parentLabel: "config directory",
		},
		{
			src: path.join(geminiRoot, "antigravity-cli", "skills"),
			dest: path.join(profileDir, "antigravity-cli", "skills"),
			label: "antigravity-cli/skills directory",
			parentLabel: "antigravity-cli directory",
		},
		{
			src: path.join(geminiRoot, "skills"),
			dest: path.join(profileDir, "skills"),
			label: "skills directory",
			parentLabel: "profile directory",
		},
	];

	// Validate all existing optional skill link paths BEFORE creating/writing anything.
	const staleSkillLinks: string[] = [];
	for (const { src, dest, label } of skillLinks) {
		const action = inspectExistingSkillLink(dest, src, geminiRoot, label, platform);
		if (action === "unlink") {
			staleSkillLinks.push(stripTrailingSeparators(dest, platform));
		}
	}
	for (const staleLink of staleSkillLinks) {
		fs.unlinkSync(staleLink);
	}

	const acpDir = path.join(profileDir, "antigravity-acp");

	fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });
	fs.mkdirSync(acpDir, { recursive: true, mode: 0o700 });
	if (platform !== "win32") {
		fs.chmodSync(profileDir, 0o700);
		fs.chmodSync(acpDir, 0o700);
	}

	const settingsPath = antigravityProfileSettingsPath(profileDir);
	let existing: Record<string, unknown> = {};
	try {
		const raw = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as unknown;
		if (raw && typeof raw === "object" && !Array.isArray(raw)) {
			existing = raw as Record<string, unknown>;
		}
	} catch {
		// absent or malformed — rewrite cleanly
	}
	const existingAuth =
		existing.auth && typeof existing.auth === "object" && !Array.isArray(existing.auth)
			? (existing.auth as Record<string, unknown>)
			: {};
	const nextSettings: Record<string, unknown> = {
		...existing,
		auth: {
			...existingAuth,
			type: "oauth-personal",
		},
	};
	writeFileAtomic(settingsPath, `${JSON.stringify(nextSettings, null, "\t")}\n`, 0o600);
	touchAntigravityKeyringUnavailable(profileDir, platform);

	// Re-validate core boundary before creating optional skills parent dirs/symlinks.
	assertAntigravityProfileBoundary(profileDir, platform, { requireProfileDir: true });

	// Optional user skills symlinks from ~/.gemini (read-only convenience; never fatal).
	for (const { src, dest, parentLabel } of skillLinks) {
		if (!isSafeRealSkillsSource(src, geminiRoot, platform)) continue;
		const destParent = path.dirname(dest);
		assertOptionalRealDirectory(destParent, parentLabel, platform);
		try {
			fs.lstatSync(dest);
			continue; // already exists (validated real dir or symlink)
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") continue;
		}
		try {
			fs.mkdirSync(destParent, { recursive: true, mode: 0o700 });
			fs.symlinkSync(src, dest, platform === "win32" ? "junction" : "dir");
		} catch {
			// Best-effort optional skills symlink
		}
	}

	return profileDir;
}

export function deleteAntigravityModelsCache(options: {
	dataDir?: string;
	env?: Record<string, string | undefined>;
} = {}): boolean {
	const cachePath = antigravityModelsCachePath(options);
	try {
		const existed = fs.existsSync(cachePath);
		fs.rmSync(cachePath, { force: true });
		return existed;
	} catch {
		return false;
	}
}

export function deleteAntigravityTokenFile(options: {
	profileDir?: string;
	authFile?: string;
	env?: Record<string, string | undefined>;
} = {}): boolean {
	const profileDir = path.resolve(options.profileDir ?? resolveAntigravityProfileDir(options));
	const candidates = [
		antigravityAuthStateFilePath(profileDir),
		antigravityTokenFilePath(profileDir),
		antigravityCliTokenFilePath(profileDir),
		path.join(profileDir, "antigravity-cli", "antigravity-oauth-token"),
	];
	let anyExisted = false;
	for (const tokenPath of candidates) {
		try {
			const relativeParent = path.relative(profileDir, path.dirname(tokenPath));
			let dir = profileDir;
			if (!isRealDirectory(dir)) continue;
			let safe = true;
			for (const component of relativeParent.split(path.sep).filter(Boolean)) {
				dir = path.join(dir, component);
				if (!isRealDirectory(dir)) { safe = false; break; }
			}
			if (!safe) continue;
			const stat = fs.lstatSync(tokenPath);
			if (!stat.isFile() && !stat.isSymbolicLink()) continue;
			anyExisted = true;
			fs.rmSync(tokenPath, { force: true });
		} catch {
			// continue clearing remaining candidate paths
		}
	}
	return anyExisted;
}

export interface BuildAntigravityEnvOptions {
	baseEnv?: Record<string, string | undefined>;
	geminiHome: string;
	tempDir: string;
	mode?: "acp" | "login";
	platform?: NodeJS.Platform;
	fileExists?: (filePath: string) => boolean;
}

function findEnvValueCaseInsensitive(env: Record<string, string | undefined>, targetUpper: string): string | undefined {
	for (const [key, value] of Object.entries(env)) {
		if (key.toUpperCase() === targetUpper && typeof value === "string" && value.length > 0) {
			return value;
		}
	}
	return undefined;
}

export function buildAntigravityEnvironment({
	baseEnv = process.env,
	geminiHome,
	tempDir,
	mode = "acp",
	platform = process.platform,
	fileExists = defaultFileExists,
}: BuildAntigravityEnvOptions): NodeJS.ProcessEnv {
	const existingSshConnection =
		mode === "acp" ? (baseEnv.SSH_CONNECTION || findEnvValueCaseInsensitive(baseEnv, "SSH_CONNECTION")) : undefined;

	const rawEnv = externalCliEnv(baseEnv as NodeJS.ProcessEnv);
	const env = {} as NodeJS.ProcessEnv;
	for (const [key, value] of Object.entries(rawEnv)) {
		if (value === undefined) continue;
		const upper = key.toUpperCase();
		if (ANTIGRAVITY_ENV_STRIP_KEYS_UPPER.has(upper)) continue;
		if (mode === "login" && ANTIGRAVITY_LOGIN_STRIP_KEYS_UPPER.has(upper)) continue;
		if (platform === "win32" && (upper === "TEMP" || upper === "TMP" || upper === "TMPDIR")) continue;
		env[key] = value;
	}

	env.GEMINI_HOME = geminiHome;
	env.AGY_CLI_DISABLE_AUTO_UPDATE = "1";

	if (platform === "win32") {
		env.TEMP = tempDir;
		env.TMP = tempDir;
	} else {
		env.TMPDIR = tempDir;
	}

	if (mode === "acp") {
		env.SSH_CONNECTION = existingSshConnection || ANTIGRAVITY_DEFAULT_SSH_CONNECTION;
	}

	if (platform === "linux" && !env.SSL_CERT_FILE && !env.SSL_CERT_DIR) {
		const fallback = env.NIX_SSL_CERT_FILE ?? LINUX_CA_BUNDLE_PATHS.find((p) => fileExists(p));
		if (fallback) env.SSL_CERT_FILE = fallback;
	}
	return env;
}

const SAFE_SESSION_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const CONVERSATION_SESSION_FILE_RE = /^([a-zA-Z0-9_-]{1,128})(?:\.db(?:-wal|-shm|-journal)?|\.meta)$/;
const ANNOTATION_SESSION_FILE_RE = /^([a-zA-Z0-9_-]{1,128})\.pbtxt$/;

function isRealDirectory(dirPath: string): boolean {
	try {
		const stat = fs.lstatSync(path.resolve(dirPath));
		return stat.isDirectory() && !stat.isSymbolicLink();
	} catch {
		return false;
	}
}

/** Lists existing Antigravity session IDs under `<profileDir>/antigravity-acp/{conversations,brain,annotations}`
 *  without following symlinks. */
export function listAntigravitySessionIds(profileDir: string): Set<string> {
	const ids = new Set<string>();
	if (!isRealDirectory(profileDir)) return ids;

	let realProfileDir: string;
	try {
		realProfileDir = fs.realpathSync.native(profileDir);
	} catch {
		return ids;
	}

	const acpDir = path.join(realProfileDir, "antigravity-acp");
	if (!isRealDirectory(acpDir)) return ids;

	const conversationsDir = path.join(acpDir, "conversations");
	if (isRealDirectory(conversationsDir)) {
		try {
			for (const entry of fs.readdirSync(conversationsDir)) {
				const match = CONVERSATION_SESSION_FILE_RE.exec(entry);
				if (match?.[1]) ids.add(match[1]);
			}
		} catch {
			// best-effort scan
		}
	}

	const brainDir = path.join(acpDir, "brain");
	if (isRealDirectory(brainDir)) {
		try {
			for (const entry of fs.readdirSync(brainDir)) {
				if (SAFE_SESSION_ID_RE.test(entry)) ids.add(entry);
			}
		} catch {
			// best-effort scan
		}
	}

	const annotationsDir = path.join(acpDir, "annotations");
	if (isRealDirectory(annotationsDir)) {
		try {
			for (const entry of fs.readdirSync(annotationsDir)) {
				const match = ANNOTATION_SESSION_FILE_RE.exec(entry);
				if (match?.[1]) ids.add(match[1]);
			}
		} catch {
			// best-effort scan
		}
	}

	return ids;
}

/** Sweeps disposable session artifacts created before `session/new` returned a `sessionId`.
 *  Always removes any session whose `.meta` `cwd` matches `expectedCwd`; when `allowNewSessionSweep`
 *  is true, also removes newly created sessions absent from `preExistingSessionIds` and not in
 *  `protectedSessionIds`. */
export function sweepUnassignedAntigravitySessionFiles(
	profileDir: string,
	options: {
		expectedCwd?: string;
		preExistingSessionIds?: ReadonlySet<string>;
		protectedSessionIds?: ReadonlySet<string>;
		allowNewSessionSweep?: boolean;
	} = {},
): void {
	if (!isRealDirectory(profileDir)) return;

	let realProfileDir: string;
	try {
		realProfileDir = fs.realpathSync.native(profileDir);
	} catch {
		return;
	}

	const acpDir = path.join(realProfileDir, "antigravity-acp");
	if (!isRealDirectory(acpDir)) return;

	const conversationsDir = path.join(acpDir, "conversations");
	const hasConversationsDir = isRealDirectory(conversationsDir);
	const resolvedExpectedCwd = options.expectedCwd ? path.resolve(options.expectedCwd) : null;

	for (const sid of listAntigravitySessionIds(realProfileDir)) {
		if (options.protectedSessionIds?.has(sid)) continue;

		let matchedMetaCwd = false;
		if (resolvedExpectedCwd && hasConversationsDir) {
			try {
				const metaPath = path.join(conversationsDir, `${sid}.meta`);
				const metaStat = fs.lstatSync(metaPath);
				if (metaStat.isFile() && !metaStat.isSymbolicLink()) {
					const parsed = JSON.parse(fs.readFileSync(metaPath, "utf8")) as { cwd?: unknown };
					if (typeof parsed.cwd === "string" && path.resolve(parsed.cwd) === resolvedExpectedCwd) {
						matchedMetaCwd = true;
					}
				}
			} catch {
				// Absent or unreadable .meta
			}
		}

		const isNewSession =
			options.allowNewSessionSweep === true &&
			options.preExistingSessionIds !== undefined &&
			!options.preExistingSessionIds.has(sid);

		if (matchedMetaCwd || isNewSession) {
			removeAntigravitySessionFiles(realProfileDir, sid, { expectedCwd: options.expectedCwd });
		}
	}
}

function safeRemoveNoFollow(targetPath: string, allowDirectory: boolean): void {
	let stat: fs.Stats;
	try {
		stat = fs.lstatSync(targetPath);
	} catch {
		return;
	}
	if (stat.isSymbolicLink()) return;
	if (stat.isDirectory()) {
		if (!allowDirectory) return;
		fs.rmSync(targetPath, { recursive: true, force: true });
		return;
	}
	if (stat.isFile()) {
		fs.rmSync(targetPath, { force: true });
	}
}

/** Removes disposable Antigravity 1.5.13+ session artifacts under `profileDir`
 *  without following symlinks and without `node:sqlite`. */
export function removeAntigravitySessionFiles(
	profileDir: string,
	sessionId: string,
	options: { expectedCwd?: string } = {},
): void {
	if (!SAFE_SESSION_ID_RE.test(sessionId) || !isRealDirectory(profileDir)) return;

	let realProfileDir: string;
	try {
		realProfileDir = fs.realpathSync.native(profileDir);
	} catch {
		return;
	}

	const acpDir = path.join(realProfileDir, "antigravity-acp");
	if (!isRealDirectory(acpDir)) return;

	const conversationsDir = path.join(acpDir, "conversations");
	if (isRealDirectory(conversationsDir)) {
		const metaPath = path.join(conversationsDir, `${sessionId}.meta`);
		if (options.expectedCwd) {
			try {
				const metaStat = fs.lstatSync(metaPath);
				if (metaStat.isFile() && !metaStat.isSymbolicLink()) {
					const parsed = JSON.parse(fs.readFileSync(metaPath, "utf8")) as { cwd?: unknown };
					if (typeof parsed.cwd === "string" && path.resolve(parsed.cwd) !== path.resolve(options.expectedCwd)) {
						return;
					}
				}
			} catch {
				// Absent or unreadable .meta (normal on 1.5.13 SQLite-backed sessions)
			}
		}

		for (const suffix of [".db", ".db-wal", ".db-shm", ".db-journal", ".meta"]) {
			try {
				safeRemoveNoFollow(path.join(conversationsDir, `${sessionId}${suffix}`), false);
			} catch {
				// best-effort cleanup
			}
		}
	}

	const brainDir = path.join(acpDir, "brain");
	if (isRealDirectory(brainDir)) {
		try {
			safeRemoveNoFollow(path.join(brainDir, sessionId), true);
		} catch {
			// best-effort cleanup
		}
	}

	const annotationsDir = path.join(acpDir, "annotations");
	if (isRealDirectory(annotationsDir)) {
		try {
			safeRemoveNoFollow(path.join(annotationsDir, `${sessionId}.pbtxt`), false);
		} catch {
			// best-effort cleanup
		}
	}
}
