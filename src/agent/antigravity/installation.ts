import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { externalCliEnv } from "../../core/auth-env.ts";
import { ANTIGRAVITY_MINIMUM_VERSION, type AntigravityStatus } from "../../core/contracts/antigravity.ts";
import { getAntigravityBinary } from "./binary.ts";

export type ReadAntigravityVersion = (binary: string) => Promise<string>;

/** No shell, auth-status command, model call, or credential-file inspection. */
export const readAntigravityVersion: ReadAntigravityVersion = (binary) => new Promise((resolve, reject) => {
	execFile(binary, ["--version"], {
		cwd: tmpdir(),
		env: { ...externalCliEnv(), AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
		windowsHide: true,
		timeout: 5_000,
		killSignal: "SIGKILL",
		maxBuffer: 4_096,
	}, (error, stdout) => (error ? reject(error) : resolve(stdout)));
});

function parseVersion(output: string): number[] | undefined {
	const match = /(\d+)\.(\d+)\.(\d+)/.exec(output.trim());
	if (!match) return;
	const parts = match.slice(1).map(Number);
	return parts.every(Number.isSafeInteger) ? parts : undefined;
}

function versionMeetsMinimum(parts: readonly number[]): boolean {
	const minimum = ANTIGRAVITY_MINIMUM_VERSION.split(".").map(Number);
	const differing = parts.findIndex((part, index) => part !== minimum[index]);
	return differing === -1 || parts[differing]! > minimum[differing]!;
}

/** The version printed by `agy --version` is installation evidence only.
 * Verify the process that actually answered ACP before creating a session. */
export function assertAntigravityRuntime(initialized: unknown): void {
	const info = initialized as { protocolVersion?: unknown; agentInfo?: { name?: unknown; version?: unknown } } | null;
	if (info?.protocolVersion !== 1 || info.agentInfo?.name !== "Antigravity ACP Server") {
		throw new Error("The installed agy did not identify as the native Antigravity ACP server.");
	}
	const parts = typeof info.agentInfo.version === "string" ? parseVersion(info.agentInfo.version) : undefined;
	if (!parts || !versionMeetsMinimum(parts)) throw new Error(`Antigravity ACP requires agy v${ANTIGRAVITY_MINIMUM_VERSION} or later.`);
}

export async function inspectAntigravityInstallation(
	findBinary: () => string | null = getAntigravityBinary,
	readVersion: ReadAntigravityVersion = readAntigravityVersion,
): Promise<AntigravityStatus> {
	const base = { version: null, minimumVersion: ANTIGRAVITY_MINIMUM_VERSION };
	const binary = findBinary();
	if (!binary) return { ...base, state: "not-found" };
	try {
		const output = await readVersion(binary);
		const parts = parseVersion(output);
		if (!parts) return { ...base, state: "version-unchecked" };
		const meetsMinimum = versionMeetsMinimum(parts);
		return { ...base, version: parts.join("."), state: meetsMinimum ? "meets-minimum" : "update-required" };
	} catch {
		return { ...base, state: "version-unchecked" };
	}
}
