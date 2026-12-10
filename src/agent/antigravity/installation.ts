import { execFile, execFileSync, type spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PATHS } from "../../../config.ts";
import { externalCliEnv } from "../../core/auth-env.ts";
import type {
	AntigravityAuthState,
	AntigravityInstallProgress,
	AntigravityRuntimeSource,
	AntigravityStatus,
} from "../../core/contracts/antigravity.ts";
import { spawnAcpClient } from "./acp-client.ts";
import {
	ANTIGRAVITY_ENV_STRIP_KEYS,
	ANTIGRAVITY_MINIMUM_CLI_VERSION,
	ANTIGRAVITY_VERSION_TIMEOUT_MS,
} from "./constants.ts";
import {
	acquireAntigravityProcessLease,
	ANTIGRAVITY_DISABLE_NATIVE_AUTO_UPDATE,
	AntigravityUpdateInProgressError,
	deleteEnvKeys,
	isAntigravityMaintenanceInProgress,
	setEnvKey,
	tryAcquireAntigravityMaintenanceLease,
	type AntigravityProcessLease,
} from "./process-gate.ts";
import { buildAntigravityEnvironment } from "./profile.ts";
import { getOfficialAntigravityInstallerUrl, officialAntigravityCliPath } from "./release.ts";

export { officialAntigravityCliPath };

export type AntigravityRuntimeKind = "acp-server" | "cli";

export interface ResolvedAntigravityRuntime {
	source: AntigravityRuntimeSource;
	kind: AntigravityRuntimeKind;
	executablePath: string;
	harnessPath?: string;
	args: string[];
	version: string | null;
}

export interface AntigravityResolutionResult {
	runtime: ResolvedAntigravityRuntime | null;
	managedInstalled: boolean;
	updateRequiredVersion: string | null;
	error: string | null;
}

export type ReadAntigravityVersion = (binary: string, options?: { lease?: AntigravityProcessLease }) => Promise<string>;
export type ValidateAntigravityRuntime = (runtime: ResolvedAntigravityRuntime, options?: { lease?: AntigravityProcessLease }) => Promise<{ version: string | null }>;

export interface ResolveAntigravityOptions {
	binaryPath?: string;
	env?: Record<string, string | undefined>;
	platform?: NodeJS.Platform;
	arch?: string;
	homeDir?: string;
	dataDir?: string;
	cwd?: string;
	isExecutable?: (filePath: string) => boolean;
	fileExists?: (filePath: string) => boolean;
	readFileText?: (filePath: string) => string;
	statSize?: (filePath: string) => number | null;
	readVersion?: ReadAntigravityVersion;
}

interface InstallCompleteMarker {
	releaseId: string;
	version?: string;
	executable: { name: string; bytes?: number };
	harness?: { name: string; bytes?: number };
}

interface ActiveMarker {
	releaseId: string;
}

function defaultIsExecutable(filePath: string): boolean {
	try {
		fs.accessSync(filePath, fs.constants.X_OK);
		return fs.statSync(filePath).isFile();
	} catch {
		return false;
	}
}

function defaultFileExists(filePath: string): boolean {
	try {
		return fs.statSync(filePath).isFile();
	} catch {
		return false;
	}
}

function defaultReadFileText(filePath: string): string {
	return fs.readFileSync(filePath, "utf8");
}

function defaultStatSize(filePath: string): number | null {
	try {
		const stat = fs.statSync(filePath);
		return stat.isFile() ? stat.size : null;
	} catch {
		return null;
	}
}

const cliVersionCache = new Map<string, string | null>();
const installingCliPaths = new Set<string>();
const failedCliInstalls = new Map<string, string>();

function cliPathKey(binary: string, platform: NodeJS.Platform): string {
	const normalized = pathModuleFor(platform).normalize(binary);
	return platform === "win32" ? normalized.toLowerCase() : normalized;
}

function cliCacheKey(binary: string): string | null {
	try {
		const stat = fs.statSync(binary);
		return stat.isFile() ? `${cliPathKey(binary, process.platform)}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}` : null;
	} catch {
		return null;
	}
}

function recordCliVersionCache(binary: string, parsed: string | null): void {
	const key = cliCacheKey(binary);
	if (key) cliVersionCache.set(key, parsed);
}

/** Unparseable `--version` output stays cached until the file changes; timeouts and
 *  start failures may be transient, so they only suppress retries for this long. */
const CLI_VERSION_FAILURE_RETRY_MS = 60_000;
const cliVersionRetryAfter = new Map<string, number>();

