import { useEffect, useReducer, useState } from "react";
import { emptyFeed, feedStep, parseStoryEvent, type StoryFeed } from "@/lib/story-feed";
import type { StoryOutcome, StoryRecord } from "@/src/core";

const names = ["planned", "scene", "done", "failed", "message"];

/** The scenes of one story as they arrive. The stream replays everything that happened, so it is all that is needed. */
export function useStoryFeed(id: string): StoryFeed {
	const [feed, step] = useReducer(feedStep, emptyFeed);
	useEffect(() => {
		const source = new EventSource(`/api/stories/${encodeURIComponent(id)}/events`);
		const listen = (name: string) =>
			source.addEventListener(name, (e) => {
				const event = parseStoryEvent(name, (e as MessageEvent<string>).data, (e as MessageEvent).lastEventId);
				if (!event) return;
				step(event);
				if (event.type === "done" || event.type === "failed") source.close();
			});
		names.forEach(listen);
		return () => source.close();
	}, [id]);
	return feed;
}

export async function fetchStory(id: string): Promise<StoryRecord | undefined> {
	try {
		const res = await fetch(`/api/stories/${encodeURIComponent(id)}`);
		return res.ok ? ((await res.json()) as StoryRecord) : undefined;
	} catch {
		return undefined;
	}
}

/** Lets a card in the chat read its story again once the panel has saved how it ended. */
const OUTCOME_SAVED = "lh-story-outcome";

export function useStoryRecord(id: string | undefined) {
	const [record, set] = useState<StoryRecord>();
	useEffect(() => {
		let live = true;
		set(undefined);
		if (!id) return;
		const read = () => void fetchStory(id).then((r) => live && set(r));
		read();
		window.addEventListener(OUTCOME_SAVED, read);
		return () => {
			live = false;
			window.removeEventListener(OUTCOME_SAVED, read);
		};
	}, [id]);
	return record;
}

export async function postStoryOutcome(id: string, outcome: StoryOutcome, scene: number): Promise<boolean> {
	try {
		const res = await fetch(`/api/stories/${encodeURIComponent(id)}/outcome`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ outcome, scene }),
		});
		window.dispatchEvent(new Event(OUTCOME_SAVED));
		return res.ok;
	} catch {
		return false;
	}
}
