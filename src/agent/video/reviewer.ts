import * as fs from "node:fs";
import * as path from "node:path";
import type { Usage } from "@earendil-works/pi-ai";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { PiEngine } from "../models.ts";
import { runSubagent } from "../subagents/pi-run.ts";
import type { VideoKind } from "../../core/videos.ts";

/** Reads the validator's segment-end screenshots (Vision slot) the way the
 *  skill asks the author to: every PNG, looking for layout problems. */

export const REVIEW_BATCH = 12;

export function reviewerSystem(kind: VideoKind): string {
	return [
		"You review frames from an animated math explainer (3Blue1Brown style, dark background). Each image is the last frame of one narration segment; its file name says which scene and segment.",
		"Report only real layout problems, one line each, naming the file: overlapping or colliding text, text cut off or outside the frame, text too small to read, a frame that is blank or nearly empty, clutter with no single focal point, an equation shrunk to fit instead of stacked.",
		kind === "short"
			? "This is a vertical short: content must stay clear of the top 14 %, the bottom 25 % (captions and platform buttons) and the right 10 %."
			: "Captions will be burned into the bottom band: anything below about the bottom 10 % of the frame collides with them.",
		"If nothing is wrong, answer exactly: No problems.",
	].join("\n\n");
}

export async function reviewScreenshots(pngs: string[], o: { engine: PiEngine; kind: VideoKind; signal?: AbortSignal; onStep?: (u: Usage, model: string) => void }): Promise<string> {
	if (pngs.length === 0) return "No screenshots were captured.";
	const findings: string[] = [];
	for (let i = 0; i < pngs.length; i += REVIEW_BATCH) {
		const batch = pngs.slice(i, i + REVIEW_BATCH);
		const messages: AgentMessage[] = [{
			role: "user",
			content: batch.flatMap((p) => [
				{ type: "text" as const, text: path.basename(p) },
				{ type: "image" as const, data: fs.readFileSync(p).toString("base64"), mimeType: "image/png" },
			]),
			timestamp: Date.now(),
		}];
		const r = await runSubagent([], {
			engine: o.engine, systemPrompt: reviewerSystem(o.kind), messages, abortSignal: o.signal, maxTurns: 1,
			onAssistantMessage: (m) => o.onStep?.(m.usage, `${m.provider}:${m.model}`),
		});
		const text = r.text.trim();
		if (text && text !== "No problems.") findings.push(text);
	}
	return findings.length ? findings.join("\n") : "No problems.";
}
