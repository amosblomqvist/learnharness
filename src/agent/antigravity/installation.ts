import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as readline from "node:readline";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { PATHS } from "../../../config.ts";
import packageMetadata from "../../../package.json" with { type: "json" };
import { externalCliEnv } from "../../core/auth-env.ts";
import type {
	AntigravityAuthState,
	AntigravityInstallProgress,
	AntigravityRuntimeSource,
	AntigravityStatus,
} from "../../core/contracts/antigravity.ts";
import {
	ANTIGRAVITY_DEFAULT_SSH_CONNECTION,
	ANTIGRAVITY_ENV_STRIP_KEYS_UPPER,
	ANTIGRAVITY_INIT_PROBE_TIMEOUT_MS,
	ANTIGRAVITY_MAX_DOWNLOAD_BYTES,
	ANTIGRAVITY_MAX_EXECUTABLE_BYTES,
	ANTIGRAVITY_MINIMUM_CLI_VERSION,
	ANTIGRAVITY_VERSION_TIMEOUT_MS,
	formatAntigravityError,
} from "./constants.ts";
import { buildAntigravityEnvironment, touchAntigravityKeyringUnavailable } from "./profile.ts";
import {
	STRICT_SEMVER_RE,
	compareSemver,
	fetchAntigravityReleaseManifest,
	type AntigravityReleaseManifest,
} from "./release.ts";

export { compareSemver };

export interface ResolvedAntigravityRuntime {
	source: AntigravityRuntimeSource;
	executablePath: string;
	args: string[];
	version: string | null;
}

export interface AntigravityResolutionResult {
	runtime: ResolvedAntigravityRuntime | null;
	managedInstalled: boolean;
	updateRequiredVersion: string | null;
	error: string | null;
}

export type ReadAntigravityVersion = (binary: string) => Promise<string>;
export type ValidateAntigravityRuntime = (runtime: ResolvedAntigravityRuntime) => Promise<{ version: string | null }>;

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
	harness?: { name: string; bytes?: number } | null;
}

interface ActiveMarker {
	releaseId: string;
}

export function antigravitySpawnOptions(
	executablePath: string,
	platform: NodeJS.Platform = process.platform,
): { shell: boolean } {
	return { shell: platform === "win32" && /\.(?:cmd|bat)$/i.test(executablePath) };
}

export interface AntigravitySpawnTarget {
	command: string;
	args: string[];
	options: { shell: false; windowsVerbatimArguments?: true };
}

function resolveWindowsComSpec(env?: Record<string, string | undefined>): string {
	if (env) {
		for (const [key, value] of Object.entries(env)) {
			if (key.toUpperCase() === "COMSPEC" && typeof value === "string" && value.trim().length > 0) {
				return value.trim();
			}
		}
	}
	return "cmd.exe";
}

