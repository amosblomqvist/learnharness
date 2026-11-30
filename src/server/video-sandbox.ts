import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PATHS, ROOT } from "../../config.ts";
import { runtimePaths, runtimeRoot, runtimeSupported, type RuntimePaths } from "./runtime/paths.ts";

/**
 * Model-written Python (videos, Just Learn Things project 3) runs through
 * macOS `sandbox-exec`: it may write only its video's folder and a per-run
 * temp folder, has no network, reads only what rendering needs, and never
 * sees an API key. The server's own fixed video_utils calls run outside.
 */

/** The repo's python/ folder: video_utils, the skill's helpers (the toolchain itself is the runtime's). */
export function toolsRoot(): string {
	return path.join(/* turbopackIgnore: true */ ROOT, "python");
}

const SECRET = /KEY|TOKEN|SECRET|PASSWORD|AUTH|COOKIE|CREDENTIAL/i;

export type Env = Record<string, string | undefined>;

const SYSTEM_BIN = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];

/** Other tools' homes: all of /usr/local (MacTeX's TeX Live, Ghostscript, Intel Homebrew…), MacTeX,
 *  Homebrew and python.org's Python. On Apple silicon the runtime brings its own tools, so sandboxed
 *  code may not read (or run) these, even where they sit under the /usr and /Library/Frameworks it reads. */
export const FOREIGN_TOOLS = ["/usr/local", "/Library/TeX", "/opt/homebrew", "/Library/Frameworks/Python.framework"];

/** A path as the sandbox sees it: symlinks resolved and the letter case as on disk, through
 *  the nearest existing parent for a path that doesn't exist yet. */
function realish(p: string): string {
	try {
		return fs.realpathSync.native(p);
	} catch {
		const parent = path.dirname(p);
		return parent === p ? p : path.join(realish(parent), path.basename(p));
	}
}

/** The parent environment minus anything secret or app-internal. */
export function withoutSecrets(env: Env): Env {
	const out: Env = {};
	for (const [k, v] of Object.entries(env)) {
		if (v === undefined || SECRET.test(k) || k.startsWith("LH_") || k.startsWith("npm_")) continue;
		out[k] = v;
	}
	return out;
}

/** A sandboxed run's environment: no secrets, the user's own tools' bin folders (`bins`)
 *  then the runtime's tools first, and every cache (TeX's, dvisvgm's, fontconfig's) in its
 *  own temp folder, since the sandbox can't write the runtime. */
export function scrubbedEnv(env: Env, tmpDir: string, p: RuntimePaths = runtimePaths(), supported = runtimeSupported(), bins: string[] = []): Env {
	const out = withoutSecrets(env);
	const extra = [...bins, p.bin, p.texBin];
	// Apple silicon: the runtime's tools and the system's only, so nothing falls back to MacTeX or Homebrew.
	const rest = supported ? SYSTEM_BIN : (env.PATH ?? "/usr/bin:/bin").split(path.delimiter).filter((d) => !extra.includes(d));
	out.PATH = [...extra, ...rest].join(path.delimiter);
	out.TMPDIR = tmpDir;
	out.MPLCONFIGDIR = tmpDir;
	out.XDG_CACHE_HOME = tmpDir;
	out.TEXMFVAR = tmpDir;
	out.TEXMFCONFIG = tmpDir;
	out.PYTHONDONTWRITEBYTECODE = "1";
	return out;
}

const q = (p: string) => JSON.stringify(p);

/** Nothing that hands work to launchd or another app, which would run outside the sandbox. */
const LAUNCHERS = `(deny process-exec ${["/usr/bin/open", "/usr/bin/osascript", "/usr/bin/automator", "/usr/bin/shortcuts", "/usr/bin/lsappinfo", "/usr/bin/security", "/bin/launchctl"].map((b) => `(literal ${q(b)})`).join(" ")})`;

/** Folders no install root may be, or hold: the system, its temp and config folders, the user's
 *  files, the app, its runtime and data, and the denied trees themselves. */
const PROTECTED = () => [
	"/", os.homedir(), "/usr", "/usr/local", "/bin", "/sbin", "/System", "/Library", "/private", "/opt", "/opt/homebrew", "/Applications", "/Users", "/Volumes",
	"/private/var", "/private/tmp", "/private/etc", "/var", "/tmp", "/etc",
	...FOREIGN_TOOLS, ROOT, runtimeRoot(), PATHS.data,
];

