import * as fs from "node:fs";
import type { VideoRecord } from "../core/videos.ts";
import { projectPaths } from "../store/videos.ts";
import { videoDeps } from "./videos.ts";

/** A finished video's narration timing (for the transcript), or null. */
export function readVideoDurations(video: VideoRecord): unknown {
	if (!video.script) return null;
	try { return JSON.parse(fs.readFileSync(projectPaths(video.id, video.script.slug, videoDeps.root()).durations, "utf8")) as unknown; } catch { return null; }
}
