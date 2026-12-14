import { execFile, spawn, type ChildProcess } from "node:child_process";
import dns from "node:dns";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import packageJson from "../../package.json";
import { externalCliEnv } from "../core/auth-env.ts";
import { PLUGIN_MODE_ICONS, PLUGIN_MODE_ID_PATTERN } from "../core/plugin-modes.ts";
import { PLUGIN_ID_PATTERN, parsePluginManifest, type PluginInfo, type PluginModeMetadata } from "../core/plugins.ts";
import type { StoreCatalogPlugin, StoreCatalogRepository, StoreCatalogResult, StorePluginMode, StoreRegistryPlugin } from "../core/plugin-store-catalog.ts";
import { resolveSettings } from "../core/settings-resolution.ts";
import { isBlockedPluginSourceHost, normalizeAndValidatePluginSourceUrl, type PluginSourceRepo } from "../core/settings.ts";
import { settingsStore } from "../store/settings.ts";
import { readStoreSourceMetadata, STORE_SOURCE_FILE } from "./community-plugin-files.ts";
import { resolveNpmCommand, withoutServerSettings } from "./npm-command.ts";
import { isPluginHostError } from "./plugin-host.ts";
import { getPluginHost, pluginDirectory } from "./plugins.ts";

const execFileAsync = promisify(execFile);

const REGISTRY_CACHE_TTL_MS = 60_000;
const MAX_REDIRECT_HOPS = 5;
const DEFAULT_FETCH_TIMEOUT_MS = 15_000;
const INSTALL_FETCH_TIMEOUT_MS = 60_000;
const BUILD_TIMEOUT_MS = 300_000;
const TASKKILL_TIMEOUT_MS = 5_000;
const RENAME_ATTEMPTS = 10;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const FORBIDDEN_DIST_NAMES = new Set(["data", "node_modules", ".git"]);
const FORBIDDEN_DIST_FILE_RE = /^(?:\.env(?:\..*)?|auth\.json|.*-credentials\.json.*)$/;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export class PluginStoreError extends Error {
	constructor(
		public readonly status: number,
		message: string,
	) {
		super(message);
		this.name = "PluginStoreError";
	}
}

export function isPluginStoreError(error: unknown): error is PluginStoreError {
	return error instanceof PluginStoreError;
}

export type { StoreCatalogPlugin, StoreCatalogRepository, StoreCatalogResult, StorePluginMode, StoreRegistryPlugin };

export interface StoreRegistry {
	version?: number;
	name?: string;
	plugins: StoreRegistryPlugin[];
}

export interface StoreInstallResult {
	ok: true;
	pluginId: string;
	restartRequired: boolean;
	plugins: PluginInfo[];
	conflicts: { id: string; error: string }[];
}

export type LookupFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

export interface FetchWithRedirectGuardOptions {
	timeoutMs?: number;
	accept?: string;
	fetchFn?: typeof fetch;
	lookupFn?: LookupFn;
}

const defaultLookup: LookupFn = (hostname) => dns.promises.lookup(hostname, { all: true });

export function parseSemver(value: unknown): [number, number, number] {
	if (typeof value !== "string" || !SEMVER_RE.test(value)) {
		throw new PluginStoreError(400, `Version must have three numeric components (x.y.z): ${String(value)}`);
	}
	const [major, minor, patch] = value.split(".").map(Number);
	return [major!, minor!, patch!];
}

export function compareSemver(a: string, b: string): number {
	const va = parseSemver(a);
	const vb = parseSemver(b);
	for (let i = 0; i < 3; i++) {
		if (va[i]! > vb[i]!) return 1;
		if (va[i]! < vb[i]!) return -1;
	}
	return 0;
}

export function isSafeRelativePath(value: unknown, options?: { allowDot?: boolean }): value is string {
	if (typeof value !== "string") return false;
	const trimmed = value.trim();
	if (!trimmed || trimmed !== value) return false;
	if (trimmed.includes("\0") || trimmed.includes("\\")) return false;
	if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return false;
	if (trimmed.startsWith("/") || trimmed.endsWith("/")) return false;
	if (trimmed === ".") return Boolean(options?.allowDot);
	const segments = trimmed.split("/");
	return segments.every((seg) => seg.length > 0 && seg !== "." && seg !== "..");
}

function validateModeMetadata(raw: unknown, index: number): StorePluginMode {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		throw new PluginStoreError(400, `Invalid mode entry at index ${index}`);
	}
	const m = raw as Record<string, unknown>;
	if (typeof m.id !== "string" || !PLUGIN_MODE_ID_PATTERN.test(m.id)) {
		throw new PluginStoreError(400, `Invalid mode id at index ${index}`);
	}
	for (const key of ["name", "description", "category"] as const) {
		if (typeof m[key] !== "string" || !m[key].trim()) {
			throw new PluginStoreError(400, `Mode ${key} is required`);
		}
	}
	if (m.icon !== undefined) {
		if (typeof m.icon !== "string" || !(PLUGIN_MODE_ICONS as readonly string[]).includes(m.icon)) {
			throw new PluginStoreError(400, `Unsupported mode icon: ${String(m.icon)}`);
		}
	}
	if (m.difficulty !== undefined && !["beginner", "intermediate", "advanced"].includes(String(m.difficulty))) {
		throw new PluginStoreError(400, `Invalid mode difficulty: ${String(m.difficulty)}`);
	}
	for (const listKey of ["tags", "capabilities"] as const) {
		if (m[listKey] !== undefined) {
			if (!Array.isArray(m[listKey]) || !(m[listKey] as unknown[]).every((item) => typeof item === "string")) {
				throw new PluginStoreError(400, `Mode ${listKey} must be an array of strings`);
			}
		}
	}
	for (const strKey of ["activityType", "image", "readme"] as const) {
		if (m[strKey] !== undefined && typeof m[strKey] !== "string") {
			throw new PluginStoreError(400, `Mode ${strKey} must be a string`);
		}
	}
	return {
		id: m.id,
		name: (m.name as string).trim(),
		description: (m.description as string).trim(),
		category: (m.category as string).trim(),
		...(m.icon !== undefined ? { icon: m.icon as string } : {}),
		...(m.difficulty !== undefined ? { difficulty: m.difficulty as "beginner" | "intermediate" | "advanced" } : {}),
		...(m.tags !== undefined ? { tags: m.tags as string[] } : {}),
		...(m.capabilities !== undefined ? { capabilities: m.capabilities as string[] } : {}),
		...(m.activityType !== undefined ? { activityType: m.activityType as string } : {}),
		...(m.image !== undefined ? { image: m.image as string } : {}),
		...(m.readme !== undefined ? { readme: m.readme as string } : {}),
	};
}