export function quoteWindowsCmdArg(arg: string): string {
	if (/[\0\r\n]/.test(arg)) {
		throw new Error("Windows .cmd/.bat argument cannot contain NUL or newline characters.");
	}
	if (arg.length === 0) return '""';
	if (!/[\s"&|<>()^%!;,=]/.test(arg)) return arg;

	const parts: string[] = [];
	let buf = "";
	const flush = () => {
		if (buf.length > 0) {
			parts.push(`"${buf.replace(/\\+$/, "$&$&")}"`);
			buf = "";
		}
	};
	for (let i = 0; i < arg.length; i++) {
		const ch = arg[i]!;
		if (ch === '"') {
			let backslashes = 0;
			while (buf.endsWith("\\")) {
				buf = buf.slice(0, -1);
				backslashes++;
			}
			flush();
			parts.push(`${"\\".repeat(backslashes * 2 + 1)}^"`);
		} else if (ch === "%") {
			flush();
			parts.push("%");
		} else {
			buf += ch;
		}
	}
	flush();
	return parts.join("");
}

export function buildAntigravitySpawnTarget(
	executablePath: string,
	args: string[],
	platform: NodeJS.Platform = process.platform,
	env?: Record<string, string | undefined>,
): AntigravitySpawnTarget {
	if (platform === "win32" && /\.(?:cmd|bat)$/i.test(executablePath)) {
		const innerCmdLine = [quoteWindowsCmdArg(executablePath), ...args.map(quoteWindowsCmdArg)].join(" ");
		return {
			command: resolveWindowsComSpec(env),
			args: ["/d", "/s", "/c", `"${innerCmdLine}"`],
			options: { shell: false, windowsVerbatimArguments: true },
		};
	}
	return {
		command: executablePath,
		args: [...args],
		options: { shell: false },
	};
}

export function buildVersionProbeEnv(
	baseEnv: Record<string, string | undefined> = process.env,
): NodeJS.ProcessEnv {
	const env = externalCliEnv(baseEnv as NodeJS.ProcessEnv);
	let existingSsh: string | undefined;
	for (const key of Object.keys(env)) {
		const upper = key.toUpperCase();
		if (upper === "SSH_CONNECTION" && !existingSsh && env[key]?.trim()) {
			existingSsh = env[key];
		}
		if (ANTIGRAVITY_ENV_STRIP_KEYS_UPPER.has(upper)) {
			delete env[key];
		}
	}
	env.AGY_CLI_DISABLE_AUTO_UPDATE = "1";
	env.SSH_CONNECTION = existingSsh || ANTIGRAVITY_DEFAULT_SSH_CONNECTION;
	return env;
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

function cliCacheKey(binary: string): string | null {
	try {
		const stat = fs.statSync(binary);
		return stat.isFile() ? `${binary}:${stat.mtimeMs}:${stat.size}` : null;
	} catch {
		return null;
	}
}

function recordCliVersionCache(binary: string, parsed: string | null): void {
	const key = cliCacheKey(binary);
	if (key) cliVersionCache.set(key, parsed);
}

function readCliVersionSyncCached(binary: string): string | null {
	const key = cliCacheKey(binary);
	if (key && cliVersionCache.has(key)) {
		return cliVersionCache.get(key) ?? null;
	}
	let parsed: string | null = null;
	let tempProfileDir: string | null = null;
	try {
		tempProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-ver-"));
		touchAntigravityKeyringUnavailable(tempProfileDir, process.platform);
		const env = { ...buildVersionProbeEnv(), GEMINI_HOME: tempProfileDir };
		const target = buildAntigravitySpawnTarget(binary, ["--version"], process.platform, env);
		const stdout = execFileSync(target.command, target.args, {
			cwd: tempProfileDir,
			env,
			windowsHide: true,
			timeout: 1_500,
			killSignal: "SIGKILL",
			maxBuffer: 4_096,
			encoding: "utf8",
			...target.options,
		});
		parsed = parseAntigravityCliVersion(stdout);
	} catch {
		parsed = null;
	} finally {
		if (tempProfileDir) {
			try {
				fs.rmSync(tempProfileDir, { recursive: true, force: true });
			} catch {
				// ignore temp cleanup failure
			}
		}
	}
	if (key) cliVersionCache.set(key, parsed);
	return parsed;
}

export const readAntigravityCliVersion: ReadAntigravityVersion = (binary) => {
	let tempProfileDir: string | null = null;
	const cleanupTempProfile = () => {
		if (!tempProfileDir) return;
		const dir = tempProfileDir;
		tempProfileDir = null;
		try {
			fs.rmSync(dir, { recursive: true, force: true });
		} catch {
			// ignore temp cleanup failure
		}
	};
	return new Promise((resolve, reject) => {
		try {
			tempProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-ver-"));
			touchAntigravityKeyringUnavailable(tempProfileDir, process.platform);
			const env = { ...buildVersionProbeEnv(), GEMINI_HOME: tempProfileDir };
			const target = buildAntigravitySpawnTarget(binary, ["--version"], process.platform, env);
			execFile(
				target.command,
				target.args,
				{
					cwd: tempProfileDir,
					env,
					windowsHide: true,
					timeout: ANTIGRAVITY_VERSION_TIMEOUT_MS,
					killSignal: "SIGKILL",
					maxBuffer: 4_096,
					...target.options,
				},
				(error, stdout) => {
					cleanupTempProfile();
					if (error) reject(error);
					else resolve(stdout);
				},
			);
		} catch (error) {
			cleanupTempProfile();
			reject(error);
		}
	});
};

export function parseAntigravityCliVersion(output: string): string | null {
	const firstLine = output.trim().split(/\r?\n/, 1)[0]?.trim() ?? "";
	const match =
		/^(?:(?:agy|antigravity)\s+)?v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:[+\s].*)?$/i.exec(
			firstLine,
		);
	if (!match) return null;
	const parts = match.slice(1, 4).map(Number);
	if (!parts.every(Number.isSafeInteger)) return null;
	const prerelease = match[4];
	return prerelease ? `${parts.join(".")}-${prerelease}` : parts.join(".");
}

function resolveDataDir(dataDir?: string, env: Record<string, string | undefined> = process.env): string {
	if (dataDir) return path.resolve(dataDir);
	if (env.LH_DATA_DIR) return path.resolve(env.LH_DATA_DIR);
	return PATHS.data;
}

export function managedRuntimeRoot(
	dataDir?: string,
	platform: NodeJS.Platform = process.platform,
	arch: string = process.arch,
	env: Record<string, string | undefined> = process.env,
): string {
	return path.join(resolveDataDir(dataDir, env), "antigravity", "runtime", `${platform}-${arch}`);
}

export function t3ExternalRuntimeRoot(
	homeDir: string = os.homedir(),
	platform: NodeJS.Platform = process.platform,
	arch: string = process.arch,
): string {
	return path.join(homeDir, ".t3", "tools", "antigravity-acp", `${platform}-${arch}`);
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
): { runtime: ResolvedAntigravityRuntime | null; error: string | null } {
	const paths = pathModuleFor(platform);
	const base = paths.basename(executablePath).toLowerCase();
	if (base.startsWith("agy_acp_server")) {
		return {
			runtime: null,
			error:
				"Legacy agy_acp_server binaries (< 1.5.13) are no longer supported. Install the managed runtime or point to an agy/antigravity CLI v1.5.13+.",
		};
	}
	return {
		runtime: {
			source,
			executablePath,
			args: ["acp"],
			version: null,
		},
		error: null,
	};
}

function readInstalledMarkerRuntime(
	root: string,
	source: "managed" | "t3-external",
	platform: NodeJS.Platform,
	isExecutable: (filePath: string) => boolean,
	fileExists: (filePath: string) => boolean,
	readFileText: (filePath: string) => string,
	statSize: (filePath: string) => number | null,
): { runtime: ResolvedAntigravityRuntime | null; updateRequiredVersion: string | null } {
	const paths = pathModuleFor(platform);
	const activePath = paths.join(root, "active.json");
	if (!fileExists(activePath)) return { runtime: null, updateRequiredVersion: null };

	let active: ActiveMarker;
	try {
		active = JSON.parse(readFileText(activePath)) as ActiveMarker;
	} catch {
		return { runtime: null, updateRequiredVersion: null };
	}
	if (!isSafeMarkerSegment(active?.releaseId)) return { runtime: null, updateRequiredVersion: null };

	const versionDir = paths.join(root, "versions", active.releaseId);
	const markerPath = paths.join(versionDir, ".install-complete.json");
	if (!fileExists(markerPath)) return { runtime: null, updateRequiredVersion: null };

	let marker: InstallCompleteMarker;
	try {
		marker = JSON.parse(readFileText(markerPath)) as InstallCompleteMarker;
	} catch {
		return { runtime: null, updateRequiredVersion: null };
	}
	if (marker?.releaseId !== active.releaseId || !isSafeMarkerSegment(marker.executable?.name)) {
		return { runtime: null, updateRequiredVersion: null };
	}

	const version =
		typeof marker.version === "string" && STRICT_SEMVER_RE.test(marker.version) ? marker.version : null;
	if (marker.harness != null || marker.executable.name.toLowerCase().startsWith("agy_acp_server")) {
		return { runtime: null, updateRequiredVersion: version };
	}
	if (!version) {
		return { runtime: null, updateRequiredVersion: null };
	}
	if (compareSemver(version, ANTIGRAVITY_MINIMUM_CLI_VERSION) < 0) {
		return { runtime: null, updateRequiredVersion: version };
	}

	const execPath = paths.join(versionDir, marker.executable.name);
	if (!isExecutable(execPath)) return { runtime: null, updateRequiredVersion: null };
	if (typeof marker.executable.bytes === "number") {
		const actual = statSize(execPath);
		if (actual !== marker.executable.bytes) return { runtime: null, updateRequiredVersion: null };
	}

	return {
		runtime: {
			source,
			executablePath: execPath,
			args: ["acp"],
			version,
		},
		updateRequiredVersion: null,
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
	const names =
		platform === "win32"
			? ["agy.exe", "agy.cmd", "antigravity.exe", "antigravity.cmd"]
			: ["agy", "antigravity"];
	const knownDirs =
		platform === "win32"
			? [
					paths.join(homeDir, ".local", "bin"),
					paths.join(env.LOCALAPPDATA ?? paths.join(homeDir, "AppData", "Local"), "Programs", "Antigravity", "bin"),
				]
			: [
					paths.join(homeDir, ".local", "bin"),
					"/opt/homebrew/bin",
					"/usr/local/bin",
					...(env.USER ? [paths.join("/etc/profiles/per-user", env.USER, "bin")] : []),
					paths.join(homeDir, ".nix-profile", "bin"),
					"/run/current-system/sw/bin",
				];
	const pathDirs = (env.PATH ?? "").split(paths.delimiter).filter(Boolean);
	const seen = new Set<string>();
	const found: string[] = [];
	for (const name of names) {
		for (const dir of [...pathDirs, ...knownDirs]) {
			const candidate = paths.resolve(cwd, dir, name);
			if (seen.has(candidate)) continue;
			seen.add(candidate);
			if (isExecutable(candidate)) found.push(candidate);
		}
	}
	return found;
}

async function resolveCustomCliVersion(
	runtime: ResolvedAntigravityRuntime,
	readVersion: ReadAntigravityVersion,
	cacheResult: boolean,
): Promise<ResolvedAntigravityRuntime> {
	try {
		const output = await readVersion(runtime.executablePath);
		const parsed = parseAntigravityCliVersion(output);
		if (cacheResult) recordCliVersionCache(runtime.executablePath, parsed);
		return { ...runtime, version: parsed };
	} catch {
		if (cacheResult) recordCliVersionCache(runtime.executablePath, null);
		return runtime;
	}
}

/** Strict runtime resolution precedence:
 *  1. LH_ANTIGRAVITY_BIN env override
 *  2. Settings binaryPath
 *  3. LearnHarness-managed install under LH_DATA_DIR
 *  4. agy / antigravity CLI on PATH (>= 1.5.13)
 *  5. Read-only T3 Code fallback under ~/.t3/tools/antigravity-acp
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
	const managed = readInstalledMarkerRuntime(
		managedRoot,
		"managed",
		platform,
		isExecutable,
		fileExists,
		readFileText,
		statSize,
	);
	const managedInstalled = managed.runtime !== null;

	// 1. LH_ANTIGRAVITY_BIN override
	const envBin = env.LH_ANTIGRAVITY_BIN?.trim();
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
		const custom = buildCustomRuntime(resolved, "env", platform);
		if (!custom.runtime) {
			return {
				runtime: null,
				managedInstalled,
				updateRequiredVersion: null,
				error: custom.error,
			};
		}
		const resolvedRuntime = await resolveCustomCliVersion(custom.runtime, readVersion, !options.readVersion);
		if (
			resolvedRuntime.version !== null &&
			compareSemver(resolvedRuntime.version, ANTIGRAVITY_MINIMUM_CLI_VERSION) < 0
		) {
			return {
				runtime: null,
				managedInstalled,
				updateRequiredVersion: resolvedRuntime.version,
				error: `Configured LH_ANTIGRAVITY_BIN runtime is version ${resolvedRuntime.version}, which is below minimum required version ${ANTIGRAVITY_MINIMUM_CLI_VERSION}. Upgrade the CLI or unset LH_ANTIGRAVITY_BIN.`,
			};
		}
		return {
			runtime: resolvedRuntime,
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
		const custom = buildCustomRuntime(resolved, "custom", platform);
		if (!custom.runtime) {
			return {
				runtime: null,
				managedInstalled,
				updateRequiredVersion: null,
				error: custom.error,
			};
		}
		const resolvedRuntime = await resolveCustomCliVersion(custom.runtime, readVersion, !options.readVersion);
		if (
			resolvedRuntime.version !== null &&
			compareSemver(resolvedRuntime.version, ANTIGRAVITY_MINIMUM_CLI_VERSION) < 0
		) {
			return {
				runtime: null,
				managedInstalled,
				updateRequiredVersion: resolvedRuntime.version,
				error: `Configured custom Antigravity binary is version ${resolvedRuntime.version}, which is below minimum required version ${ANTIGRAVITY_MINIMUM_CLI_VERSION}. Upgrade the binary or clear the custom path.`,
			};
		}
		return {
			runtime: resolvedRuntime,
			managedInstalled,
			updateRequiredVersion: null,
			error: null,
		};
	}

	// 3. LearnHarness-managed install under LH_DATA_DIR
	if (managed.runtime) {
		return {
			runtime: managed.runtime,
			managedInstalled: true,
			updateRequiredVersion: null,
			error: null,
		};
	}

	// 4. agy / antigravity on PATH (>= 1.5.13)
	let updateRequiredVersion: string | null = managed.updateRequiredVersion;
	for (const candidate of getCliCandidates(env, platform, homeDir, cwd, isExecutable)) {
		try {
			const output = await readVersion(candidate);
			const parsed = parseAntigravityCliVersion(output);
			if (!options.readVersion) recordCliVersionCache(candidate, parsed);
			if (!parsed) continue;
			if (compareSemver(parsed, ANTIGRAVITY_MINIMUM_CLI_VERSION) >= 0) {
				return {
					runtime: {
						source: "cli",
						executablePath: candidate,
						args: ["acp"],
						version: parsed,
					},
					managedInstalled: false,
					updateRequiredVersion: null,
					error: null,
				};
			}
			updateRequiredVersion ??= parsed;
		} catch {
			if (!options.readVersion) recordCliVersionCache(candidate, null);
		}
	}

	// 5. Read-only T3 Code fallback
	const t3Root = t3ExternalRuntimeRoot(homeDir, platform, arch);
	const t3 = readInstalledMarkerRuntime(
		t3Root,
		"t3-external",
		platform,
		isExecutable,
		fileExists,
		readFileText,
		statSize,
	);
	if (t3.runtime) {
		return {
			runtime: t3.runtime,
			managedInstalled: false,
			updateRequiredVersion: null,
			error: null,
		};
	}
	updateRequiredVersion ??= t3.updateRequiredVersion;

	return {
		runtime: null,
		managedInstalled: false,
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
	const envBin = env.LH_ANTIGRAVITY_BIN?.trim();
	if (envBin) {
		const resolved = paths.resolve(cwd, expandHome(envBin, homeDir));
		if (!isExecutable(resolved)) return null;
		const custom = buildCustomRuntime(resolved, "env", platform);
		if (!custom.runtime) return null;
		const version = readCliVersionSyncCached(resolved);
		if (version !== null && compareSemver(version, ANTIGRAVITY_MINIMUM_CLI_VERSION) < 0) {
			return null;
		}
		return { ...custom.runtime, version };
	}

	// 2. Settings binaryPath override
	const customBin = options.binaryPath?.trim();
	if (customBin) {
		const resolved = paths.resolve(cwd, expandHome(customBin, homeDir));
		if (!isExecutable(resolved)) return null;
		const custom = buildCustomRuntime(resolved, "custom", platform);
		if (!custom.runtime) return null;
		const version = readCliVersionSyncCached(resolved);
		if (version !== null && compareSemver(version, ANTIGRAVITY_MINIMUM_CLI_VERSION) < 0) {
			return null;
		}
		return { ...custom.runtime, version };
	}

	// 3. LearnHarness-managed install under LH_DATA_DIR
	const managedRoot = managedRuntimeRoot(options.dataDir, platform, arch, env);
	const managed = readInstalledMarkerRuntime(
		managedRoot,
		"managed",
		platform,
		isExecutable,
		fileExists,
		readFileText,
		statSize,
	);
	if (managed.runtime) return managed.runtime;

	// 4. agy / antigravity on PATH (>= 1.5.13)
	for (const candidate of getCliCandidates(env, platform, homeDir, cwd, isExecutable)) {
		const parsed = readCliVersionSyncCached(candidate);
		if (!parsed) continue;
		if (compareSemver(parsed, ANTIGRAVITY_MINIMUM_CLI_VERSION) >= 0) {
			return {
				source: "cli",
				executablePath: candidate,
				args: ["acp"],
				version: parsed,
			};
		}
	}

	// 5. Read-only T3 Code fallback
	const t3Root = t3ExternalRuntimeRoot(homeDir, platform, arch);
	return readInstalledMarkerRuntime(
		t3Root,
		"t3-external",
		platform,
		isExecutable,
		fileExists,
		readFileText,
		statSize,
	).runtime;
}

function parseTarOctalOrBinary(field: Buffer): number {
	if ((field[0]! & 0x80) !== 0) {
		let val = 0;
		for (let i = 1; i < field.length; i++) {
			val = val * 256 + field[i]!;
		}
		return val;
	}
	const text = field.toString("ascii").replace(/\0.*$/, "").trim();
	if (!text) return 0;
	if (!/^[0-7]+$/.test(text)) {
		throw new Error(`Invalid tar octal field: ${JSON.stringify(text)}`);
	}
	return Number.parseInt(text, 8);
}

function parseTarString(field: Buffer): string {
	const nul = field.indexOf(0);
	return field.subarray(0, nul === -1 ? field.length : nul).toString("utf8");
}

function verifyTarChecksum(header: Buffer): void {
	const expected = parseTarOctalOrBinary(header.subarray(148, 156));
	let unsignedSum = 0;
	let signedSum = 0;
	for (let i = 0; i < 512; i++) {
		const byte = i >= 148 && i < 156 ? 0x20 : header[i]!;
		unsignedSum += byte;
		signedSum += byte < 128 ? byte : byte - 256;
	}
	if (expected !== unsignedSum && expected !== signedSum) {
		throw new Error("Invalid tar header checksum.");
	}
}

function parsePaxHeaders(payload: Buffer): { path?: string; size?: number } {
	const result: { path?: string; size?: number } = {};
	let offset = 0;
	while (offset < payload.byteLength) {
		const spaceIdx = payload.indexOf(0x20, offset);
		if (spaceIdx === -1) {
			throw new Error("Malformed PAX extended header record.");
		}
		const lenStr = payload.subarray(offset, spaceIdx).toString("latin1");
		if (!/^\d+$/.test(lenStr)) {
			throw new Error("Malformed PAX extended header record.");
		}
		const len = Number(lenStr);
		if (
			!Number.isSafeInteger(len) ||
			len <= spaceIdx - offset + 1 ||
			offset + len > payload.byteLength
		) {
			throw new Error("Malformed PAX extended header record.");
		}
		const recordEnd = offset + len;
		if (payload[recordEnd - 1] !== 0x0a) {
			throw new Error("Malformed PAX extended header record.");
		}
		const record = payload.subarray(spaceIdx + 1, recordEnd - 1).toString("utf8");
		const eqIdx = record.indexOf("=");
		if (eqIdx === -1) {
			throw new Error("Malformed PAX extended header record.");
		}
		const key = record.slice(0, eqIdx);
		const val = record.slice(eqIdx + 1);
		if (key === "path") {
			result.path = val;
		} else if (key === "size") {
			if (!/^\d+$/.test(val)) {
				throw new Error("Malformed PAX extended header size.");
			}
			const parsedSize = Number(val);
			if (!Number.isSafeInteger(parsedSize)) {
				throw new Error("Malformed PAX extended header size.");
			}
			result.size = parsedSize;
		}
		offset = recordEnd;
	}
	return result;
}

function isAllZeroBlock(block: Buffer): boolean {
	for (let i = 0; i < block.length; i++) {
		if (block[i] !== 0) return false;
	}
	return true;
}

export async function extractSingleFileTarGzSafely(
	archivePath: string,
	expectedName: string,
	destPath: string,
	maxBytes: number = ANTIGRAVITY_MAX_EXECUTABLE_BYTES,
): Promise<{ bytes: number }> {
	if (!isSafeMarkerSegment(expectedName)) {
		throw new Error(`Invalid expected executable name: ${JSON.stringify(expectedName)}`);
	}
	fs.mkdirSync(path.dirname(destPath), { recursive: true });

	const readStream = fs.createReadStream(archivePath);
	const gunzip = createGunzip();
	readStream.on("error", (err) => gunzip.destroy(err));
	readStream.pipe(gunzip);

	const maxDecompressedTotal = maxBytes + 1024 * 1024;
	const maxPaxBytes = 64 * 1024;

	type State =
		| { kind: "header" }
		| { kind: "pax"; remaining: number; pad: number; chunks: Buffer[]; isGlobal: boolean }
		| { kind: "file"; remaining: number; pad: number }
		| { kind: "pad"; remaining: number };

	let state: State = { kind: "header" };
	let pending: Buffer = Buffer.alloc(0);
	let totalDecompressed = 0;
	let extractedCount = 0;
	let extractedBytes = 0;
	let zeroBlocks = 0;
	let paxGlobal: { path?: string; size?: number } = {};
	let paxNext: { path?: string; size?: number } = {};
	let fileHandle: fs.promises.FileHandle | null = null;
	let createdDest = false;

	try {
		for await (const rawChunk of gunzip as AsyncIterable<Buffer>) {
			const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
			totalDecompressed += chunk.byteLength;
			if (totalDecompressed > maxDecompressedTotal) {
				throw new Error(`Decompressed archive exceeds maximum allowed size (${maxBytes} bytes).`);
			}
			pending = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk;

			while (pending.length > 0) {
				if (state.kind === "header") {
					if (pending.length < 512) break;
					const header = pending.subarray(0, 512);
					pending = pending.subarray(512);

					if (isAllZeroBlock(header)) {
						zeroBlocks++;
						continue;
					}
					if (zeroBlocks >= 2) {
						throw new Error("Unexpected trailing data after tar end-of-archive marker.");
					}
					zeroBlocks = 0;
					verifyTarChecksum(header);

					const typeflag = String.fromCharCode(header[156]!);
					const rawSize = parseTarOctalOrBinary(header.subarray(124, 136));
					const pad = (512 - (rawSize % 512)) % 512;

					if (typeflag === "x" || typeflag === "g") {
						if (extractedCount > 0) {
							throw new Error("Refusing archive with unexpected trailing PAX extended header.");
						}
						if (rawSize > maxPaxBytes) {
							throw new Error(`PAX extended header exceeds maximum allowed size (${rawSize} bytes).`);
						}
						state = { kind: "pax", remaining: rawSize, pad, chunks: [], isGlobal: typeflag === "g" };
						if (rawSize === 0) {
							state = pad > 0 ? { kind: "pad", remaining: pad } : { kind: "header" };
						}
						continue;
					}

					const rawName = parseTarString(header.subarray(0, 100));
					const rawPrefix = parseTarString(header.subarray(345, 500));
					const entryName = paxNext.path ?? paxGlobal.path ?? (rawPrefix ? `${rawPrefix}/${rawName}` : rawName);
					const entrySize = paxNext.size ?? paxGlobal.size ?? rawSize;
					const entryPad = (512 - (entrySize % 512)) % 512;
					paxNext = {};

					if (typeflag !== "0" && typeflag !== "\0") {
						throw new Error(`Refusing non-regular tar entry (typeflag=${JSON.stringify(typeflag)}): ${entryName}`);
					}
					if (!isSafeMarkerSegment(entryName) || entryName !== expectedName) {
						throw new Error(`Refusing unexpected tar entry ${JSON.stringify(entryName)}; expected ${JSON.stringify(expectedName)}.`);
					}
					if (extractedCount > 0) {
						throw new Error(`Refusing archive with unexpected extra entry: ${entryName}`);
					}
					if (!Number.isSafeInteger(entrySize) || entrySize <= 0) {
						throw new Error(`Extracted executable ${JSON.stringify(entryName)} is empty (${entrySize} bytes).`);
					}
					if (entrySize > maxBytes) {
						throw new Error(`Extracted executable size (${entrySize} bytes) exceeds maximum allowed size (${maxBytes} bytes).`);
					}

					extractedCount = 1;
					fileHandle = await fs.promises.open(destPath, "wx", 0o700);
					createdDest = true;
					state = { kind: "file", remaining: entrySize, pad: entryPad };
					continue;
				}

				if (state.kind === "pax") {
					const take = Math.min(state.remaining, pending.length);
					state.chunks.push(Buffer.from(pending.subarray(0, take)));
					pending = pending.subarray(take);
					state.remaining -= take;
					if (state.remaining === 0) {
						const parsedPax = parsePaxHeaders(Buffer.concat(state.chunks));
						if (state.isGlobal) paxGlobal = { ...paxGlobal, ...parsedPax };
						else paxNext = { ...paxNext, ...parsedPax };
						state = state.pad > 0 ? { kind: "pad", remaining: state.pad } : { kind: "header" };
					}
					continue;
				}

				if (state.kind === "file") {
					const take = Math.min(state.remaining, pending.length);
					const slice = pending.subarray(0, take);
					pending = pending.subarray(take);
					let written = 0;
					while (written < slice.byteLength) {
						const { bytesWritten } = await fileHandle!.write(slice, written, slice.byteLength - written);
						if (bytesWritten <= 0) {
							throw new Error("Short write returned 0 bytes while extracting executable.");
						}
						written += bytesWritten;
					}
					extractedBytes += take;
					state.remaining -= take;
					if (state.remaining === 0) {
						await fileHandle!.close();
						fileHandle = null;
						state = state.pad > 0 ? { kind: "pad", remaining: state.pad } : { kind: "header" };
					}
					continue;
				}

				if (state.kind === "pad") {
					const take = Math.min(state.remaining, pending.length);
					pending = pending.subarray(take);
					state.remaining -= take;
					if (state.remaining === 0) {
						state = { kind: "header" };
					}
				}
			}
		}

		if (state.kind !== "header" || pending.length !== 0 || extractedCount !== 1 || extractedBytes === 0) {
			throw new Error(`Truncated or empty tar.gz archive; expected single file ${expectedName}.`);
		}
		return { bytes: extractedBytes };
	} catch (err) {
		if (fileHandle) {
			await fileHandle.close().catch(() => {});
			fileHandle = null;
		}
		if (createdDest) {
			fs.rmSync(destPath, { force: true });
		}
		readStream.destroy();
		gunzip.destroy();
		throw err;
	}
}

export function buildProbeEnvironment(options: {
	baseEnv?: Record<string, string | undefined>;
	geminiHome: string;
	tempDir: string;
	platform?: NodeJS.Platform;
	fileExists?: (filePath: string) => boolean;
}): NodeJS.ProcessEnv {
	return buildAntigravityEnvironment(options);
}

/** Appends `--gemini-dir <profileDir> --app-data-dir antigravity-acp` for
 *  `agy` / `antigravity` CLI runtimes, which ignore `GEMINI_HOME`. */
export function antigravityRuntimeArgs(
	runtime: Pick<ResolvedAntigravityRuntime, "args">,
	profileDir?: string,
): string[] {
	const args = runtime.args.length > 0 ? [...runtime.args] : ["acp"];
	if (!profileDir) return args;
	if (!args.some((arg) => arg === "--gemini-dir" || arg.startsWith("--gemini-dir="))) {
		args.push("--gemini-dir", profileDir);
	}
	if (!args.some((arg) => arg === "--app-data-dir" || arg.startsWith("--app-data-dir="))) {
		args.push("--app-data-dir", "antigravity-acp");
	}
	return args;
}

export function antigravityLoginArgs(
	runtime: Pick<ResolvedAntigravityRuntime, "args">,
	profileDir: string,
): string[] {
	const base = runtime.args.length > 0 ? [...runtime.args] : ["acp"];
	if (!base.includes("--login")) {
		const acpIdx = base.indexOf("acp");
		if (acpIdx !== -1) base.splice(acpIdx + 1, 0, "--login");
		else base.unshift("acp", "--login");
	}
	return antigravityRuntimeArgs({ args: base }, profileDir);
}

export async function probeAntigravityInitialize(
	runtime: ResolvedAntigravityRuntime,
	options: {
		timeoutMs?: number;
		spawnProcess?: typeof spawn;
		baseEnv?: Record<string, string | undefined>;
		platform?: NodeJS.Platform;
		expectedVersion?: string;
	} = {},
): Promise<{ version: string | null }> {
	const timeoutMs = options.timeoutMs ?? ANTIGRAVITY_INIT_PROBE_TIMEOUT_MS;
	const spawnProcess = options.spawnProcess ?? spawn;
	const platform = options.platform ?? process.platform;

	const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-init-"));
	const cwd = path.join(probeDir, "cwd");
	const geminiHome = path.join(probeDir, "gemini-home");
	const tempDir = path.join(probeDir, "tmp");
	fs.mkdirSync(cwd, { recursive: true });
	fs.mkdirSync(geminiHome, { recursive: true, mode: 0o700 });
	fs.mkdirSync(tempDir, { recursive: true });
	touchAntigravityKeyringUnavailable(geminiHome, platform);

	const env = buildProbeEnvironment({
		baseEnv: options.baseEnv,
		geminiHome,
		tempDir,
		platform,
	});

	try {
		return await new Promise<{ version: string | null }>((resolve, reject) => {
			const target = buildAntigravitySpawnTarget(
				runtime.executablePath,
				antigravityRuntimeArgs(runtime, geminiHome),
				platform,
				env,
			);
			const child = spawnProcess(target.command, target.args, {
				cwd,
				env,
				stdio: ["pipe", "pipe", "pipe"],
				windowsHide: true,
				...target.options,
			});

			let settled = false;
			let stderrText = "";
			const rl = child.stdout ? readline.createInterface({ input: child.stdout }) : null;

			const cleanupChild = () => {
				try {
					child.stdin?.end();
				} catch {
					// ignore
				}
				const killTimer = setTimeout(() => {
					if (child.exitCode === null && child.signalCode === null) {
						try {
							child.kill("SIGKILL");
						} catch {
							// ignore
						}
					}
				}, 1_000);
				killTimer.unref();
			};

			const timer = setTimeout(() => {
				if (settled) return;
				settled = true;
				rl?.close();
				cleanupChild();
				reject(
					new Error(
						formatAntigravityError(
							`Antigravity ACP initialize probe timed out after ${timeoutMs}ms.`,
							stderrText,
							platform,
						),
					),
				);
			}, timeoutMs);
			timer.unref();

			const fail = (err: Error) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				rl?.close();
				cleanupChild();
				reject(new Error(formatAntigravityError(err.message, stderrText, platform)));
			};

			const succeed = (version: string | null) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				rl?.close();
				cleanupChild();
				resolve({ version });
			};

			child.stderr?.on("data", (chunk: Buffer | string) => {
				if (stderrText.length < 4096) stderrText += chunk.toString();
			});
			child.on("error", (err) => fail(new Error(`Failed to spawn Antigravity runtime: ${err.message}`)));
			child.on("close", (code) => {
				if (!settled) {
					const suffix = stderrText.trim() ? `: ${stderrText.trim().slice(0, 300)}` : "";
					fail(new Error(`Antigravity runtime exited before initialize response (code ${code ?? "null"})${suffix}`));
				}
			});

			rl?.on("line", (line) => {
				const trimmed = line.trim();
				if (!trimmed) return;
				let parsed: unknown;
				try {
					parsed = JSON.parse(trimmed);
				} catch {
					return;
				}
				if (!parsed || typeof parsed !== "object") return;
				const msg = parsed as {
					id?: unknown;
					error?: { message?: unknown };
					result?: {
						protocolVersion?: unknown;
						agentInfo?: { name?: unknown; version?: unknown };
						agentCapabilities?: { auth?: { logout?: unknown } };
						authMethods?: Array<{ id?: unknown }>;
					};
				};
				if (msg.id !== 1) return;
				if (msg.error) {
					const reason = typeof msg.error.message === "string" ? msg.error.message : "unknown ACP error";
					fail(new Error(`Antigravity initialize returned error: ${reason}`));
					return;
				}
				const proto = msg.result?.protocolVersion;
				if (proto !== 1 && proto !== 2) {
					fail(new Error(`Unsupported ACP protocolVersion: ${String(proto ?? "missing")}`));
					return;
				}
				const agentName = msg.result?.agentInfo?.name;
				if (agentName !== "Antigravity ACP Server") {
					fail(new Error(`Unexpected ACP agentInfo.name: ${String(agentName ?? "missing")}`));
					return;
				}
				const version = typeof msg.result?.agentInfo?.version === "string" ? msg.result.agentInfo.version : null;
				if (options.expectedVersion && version !== options.expectedVersion) {
					fail(
						new Error(
							`Antigravity initialize version mismatch: expected ${options.expectedVersion}, got ${version ?? "missing"}.`,
						),
					);
					return;
				}
				if (!msg.result?.agentCapabilities?.auth?.logout) {
					fail(new Error("Antigravity runtime does not advertise auth.logout capability."));
					return;
				}
				const hasOAuthPersonal =
					Array.isArray(msg.result?.authMethods) &&
					msg.result.authMethods.some((m) => m && m.id === "oauth-personal");
				if (!hasOAuthPersonal) {
					fail(new Error("Antigravity runtime does not advertise oauth-personal auth method."));
					return;
				}
				succeed(version);
			});

			const request = JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: {
					protocolVersion: 1,
					clientInfo: { name: "learnharness", title: "LearnHarness", version: packageMetadata.version },
					clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
				},
			});
			child.stdin?.on("error", (err: NodeJS.ErrnoException) => {
				if (err.code !== "EPIPE" && err.code !== "ERR_STREAM_DESTROYED") {
					fail(new Error(`Failed writing initialize request: ${err.message}`));
				}
			});
			child.stdin?.write(`${request}\n`, (err) => {
				const code = (err as NodeJS.ErrnoException | null | undefined)?.code;
				if (err && code !== "EPIPE" && code !== "ERR_STREAM_DESTROYED") {
					fail(new Error(`Failed writing initialize request: ${err.message}`));
				}
			});
		});
	} finally {
		fs.rmSync(probeDir, { recursive: true, force: true });
	}
}

