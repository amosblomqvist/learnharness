import type { RuntimePaths } from "./paths.ts";

/** What the runtime folder holds: each piece is one tool, pinned and verified. */

export type PieceId = "tex" | "uv" | "python" | "video-env" | "kokoro" | "ffmpeg" | "whisper";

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
};
