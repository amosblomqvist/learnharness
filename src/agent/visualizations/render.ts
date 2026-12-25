import { mkdtemp, writeFile, readFile, rm, lstat, readdir, realpath } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { ROOT } from "../../../config.ts";
import type { VisualOutput, VisualRenderer } from "../../core/selection-visuals.ts";
import { getHeadless } from "../subagents/headless.ts";
import { runVisualProcess } from "./process.ts";

const MAX_ASSET = 20 * 1024 * 1024;
export function visualPython(): string | undefined {
	const configured = process.env.LH_VISUAL_PYTHON;
	if (configured) { if (!path.isAbsolute(configured)) throw new Error("LH_VISUAL_PYTHON must be an absolute executable path"); return configured; }
	const local = path.join(ROOT, ".visual-python", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
	return existsSync(local) ? local : undefined;
}
export async function visualRenderers(signal?: AbortSignal): Promise<VisualRenderer[]> {
	const available: VisualRenderer[] = ["svg"];
	if (getHeadless().available()) available.push("html");
	const python = visualPython();
	if (!python) return available;
	const cwd = await mkdtemp(path.join(tmpdir(), "lh-visual-probe-"));
	try {
		const modules = JSON.parse(await runVisualProcess(python, ["-I", "-c", "import importlib.util,json; print(json.dumps([m for m in ['matplotlib','manim'] if importlib.util.find_spec(m)]))"], cwd, signal, 15_000));
		for (const name of ["matplotlib", "manim"] as const) if (modules.includes(name)) available.push(name);
	} finally { await rm(cwd, { recursive: true, force: true }); }
	return available;
}
async function asset(file: string, root: string): Promise<Buffer> {
	const stat = await lstat(file);
	if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_ASSET || stat.size === 0 || !(await realpath(file)).startsWith((await realpath(root)) + path.sep)) throw new Error("Renderer output must be a regular file inside its workspace, between 1 byte and 20 MiB");
	return readFile(file);
}
async function videos(dir: string): Promise<string[]> {
	const output: string[] = [];
	for (const item of await readdir(dir, { withFileTypes: true })) {
		if (item.isSymbolicLink() || item.name === "partial_movie_files") continue;
		const target = path.join(dir, item.name);
		if (item.isDirectory()) output.push(...await videos(target)); else if (item.name.endsWith(".mp4")) output.push(target);
	}
	return output;
}
export async function renderSelectionVisual(renderer: VisualRenderer, source: string, signal?: AbortSignal): Promise<{ output: VisualOutput; preview?: Buffer }> {
	if (!source.trim() || Buffer.byteLength(source) > 200_000) throw new Error("Visual source must contain 1–200,000 bytes");
	signal?.throwIfAborted();
	if (renderer === "svg") {
		const preview = await getHeadless().renderSvg(source);
		return { output: { renderer, format: "svg", source, content: source }, preview };
	}
	if (renderer === "html") {
		const tested = await getHeadless().runDemo(source);
		signal?.throwIfAborted();
		if (!tested.ok) throw new Error(`Widget validation failed: ${JSON.stringify(tested).slice(0, 6000)}`);
		return { output: { renderer, format: "html", source, content: source } };
	}
	const python = visualPython();
	if (!python) throw new Error("Python visuals are not configured. Run npm run visuals:setup or set LH_VISUAL_PYTHON.");
	const cwd = await mkdtemp(path.join(tmpdir(), "lh-selection-visual-"));
	try {
		await writeFile(path.join(cwd, "visual.py"), source);
		if (renderer === "matplotlib") {
			await runVisualProcess(python, ["-I", "visual.py"], cwd, signal);
			const png = await asset(path.join(cwd, "visual.png"), cwd);
			if (!png.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw new Error("Matplotlib must write a PNG named visual.png");
			return { output: { renderer, format: "png", source, content: png.toString("base64") }, preview: png };
		}
		await runVisualProcess(python, ["-I", "-m", "manim", "-ql", "--format", "mp4", "--media_dir", "media", "--disable_caching", "visual.py", "Visualization"], cwd, signal, 180_000);
		const outputs = await videos(path.join(cwd, "media"));
		if (outputs.length !== 1) throw new Error("Manim must produce exactly one Visualization scene");
		const mp4 = await asset(outputs[0]!, cwd);
		if (mp4.subarray(4, 8).toString() !== "ftyp") throw new Error("Manim output is not an MP4");
		await runVisualProcess(process.env.LH_VISUAL_FFMPEG ?? "ffmpeg", ["-y", "-sseof", "-0.1", "-i", outputs[0]!, "-frames:v", "1", "preview.png"], cwd, signal, 20_000);
		return { output: { renderer, format: "mp4", source, content: mp4.toString("base64") }, preview: await asset(path.join(cwd, "preview.png"), cwd) };
	} finally { await rm(cwd, { recursive: true, force: true }); }
}
