import { runtimePaths } from "./runtime/paths.ts";

/** The runtime's video env (Manim, Kokoro, ffmpeg helpers). */
export function videoPython(): string {
	return runtimePaths().videoPython;
}
