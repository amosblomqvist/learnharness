import * as fs from "node:fs";
import * as path from "node:path";
import { toolPaths } from "../../own-tools.ts";
import type { Piece } from "../manifest.ts";
import { type HfModel, hfSnapshot, installSnapshot } from "./common.ts";

export function kokoroPiece(model: HfModel): Piece {
	return {
		id: "kokoro",
		label: "Voice model",
		version: model.revision,
		bytes: model.bytes,
		needs: ["video-env"],
		async install(ctx) {
			await installSnapshot(ctx, toolPaths(ctx.paths).videoPython, model);
		},
		async verify(p) {
			const snapshot = hfSnapshot(p, model);
			return ["config.json", "kokoro-v1_0.pth"].every((f) => fs.existsSync(path.join(snapshot, f)));
		},
	};
}
