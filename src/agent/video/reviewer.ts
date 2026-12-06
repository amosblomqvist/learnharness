import * as fs from "node:fs";
import * as path from "node:path";
import type { Usage } from "@earendil-works/pi-ai";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { PiEngine } from "../models.ts";
import { runSubagent } from "../subagents/pi-run.ts";
import { LEGEND_HEX, inParallel, type LegendEntry, type VideoKind } from "../../core/videos.ts";

// Advisory: findings go back to the scene coder and never block the video.

export const REVIEW_BATCH = 12;

/** A screenshot, with a note (the narration spoken while it is up, the planned beat) when there is one. */
export type ReviewFrame = string | { png: string; note: string };

export function reviewerSystem(kind: VideoKind, legend?: readonly LegendEntry[]): string {
	return [
		"You review frames from an animated math explainer (3Blue1Brown style, dark background). Each image follows its file name, which says the scene and segment. Most also carry a note: the narration spoken while that frame is on screen, and what the script planned to show then. A frame without a note is the last frame of a segment or a moment before the screen changed.",
		"Report only real problems, one line each, naming the file and saying what to change.",
		"Layout: overlapping or colliding text, text cut off or outside the frame, text too small to read, a frame that is blank or nearly empty, clutter with no single focal point, an equation shrunk to fit instead of stacked.",
		[
			"Sync and clarity (frames with a note):",
			"- The thing the narration names in that window is not visible, or is not the focus.",
			"- A number, label or count on screen doesn't match the words.",
			"- The narration is duplicated on screen as sentences (on-screen text should be short labels and formulas).",
			`- The colour legend is not followed, or yellow is used for anything but a brief "look here" highlight.${legend?.length ? "" : " (This video has no legend: check only the yellow rule.)"}`,
			"- Clutter: objects the narration doesn't refer to (anymore) are still on screen.",
			"- A number or term the narration says that can't be found on screen, or something on screen the narration never explains (an object, label or symbol).",
			"- A label that uses a different word than the narration for the same thing.",
			"- A misleading picture: axes with different units where a slope, angle or shape matters (the steepness looks wrong for its number), lengths, areas or proportions that don't match their numbers, or an axis whose values the narration relies on but that has no numbers.",
			...(kind === "full" ? ["- A slide-style header or title. Only labels, formulas and a posed question belong on screen."] : []),
			"- The frame doesn't change from the previous beat's frame although the narration says something changed.",
		].join("\n"),
		...(legend?.length ? [`The colour legend (each keeps its colour for the whole video; everything unnamed is white or grey):\n${legend.map((e) => `${e.name}: ${e.color.toLowerCase()} ${LEGEND_HEX[e.color] ?? ""} (${e.meaning})`).join("\n")}`] : []),
		kind === "short"
			? "This is a vertical short: content must stay clear of the top 14 %, the bottom 25 % (captions and platform buttons) and the right 10 %."
			: "Captions will be burned into the bottom band: anything below about the bottom 10 % of the frame collides with them.",
		"If nothing is wrong, answer exactly: No problems.",
	].join("\n\n");
}

export async function reviewScreenshots(frames: readonly ReviewFrame[], o: { engine: PiEngine; kind: VideoKind; legend?: readonly LegendEntry[]; signal?: AbortSignal; onStep?: (u: Usage, model: string, ms: number) => void }): Promise<string> {
	if (frames.length === 0) return "No screenshots were captured.";
	const batches: ReviewFrame[][] = [];
	for (let i = 0; i < frames.length; i += REVIEW_BATCH) batches.push(frames.slice(i, i + REVIEW_BATCH));
	const systemPrompt = reviewerSystem(o.kind, o.legend);
	const findings: string[] = [];
	// The batches don't depend on each other, so they're read at once; findings keep frame order.
	await inParallel(batches, batches.length, async (group, i) => {
		const batch = group.map((f) => (typeof f === "string" ? { png: f, note: "" } : f));
		const messages: AgentMessage[] = [{
			role: "user",
			content: batch.flatMap((f) => [
				{ type: "text" as const, text: f.note ? `${path.basename(f.png)}\n${f.note}` : path.basename(f.png) },
				{ type: "image" as const, data: fs.readFileSync(f.png).toString("base64"), mimeType: "image/png" },
			]),
			timestamp: Date.now(),
		}];
		const r = await runSubagent([], {
			engine: o.engine, systemPrompt, messages, abortSignal: o.signal, maxTurns: 1,
			onAssistantMessage: (m) => o.onStep?.(m.usage, `${m.provider}:${m.model}`, Date.now() - m.timestamp),
		});
		const text = r.text.trim();
		if (text && text !== "No problems.") findings[i] = text;
	});
	const found = findings.filter(Boolean);
	return found.length ? found.join("\n") : "No problems.";
}
