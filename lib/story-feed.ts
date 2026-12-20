/** What the panel knows of a story while its events arrive: the scenes so far, and how the making is going. */
import type { PlayableScene, StoryEvent } from "@/src/core";

export interface StoryFeed {
	phase: "planning" | "writing" | "ready" | "failed";
	scenes: PlayableScene[];
	/** All scenes are in. */
	done: boolean;
	error?: string;
	/** The number of the last event taken in: a reconnect may replay what was already sent. */
	last: number;
}
export const emptyFeed: StoryFeed = { phase: "planning", scenes: [], done: false, last: -1 };

export type FeedEvent = { id: number } & StoryEvent;

/** One named event of the stream. Anything unreadable is left out. */
export function parseStoryEvent(data: string, id: string): FeedEvent | undefined {
	try {
		return { ...(JSON.parse(data) as StoryEvent), id: Number(id) };
	} catch {
		return undefined;
	}
}

export function feedStep(feed: StoryFeed, event: FeedEvent): StoryFeed {
	if (event.id <= feed.last) return feed;
	const next = { ...feed, last: event.id };
	switch (event.type) {
		case "planned":
			return { ...next, phase: "writing" };
		case "scene":
			return { ...next, phase: "ready", scenes: [...feed.scenes, event.scene] };
		case "done":
			return { ...next, done: true };
		case "failed":
			return { ...next, phase: "failed", error: event.message };
	}
}