export interface InstallManagedOptions {
	dataDir?: string;
	platform?: NodeJS.Platform;
	arch?: string;
	manifestEntry?: AntigravityReleaseManifest;
	fetchFn?: typeof fetch;
	signal?: AbortSignal;
	validateRuntime?: ValidateAntigravityRuntime;
	onProgress?: (progress: AntigravityInstallProgress) => void;
	env?: Record<string, string | undefined>;
	maxDownloadBytes?: number;
	renameSync?: typeof fs.renameSync;
}

function writeJsonAtomic(filePath: string, payload: unknown): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	const tmp = `${filePath}.tmp.${process.pid}.${randomUUID()}`;
	fs.writeFileSync(tmp, JSON.stringify(payload), { encoding: "utf8", mode: 0o644 });
	fs.renameSync(tmp, filePath);
}

async function sha512File(filePath: string): Promise<string> {
	const hash = createHash("sha512");
	for await (const chunk of fs.createReadStream(filePath)) {
		hash.update(chunk as Buffer);
	}
	return hash.digest("hex");
}

async function canReuseVerifiedExistingReleaseDir(options: {
	finalVersionDir: string;
	stagedExecPath: string;
	entry: AntigravityReleaseManifest;
	resolvedVersion: string;
	execBytes: number;
	platform: NodeJS.Platform;
	validateRuntime: ValidateAntigravityRuntime;
}): Promise<boolean> {
	const { finalVersionDir, stagedExecPath, entry, resolvedVersion, execBytes, platform, validateRuntime } = options;
	let dirStat: fs.Stats;
	try {
		dirStat = fs.lstatSync(finalVersionDir);
	} catch {
		return false;
	}
	if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return false;

	const markerPath = path.join(finalVersionDir, ".install-complete.json");
	let markerStat: fs.Stats;
	try {
		markerStat = fs.lstatSync(markerPath);
	} catch {
		return false;
	}
	if (markerStat.isSymbolicLink() || !markerStat.isFile()) return false;

	let existingMarker: InstallCompleteMarker;
	try {
		existingMarker = JSON.parse(fs.readFileSync(markerPath, "utf8")) as InstallCompleteMarker;
	} catch {
		return false;
	}
	if (
		existingMarker?.releaseId !== entry.releaseId ||
		existingMarker.harness != null ||
		typeof existingMarker.version !== "string" ||
		!STRICT_SEMVER_RE.test(existingMarker.version) ||
		existingMarker.version !== resolvedVersion ||
		compareSemver(existingMarker.version, ANTIGRAVITY_MINIMUM_CLI_VERSION) < 0 ||
		existingMarker.executable?.name !== entry.executableName ||
		existingMarker.executable?.bytes !== execBytes
	) {
		return false;
	}

	const existingExecPath = path.join(finalVersionDir, entry.executableName);
	let execStat: fs.Stats;
	try {
		execStat = fs.lstatSync(existingExecPath);
	} catch {
		return false;
	}
	if (execStat.isSymbolicLink() || !execStat.isFile() || execStat.size !== execBytes) return false;
	if (platform !== "win32" && !defaultIsExecutable(existingExecPath)) return false;

	try {
		const [existingHash, stagedHash] = await Promise.all([
			sha512File(existingExecPath),
			sha512File(stagedExecPath),
		]);
		if (existingHash !== stagedHash) return false;
	} catch {
		return false;
	}

	const existingRuntime: ResolvedAntigravityRuntime = {
		source: "managed",
		executablePath: existingExecPath,
		args: ["acp"],
		version: existingMarker.version,
	};
	try {
		const probeResult = await validateRuntime(existingRuntime);
		const existingVersion = probeResult.version ?? existingMarker.version;
		if (
			!STRICT_SEMVER_RE.test(existingVersion) ||
			existingVersion !== resolvedVersion ||
			compareSemver(existingVersion, ANTIGRAVITY_MINIMUM_CLI_VERSION) < 0
		) {
			return false;
		}
	} catch {
		return false;
	}

	return true;
}

