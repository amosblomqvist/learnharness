import * as fs from "node:fs";
import * as path from "node:path";
import type { Piece } from "../manifest.ts";
import { type Download, moveIntoPlace, output } from "./common.ts";

/** ffmpeg and ffprobe: static arm64 builds with libass, for captions, the rewind and joins. */

export type FfmpegPin = { version: string; ffmpeg: Download; ffprobe: Download };

export function ffmpegPiece(pin: FfmpegPin): Piece {
	return {
		id: "ffmpeg",
		label: "ffmpeg",
		version: pin.version,
		bytes: pin.ffmpeg.bytes + pin.ffprobe.bytes,
		needs: [],
		async install(ctx) {
			const out = path.join(ctx.stage, "out");
			for (const d of [pin.ffmpeg, pin.ffprobe]) {
				const zip = await ctx.download(d.url, d.sha256, d.bytes);
				await ctx.run("/usr/bin/unzip", ["-o", "-q", zip, "-d", out]);
				fs.rmSync(zip);
			}
			moveIntoPlace(path.join(out, "ffprobe"), ctx.paths.ffprobe);
			moveIntoPlace(path.join(out, "ffmpeg"), ctx.paths.ffmpeg);
		},
		async verify(p) {
			const filters = await output(p.ffmpeg, ["-hide_banner", "-filters"], p);
			const probe = await output(p.ffprobe, ["-version"], p);
			return !!filters && /^\s*\S+\s+ass\s/m.test(filters) && /^\s*\S+\s+subtitles\s/m.test(filters) && probe !== null;
		},
	};
}
