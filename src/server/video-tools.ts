import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { runtimePaths } from "./runtime/paths.ts";
import { toolsRoot } from "./video-sandbox.ts";

/** Is the notes-to-video toolchain on this machine? Each missing piece
 *  comes with the skill's install line (its Environment Setup). */

export const videoToolsDeps = {
	root: toolsRoot,
	exists: (p: string) => fs.existsSync(p),
	run: (cmd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> =>
		new Promise((resolve) => {
			execFile(cmd, args, { timeout: 60_000 }, (error, stdout, stderr) => {
				const code = error ? (typeof (error as { code?: unknown }).code === "number" ? (error as { code: number }).code : 1) : 0;
				resolve({ code, stdout: String(stdout), stderr: String(stderr) });
			});
		}),
	/** A program's path: PATH first, then the usual macOS install folders. */
	which: (name: string): string | null => {
		const dirs = [...(process.env.PATH ?? "").split(path.delimiter), "/opt/homebrew/bin", "/usr/local/bin", "/Library/TeX/texbin", "/usr/bin"];
		for (const d of dirs) {
			if (!d) continue;
			const p = path.join(d, name);
			try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* next */ }
		}
		return null;
	},
};

export type VideoToolsStatus = { ready: boolean; missing: { what: string; install: string }[] };

/** The runtime's video env (Manim, Kokoro, ffmpeg helpers). */
export function videoPython(): string {
	return runtimePaths().videoPython;
}

export async function videoToolsStatus(): Promise<VideoToolsStatus> {
	const root = videoToolsDeps.root();
	const missing: { what: string; install: string }[] = [];
	const python = videoPython();
	if (!videoToolsDeps.exists(python)) {
		missing.push({ what: `A Python 3.12 environment at ${path.join(root, ".venv")}`, install: `uv venv --seed --python 3.12 ${path.join(root, ".venv")}` });
	} else {
		const r = await videoToolsDeps.run(python, ["-c", "import manim, kokoro, pydub, soundfile"]);
		if (r.code !== 0) missing.push({ what: "Python packages (manim, kokoro, pydub, soundfile)", install: `${python} -m pip install manim pydub "kokoro>=0.9.4" soundfile` });
		// Captions and the shorts' rewind need an ffmpeg with libass; Homebrew's has none (the skill's setup).
		const libass = await videoToolsDeps.run(python, ["-B", "-I", "-c", `import sys; sys.path.insert(0, ${JSON.stringify(root)}); from video_utils.captions import ffmpeg_with_libass; ffmpeg_with_libass()`]);
		if (libass.code !== 0) missing.push({ what: "An ffmpeg that can burn captions (libass)", install: `${python} -m pip install imageio-ffmpeg` });
	}
	if (!videoToolsDeps.exists(path.join(root, "video_utils", "manim_helpers.py"))) {
		missing.push({ what: `video_utils in ${root}`, install: `mkdir -p ${root} && cp -R ~/.claude/skills/notes-to-video/video_utils ${root}/` });
	}
	if (!videoToolsDeps.which("ffmpeg")) missing.push({ what: "ffmpeg", install: "brew install ffmpeg" });
	if (!videoToolsDeps.which("latex")) missing.push({ what: "LaTeX", install: "brew install --cask mactex-no-gui" });
	return { ready: missing.length === 0, missing };
}
