import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { getAntigravityBinaryCandidates } from "./binary.ts";
import { resolveAntigravityInstallation, readAntigravityVersion, type FindAntigravityBinaries, type ReadAntigravityVersion } from "./installation.ts";

export class AntigravityLaunchError extends Error {}

export type RunAntigravityOptions = {
	cwd: string;
	env: NodeJS.ProcessEnv;
	signal?: AbortSignal;
};

export type AntigravityChild = ChildProcessWithoutNullStreams | null;
export type RunAntigravity = (args: string[], options: RunAntigravityOptions) => AntigravityChild | Promise<AntigravityChild>;

export const ANTIGRAVITY_ACP_ARGS = ["acp", "--stdio", "--include-default-customizations=false"] as const;

/** Injectable seams keep all verification offline; production uses the installed CLI. */
export function createAntigravityLauncher({
	findBinary = getAntigravityBinaryCandidates,
	readVersion = readAntigravityVersion,
	spawnProcess = spawn,
}: {
	findBinary?: FindAntigravityBinaries;
	readVersion?: ReadAntigravityVersion;
	spawnProcess?: typeof spawn;
} = {}): RunAntigravity {
	return async (args, options) => {
		if (options.signal?.aborted) throw new AntigravityLaunchError("Request was aborted");
		const { binary, status } = await resolveAntigravityInstallation(findBinary, readVersion, options.signal);
		if (!binary) return null;
		if (status.state === "update-required") {
			throw new AntigravityLaunchError(
				`Antigravity CLI ${status.version} requires an update. LearnHarness requires at least ${status.minimumVersion}; update agy outside LearnHarness.`,
			);
		}
		if (status.state !== "meets-minimum") {
			throw new AntigravityLaunchError(
				"Antigravity CLI's version could not be checked. Check your installation outside LearnHarness and try again.",
			);
		}
		if (options.signal?.aborted) throw new AntigravityLaunchError("Request was aborted");
		return spawnProcess(binary, args, { cwd: options.cwd, env: options.env, stdio: "pipe", windowsHide: true });
	};
}
