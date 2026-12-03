import * as fs from "node:fs";
import * as path from "node:path";
import { toolPaths } from "../../own-tools.ts";
import type { Piece } from "../manifest.ts";
import { buildEnv, type HfModel, hfSnapshot, installSnapshot, managedPython, moveIntoPlace, output, PYTHON_DIR, shortDigest } from "./common.ts";

export type WhisperPin = { python: string; envBytes: number; model: HfModel };

const LOCK = path.join(PYTHON_DIR, "whisper-requirements.lock");

export function whisperEnvPiece(pin: WhisperPin): Piece {
	const version = `${pin.python}+${shortDigest(fs.readFileSync(LOCK))}`;
	return {
		id: "whisper-env",
		label: "Dictation Python",
		version,
		bytes: pin.envBytes,
		needs: ["python"],
		async install(ctx) {
			const env = path.join(ctx.stage, "whisper");
			await buildEnv(ctx, { python: managedPython(ctx.paths, pin.python), lock: LOCK, target: env });
			ctx.progress(pin.envBytes);
			moveIntoPlace(env, ctx.paths.whisperEnv);
		},
		async verify(p) {
			return (await output(p.whisperPython, ["-I", "-c", "import mlx_whisper"], p)) !== null;
		},
	};
}

export function whisperModelPiece(pin: WhisperPin): Piece {
	return {
		id: "whisper-model",
		label: "Dictation model",
		version: pin.model.revision,
		bytes: pin.model.bytes,
		needs: ["whisper-env"],
		async install(ctx) {
			// mlx-whisper brings huggingface_hub.
			await installSnapshot(ctx, toolPaths(ctx.paths).dictationPython, pin.model);
		},
		async verify(p) {
			const snapshot = hfSnapshot(p, pin.model);
			return ["config.json", "weights.safetensors"].every((f) => fs.existsSync(path.join(snapshot, f)));
		},
	};
}