export function readAntigravityCliVersionSyncCached(binary: string): string | null {
	const key = cliCacheKey(binary);
	if (key && cliVersionCache.has(key)) {
		return cliVersionCache.get(key) ?? null;
	}
	if (key && Date.now() < (cliVersionRetryAfter.get(key) ?? 0)) return null;
	let parsed: string | null = null;
	let lease: AntigravityProcessLease | undefined;
	try {
		lease = acquireAntigravityProcessLease(binary);
		const env: Record<string, string | undefined> = { ...externalCliEnv() };
		setEnvKey(env, ANTIGRAVITY_DISABLE_NATIVE_AUTO_UPDATE, "true");
		const stdout = execFileSync(binary, ["--version"], {
			cwd: os.tmpdir(),
			env: env as NodeJS.ProcessEnv,
			windowsHide: true,
			timeout: 1_500,
			killSignal: "SIGKILL",
			maxBuffer: 4_096,
			encoding: "utf8",
		});
		parsed = parseAntigravityCliVersion(stdout);
		if (key) {
			cliVersionCache.set(key, parsed);
			cliVersionRetryAfter.delete(key);
		}
	} catch (error) {
		if (error instanceof AntigravityUpdateInProgressError) return null;
		parsed = null;
		if (key) cliVersionRetryAfter.set(key, Date.now() + CLI_VERSION_FAILURE_RETRY_MS);
	} finally {
		lease?.release();
	}
	return parsed;
}

export const readAntigravityCliVersion: ReadAntigravityVersion = (binary, options) =>
	new Promise((resolve, reject) => {
		const externalLease = options?.lease;
		const lease = externalLease ?? acquireAntigravityProcessLease(binary);
		try {
			const env: Record<string, string | undefined> = { ...externalCliEnv() };
			setEnvKey(env, ANTIGRAVITY_DISABLE_NATIVE_AUTO_UPDATE, "true");
			const child = execFile(
				binary,
				["--version"],
				{
					cwd: os.tmpdir(),
					env: env as NodeJS.ProcessEnv,
					windowsHide: true,
					timeout: ANTIGRAVITY_VERSION_TIMEOUT_MS,
					killSignal: "SIGKILL",
					maxBuffer: 4_096,
				},
				(error, stdout) => (error ? reject(error) : resolve(stdout)),
			);
			lease.track(child, !externalLease);
		} catch (error) {
			if (!externalLease) lease.release();
			reject(error);
		}
	});

export function parseAntigravityCliVersion(output: string): string | null {
	const firstLine = output.trim().split(/\r?\n/, 1)[0]?.trim() ?? "";
	const match = /^(?:(?:agy|antigravity)\s+)?v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?(?:\s.*)?$/i.exec(firstLine);
	if (!match) return null;
	const parts = match.slice(1, 4).map(Number);
	if (!parts.every(Number.isSafeInteger)) return null;
	const prerelease = match[4];
	return prerelease ? `${parts.join(".")}-${prerelease}` : parts.join(".");
}

interface ParsedSemver {
	core: number[];
	pre: string[];
}

function parseSemverParts(version: string): ParsedSemver | null {
	const withoutBuild = version.split("+", 1)[0] ?? "";
	const dashIdx = withoutBuild.indexOf("-");
	const coreRaw = dashIdx === -1 ? withoutBuild : withoutBuild.slice(0, dashIdx);
	const preRaw = dashIdx === -1 ? "" : withoutBuild.slice(dashIdx + 1);
	if (!coreRaw) return null;
	const coreSegments = coreRaw.split(".");
	const core: number[] = [];
	for (const seg of coreSegments) {
		if (!/^\d+$/.test(seg)) return null;
		const num = Number(seg);
		if (!Number.isSafeInteger(num)) return null;
		core.push(num);
	}
	const pre = preRaw ? preRaw.split(".") : [];
	if (dashIdx !== -1 && pre.some((id) => id.length === 0)) return null;
	return { core, pre };
}

export function compareSemver(a: string, b: string): number {
	const pa = parseSemverParts(a);
	const pb = parseSemverParts(b);
	if (!pa || !pb) {
		throw new Error(`Invalid semantic version comparison: ${!pa ? a : b}`);
	}
	const len = Math.max(pa.core.length, pb.core.length);
	for (let i = 0; i < len; i++) {
		const av = pa.core[i] ?? 0;
		const bv = pb.core[i] ?? 0;
		if (av !== bv) return av > bv ? 1 : -1;
	}
	if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
	if (pa.pre.length === 0) return 1;
	if (pb.pre.length === 0) return -1;
	const preLen = Math.max(pa.pre.length, pb.pre.length);
	for (let i = 0; i < preLen; i++) {
		const aId = pa.pre[i];
		const bId = pb.pre[i];
		if (aId === undefined) return -1;
		if (bId === undefined) return 1;
		const aNum = /^\d+$/.test(aId) ? Number(aId) : null;
		const bNum = /^\d+$/.test(bId) ? Number(bId) : null;
		if (aNum !== null && bNum !== null) {
			if (aNum !== bNum) return aNum > bNum ? 1 : -1;
			continue;
		}
		if (aNum !== null) return -1;
		if (bNum !== null) return 1;
		if (aId !== bId) return aId > bId ? 1 : -1;
	}
	return 0;
}

function getEnvValue(
	env: Record<string, string | undefined>,
	key: string,
	platform: NodeJS.Platform,
): string | undefined {
	if (platform !== "win32") return env[key];
	const upper = key.toUpperCase();
	for (const [existingKey, val] of Object.entries(env)) {
		if (existingKey.toUpperCase() === upper) return val;
	}
	return undefined;
}

function resolveDataDir(
	dataDir?: string,
	env: Record<string, string | undefined> = process.env,
	platform: NodeJS.Platform = process.platform,
): string {
	if (dataDir) return path.resolve(/* turbopackIgnore: true */ dataDir);
	const envDataDir = getEnvValue(env, "LH_DATA_DIR", platform);
	if (envDataDir) return path.resolve(/* turbopackIgnore: true */ envDataDir);
	return PATHS.data;
}

