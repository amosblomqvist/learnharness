import { spawn } from "node:child_process";
import { getClaudeBinaryCandidates } from "./binary.ts";
import { readClaudeVersion, resolveClaudeInstallation, type FindClaudeBinaries, type ReadClaudeVersion } from "./installation.ts";
import type { RunClaude } from "./stream.ts";

export class ClaudeLaunchError extends Error {}

/** Injectable seams keep all verification offline; production uses the installed CLI. */
export function createClaudeLauncher({
	findBinary = getClaudeBinaryCandidates,
	readVersion = readClaudeVersion,
	spawnProcess = spawn,
}: {
	findBinary?: FindClaudeBinaries;
	readVersion?: ReadClaudeVersion;
	spawnProcess?: typeof spawn;
} = {}): RunClaude {
	return async (args, options) => {
		if (options.signal?.aborted) throw new ClaudeLaunchError("Request was aborted");
		const { binary, status } = await resolveClaudeInstallation(findBinary, readVersion, options.signal, options.assertDispatch);
		if (options.signal?.aborted) throw new ClaudeLaunchError("Request was aborted");
		if (status.state === "not-found") return null;
		if (status.state === "update-required") {
			throw new ClaudeLaunchError(`Claude Code ${status.version} requires an update. LearnHarness requires at least ${status.minimumVersion}; update Claude Code outside LearnHarness.`);
		}
		if (status.state !== "meets-minimum" || !binary) {
			throw new ClaudeLaunchError("Claude Code's version could not be checked. Check your installation outside LearnHarness and try again.");
		}
		options.assertDispatch?.();
		return spawnProcess(binary, args, { cwd: options.cwd, env: options.env, stdio: "pipe", windowsHide: true });
	};
}
