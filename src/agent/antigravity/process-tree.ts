import { spawn } from "node:child_process";

type Killable = { pid?: number; kill: (signal?: NodeJS.Signals) => boolean };
type Runner = (command: string, args: string[]) => void;

const runDetached: Runner = (command, args) => {
	const child = spawn(command, args, { stdio: "ignore", windowsHide: true });
	child.on("error", () => {});
	child.unref();
};

/** Stop agy and everything it started. agy on Windows is a one-file bundle whose
 *  launcher starts the real process, so killing the launcher alone leaves it running. */
export function killProcessTree(child: Killable, platform: NodeJS.Platform = process.platform, run: Runner = runDetached): void {
	if (platform === "win32" && typeof child.pid === "number") {
		try { run("taskkill", ["/pid", String(child.pid), "/T", "/F"]); } catch { /* fall back to the direct kill below */ }
	}
	try { child.kill(); } catch { /* already gone */ }
}
