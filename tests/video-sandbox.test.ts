import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { runSandboxed, sandboxDenied, sandboxProfile, sandboxReadable, scrubbedEnv, toolsRoot } from "../src/server/video-sandbox.ts";
import { sceneHeader } from "../src/agent/video/coder.ts";
import { videoPython } from "../src/server/video-tools.ts";
import { runtimePaths, runtimeRoot, runtimeSupported } from "../src/server/runtime/paths.ts";
import { PATHS, ROOT } from "../config.ts";


test("the profile denies by default, has no network, and writes only where told", () => {
	const p = sandboxProfile({ writable: ["/tmp/v1"], readable: ["/Users/x/tools"] });
	assert.match(p, /\(deny default\)/);
	assert.doesNotMatch(p, /network/);
	const writeRules = p.split("\n").filter((l) => l.includes("file-write*"));
	assert.equal(writeRules.length, 1);
	assert.match(writeRules[0]!, /\(subpath "\/tmp\/v1"\)/);
	assert.doesNotMatch(writeRules[0]!, /\/Users\/x\/tools/, "readable paths are not writable");
	assert.match(p, /\(allow file-read\*[^\n]*\(subpath "\/Users\/x\/tools"\)/);
});

test("the environment loses every key and token", () => {
	const env = scrubbedEnv({ ANTHROPIC_API_KEY: "x", OPENROUTER_API_KEY: "y", GITHUB_TOKEN: "t", LH_AUTH_FILE: "a", LH_DATA_DIR: "d", AWS_SECRET_ACCESS_KEY: "s", PATH: "/bin", LANG: "en_US.UTF-8" }, "/tmp/run");
	for (const k of ["ANTHROPIC_API_KEY", "OPENROUTER_API_KEY", "GITHUB_TOKEN", "LH_AUTH_FILE", "LH_DATA_DIR", "AWS_SECRET_ACCESS_KEY"]) assert.equal(env[k], undefined, k);
	assert.equal(env.LANG, "en_US.UTF-8");
	assert.equal(env.TMPDIR, "/tmp/run");
	assert.equal(env.MPLCONFIGDIR, "/tmp/run");
	assert.deepEqual(env.PATH!.split(path.delimiter).slice(0, 2), [runtimePaths().bin, runtimePaths().texBin]);
});

test("Apple silicon: the sandbox's PATH is the runtime's tools and the system's, never MacTeX, Homebrew or the inherited PATH", () => {
	const env = scrubbedEnv({ PATH: "/Library/TeX/texbin:/opt/homebrew/bin:/usr/local/bin:/Users/x/bin:/usr/bin:/bin" }, "/tmp/run", runtimePaths("/r"), true);
	assert.deepEqual(env.PATH!.split(path.delimiter), ["/r/bin", "/r/tex/bin/universal-darwin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]);
});

test("Apple silicon: the profile refuses to read or run /usr/local, MacTeX, Homebrew and python.org's Python, even under the /usr it reads", () => {
	const closing = sandboxDenied([], true);
	assert.deepEqual(closing, ['(deny file-read* process-exec (subpath "/usr/local") (subpath "/Library/TeX") (subpath "/opt/homebrew") (subpath "/Library/Frameworks/Python.framework"))']);
	const p = sandboxProfile({ writable: ["/tmp/v1"], readable: [], closing });
	const lines = p.split("\n");
	assert.doesNotMatch(p, /\(allow file-read\*[^\n]*\(subpath "\/Library\/TeX"\)/);
	assert.doesNotMatch(p, /\(allow file-read\*[^\n]*\(subpath "\/usr\/local\/texlive"\)/);
	assert.equal(lines.at(-1), closing[0], "last, so it wins over the allows");
	// Elsewhere (nothing to close with): today's profile.
	assert.deepEqual(sandboxDenied(["/usr/local/texlive/2026"], false), []);
	assert.match(sandboxProfile({ writable: ["/tmp/v1"], readable: [], closing: [] }), /\(allow file-read\*[^\n]*\(subpath "\/Library\/TeX"\)/);
});

/** Throwaway folders the install-root rules can accept: below the home folder, not in system temp,
 *  the repo, the data or the runtime. Removed when the tests end. */
const fixtures: string[] = [];
after(() => { for (const f of fixtures) fs.rmSync(f, { recursive: true, force: true }); });
function fixtureDir(base = path.join(os.homedir(), ".cache")): string {
	fs.mkdirSync(base, { recursive: true });
	const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(base, "jlt-sbx-root-")));
	fixtures.push(dir);
	return dir;
}
/** A fake install: each of `files` (relative) is written, executable unless it ends in "!". */
function fakeInstall(files: string[], base?: string): string {
	const dir = fixtureDir(base);
	for (const f of files) {
		const plain = f.endsWith("!");
		const file = path.join(dir, plain ? f.slice(0, -1) : f);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, "x", { mode: plain ? 0o644 : 0o755 });
	}
	return dir;
}

test("Apple silicon: install roots the user chose are re-allowed after the deny, and only those", () => {
	const py = fakeInstall(["bin/python3"]);
	const lib = fakeInstall(["lib/libass.9.dylib!"]);
	const closing = sandboxDenied([py, lib], true);
	const launchers = sandboxProfile({ writable: ["/tmp/v1"], readable: [] }).split("\n").find((l) => l.startsWith("(deny process-exec"));
	assert.deepEqual(closing, [
		'(deny file-read* process-exec (subpath "/usr/local") (subpath "/Library/TeX") (subpath "/opt/homebrew") (subpath "/Library/Frameworks/Python.framework"))',
		`(allow file-read* process-exec (subpath ${JSON.stringify(py)}) (subpath ${JSON.stringify(lib)}))`,
		launchers,
	]);
	const lines = sandboxProfile({ writable: ["/tmp/v1"], readable: [], closing }).split("\n");
	assert.deepEqual(lines.slice(-3), closing, "the re-allow comes after the deny (SBPL's last matching rule wins); the launcher block after both");
});

/** As the sandbox sees a path: resolved with the on-disk case (sandboxDenied names it so). */
const real = (p: string): string => { try { return fs.realpathSync.native(p); } catch { return path.dirname(p) === p ? p : path.join(real(path.dirname(p)), path.basename(p)); } };

test("an install root that would open the system, the user's files, the app or a denied tree is refused, by name, in any letter case", () => {
	const home = os.homedir();
	const me = path.basename(home);
	const good = fakeInstall(["bin/python3"]);
	const tools = ["bin/python3"];
	const refused = [
		"/", home, "/usr", "/usr/local", "/bin", "/sbin", "/System", "/Library", "/private", "/opt", "/opt/homebrew", "/Applications", "/Users", "/Volumes",
		"/Library/TeX", "/Library/Frameworks", "/Library/Frameworks/Python.framework",
		ROOT, path.dirname(ROOT), runtimeRoot(), PATHS.data,
		// The disk and the sandbox ignore letter case.
		"/USR/LOCAL", `/users/${me}`, `/USERS/${me}`, "/USERS", "/OPT/HOMEBREW", "/PRIVATE/VAR/folders",
		// A folder right in the home folder holds the user's files, not one tool.
		path.join(home, "Documents"), path.join(home, "Desktop"), path.join(home, "Downloads"), path.join(home, "Library"), path.join(home, ".ssh"), path.join(home, "tools"),
		// System temp and config (each lands under /private once realpath'd), and every run's temp folder.
		"/private/var", "/private/tmp", "/private/etc", "/var", "/tmp", "/etc", os.tmpdir(),
		// Nothing below system temp either: real installs never live there.
		"/private/tmp/tools/ffmpeg", "/tmp/tools/ffmpeg", "/private/var/db/tools", "/var/tools/python", path.join(os.tmpdir(), "jlt-run-x", "tools"), path.dirname(os.tmpdir()),
		// Other users' files.
		"/Users/Shared", "/Users/Shared/tools/.venv", path.join("/Users", `not-${me}`, "tools", ".venv"),
		// Inside the app's own folders, even when it looks like a tool install.
		fakeInstall(tools, path.join(ROOT, "node_modules", ".cache")), fakeInstall(tools, PATHS.data), ...(fs.existsSync(runtimePaths().videoEnv) ? [runtimePaths().videoEnv] : []),
		// Not a folder; a folder that doesn't exist.
		path.join(good, "bin", "python3"), path.join(good, "missing"),
		// A folder that holds no tool (like ~/.ssh): not an install.
		fakeInstall(["config!", "id_ed25519!", "known_hosts!"]),
		// The tools are too deep, a "python3" that can't run, a library too deep.
		fakeInstall(["a/b/c/d/python3"]), fakeInstall(["bin/python3!"]), fakeInstall(["a/b/c/libx.dylib!"]),
		// Only an install prefix counts, never a parent holding installs further down (like ~/Library/Application Support).
		fakeInstall(["Anki/.venv/bin/python3", "Other/settings.json!"]), fakeInstall(["a/b/c/ffmpeg"]), fakeInstall(["tools/bin/python3"]), fakeInstall(["bin/a/b/kpsewhich"]),
		fakeInstall(["lib/sub/x.dylib!"]), fakeInstall(["a/b/_x.cpython-312-darwin.so!"]), fakeInstall(["x.dylib!"]),
		// Names that only start like a tool's.
		fakeInstall(["python3.12_crash.plist", "bin/python3.12_crash.plist", "bin/python3.12_crash.plist!"]), fakeInstall(["bin/python3-config", "bin/ffmpeg.sh", "bin/pythonw"]),
		// The data volume's other name for the whole disk.
		"/System/Volumes/Data", path.join("/System/Volumes/Data", home), path.join("/System/Volumes/Data", home, "tools", ".venv"),
	];
	for (const root of refused) {
		for (const supported of [true, false]) {
			assert.throws(() => sandboxDenied([root], supported), (e: Error) => e.message.startsWith("The sandbox won't open ") && e.message.toLowerCase().includes(real(root).toLowerCase()), root);
			assert.throws(() => sandboxDenied([good, root], supported), Error, `${root} among good roots`);
		}
	}
	const texlive = fs.existsSync("/usr/local/texlive") ? fs.readdirSync("/usr/local/texlive").filter((y) => /^\d{4}$/.test(y)).sort() : [];
	const accepted = [
		good, fakeInstall(["bin/python3.12"]), fakeInstall(["python3"]), fakeInstall(["ffmpeg"]), fakeInstall(["bin/kpsewhich", "bin/latex", "bin/dvisvgm"]), fakeInstall(["bin/ffprobe"]),
		fakeInstall(["bin/universal-darwin/kpsewhich"]), fakeInstall(["bin/x86_64-linux/latex"]),
		fakeInstall(["lib/libass.9.dylib!"]), fakeInstall(["lib/_x.cpython-312-darwin.so!"]),
		// This Mac's real installs, when it has them.
		...[path.join(home, "tools", ".venv"), ...(texlive.length ? [path.join("/usr/local/texlive", texlive.at(-1)!)] : []), "/usr/bin"].filter((d) => fs.existsSync(d)),
	];
	for (const root of accepted) assert.doesNotThrow(() => sandboxDenied([root], true), root);
});

test("no install root can reopen the launchers: their exec block is repeated after the re-allow", () => {
	const closing = sandboxDenied(["/usr/bin"], true);
	assert.match(closing.at(-1)!, /^\(deny process-exec [^\n]*\(literal "\/usr\/bin\/osascript"\)/);
	for (const bin of ["/usr/bin/open", "/usr/bin/osascript", "/usr/bin/automator", "/usr/bin/shortcuts", "/usr/bin/lsappinfo", "/usr/bin/security", "/bin/launchctl"]) assert.ok(closing.at(-1)!.includes(`(literal "${bin}")`), bin);
});

test("install roots are realpath'd before they go in the profile (the sandbox matches real paths)", () => {
	const dir = fakeInstall(["real/bin/python3"]);
	fs.symlinkSync(path.join(dir, "real"), path.join(dir, "link"));
	assert.deepEqual(sandboxDenied([path.join(dir, "link")], true).at(-2), `(allow file-read* process-exec (subpath ${JSON.stringify(path.join(dir, "real"))}))`);
	// Typed in another letter case, it goes in with the case on disk.
	assert.deepEqual(sandboxDenied([path.join(dir, "REAL")], true).at(-2), `(allow file-read* process-exec (subpath ${JSON.stringify(path.join(dir, "real"))}))`);
});

const python = videoPython();
const live = fs.existsSync("/usr/bin/sandbox-exec") && fs.existsSync(python);

test("live: model code writes only its own folder, has no network, and Manim still renders math", { skip: !live && "no sandbox-exec or runtime video env" }, async () => {
	const videoDir = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-video-sbx-"));
	const outside = path.join(os.homedir(), "Documents", `jlt-sbx-probe-${process.pid}`);
	const code = `
import urllib.request, os
open("inside.txt", "w").write("ok"); print("inside: ok")
try:
    open(${JSON.stringify(outside)}, "w").write("x"); print("outside: ALLOWED")
except Exception: print("outside: blocked")
try:
    urllib.request.urlopen("https://example.com", timeout=3); print("network: ALLOWED")
except Exception: print("network: blocked")
from manim import MathTex, config
config.media_dir = os.path.join(os.getcwd(), "media")
m = MathTex(r"x^2 + \\frac{1}{2}")
print("mathtex:", len(m.submobjects) > 0)
`;
	const r = await runSandboxed([python, "-c", code], { cwd: videoDir, writeDir: videoDir, timeoutMs: 120_000 });
	assert.equal(fs.existsSync(outside), false);
	assert.match(r.stdout, /inside: ok/);
	assert.match(r.stdout, /outside: blocked/);
	assert.match(r.stdout, /network: blocked/);
	assert.match(r.stdout, /mathtex: True/, `stderr: ${r.stderr.slice(-1500)}`);
	assert.equal(r.code, 0);
});

test("live: a denied read reports the path", { skip: !live && "no sandbox-exec or runtime video env" }, async () => {
	const videoDir = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-video-sbx-"));
	const secret = path.join(os.homedir(), ".ssh", "config");
	const r = await runSandboxed([python, "-c", `open(${JSON.stringify(secret)}).read()`], { cwd: videoDir, writeDir: videoDir, timeoutMs: 30_000 });
	assert.notEqual(r.code, 0);
	assert.ok(r.denied.some((d) => d.includes(".ssh")), `denied: ${JSON.stringify(r.denied)} stderr: ${r.stderr.slice(-400)}`);
});

test("live: a timeout kills the run", { skip: !live && "no sandbox-exec or runtime video env" }, async () => {
	const videoDir = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-video-sbx-"));
	const r = await runSandboxed([python, "-c", "import time; time.sleep(30)"], { cwd: videoDir, writeDir: videoDir, timeoutMs: 1500 });
	assert.equal(r.timedOut, true);
});

test("reads are narrow: the runtime's Python, video env, TeX and tools, and video_utils; never a model, home or root", () => {
	const p = runtimePaths("/r");
	const r = sandboxReadable([], p);
	assert.deepEqual(r, ["/r/python", "/r/envs/video", path.join(ROOT, "python", "video_utils"), "/r/tex", "/r/bin", path.join(os.homedir(), "Library", "Fonts")]);
	assert.equal(r.some((x) => x.includes(".cache/huggingface")), false);
	assert.equal(r.some((x) => x === "/" || x === os.homedir()), false);
});

test("the read list is realpath'd: a symlinked runtime and extra paths go in as the real folders", () => {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jlt-sbx-runtime-")));
	const real = path.join(dir, "elsewhere", "runtime");
	fs.mkdirSync(path.join(real, "envs", "video"), { recursive: true });
	fs.symlinkSync(path.join(dir, "elsewhere"), path.join(dir, "link"));
	fs.mkdirSync(path.join(dir, "fonts-real"));
	fs.symlinkSync(path.join(dir, "fonts-real"), path.join(dir, "fonts"));
	const r = sandboxReadable([path.join(dir, "fonts")], runtimePaths(path.join(dir, "link", "runtime")));
	assert.ok(r.includes(path.join(real, "envs", "video")), JSON.stringify(r));
	assert.ok(r.includes(path.join(real, "tex")), "a folder that doesn't exist yet still resolves through its real parent");
	assert.ok(r.includes(path.join(dir, "fonts-real")));
	assert.equal(r.some((x) => x.startsWith(path.join(dir, "link")) || x === path.join(dir, "fonts")), false, JSON.stringify(r));
});

test("a listable folder may be listed, never read: a literal file-read-data rule, not a subpath", () => {
	const p = sandboxProfile({ writable: ["/tmp/v1"], readable: [], listable: ["/x/tools"] });
	assert.match(p, /\(allow file-read-data \(literal "\/x\/tools"\)\)/);
	assert.doesNotMatch(p, /\(subpath "\/x\/tools"\)/);
});

test("live: the scene header loads in the sandbox; the rest of python/, the models, the Whisper env and the user's files stay unreadable", { skip: !live && "no sandbox-exec or runtime video env" }, async () => {
	const videoDir = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-video-sbx-"));
	const durations = path.join(videoDir, "durations.json");
	fs.writeFileSync(durations, "{}");
	const p = runtimePaths();
	const firstFile = (dir: string) => fs.readdirSync(dir, { recursive: true, encoding: "utf8" }).map((n) => path.join(dir, n)).find((f) => fs.statSync(f).isFile());
	const outside = [
		path.join(toolsRoot(), "video-requirements.lock"), // python/ outside video_utils
		firstFile(p.hfHome), // the models
		path.join(p.whisperEnv, "pyvenv.cfg"),
		p.state,
		...(fs.existsSync(path.join(os.homedir(), "tools")) ? [firstFile(path.join(os.homedir(), "tools"))] : []),
		// MacTeX and Homebrew, when this Mac has them.
		"/Library/TeX/texbin/latex",
		...(fs.existsSync("/usr/local/texlive") ? fs.readdirSync("/usr/local/texlive").map((y) => path.join("/usr/local/texlive", y, "texmf-dist", "ls-R")) : []),
		"/opt/homebrew/bin/brew",
	].filter((f): f is string => !!f && fs.existsSync(f));
	assert.ok(outside.length >= 3, JSON.stringify(outside));
	const code = `${sceneHeader({ toolsRoot: toolsRoot(), durations, kind: "full" })}
print("header: ok")
import shutil
print("PATH:", os.environ["PATH"])
print("kpsewhich:", shutil.which("kpsewhich"))
for f in ${JSON.stringify(outside)}:
    try:
        open(f, "rb").read(1); print("ALLOWED", f)
    except Exception: print("blocked", f)
`;
	fs.writeFileSync(path.join(videoDir, "scene.py"), code);
	const r = await runSandboxed([python, "scene.py"], { cwd: videoDir, writeDir: videoDir, timeoutMs: 120_000 });
	assert.match(r.stdout, /header: ok/, `stderr: ${r.stderr.slice(-1500)}`);
	assert.doesNotMatch(r.stdout, /ALLOWED/);
	assert.equal(r.stdout.match(/^blocked /gm)?.length, outside.length);
	const sandboxPath = /^PATH: (.*)$/m.exec(r.stdout)?.[1] ?? "";
	assert.doesNotMatch(sandboxPath, /\/Library\/TeX|\/opt\/homebrew/, sandboxPath);
	assert.equal(/^kpsewhich: (.*)$/m.exec(r.stdout)?.[1], path.join(p.texBin, "kpsewhich"));
	assert.equal(r.code, 0);
});

test("the profile refuses to launch apps or scripts outside the sandbox", () => {
	const p = sandboxProfile({ writable: ["/tmp/v1"], readable: [] });
	for (const bin of ["/usr/bin/open", "/usr/bin/osascript"]) assert.match(p, new RegExp(`\\(deny process-exec[^\\n]*\\(literal "${bin.replace(/\//g, "\\/")}"\\)`));
});

test("live: only the write folder is writable, not its parent (the video record lives there)", { skip: !live && "no sandbox-exec or runtime video env" }, async () => {
	const videoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-video-sbx-"));
	const intermediate = path.join(videoRoot, "intermediate");
	fs.mkdirSync(intermediate);
	fs.writeFileSync(path.join(videoRoot, "video.json"), "{}");
	const code = `
try:
    open("../video.json", "w").write("pwned"); print("record: ALLOWED")
except Exception: print("record: blocked")
open("ok.txt", "w").write("x"); print("inside: ok")
import subprocess
try:
    subprocess.run(["/usr/bin/osascript", "-e", "return 1"], check=True, capture_output=True); print("osascript: ALLOWED")
except Exception: print("osascript: blocked")
`;
	const r = await runSandboxed([python, "-c", code], { cwd: intermediate, writeDir: intermediate, timeoutMs: 60_000 });
	assert.match(r.stdout, /record: blocked/);
	assert.match(r.stdout, /inside: ok/);
	assert.match(r.stdout, /osascript: blocked/);
	assert.equal(fs.readFileSync(path.join(videoRoot, "video.json"), "utf8"), "{}");
});

test("live: stopping a run kills the programs it started too", { skip: !live && "no sandbox-exec or runtime video env" }, async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-video-sbx-"));
	const code = `import subprocess, time
p = subprocess.Popen(["/bin/sleep", "60"])
open("child.pid", "w").write(str(p.pid))
time.sleep(60)`;
	const r = await runSandboxed([python, "-c", code], { cwd: dir, writeDir: dir, timeoutMs: 2500 });
	assert.equal(r.timedOut, true);
	const pid = Number(fs.readFileSync(path.join(dir, "child.pid"), "utf8"));
	await new Promise((res) => setTimeout(res, 300));
	assert.throws(() => process.kill(pid, 0), "the grandchild is gone");
});

/** The first of `files` that is a plain file on this Mac (not a link, which could point anywhere). */
const firstExisting = (...files: string[]) => files.find((f) => { try { return fs.lstatSync(f).isFile(); } catch { return false; } });
const filesIn = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).map((n) => path.join(dir, n)) : []);

test("live: Apple silicon refuses all of /usr/local, MacTeX, Homebrew and python.org's Python, except the install roots chosen", { skip: (!live || !runtimeSupported()) && "no sandbox-exec, runtime video env or Apple silicon" }, async () => {
	const videoDir = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-video-sbx-"));
	const texlive = fs.existsSync("/usr/local/texlive") ? fs.readdirSync("/usr/local/texlive").filter((y) => /^\d{4}$/.test(y)).sort() : [];
	const factory = "/Library/TeX/Distributions/.FactoryDefaults";
	const macTeX = fs.existsSync(factory) ? fs.readdirSync(factory).sort() : [];
	// The newest TeX Live is the "chosen" install (MacTeX's /Library/TeX/texbin leads into it);
	// the older one and the rest of /Library/TeX stay blocked.
	const chosen = texlive.length >= 2 ? [path.join("/usr/local/texlive", texlive.at(-1)!)] : [];
	const allowed = (texlive.length >= 2 ? [path.join("/usr/local/texlive", texlive.at(-1)!, "texmf-dist", "ls-R")] : []).filter((f) => fs.existsSync(f));
	const blocked = [
		firstExisting("/usr/local/bin/gs-noX11", "/usr/local/bin/gs"),
		firstExisting(...filesIn("/usr/local/bin")),
		firstExisting(...filesIn("/usr/local/lib")),
		...(texlive.length >= 2 ? [path.join("/usr/local/texlive", texlive[0]!, "texmf-dist", "ls-R")] : []),
		...macTeX.map((y) => path.join(factory, y, "Contents", "TeXDistVersion")),
		"/Library/TeX/Distributions/TeXDist-description.rtf",
		firstExisting(...filesIn("/Library/Frameworks/Python.framework/Versions").map((v) => path.join(v, "Python"))),
		"/opt/homebrew/bin/brew",
	].filter((f, i, all): f is string => !!f && all.indexOf(f) === i && fs.existsSync(f) && fs.statSync(f).isFile());
	assert.ok(blocked.length >= 1, "this Mac has something under the denied trees to try");
	const gs = fs.existsSync("/usr/local/bin/gs") ? "/usr/local/bin/gs" : undefined;
	// A chosen TeX runs; the older one beside it doesn't.
	const kpse = (year: string) => path.join("/usr/local/texlive", year, "bin", "universal-darwin", "kpsewhich");
	const runs = texlive.length >= 2 && fs.existsSync(kpse(texlive.at(-1)!)) ? kpse(texlive.at(-1)!) : "";
	const refused = texlive.length >= 2 && fs.existsSync(kpse(texlive[0]!)) ? kpse(texlive[0]!) : "";
	const texbin = runs && fs.existsSync("/Library/TeX/texbin/kpsewhich") && fs.realpathSync("/Library/TeX/texbin/kpsewhich") === runs ? "/Library/TeX/texbin/kpsewhich" : "";
	const code = `
import subprocess
for f in ${JSON.stringify(allowed)}:
    try:
        open(f, "rb").read(1); print("readable", f)
    except Exception: print("REFUSED", f)
for f in ${JSON.stringify(blocked)}:
    try:
        open(f, "rb").read(1); print("ALLOWED", f)
    except Exception: print("blocked", f)
def run(label, program):
    if not program: return
    try:
        subprocess.run([program, "--version"], check=True, capture_output=True); print(label, "ran")
    except Exception: print(label, "blocked")
run("gs:", ${JSON.stringify(gs ?? "")})
run("chosen tex:", ${JSON.stringify(runs)})
run("other tex:", ${JSON.stringify(refused)})
run("texbin:", ${JSON.stringify(texbin)})
`;
	const r = await runSandboxed([python, "-c", code], { cwd: videoDir, writeDir: videoDir, timeoutMs: 60_000, allowRoots: chosen });
	assert.equal(r.code, 0, r.stderr.slice(-1500));
	assert.doesNotMatch(r.stdout, /ALLOWED|REFUSED/, r.stdout);
	assert.equal(r.stdout.match(/^blocked /gm)?.length, blocked.length, r.stdout);
	assert.equal(r.stdout.match(/^readable /gm)?.length ?? 0, allowed.length, r.stdout);
	if (gs) assert.match(r.stdout, /^gs: blocked$/m, r.stdout);
	if (runs) assert.match(r.stdout, /^chosen tex: ran$/m, r.stdout);
	if (refused) assert.match(r.stdout, /^other tex: blocked$/m, r.stdout);
	if (texbin) assert.match(r.stdout, /^texbin: ran$/m, r.stdout);
});

test("live: a full Manim render with MathTex and Text still works under the tighter profile", { skip: !live && "no sandbox-exec or runtime video env", timeout: 5 * 60_000 }, async () => {
	const videoDir = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-video-sbx-"));
	fs.writeFileSync(path.join(videoDir, "scene.py"), `from manim import *
class Probe(Scene):
    def construct(self):
        self.add(VGroup(MathTex(r"\\int_0^1 x^2\\,dx = \\tfrac{1}{3}"), Text("Hello, sandbox")).arrange(DOWN))
        self.wait(0.2)
`);
	const r = await runSandboxed([python, "-m", "manim", "render", "-ql", "--disable_caching", "scene.py", "Probe"], { cwd: videoDir, writeDir: videoDir, timeoutMs: 4 * 60_000 });
	assert.equal(r.code, 0, `denied: ${JSON.stringify(r.denied)} stderr: ${r.stderr.slice(-2000)}`);
	const mp4 = path.join(videoDir, "media", "videos", "scene", "480p15", "Probe.mp4");
	assert.ok(fs.statSync(mp4).size > 1000, mp4);
});

test("live: no install root reopens the sandbox: /, system temp, /etc and other users are refused before anything runs; the launchers stay blocked under an allowed parent", { skip: (!live || !runtimeSupported()) && "no sandbox-exec, runtime video env or Apple silicon" }, async () => {
	const videoDir = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-video-sbx-"));
	for (const bad of ["/", "/tmp", "/etc", os.tmpdir(), "/Users/Shared", "/USR/LOCAL", `/users/${path.basename(os.homedir())}`, "/USERS", "/OPT/HOMEBREW", "/PRIVATE/VAR/folders",
		path.join(os.homedir(), "Library", "Application Support"), path.join(os.homedir(), "Library", "Caches"), path.join(os.homedir(), ".cache", "uv")]) {
		assert.throws(() => runSandboxed([python, "-c", "print(1)"], { cwd: videoDir, writeDir: videoDir, timeoutMs: 30_000, allowRoots: [bad] }), /won't open/, bad);
	}
	assert.deepEqual(fs.readdirSync(videoDir), [], "no run folder left behind");
	const texlive = fs.existsSync("/usr/local/texlive") ? fs.readdirSync("/usr/local/texlive").filter((y) => /^\d{4}$/.test(y)).sort() : [];
	const kpse = texlive.length ? path.join("/usr/local/texlive", texlive.at(-1)!, "bin", "universal-darwin", "kpsewhich") : "";
	const venv = path.join(os.homedir(), "tools", ".venv");
	const venvCfg = fs.existsSync(path.join(venv, "pyvenv.cfg")) ? path.join(venv, "pyvenv.cfg") : "";
	const roots = ["/usr/bin", ...(kpse ? [path.join("/usr/local/texlive", texlive.at(-1)!)] : []), ...(venvCfg ? [venv] : [])];
	const code = `
import subprocess
def run(label, args):
    if not args[0]: return
    try:
        subprocess.run(args, check=True, capture_output=True); print(label, "ran")
    except Exception: print(label, "blocked")
run("osascript:", ["/usr/bin/osascript", "-e", "return 1"])
run("open:", ["/usr/bin/open", "-h"])
run("tex:", [${JSON.stringify(kpse)}, "--version"])
cfg = ${JSON.stringify(venvCfg)}
if cfg:
    try:
        open(cfg).read(); print("venv: readable")
    except Exception: print("venv: blocked")
`;
	const r = await runSandboxed([python, "-c", code], { cwd: videoDir, writeDir: videoDir, timeoutMs: 60_000, allowRoots: roots });
	assert.equal(r.code, 0, r.stderr.slice(-1500));
	assert.match(r.stdout, /^osascript: blocked$/m, r.stdout);
	assert.match(r.stdout, /^open: blocked$/m, r.stdout);
	if (kpse) assert.match(r.stdout, /^tex: ran$/m, r.stdout);
	if (venvCfg) assert.match(r.stdout, /^venv: readable$/m, r.stdout);
});