function parseOptionalContentLength(response: Response, maxBytes: number): number | undefined {
	const raw = response.headers.get("content-length")?.trim();
	if (!raw || !/^\d+$/.test(raw)) return undefined;
	const parsed = Number(raw);
	return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= maxBytes ? parsed : undefined;
}

export async function installManagedAntigravityRuntime(
	options: InstallManagedOptions = {},
): Promise<{ runtime: ResolvedAntigravityRuntime; version: string }> {
	const platform = options.platform ?? process.platform;
	const arch = options.arch ?? process.arch;
	const env = options.env ?? process.env;
	const fetchFn = options.fetchFn ?? globalThis.fetch;
	if (options.maxDownloadBytes !== undefined && (!Number.isFinite(options.maxDownloadBytes) || options.maxDownloadBytes <= 0)) {
		throw new Error("Invalid maxDownloadBytes override");
	}
	const maxDownloadBytes = Math.min(Math.floor(options.maxDownloadBytes ?? ANTIGRAVITY_MAX_DOWNLOAD_BYTES), ANTIGRAVITY_MAX_DOWNLOAD_BYTES);

	const entry =
		options.manifestEntry ??
		(await fetchAntigravityReleaseManifest({ platform, arch, fetchFn, signal: options.signal }));

	const validateRuntime =
		options.validateRuntime ??
		((rt) => probeAntigravityInitialize(rt, { platform, baseEnv: env, expectedVersion: entry.version }));
	const renameDirSync = options.renameSync ?? fs.renameSync;
	const root = managedRuntimeRoot(options.dataDir, platform, arch, env);
	const versionsDir = path.join(root, "versions");
	const stagingNonce = randomUUID();
	const stagingDir = path.join(root, `staging-${stagingNonce}`);
	const downloadPath = path.join(stagingDir, entry.format === "tar.gz" ? "archive.tar.gz" : entry.executableName);
	const stagedVersionDir = path.join(versionsDir, `.staging-${entry.releaseId}-${stagingNonce}`);

	fs.mkdirSync(stagingDir, { recursive: true });
	fs.mkdirSync(stagedVersionDir, { recursive: true });

	try {
		options.onProgress?.({ phase: "downloading", downloadedBytes: 0 });

		const response = await fetchFn(entry.url, { signal: options.signal, redirect: "error" });
		if (response.redirected || (response.status >= 300 && response.status < 400)) {
			throw new Error(`Download failed: redirects are not allowed (HTTP ${response.status}).`);
		}
		if (response.url && response.url !== entry.url) {
			throw new Error(`Download failed: unexpected redirected URL ${response.url}.`);
		}
		if (!response.ok) {
			throw new Error(`Download failed with HTTP ${response.status}`);
		}

		const totalBytes = parseOptionalContentLength(response, maxDownloadBytes);
		const hash = createHash("sha512");
		let downloadedBytes = 0;

		if (response.body) {
			const writeStream = fs.createWriteStream(downloadPath);
			const nodeStream = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
			nodeStream.on("data", (chunk: Buffer) => {
				downloadedBytes += chunk.byteLength;
				if (downloadedBytes > maxDownloadBytes) {
					nodeStream.destroy(
						new Error(
							`Downloaded runtime exceeds maximum allowed size (${downloadedBytes} > ${maxDownloadBytes} bytes).`,
						),
					);
					return;
				}
				hash.update(chunk);
				options.onProgress?.({
					phase: "downloading",
					downloadedBytes,
					...(totalBytes !== undefined ? { totalBytes } : {}),
				});
			});
			await pipeline(nodeStream, writeStream);
		} else {
			const buf = Buffer.from(await response.arrayBuffer());
			downloadedBytes = buf.byteLength;
			if (downloadedBytes > maxDownloadBytes) {
				throw new Error(
					`Downloaded runtime exceeds maximum allowed size (${downloadedBytes} > ${maxDownloadBytes} bytes).`,
				);
			}
			hash.update(buf);
			fs.writeFileSync(downloadPath, buf);
			options.onProgress?.({
				phase: "downloading",
				downloadedBytes,
				...(totalBytes !== undefined ? { totalBytes } : {}),
			});
		}

		options.onProgress?.({
			phase: "verifying",
			downloadedBytes,
			...(totalBytes !== undefined ? { totalBytes } : {}),
		});

		if (downloadedBytes <= 0) {
			throw new Error("Downloaded Antigravity runtime file was empty.");
		}

		const actualSha512 = hash.digest("hex");
		if (actualSha512 !== entry.sha512) {
			throw new Error(`Runtime SHA-512 mismatch: expected ${entry.sha512}, got ${actualSha512}.`);
		}

		const stagedExecPath = path.join(stagedVersionDir, entry.executableName);
		let execBytes: number;
		if (entry.format === "tar.gz") {
			options.onProgress?.({ phase: "extracting" });
			const extracted = await extractSingleFileTarGzSafely(
				downloadPath,
				entry.executableName,
				stagedExecPath,
				ANTIGRAVITY_MAX_EXECUTABLE_BYTES,
			);
			execBytes = extracted.bytes;
			fs.rmSync(downloadPath, { force: true });
		} else {
			if (downloadedBytes > ANTIGRAVITY_MAX_EXECUTABLE_BYTES) {
				throw new Error(
					`Executable exceeds maximum allowed size (${downloadedBytes} > ${ANTIGRAVITY_MAX_EXECUTABLE_BYTES} bytes).`,
				);
			}
			fs.renameSync(downloadPath, stagedExecPath);
			execBytes = downloadedBytes;
		}

		if (platform !== "win32") {
			fs.chmodSync(stagedExecPath, 0o755);
		}

		const stagedRuntime: ResolvedAntigravityRuntime = {
			source: "managed",
			executablePath: stagedExecPath,
			args: ["acp"],
			version: entry.version,
		};

		options.onProgress?.({ phase: "validating" });
		const probeResult = await validateRuntime(stagedRuntime);
		const resolvedVersion = probeResult.version ?? entry.version;
		if (!STRICT_SEMVER_RE.test(resolvedVersion) || compareSemver(resolvedVersion, ANTIGRAVITY_MINIMUM_CLI_VERSION) < 0) {
			throw new Error(
				`Validated Antigravity runtime version ${JSON.stringify(resolvedVersion)} does not meet minimum required version ${ANTIGRAVITY_MINIMUM_CLI_VERSION}.`,
			);
		}

		const marker: InstallCompleteMarker = {
			releaseId: entry.releaseId,
			version: resolvedVersion,
			executable: { name: entry.executableName, bytes: execBytes },
		};
		writeJsonAtomic(path.join(stagedVersionDir, ".install-complete.json"), marker);

		const finalVersionDir = path.join(versionsDir, entry.releaseId);
		const reuseExisting = await canReuseVerifiedExistingReleaseDir({
			finalVersionDir,
			stagedExecPath,
			entry,
			resolvedVersion,
			execBytes,
			platform,
			validateRuntime,
		});

		if (reuseExisting) {
			writeJsonAtomic(path.join(root, "active.json"), { releaseId: entry.releaseId } satisfies ActiveMarker);
		} else {
			const backupDir = path.join(versionsDir, `.backup-${entry.releaseId}-${stagingNonce}`);
			let movedExistingToBackup = false;
			try {
				if (fs.existsSync(finalVersionDir)) {
					renameDirSync(finalVersionDir, backupDir);
					movedExistingToBackup = true;
				}
				renameDirSync(stagedVersionDir, finalVersionDir);
			} catch (swapErr) {
				if (movedExistingToBackup && !fs.existsSync(finalVersionDir) && fs.existsSync(backupDir)) {
					try {
						fs.renameSync(backupDir, finalVersionDir);
					} catch {
						// Best-effort rollback of existing active release
					}
				}
				throw swapErr;
			}

			try {
				writeJsonAtomic(path.join(root, "active.json"), { releaseId: entry.releaseId } satisfies ActiveMarker);
			} catch (activeErr) {
				if (movedExistingToBackup && fs.existsSync(backupDir)) {
					try {
						fs.rmSync(finalVersionDir, { recursive: true, force: true });
						fs.renameSync(backupDir, finalVersionDir);
					} catch {
						// Best-effort rollback of existing active release
					}
				}
				throw activeErr;
			}

			if (movedExistingToBackup) {
				try {
					fs.rmSync(backupDir, { recursive: true, force: true });
				} catch {
					// Best-effort backup cleanup
				}
			}
		}

		const finalExecPath = path.join(finalVersionDir, entry.executableName);

		// Best-effort prune older inactive managed releases so upgrades do not leave ~270 MB orphans.
		try {
			for (const dirent of fs.readdirSync(versionsDir, { withFileTypes: true })) {
				if (
					dirent.name !== entry.releaseId &&
					!dirent.name.startsWith(".staging-") &&
					!dirent.name.startsWith(".backup-")
				) {
					fs.rmSync(path.join(versionsDir, dirent.name), { recursive: true, force: true });
				}
			}
		} catch {
			// Best-effort cleanup
		}

		const finalRuntime: ResolvedAntigravityRuntime = {
			source: "managed",
			executablePath: finalExecPath,
			args: ["acp"],
			version: resolvedVersion,
		};
		options.onProgress?.({ phase: "installed" });
		return { runtime: finalRuntime, version: resolvedVersion };
	} finally {
		fs.rmSync(stagingDir, { recursive: true, force: true });
		fs.rmSync(stagedVersionDir, { recursive: true, force: true });
	}
}

