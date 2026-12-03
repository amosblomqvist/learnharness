/**
 * macOS apps opened from Finder or the Dock get launchd's minimal PATH
 * (/usr/bin:/bin:/usr/sbin:/sbin), so the server child cannot find npm, node
 * or other user-installed tools. Ask the user's login shell for its PATH.
 */
const { spawn } = require("node:child_process");
const { homedir, userInfo } = require("node:os");
const path = require("node:path");

const MARKER = "__LH_PATH__";
// printenv, not "$PATH": fish expands that as a space-separated list.
const COMMAND = `echo ${MARKER}; /usr/bin/printenv PATH; echo ${MARKER}`;
// Appended last: the shell's order still wins, but Homebrew and Docker tools
// stay findable when its startup files do not add them.
const COMMON_DIRS = ["/opt/homebrew/bin", "/usr/local/bin"];
const HOME_DIRS = [".docker/bin", ".orbstack/bin"];
const TIMEOUT_MS = 5000;
// The retry skips interactive files, so it needs less: startup waits 8 s at worst.
const RETRY_TIMEOUT_MS = 3000;

/** The line between the markers; shell startup files may print around them. */
function parsePath(output) {
	const match = output.match(new RegExp(`${MARKER}\\r?\\n([^\\r\\n]+)\\r?\\n${MARKER}`));
	return match ? match[1] : null;
}

/** Resolves null on any failure: startup must never depend on shell config. */
function readShellPath(shell, flags, env, timeoutMs) {
	return new Promise((resolve) => {
		let output = "";
		let done = false;
		let child;
		let timer;
		const finish = () => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			// The whole group: startup files can leave processes holding stdout.
			if (child?.pid) {
				try {
					process.kill(-child.pid, "SIGKILL");
				} catch {
					/* already gone */
				}
			}
			child?.stdout.destroy();
			resolve(parsePath(output));
		};
		try {
			child = spawn(shell, [flags, COMMAND], { env, detached: true, stdio: ["ignore", "pipe", "ignore"] });
		} catch {
			resolve(null);
			return;
		}
		timer = setTimeout(finish, timeoutMs);
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk) => {
			output += chunk;
			if (parsePath(output)) finish();
		});
		child.on("error", finish);
		child.on("close", finish);
	});
}

function defaultShell(env) {
	if (env.SHELL) return env.SHELL;
	try {
		return userInfo().shell || "/bin/zsh";
	} catch {
		return "/bin/zsh";
	}
}

/** Rewrite env.PATH in place on macOS; a no-op elsewhere. */
async function applyShellPath({ platform = process.platform, env = process.env, timeoutMs = TIMEOUT_MS, log = () => {} } = {}) {
	if (platform !== "darwin") return;
	const shell = defaultShell(env);
	// -i as well as -l: nvm and fnm are usually set up in .zshrc.
	const interactive = await readShellPath(shell, "-ilc", env, timeoutMs);
	// An rc file may exec fish or tmux, or be too slow: try again without it.
	const shellPath = interactive ?? (await readShellPath(shell, "-lc", env, Math.min(timeoutMs, RETRY_TIMEOUT_MS)));
	const current = (env.PATH ?? "").split(":");
	const home = env.HOME || homedir();
	const common = [...COMMON_DIRS, ...HOME_DIRS.map((dir) => path.posix.join(home, dir))];
	const dirs = [...(shellPath?.split(":") ?? []), ...current, ...common];
	env.PATH = [...new Set(dirs.filter(Boolean))].join(":");
	if (!interactive) {
		log(`interactive login shell PATH unavailable — ${shellPath ? "used the non-interactive one" : "added only common install directories"}`);
	}
}

module.exports = { applyShellPath };