export function parseStoreRegistry(raw: unknown): StoreRegistry {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		throw new PluginStoreError(502, "Invalid registry.json: expected an object");
	}
	const obj = raw as Record<string, unknown>;
	if (!Array.isArray(obj.plugins)) {
		throw new PluginStoreError(502, "Invalid registry.json: plugins must be an array");
	}
	const seenIds = new Set<string>();
	const plugins: StoreRegistryPlugin[] = obj.plugins.map((entry, idx) => {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
			throw new PluginStoreError(502, `Invalid registry plugin entry at index ${idx}`);
		}
		const p = entry as Record<string, unknown>;
		if (typeof p.id !== "string" || !PLUGIN_ID_PATTERN.test(p.id)) {
			throw new PluginStoreError(502, `Invalid plugin id in registry: ${String(p.id)}`);
		}
		if (seenIds.has(p.id)) {
			throw new PluginStoreError(502, `Duplicate plugin id in registry: ${p.id}`);
		}
		seenIds.add(p.id);
		if (typeof p.name !== "string" || !p.name.trim()) {
			throw new PluginStoreError(502, `Plugin ${p.id} is missing a valid name`);
		}
		try {
			parseSemver(p.version);
			parseSemver(p.minAppVersion);
		} catch (error) {
			throw new PluginStoreError(502, error instanceof Error ? error.message : "Invalid plugin version in registry");
		}
		if (!isSafeRelativePath(p.path, { allowDot: true })) {
			throw new PluginStoreError(502, `Plugin ${p.id} has an unsafe path`);
		}
		if (p.readmePath !== undefined && !isSafeRelativePath(p.readmePath, { allowDot: false })) {
			throw new PluginStoreError(502, `Plugin ${p.id} has an unsafe readmePath`);
		}
		let tarballUrl: string | undefined;
		if (p.tarballUrl !== undefined) {
			if (typeof p.tarballUrl !== "string") {
				throw new PluginStoreError(502, `Plugin ${p.id} tarballUrl must be a string`);
			}
			const validated = normalizeAndValidatePluginSourceUrl(p.tarballUrl);
			if (!validated.ok) {
				throw new PluginStoreError(502, `Plugin ${p.id} has an invalid tarballUrl: ${validated.error}`);
			}
			tarballUrl = validated.url;
		}
		for (const optStr of ["description", "author", "image"] as const) {
			if (p[optStr] !== undefined && typeof p[optStr] !== "string") {
				throw new PluginStoreError(502, `Plugin ${p.id} ${optStr} must be a string`);
			}
		}
		for (const optList of ["tags", "capabilities"] as const) {
			if (p[optList] !== undefined) {
				if (!Array.isArray(p[optList]) || !(p[optList] as unknown[]).every((item) => typeof item === "string")) {
					throw new PluginStoreError(502, `Plugin ${p.id} ${optList} must be an array of strings`);
				}
			}
		}
		let modes: StorePluginMode[] | undefined;
		if (p.modes !== undefined) {
			if (!Array.isArray(p.modes)) {
				throw new PluginStoreError(502, `Plugin ${p.id} modes must be an array`);
			}
			modes = p.modes.map((m, mIdx) => validateModeMetadata(m, mIdx));
		}
		return {
			id: p.id,
			name: p.name.trim(),
			version: p.version as string,
			minAppVersion: p.minAppVersion as string,
			path: p.path,
			...(p.description !== undefined ? { description: p.description as string } : {}),
			...(p.author !== undefined ? { author: p.author as string } : {}),
			...(p.readmePath !== undefined ? { readmePath: p.readmePath as string } : {}),
			...(tarballUrl !== undefined ? { tarballUrl } : {}),
			...(p.image !== undefined ? { image: p.image as string } : {}),
			...(p.tags !== undefined ? { tags: p.tags as string[] } : {}),
			...(p.capabilities !== undefined ? { capabilities: p.capabilities as string[] } : {}),
			...(modes !== undefined ? { modes } : {}),
		};
	});
	return {
		...(typeof obj.version === "number" ? { version: obj.version } : {}),
		...(typeof obj.name === "string" ? { name: obj.name } : {}),
		plugins,
	};
}

