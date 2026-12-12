import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { externalCliEnv } from "../../core/auth-env.ts";
import type { AntigravityUpdateStatus } from "../../core/contracts/antigravity.ts";
import { writeFileAtomicSync } from "../../fs/atomic-write.ts";
import { ANTIGRAVITY_ENV_STRIP_KEYS, ANTIGRAVITY_MINIMUM_CLI_VERSION, ANTIGRAVITY_VERSION_TIMEOUT_MS } from "./constants.ts";
import {
	compareSemver,
	officialAntigravityCliPath,
	parseAntigravityCliVersion,
	readAntigravityCliVersionSyncCached,
	type ResolvedAntigravityRuntime,
} from "./installation.ts";
import {
	ANTIGRAVITY_DISABLE_NATIVE_AUTO_UPDATE,
	antigravityCoordinationDir,
	deleteEnvKeys,
	isAntigravityMaintenanceInProgress,
	isAntigravityUpdateInProgress,
	setEnvKey,
	tryAcquireAntigravityMaintenanceLease,
	type AntigravityProcessLease,
} from "./process-gate.ts";

const UPDATE_INTERVAL_MS = 24 * 60 * 60 * 1_000;
const UPDATE_TIMEOUT_MS = 120_000;
const VERSION_OUTPUT_LIMIT = 4_096;
const STATE_ERROR = "LearnHarness could not access the Antigravity CLI update state.";
const INTERRUPTED_ERROR = "The previous Antigravity CLI update did not finish.";

type UpdateState = Pick<AntigravityUpdateStatus, "lastAttemptAt" | "lastSuccessAt" | "error">;

type StartUpdateResult =
	| { started: true }
	| { started: false; reason: "busy" | "ineligible" | "not-due" | "disabled" | "unavailable" };

const EMPTY_STATE: UpdateState = { lastAttemptAt: null, lastSuccessAt: null, error: null };

export interface AntigravityUpdateSuccessInfo {
	automatic: boolean;
	changed: boolean;
	previousVersion: string | null;
	version: string | null;
}

interface AntigravityUpdateManagerDeps {
	currentRuntime: () => ResolvedAntigravityRuntime | null;
	hasOverride?: () => boolean;
	enabled: () => boolean;
	autoUpdate?: () => boolean;
	onSuccess?: (info: AntigravityUpdateSuccessInfo) => void | Promise<void>;
	coordinationDir?: string;
	env?: NodeJS.ProcessEnv;
	homeDir?: string;
	spawnProcess?: typeof spawn;
	readVersionSync?: (executable: string) => string | null;
	now?: () => number;
	timeoutMs?: number;
}

function readState(file: string): UpdateState {
	let parsed: unknown;
	try {
		parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return EMPTY_STATE;
		if (error instanceof SyntaxError) {
			console.warn("[antigravity] Ignoring corrupted update state:", error.message);
			return EMPTY_STATE;
		}
		throw error;
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		console.warn("[antigravity] Ignoring non-object update state");
		return EMPTY_STATE;
	}
	const raw = parsed as Partial<UpdateState>;
	const validDate = (value: string | null | undefined) =>
		typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
	return {
		lastAttemptAt: validDate(raw.lastAttemptAt),
		lastSuccessAt: validDate(raw.lastSuccessAt),
		error: typeof raw.error === "string" ? raw.error.slice(0, 512) : null,
	};
}

function writeState(file: string, state: UpdateState): void {
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	writeFileAtomicSync(file, JSON.stringify(state), { mode: 0o600 });
}

function isAutoUpdateDisabledByEnv(env: Record<string, string | undefined>): boolean {
	const value = process.platform === "win32"
		? Object.entries(env).find(([key]) => key.toUpperCase() === ANTIGRAVITY_DISABLE_NATIVE_AUTO_UPDATE)?.[1]
		: env[ANTIGRAVITY_DISABLE_NATIVE_AUTO_UPDATE];
	const normalized = value?.trim().toLowerCase();
	return normalized === "true" || normalized === "1";
}

function isDue(state: UpdateState, now: number): boolean {
	if (state.lastAttemptAt === null) return true;
	const last = Date.parse(state.lastAttemptAt);
	return last > now || now - last >= UPDATE_INTERVAL_MS;
}

