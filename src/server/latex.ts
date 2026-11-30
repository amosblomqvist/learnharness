import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { runtimeSupported } from "./runtime/paths.ts";
import { toolEnv, toolPaths } from "./own-tools.ts";
import { runtimeStatus } from "./runtime/setup.ts";
import { withoutSecrets } from "./video-sandbox.ts";

/** Typesetting practice sets: with the LaTeX the learner chose in Settings → Tools; else on
 *  Apple silicon with the runtime's TeX, elsewhere with the TeX installation on PATH
 *  (MacTeX / TeX Live). latexmk drives pdflatex. */

export const latexDeps = {
	supported: (): boolean => runtimeSupported(),
	/** The runtime's TeX: ready, or how far its setup is. */
	setup: (): { ready: boolean; percent: number } => {
		const s = runtimeStatus();
		return { ready: s.ready.practice, percent: s.percent.practice };
	},
	/** latexmk's path, or null when TeX is not installed. */
	findLatexmk: (): string | null => {
		const tools = toolPaths();
		if (tools.own.latex || latexDeps.supported()) {
			const latexmk = path.join(tools.latexBin, "latexmk");
			return fs.existsSync(latexmk) ? latexmk : null;
		}
		const dirs = [...(process.env.PATH ?? "").split(path.delimiter), "/Library/TeX/texbin", "/usr/local/bin", "/opt/homebrew/bin", "/usr/bin"];
		for (const dir of dirs) {
			if (!dir) continue;
			const candidate = path.join(dir, "latexmk");
			try { fs.accessSync(candidate, fs.constants.X_OK); return candidate; } catch { /* next */ }
		}
		return null;
	},
	timeoutMs: 60_000,
};

export type CompileResult = { ok: true; pdf: string } | { ok: false; error: string; log: string };

/** The first few "!" error lines of a LaTeX log, with the line numbers after them. */
export function latexErrors(log: string): string {
	const lines = log.split("\n");
	const out: string[] = [];
	for (let i = 0; i < lines.length && out.length < 12; i++) {
		if (!lines[i]!.startsWith("!")) continue;
		out.push(lines[i]!);
		for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) if (/^l\.\d+/.test(lines[j]!)) out.push(lines[j]!);
	}
	return out.join("\n");
}

/** Compile `<dir>/<base>.tex` to `<dir>/<base>.pdf`. */
export async function compileTex(dir: string, base = "set"): Promise<CompileResult> {
	const supported = latexDeps.supported();
	// Apple silicon: the runtime's TeX or the one chosen in Settings → Tools, never another; a missing latexmk means it isn't set up yet.
	const tex = supported ? latexDeps.setup() : null;
	const latexmk = tex && !tex.ready ? null : latexDeps.findLatexmk();
	if (!latexmk) {
		return tex
			? { ok: false, error: `LaTeX is still being set up (${Math.min(99, tex.percent)}%). Try again in a minute.`, log: "" }
			: { ok: false, error: "LaTeX isn't installed. Install MacTeX (or TeX Live) to typeset quizzes and exams.", log: "" };
	}
	const texbin = path.dirname(latexmk);
	const pdf = path.join(dir, `${base}.pdf`);
	fs.rmSync(pdf, { force: true }); // never mistake an old PDF for this run's
	await new Promise<void>((resolve) => {
		execFile(/* turbopackIgnore: true */ latexmk, ["-pdf", "-interaction=nonstopmode", "-halt-on-error", `${base}.tex`], {
			cwd: dir,
			timeout: latexDeps.timeoutMs,
			env: supported ? toolEnv(withoutSecrets(process.env) as NodeJS.ProcessEnv) : { ...process.env, PATH: `${texbin}${path.delimiter}${process.env.PATH ?? ""}` },
			maxBuffer: 8 * 1024 * 1024,
		}, () => resolve());
	});
	let log = "";
	try { log = fs.readFileSync(path.join(dir, `${base}.log`), "utf8"); } catch { /* no log */ }
	const errors = latexErrors(log);
	if (!errors && fs.existsSync(pdf)) return { ok: true, pdf };
	return { ok: false, error: errors || "LaTeX stopped without a PDF.", log };
}
