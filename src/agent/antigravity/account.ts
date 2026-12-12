import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ANTIGRAVITY_MINIMUM_ACCOUNT_STATUS_CLI_VERSION, type AntigravityUsageGroup } from "../../core/contracts/antigravity.ts";
import { type ResolvedAntigravityRuntime, compareSemver, parseAntigravityCliVersion } from "./installation.ts";
import { ANTIGRAVITY_DISABLE_NATIVE_AUTO_UPDATE, AntigravityProfileBusyError, acquireAntigravityProcessLease, acquireAntigravityProfileLease, setEnvKey } from "./process-gate.ts";
import {
	buildAntigravityEnvironment,
	resolveAntigravityProfileDir,
	touchAntigravityKeyringUnavailable,
} from "./profile.ts";

const LOGIN_STATUS_TIMEOUT_MS = 8_000;
const USAGE_TIMEOUT_MS = 8_000;
const MAX_OUTPUT_BYTES = 128 * 1024;
const SIGNED_IN_AS = /^Signed in as ([a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+) \(/im;

function runAntigravityCli(
	runtime: ResolvedAntigravityRuntime,
	args: string[],
	options: { cwd: string; env: NodeJS.ProcessEnv; profileDir: string; timeout: number; baseEnv?: NodeJS.ProcessEnv },
): Promise<string> {
	return new Promise<string>((resolve, reject) => {
		const profileLease = acquireAntigravityProfileLease(options.profileDir);
		let lease: ReturnType<typeof acquireAntigravityProcessLease> | undefined;
		try {
			lease = acquireAntigravityProcessLease(runtime.executablePath, undefined, { env: options.baseEnv });
			if (args[0] === "usage") {
				try { touchAntigravityKeyringUnavailable(options.profileDir); } catch { /* Best effort. */ }
			}
			const child = execFile(runtime.executablePath, args,
				{ cwd: options.cwd, env: options.env, windowsHide: true, timeout: options.timeout, killSignal: "SIGKILL", maxBuffer: MAX_OUTPUT_BYTES },
				(error, output) => error ? reject(error) : resolve(output));
			lease.track(child);
			profileLease.track(child);
			child.stdin?.end();
		} catch (error) {
			lease?.release();
			profileLease.release();
			reject(error);
		}
	});
}

/** Extract the account from `agy login --status` ("Signed in as <email> (<method>)."). */
export function parseAntigravityLoginStatus(stdout: string): string | null {
	const email = SIGNED_IN_AS.exec(stdout)?.[1];
	return email && email.length <= 254 ? email : null;
}

/** Only a known older CLI is reported as unsupported; this is not the ACP minimum. */
export function antigravityAccountStatusTooOld(runtime: Pick<ResolvedAntigravityRuntime, "kind" | "version">): boolean {
	const version = runtime.kind === "cli" && runtime.version ? parseAntigravityCliVersion(runtime.version) : null;
	return version !== null && compareSemver(version, ANTIGRAVITY_MINIMUM_ACCOUNT_STATUS_CLI_VERSION) < 0;
}

/** Read the signed-in account of the profile with the documented `agy login --status`. */
export async function readAntigravityAccountEmail(
	runtime: ResolvedAntigravityRuntime,
	options: { profileDir: string; baseEnv?: NodeJS.ProcessEnv },
): Promise<string | null> {
	if (runtime.kind !== "cli" || antigravityAccountStatusTooOld(runtime)) return null;

	let runDir: string | undefined;
	try {
		runDir = await mkdtemp(join(tmpdir(), "lh-agy-account-"));
		const env = buildAntigravityEnvironment({
			baseEnv: options.baseEnv,
			geminiHome: options.profileDir,
			tempDir: runDir,
			harnessPath: runtime.harnessPath,
		});
		setEnvKey(env, ANTIGRAVITY_DISABLE_NATIVE_AUTO_UPDATE, "true");
		// `login` accepts no --gemini-dir/--app-data-dir; GEMINI_HOME selects the profile.
		const stdout = await runAntigravityCli(runtime, ["login", "--status"], {
			cwd: runDir,
			env,
			profileDir: options.profileDir,
			timeout: LOGIN_STATUS_TIMEOUT_MS,
			baseEnv: options.baseEnv,
		});
		return parseAntigravityLoginStatus(stdout);
	} catch (error) {
		if (error instanceof AntigravityProfileBusyError) throw error;
		return null;
	} finally {
		if (runDir) {
			await rm(runDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }).catch(() => undefined);
		}
	}
}

function isObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

const GROUP_MODELS_PREFIX = "Models within this group: ";

function parseGroupModels(description: unknown): string[] {
	if (typeof description !== "string" || !description.startsWith(GROUP_MODELS_PREFIX)) return [];
	return description.slice(GROUP_MODELS_PREFIX.length).split(",").map((name) => name.trim()).filter(Boolean);
}

function parseQuotaReset(value: unknown): string | null {
	if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value)) return null;
	const date = new Date(value);
	if (!Number.isFinite(date.getTime()) || date.getTime() <= 0) return null;
	return date.toISOString().slice(0, 19) === value.slice(0, 19) ? value : null;
}

