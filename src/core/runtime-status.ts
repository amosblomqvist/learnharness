/** What the runtime setup reports to the UI (src/server/runtime owns the behavior; the shell reads these types
 *  through the core barrel, never from the server layer). */

export type PieceId = "tex" | "uv" | "python" | "video-env" | "kokoro" | "ffmpeg" | "whisper-env" | "whisper-model" | "zonos-env" | "zonos-model";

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

export type Feature = "practice" | "videos" | "dictation" | "voice";

export type FeatureStage = "ready" | "setting-up" | "needs-choice" | "failed" | "unavailable";

export type RuntimeStatus = {
	supported: boolean;
	/** Setup never runs here (CI, tests): the UI shows nothing. */
	skipped: boolean;
	/** False until every wanted piece's state is known; the UI shows nothing before then. */
	checked: boolean;
	/** Every piece; those no wanted feature needs stay `missing`. */
	pieces: PieceStatus[];
	/** Over the wanted features' pieces only. */
	doneBytes: number;
	totalBytes: number;
	wanted: Record<Feature, boolean>;
	ready: Record<Feature, boolean>;
	percent: Record<Feature, number>;
	/** Why a wanted feature can't be used: its first failed piece's reason (Videos: TeX's too),
	 *  or `Your {item} no longer works: …` for an own copy that failed its check. */
	failure: Record<Feature, string | null>;
	/** What the UI shows for each feature (it renders from this, `percent` and `failure` only):
	 *  unavailable (unsupported or skipped), failed, ready, setting-up (something it lacks is
	 *  being installed), or needs-choice (it lacks something nothing will download yet). */
	stage: Record<Feature, FeatureStage>;
	/** Bytes of each feature's pieces that aren't ready yet (own copies never count): what it still has to download. */
	needBytes: Record<Feature, number>;
};