async function assertHostnameNotBlocked(hostname: string, lookupFn: LookupFn): Promise<void> {
	if (isBlockedPluginSourceHost(hostname)) {
		throw new PluginStoreError(400, "Blocked plugin source host");
	}
	try {
		const records = await lookupFn(hostname);
		for (const record of records) {
			if (isBlockedPluginSourceHost(record.address)) {
				throw new PluginStoreError(400, "Plugin source resolves to a blocked IP address");
			}
		}
	} catch (error) {
		if (error instanceof PluginStoreError) throw error;
		// Allow fetch to surface genuine network/DNS errors unless a blocked IP was resolved.
	}
}

export async function fetchWithRedirectGuard(
	url: string,
	options: FetchWithRedirectGuardOptions = {},
): Promise<Response> {
	const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
	const fetchFn = options.fetchFn ?? globalThis.fetch;
	const lookupFn = options.lookupFn ?? defaultLookup;

	const initial = normalizeAndValidatePluginSourceUrl(url);
	if (!initial.ok) {
		throw new PluginStoreError(400, initial.error);
	}

	let currentUrl = initial.url;
	for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
		const parsed = new URL(currentUrl);
		await assertHostnameNotBlocked(parsed.hostname, lookupFn);

		const headers: Record<string, string> = {};
		if (options.accept) headers.Accept = options.accept;

		const response = await fetchFn(currentUrl, {
			redirect: "manual",
			signal: AbortSignal.timeout(timeoutMs),
			...(Object.keys(headers).length > 0 ? { headers } : {}),
		});

		if (!REDIRECT_STATUSES.has(response.status)) {
			return response;
		}

		await response.body?.cancel().catch(() => {});
		if (hop === MAX_REDIRECT_HOPS) {
			throw new PluginStoreError(502, "Too many redirects while fetching plugin source");
		}
		const location = response.headers.get("location");
		if (!location) {
			throw new PluginStoreError(502, "Redirect response missing Location header");
		}
		let resolvedNext: string;
		try {
			resolvedNext = new URL(location, currentUrl).toString();
		} catch {
			throw new PluginStoreError(502, "Invalid redirect Location URL");
		}
		const validatedNext = normalizeAndValidatePluginSourceUrl(resolvedNext);
		if (!validatedNext.ok) {
			throw new PluginStoreError(400, `Blocked redirect target: ${validatedNext.error}`);
		}
		currentUrl = validatedNext.url;
	}

	throw new PluginStoreError(502, "Too many redirects while fetching plugin source");
}

interface ResolvedGithubSource {
	owner: string;
	repo: string;
	branches: string[];
	explicitBranch: boolean;
}

interface ResolvedRegistrySource {
	normalizedUrl: string;
	github?: ResolvedGithubSource;
	directRegistryUrl?: string;
}

export function resolveRegistrySource(sourceUrl: string): ResolvedRegistrySource {
	const validated = normalizeAndValidatePluginSourceUrl(sourceUrl);
	if (!validated.ok) {
		throw new PluginStoreError(400, validated.error);
	}
	const parsed = new URL(validated.url);
	const host = parsed.hostname.toLowerCase();

	if (host === "github.com") {
		const segments = parsed.pathname.split("/").filter(Boolean);
		if (segments.length < 2) {
			throw new PluginStoreError(400, "GitHub repository URL must include owner and repo");
		}
		const owner = segments[0]!;
		const repo = segments[1]!.replace(/\.git$/i, "");
		let branch: string | undefined;
		if (segments.length >= 4 && segments[2] === "tree") {
			branch = segments.slice(3).join("/");
		} else if (parsed.hash && parsed.hash.length > 1) {
			branch = decodeURIComponent(parsed.hash.slice(1));
		}
		if (branch) {
			return {
				normalizedUrl: validated.url,
				github: {
					owner,
					repo,
					branches: branch === "main" ? ["main", "master"] : [branch],
					explicitBranch: branch !== "main",
				},
			};
		}
		return {
			normalizedUrl: validated.url,
			github: { owner, repo, branches: ["main", "master"], explicitBranch: false },
		};
	}

	if (host === "raw.githubusercontent.com") {
		const segments = parsed.pathname.split("/").filter(Boolean);
		if (segments.length >= 4) {
			const [owner, repo, branch] = segments;
			return {
				normalizedUrl: validated.url,
				directRegistryUrl: validated.url,
				github: { owner: owner!, repo: repo!, branches: [branch!], explicitBranch: true },
			};
		}
	}

	return {
		normalizedUrl: validated.url,
		directRegistryUrl: validated.url,
	};
}

interface CachedRegistryEntry {
	fetchedAt: number;
	resolvedBranch?: string;
	github?: { owner: string; repo: string; branch: string };
	registryUrl: string;
	registry: StoreRegistry;
}

function validateTarEntryName(name: string): void {
	if (!name || name.includes("\0") || name.includes("\\")) {
		throw new PluginStoreError(502, `Unsafe tar entry path: ${name}`);
	}
	if (name.startsWith("/")) {
		throw new PluginStoreError(502, `Tar entry must not be absolute: ${name}`);
	}
	const trimmed = name.replace(/\/+$/, "");
	if (!trimmed) return;
	const segments = trimmed.split("/");
	if (segments.some((seg) => seg === "..")) {
		throw new PluginStoreError(502, `Tar entry contains path traversal: ${name}`);
	}
}

/** Windows ships bsdtar; a GNU tar earlier in PATH would read "C:\\..." as a remote host. */
function tarCommand(): string {
	const root = process.platform === "win32" ? process.env.SystemRoot : undefined;
	const system = root && path.join(/* turbopackIgnore: true */ root, "System32", "tar.exe");
	return system && fs.existsSync(system) ? system : "tar";
}