export function parseAntigravityUsage(stdout: string): AntigravityUsageGroup[] | null {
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
		if (!isObject(group) || typeof group.name !== "string" || !group.name.trim()) continue;
		// Shared plans can report informational groups without metered buckets.
		if (group.buckets != null && !Array.isArray(group.buckets)) continue;
		const buckets: AntigravityUsageGroup["buckets"] = [];
		for (const bucket of Array.isArray(group.buckets) ? group.buckets : []) {
			if (!isObject(bucket)) continue;
			const { id, name, window, remaining_fraction: fraction, reset_time: reset } = bucket;
			if (typeof id !== "string" || !id.trim() || typeof name !== "string" || !name.trim() ||
				typeof window !== "string" || !window.trim()) continue;
			const remainingFraction = typeof fraction === "number" && Number.isFinite(fraction) && fraction >= 0 && fraction <= 1
				? fraction : null;
			buckets.push({ id, name, window, remainingFraction, resetAt: parseQuotaReset(reset) });
		}
		groups.push({ name: group.name, models: parseGroupModels(group.description), buckets });
	}
	return groups.length > 0 ? groups : null;
}

/** Query the documented `agy usage --json` quota command. Callers run it only after
 *  `login --status` confirmed a signed-in account for the same profile. */
export async function readAntigravityUsage(
	runtime: ResolvedAntigravityRuntime,
	options: { profileDir?: string; baseEnv?: NodeJS.ProcessEnv } = {},
): Promise<AntigravityUsageGroup[] | null> {
	const version = runtime.version && parseAntigravityCliVersion(runtime.version);
	if (runtime.kind !== "cli" || !version || compareSemver(version, "1.5.22") < 0) return null;

	let runDir: string | undefined;
	try {
		const cwd = runDir = await mkdtemp(join(tmpdir(), "lh-agy-usage-"));
		const tempDir = join(cwd, "tmp");
		await mkdir(tempDir, { recursive: true, mode: 0o700 });
		const profileDir = options.profileDir ?? resolveAntigravityProfileDir({ env: options.baseEnv });
		const env = buildAntigravityEnvironment({
			baseEnv: options.baseEnv,
			geminiHome: profileDir,
			tempDir,
			harnessPath: runtime.harnessPath,
		});
		setEnvKey(env, ANTIGRAVITY_DISABLE_NATIVE_AUTO_UPDATE, "true");
		// Like `login`, `usage` accepts no --gemini-dir/--app-data-dir/--disable-telemetry;
		// GEMINI_HOME selects the profile. Current CLIs reject those flags before --print too.
		const stdout = await runAntigravityCli(runtime, ["usage", "--json"], { cwd, env, profileDir, timeout: USAGE_TIMEOUT_MS, baseEnv: options.baseEnv });
		return parseAntigravityUsage(stdout);
	} catch (error) {
		if (error instanceof AntigravityProfileBusyError) throw error;
		return null;
	} finally {
		if (runDir) {
			await rm(runDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }).catch(() => undefined);
		}
	}
}

function formatQuotaReset(resetAt: string, now: Date): string {
	const reset = new Date(resetAt);
	const sameDay = reset.toDateString() === now.toDateString();
	return sameDay
		? `at ${reset.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`
		: `on ${reset.toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`;
}

/** The learner-facing reason for a failed turn when the selected model's quota
 *  group reports a used-up window; null when the quota is not the cause. */
export function antigravityQuotaExhaustedMessage(
	groups: readonly AntigravityUsageGroup[] | null,
	modelName: string,
	now = new Date(),
): string | null {
	const group = groups?.find((candidate) => candidate.models.includes(modelName));
	const exhausted = group?.buckets.filter((bucket) => bucket.remainingFraction === 0) ?? [];
	if (!group || exhausted.length === 0) return null;
	// With several used-up windows, the model is usable again after the latest reset.
	const resets = exhausted.map((bucket) => bucket.resetAt).filter((reset): reset is string => reset !== null).sort();
	const reset = resets.at(-1);
	return `Your Antigravity quota for ${group.name} is used up${reset ? ` and resets ${formatQuotaReset(reset, now)}` : ""}. Choose another model to continue.`;
}
