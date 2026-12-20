/** Stories: a narrated explainer the tutor makes for one topic, played in the right panel.
 *  Shared by the server (writer, voice, store), the routes and the panel. */

/** One thing the picture does when a marked word is spoken: [mark, action, target, value?]. */
export type StoryMove = [mark: string, action: string, target: string, value?: string | number];

/** What the writer produces: one line of JSON. The format is described in src/agent/prompts/story-writer.md. */
export interface StoryScene {
	title: string;
	/** Narration. `{name}` in front of a word marks it, so a move can happen when it is spoken. */
	say: string;
	/** Seconds of silence after the narration, for a guess. */
	wait?: number;
	/** A new stage. Without it, the scene goes on with the stage that is on screen. */
	parts?: StoryPart[];
	/** Pieces of the new stage that aren't there yet. */
	hidden?: string[];
	moves: StoryMove[];
}
export type StoryPart = { id: string; kind: string } & Record<string, unknown>;

/** When a word of the narration is spoken, in seconds from the start of its scene. */
export interface StoryWord {
	text: string;
	mark?: string;
	start: number;
	end: number;
}

/** A scene that can be played: `GET /api/stories/<id>/audio/<index>` is its sound. */
export interface PlayableScene {
	scene: StoryScene;
	words: StoryWord[];
	/** Length in seconds, with the closing pause and `wait`. */
	length: number;
}

/** How the learner left a story. The tutor hears about it once, at the first of these. */
export type StoryOutcome = "finished" | "closed" | "skipped";
export type StoryStatus = "making" | "ready" | "failed" | "stopped";

/** `GET /api/stories/<id>` */
export interface StoryRecord {
	id: string;
	chatId: string;
	title: string;
	/** One line on why this story helps now. Shown on the offer. */
	why: string;
	/** "open": the learner asked for it, so it opens and starts. "suggest": the panel offers Play and Skip. */
	action: "open" | "suggest";
	status: StoryStatus;
	/** Why it failed, in words for the learner. */
	error?: string;
	scenes: PlayableScene[];
	outcome?: StoryOutcome;
	createdAt: string;
	/** Seconds from the tutor's call until the first scene could play, and until all of it was ready. */
	firstReady?: number;
	allReady?: number;
}

/** `GET /api/stories/<id>/events` (server-sent events; `Last-Event-ID` resumes). The event id is the index.
 *  Every event that already happened is sent first, so the stream alone is enough to play a story. */
export type StoryEvent =
	| { type: "planned" }
	| { type: "scene"; scene: PlayableScene }
	| { type: "done" }
	| { type: "failed"; message: string };

/** `POST /api/stories/<id>/outcome`. `scene` is the index of the last scene shown. */
export interface StoryOutcomeBody {
	outcome: StoryOutcome;
	scene: number;
}

/** Sent with a learner's message while a story is open, so the tutor knows what was on screen. */
export interface StoryPosition {
	id: string;
	scene: number;
}

/** `details` of the `story` tool's result: how the panel finds the story a tool call made. */
export interface StoryToolDetails {
	storyId: string;
}

/** The voice files aren't in the app; the learner downloads them once, from Settings or from a story's card.
 *  `GET /api/story-voice`. "unavailable": this build has no voice program, so stories don't exist here. */
export interface StoryVoiceStatus {
	status: "unavailable" | "missing" | "downloading" | "ready" | "failed";
	/** Bytes there so far, and of all files together. */
	bytes: number;
	total: number;
	/** Why the download failed, in words for the learner. */
	error?: string;
}

/** `POST /api/story-voice`, answered with the new status. "cancel" keeps finished files; "remove" deletes all. */
export interface StoryVoiceAction {
	action: "download" | "cancel" | "remove";
}

/** `details` of the `story` tool's result when the learner asked for a story but the voice isn't downloaded. */
export interface StoryNeedsVoiceDetails {
	needsVoice: true;
}

/** A position as the tutor gets it: the server adds the script up to that scene. Never read from the client. */
export interface StoryContext extends StoryPosition {
	script: string;
}