async function inspectAndExtractTarGz(archivePath: string, extractDir: string): Promise<void> {
	const tar = tarCommand();
	const [{ stdout: listOut }, { stdout: verboseOut }] = await Promise.all([
		execFileAsync(tar, ["-tzf", archivePath], { maxBuffer: 16 * 1024 * 1024, windowsHide: true }),
		execFileAsync(tar, ["-tvzf", archivePath], { maxBuffer: 16 * 1024 * 1024, windowsHide: true }),
	]);

	for (const line of listOut.split(/\r?\n/)) {
		if (!line) continue;
		validateTarEntryName(line);
	}

	for (const line of verboseOut.split(/\r?\n/)) {
		if (!line) continue;
		const typeChar = line[0];
		if (typeChar !== "-" && typeChar !== "d") {
			throw new PluginStoreError(502, `Refusing non-regular tar entry (${typeChar}): ${line}`);
		}
	}

	await execFileAsync(tar, ["-xzf", archivePath, "-C", extractDir, "--no-same-owner", "--no-same-permissions"], { windowsHide: true });
}

function locatePluginDirInExtracted(extractDir: string, pluginRelativePath: string): { repoRoot: string; pluginDir: string } {
	const directCandidate = path.resolve(/* turbopackIgnore: true */ extractDir, pluginRelativePath);
	let repoRoot = extractDir;
	if (!fs.existsSync(directCandidate)) {
		const topEntries = fs.readdirSync(extractDir, { withFileTypes: true }).filter((d) => d.isDirectory());
		if (topEntries.length === 1) {
			const nestedRoot = path.join(/* turbopackIgnore: true */ extractDir, topEntries[0]!.name);
			if (fs.existsSync(path.resolve(/* turbopackIgnore: true */ nestedRoot, pluginRelativePath))) {
				repoRoot = nestedRoot;
			}
		}
	}

	const realRoot = fs.realpathSync(repoRoot);
	const pluginDir = path.resolve(/* turbopackIgnore: true */ realRoot, pluginRelativePath);
	if (!fs.existsSync(pluginDir)) {
		throw new PluginStoreError(404, `Plugin path '${pluginRelativePath}' not found in repository archive`);
	}
	const realPluginDir = fs.realpathSync(pluginDir);
	const rel = path.relative(realRoot, realPluginDir);
	if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
		throw new PluginStoreError(400, "Plugin path escapes repository root");
	}
	return { repoRoot: realRoot, pluginDir: realPluginDir };
}

/** Plugin install scripts are third-party code: no stored keys or app-server settings. */
function npmEnv(): NodeJS.ProcessEnv {
	return withoutServerSettings(externalCliEnv(), process.platform);
}

function isFile(filePath: string): boolean {
	try {
		return fs.statSync(/* turbopackIgnore: true */ filePath).isFile();
	} catch {
		return false;
	}
}

/** Kill npm together with the scripts it started. */
export async function killProcessTree(
	child: Pick<ChildProcess, "pid" | "kill">,
	{ platform = process.platform, run = execFileAsync as (file: string, args: string[], options: { windowsHide: boolean; timeout: number }) => Promise<unknown> } = {},
): Promise<void> {
	if (!child.pid) return;
	try {
		if (platform === "win32") {
			const root = process.env.SystemRoot;
			const taskkill = root ? path.join(/* turbopackIgnore: true */ root, "System32", "taskkill.exe") : "taskkill";
			await run(taskkill, ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: TASKKILL_TIMEOUT_MS });
		} else {
			process.kill(-child.pid, "SIGKILL");
		}
	} catch {
		try {
			child.kill("SIGKILL");
		} catch {}
	}
}

const NPM_MISSING_MESSAGE = "Node.js and npm are required to install plugins, but npm was not found in PATH";

function runNpmCommand(args: string[], cwd: string, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new PluginStoreError(499, "Plugin build aborted"));
			return;
		}
		const env = npmEnv();
		const npm = resolveNpmCommand({ env, platform: process.platform, isFile });
		if (!npm) {
			reject(new PluginStoreError(502, NPM_MISSING_MESSAGE));
			return;
		}
		const child = spawn(npm.command, [...npm.prefixArgs, ...args], {
			cwd,
			// POSIX: own process group for the tree kill. Windows: detaching would give
			// every script its own visible console.
			detached: process.platform !== "win32",
			windowsHide: true,
			stdio: ["ignore", "pipe", "pipe"],
			env,
		});

		let stderr = "";
		let settled = false;
		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			signal?.removeEventListener("abort", onAbort);
			// Reject after the kill: Windows cannot remove a directory still in use.
			void killProcessTree(child).then(() =>
				reject(new PluginStoreError(502, `npm ${args[0]} timed out after ${BUILD_TIMEOUT_MS / 1000}s`)));
		}, BUILD_TIMEOUT_MS);

		const onAbort = () => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			void killProcessTree(child).then(() => reject(new PluginStoreError(499, "Plugin build aborted")));
		};
		signal?.addEventListener("abort", onAbort, { once: true });

		child.stderr?.on("data", (chunk: Buffer) => {
			if (stderr.length < 4096) stderr += chunk.toString("utf8");
		});
		child.on("error", (err: NodeJS.ErrnoException) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			const message = err.code === "ENOENT" ? NPM_MISSING_MESSAGE : `Failed to run npm ${args[0]}: ${err.message}`;
			reject(new PluginStoreError(502, message));
		});
		child.on("close", (code) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			if (code === 0) resolve();
			else reject(new PluginStoreError(502, `npm ${args.join(" ")} failed (exit ${code}): ${stderr.trim() || "unknown error"}`));
		});
	});
}

