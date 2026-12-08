/**
 * THE APP'S RUNTIME PATH (2026-12-08)
 *
 * The server process is the app's process for everything a turn does: the
 * external CLI it drives, the plugins it loads in-process (a plugin backend
 * runs here, so it inherits this environment), and the child processes those
 * plugins start — a coding-question test that runs `node` or `python3`.
 *
 * A desktop launch starts that process with launchd's minimal PATH, so the
 * learner's own tools are missing (issue #1011). The server points its own
 * PATH at the toolchain path (src/core/toolchain-path.ts) once, at startup,
 * so every child process inherits it.
 *
 * Server-only: it touches `process.env`, which the browser shell never has.
 */
import * as os from "node:os";
import { toolchainPath } from "../core/toolchain-path.ts";

/**
 * Point this process's PATH at the toolchain path: the launch PATH with the
 * standard install locations in front of the system's own directories.
 *
 * Returns the PATH that was set. Safe to call twice: the second call adds
 * nothing, because the install locations are already in front.
 */
export function applyToolchainPath(env: NodeJS.ProcessEnv = process.env): string {
	const path = toolchainPath({ env, platform: process.platform, homeDir: os.homedir() });
	env.PATH = path;
	return path;
}
