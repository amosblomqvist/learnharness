import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { defaultPracticeConfig, practiceTex, type PracticeProblem } from "../src/core/practice.ts";
import { runPieces } from "../src/server/runtime/engine.ts";
import { PIECES } from "../src/server/runtime/manifest.ts";
import { runtimeEnv, runtimePaths, runtimeSupported } from "../src/server/runtime/paths.ts";

/**
 * Downloads and installs every piece for real (several minutes, about 3 GB),
 * then uses them: a practice PDF, a Manim MathTex frame and burned-in captions.
 * Installs into the runtime folder the app uses (`LH_RUNTIME_DIR` or
 * `<repo>/runtime`), so later runs and the app reuse it.
 *
 *   LH_RUNTIME_LIVE=1 NODE_ENV=test LH_DATA_DIR=$(mktemp -d) npx tsx --test tests/runtime-live.test.ts
 */

const live = process.env.LH_RUNTIME_LIVE === "1" && runtimeSupported();
const paths = runtimePaths();

function run(cmd: string, args: string[], cwd: string): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile(cmd, args, { cwd, env: runtimeEnv(process.env, paths), maxBuffer: 64 * 1024 * 1024, timeout: 10 * 60_000 }, (error, stdout, stderr) => {
			if (error) reject(new Error(`${path.basename(cmd)} failed: ${stderr.slice(-2000)}`));
			else resolve(stdout);
		});
	});
}

test("live: a fresh runtime installs and renders", { skip: !live && "set LH_RUNTIME_LIVE=1 on an Apple silicon Mac", timeout: 2 * 60 * 60_000 }, async () => {
	let last = "";
	const statuses = await runPieces(PIECES, {
		paths,
		signal: new AbortController().signal,
		onStatus(s) {
			const line = s.map((x) => `${x.id}:${x.state}`).join(" ");
			if (line !== last) console.log(`[runtime] ${(last = line)}`);
		},
	});
	for (const s of statuses) assert.equal(s.state, "ready", `${s.id}: ${s.error ?? s.state}`);
	assert.deepEqual(fs.existsSync(paths.staging) ? fs.readdirSync(paths.staging) : [], [], "staging is emptied");

	const work = fs.mkdtempSync(path.join(os.tmpdir(), "lh-runtime-live-"));

	// Practice: the real preamble through the runtime's latexmk.
	const problem: PracticeProblem = {
		n: 1, type: "mc", title: "T", points: 1, statement: "Find $\\bm{x}$ when $x^2 = 4$.", answer: { choices: [0] },
		solution: ["Solve."], claims: [], choices: ["$2$", "$\\frac{1}{2}$"],
	};
	fs.writeFileSync(path.join(work, "set.tex"), practiceTex({ title: "Live check", kind: "quiz", config: defaultPracticeConfig("quiz"), problems: [problem] }));
	await run(path.join(paths.texBin, "latexmk"), ["-pdf", "-interaction=nonstopmode", "-halt-on-error", "set.tex"], work);
	assert.equal(fs.readFileSync(path.join(work, "set.pdf")).subarray(0, 4).toString(), "%PDF");

	// Manim: one MathTex frame, typeset by the runtime's latex + dvisvgm.
	fs.writeFileSync(path.join(work, "scene.py"), [
		"from manim import *",
		"class Formula(Scene):",
		"    def construct(self):",
		"        self.add(MathTex(r\"\\int_0^1 x^2\\,dx = \\frac{1}{3}\"))",
		"",
	].join("\n"));
	await run(paths.videoPython, ["-I", "-m", "manim", "render", "-s", "-ql", "--disable_caching", "--media_dir", "media", "scene.py", "Formula"], work);
	const frames = fs.readdirSync(path.join(work, "media", "images", "scene")).filter((f) => f.endsWith(".png"));
	assert.equal(frames.length, 1);

	// Captions: burn a one-line .ass into a 1 s clip.
	fs.writeFileSync(path.join(work, "line.ass"), [
		"[Script Info]", "ScriptType: v4.00+", "PlayResX: 320", "PlayResY: 240", "",
		"[V4+ Styles]",
		"Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BorderStyle, Outline, Alignment, MarginV",
		"Style: Default,CMU Serif,24,&H00FFFFFF,&H00000000,1,2,2,10", "",
		"[Events]",
		"Format: Layer, Start, End, Style, Text",
		"Dialogue: 0,0:00:00.00,0:00:01.00,Default,Hello there",
		"",
	].join("\n"));
	await run(paths.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=c=black:s=320x240:d=1", "-vf", "ass=line.ass", "-pix_fmt", "yuv420p", "clip.mp4"], work);
	const duration = Number((await run(paths.ffprobe, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", "clip.mp4"], work)).trim());
	assert.ok(Math.abs(duration - 1) < 0.1, `clip lasts ${duration} s`);

	fs.rmSync(work, { recursive: true, force: true });
});
