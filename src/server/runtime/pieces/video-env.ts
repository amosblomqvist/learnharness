import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Piece } from "../manifest.ts";
import { buildEnv, managedPython, moveIntoPlace, output, PYTHON_DIR, shortDigest } from "./common.ts";

/** The video env: manim, Kokoro, misaki and the rest, from python/video-requirements.lock
 *  (with the wheels in python/wheels that PyPI lacks). */

export type VideoEnvPin = { python: string; bytes: number };

const LOCK = path.join(PYTHON_DIR, "video-requirements.lock");
const WHEELS = path.join(PYTHON_DIR, "wheels");

/** torch's wheels (and ours) need macOS 14; say so instead of a resolver error. `release` is Darwin's. */
export function assertMacos14(release = os.release()): void {
	if (!(Number.parseInt(release, 10) >= 23)) throw new Error("Videos need macOS 14 or later.");
}

export function videoEnvPiece(pin: VideoEnvPin): Piece {
	return {
		id: "video-env",
		label: "Video tools",
		// A new lock (or new wheels, whose hashes it holds) is a new env.
		version: `${pin.python}+${shortDigest(fs.readFileSync(LOCK))}`,
		bytes: pin.bytes,
		needs: ["python"],
		async install(ctx) {
			assertMacos14();
			const target = path.join(ctx.stage, "video");
			await buildEnv(ctx, { python: managedPython(ctx.paths, pin.python), lock: LOCK, target, findLinks: WHEELS });
			ctx.progress(pin.bytes);
			moveIntoPlace(target, ctx.paths.videoEnv);
		},
		async verify(p) {
			return (await output(p.videoPython, ["-I", "-c", "import manim, kokoro, pydub, soundfile, fitz, pptx, spacy"], p)) !== null;
		},
	};
}
