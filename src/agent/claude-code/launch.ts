import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { getClaudeBinary } from "./binary.ts";
import { inspectClaudeInstallation, readClaudeVersion } from "./installation.ts";
import type { RunClaude } from "./stream.ts";

export class ClaudeLaunchError extends Error {}

// The version belongs to the executable file, so it is checked again only when that file changes
// (an update replaces it or repoints the link). The probe costs a CLI start on every call otherwise.
function executableIdentity(binary: string): string | null {
	try {
		const stats = statSync(binary);
		return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}`;
	} catch {
		return null;
	}
}

export function createClaudeLauncher(): RunClaude {
	const verified = new Map<string, string>();
	return async (args, options) => {
		if (options.signal?.aborted) throw new ClaudeLaunchError("Request was aborted");
		const binary = getClaudeBinary();
		if (!binary) return null;
		const identity = executableIdentity(binary);
		if (!identity || verified.get(binary) !== identity) {
			const status = await inspectClaudeInstallation(() => binary, readClaudeVersion);
			if (status.state === "update-required") {
				throw new ClaudeLaunchError(`Claude Code ${status.version} requires an update. LearnHarness requires at least ${status.minimumVersion}; update Claude Code outside LearnHarness.`);
			}
			if (status.state !== "meets-minimum") {
				throw new ClaudeLaunchError("Claude Code's version could not be checked. Check your installation outside LearnHarness and try again.");
			}
			if (identity) verified.set(binary, identity);
		}
		if (options.signal?.aborted) throw new ClaudeLaunchError("Request was aborted");
		return spawn(binary, args, { cwd: options.cwd, env: options.env, stdio: "pipe" });
	};
}
