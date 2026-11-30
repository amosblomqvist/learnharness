import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/**
 * Model-written Python (videos, Just Learn Things project 3) runs through
 * macOS `sandbox-exec`: it may write only its video's folder and a per-run
 * temp folder, has no network, reads only what rendering needs, and never
 * sees an API key. The server's own fixed video_utils calls run outside.
 */

/** The notes-to-video toolchain (`~/tools`): its venv, video_utils and fonts. */
export function toolsRoot(): string {
	return process.env.LH_VIDEO_TOOLS ? path.resolve(process.env.LH_VIDEO_TOOLS) : path.join(os.homedir(), "tools");
}

const SECRET = /KEY|TOKEN|SECRET|PASSWORD|AUTH|COOKIE|CREDENTIAL/i;

/** The parent environment minus anything secret or app-internal. */
export type Env = Record<string, string | undefined>;

export function scrubbedEnv(env: Env, tmpDir: string): Env {
	const out: Env = {};
	for (const [k, v] of Object.entries(env)) {
		if (v === undefined || SECRET.test(k) || k.startsWith("LH_") || k.startsWith("npm_")) continue;
		out[k] = v;
	}
	const extra = ["/Library/TeX/texbin", "/opt/homebrew/bin", "/usr/local/bin"];
	out.PATH = [...extra, ...(env.PATH ?? "/usr/bin:/bin").split(path.delimiter).filter((p) => !extra.includes(p))].join(path.delimiter);
	out.TMPDIR = tmpDir;
	out.MPLCONFIGDIR = tmpDir;
	out.PYTHONDONTWRITEBYTECODE = "1";
	return out;
}

const q = (p: string) => JSON.stringify(p);

/** The SBPL profile: deny by default; read system and rendering paths; write only `writable`.
 *  A `listable` folder's names may be listed but none of its files read (Python lists
 *  ~/tools to find video_utils; the rest of ~/tools stays private). */
export function sandboxProfile(o: { writable: string[]; readable: string[]; listable?: string[] }): string {
	const read = [
		"/usr", "/bin", "/sbin", "/System", "/Library/Frameworks", "/Library/Fonts", "/Library/TeX", "/usr/local/texlive",
		"/private/etc", "/private/var/db/timezone", "/private/var/db/dyld", "/etc", "/var/db/timezone", "/dev",
		...o.readable,
	];
	return [
		"(version 1)",
		"(deny default)",
		"(allow process-exec process-fork)",
		// Nothing that hands work to launchd or another app, which would run outside the sandbox.
		`(deny process-exec ${["/usr/bin/open", "/usr/bin/osascript", "/usr/bin/automator", "/usr/bin/shortcuts", "/usr/bin/lsappinfo", "/usr/bin/security", "/bin/launchctl"].map((b) => `(literal ${q(b)})`).join(" ")})`,
		"(allow signal (target same-sandbox))",
		"(allow sysctl-read)",
		"(allow mach-lookup)",
		"(allow ipc-posix-shm)",
		"(allow iokit-open)",
		"(allow file-read-metadata)",
		`(allow file-read* (literal "/") ${read.map((p) => `(subpath ${q(p)})`).join(" ")})`,
		...(o.listable?.length ? [`(allow file-read-data ${o.listable.map((p) => `(literal ${q(p)})`).join(" ")})`] : []),
		`(allow file-read* file-write* ${o.writable.map((p) => `(subpath ${q(p)})`).join(" ")} (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper"))`,
	].join("\n");
}

/** Paths rendering reads: the toolchain's venv and video_utils, its Python install, fonts.
 *  Not all of ~/tools (private scripts, voice samples), not the HF cache (it holds a token). */
export function sandboxReadable(root = toolsRoot()): string[] {
	const home = os.homedir();
	const out = [path.join(root, ".venv"), path.join(root, "video_utils"), path.join(home, "Library", "Fonts"), "/opt/homebrew", "/usr/local/opt", "/usr/local/lib", "/usr/local/share", "/usr/local/Cellar"];
	try {
		// The venv's interpreter lives elsewhere (uv, Homebrew, python.org): read its whole install.
		const prefix = path.dirname(path.dirname(fs.realpathSync(path.join(root, ".venv", "bin", "python"))));
		const tooBroad = prefix === "/" || prefix === home || home.startsWith(`${prefix}${path.sep}`);
		if (!tooBroad) out.push(prefix);
	} catch { /* no venv: the tools check reports it */ }
	const uv = path.join(home, ".local", "share", "uv", "python");
	if (fs.existsSync(uv)) out.push(uv);
	return out;
}

export type SandboxResult = { code: number | null; stdout: string; stderr: string; denied: string[]; timedOut: boolean };

/** Paths a sandboxed program was refused, from its error output. */
export function deniedPaths(stderr: string): string[] {
	const out = new Set<string>();
	for (const m of stderr.matchAll(/(?:Operation not permitted|Permission denied):\s*'([^']+)'/g)) out.add(m[1]!);
	for (const m of stderr.matchAll(/deny\(\d+\)\s+file-[a-z-]+\s+(\S+)/g)) out.add(m[1]!);
	return [...out];
}

const tail = (s: string, n = 200_000) => (s.length > n ? s.slice(-n) : s);

/** Kill a process and everything it started (it leads its own process group). */
export function killTree(child: ChildProcess): void {
	try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ }
	try { child.kill("SIGKILL"); } catch { /* gone */ }
}

/** Run `args` (argv[0] is the program) inside the sandbox, in `cwd`. It may write only `writeDir`
 *  (a video's intermediate/ folder: never its record, sources or final files) and its own temp folder. */
export function runSandboxed(args: string[], o: { cwd: string; writeDir: string; timeoutMs: number; signal?: AbortSignal; onChild?(child: ChildProcess): void; readable?: string[] }): Promise<SandboxResult> {
	const tmpDir = fs.mkdtempSync(path.join(o.writeDir, ".run-"));
	const profile = sandboxProfile({ writable: [...new Set([fs.realpathSync(o.writeDir), o.writeDir])], readable: [...sandboxReadable(), ...(o.readable ?? [])], listable: [toolsRoot()] });
	return new Promise((resolve) => {
		const child = spawn("/usr/bin/sandbox-exec", ["-p", profile, ...args], { cwd: o.cwd, env: scrubbedEnv(process.env, tmpDir) as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe"], detached: true });
		o.onChild?.(child);
		let stdout = "";
		let stderr = "";
		let timedOut = false;
		child.stdout.setEncoding("utf8").on("data", (c: string) => { stdout = tail(stdout + c); });
		child.stderr.setEncoding("utf8").on("data", (c: string) => { stderr = tail(stderr + c); });
		const kill = () => killTree(child);
		const timer = setTimeout(() => { timedOut = true; kill(); }, o.timeoutMs);
		const onAbort = () => kill();
		o.signal?.addEventListener("abort", onAbort, { once: true });
		const done = (code: number | null) => {
			clearTimeout(timer);
			o.signal?.removeEventListener("abort", onAbort);
			fs.rmSync(tmpDir, { recursive: true, force: true });
			resolve({ code, stdout, stderr, denied: deniedPaths(stderr), timedOut });
		};
		child.on("error", (e) => { stderr += `\n${e.message}`; done(null); });
		child.on("close", (code) => done(code));
	});
}
