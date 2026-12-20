/** What the panel knows of a story while its events arrive: the scenes so far, and how the making is going. */
import type { PlayableScene } from "@/src/core";

export interface StoryFeed {
	phase: "planning" | "writing" | "ready" | "failed";
	scenes: PlayableScene[];
	/** All scenes are in. */
	done: boolean;
	error?: string;
}
export const emptyFeed: StoryFeed = { phase: "planning", scenes: [], done: false };

export type FeedEvent =
	| { type: "planned" }
	| { type: "scene"; scene: PlayableScene; index?: number }
	| { type: "done" }
	| { type: "failed"; message: string };

/** One event of the stream, named or not, with its JSON data. A scene may come bare or wrapped. */
export function parseStoryEvent(name: string, data: string, id?: string): FeedEvent | undefined {
	let value: any;
	try {
		value = JSON.parse(data);
	} catch {
		return undefined;
	}
	const type = typeof value?.type === "string" && name === "message" ? value.type : name;
	if (type === "planned" || type === "done") return { type };
	if (type === "failed") return { type, message: typeof value?.message === "string" ? value.message : "Something went wrong." };
	if (type !== "scene") return undefined;
	const scene = value?.scene?.scene ? value.scene : value;
	if (!scene?.scene || !Array.isArray(scene.words) || typeof scene.length !== "number") return undefined;
	const index = id !== undefined && id !== "" ? Number(id) : undefined;
	return { type, scene, ...(index !== undefined && Number.isInteger(index) ? { index } : {}) };
}

export function feedStep(feed: StoryFeed, event: FeedEvent): StoryFeed {
	switch (event.type) {
		case "planned":
			return feed.phase === "planning" ? { ...feed, phase: "writing" } : feed;
		case "scene":
			// A reconnect replays what was already sent.
			if (event.index !== undefined && event.index < feed.scenes.length) return feed;
			return { ...feed, phase: feed.phase === "failed" ? "failed" : "ready", scenes: [...feed.scenes, event.scene] };
		case "done":
			return { ...feed, done: true, phase: feed.phase === "failed" ? "failed" : feed.scenes.length ? "ready" : feed.phase };
		case "failed":
			return { ...feed, phase: "failed", error: event.message };
	}
}
