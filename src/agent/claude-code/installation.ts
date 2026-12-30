import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { externalCliEnv } from "../../core/auth-env.ts";
import { CLAUDE_CODE_MINIMUM_VERSION, type ClaudeCodeStatus } from "../../core/contracts/claude-code.ts";
import { getClaudeBinaryCandidates } from "./binary.ts";

export type ReadClaudeVersion = (binary: string) => Promise<string>;

/** No shell, auth-status command, model call, or credential-file inspection. */
export const readClaudeVersion: ReadClaudeVersion = (binary) => new Promise((resolve, reject) => {
	execFile(binary, ["--version"], {
		cwd: tmpdir(), env: externalCliEnv(), windowsHide: true,
		timeout: 5_000, killSignal: "SIGKILL", maxBuffer: 4_096,
	}, (error, stdout) => error ? reject(error) : resolve(stdout));
});

export type FindClaudeBinaries = () => string | Iterable<string> | null;

export interface ClaudeInstallationResolution {
	binary: string | null;
	status: ClaudeCodeStatus;
}

const minimumVersion = CLAUDE_CODE_MINIMUM_VERSION;
const minimumParts = minimumVersion.split(".").map(Number);

function compareVersionParts(left: number[], right: number[]): number {
	const differing = left.findIndex((part, index) => part !== right[index]);
	return differing === -1 ? 0 : left[differing]! - right[differing]!;
}

export async function resolveClaudeInstallation(
	findBinaries: FindClaudeBinaries = getClaudeBinaryCandidates,
	readVersion: ReadClaudeVersion = readClaudeVersion,
	signal?: AbortSignal,
	assertDispatch?: () => void,
): Promise<ClaudeInstallationResolution> {
	const found = findBinaries();
	const candidates = typeof found === "string" ? [found] : found ?? [];
	const seen = new Set<string>();

	let bestOutdated: { binary: string; status: ClaudeCodeStatus; parts: number[] } | undefined;
	for (const binary of signal?.aborted ? [] : candidates) {
		if (signal?.aborted) break;
		if (!binary || seen.has(binary)) continue;
		seen.add(binary);
		// Check each candidate, including fallback after an asynchronous probe.
		assertDispatch?.();
		let output: string;
		try {
			output = await readVersion(binary);
		} catch {
			// Ignore probe diagnostics and try the next candidate if still active.
			if (signal?.aborted) break;
			continue;
		}
		if (signal?.aborted) break;

		// Compare and expose only the first three parts of a recognized CLI version.
		const match = /^(?:claude )?(\d+)\.(\d+)\.(\d+)(?:\.\d+)?(?: \(Claude Code\))?$/.exec(output.trim());
		if (!match) continue;
		const parts = match.slice(1).map(Number);
		if (!parts.every(Number.isSafeInteger)) continue;

		const version = parts.join(".");
		if (compareVersionParts(parts, minimumParts) >= 0) {
			return { binary, status: { state: "meets-minimum", version, minimumVersion } };
		}
		if (!bestOutdated || compareVersionParts(parts, bestOutdated.parts) > 0) {
			bestOutdated = { binary, status: { state: "update-required", version, minimumVersion }, parts };
		}
	}

	if (bestOutdated) return { binary: bestOutdated.binary, status: bestOutdated.status };
	const state = seen.size || signal?.aborted ? "version-unchecked" : "not-found";
	return { binary: null, status: { state, version: null, minimumVersion } };
}

export async function inspectClaudeInstallation(
	findBinary: FindClaudeBinaries = getClaudeBinaryCandidates,
	readVersion: ReadClaudeVersion = readClaudeVersion,
): Promise<ClaudeCodeStatus> {
	return (await resolveClaudeInstallation(findBinary, readVersion)).status;
}
