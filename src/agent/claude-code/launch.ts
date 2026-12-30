import { spawn } from "node:child_process";
import { translateEn, type Translate } from "../../core/i18n.ts";
import { getClaudeBinaryCandidates } from "./binary.ts";
import { readClaudeVersion, resolveClaudeInstallation, type FindClaudeBinaries, type ReadClaudeVersion } from "./installation.ts";
import type { RunClaude } from "./stream.ts";

export class ClaudeLaunchError extends Error {}

/** Injectable seams keep all verification offline; production uses the installed CLI.
 *  The INTERPOLATED version-update error is localized HERE, at the throw site (the
 *  increment-7 piEngineForSpec translate seam): its rendered form carries runtime
 *  version data, so render-time recognition cannot match it. The EN default keeps
 *  the pre-i18n text byte-identical (drift-guarded by
 *  tests/claude-code-runtime-i18n.test.ts). The fixed version-check string and the
 *  shared abort message stay EN and are recognized at the render boundary. */
export function createClaudeLauncher({
	findBinary = getClaudeBinaryCandidates,
	readVersion = readClaudeVersion,
	spawnProcess = spawn,
	translate = translateEn,
}: {
	findBinary?: FindClaudeBinaries;
	readVersion?: ReadClaudeVersion;
	spawnProcess?: typeof spawn;
	translate?: Translate;
} = {}): RunClaude {
	return async (args, options) => {
		if (options.signal?.aborted) throw new ClaudeLaunchError("Request was aborted");
		const { binary, status } = await resolveClaudeInstallation(findBinary, readVersion, options.signal, options.assertDispatch);
		if (options.signal?.aborted) throw new ClaudeLaunchError("Request was aborted");
		if (status.state === "not-found") return null;
		if (status.state === "update-required") {
			throw new ClaudeLaunchError(translate("claudeCodeRuntime.versionUpdateRequired", { version: status.version, minimumVersion: status.minimumVersion }));
		}
		if (status.state !== "meets-minimum" || !binary) {
			throw new ClaudeLaunchError("Claude Code's version could not be checked. Check your installation outside LearnHarness and try again.");
		}
		options.assertDispatch?.();
		return spawnProcess(binary, args, { cwd: options.cwd, env: options.env, stdio: "pipe", windowsHide: true });
	};
}
