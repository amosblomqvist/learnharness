import * as fs from "node:fs";
import * as path from "node:path";
import type { Piece } from "../manifest.ts";
import { buildEnv, downloadSnapshot, type HfModel, hfSnapshot, managedPython, moveIntoPlace, output, PYTHON_DIR, shortDigest } from "./common.ts";

/** Dictation: the mlx-whisper env from python/whisper-requirements.lock and the
 *  Whisper model at a pinned commit. */

export type WhisperPin = { python: string; envBytes: number; model: HfModel };

const LOCK = path.join(PYTHON_DIR, "whisper-requirements.lock");

export function whisperPiece(pin: WhisperPin): Piece {
	return {
		id: "whisper",
		label: "Dictation",
		version: `${pin.python}+${shortDigest(fs.readFileSync(LOCK))}+${pin.model.revision.slice(0, 12)}`,
		bytes: pin.envBytes + pin.model.bytes,
		needs: ["python"],
		async install(ctx) {
			const env = path.join(ctx.stage, "whisper");
			await buildEnv(ctx, { python: managedPython(ctx.paths, pin.python), lock: LOCK, target: env });
			ctx.progress(pin.envBytes);
			await downloadSnapshot(ctx, path.join(env, "bin", "python"), pin.model, pin.envBytes);
			moveIntoPlace(env, ctx.paths.whisperEnv);
		},
		async verify(p) {
			const snapshot = hfSnapshot(p, pin.model);
			if (!["config.json", "weights.safetensors"].every((f) => fs.existsSync(path.join(snapshot, f)))) return false;
			return (await output(p.whisperPython, ["-I", "-c", "import mlx_whisper"], p)) !== null;
		},
	};
}
