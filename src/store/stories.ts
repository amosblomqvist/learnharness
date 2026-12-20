/**
 * StoryStore: one folder per story in data/stories/. `story.json` holds the record without its
 * scenes, `scenes.jsonl` one line per finished scene, and the sound of scene n sits beside them as
 * `<n>.m4a` or `<n>.wav`. A scene is appended only after its sound file is there, so what the file
 * lists can always be played. The word-timing model lives in data/stories/models/.
 */
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import type { PlayableScene, StoryRecord } from "../core/story.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";

/** What the tutor still owes the learner or the learner owes the tutor: one note per story. */
export interface StoryDelivery {
	kind: "outcome" | "failure";
	status: "pending" | "delivered";
}

export interface StoredStory extends Omit<StoryRecord, "scenes"> {
	/** The plan line arrived. */
	planned?: boolean;
	/** The scene the learner had reached, from the outcome. */
	outcomeScene?: number;
	delivery?: StoryDelivery;
	/** Sound file extension of this story's scenes. */
	sound?: "m4a" | "wav";
}

export const STORY_ID = /^story_[A-Za-z0-9_-]+$/;
const ROOT = () => path.join(/* turbopackIgnore: true */ PATHS.stories);

/** The one place an id from outside becomes a path. */
function folder(id: string): string {
	if (!STORY_ID.test(id)) throw new Error(`Invalid story id: ${id}`);
	return path.join(/* turbopackIgnore: true */ ROOT(), id);
}
const metaFile = (id: string) => path.join(folder(id), "story.json");

function read(id: string): StoredStory | null {
	if (!STORY_ID.test(id)) return null;
	try {
		return JSON.parse(fs.readFileSync(metaFile(id), "utf-8")) as StoredStory;
	} catch {
		return null;
	}
}

function write(story: StoredStory): void {
	fs.mkdirSync(folder(story.id), { recursive: true });
	writeFileAtomicSync(metaFile(story.id), JSON.stringify(story, null, "\t"), { allowInPlaceFallback: true });
}

function update(id: string, patch: Partial<StoredStory>): StoredStory | null {
	const story = read(id);
	if (!story) return null;
	const next = { ...story, ...patch };
	write(next);
	return next;
}

function scenes(id: string): PlayableScene[] {
	if (!STORY_ID.test(id)) return [];
	let text: string;
	try {
		text = fs.readFileSync(path.join(folder(id), "scenes.jsonl"), "utf-8");
	} catch {
		return [];
	}
	const out: PlayableScene[] = [];
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		try {
			out.push(JSON.parse(line) as PlayableScene);
		} catch {
			break; // a line cut by a crash ends the story
		}
	}
	return out;
}

const soundFile = (id: string, index: number, ext: string) => path.join(folder(id), `${index}.${ext}`);

/** Where scene `index`'s sound goes. */
function soundPath(id: string, index: number, ext: "m4a" | "wav"): string {
	if (!Number.isInteger(index) || index < 0) throw new Error("Invalid scene index");
	fs.mkdirSync(folder(id), { recursive: true });
	return soundFile(id, index, ext);
}

/** The sound file of a scene that exists, with its type. */
function sound(id: string, index: number): { file: string; type: string } | null {
	if (!Number.isInteger(index) || index < 0) return null;
	for (const [ext, type] of [
		["m4a", "audio/mp4"],
		["wav", "audio/wav"],
	] as const) {
		const file = soundFile(id, index, ext);
		if (fs.existsSync(file)) return { file, type };
	}
	return null;
}

function appendScene(id: string, scene: PlayableScene): void {
	fs.appendFileSync(path.join(folder(id), "scenes.jsonl"), JSON.stringify(scene) + "\n");
}

function list(): StoredStory[] {
	let names: string[];
	try {
		names = fs.readdirSync(ROOT());
	} catch {
		return [];
	}
	return names.flatMap((name) => read(name) ?? []);
}

/** Remove one story's folder. */
function remove(id: string): void {
	fs.rmSync(folder(id), { recursive: true, force: true });
	removeLeftoverTemps(metaFile(id));
}

export const storyStore = { read, write, update, scenes, soundPath, sound, appendScene, list, remove, folder };
export type StoryStore = typeof storyStore;
