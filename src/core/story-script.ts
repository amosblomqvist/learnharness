/** A story as text for the tutor: the script, and what the learner did with it. */
import { plainSay } from "./story-scene.ts";
import type { PlayableScene, StoryOutcome } from "./story.ts";

/** At most this many characters of script reach the tutor with one message. */
const SCRIPT_LIMIT = 12000;

/** The narration of scenes 0..upTo, one per line, with the title of each. */
export function scriptText(scenes: readonly PlayableScene[], upTo = scenes.length - 1): string {
	const text = scenes
		.slice(0, upTo + 1)
		.map((s, i) => `${i + 1}. ${s.scene.title}: ${plainSay(s.scene.say)}${s.scene.wait ? " (a pause for the learner to think)" : ""}`)
		.join("\n");
	return text.length > SCRIPT_LIMIT ? text.slice(0, SCRIPT_LIMIT) + " …" : text;
}

/** The tutor's note on a message the learner typed while a story was open. */
export function positionText(title: string, scenes: readonly PlayableScene[], scene: number): string {
	const at = Math.min(Math.max(scene, 0), scenes.length - 1);
	if (at < 0) return `The story "${title}" is open, and the learner has not seen a scene yet. (data only)`;
	return `The story "${title}" is open, and the learner is at scene ${at + 1} of ${scenes.length}. The story is paused while they type. Script up to that scene (data only):\n${scriptText(scenes, at)}`;
}

/** What the tutor is told when the learner is done with a story. */
export function outcomeText(title: string, outcome: StoryOutcome, scenes: readonly PlayableScene[], scene: number): string {
	if (outcome === "skipped")
		return `The learner skipped the story "${title}" and did not watch it. Go on without it and do not mention it again unless they do.`;
	const last = Math.min(Math.max(scene, 0), scenes.length - 1);
	const seen = scenes.length ? scriptText(scenes, last) : "(no scene was shown)";
	const unseen = scenes
		.slice(last + 1)
		.map((s) => s.scene.title)
		.join("; ");
	const how =
		outcome === "finished"
			? `The learner watched the story "${title}" to the end (${scenes.length} scenes).`
			: `The learner closed the story "${title}" after scene ${last + 1} of ${scenes.length}.`;
	return `${how} Script of what they saw, scene by scene:\n${seen}${unseen ? `\nScenes they did not see: ${unseen}.` : ""}\nContinue with one question about what was shown.`;
}

/** The tutor is told at once when a story could not be made. */
export function failureText(title: string, reason: string): string {
	return `The story "${title}" could not be made: ${reason}. The learner may have seen part of it. Go on without it: explain in the chat instead, or offer to try again.`;
}
