import { execFile } from "node:child_process";
import { mkdir, mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnAcpClient } from "./acp-client.ts";
import type { AntigravityUsageGroup } from "../../core/contracts/antigravity.ts";
import { type ResolvedAntigravityRuntime, compareSemver, parseAntigravityCliVersion } from "./installation.ts";
import { ANTIGRAVITY_DISABLE_NATIVE_AUTO_UPDATE, acquireAntigravityProcessLease, setEnvKey } from "./process-gate.ts";
import {
	buildAntigravityEnvironment,
	resolveAntigravityProfileDir,
	touchAntigravityKeyringUnavailable,
} from "./profile.ts";

const INIT_TIMEOUT_MS = 3_000;
const ACCOUNT_TIMEOUT_MS = 5_000;
const MAX_LOG_BYTES = 128 * 1024;

/** Read the account confirmed by this ACP process using its own fresh auth log. */
export async function readAntigravityAccountEmail(
	runtime: ResolvedAntigravityRuntime,
	options: { profileDir: string; baseEnv?: NodeJS.ProcessEnv; disableTelemetry?: boolean },
): Promise<string | null> {
	if (runtime.kind !== "cli") return null;

	let runDir: string | undefined;
	try {
		runDir = await mkdtemp(join(tmpdir(), "lh-agy-account-"));
		const logPath = join(runDir, "account.log");
		const client = spawnAcpClient({
			cwd: runDir,
			env: buildAntigravityEnvironment({
				baseEnv: options.baseEnv,
				geminiHome: options.profileDir,
				tempDir: runDir,
				harnessPath: runtime.harnessPath,
			}),
			runtime: { ...runtime, args: [...runtime.args, "--process-per-session=false", "--log-file", logPath] },
			profileDir: options.profileDir,
			disableTelemetry: options.disableTelemetry,
		});
		try {
			await client.initialize(INIT_TIMEOUT_MS);
			// Listing authenticates the existing profile without opening a new chat or sending a prompt.
			await client.sessionList(runDir, ACCOUNT_TIMEOUT_MS);
		} finally {
			await client.close();
		}

		return await readAuthenticatedEmail(logPath);
	} catch {
		return null;
	} finally {
		if (runDir) {
			await rm(runDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }).catch(() => undefined);
		}
	}
}

async function readAuthenticatedEmail(logPath: string): Promise<string | null> {
	const log = await open(logPath, "r");
	try {
		const buffer = Buffer.alloc(MAX_LOG_BYTES + 1);
		const { bytesRead } = await log.read(buffer, 0, buffer.length, 0);
		if (bytesRead > MAX_LOG_BYTES) return null;
		const content = buffer.toString("utf8", 0, bytesRead);
		const event = /^I\d{4} \d{2}:\d{2}:\d{2}\.\d+ +\d+ server_oauth\.go:\d+\] OAuth: authenticated successfully as ([a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+)\r?$/gim;
		const email = Array.from(content.matchAll(event)).at(-1)?.[1];
		return email && email.length <= 254 ? email : null;
	} finally {
		await log.close();
	}
}

function isObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseQuotaReset(value: unknown): string | null {
	if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value)) return null;
	const date = new Date(value);
	if (!Number.isFinite(date.getTime()) || date.getTime() <= 0) return null;
	return date.toISOString().slice(0, 19) === value.slice(0, 19) ? value : null;
}

export function parseAntigravityUsage(
	stdout: string,
	expectedEmail: string,
	authenticatedEmail: string | null,
): AntigravityUsageGroup[] | null {
	if (!authenticatedEmail || authenticatedEmail.toLowerCase() !== expectedEmail.toLowerCase()) return null;
	let result: unknown;
	try {
		result = JSON.parse(stdout);
	} catch {
		return null;
	}
	if (!isObject(result) || result.status !== "SUCCESS" || result.num_turns !== 0 || !isObject(result.command)) return null;
	const { name, data } = result.command;
	if (name !== "usage" || !isObject(data) || !Array.isArray(data.groups) || data.groups.length === 0) return null;

	const groups: AntigravityUsageGroup[] = [];
	for (const group of data.groups) {
		if (!isObject(group) || typeof group.name !== "string" || !group.name ||
			!Array.isArray(group.buckets) || group.buckets.length === 0) return null;
		const buckets: AntigravityUsageGroup["buckets"] = [];
		for (const bucket of group.buckets) {
			if (!isObject(bucket)) return null;
			const { id, name, window, remaining_fraction: fraction, reset_time: reset } = bucket;
			if (typeof id !== "string" || !id || typeof name !== "string" || !name || typeof window !== "string" || !window ||
				typeof fraction !== "number" || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) return null;
			buckets.push({ id, name, window, remainingFraction: fraction, resetAt: parseQuotaReset(reset) });
		}
		groups.push({ name: group.name, buckets });
	}
	return groups;
}

/** Query the local CLI quota command and accept it only for the confirmed ACP account. */
export async function readAntigravityUsage(
	runtime: ResolvedAntigravityRuntime,
	expectedEmail: string,
	options: { profileDir?: string; baseEnv?: NodeJS.ProcessEnv; disableTelemetry?: boolean } = {},
): Promise<AntigravityUsageGroup[] | null> {
	const version = runtime.version && parseAntigravityCliVersion(runtime.version);
	if (runtime.kind !== "cli" || !version || compareSemver(version, "1.5.22") < 0 || !expectedEmail) return null;

	let runDir: string | undefined;
	try {
		const cwd = runDir = await mkdtemp(join(tmpdir(), "lh-agy-usage-"));
		const tempDir = join(cwd, "tmp");
		await mkdir(tempDir, { recursive: true, mode: 0o700 });
		const profileDir = options.profileDir ?? resolveAntigravityProfileDir({ env: options.baseEnv });
		try {
			touchAntigravityKeyringUnavailable(profileDir);
		} catch {
			// Best-effort refresh; do not block synthetic tests without a persistent profile dir.
		}
		const logPath = join(cwd, "usage.log");
		const env = buildAntigravityEnvironment({
			baseEnv: options.baseEnv,
			geminiHome: profileDir,
			tempDir,
			harnessPath: runtime.harnessPath,
		});
		setEnvKey(env, ANTIGRAVITY_DISABLE_NATIVE_AUTO_UPDATE, "true");
		// Keep --print "/usage": `agy usage` rejects --disable-telemetry, --gemini-dir, and
		// --app-data-dir, which are needed to stay isolated in profileDir/antigravity-acp.
		const args = [
			...(options.disableTelemetry !== false ? ["--disable-telemetry"] : []),
			"--gemini-dir", profileDir,
			"--app-data-dir", "antigravity-acp",
			"--log-file", logPath,
			"--settings", JSON.stringify({ disableSlashCommands: false }),
			"--print", "/usage",
			"--output-format", "json",
		];
		const stdout = await new Promise<string>((resolve, reject) => {
			const lease = acquireAntigravityProcessLease(runtime.executablePath, undefined, { env: options.baseEnv });
			try {
				const child = execFile(runtime.executablePath, args,
					{ cwd, env, windowsHide: true, timeout: 8_000, killSignal: "SIGKILL", maxBuffer: MAX_LOG_BYTES },
					(error, output) => error ? reject(error) : resolve(output));
				lease.track(child);
				child.stdin?.end();
			} catch (error) {
				lease.release();
				reject(error);
			}
		});
		return parseAntigravityUsage(stdout, expectedEmail, await readAuthenticatedEmail(logPath));
	} catch {
		return null;
	} finally {
		if (runDir) {
			await rm(runDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }).catch(() => undefined);
		}
	}
}
