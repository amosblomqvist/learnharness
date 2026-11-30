import type { RuntimePaths } from "./paths.ts";
import { ffmpegPiece } from "./pieces/ffmpeg.ts";
import { kokoroPiece } from "./pieces/kokoro.ts";
import { pythonPiece } from "./pieces/python.ts";
import { texPiece } from "./pieces/tex.ts";
import { uvPiece } from "./pieces/uv.ts";
import { videoEnvPiece } from "./pieces/video-env.ts";
import { whisperEnvPiece, whisperModelPiece } from "./pieces/whisper.ts";

/** What the runtime folder holds: each piece is one tool, pinned and verified. */

export type PieceId = "tex" | "uv" | "python" | "video-env" | "kokoro" | "ffmpeg" | "whisper-env" | "whisper-model";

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
};

/** `state.json` as the pieces read it: a piece with no entry of its own whose older
 *  piece's entry it still is counts as installed at its version (no 1.6 GB download again). */
export function withLegacyState(state: Record<string, unknown>, pieces: Piece[]): Record<string, unknown> {
	const out = { ...state };
	for (const p of pieces) if (out[p.id] === undefined && p.legacy?.(state)) out[p.id] = p.version;
	return out;
}

/** Every download, pinned. Re-pin by changing a version here together with its
 *  URL, SHA-256 and size (TinyTeX and uv publish SHA-256 digests with each
 *  release; ffmpeg's builder publishes a .sha256 next to each zip). */
export const PINS = {
	tex: {
		version: "2026.11",
		year: 2026,
		url: "https://github.com/rstudio/tinytex-releases/releases/download/v2026.11/TinyTeX-1-darwin-v2026.11.tar.xz",
		sha256: "9416a257c4caea2f82351fa2f89252b8bd75dceeb0ce6e442d25530b1922a02d",
		bytes: 67_211_812,
		packageBytes: 110_000_000,
	},
	uv: {
		version: "0.13.8",
		url: "https://github.com/astral-sh/uv/releases/download/0.13.8/uv-aarch64-apple-darwin.tar.gz",
		sha256: "6b71028a6b904f2ae3340ef52e595512de807d06c0a20eaef2f692581b246558",
		bytes: 14_375_545,
	},
	python: { version: "3.12.12", bytes: 17_000_000 },
	videoEnv: { python: "3.12.12", bytes: 400_000_000 },
	kokoro: { repo: "hexgrad/Kokoro-82M", revision: "f3ff3571791e39611d31c381e3a41a3af07b4987", bytes: 363_323_757 },
	// Martin Riedl's static macOS arm64 release builds (libass, fontconfig, x264).
	ffmpeg: {
		version: "9.1",
		ffmpeg: {
			url: "https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1/ffmpeg.zip",
			sha256: "1f66e9a690a7f1c9e60b012379f8869c11818d1797f45b21dbb2f2564ba61ae1",
			bytes: 28_623_086,
		},
		ffprobe: {
			url: "https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1/ffprobe.zip",
			sha256: "6ef2df5f575042923a28537ab37adf936f28bf3e7b85de23a1447ed447ec1dbd",
			bytes: 28_541_295,
		},
	},
	whisper: {
		python: "3.12.12",
		envBytes: 250_000_000,
		model: { repo: "mlx-community/whisper-large-v3-turbo", revision: "a4aaeec0636e6fef84abdcbe3544cb2bf7e9f6fb", bytes: 1_613_979_758 },
	},
} as const;

/** tlmgr packages beyond TinyTeX's own: practice's preamble (fontenc and
 *  inputenc are LaTeX's base), Manim's TeX templates and the caption font. */
export const TEX_PACKAGES: string[] = [
	// practice
	"latexmk", "geometry", "amsmath", "amscls", "amsfonts", "mathtools", "tools", "lm", "enumitem", "cm-super",
	// Manim
	"standalone", "preview", "dvisvgm", "doublestroke", "relsize", "everysel", "setspace", "rsfs", "ragged2e",
	"fundus-calligra", "microtype", "wasysym", "wasy", "physics", "xcolor", "babel-english", "jknapltx",
	"mathastext", "cbfonts-fd",
	// captions
	"cm-unicode",
];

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
];