export function managedRuntimeRoot(
	dataDir?: string,
	platform: NodeJS.Platform = process.platform,
	arch: string = process.arch,
	env: Record<string, string | undefined> = process.env,
): string {
	return path.join(resolveDataDir(dataDir, env, platform), "antigravity", "runtime", `${platform}-${arch}`);
}

function expandHome(inputPath: string, homeDir: string): string {
	if (inputPath === "~") return homeDir;
	if (inputPath.startsWith("~/") || inputPath.startsWith("~\\")) {
		return path.join(homeDir, inputPath.slice(2));
	}
	return inputPath;
}

function pathModuleFor(platform: NodeJS.Platform): path.PlatformPath {
	return platform === "win32" ? path.win32 : path.posix;
}

function isSafeMarkerSegment(segment: unknown): segment is string {
	return (
		typeof segment === "string" &&
		segment.length > 0 &&
		!segment.includes("\0") &&
		!segment.includes("/") &&
		!segment.includes("\\") &&
		segment !== "." &&
		segment !== ".."
	);
}

function buildCustomRuntime(
	executablePath: string,
	source: "env" | "custom",
	platform: NodeJS.Platform,
	isExecutable: (filePath: string) => boolean,
): ResolvedAntigravityRuntime {
	const paths = pathModuleFor(platform);
	const base = paths.basename(executablePath).toLowerCase();
	if (base === "agy" || base === "agy.exe" || base === "antigravity" || base === "antigravity.exe") {
		return {
			source,
			kind: "cli",
			executablePath,
			args: ["acp"],
			version: null,
		};
	}
	const dir = paths.dirname(executablePath);
	const harnessName = platform === "win32" ? "localharness_external.exe" : "localharness_external";
	const candidateHarness = paths.join(dir, harnessName);
	const harnessPath = isExecutable(candidateHarness) ? candidateHarness : undefined;
	const isAgyServer = base.startsWith("agy_acp_server");
	return {
		source,
		kind: "acp-server",
		executablePath,
		...(harnessPath ? { harnessPath } : {}),
		args: isAgyServer && platform === "linux" ? ["--uid="] : [],
		version: null,
	};
}

function readManagedRuntime(
	root: string,
	platform: NodeJS.Platform,
	isExecutable: (filePath: string) => boolean,
	fileExists: (filePath: string) => boolean,
	readFileText: (filePath: string) => string,
	statSize: (filePath: string) => number | null,
): ResolvedAntigravityRuntime | null {
	const paths = pathModuleFor(platform);
	const activePath = paths.join(root, "active.json");
	if (!fileExists(activePath)) return null;

	let active: ActiveMarker;
	try {
		active = JSON.parse(readFileText(activePath)) as ActiveMarker;
	} catch {
		return null;
	}
	if (!isSafeMarkerSegment(active?.releaseId)) return null;

	const versionDir = paths.join(root, "versions", active.releaseId);
	const markerPath = paths.join(versionDir, ".install-complete.json");
	if (!fileExists(markerPath)) return null;

	let marker: InstallCompleteMarker;
	try {
		marker = JSON.parse(readFileText(markerPath)) as InstallCompleteMarker;
	} catch {
		return null;
	}
	if (marker?.releaseId !== active.releaseId || !isSafeMarkerSegment(marker.executable?.name)) return null;

	const execPath = paths.join(versionDir, marker.executable.name);
	if (!isExecutable(execPath)) return null;
	if (typeof marker.executable.bytes === "number") {
		const actual = statSize(execPath);
		if (actual !== marker.executable.bytes) return null;
	}

	let harnessPath: string | undefined;
	if (marker.harness !== undefined) {
		if (!isSafeMarkerSegment(marker.harness.name)) return null;
		const candidateHarness = paths.join(versionDir, marker.harness.name);
		if (!isExecutable(candidateHarness)) return null;
		if (typeof marker.harness.bytes === "number") {
			const actual = statSize(candidateHarness);
			if (actual !== marker.harness.bytes) return null;
		}
		harnessPath = candidateHarness;
	}

	return {
		source: "managed",
		kind: "acp-server",
		executablePath: execPath,
		...(harnessPath ? { harnessPath } : {}),
		args: platform === "linux" ? ["--uid="] : [],
		version: typeof marker.version === "string" ? marker.version : null,
	};
}

