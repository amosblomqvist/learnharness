import { DICTATION_MAX_PCM_BYTES, DICTATION_SAMPLE_RATE } from "./dictation.ts";

/** Managed model state; independent of the selected dictation engine. */
export type LocalSttModelState =
	| { state: "missing"; totalBytes: number; error?: string }
	| { state: "downloading"; receivedBytes: number; totalBytes: number }
	| { state: "ready"; totalBytes: number };

export interface LocalSttStatus {
	model: LocalSttModelState & { id: string; label: string };
}

/** One piece of a recording sent while the learner is still speaking.
 * `offset` counts the samples sent before it. */
export interface LivePiece { id: string; offset: number; last: boolean }

/** The recording's text so far. Only the part after `settled` can change;
 * the part before it covers the recording's first `until` samples. */
export interface LiveText { text: string; settled: number; until: number }

export const LOCAL_STT_SAMPLE_RATE = DICTATION_SAMPLE_RATE;
export const LOCAL_STT_MAX_BYTES = DICTATION_MAX_PCM_BYTES;
export const LOCAL_STT_MAX_SECONDS = LOCAL_STT_MAX_BYTES / (2 * LOCAL_STT_SAMPLE_RATE);
