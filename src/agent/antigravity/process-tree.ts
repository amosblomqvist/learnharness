import { spawn } from "node:child_process";

type Killable = { pid?: number; exitCode: number | null; signalCode?: NodeJS.Signals | null; kill: (signal?: NodeJS.Signals) => boolean };
type Runner = (command: string, args: string[], done: () => void) => void;

/** Exited, by itself or by a signal. */
const gone = (child: Killable) => child.exitCode !== null || (child.signalCode ?? null) !== null;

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
	if (gone(child)) return;
	const killLauncher = () => {
		if (gone(child)) return;
		try { child.kill(); } catch { /* already gone */ }
	};
	if (platform === "win32" && typeof child.pid === "number") {
		try { run("taskkill", ["/pid", String(child.pid), "/T", "/F"], killLauncher); return; } catch { /* fall through */ }
	}
	killLauncher();
}

type Running = Killable & { once(event: "exit", listener: () => void): unknown };
const RUNNING_KEY = Symbol.for("lh.antigravity.running-agy");

function running(): Set<Running> {
	const holder = globalThis as typeof globalThis & { [RUNNING_KEY]?: Set<Running> };
	return holder[RUNNING_KEY] ??= new Set();
}

/** Remember a running agy on the LearnHarness profile, so sign-out can end it. */
export function trackAgy<T extends Running>(child: T): T {
	const set = running();
	set.add(child);
	child.once("exit", () => set.delete(child));
	return child;
}

/** End every agy still running (sessions, one-shot calls, model reads) and wait up to `waitMs` for each to exit. */
export async function stopAllAgy(waitMs = 10_000, platform: NodeJS.Platform = process.platform, run: Runner = runDetached): Promise<void> {
	await Promise.all([...running()].map((child) => new Promise<void>((resolve) => {
		if (gone(child)) { running().delete(child); resolve(); return; }
		const timer = setTimeout(resolve, waitMs);
		timer.unref?.();
		child.once("exit", () => { clearTimeout(timer); resolve(); });
		killProcessTree(child, platform, run);
	})));
}