function collectSafeDistFiles(distDir: string, rootDir = distDir): string[] {
	const rootStat = fs.lstatSync(distDir);
	if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
		throw new PluginStoreError(400, "Refusing non-directory or symlink dist/");
	}
	const files: string[] = [];
	for (const name of fs.readdirSync(distDir).sort()) {
		const full = path.join(/* turbopackIgnore: true */ distDir, name);
		const stat = fs.lstatSync(full);
		if (stat.isSymbolicLink()) {
			throw new PluginStoreError(400, `Refusing symlink inside dist/: ${path.relative(rootDir, full)}`);
		}
		if (FORBIDDEN_DIST_NAMES.has(name) || FORBIDDEN_DIST_FILE_RE.test(name)) {
			throw new PluginStoreError(400, `Refusing forbidden entry inside dist/: ${path.relative(rootDir, full)}`);
		}
		if (stat.isDirectory()) {
			files.push(...collectSafeDistFiles(full, rootDir));
		} else if (stat.isFile()) {
			files.push(full);
		} else {
			throw new PluginStoreError(400, `Refusing special file inside dist/: ${path.relative(rootDir, full)}`);
		}
	}
	return files;
}

function assertCleanTargetDirectory(targetDir: string, expectedKind: "directory", optional: boolean): boolean {
	const stat = fs.lstatSync(targetDir, { throwIfNoEntry: false });
	if (!stat) {
		if (optional) return false;
		throw new PluginStoreError(500, `Missing target directory: ${targetDir}`);
	}
	if (stat.isSymbolicLink() || (expectedKind === "directory" && !stat.isDirectory())) {
		throw new PluginStoreError(400, `Refusing unsafe target path: ${targetDir}`);
	}
	return true;
}

/**
 * Windows virus scanners and indexers briefly lock files that were just written. A lock that
 * outlasts the retries is usually a native module the running app has loaded.
 */
export async function renameWithRetry(
	from: string,
	to: string,
	{ platform = process.platform, rename = fs.renameSync as (from: string, to: string) => void, wait = sleep as (ms: number) => Promise<unknown> } = {},
): Promise<void> {
	for (let attempt = 1; ; attempt++) {
		try {
			rename(from, to);
			return;
		} catch (error) {
			const { code } = error as NodeJS.ErrnoException;
			const locked = code === "EPERM" || code === "EACCES" || code === "EBUSY";
			if (platform !== "win32" || !locked) throw error;
			if (attempt === RENAME_ATTEMPTS) {
				throw new PluginStoreError(
					409,
					"The plugin's files are in use and could not be replaced. Restart LearnHarness and try the update again. If it still fails, disable the plugin, restart, and then update it.",
				);
			}
			await wait(attempt * 50);
		}
	}
}

/** Best effort: a locked leftover must not replace the install's own result. */
function removeTemporary(dir: string): void {
	try {
		fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	} catch (error) {
		console.warn(`Could not remove temporary plugin directory ${dir}:`, error);
	}
}

let pendingInstall: Promise<unknown> = Promise.resolve();

/** One swap at a time: the rename retries yield, and two swaps must not interleave. */
function installDistAtomically(sourceDistDir: string, pluginsDir: string, pluginId: string, appVersion: string): Promise<void> {
	const run = pendingInstall.then(() => swapDist(sourceDistDir, pluginsDir, pluginId, appVersion));
	pendingInstall = run.catch(() => {});
	return run;
}

async function swapDist(sourceDistDir: string, pluginsDir: string, pluginId: string, appVersion: string): Promise<void> {
	const files = collectSafeDistFiles(sourceDistDir);
	const manifestPath = path.join(/* turbopackIgnore: true */ sourceDistDir, "manifest.json");
	if (!fs.existsSync(manifestPath)) {
		throw new PluginStoreError(400, "Plugin dist/manifest.json is missing");
	}
	let parsedManifest;
	try {
		parsedManifest = parsePluginManifest(JSON.parse(fs.readFileSync(manifestPath, "utf8")), pluginId, appVersion);
	} catch (error) {
		throw new PluginStoreError(400, error instanceof Error ? error.message : "Invalid plugin manifest.json");
	}
	for (const entry of [parsedManifest.main, parsedManifest.backend, parsedManifest.styles]) {
		if (!entry) continue;
		const entryPath = path.join(/* turbopackIgnore: true */ sourceDistDir, entry);
		const stat = fs.lstatSync(entryPath, { throwIfNoEntry: false });
		if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
			throw new PluginStoreError(400, `Manifest entry '${entry}' is missing or invalid in dist/`);
		}
	}

	fs.mkdirSync(pluginsDir, { recursive: true });
	assertCleanTargetDirectory(pluginsDir, "directory", false);

	const pluginRoot = path.join(/* turbopackIgnore: true */ pluginsDir, pluginId);
	assertCleanTargetDirectory(pluginRoot, "directory", true);
	fs.mkdirSync(pluginRoot, { recursive: true });
	assertCleanTargetDirectory(pluginRoot, "directory", false);

	const destDist = path.join(/* turbopackIgnore: true */ pluginRoot, "dist");
	const hadDist = assertCleanTargetDirectory(destDist, "directory", true);
	if (fs.lstatSync(path.join(/* turbopackIgnore: true */ destDist, "data"), { throwIfNoEntry: false })) {
		throw new PluginStoreError(400, `Refusing misplaced dist/data in ${destDist}`);
	}

	const stage = fs.mkdtempSync(path.join(/* turbopackIgnore: true */ pluginRoot, ".install-"));
	const next = path.join(/* turbopackIgnore: true */ stage, "next");
	const previous = path.join(/* turbopackIgnore: true */ stage, "previous");
	let movedOld = false;
	let installed = false;
	let keepBackup = false;

	try {
		fs.mkdirSync(next);
		for (const file of files) {
			const rel = path.relative(sourceDistDir, file);
			const out = path.join(/* turbopackIgnore: true */ next, rel);
			fs.mkdirSync(path.dirname(out), { recursive: true });
			fs.copyFileSync(file, out);
		}
		if (hadDist) {
			await renameWithRetry(destDist, previous);
			movedOld = true;
		}
		await renameWithRetry(next, destDist);
		installed = true;
	} catch (error) {
		if (movedOld && !installed) {
			try {
				await renameWithRetry(previous, destDist);
			} catch (rollbackError) {
				keepBackup = true;
				throw new PluginStoreError(
					500,
					`Install failed and rollback failed (backup at ${previous}): ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`,
				);
			}
		}
		throw error;
	} finally {
		if (!keepBackup) {
			removeTemporary(stage);
		}
	}
}

