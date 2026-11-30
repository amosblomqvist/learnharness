import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ROOT } from "../config.ts";

// Every lookup reads LH_RUNTIME_DIR when it runs: an empty runtime, nothing installed.
const runtime = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-lookups-"));
process.env.LH_RUNTIME_DIR = runtime;

const { runtimeSupported } = await import("../src/server/runtime/paths.ts");
const { sandboxReadable, scrubbedEnv, toolsRoot } = await import("../src/server/video-sandbox.ts");
const { videoPython } = await import("../src/server/video-tools.ts");
const { serverEnv } = await import("../src/server/video-media.ts");
const { compileTex } = await import("../src/server/latex.ts");
const { whisperState } = await import("../src/server/whisper.ts");

const inside = (p: string, dir: string) => p === dir || p.startsWith(dir + path.sep);

test("the video Python is the runtime's", () => {
	assert.ok(inside(videoPython(), runtime), videoPython());
});

test("video_utils comes from the repo's python/ folder", () => {
	assert.equal(toolsRoot(), path.join(ROOT, "python"));
});

test("the sandbox reads only the runtime pieces rendering needs", () => {
	const r = sandboxReadable();
	const home = os.homedir();
	for (const banned of ["/opt/homebrew", "/usr/local", path.join(home, "tools"), path.join(home, ".cache"), path.join(runtime, "hf")]) {
		assert.equal(r.some((p) => inside(p, banned)), false, `${banned}: ${JSON.stringify(r)}`);
	}
	assert.equal(r.some((p) => p.includes(path.join("envs", "whisper"))), false);
	assert.equal(r.some((p) => p === runtime || inside(runtime, p)), false, "never the whole runtime");
});

test("sandboxed runs find the runtime's tools and keep TeX's caches in their temp folder", () => {
	const env = scrubbedEnv({ PATH: "/usr/bin:/bin" }, "/tmp/run");
	assert.ok(env.PATH!.startsWith(`${path.join(runtime, "bin")}${path.delimiter}${path.join(runtime, "tex", "bin", "universal-darwin")}${path.delimiter}`), env.PATH);
	for (const k of ["XDG_CACHE_HOME", "TEXMFVAR", "TEXMFCONFIG"]) assert.equal(env[k], "/tmp/run", k);
});

test("the app's own processes use the runtime, offline, without secrets", () => {
	const saved = process.env.ANTHROPIC_API_KEY;
	process.env.ANTHROPIC_API_KEY = "secret";
	try {
		const env = serverEnv();
		assert.equal(env.ANTHROPIC_API_KEY, undefined);
		assert.equal(env.HF_HUB_OFFLINE, "1");
		assert.equal(env.HF_HOME, path.join(runtime, "hf"));
		assert.equal(env.XDG_CACHE_HOME, path.join(runtime, "cache"));
		assert.ok(env.PATH!.startsWith(path.join(runtime, "bin") + path.delimiter));
	} finally {
		if (saved === undefined) delete process.env.ANTHROPIC_API_KEY;
		else process.env.ANTHROPIC_API_KEY = saved;
	}
});

test("practice: while TeX is being set up, compiling says so", { skip: !runtimeSupported() && "not Apple silicon" }, async () => {
	const r = await compileTex(fs.mkdtempSync(path.join(os.tmpdir(), "jlt-tex-")));
	assert.equal(r.ok, false);
	assert.match((r as { error: string }).error, /^LaTeX is still being set up \(\d+%\)\. Try again in a minute\.$/);
});

test("dictation: while Whisper is being set up, its state says so", { skip: !runtimeSupported() && "not Apple silicon" }, () => {
	const s = whisperState();
	assert.equal(s.state, "setting-up");
	assert.equal(typeof (s as { percent: number }).percent, "number");
});

test("no source file looks for ~/tools, LH_VIDEO_TOOLS or LH_UV_PATH", () => {
	let out = "";
	try {
		out = execFileSync("git", ["grep", "-n", "LH_VIDEO_TOOLS\\|LH_UV_PATH\\|~/tools", "--", "src"], { cwd: ROOT, encoding: "utf8" });
	} catch (e) {
		if ((e as { status?: number }).status !== 1) throw e; // 1: nothing found
	}
	assert.equal(out, "");
});