function normalizedPath(value: string): string {
	const absolute = path.resolve(/* turbopackIgnore: true */ value);
	return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

function realNormalizedPath(value: string): string {
	let resolved: string;
	try {
		resolved = fs.realpathSync.native(value);
	} catch {
		resolved = path.resolve(/* turbopackIgnore: true */ value);
	}
	return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function hasDirectNativeFile(bin: string): boolean {
	try {
		if (!fs.lstatSync(bin).isFile()) return false;
		// Anchor at the real user home or LocalAppData, then reject redirected install folders.
		const userRoot = path.resolve(/* turbopackIgnore: true */ bin, "../../..");
		const expected = path.join(/* turbopackIgnore: true */ fs.realpathSync.native(userRoot), path.relative(userRoot, bin));
		return normalizedPath(fs.realpathSync.native(bin)) === normalizedPath(expected);
	} catch {
		return false;
	}
}

function runNativeCommand(
	executable: string,
	command: "update" | "--version",
	env: NodeJS.ProcessEnv,
	spawnProcess: typeof spawn,
	lease: AntigravityProcessLease,
	timeoutMs: number,
): Promise<{ error: string | null; output: string }> {
	const versionCheck = command === "--version";
	const label = versionCheck ? "Antigravity CLI version check" : "Antigravity CLI updater";
	return new Promise((resolve) => {
		let child: ChildProcess;
		try {
			child = spawnProcess(executable, [command], {
				cwd: os.tmpdir(),
				env,
				stdio: versionCheck ? ["ignore", "pipe", "ignore"] : "ignore",
				windowsHide: true,
			});
		} catch {
			resolve({ error: `${label} could not start.`, output: "" });
			return;
		}
		const output = Buffer.alloc(versionCheck ? VERSION_OUTPUT_LIMIT : 0);
		let bytes = 0;
		child.stdout?.on("data", (chunk: Buffer) => {
			bytes += chunk.copy(output, bytes, 0, output.length - bytes);
		});
		const finish = (error: string | null) => {
			clearTimeout(timer);
			resolve({ error, output: output.toString("utf8", 0, bytes) });
		};
		const timer = setTimeout(() => {
			finish(`${label} timed out.`);
			child.kill("SIGKILL");
		}, timeoutMs);
		timer.unref();
		child.on("error", () => finish(`${label} could not run.`));
		child.once("close", (code, signal) => {
			finish(code === 0 ? null : `${label} exited with ${signal ? `signal ${signal}` : `code ${code ?? "unknown"}`}.`);
		});
		try {
			lease.track(child, false);
		} catch {
			finish(STATE_ERROR);
			child.kill("SIGKILL");
		}
	});
}

export function createAntigravityUpdateManager(deps: AntigravityUpdateManagerDeps) {
	const coordinationDir = deps.coordinationDir ?? antigravityCoordinationDir();
	const env = deps.env ?? process.env;
	const stateFile = path.join(/* turbopackIgnore: true */ coordinationDir, "updates.json");
	const now = deps.now ?? Date.now;
	const executable = () => officialAntigravityCliPath(process.platform, deps.homeDir ?? os.homedir(), env);
	let inFlight: Promise<void> | null = null;
	let persistenceError: string | null = null;

	function isEligible(bin: string): boolean {
		if (deps.hasOverride?.() || !hasDirectNativeFile(bin)) return false;
		const runtime = deps.currentRuntime();
		if (runtime && runtime.source !== "managed") {
			return runtime.kind === "cli" && runtime.source === "cli" && Boolean(runtime.version)
				&& realNormalizedPath(runtime.executablePath) === realNormalizedPath(bin);
		}
		// A native CLI below the ACP minimum is hidden by the regular resolver.
		const version = (deps.readVersionSync ?? readAntigravityCliVersionSyncCached)(bin);
		return version !== null && compareSemver(version, ANTIGRAVITY_MINIMUM_CLI_VERSION) < 0;
	}

	function getStatus(): AntigravityUpdateStatus {
		const bin = executable();
		let busy = inFlight !== null;
		try {
			busy ||= bin !== null && isAntigravityUpdateInProgress(bin, coordinationDir);
			const state = readState(stateFile);
			return {
				...state,
				busy,
				eligible: deps.enabled() && bin !== null && (busy ? !deps.hasOverride?.() : isEligible(bin)),
				error: persistenceError ?? (busy && state.error === INTERRUPTED_ERROR ? null : state.error),
			};
		} catch {
			return { ...EMPTY_STATE, busy, eligible: false, error: STATE_ERROR };
		}
	}

	async function completeUpdate(
		bin: string,
		lease: AntigravityProcessLease,
		state: UpdateState,
		automatic: boolean,
	): Promise<void> {
		let error: string | null = STATE_ERROR;
		const previousVersion =
			deps.currentRuntime()?.version ?? (deps.readVersionSync ?? readAntigravityCliVersionSyncCached)(bin);
		let version: string | null = null;
		try {
			const updateEnv = externalCliEnv(env);
			deleteEnvKeys(updateEnv, ANTIGRAVITY_ENV_STRIP_KEYS);
			if (!automatic) {
				deleteEnvKeys(updateEnv, [ANTIGRAVITY_DISABLE_NATIVE_AUTO_UPDATE]);
			}
			const spawnProcess = deps.spawnProcess ?? spawn;
			const update = await runNativeCommand(bin, "update", updateEnv, spawnProcess, lease, deps.timeoutMs ?? UPDATE_TIMEOUT_MS);
			error = update.error;
			if (error === null) {
				// Confirm that the installed CLI still runs, including the already-updated case.
				const probeEnv: Record<string, string | undefined> = { ...updateEnv };
				setEnvKey(probeEnv, ANTIGRAVITY_DISABLE_NATIVE_AUTO_UPDATE, "true");
				const probe = await runNativeCommand(bin, "--version", probeEnv as NodeJS.ProcessEnv, spawnProcess, lease, ANTIGRAVITY_VERSION_TIMEOUT_MS);
				version = parseAntigravityCliVersion(probe.output);
				error = probe.error ?? (version && compareSemver(version, ANTIGRAVITY_MINIMUM_CLI_VERSION) >= 0
					? null
					: "Antigravity CLI did not report a supported version after the update.");
			}
			writeState(stateFile, {
				lastAttemptAt: state.lastAttemptAt,
				lastSuccessAt: error === null ? new Date(now()).toISOString() : state.lastSuccessAt,
				error,
			});
		} catch {
			persistenceError = STATE_ERROR;
		} finally {
			lease.release();
		}
		if (error === null) {
			try {
				await deps.onSuccess?.({
					automatic,
					changed: previousVersion !== version,
					previousVersion,
					version,
				});
			} catch {
				// Capability refresh reports its own outcome.
			}
		}
	}

	function startUpdate({ automatic }: { automatic: boolean }): StartUpdateResult {
		if (!deps.enabled() || (automatic && (deps.autoUpdate?.() === false || isAutoUpdateDisabledByEnv(env)))) {
			return { started: false, reason: "disabled" };
		}
		if (inFlight) return { started: false, reason: "busy" };
		const bin = executable();
		if (bin === null) return { started: false, reason: "ineligible" };
		let lease: AntigravityProcessLease | null = null;
		try {
			if (automatic && !isDue(readState(stateFile), now())) return { started: false, reason: "not-due" };
			if (isAntigravityMaintenanceInProgress(bin, coordinationDir)) return { started: false, reason: "busy" };
			if (!isEligible(bin)) return { started: false, reason: "ineligible" };
			lease = tryAcquireAntigravityMaintenanceLease(bin, coordinationDir, "update");
			if (!lease) return { started: false, reason: "busy" };
			const previous = readState(stateFile);
			const attemptedAt = now();
			if (automatic && !isDue(previous, attemptedAt)) {
				lease.release();
				return { started: false, reason: "not-due" };
			}
			const started = { ...previous, lastAttemptAt: new Date(attemptedAt).toISOString(), error: INTERRUPTED_ERROR };
			writeState(stateFile, started);
			persistenceError = null;
			inFlight = completeUpdate(bin, lease, started, automatic).finally(() => { inFlight = null; });
			return { started: true };
		} catch {
			lease?.release();
			persistenceError = STATE_ERROR;
			return { started: false, reason: "unavailable" };
		}
	}

	return { getStatus, startUpdate, waitForIdle: async () => { await inFlight; } };
}
