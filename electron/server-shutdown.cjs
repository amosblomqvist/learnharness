// No Electron import: testable without a display or packaged shell.
// Graceful IPC shutdown for the standalone Next server child, with bounded
// synchronous tree-kill escalation on Windows and POSIX signal escalation.
const { spawnSync } = require("node:child_process");

const DESKTOP_SHUTDOWN_MESSAGE = "lh-shutdown";
const DEFAULT_GRACE_MS = 1500;
const DEFAULT_TASKKILL_TIMEOUT_MS = 1500;
const DEFAULT_FORCE_KILL_DELAY_MS = 3000;

function hasExited(child) {
	return !child || child.exitCode != null || child.signalCode != null;
}

/**
 * Synchronously terminate a live server child.
 * On Windows, prefers `taskkill /PID <pid> /T /F` (shell: false) with a strict
 * safe-PID and liveness guard so descendant processes are reaped too; falls
 * back to `child.kill("SIGTERM")`. On POSIX, sends SIGTERM and arms an unref'd
 * SIGKILL timer.
 *
 * @param {import("node:child_process").ChildProcess | null | undefined} child
 * @param {{
 *   platform?: string,
 *   spawnSync?: typeof spawnSync,
 *   taskkillTimeoutMs?: number,
 *   forceKillDelayMs?: number,
 *   setTimeout?: typeof setTimeout,
 * }} [options]
 */
function killServerSync(child, options = {}) {
	if (hasExited(child)) return;
	const platform = options.platform ?? process.platform;
	const runSpawnSync = options.spawnSync ?? spawnSync;
	const taskkillTimeoutMs = options.taskkillTimeoutMs ?? DEFAULT_TASKKILL_TIMEOUT_MS;
	const forceKillDelayMs = options.forceKillDelayMs ?? DEFAULT_FORCE_KILL_DELAY_MS;
	const schedule = options.setTimeout ?? setTimeout;

	if (platform === "win32") {
		const pid = child.pid;
		if (Number.isSafeInteger(pid) && pid > 0 && child.exitCode === null && child.signalCode === null) {
			try {
				const result = runSpawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
					windowsHide: true,
					stdio: "ignore",
					timeout: taskkillTimeoutMs,
					shell: false,
				});
				if (!result?.error && result?.status === 0) return;
			} catch {
				/* fall through to child.kill */
			}
		}
		try {
			child.kill?.("SIGTERM");
		} catch {
			/* already gone */
		}
		return;
	}

	try {
		child.kill?.("SIGTERM");
	} catch {
		/* already gone */
	}
	const timer = schedule(() => {
		if (hasExited(child)) return;
		try {
			child.kill?.("SIGKILL");
		} catch {
			/* already gone */
		}
	}, forceKillDelayMs);
	timer?.unref?.();
}

/**
 * Ask the server child to exit cleanly over IPC so its `process.on("exit")`
 * cleanup hooks run (critical on Windows where `child.kill("SIGTERM")` invokes
 * immediate `TerminateProcess`). On timeout after `graceMs`, escalates via
 * `killServerSync` (`taskkill /PID /T /F`) on Windows or direct `SIGKILL` on POSIX.
 *
 * @param {import("node:child_process").ChildProcess | null | undefined} child
 * @param {{
 *   platform?: string,
 *   graceMs?: number,
 *   spawnSync?: typeof spawnSync,
 *   taskkillTimeoutMs?: number,
 *   forceKillDelayMs?: number,
 *   setTimeout?: typeof setTimeout,
 *   clearTimeout?: typeof clearTimeout,
 * }} [options]
 * @returns {Promise<{ graceful: boolean, timedOut: boolean }>}
 */
function shutdownServer(child, options = {}) {
	if (hasExited(child)) return Promise.resolve({ graceful: true, timedOut: false });
	const platform = options.platform ?? process.platform;
	const graceMs = options.graceMs ?? DEFAULT_GRACE_MS;
	const schedule = options.setTimeout ?? setTimeout;
	const cancel = options.clearTimeout ?? clearTimeout;

	return new Promise((resolve) => {
		let settled = false;
		let timer;
		const finish = (result) => {
			if (settled) return;
			settled = true;
			if (timer !== undefined) cancel(timer);
			child.removeListener?.("exit", onExit);
			resolve(result);
		};
		const onExit = () => finish({ graceful: true, timedOut: false });

		child.once?.("exit", onExit);

		let ipcSent = false;
		if (child.connected) {
			try {
				if (typeof child.send === "function") {
					child.send(DESKTOP_SHUTDOWN_MESSAGE, () => {});
					ipcSent = true;
				}
			} catch {
				/* channel already closing */
			}
			try {
				child.disconnect?.();
			} catch {
				/* already disconnected */
			}
		}

		if (platform !== "win32" && !ipcSent) {
			try {
				child.kill?.("SIGTERM");
			} catch {
				/* already gone */
			}
		}

		if (hasExited(child)) {
			finish({ graceful: true, timedOut: false });
			return;
		}

		timer = schedule(() => {
			if (settled) return;
			if (!hasExited(child)) {
				if (platform === "win32") {
					killServerSync(child, options);
				} else {
					try {
						child.kill?.("SIGKILL");
					} catch {
						/* already gone */
					}
				}
			}
			finish({ graceful: false, timedOut: true });
		}, graceMs);
	});
}

module.exports = {
	DESKTOP_SHUTDOWN_MESSAGE,
	shutdownServer,
	killServerSync,
};