/** Folders no install root may be inside, either: system temp (/private/tmp, /private/var, the
 *  temp folder where every sandboxed run's own temp folder lives), the data volume's other name
 *  for the whole disk, and the app's own folders. */
const NOT_INSIDE = () => [os.tmpdir(), "/private/tmp", "/private/var", "/System/Volumes/Data", ROOT, runtimeRoot(), PATHS.data];

/** `p` is `dir` or inside it, ignoring letter case as the disk and the sandbox do. */
const inside = (p: string, dir: string) => {
	const a = p.toLowerCase(), b = dir.toLowerCase();
	return a === b || a.startsWith(b === "/" ? "/" : `${b}/`);
};

const TOOLS = ["python3", "ffmpeg", "ffprobe", "latex", "kpsewhich", "dvisvgm"];
const PYTHON_N = /^python3\.\d+$/;
const LIBRARY = /\.(dylib|so)$/;

const names = (dir: string): fs.Dirent[] => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
const isFile = (p: string, executable: boolean): boolean => {
	try { const st = fs.statSync(p); return st.isFile() && (!executable || (st.mode & 0o111) !== 0); } catch { return false; }
};

/** Is `root` an install prefix: a program the videos use (Python, ffmpeg, TeX) at `<root>/<name>`,
 *  `<root>/bin/<name>` or `<root>/bin/<one folder>/<name>` (TeX's arch folder), or a library directly
 *  in `<root>/lib`? Never a search below that, so a parent holding installs further down doesn't
 *  count, and only `<root>/bin` and `<root>/lib` are listed however big the folder is. Folder links
 *  aren't followed; a link to the program is (a venv's python3). */
function isInstallPrefix(root: string): boolean {
	const bin = path.join(root, "bin");
	const binNames = names(bin);
	const inBin = [...TOOLS, ...binNames.filter((e) => PYTHON_N.test(e.name)).map((e) => e.name)];
	const archDirs = binNames.filter((e) => e.isDirectory()).map((e) => path.join(bin, e.name));
	if (TOOLS.some((n) => isFile(path.join(root, n), true))) return true;
	if (inBin.some((n) => isFile(path.join(bin, n), true))) return true;
	if (archDirs.some((dir) => TOOLS.some((n) => isFile(path.join(dir, n), true)))) return true;
	const lib = path.join(root, "lib");
	return names(lib).some((e) => LIBRARY.test(e.name) && isFile(path.join(lib, e.name), false));
}

/** An install root the sandbox may re-allow, resolved (on-disk case); throws for anything but an
 *  existing install prefix (isInstallPrefix), and for one that would open up far more than
 *  a tool: a protected folder or one holding it, a folder right in the home folder, anything in
 *  another user's home folder or /Users/Shared, in system temp or in the app's own folders.
 *  Every comparison ignores letter case, as the disk and the sandbox do. */
export function installRoot(root: string): string {
	const real = realish(root);
	const refuse = () => new Error(`The sandbox won't open ${real} to your tools: point at the tool's own install folder instead.`);
	for (const p of PROTECTED()) if (inside(p, real) || inside(realish(p), real)) throw refuse();
	for (const p of NOT_INSIDE()) if (inside(real, p) || inside(real, realish(p))) throw refuse();
	const home = realish(os.homedir());
	if (inside(real, home) && path.relative(home.toLowerCase(), real.toLowerCase()).split(path.sep).length < 2) throw refuse();
	const user = inside(real, "/Users") ? path.relative("/users", real.toLowerCase()).split(path.sep)[0] : undefined;
	if (user !== undefined && (user === "shared" || !inside(real, home))) throw refuse();
	let folder = false;
	try { folder = fs.statSync(real).isDirectory(); } catch { /* missing */ }
	if (!folder || !isInstallPrefix(real)) throw refuse();
	return real;
}

