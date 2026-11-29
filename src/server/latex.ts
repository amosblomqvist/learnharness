import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

/** Typesetting practice sets with the learner's own TeX installation
 *  (MacTeX / TeX Live). latexmk drives pdflatex. */

export const latexDeps = {
	/** latexmk's path, or null when TeX is not installed. */
	findLatexmk: (): string | null => {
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
	const latexmk = latexDeps.findLatexmk();
	if (!latexmk) return { ok: false, error: "LaTeX isn't installed. Install MacTeX (or TeX Live) to typeset quizzes and exams.", log: "" };
	const texbin = path.dirname(latexmk);
	const pdf = path.join(dir, `${base}.pdf`);
	fs.rmSync(pdf, { force: true }); // never mistake an old PDF for this run's
	await new Promise<void>((resolve) => {
		execFile(/* turbopackIgnore: true */ latexmk, ["-pdf", "-interaction=nonstopmode", "-halt-on-error", `${base}.tex`], {
			cwd: dir,
			timeout: latexDeps.timeoutMs,
			env: { ...process.env, PATH: `${texbin}${path.delimiter}${process.env.PATH ?? ""}` },
			maxBuffer: 8 * 1024 * 1024,
		}, () => resolve());
	});
	let log = "";
	try { log = fs.readFileSync(path.join(dir, `${base}.log`), "utf8"); } catch { /* no log */ }
	const errors = latexErrors(log);
	if (!errors && fs.existsSync(pdf)) return { ok: true, pdf };
	return { ok: false, error: errors || "LaTeX stopped without a PDF.", log };
}
