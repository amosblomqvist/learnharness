import { spawn } from "node:child_process";
import { getClaudeBinary } from "./binary.ts";
import { inspectClaudeInstallation, readClaudeVersion } from "./installation.ts";
import type { RunClaude } from "./stream.ts";

export class ClaudeLaunchError extends Error {}

export function createClaudeLauncher(): RunClaude {
	return async (args, options) => {
		if (options.signal?.aborted) throw new ClaudeLaunchError("Request was aborted");
		const binary = getClaudeBinary();
		if (!binary) return null;
		const status = await inspectClaudeInstallation(() => binary, readClaudeVersion);
		if (status.state === "update-required") {
			throw new ClaudeLaunchError(`Claude Code ${status.version} requires an update. LearnHarness requires at least ${status.minimumVersion}; update Claude Code outside LearnHarness.`);
		}
		if (status.state !== "meets-minimum") {
			throw new ClaudeLaunchError("Claude Code's version could not be checked. Check your installation outside LearnHarness and try again.");
		}
		if (options.signal?.aborted) throw new ClaudeLaunchError("Request was aborted");
		return spawn(binary, args, { cwd: options.cwd, env: options.env, stdio: "pipe" });
	};
}