function getCliCandidates(
	env: Record<string, string | undefined>,
	platform: NodeJS.Platform,
	homeDir: string,
	cwd: string,
	isExecutable: (filePath: string) => boolean,
): string[] {
	const paths = pathModuleFor(platform);
	// `antigravity` on PATH is usually the IDE launcher, so only explicit paths may name it.
	const names = platform === "win32" ? ["agy.exe"] : ["agy"];
	const officialPath = officialAntigravityCliPath(platform, homeDir, env);
	const officialDir = officialPath ? [paths.dirname(officialPath)] : [];
	const knownDirs =
		platform === "win32"
			? [
					...officialDir,
					paths.join(homeDir, ".local", "bin"),
				]
			: [
					...officialDir,
					"/opt/homebrew/bin",
					"/usr/local/bin",
					...(env.USER ? [paths.join("/etc/profiles/per-user", env.USER, "bin")] : []),
					paths.join(homeDir, ".nix-profile", "bin"),
					"/run/current-system/sw/bin",
				];
	const pathEnv = getEnvValue(env, "PATH", platform);
	const pathDirs = (pathEnv ?? "").split(paths.delimiter).filter(Boolean);
	const seen = new Set<string>();
	const found: string[] = [];
	for (const name of names) {
		for (const dir of [...pathDirs, ...knownDirs]) {
			const candidate = paths.resolve(cwd, dir, name);
			const key = cliPathKey(candidate, platform);
			if (seen.has(key) || installingCliPaths.has(key)) continue;
			seen.add(key);
			if (!isExecutable(candidate)) continue;
			const failedInstall = failedCliInstalls.get(key);
			if (failedInstall && failedInstall === cliCacheKey(candidate)) continue;
			failedCliInstalls.delete(key);
			found.push(candidate);
		}
	}
	return found;
}

async function resolveCustomCliVersion(
	runtime: ResolvedAntigravityRuntime,
	readVersion: ReadAntigravityVersion,
	cacheResult: boolean,
): Promise<ResolvedAntigravityRuntime> {
	if (runtime.kind !== "cli") return runtime;
	try {
		const output = await readVersion(runtime.executablePath);
		const parsed = parseAntigravityCliVersion(output);
		if (cacheResult && parsed !== null) recordCliVersionCache(runtime.executablePath, parsed);
		return { ...runtime, version: parsed };
	} catch {
		return runtime;
	}
}

/** Strict runtime resolution precedence:
 *  1. LH_ANTIGRAVITY_BIN env override
 *  2. Settings binaryPath
 *  3. agy / antigravity CLI on PATH or in a known installation directory (>= 1.5.0)
 *  4. Existing LearnHarness-managed runtime under LH_DATA_DIR
 */
export async function resolveAntigravityRuntime(
	options: ResolveAntigravityOptions = {},
): Promise<AntigravityResolutionResult> {
	const env = options.env ?? process.env;
	const platform = options.platform ?? process.platform;
	const arch = options.arch ?? process.arch;
	const homeDir = options.homeDir ?? os.homedir();
	const cwd = options.cwd ?? process.cwd();
	const isExecutable = options.isExecutable ?? defaultIsExecutable;
	const fileExists = options.fileExists ?? defaultFileExists;
	const readFileText = options.readFileText ?? defaultReadFileText;
	const statSize = options.statSize ?? defaultStatSize;
	const readVersion = options.readVersion ?? readAntigravityCliVersion;
	const paths = pathModuleFor(platform);

	const managedRoot = managedRuntimeRoot(options.dataDir, platform, arch, env);
	const managedRuntime = readManagedRuntime(
		managedRoot,
		platform,
		isExecutable,
		fileExists,
		readFileText,
		statSize,
	);
	const managedInstalled = managedRuntime !== null;

	// 1. LH_ANTIGRAVITY_BIN override
	const envBin = getEnvValue(env, "LH_ANTIGRAVITY_BIN", platform)?.trim();
	if (envBin) {
		const resolved = paths.resolve(cwd, expandHome(envBin, homeDir));
		if (!isExecutable(resolved)) {
			return {
				runtime: null,
				managedInstalled,
				updateRequiredVersion: null,
				error: "Configured LH_ANTIGRAVITY_BIN path was not found or is not executable.",
			};
		}
		const baseRuntime = buildCustomRuntime(resolved, "env", platform, isExecutable);
		return {
			runtime: await resolveCustomCliVersion(baseRuntime, readVersion, !options.readVersion),
			managedInstalled,
			updateRequiredVersion: null,
			error: null,
		};
	}

	// 2. Settings binaryPath override
	const customBin = options.binaryPath?.trim();
	if (customBin) {
		const resolved = paths.resolve(cwd, expandHome(customBin, homeDir));
		if (!isExecutable(resolved)) {
			return {
				runtime: null,
				managedInstalled,
				updateRequiredVersion: null,
				error: "Configured custom binary path was not found or is not executable.",
			};
		}
		const baseRuntime = buildCustomRuntime(resolved, "custom", platform, isExecutable);
		return {
			runtime: await resolveCustomCliVersion(baseRuntime, readVersion, !options.readVersion),
			managedInstalled,
			updateRequiredVersion: null,
			error: null,
		};
	}

	let updateRequiredVersion: string | null = null;
	for (const candidate of getCliCandidates(env, platform, homeDir, cwd, isExecutable)) {
		let parsed: string | null;
		try {
			const output = await readVersion(candidate);
			parsed = parseAntigravityCliVersion(output);
			if (!options.readVersion && parsed !== null) recordCliVersionCache(candidate, parsed);
		} catch (error) {
			if (error instanceof AntigravityUpdateInProgressError) {
				const key = cliCacheKey(candidate);
				parsed = (key && cliVersionCache.get(key)) || null;
				if (!parsed || compareSemver(parsed, ANTIGRAVITY_MINIMUM_CLI_VERSION) < 0) {
					return { runtime: null, managedInstalled, updateRequiredVersion: null, error: error.message };
				}
			} else {
				continue;
			}
		}
		if (!parsed) continue;
		if (compareSemver(parsed, ANTIGRAVITY_MINIMUM_CLI_VERSION) >= 0) {
			return {
				runtime: {
					source: "cli",
					kind: "cli",
					executablePath: candidate,
					args: ["acp"],
					version: parsed,
				},
				managedInstalled,
				updateRequiredVersion: null,
				error: null,
			};
		}
		updateRequiredVersion ??= parsed;
	}

	return {
		runtime: managedRuntime,
		managedInstalled,
		updateRequiredVersion,
		error: null,
	};
}

