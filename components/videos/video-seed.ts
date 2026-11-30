import type { VideoKind, VideoSource } from "@/src/core";

/** The hand-off from where a video was started (a lesson, the graph, the
 *  palette) to the create form. sessionStorage keeps long claim lists out
 *  of the URL. */

export type VideoSeed = { kind?: VideoKind; sources: VideoSource[]; from?: string };
const KEY = "jlt:video-seed";

export function seedVideo(seed: VideoSeed): void {
	try { window.sessionStorage.setItem(KEY, JSON.stringify(seed)); } catch { /* the form opens empty */ }
}

export function takeVideoSeed(): VideoSeed | null {
	try {
		const raw = window.sessionStorage.getItem(KEY);
		window.sessionStorage.removeItem(KEY);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as VideoSeed;
		if (!Array.isArray(parsed.sources)) return null;
		return { ...(parsed.kind === "short" || parsed.kind === "full" ? { kind: parsed.kind } : {}), sources: parsed.sources.filter((s) => s && typeof s.label === "string"), ...(typeof parsed.from === "string" ? { from: parsed.from } : {}) };
	} catch {
		return null;
	}
}
