import type { VideoRecord } from "../core/videos.ts";
import { projectPaths, readPlainFile } from "../store/videos.ts";
import { videoDeps } from "./videos.ts";

/** A finished video's narration timing (for the transcript), or null. */
export function readVideoDurations(video: VideoRecord): unknown {
	if (!video.script) return null;
	const p = projectPaths(video.id, video.script.slug, videoDeps.root());
	try { return JSON.parse(readPlainFile(p.durations, p.intermediate)) as unknown; } catch { return null; }
}
