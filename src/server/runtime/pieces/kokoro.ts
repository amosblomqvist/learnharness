import * as fs from "node:fs";
import * as path from "node:path";
import type { Piece } from "../manifest.ts";
import { downloadSnapshot, type HfModel, hfSnapshot } from "./common.ts";

/** Kokoro-82M, the narration voice, at a pinned commit in the runtime's
 *  Hugging Face cache (misaki's spaCy model comes with the video env). */

export function kokoroPiece(model: HfModel): Piece {
	return {
		id: "kokoro",
		label: "Voice model",
		version: model.revision,
		bytes: model.bytes,
		needs: ["video-env"],
		async install(ctx) {
			await downloadSnapshot(ctx, ctx.paths.videoPython, model);
		},
		async verify(p) {
			const snapshot = hfSnapshot(p, model);
			return ["config.json", "kokoro-v1_0.pth"].every((f) => fs.existsSync(path.join(snapshot, f)));
		},
	};
}
