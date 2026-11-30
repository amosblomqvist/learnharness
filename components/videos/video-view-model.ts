import { estimateSeconds, formatClock, type VideoKind, type VideoRecord, type VideoStep, type VideoVoice } from "@/src/core";

/** Pure display rules for the video screens (tested without React). */

export type TextPiece = { kind: "text" | "cue"; value: string };

/** Narration split into prose and {CUE} tags (shown as small mono tags). */
export function segmentTags(text: string): TextPiece[] {
	const out: TextPiece[] = [];
	let last = 0;
	for (const m of text.matchAll(/\{([A-Za-z0-9_]+)\}/g)) {
		if (m.index! > last) out.push({ kind: "text", value: text.slice(last, m.index) });
		out.push({ kind: "cue", value: m[1]! });
		last = m.index! + m[0].length;
	}
	if (last < text.length) out.push({ kind: "text", value: text.slice(last) });
	return out;
}

/** The sentence playing at `t` seconds; a pause belongs to the sentence before it. -1 before the first. */
export function currentSentence(transcript: readonly { start: number; end: number }[], t: number): number {
	let at = -1;
	for (let i = 0; i < transcript.length; i++) {
		if (transcript[i]!.start <= t) at = i;
		else break;
	}
	return at;
}

export function createButtonLabel(review: boolean, kind: VideoKind): string {
	if (review) return "Write the script";
	return kind === "short" ? "Make short" : "Make video";
}

/** Words and estimated time against the target: over / under past 15 %. */
export function reviewLength(words: number, target: number, voice: VideoVoice): { words: number; seconds: number; state: "ok" | "over" | "under" } {
	const state = words > target * 1.15 ? "over" : words < target * 0.85 ? "under" : "ok";
	return { words, seconds: estimateSeconds(words, voice), state };
}

const LABELS: [VideoStep, string][] = [
	["script", "Script"], ["narration", "Narration"], ["code", "Animation code"], ["layout", "Layout check"],
	["render", "Rendering"], ["join", "Joining audio and video"], ["captions", "Captions"],
];

const span = (s?: { startedAt: string; endedAt?: string }) => {
	if (!s?.endedAt) return "";
	const ms = Date.parse(s.endedAt) - Date.parse(s.startedAt);
	return Number.isFinite(ms) && ms >= 0 ? formatClock(ms) : "";
};

export type MakingStep = { step: VideoStep; label: string; state: "done" | "now" | "todo" | "failed"; note: string };

/** The Making screen's list: what's finished (with its time), what's running, what's next. */
export function makingSteps(r: VideoRecord): MakingStep[] {
	const live = r.status === "making" || r.status === "queued" || r.status === "writing";
	return LABELS.map(([step, label]) => {
		const rec = r.steps[step];
		if (r.status === "failed" && r.error?.step === step) return { step, label, state: "failed", note: r.error.message };
		if (r.status === "ready" || rec?.endedAt) {
			const note = step === "script" && r.settings.review ? "approved" : span(rec);
			return { step, label, state: "done", note };
		}
		if (live && r.step === step) return { step, label, state: "now", note: r.progress ?? "" };
		if (r.status === "stopped" && r.step === step) return { step, label, state: "now", note: "Stopped" };
		return { step, label, state: "todo", note: "" };
	});
}
