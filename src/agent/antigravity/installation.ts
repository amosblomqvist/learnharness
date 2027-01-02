import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { externalCliEnv } from "../../core/auth-env.ts";
import { parseAntigravityVersion } from "../../core/antigravity-version.ts";
import { ANTIGRAVITY_MINIMUM_VERSION, type AntigravityStatus } from "../../core/contracts/antigravity.ts";
import { getAntigravityBinary } from "./binary.ts";
import { trackAntigravityChild } from "./activity.ts";

export type ReadAntigravityVersion = (binary: string) => Promise<string>;

/** No shell, auth-status command, model call, or credential-file inspection. */
export const readAntigravityVersion: ReadAntigravityVersion = (binary) => new Promise((resolve, reject) => {
	trackAntigravityChild(execFile(binary, ["--version"], {
		cwd: tmpdir(),
		env: { ...externalCliEnv(), AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
		windowsHide: true,
		timeout: 5_000,
		killSignal: "SIGKILL",
		maxBuffer: 4_096,
	}, (error, stdout) => (error ? reject(error) : resolve(stdout))));
});

function versionMeetsMinimum({ parts, prerelease }: NonNullable<ReturnType<typeof parseAntigravityVersion>>): boolean {
	const minimum = ANTIGRAVITY_MINIMUM_VERSION.split(".").map(Number);
	const differing = parts.findIndex((part, index) => part !== minimum[index]);
	// The supported minimum is a stable release. A matching prerelease
	// precedes it, even though all three numeric components are equal.
	return differing === -1 ? !prerelease : parts[differing]! > minimum[differing]!;
}

/** The version printed by `agy --version` is installation evidence only.
 * Verify the process that actually answered ACP before creating a session. */
export function assertAntigravityRuntime(initialized: unknown): void {
	const info = initialized as { protocolVersion?: unknown; agentInfo?: { name?: unknown; version?: unknown } } | null;
	if (info?.protocolVersion !== 1 || info.agentInfo?.name !== "Antigravity ACP Server") {
		throw new Error("The installed agy did not identify as the native Antigravity ACP server.");
	}
	const version = parseAntigravityVersion(info.agentInfo.version);
	if (!version || !versionMeetsMinimum(version)) throw new Error(`Antigravity ACP requires agy v${ANTIGRAVITY_MINIMUM_VERSION} or later.`);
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
		// The observed official `agy --version` output is a bare version
		// line. Trim CLI output whitespace, unlike the raw ACP field.
		const version = output.trim();
		const parsed = parseAntigravityVersion(version);
		if (!parsed) return { ...base, state: "version-unchecked" };
		const meetsMinimum = versionMeetsMinimum(parsed);
		return { ...base, version, state: meetsMinimum ? "meets-minimum" : "update-required" };
	} catch {
		return { ...base, state: "version-unchecked" };
	}
}
