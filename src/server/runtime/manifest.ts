import type { PieceId } from "../../core/runtime-status.ts";
export type { PieceId, PieceStatus } from "../../core/runtime-status.ts";
import type { RuntimePaths } from "./paths.ts";
import { PINS, TEX_PACKAGES } from "./pins.ts";
import { ffmpegPiece } from "./pieces/ffmpeg.ts";
import { kokoroPiece } from "./pieces/kokoro.ts";
import { pythonPiece } from "./pieces/python.ts";
import { texPiece } from "./pieces/tex.ts";
import { uvPiece } from "./pieces/uv.ts";
import { videoEnvPiece } from "./pieces/video-env.ts";
import { whisperEnvPiece, whisperModelPiece } from "./pieces/whisper.ts";
import { zonosEnvPiece, zonosModelPiece } from "./pieces/zonos.ts";

export type InstallCtx = {
	paths: RuntimePaths;
	// The piece builds here and moves its result into place as its last step.
	stage: string;
	signal: AbortSignal;
	download(url: string, sha256: string, bytes: number): Promise<string>;
	run(cmd: string, args: string[], o?: { cwd?: string }): Promise<void>;
	progress(doneBytes: number): void;
};

export type Piece = {
	id: PieceId;
	label: string;
	version: string;
	bytes: number;
	needs: PieceId[];
	install(ctx: InstallCtx): Promise<void>;
	verify(p: RuntimePaths): Promise<boolean>;
};

// Used as `Couldn't install {label}.`
export const REASON_LABELS: Record<PieceId, string> = {
	tex: "LaTeX",
	uv: "uv",
	python: "Python",
	"video-env": "Video tools",
	kokoro: "Voice model",
	ffmpeg: "ffmpeg",
	"whisper-env": "Dictation Python",
	"whisper-model": "Dictation model",
	"zonos-env": "Voice clone Python",
	"zonos-model": "Voice clone model",
};

export { PINS, TEX_PACKAGES } from "./pins.ts";

// TeX first, so practice PDFs work soonest.
export const PIECES: Piece[] = [
	texPiece(PINS.tex, TEX_PACKAGES),
	uvPiece(PINS.uv),
	pythonPiece(PINS.python),
	videoEnvPiece(PINS.videoEnv),
	kokoroPiece(PINS.kokoro),
	ffmpegPiece(PINS.ffmpeg),
	whisperEnvPiece(PINS.whisper),
	whisperModelPiece(PINS.whisper),
	zonosEnvPiece(PINS.zonos),
	zonosModelPiece(PINS.zonos.model),
];
