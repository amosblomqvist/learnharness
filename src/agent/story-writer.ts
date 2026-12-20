/**
 * The story writer: one tool-less model call (the side-question call, role "storyWriter")
 * that streams a plan line and then one JSON line per scene, and a second call
 * that writes one broken scene again. The brief is src/agent/prompts/story-writer.md.
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Usage } from "@earendil-works/pi-ai";
import { PATHS } from "../../config.ts";
import { dropBadMoves, problems, tidy } from "../core/story-scene.ts";
import type { StoryScene } from "../core/story.ts";
import type { PiEngine } from "./models.ts";
import { streamSideAnswer } from "./side-chat.ts";

let brief: string | undefined;
const instructions = () => (brief ??= fs.readFileSync(path.join(PATHS.root, "src", "agent", "prompts", "story-writer.md"), "utf-8"));

/** What the writer is asked: everything the tutor put in the tool call except why and action. */
export interface StoryBrief {
	title: string;
	topic: string;
	learner: string;
	facts?: string;
}

export function briefText(b: StoryBrief): string {
	return [
		`Explain: ${b.topic}`,
		`Title of the story: ${b.title}`,
		`What this learner already knows and where they struggle: ${b.learner}`,
		...(b.facts ? [`Facts to use. They were researched or are newer than your training; trust them over your memory:\n${b.facts}`] : []),
	].join("\n\n");
}

export interface WriterCall {
	engine: PiEngine;
	chatId: string;
	signal: AbortSignal;
	/** Every model call's usage, also from failed ones. */
	onUsage: (usage: Usage) => void;
}

/** Streams the story. `onSay` fires once per scene as soon as its narration is complete, while the
 *  line is still being written; `onLine` fires with each finished line. */
export async function writeStory(
	call: WriterCall & { brief: StoryBrief; onSay: (say: string) => void; onLine: (line: string) => void },
): Promise<void> {
	let seen = "";
	let line = "";
	let early: string | undefined;
	const take = (chunk: string) => {
		line += chunk;
		for (let i; (i = line.indexOf("\n")) >= 0; line = line.slice(i + 1), early = undefined) {
			if (line.slice(0, i).trim()) call.onLine(line.slice(0, i));
		}
		// The narration comes before the drawing, so the voice can start while the model still writes.
		const say = !early && line.match(/"say"\s*:\s*("(?:[^"\\]|\\.)*")/)?.[1];
		if (say) {
			try {
				early = (JSON.parse(say) as string).replace(/\{(\w+)\}\s+/g, "{$1}");
				call.onSay(early);
			} catch {
				/* the finished line is checked anyway */
			}
		}
	};
	const result = await streamSideAnswer({
		engine: call.engine,
		instructions: instructions(),
		turns: [{ role: "user", text: briefText(call.brief) }],
		signal: call.signal,
		chatId: call.chatId,
		runId: randomUUID(),
		role: "storyWriter",
		onText: (text) => {
			if (!text.startsWith(seen)) return;
			take(text.slice(seen.length));
			seen = text;
		},
	});
	if (result.usage) call.onUsage(result.usage);
	if (result.outcome === "error") throw new Error(result.errorMessage ?? "The model did not answer");
	if (result.outcome === "aborted") return;
	// A final line has no newline after it.
	if (result.text.startsWith(seen)) take(result.text.slice(seen.length));
	if (line.trim()) call.onLine(line);
}

/** One scene that cannot be drawn is written again, only that scene. */
export async function repairScene(
	call: WriterCall & { topic: string; raw: string; bad: string[]; stage?: StoryScene },
): Promise<StoryScene> {
	const ask =
		`This is one scene of a story about: ${call.topic}\n\n${call.raw}\n\n` +
		(call.stage ? `Unless it has its own parts, it acts on this stage: ${JSON.stringify(call.stage.parts)}\n\n` : "") +
		`It cannot be drawn: ${call.bad.join("; ")}.\nOutput only this one scene, corrected, as one JSON line. Keep its narration.`;
	const result = await streamSideAnswer({
		engine: call.engine,
		instructions: instructions(),
		turns: [{ role: "user", text: ask }],
		signal: call.signal,
		chatId: call.chatId,
		runId: randomUUID(),
		role: "storyWriter",
	});
	if (result.usage) call.onUsage(result.usage);
	if (result.outcome !== "done") throw new Error(result.errorMessage ?? "The repair did not finish");
	const scene = tidy(JSON.parse(result.text.slice(result.text.indexOf("{"), result.text.lastIndexOf("}") + 1)) as StoryScene, call.stage);
	dropBadMoves(scene, call.stage);
	const left = problems(scene, call.stage);
	if (left.length) throw new Error(left.join("; "));
	return scene;
}