export interface PluginStoreHost {
	list(): PluginInfo[];
	/** The global community opt-in. Store browsing and installs require it. */
	communityEnabled(): boolean;
	conflicts(): { id: string; error: string }[];
	refresh(): Promise<void>;
	uninstallFromStore?(id: string, revision: string, signal: AbortSignal): Promise<void>;
}

export interface PluginStoreDeps {
	getHost?: () => Promise<PluginStoreHost>;
	getRepositories?: () => PluginSourceRepo[];
	pluginsDirectory?: string;
	appVersion?: string;
	fetchFn?: typeof fetch;
	lookupFn?: LookupFn;
	now?: () => number;
	buildPlugin?: (pluginDir: string, signal?: AbortSignal) => Promise<void>;
}

export function createPluginStoreService(deps: PluginStoreDeps = {}) {
	const cache = new Map<string, CachedRegistryEntry>();
	const getNow = deps.now ?? (() => Date.now());
	const appVersion = deps.appVersion ?? packageJson.version;
	const pluginsDir = deps.pluginsDirectory ?? pluginDirectory;
	const getHost = deps.getHost ?? getPluginHost;
	const getRepositories =
		deps.getRepositories ?? (() => resolveSettings(settingsStore.readSettings()).pluginSources.repositories);

	async function fetchRepoRegistry(sourceUrl: string, refresh = false): Promise<CachedRegistryEntry> {
		const resolved = resolveRegistrySource(sourceUrl);
		const now = getNow();
		if (!refresh) {
			const cached = cache.get(resolved.normalizedUrl);
			if (cached && now - cached.fetchedAt < REGISTRY_CACHE_TTL_MS) {
				return cached;
			}
		}

		let entry: CachedRegistryEntry;
		if (resolved.github && !resolved.directRegistryUrl) {
			let lastStatus = 404;
			let fetched: { branch: string; registryUrl: string; registry: StoreRegistry } | null = null;
			for (const branch of resolved.github.branches) {
				const registryUrl = `https://raw.githubusercontent.com/${encodeURIComponent(resolved.github.owner)}/${encodeURIComponent(resolved.github.repo)}/${encodeURIComponent(branch)}/registry.json`;
				const res = await fetchWithRedirectGuard(registryUrl, {
					timeoutMs: DEFAULT_FETCH_TIMEOUT_MS,
					accept: "application/json",
					fetchFn: deps.fetchFn,
					lookupFn: deps.lookupFn,
				});
				if (res.status === 404) {
					lastStatus = 404;
					continue;
				}
				if (!res.ok) {
					throw new PluginStoreError(502, `Failed to fetch registry (${res.status}) from ${registryUrl}`);
				}
				const json = await res.json();
				fetched = { branch, registryUrl, registry: parseStoreRegistry(json) };
				break;
			}
			if (!fetched) {
				throw new PluginStoreError(lastStatus === 404 ? 404 : 502, `registry.json not found in ${resolved.normalizedUrl}`);
			}
			entry = {
				fetchedAt: getNow(),
				resolvedBranch: fetched.branch,
				github: { owner: resolved.github.owner, repo: resolved.github.repo, branch: fetched.branch },
				registryUrl: fetched.registryUrl,
				registry: fetched.registry,
			};
		} else {
			const registryUrl = resolved.directRegistryUrl!;
			const res = await fetchWithRedirectGuard(registryUrl, {
				timeoutMs: DEFAULT_FETCH_TIMEOUT_MS,
				accept: "application/json",
				fetchFn: deps.fetchFn,
				lookupFn: deps.lookupFn,
			});
			if (!res.ok) {
				throw new PluginStoreError(res.status === 404 ? 404 : 502, `Failed to fetch registry (${res.status}) from ${registryUrl}`);
			}
			const json = await res.json();
			entry = {
				fetchedAt: getNow(),
				...(resolved.github
					? {
							resolvedBranch: resolved.github.branches[0],
							github: {
								owner: resolved.github.owner,
								repo: resolved.github.repo,
								branch: resolved.github.branches[0]!,
							},
						}
					: {}),
				registryUrl,
				registry: parseStoreRegistry(json),
			};
		}

		cache.set(resolved.normalizedUrl, entry);
		return entry;
	}

	function requireEnabledRepo(sourceUrl: string): PluginSourceRepo {
		const validated = normalizeAndValidatePluginSourceUrl(sourceUrl);
		if (!validated.ok) {
			throw new PluginStoreError(400, validated.error);
		}
		const repos = getRepositories().filter((r) => r.enabled !== false);
		const match = repos.find((r) => {
			const norm = normalizeAndValidatePluginSourceUrl(r.url);
			return norm.ok && norm.url === validated.url;
		});
		if (!match) {
			throw new PluginStoreError(404, "Plugin source repository is not configured or enabled");
		}
		return match;
	}

	function requireCommunityEnabled(host: PluginStoreHost): void {
		if (!host.communityEnabled()) throw new PluginStoreError(409, "Turn on community plugins before browsing.");
	}

	async function getStoreCatalog(options: { refresh?: boolean } = {}): Promise<StoreCatalogResult> {
		const repos = getRepositories().filter((r) => r.enabled !== false);
		const host = await getHost();
		requireCommunityEnabled(host);
		const installedById = new Map(host.list().map((p) => [p.id, p]));

		const repositories: StoreCatalogRepository[] = [];
		const allPlugins: StoreCatalogPlugin[] = [];

		for (const repo of repos) {
			try {
				const fetched = await fetchRepoRegistry(repo.url, Boolean(options.refresh));
				const repoPlugins: StoreCatalogPlugin[] = fetched.registry.plugins.map((plugin) => {
					const existing = installedById.get(plugin.id);
					const sourceMeta = readStoreSourceMetadata(pluginsDir, plugin.id);
					const compatible = compareSemver(plugin.minAppVersion, appVersion) <= 0;
					const installable = Boolean(fetched.github || plugin.tarballUrl);
					const isCoreConflict = existing?.origin === "core";
					const installedVersion = existing?.manifest?.version ?? null;
					const updateAvailable = Boolean(installedVersion && compareSemver(plugin.version, installedVersion) > 0);
					const restartRequired = Boolean(existing?.error && /restart required/i.test(existing.error));

					return {
						...plugin,
						sourceId: repo.id,
						sourceUrl: repo.url,
						...(repo.label !== undefined ? { sourceLabel: repo.label } : {}),
						...(fetched.resolvedBranch !== undefined ? { resolvedBranch: fetched.resolvedBranch } : {}),
						compatible,
						installable,
						isCoreConflict,
						installedVersion,
						installedEnabled: Boolean(existing?.enabled),
						installedSourceUrl: sourceMeta?.sourceUrl ?? null,
						updateAvailable,
						restartRequired,
					};
				});
				repositories.push({
					id: repo.id,
					url: repo.url,
					...(repo.label !== undefined ? { label: repo.label } : {}),
					...(fetched.resolvedBranch !== undefined ? { resolvedBranch: fetched.resolvedBranch } : {}),
					plugins: repoPlugins,
				});
				allPlugins.push(...repoPlugins);
			} catch (error) {
				repositories.push({
					id: repo.id,
					url: repo.url,
					...(repo.label !== undefined ? { label: repo.label } : {}),
					error: error instanceof Error ? error.message : String(error),
					plugins: [],
				});
			}
		}

		return { repositories, plugins: allPlugins };
	}

	async function getStorePluginReadme(input: { sourceUrl: string; pluginId: string }): Promise<{ readme: string | null }> {
		requireCommunityEnabled(await getHost());
		if (!PLUGIN_ID_PATTERN.test(input.pluginId)) {
			throw new PluginStoreError(400, "Invalid plugin id");
		}
		const repo = requireEnabledRepo(input.sourceUrl);
		const fetched = await fetchRepoRegistry(repo.url);
		const plugin = fetched.registry.plugins.find((p) => p.id === input.pluginId);
		if (!plugin) {
			throw new PluginStoreError(404, `Plugin '${input.pluginId}' not found in repository`);
		}
		if (!plugin.readmePath) {
			return { readme: null };
		}

		let readmeUrl: string;
		if (fetched.github) {
			const encodedPath = plugin.readmePath.split("/").map(encodeURIComponent).join("/");
			readmeUrl = `https://raw.githubusercontent.com/${encodeURIComponent(fetched.github.owner)}/${encodeURIComponent(fetched.github.repo)}/${encodeURIComponent(fetched.github.branch)}/${encodedPath}`;
		} else {
			readmeUrl = new URL(plugin.readmePath, fetched.registryUrl).toString();
		}

		const res = await fetchWithRedirectGuard(readmeUrl, {
			timeoutMs: DEFAULT_FETCH_TIMEOUT_MS,
			accept: "text/markdown, text/plain",
			fetchFn: deps.fetchFn,
			lookupFn: deps.lookupFn,
		});
		if (res.status === 404) {
			return { readme: null };
		}
		if (!res.ok) {
			throw new PluginStoreError(502, `Failed to fetch README (${res.status})`);
		}
		return { readme: await res.text() };
	}

	async function defaultBuildPlugin(pluginDir: string, signal?: AbortSignal): Promise<void> {
		const hasLockfile = fs.existsSync(path.join(/* turbopackIgnore: true */ pluginDir, "package-lock.json"));
		await runNpmCommand([hasLockfile ? "ci" : "install"], pluginDir, signal);
		await runNpmCommand(["run", "build"], pluginDir, signal);
	}

	async function installStorePlugin(
		input: { sourceUrl: string; pluginId: string },
		options: { signal?: AbortSignal } = {},
	): Promise<StoreInstallResult> {
		const host = await getHost();
		requireCommunityEnabled(host);
		if (!PLUGIN_ID_PATTERN.test(input.pluginId)) {
			throw new PluginStoreError(400, "Invalid plugin id");
		}
		const repo = requireEnabledRepo(input.sourceUrl);
		const fetched = await fetchRepoRegistry(repo.url);
		const plugin = fetched.registry.plugins.find((p) => p.id === input.pluginId);
		if (!plugin) {
			throw new PluginStoreError(404, `Plugin '${input.pluginId}' not found in repository`);
		}
		if (compareSemver(plugin.minAppVersion, appVersion) > 0) {
			throw new PluginStoreError(400, `Requires LearnHarness ${plugin.minAppVersion} or newer`);
		}

		const tarballUrl = fetched.github
			? `https://github.com/${encodeURIComponent(fetched.github.owner)}/${encodeURIComponent(fetched.github.repo)}/archive/refs/heads/${encodeURIComponent(fetched.github.branch)}.tar.gz`
			: plugin.tarballUrl;
		if (!tarballUrl) {
			throw new PluginStoreError(400, `Plugin '${input.pluginId}' is not installable (no tarball source)`);
		}

		const existing = host.list().find((p) => p.id === input.pluginId);
		if (existing?.origin === "core") {
			throw new PluginStoreError(409, `Plugin '${input.pluginId}' is a core plugin and cannot be overwritten by the store`);
		}
		const wasLoaded = Boolean(existing?.manifest);

		const tempDir = fs.mkdtempSync(path.join(/* turbopackIgnore: true */ os.tmpdir(), "lh-plugin-store-"));
		try {
			let res = await fetchWithRedirectGuard(tarballUrl, {
				timeoutMs: INSTALL_FETCH_TIMEOUT_MS,
				accept: "application/gzip, application/x-gzip, application/octet-stream",
				fetchFn: deps.fetchFn,
				lookupFn: deps.lookupFn,
			});
			if (res.status === 404 && fetched.github && fetched.github.branch === "main") {
				const fallbackUrl = `https://github.com/${encodeURIComponent(fetched.github.owner)}/${encodeURIComponent(fetched.github.repo)}/archive/refs/heads/master.tar.gz`;
				res = await fetchWithRedirectGuard(fallbackUrl, {
					timeoutMs: INSTALL_FETCH_TIMEOUT_MS,
					accept: "application/gzip, application/x-gzip, application/octet-stream",
					fetchFn: deps.fetchFn,
					lookupFn: deps.lookupFn,
				});
			}
			if (!res.ok) {
				throw new PluginStoreError(502, `Failed to download plugin archive (${res.status})`);
			}

			const archiveBytes = Buffer.from(await res.arrayBuffer());
			const archivePath = path.join(/* turbopackIgnore: true */ tempDir, "archive.tar.gz");
			const extractDir = path.join(/* turbopackIgnore: true */ tempDir, "extract");
			fs.writeFileSync(archivePath, archiveBytes);
			fs.mkdirSync(extractDir);

			await inspectAndExtractTarGz(archivePath, extractDir);
			const { pluginDir } = locatePluginDirInExtracted(extractDir, plugin.path);

			const distDir = path.join(/* turbopackIgnore: true */ pluginDir, "dist");
			if (!fs.existsSync(path.join(/* turbopackIgnore: true */ distDir, "manifest.json"))) {
				if (!fs.existsSync(path.join(/* turbopackIgnore: true */ pluginDir, "package.json"))) {
					throw new PluginStoreError(400, `Plugin '${input.pluginId}' has neither dist/manifest.json nor package.json`);
				}
				const buildFn = deps.buildPlugin ?? defaultBuildPlugin;
				await buildFn(pluginDir, options.signal);
				if (!fs.existsSync(path.join(/* turbopackIgnore: true */ distDir, "manifest.json"))) {
					throw new PluginStoreError(502, `Plugin '${input.pluginId}' build did not produce dist/manifest.json`);
				}
			}

			await installDistAtomically(distDir, pluginsDir, input.pluginId, appVersion);
			const sourceMetaPath = path.join(/* turbopackIgnore: true */ pluginsDir, input.pluginId, STORE_SOURCE_FILE);
			fs.writeFileSync(
				sourceMetaPath,
				JSON.stringify({ sourceUrl: repo.url, installedAt: new Date(getNow()).toISOString() }, null, 2),
			);

			// Like catalog installs, a new build stays off until the user enables it.
			await host.refresh();

			return {
				ok: true,
				pluginId: input.pluginId,
				restartRequired: wasLoaded,
				plugins: host.list(),
				conflicts: host.conflicts(),
			};
		} finally {
			removeTemporary(tempDir);
		}
	}

	async function uninstallStorePlugin(input: { pluginId: string; revision: string }, options: { signal?: AbortSignal } = {}): Promise<void> {
		const host = await getHost();
		if (!host.uninstallFromStore) throw new PluginStoreError(503, "Plugin uninstall unavailable");
		await host.uninstallFromStore(input.pluginId, input.revision, options.signal ?? new AbortController().signal);
	}

	return {
		uninstallStorePlugin,
		getStoreCatalog,
		getStorePluginReadme,
		installStorePlugin,
		clearCache: () => cache.clear(),
	};
}

const defaultStoreService = createPluginStoreService();

export const getStoreCatalog = defaultStoreService.getStoreCatalog;
export const getStorePluginReadme = defaultStoreService.getStorePluginReadme;
export const installStorePlugin = defaultStoreService.installStorePlugin;
export const uninstallStorePlugin = defaultStoreService.uninstallStorePlugin;

export function pluginStoreErrorStatus(error: unknown): { status: number; message: string } {
	if (isPluginStoreError(error) || isPluginHostError(error)) {
		return { status: error.status, message: error.message };
	}
	return { status: 500, message: error instanceof Error ? error.message : "Plugin store request failed" };
}
