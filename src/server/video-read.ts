import type { VideoRecord } from "../core/videos.ts";
import { projectPaths, readPlainFile } from "../store/videos.ts";

export function readVideoDurations(video: VideoRecord): unknown {
	if (!video.script) return null;
	const p = projectPaths(video.id, video.script.slug);
	try { return JSON.parse(readPlainFile(p.durations, p.intermediate)) as unknown; } catch { return null; }
}
