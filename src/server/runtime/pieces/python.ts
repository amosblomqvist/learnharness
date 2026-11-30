import * as fs from "node:fs";
import * as path from "node:path";
import type { Piece } from "../manifest.ts";
import { moveIntoPlace, output } from "./common.ts";

/** Python: a uv-managed CPython (uv checks the download against its own pins). */

export type PythonPin = { version: string; bytes: number };

export function pythonPiece(pin: PythonPin): Piece {
	return {
		id: "python",
		label: "Python",
		version: pin.version,
		bytes: pin.bytes,
		needs: ["uv"],
		async install(ctx) {
			const dir = path.join(ctx.stage, "python");
			// --no-bin: no python3.12 links in ~/.local/bin.
			await ctx.run(ctx.paths.uv, ["python", "install", pin.version, "--install-dir", dir, "--no-bin", "--no-config", "--quiet"]);
			relativeLinks(dir);
			ctx.progress(pin.bytes);
			moveIntoPlace(dir, ctx.paths.pythonInstalls);
		},
		async verify(p) {
			const found = await output(p.uv, ["python", "find", pin.version, "--managed-python", "--no-python-downloads", "--no-config"], p);
			return !!found && found.trim().startsWith(p.pythonInstalls + path.sep);
		},
	};
}

/** uv links `cpython-3.12-…` to the patch release by absolute path; make every
 *  link inside `dir` relative so the folder still works after it moves. */
function relativeLinks(dir: string, root = dir): void {
	for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, e.name);
		if (e.isSymbolicLink()) {
			const target = fs.readlinkSync(p);
			if (path.isAbsolute(target) && target.startsWith(root + path.sep)) {
				fs.rmSync(p);
				fs.symlinkSync(path.relative(dir, target), p);
			}
		} else if (e.isDirectory()) {
			relativeLinks(p, root);
		}
	}
}
