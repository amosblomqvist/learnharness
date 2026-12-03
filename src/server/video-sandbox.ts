import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PATHS, ROOT } from "../../config.ts";
import { runtimePaths, runtimeRoot, runtimeSupported, type RuntimePaths } from "./runtime/paths.ts";

// Model-written Python may write only its video's folder and a per-run temp folder, has no network,
// reads only what rendering needs, and never sees an API key.

export function toolsRoot(): string {
	return path.join(/* turbopackIgnore: true */ ROOT, "python");
}

const SECRET = /KEY|TOKEN|SECRET|PASSWORD|AUTH|COOKIE|CREDENTIAL/i;

export type Env = Record<string, string | undefined>;

const SYSTEM_BIN = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];

// On Apple silicon the runtime brings its own tools, so sandboxed code may not read or run these,
// even under /usr and /Library/Frameworks, which it otherwise reads.
export const FOREIGN_TOOLS = ["/usr/local", "/Library/TeX", "/opt/homebrew", "/Library/Frameworks/Python.framework"];

// Symlinks resolved and letter case as on disk, via the nearest existing parent for a missing path.
function realish(p: string): string {
	try {
		return fs.realpathSync.native(p);
	} catch {
		const parent = path.dirname(p);
		return parent === p ? p : path.join(realish(parent), path.basename(p));
	}
}

export function withoutSecrets(env: Env): Env {
	const out: Env = {};
	for (const [k, v] of Object.entries(env)) {
		if (v === undefined || SECRET.test(k) || k.startsWith("LH_") || k.startsWith("npm_")) continue;
		out[k] = v;
	}
	return out;
}

// Caches go in the run's temp folder because the sandbox can't write the runtime.
export function scrubbedEnv(env: Env, tmpDir: string, p: RuntimePaths = runtimePaths(), supported = runtimeSupported(), bins: string[] = []): Env {
	const out = withoutSecrets(env);
	const extra = [...bins, p.bin, p.texBin];
	// Apple silicon: nothing may fall back to MacTeX or Homebrew.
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

// These hand work to launchd or another app, which would run outside the sandbox.
const LAUNCHERS = `(deny process-exec ${["/usr/bin/open", "/usr/bin/osascript", "/usr/bin/automator", "/usr/bin/shortcuts", "/usr/bin/lsappinfo", "/usr/bin/security", "/bin/launchctl"].map((b) => `(literal ${q(b)})`).join(" ")})`;

// Folders no install root may be or contain.
const PROTECTED = () => [
	"/", os.homedir(), "/usr", "/usr/local", "/bin", "/sbin", "/System", "/Library", "/private", "/opt", "/opt/homebrew", "/Applications", "/Users", "/Volumes",
	"/private/var", "/private/tmp", "/private/etc", "/var", "/tmp", "/etc",
	...FOREIGN_TOOLS, ROOT, runtimeRoot(), PATHS.data,
];

// Folders no install root may be inside. /System/Volumes/Data is another name for the whole disk.
const NOT_INSIDE = () => [os.tmpdir(), "/private/tmp", "/private/var", "/System/Volumes/Data", ROOT, runtimeRoot(), PATHS.data];

// Ignores letter case, as the disk and the sandbox do.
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

// Looks only at <root>, <root>/bin, <root>/bin/<one folder> (TeX's arch folder) and <root>/lib,
// so a parent of an install doesn't count. Folder links aren't followed; a link to the program is.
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

// Throws for anything that would open up far more than a tool.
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

// Running a program needs no read permission, so exec is denied too. The user's own roots are then
// re-allowed and launchers denied again. These come last because SBPL's last matching rule wins.
export function sandboxDenied(allowRoots: string[], supported = runtimeSupported()): string[] {
	const roots = [...new Set(allowRoots.map(installRoot))];
	if (!supported) return [];
	const subpaths = (ps: string[]) => ps.map((p) => `(subpath ${q(p)})`).join(" ");
	return [
		`(deny file-read* process-exec ${subpaths(FOREIGN_TOOLS)})`,
		...(roots.length ? [`(allow file-read* process-exec ${subpaths(roots)})`, LAUNCHERS] : []),
	];
}

// A `listable` folder's names may be listed but its files not read (Python lists python/ to find video_utils).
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

// Realpath'd because the sandbox matches real paths (the runtime can be a link to another disk).
export function sandboxReadable(extra: string[] = [], p: RuntimePaths = runtimePaths()): string[] {
	return [p.pythonInstalls, p.videoEnv, path.join(toolsRoot(), "video_utils"), p.texRoot, p.bin, path.join(os.homedir(), "Library", "Fonts"), ...extra].map(realish);
}

export type SandboxResult = { code: number | null; stdout: string; stderr: string; denied: string[]; timedOut: boolean };

export function deniedPaths(stderr: string): string[] {
	const out = new Set<string>();
	for (const m of stderr.matchAll(/(?:Operation not permitted|Permission denied):\s*'([^']+)'/g)) out.add(m[1]!);
	for (const m of stderr.matchAll(/deny\(\d+\)\s+file-[a-z-]+\s+(\S+)/g)) out.add(m[1]!);
	return [...out];
}

const tail = (s: string, n = 200_000) => (s.length > n ? s.slice(-n) : s);

export function killTree(child: ChildProcess): void {
	try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ }
	try { child.kill("SIGKILL"); } catch { /* gone */ }
}

// writeDir is a video's intermediate/ folder, never its record, sources or final files.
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