/** Synchronous runtime resolution for catalog availability checks (no ACP spawning). */
export function resolveAntigravityRuntimeSync(
	options: Omit<ResolveAntigravityOptions, "readVersion"> = {},
): ResolvedAntigravityRuntime | null {
	const env = options.env ?? process.env;
	const platform = options.platform ?? process.platform;
	const arch = options.arch ?? process.arch;
	const homeDir = options.homeDir ?? os.homedir();
	const cwd = options.cwd ?? process.cwd();
	const isExecutable = options.isExecutable ?? defaultIsExecutable;
	const fileExists = options.fileExists ?? defaultFileExists;
	const readFileText = options.readFileText ?? defaultReadFileText;
	const statSize = options.statSize ?? defaultStatSize;
	const paths = pathModuleFor(platform);

	// 1. LH_ANTIGRAVITY_BIN override
	const envBin = getEnvValue(env, "LH_ANTIGRAVITY_BIN", platform)?.trim();
	if (envBin) {
		const resolved = paths.resolve(cwd, expandHome(envBin, homeDir));
		if (!isExecutable(resolved)) return null;
		const rt = buildCustomRuntime(resolved, "env", platform, isExecutable);
		return rt.kind === "cli" ? { ...rt, version: readAntigravityCliVersionSyncCached(resolved) } : rt;
	}

	// 2. Settings binaryPath override
	const customBin = options.binaryPath?.trim();
	if (customBin) {
		const resolved = paths.resolve(cwd, expandHome(customBin, homeDir));
		if (!isExecutable(resolved)) return null;
		const rt = buildCustomRuntime(resolved, "custom", platform, isExecutable);
		return rt.kind === "cli" ? { ...rt, version: readAntigravityCliVersionSyncCached(resolved) } : rt;
	}

	for (const candidate of getCliCandidates(env, platform, homeDir, cwd, isExecutable)) {
		const parsed = readAntigravityCliVersionSyncCached(candidate);
		if (parsed && compareSemver(parsed, ANTIGRAVITY_MINIMUM_CLI_VERSION) >= 0) {
			return {
				source: "cli",
				kind: "cli",
				executablePath: candidate,
				args: ["acp"],
				version: parsed,
			};
		}
		if (isAntigravityMaintenanceInProgress(candidate)) return null;
	}

	const managedRoot = managedRuntimeRoot(options.dataDir, platform, arch, env);
	return readManagedRuntime(
		managedRoot,
		platform,
		isExecutable,
		fileExists,
		readFileText,
		statSize,
	);
}

