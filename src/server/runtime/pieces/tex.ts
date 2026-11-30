import * as fs from "node:fs";
import * as path from "node:path";
import type { Piece } from "../manifest.ts";
import { type Download, moveIntoPlace, output, shortDigest } from "./common.ts";

/** TeX: a pinned TinyTeX release, extracted by hand (its install script would
 *  write to ~/Library), plus the packages practice, Manim and the captions use,
 *  installed by its own tlmgr from CTAN. */

export type TexPin = Download & {
	/** The TinyTeX release, e.g. "2026.11". */
	version: string;
	/** The TeX Live year that release is built on. */
	year: number;
	/** Expected bytes of the packages tlmgr downloads, for progress. */
	packageBytes: number;
};

const CTAN = "https://mirror.ctan.org/systems/texlive/tlnet";
const HISTORIC = "https://ftp.math.utah.edu/pub/tex/historic/systems/texlive";

/** tlmgr refuses a repository from another TeX Live year, so once CTAN has
 *  moved on, the pinned year's frozen archive serves the packages. `tlpdbHead`
 *  is the start of CTAN's `tlpkg/texlive.tlpdb`. */
export function texRepository(tlpdbHead: string, year: number): string {
	const release = /^depend release\/(\d{4})$/m.exec(tlpdbHead)?.[1];
	if (!release) throw new Error("Could not read the TeX Live release on CTAN");
	return Number(release) === year ? CTAN : `${HISTORIC}/${year}/tlnet-final`;
}

/** The first few KB of CTAN's package database, enough to name its release. */
async function ctanHead(signal: AbortSignal): Promise<string> {
	const res = await fetch(`${CTAN}/tlpkg/texlive.tlpdb`, { headers: { Range: "bytes=0-4095" }, signal });
	if (!res.ok || !res.body) throw new Error(`CTAN answered HTTP ${res.status}`);
	const reader = res.body.getReader();
	const decoder = new TextDecoder();
	let text = "";
	while (text.length < 4096) {
		const { done, value } = await reader.read();
		if (done) break;
		text += decoder.decode(value, { stream: true });
	}
	await reader.cancel();
	return text;
}

export function texPiece(pin: TexPin, packages: string[]): Piece {
	return {
		id: "tex",
		label: "LaTeX",
		// A new package list is a new TeX install.
		version: `${pin.version}+${shortDigest(packages.join(" "))}`,
		bytes: pin.bytes + pin.packageBytes,
		needs: [],
		async install(ctx) {
			const tarball = await ctx.download(pin.url, pin.sha256, pin.bytes);
			await ctx.run("/usr/bin/tar", ["-xJf", tarball, "-C", ctx.stage]);
			fs.rmSync(tarball);
			const tree = path.join(ctx.stage, "TinyTeX");
			const tlmgr = path.join(tree, "bin", "universal-darwin", "tlmgr");
			const repository = texRepository(await ctanHead(ctx.signal), pin.year);
			await ctx.run(tlmgr, ["option", "repository", repository]);
			await ctx.run(tlmgr, ["update", "--self"]);
			await ctx.run(tlmgr, ["install", ...packages]);
			ctx.progress(pin.bytes + pin.packageBytes);
			moveIntoPlace(tree, ctx.paths.texRoot);
		},
		async verify(p) {
			const latexmk = await output(path.join(p.texBin, "latexmk"), ["-v"], p);
			const font = await output(path.join(p.texBin, "kpsewhich"), ["cmunorm.otf"], p);
			return latexmk !== null && !!font?.trim() && font.trim().startsWith(p.texRoot + path.sep);
		},
	};
}
