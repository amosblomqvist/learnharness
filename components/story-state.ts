import type { StoryOutcome, StoryRecord } from "@/src/core";

/** The latest story of a chat, as far as the panel needs to know it. Saved with the workspace. */
export interface StoryShelf {
	id: string;
	title: string;
	why: string;
	/** Offered by the tutor and not yet played or skipped. */
	offer: boolean;
	/** Starts by itself when the panel shows it, until its first scene is on screen. */
	auto: boolean;
	/** The last scene shown. */
	scene: number;
	/** How the learner left it. The first of these is the only one that counts. */
	outcome?: StoryOutcome;
	/** The tutor has been told. */
	posted?: boolean;
}

export type StoryHead = Pick<StoryRecord, "id" | "title" | "why" | "outcome">;

export type StoryAction =
	| { type: "receive"; record: StoryHead & { action: StoryRecord["action"] } }
	| { type: "play"; story: StoryHead }
	| { type: "skip" }
	| { type: "at"; scene: number }
	| { type: "end"; outcome: StoryOutcome }
	| { type: "posted"; id: string };

const OUTCOMES = ["finished", "closed", "skipped"];

export function validStory(value: any): value is StoryShelf {
	return (
		!!value &&
		typeof value.id === "string" &&
		typeof value.title === "string" &&
		typeof value.why === "string" &&
		typeof value.offer === "boolean" &&
		typeof value.auto === "boolean" &&
		Number.isInteger(value.scene) &&
		(value.outcome === undefined || OUTCOMES.includes(value.outcome))
	);
}

const fresh = (s: StoryHead, extra: Partial<StoryShelf>): StoryShelf => ({
	id: s.id,
	title: s.title,
	why: s.why,
	offer: false,
	auto: false,
	scene: 0,
	...(s.outcome ? { outcome: s.outcome, posted: true } : {}),
	...extra,
});

export function updateStory(shelf: StoryShelf | undefined, action: StoryAction): StoryShelf | undefined {
	switch (action.type) {
		case "receive": {
			const { record } = action;
			if (shelf?.id === record.id) return shelf;
			if (record.outcome) return fresh(record, {});
			return fresh(record, record.action === "open" ? { auto: true } : { offer: true });
		}
		case "play": {
			const { story } = action;
			// A replay keeps how the learner left it: nothing is told twice.
			return shelf?.id === story.id ? { ...shelf, offer: false, auto: true, scene: 0 } : fresh(story, { auto: true });
		}
		case "skip":
			return shelf && !shelf.outcome ? { ...shelf, offer: false, outcome: "skipped", posted: false } : shelf;
		case "at":
			return shelf && { ...shelf, auto: false, scene: action.scene };
		case "end":
			return shelf && !shelf.outcome ? { ...shelf, offer: false, outcome: action.outcome, posted: false } : shelf;
		case "posted":
			return shelf?.id === action.id ? { ...shelf, posted: true } : shelf;
	}
}

/** Where the learner is in a story that is open and not over: what the tutor is told with a message. */
export const onScreen = (story: StoryShelf | undefined, shown: boolean) =>
	shown && story && !story.offer && !story.outcome ? story : undefined;