export async function probeAntigravityInitialize(
	runtime: ResolvedAntigravityRuntime,
	options: {
		timeoutMs?: number;
		spawnProcess?: typeof spawn;
		baseEnv?: Record<string, string | undefined>;
		platform?: NodeJS.Platform;
		disableTelemetry?: boolean;
		lease?: AntigravityProcessLease;
	} = {},
): Promise<{ version: string | null }> {
	const platform = options.platform ?? process.platform;
	const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-init-"));
	const removeProbeDir = () =>
		fs.promises.rm(probeDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

	let version: string | null;
	try {
		const cwd = path.join(probeDir, "cwd");
		const geminiHome = path.join(probeDir, "gemini-home");
		const tempDir = path.join(probeDir, "tmp");
		fs.mkdirSync(cwd, { recursive: true });
		fs.mkdirSync(geminiHome, { recursive: true, mode: 0o700 });
		fs.mkdirSync(tempDir, { recursive: true });
		const env = buildAntigravityEnvironment({
			baseEnv: options.baseEnv,
			geminiHome,
			tempDir,
			harnessPath: runtime.harnessPath,
			platform,
		});
		const client = spawnAcpClient({
			runtime,
			cwd,
			env,
			platform,
			disableTelemetry: options.disableTelemetry,
			spawnProcess: options.spawnProcess,
			lease: options.lease,
		});
		try {
			const { agentInfo } = await client.initialize(options.timeoutMs);
			const agentName = agentInfo?.name;
			if (agentName !== "antigravity-acp" && agentName !== "Antigravity ACP Server") {
				throw new Error(`Unexpected ACP agentInfo.name: ${String(agentName ?? "missing")}`);
			}
			version = typeof agentInfo?.version === "string" ? agentInfo.version : null;
		} finally {
			await client.close();
		}
	} catch (error) {
		await removeProbeDir().catch(() => {});
		throw error;
	}
	await removeProbeDir();
	return { version };
}

interface InstallOfficialAntigravityOptions {
	platform?: NodeJS.Platform;
	arch?: string;
	homeDir?: string;
	env?: NodeJS.ProcessEnv;
	fetchFn?: typeof fetch;
	signal?: AbortSignal;
	readVersion?: ReadAntigravityVersion;
	disableTelemetry?: boolean;
	validateRuntime?: ValidateAntigravityRuntime;
	onProgress?: (progress: AntigravityInstallProgress) => void;
}

const MAX_INSTALLER_SCRIPT_BYTES = 1024 * 1024;
const POSIX_INSTALLER_STRIP_ENV_KEYS = ["BASH_ENV", "SHELLOPTS", "PS4", "ENV", "CDPATH", "GLOBIGNORE"] as const;

async function readBoundedInstallerScript(response: Response): Promise<string> {
	const contentType = response.headers.get("content-type") ?? "";
	if (/(?:text\/html|application\/xhtml\+xml)/i.test(contentType)) {
		throw new Error("Google's Antigravity CLI installer returned an HTML page instead of an installer script.");
	}
	const contentLength = response.headers.get("content-length");
	if (contentLength !== null) {
		const parsedLength = Number(contentLength);
		if (Number.isFinite(parsedLength) && parsedLength > MAX_INSTALLER_SCRIPT_BYTES) {
			throw new Error("Google's Antigravity CLI installer response exceeded the 1 MiB size limit.");
		}
	}
	if (!response.body) {
		const script = await response.text();
		if (Buffer.byteLength(script, "utf8") > MAX_INSTALLER_SCRIPT_BYTES) {
			throw new Error("Google's Antigravity CLI installer response exceeded the 1 MiB size limit.");
		}
		return script;
	}
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let totalBytes = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			totalBytes += value.byteLength;
			if (totalBytes > MAX_INSTALLER_SCRIPT_BYTES) {
				await reader.cancel().catch(() => {});
				throw new Error("Google's Antigravity CLI installer response exceeded the 1 MiB size limit.");
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	return Buffer.concat(chunks, totalBytes).toString("utf8");
}

function formatInstallerFailure(
	error: Error & { code?: unknown },
	stderr: string,
	shell: string,
	signal: AbortSignal,
): Error {
	if (error.code === "ENOENT") {
		const tool = path.basename(shell);
		return new Error(`Google's Antigravity CLI installer could not run because '${tool}' was not found.`);
	}
	if (signal.aborted) {
		return new Error("Google's Antigravity CLI installer timed out or was cancelled.");
	}
	const detail = stderr
		.replace(/\s+/g, " ")
		.replace(/(?:api[_-]?key|token|secret|password|authorization)\s*[:=]\s*(?:bearer\s+)?\S+/gi, "[redacted]")
		.replace(/\bbearer\s+\S+/gi, "Bearer [redacted]")
		.trim()
		.slice(-200);
	const base = "Google's Antigravity CLI installer failed. Check your network connection and installation permissions.";
	return new Error(detail ? `${base} (${detail})` : base);
}

function runOfficialInstaller(
	script: string,
	platform: NodeJS.Platform,
	env: NodeJS.ProcessEnv,
	signal: AbortSignal,
	lease: AntigravityProcessLease,
): Promise<void> {
	const windows = platform === "win32";
	const shell = windows
		? path.win32.join(env.SystemRoot || env.SYSTEMROOT || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
		: "bash";
	const args = windows
		? [
				"-NoLogo",
				"-NoProfile",
				"-NonInteractive",
				"-Command",
				"& ([ScriptBlock]::Create([Console]::In.ReadToEnd()))",
			]
		: ["-s"];

	return new Promise((resolve, reject) => {
		const child = execFile(shell, args, {
			cwd: os.tmpdir(),
			env,
			signal,
			windowsHide: true,
			killSignal: "SIGKILL",
			maxBuffer: 256 * 1024,
		}, (error, _stdout, stderr) => {
			if (error) reject(formatInstallerFailure(error, typeof stderr === "string" ? stderr : "", shell, signal));
			else resolve();
		});
		child.stdin?.on("error", () => {});
		child.stdin?.end(script);
		lease.track(child, false);
	});
}

async function isExistingCliProvablyBroken(
	executablePath: string,
	existing: fs.Stats,
	readVersion: ReadAntigravityVersion,
	lease: AntigravityProcessLease,
): Promise<boolean> {
	if (!existing.isFile()) return false;
	if (existing.size === 0 || !defaultIsExecutable(executablePath)) return true;
	try {
		const output = await readVersion(executablePath, { lease });
		return parseAntigravityCliVersion(output) === null;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException)?.code;
		return code === "ENOEXEC" || code === "EFTYPE";
	}
}

export async function installOfficialAntigravityCli(
	options: InstallOfficialAntigravityOptions = {},
): Promise<{ runtime: ResolvedAntigravityRuntime; version: string }> {
	const platform = options.platform ?? process.platform;
	const arch = options.arch ?? process.arch;
	const env = options.env ?? process.env;
	const homeDir =
		options.homeDir ??
		(platform === "win32" ? getEnvValue(env, "USERPROFILE", platform) : env.HOME) ??
		os.homedir();
	const url = getOfficialAntigravityInstallerUrl(platform, arch);
	const executablePath = officialAntigravityCliPath(platform, homeDir, env);
	if (!url || !executablePath) {
		throw new Error(`The official Antigravity CLI installer does not support ${platform}-${arch}.`);
	}

	const key = cliPathKey(executablePath, platform);
	if (installingCliPaths.has(key)) throw new Error("Antigravity CLI installation is already in progress.");
	const signal = AbortSignal.any([AbortSignal.timeout(10 * 60_000), ...(options.signal ? [options.signal] : [])]);
	const readVersion = options.readVersion ?? readAntigravityCliVersion;
	let lease: AntigravityProcessLease | null = null;
	let existing: fs.Stats | undefined;
	let createdOrReplaced = false;
	let binaryVerifiedReadable = false;
	installingCliPaths.add(key);
	try {
		signal.throwIfAborted();
		lease = tryAcquireAntigravityMaintenanceLease(executablePath, undefined, "install");
		if (!lease) throw new AntigravityUpdateInProgressError();

		existing = fs.lstatSync(executablePath, { throwIfNoEntry: false });
		if (existing?.isSymbolicLink() && !fs.existsSync(executablePath)) {
			throw new Error("The Antigravity CLI path is a broken symlink. Remove or fix it before installing.");
		}
		if (existing?.isFile() && await isExistingCliProvablyBroken(executablePath, existing, readVersion, lease)) {
			fs.rmSync(executablePath, { force: true, maxRetries: 8, retryDelay: 100 });
			existing = undefined;
			createdOrReplaced = true;
		}

		if (!existing) {
			createdOrReplaced = true;
			options.onProgress?.({ phase: "downloading" });
			const response = await (options.fetchFn ?? globalThis.fetch)(url, { signal, redirect: "error" });
			if (!response.ok) throw new Error(`Could not download Google's Antigravity CLI installer (HTTP ${response.status}).`);
			const script = await readBoundedInstallerScript(response);

			const installerEnv = externalCliEnv(env, platform);
			deleteEnvKeys(installerEnv, ANTIGRAVITY_ENV_STRIP_KEYS, platform);
			setEnvKey(installerEnv, ANTIGRAVITY_DISABLE_NATIVE_AUTO_UPDATE, "true", platform);
			if (platform === "win32") {
				const resolvedLocalAppData =
					getEnvValue(env, "LOCALAPPDATA", platform) || path.win32.join(homeDir, "AppData", "Local");
				setEnvKey(installerEnv, "LOCALAPPDATA", resolvedLocalAppData, platform);
			} else {
				installerEnv.HOME = homeDir;
				deleteEnvKeys(installerEnv, POSIX_INSTALLER_STRIP_ENV_KEYS, platform);
				for (const envKey of Object.keys(installerEnv)) {
					if (envKey.startsWith("BASH_FUNC_")) delete installerEnv[envKey];
				}
			}
			await runOfficialInstaller(script, platform, installerEnv, signal, lease);
		}

		signal.throwIfAborted();
		options.onProgress?.({ phase: "validating" });
		if (!defaultIsExecutable(executablePath)) {
			throw new Error("Google's Antigravity CLI installer did not produce an executable.");
		}
		const output = await readVersion(executablePath, { lease });
		const version = parseAntigravityCliVersion(output);
		if (!version || compareSemver(version, ANTIGRAVITY_MINIMUM_CLI_VERSION) < 0) {
			throw new Error(`Update the existing Antigravity CLI to version ${ANTIGRAVITY_MINIMUM_CLI_VERSION} or newer.`);
		}
		binaryVerifiedReadable = true;
		const runtime: ResolvedAntigravityRuntime = {
			source: "cli",
			kind: "cli",
			executablePath,
			args: ["acp"],
			version,
		};
		const validateRuntime =
			options.validateRuntime ?? ((rt, opts) => probeAntigravityInitialize(rt, {
				platform,
				baseEnv: env,
				disableTelemetry: options.disableTelemetry,
				lease: opts?.lease,
			}));
		await validateRuntime(runtime, { lease });
		signal.throwIfAborted();

		failedCliInstalls.delete(key);
		recordCliVersionCache(executablePath, version);
		options.onProgress?.({ phase: "installed" });
		return { runtime, version };
	} catch (error) {
		if (
			createdOrReplaced &&
			!binaryVerifiedReadable &&
			!fs.lstatSync(executablePath, { throwIfNoEntry: false })?.isSymbolicLink()
		) {
			try {
				fs.rmSync(executablePath, { force: true, maxRetries: 8, retryDelay: 100 });
			} catch {
				// Best-effort cleanup of incomplete artifact.
			}
		}
		// Keep the legacy runtime usable after a failed validation. A retry or a
		// replacement of the failed binary can make the official CLI usable.
		if (!existing && !(error instanceof AntigravityUpdateInProgressError) && !signal.aborted) {
			const failedBinary = cliCacheKey(executablePath);
			if (failedBinary) failedCliInstalls.set(key, failedBinary);
		}
		throw error;
	} finally {
		lease?.release();
		installingCliPaths.delete(key);
	}
}

/** Removes the LearnHarness-managed runtime for the selected platform under LH_DATA_DIR. */
export function removeManagedAntigravityRuntime(
	options: {
		dataDir?: string;
		platform?: NodeJS.Platform;
		arch?: string;
		env?: Record<string, string | undefined>;
	} = {},
): { removed: boolean } {
	const root = managedRuntimeRoot(options.dataDir, options.platform, options.arch, options.env);
	if (!fs.existsSync(root)) return { removed: false };
	fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
	return { removed: true };
}

export interface InstallerManagerDeps {
	resolveRuntime?: (binaryPath?: string) => Promise<AntigravityResolutionResult>;
	installOfficial?: (onProgress: (p: AntigravityInstallProgress) => void, signal: AbortSignal) => Promise<void>;
	removeManaged?: () => { removed: boolean };
	disableTelemetry?: () => boolean;
}

export function createAntigravityInstallerManager(deps: InstallerManagerDeps = {}) {
	const resolveRuntime = deps.resolveRuntime ?? ((binaryPath?: string) => resolveAntigravityRuntime({ binaryPath }));
	const installOfficial =
		deps.installOfficial ??
		(async (onProgress, signal) => {
			await installOfficialAntigravityCli({
				onProgress,
				signal,
				disableTelemetry: deps.disableTelemetry ? deps.disableTelemetry() : true,
			});
		});
	const removeManaged = deps.removeManaged ?? (() => removeManagedAntigravityRuntime());

	let installProgress: AntigravityInstallProgress = { phase: "idle" };
	let activeController: AbortController | null = null;
	let activeInstall: Promise<void> | null = null;

	const isBusy = () => activeInstall !== null;

	const IDLE_AUTH: AntigravityAuthState = {
		signedIn: false,
		phase: "idle",
		attemptId: null,
		authUrl: null,
		error: null,
	};

	async function getStatus(options: {
		enabled: boolean;
		binaryPath?: string | null;
		auth?: AntigravityAuthState;
	}): Promise<AntigravityStatus> {
		const auth = options.auth ?? { ...IDLE_AUTH };
		if (!options.enabled) {
			return {
				enabled: false,
				binaryPath: options.binaryPath ?? null,
				state: "not-installed",
				source: null,
				version: null,
				minimumCliVersion: ANTIGRAVITY_MINIMUM_CLI_VERSION,
				managedInstalled: false,
				canInstallOfficialCli: false,
				busy: false,
				install: { phase: "idle" },
				auth: { ...IDLE_AUTH },
				error: null,
			};
		}

		const resolution = await resolveRuntime(options.binaryPath ?? undefined);
		if (!isBusy() && ((installProgress.phase === "installed" && resolution.runtime?.source !== "cli") || (installProgress.phase === "error" && resolution.runtime !== null))) {
			installProgress = { phase: "idle" };
		}

		const error =
			installProgress.phase === "error"
				? (installProgress.error ?? resolution.error ?? "Installation failed.")
				: resolution.error;

		let state: AntigravityStatus["state"] = "not-installed";
		if (resolution.runtime) {
			state = "ready";
		} else if (resolution.error || installProgress.phase === "error") {
			state = "error";
		} else if (resolution.updateRequiredVersion) {
			state = "update-required";
		}

		const envOverride = getEnvValue(process.env, "LH_ANTIGRAVITY_BIN", process.platform)?.trim();
		return {
			enabled: true,
			binaryPath: options.binaryPath ?? null,
			state,
			source: resolution.runtime?.source ?? null,
			version: resolution.runtime?.version ?? resolution.updateRequiredVersion ?? null,
			minimumCliVersion: ANTIGRAVITY_MINIMUM_CLI_VERSION,
			managedInstalled: resolution.managedInstalled,
			canInstallOfficialCli: Boolean(getOfficialAntigravityInstallerUrl()) &&
				!options.binaryPath?.trim() && !envOverride,
			busy: isBusy(),
			install: { ...installProgress },
			auth,
			error,
		};
	}

	function startInstall(binaryPath?: string): { started: boolean } {
		const envOverride = getEnvValue(process.env, "LH_ANTIGRAVITY_BIN", process.platform)?.trim();
		if (activeInstall || binaryPath?.trim() || envOverride) return { started: false };
		const controller = new AbortController();
		activeController = controller;
		installProgress = { phase: "downloading" };

		activeInstall = Promise.resolve().then(async () => {
			try {
				await installOfficial((next) => {
					if (!controller.signal.aborted) {
						installProgress = { ...next };
					}
				}, controller.signal);
				if (!controller.signal.aborted) {
					installProgress = { phase: "installed" };
				}
			} catch (err) {
				if (controller.signal.aborted) {
					installProgress = { phase: "idle" };
				} else {
					const message = err instanceof Error ? err.message : "Installation failed.";
					installProgress = { phase: "error", error: message };
				}
			} finally {
				if (activeController === controller) {
					activeController = null;
					activeInstall = null;
				}
			}
		});

		return { started: true };
	}

	function abortInstall(): void {
		activeController?.abort();
	}

	function remove(): { removed: boolean; conflict?: boolean } {
		if (isBusy()) return { removed: false, conflict: true };
		const result = removeManaged();
		installProgress = { phase: "idle" };
		return result;
	}

	async function waitForIdle(): Promise<void> {
		if (activeInstall) await activeInstall;
	}

	return {
		getStatus,
		startInstall,
		abortInstall,
		remove,
		waitForIdle,
		isBusy,
	};
}
