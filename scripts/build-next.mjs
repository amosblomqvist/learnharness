/** Run `next build` with enough memory for its type check. */
import * as fs from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const NEXT = fileURLToPath(new URL("../node_modules/next/dist/bin/next", import.meta.url));

/** Returns the exit code. A build that was killed or never started is a failure. */
export function buildNext(args, { node = process.execPath, next = NEXT } = {}) {
	// This must be NODE_OPTIONS, not a flag on the command. Next starts tsc as a
	// separate process that inherits the environment but not our Node flags, and
	// tsc needs more than the 2 GB Node allows by default on smaller machines.
	// Node uses the last value, so a limit the caller already set still wins.
	const NODE_OPTIONS = ["--max-old-space-size=4096", process.env.NODE_OPTIONS].filter(Boolean).join(" ");
	const result = spawnSync(node, [next, "build", ...args], { stdio: "inherit", env: { ...process.env, NODE_OPTIONS } });
	if (result.error) console.error("[build-next] could not run next build:", result.error);
	else if (result.signal) console.error(`[build-next] next build was killed by ${result.signal}`);
	return result.status ?? 1;
}
// Compare real paths: through a linked checkout, plain paths differ and the build would be skipped with exit code 0.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) process.exitCode = buildNext(process.argv.slice(2));
