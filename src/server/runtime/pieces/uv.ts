import * as fs from "node:fs";
import * as path from "node:path";
import type { Piece } from "../manifest.ts";
import { type Download, moveIntoPlace, output } from "./common.ts";

/** uv: the standalone binary that installs Python and builds the envs. */

export type UvPin = Download & { version: string };

export function uvPiece(pin: UvPin): Piece {
	return {
		id: "uv",
		label: "uv",
		version: pin.version,
		bytes: pin.bytes,
		needs: [],
		async install(ctx) {
			const tarball = await ctx.download(pin.url, pin.sha256, pin.bytes);
			await ctx.run("/usr/bin/tar", ["-xzf", tarball, "-C", ctx.stage]);
			fs.rmSync(tarball);
			moveIntoPlace(path.join(ctx.stage, "uv-aarch64-apple-darwin", "uv"), ctx.paths.uv);
		},
		async verify(p) {
			const out = await output(p.uv, ["--version"], p);
			return /^uv (\S+)/.exec(out ?? "")?.[1] === pin.version;
		},
	};
}
