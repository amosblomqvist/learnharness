/**
 * macOS apps opened from Finder or the Dock get launchd's minimal PATH
 * (/usr/bin:/bin:/usr/sbin:/sbin), so the server child cannot find npm, node
 * or other user-installed tools. Ask the user's login shell for its PATH.
 */
const { spawn } = require("node:child_process");
const { userInfo } = require("node:os");

const MARKER = "__LH_PATH__";
// printenv, not "$PATH": fish expands that as a space-separated list.
const COMMAND = `echo ${MARKER}; /usr/bin/printenv PATH; echo ${MARKER}`;
const FALLBACK_DIRS = ["/opt/homebrew/bin", "/usr/local/bin"];
const TIMEOUT_MS = 5000;

/** The line between the markers; shell startup files may print around them. */
function parsePath(output) {
	const match = output.match(new RegExp(`${MARKER}\\r?\\n([^\\r\\n]+)\\r?\\n${MARKER}`));
	return match ? match[1] : null;
}

/** Resolves null on any failure: startup must never depend on shell config. */
function readShellPath(shell, env, timeoutMs) {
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
			// -i as well as -l: nvm and fnm are usually set up in .zshrc.
			child = spawn(shell, ["-ilc", COMMAND], { env, detached: true, stdio: ["ignore", "pipe", "ignore"] });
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
	const shellPath = await readShellPath(defaultShell(env), env, timeoutMs);
	const current = (env.PATH ?? "").split(":");
	const dirs = shellPath ? [...shellPath.split(":"), ...current] : [...current, ...FALLBACK_DIRS];
	env.PATH = [...new Set(dirs.filter(Boolean))].join(":");
	if (!shellPath) log("login shell PATH unavailable — added common install directories");
}

module.exports = { applyShellPath };
