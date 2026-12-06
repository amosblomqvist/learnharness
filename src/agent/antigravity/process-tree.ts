import { spawn } from "node:child_process";

type Killable = { pid?: number; exitCode: number | null; kill: (signal?: NodeJS.Signals) => boolean };
type Runner = (command: string, args: string[], done: () => void) => void;

const runDetached: Runner = (command, args, done) => {
	const child = spawn(command, args, { stdio: "ignore", windowsHide: true });
	child.once("error", done);
	child.once("exit", done);
};

/** Stop agy and everything it started. agy on Windows is a one-file bundle whose
 *  launcher starts the real process, so the tree is ended while the launcher's
 *  PID still names it; the launcher itself is signalled only afterwards. A
 *  process that already exited is left alone (its PID may belong to another). */
export function killProcessTree(child: Killable, platform: NodeJS.Platform = process.platform, run: Runner = runDetached): void {
	if (child.exitCode !== null) return;
	const killLauncher = () => {
		if (child.exitCode !== null) return;
		try { child.kill(); } catch { /* already gone */ }
	};
	if (platform === "win32" && typeof child.pid === "number") {
		try { run("taskkill", ["/pid", String(child.pid), "/T", "/F"], killLauncher); return; } catch { /* fall through */ }
	}
	killLauncher();
}
