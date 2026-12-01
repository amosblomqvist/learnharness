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

/** What the runtime folder holds: each piece is one tool, pinned and verified. */

export type PieceId = "tex" | "uv" | "python" | "video-env" | "kokoro" | "ffmpeg" | "whisper-env" | "whisper-model" | "zonos-env" | "zonos-model";

/** What a piece's `install` gets from the engine. */
export type InstallCtx = {
	paths: RuntimePaths;
	/** `staging/<id>`: the piece builds here and moves its result into place as its last step. */
	stage: string;
	signal: AbortSignal;
	/** Downloads into `stage` (resuming a partial file), checks the SHA-256 and returns the file.
	 *  `bytes` is the expected size, for progress. */
	download(url: string, sha256: string, bytes: number): Promise<string>;
	/** Runs a program with the runtime's environment; throws with stderr's last line. */
	run(cmd: string, args: string[], o?: { cwd?: string }): Promise<void>;
	progress(doneBytes: number): void;
};

export type Piece = {
	id: PieceId;
	label: string;
	version: string;
	/** Expected size on the wire, for progress. */
	bytes: number;
	needs: PieceId[];
	/** Whether `state.json` holds an older piece's entry that this piece's install still is
	 *  (the whisper piece became whisper-env and whisper-model); verify still has to pass. */
	legacy?(state: Record<string, unknown>): boolean;
	install(ctx: InstallCtx): Promise<void>;
	verify(p: RuntimePaths): Promise<boolean>;
};

export type PieceStatus = {
	id: PieceId;
	label: string;
	state: "missing" | "waiting" | "installing" | "ready" | "failed" | "skipped";
	doneBytes: number;
	totalBytes: number;
	error?: string;
	/** Why it failed, in the words the UI shows under `Setup failed · Retry`. */
	reason?: string;
	/** The user's own copy stands in for this piece: never installed, never counted. */
	own?: true;
};

/** How a failure reason names each piece: `Couldn't install {label}.` */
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

/** `state.json` as the pieces read it: a piece with no entry of its own whose older
 *  piece's entry it still is counts as installed at its version (no 1.6 GB download again). */
export function withLegacyState(state: Record<string, unknown>, pieces: Piece[]): Record<string, unknown> {
	const out = { ...state };
	for (const p of pieces) if (out[p.id] === undefined && p.legacy?.(state)) out[p.id] = p.version;
	return out;
}

export { PINS, TEX_PACKAGES } from "./pins.ts";

/** The download order is fixed: TeX first, so practice PDFs work soonest. */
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
