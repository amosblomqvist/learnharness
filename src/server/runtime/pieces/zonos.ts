import * as fs from "node:fs";
import * as path from "node:path";
import type { Piece } from "../manifest.ts";
import { buildEnv, type Download, managedPython, moveIntoPlace, output, PYTHON_DIR, shortDigest } from "./common.ts";

/** Voice cloning, in two pieces: the ZONOS3-Mini env from python/zonos-requirements.lock (with
 *  ZONOS3-Mini's own packages from python/wheels; mlx-whisper times the words), and the three
 *  GGUFs embedding mode needs, downloaded at a pinned commit into runtime/zonos/. */

export type ZonosModelPin = { revision: string; files: readonly Download[] };
export type ZonosPin = { python: string; envBytes: number; model: ZonosModelPin };

const LOCK = path.join(PYTHON_DIR, "zonos-requirements.lock");
const WHEELS = path.join(PYTHON_DIR, "wheels");

export function zonosEnvPiece(pin: ZonosPin): Piece {
	return {
		id: "zonos-env",
		label: "Voice clone Python",
		// A new lock (or new wheels, whose hashes it holds) is a new env.
		version: `${pin.python}+${shortDigest(fs.readFileSync(LOCK))}`,
		bytes: pin.envBytes,
		needs: ["python"],
		async install(ctx) {
			const target = path.join(ctx.stage, "zonos");
			await buildEnv(ctx, { python: managedPython(ctx.paths, pin.python), lock: LOCK, target, findLinks: WHEELS });
			ctx.progress(pin.envBytes);
			moveIntoPlace(target, ctx.paths.zonosEnv);
		},
		async verify(p) {
			// What narration uses: the MLX engine and scheduler, the speaker plan, and Whisper for word times.
			return (await output(p.zonosPython, ["-I", "-c", "import zonos3_mlx.engine, zonos3_mlx.scheduler, zonos3.tts.plan, mlx_whisper"], p)) !== null;
		},
	};
}

const fileName = (d: Download) => path.basename(new URL(d.url).pathname);

export function zonosModelPiece(pin: ZonosModelPin): Piece {
	return {
		id: "zonos-model",
		label: "Voice clone model",
		version: pin.revision,
		bytes: pin.files.reduce((n, f) => n + f.bytes, 0),
		needs: [],
		async install(ctx) {
			const out = path.join(ctx.stage, "zonos");
			fs.mkdirSync(out, { recursive: true });
			for (const d of pin.files) fs.renameSync(await ctx.download(d.url, d.sha256, d.bytes), path.join(out, fileName(d)));
			moveIntoPlace(out, ctx.paths.zonosModel);
		},
		async verify(p) {
			return pin.files.every((d) => fs.statSync(path.join(p.zonosModel, fileName(d)), { throwIfNoEntry: false })?.isFile());
		},
	};
}