/** Removes ONLY LearnHarness-managed runtime files under LH_DATA_DIR.
 *  Never touches T3 Code, system CLI, or custom binary paths. */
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
	fs.rmSync(root, { recursive: true, force: true });
	return { removed: true };
}

export interface InstallerManagerDeps {
	resolveRuntime?: (binaryPath?: string) => Promise<AntigravityResolutionResult>;
	installManaged?: (onProgress: (p: AntigravityInstallProgress) => void, signal: AbortSignal) => Promise<void>;
	removeManaged?: () => { removed: boolean };
}

export function createAntigravityInstallerManager(deps: InstallerManagerDeps = {}) {
	const resolveRuntime = deps.resolveRuntime ?? ((binaryPath?: string) => resolveAntigravityRuntime({ binaryPath }));
	const installManaged =
		deps.installManaged ??
		(async (onProgress, signal) => {
			await installManagedAntigravityRuntime({ onProgress, signal });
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
				busy: false,
				install: { phase: "idle" },
				auth: { ...IDLE_AUTH },
				error: null,
			};
		}

		const resolution = await resolveRuntime(options.binaryPath ?? undefined);
		if (!isBusy() && installProgress.phase === "installed" && !resolution.managedInstalled) {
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

		return {
			enabled: true,
			binaryPath: options.binaryPath ?? null,
			state,
			source: resolution.runtime?.source ?? null,
			version: resolution.runtime?.version ?? resolution.updateRequiredVersion ?? null,
			minimumCliVersion: ANTIGRAVITY_MINIMUM_CLI_VERSION,
			managedInstalled: resolution.managedInstalled,
			busy: isBusy(),
			install: { ...installProgress },
			auth,
			error,
		};
	}

	function startInstall(): { started: boolean } {
		if (activeInstall) return { started: false };
		const controller = new AbortController();
		activeController = controller;
		installProgress = { phase: "downloading", downloadedBytes: 0 };

		activeInstall = (async () => {
			try {
				await installManaged((next) => {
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
		})();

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