/** The profile's closing rules: on Apple silicon, FOREIGN_TOOLS may not be read or run at all
 *  (running a program needs no read permission), then the install roots the user chose as their
 *  own tools (`allowRoots`, realpath'd and checked) are readable and runnable again, and the
 *  launchers are blocked once more so no root reopens them. They come last because SBPL's last
 *  matching rule wins. Elsewhere, none. */
export function sandboxDenied(allowRoots: string[], supported = runtimeSupported()): string[] {
	const roots = [...new Set(allowRoots.map(installRoot))];
	if (!supported) return [];
	const subpaths = (ps: string[]) => ps.map((p) => `(subpath ${q(p)})`).join(" ");
	return [
		`(deny file-read* process-exec ${subpaths(FOREIGN_TOOLS)})`,
		...(roots.length ? [`(allow file-read* process-exec ${subpaths(roots)})`, LAUNCHERS] : []),
	];
}

/** The SBPL profile: deny by default; read system and rendering paths; write only `writable`.
 *  A `listable` folder's names may be listed but none of its files read (Python lists
 *  python/ to find video_utils; the rest of python/ stays unread). `closing` rules
 *  (sandboxDenied) come last. Without them (machines the runtime doesn't support), the
 *  system TeX stays readable. */
export function sandboxProfile(o: { writable: string[]; readable: string[]; listable?: string[]; closing?: string[] }): string {
	const read = [
		"/usr", "/bin", "/sbin", "/System", "/Library/Frameworks", "/Library/Fonts", ...(o.closing?.length ? [] : ["/Library/TeX", "/usr/local/texlive"]),
		"/private/etc", "/private/var/db/timezone", "/private/var/db/dyld", "/etc", "/var/db/timezone", "/dev",
		...o.readable,
	];
	return [
		"(version 1)",
		"(deny default)",
		"(allow process-exec process-fork)",
		LAUNCHERS,
		"(allow signal (target same-sandbox))",
		"(allow sysctl-read)",
		"(allow mach-lookup)",
		"(allow ipc-posix-shm)",
		"(allow iokit-open)",
		"(allow file-read-metadata)",
		`(allow file-read* (literal "/") ${read.map((p) => `(subpath ${q(p)})`).join(" ")})`,
		...(o.listable?.length ? [`(allow file-read-data ${o.listable.map((p) => `(literal ${q(p)})`).join(" ")})`] : []),
		`(allow file-read* file-write* ${o.writable.map((p) => `(subpath ${q(p)})`).join(" ")} (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper"))`,
		...(o.closing ?? []),
	].join("\n");
}

/** Paths rendering reads: the runtime's Python, video env, TeX and tools, video_utils, the
 *  user's fonts, and `extra`. Narration runs outside the sandbox, so no model folder (hf/) is
 *  readable, nor the Whisper env, staging or the rest of the runtime. Realpath'd, since the
 *  sandbox matches real paths (a runtime folder can be a link to another disk). */
export function sandboxReadable(extra: string[] = [], p: RuntimePaths = runtimePaths()): string[] {
	return [p.pythonInstalls, p.videoEnv, path.join(toolsRoot(), "video_utils"), p.texRoot, p.bin, path.join(os.homedir(), "Library", "Fonts"), ...extra].map(realish);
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
 *  (a video's intermediate/ folder: never its record, sources or final files) and its own temp folder.
 *  `allowRoots` and `bins`: the user's own tools' install roots and bin folders (own-tools.ts ownSandbox). */
export function runSandboxed(args: string[], o: { cwd: string; writeDir: string; timeoutMs: number; signal?: AbortSignal; onChild?(child: ChildProcess): void; readable?: string[]; allowRoots?: string[]; bins?: string[] }): Promise<SandboxResult> {
	const profile = sandboxProfile({ writable: [...new Set([fs.realpathSync(o.writeDir), o.writeDir])], readable: sandboxReadable(o.readable), listable: [realish(toolsRoot())], closing: sandboxDenied(o.allowRoots ?? []) });
	const tmpDir = fs.mkdtempSync(path.join(o.writeDir, ".run-"));
	return new Promise((resolve) => {
		const child = spawn("/usr/bin/sandbox-exec", ["-p", profile, ...args], { cwd: o.cwd, env: scrubbedEnv(process.env, tmpDir, runtimePaths(), runtimeSupported(), o.bins) as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe"], detached: true });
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
