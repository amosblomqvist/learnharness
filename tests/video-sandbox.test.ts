import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { runSandboxed, sandboxProfile, sandboxReadable, scrubbedEnv, toolsRoot } from "../src/server/video-sandbox.ts";
import { sceneHeader } from "../src/agent/video/coder.ts";
import { videoPython, videoToolsDeps, videoToolsStatus } from "../src/server/video-tools.ts";
import { runtimePaths } from "../src/server/runtime/paths.ts";
import { ROOT } from "../config.ts";

const original = { ...videoToolsDeps };
afterEach(() => { Object.assign(videoToolsDeps, original); });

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

test("Apple silicon: the profile refuses MacTeX and Homebrew, even under the /usr it reads", () => {
	const p = sandboxProfile({ writable: ["/tmp/v1"], readable: [], deny: ["/usr/local/texlive", "/Library/TeX", "/opt/homebrew"] });
	const lines = p.split("\n");
	assert.doesNotMatch(p, /\(allow file-read\*[^\n]*\(subpath "\/Library\/TeX"\)/);
	assert.doesNotMatch(p, /\(allow file-read\*[^\n]*\(subpath "\/usr\/local\/texlive"\)/);
	assert.equal(lines.at(-1), '(deny file-read* (subpath "/usr/local/texlive") (subpath "/Library/TeX") (subpath "/opt/homebrew"))', "last, so it wins over the allows");
	// Elsewhere (no deny list): today's profile.
	assert.match(sandboxProfile({ writable: ["/tmp/v1"], readable: [] }), /\(allow file-read\*[^\n]*\(subpath "\/Library\/TeX"\)/);
});

test("the tools check names what's missing with its install line", async () => {
	Object.assign(videoToolsDeps, {
		root: () => "/fake/tools",
		exists: (p: string) => p === videoPython() || p.endsWith("video_utils/manim_helpers.py"),
		run: async () => ({ code: 0, stdout: "", stderr: "" }),
		which: (name: string) => (name === "latex" ? "/Library/TeX/texbin/latex" : null),
	});
	const status = await videoToolsStatus();
	assert.equal(status.ready, false);
	assert.deepEqual(status.missing, [{ what: "ffmpeg", install: "brew install ffmpeg" }]);
	Object.assign(videoToolsDeps, { run: async (_cmd: string, args: string[]) => (args.join(" ").includes("ffmpeg_with_libass") ? { code: 1, stdout: "", stderr: "RuntimeError: No ffmpeg with libass found" } : { code: 0, stdout: "", stderr: "" }), which: () => "/x" });
	const noLibass = await videoToolsStatus();
	assert.deepEqual(noLibass.missing.map((m) => m.what), ["An ffmpeg that can burn captions (libass)"]);
	assert.match(noLibass.missing[0]!.install, /pip install imageio-ffmpeg/);
	Object.assign(videoToolsDeps, { run: async () => ({ code: 1, stdout: "", stderr: "ModuleNotFoundError: No module named 'kokoro'" }), which: () => "/x" });
	const noKokoro = await videoToolsStatus();
	assert.deepEqual(noKokoro.missing.map((m) => m.what).slice(0, 1), ["Python packages (manim, kokoro, pydub, soundfile)"]);
	assert.match(noKokoro.missing[0]!.install, /pip install manim pydub "kokoro>=0\.9\.4" soundfile/);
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
	const r = sandboxReadable(p);
	assert.deepEqual(r, ["/r/python", "/r/envs/video", path.join(ROOT, "python", "video_utils"), "/r/tex", "/r/bin", path.join(os.homedir(), "Library", "Fonts")]);
	assert.equal(r.some((x) => x.includes(".cache/huggingface")), false);
	assert.equal(r.some((x) => x === "/" || x === os.homedir()), false);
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
