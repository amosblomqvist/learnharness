/**
 * Stories, server side: a `story` tool call makes a story scene by scene while the panel watches.
 *
 *   writer (streams plan line + one JSON line per scene)
 *     → check each scene against the stage on screen, write it again once if it can't be drawn
 *     → voice (starts on the narration as soon as it is complete; times every word)
 *     → sound file (m4a through afconvert on macOS, else WAV) → stored → sent to the panel, in order
 *
 * The first outcome (finished, closed, skipped) wins; closed or skipped while making stops the writer and the
 * voice. The tutor is then woken through the wake pipeline (jobs.ts) with the script. A story that fails is
 * told to the tutor at once. A story a restart interrupted keeps its scenes and is marked stopped.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Usage } from "@earendil-works/pi-ai";
import type { PiEngine } from "../agent/models.ts";
import { repairScene, writeStory } from "../agent/story-writer.ts";
import { usageWasAdmitted } from "../agent/subscription-request-cycle.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";
import type { ChatStore } from "../core/ports.ts";
import type { LhMarkerMessage } from "../core/native-messages.ts";
import { checkScene } from "../core/story-scene.ts";
import { failureText, outcomeText, positionText } from "../core/story-script.ts";
import { droppedWords, estimateTimes, mapTimes, parseSay, spokenTokens, type SpokenWord } from "../core/story-speech.ts";
import type {
	PlayableScene,
	StoryContext,
	StoryEvent,
	StoryOutcome,
	StoryOutcomeBody,
	StoryPosition,
	StoryRecord,
	StoryScene,
	StoryWord,
} from "../core/story.ts";
import type { StoredStory, StoryStore } from "../store/stories.ts";
import type { Voice } from "./story-voice.ts";

/** Silence after every narration, in seconds. */
const TAIL = 0.35;

export interface StoryInput {
	title: string;
	topic: string;
	why: string;
	learner: string;
	facts?: string;
	action: "open" | "suggest";
}

export interface StoryDeps {
	store: StoryStore;
	chats: Pick<ChatStore, "getChat" | "appendTurnUsage">;
	/** The model for this chat's writer, or the reason there is none. */
	engineFor: (chat: ChatRecord) => Promise<PiEngine | string>;
	voice: Voice;
	voiceReady: () => boolean;
	writer?: { write: typeof writeStory; repair: typeof repairScene };
	/** WAV in; the file to keep out. */
	convert?: (wav: string, base: string) => Promise<{ file: string; ext: "m4a" | "wav" }>;
	/** The wake pipeline (jobs.ts deliverJobResult). */
	deliver: (steer: LhMarkerMessage) => void;
}

/** m4a through afconvert on macOS; WAV elsewhere. */
export const convertSound: NonNullable<StoryDeps["convert"]> = async (wav, base) => {
	if (process.platform !== "darwin") return { file: wav, ext: "wav" };
	const file = `${base}.m4a`;
	await new Promise<void>((ok, no) => execFile("/usr/bin/afconvert", ["-f", "m4af", "-d", "aac", wav, file], (e) => (e ? no(e) : ok())));
	fs.rmSync(wav, { force: true });
	return { file, ext: "m4a" };
};

interface Live {
	meta: StoredStory;
	scenes: PlayableScene[];
	controller: AbortController;
	watchers: Set<() => void>;
	removed: boolean;
	started: number;
	done: Promise<void>;
}

const STEER_PREFIX = "steer_story_";

/** The event at position `i` of a story's whole history: planned, every scene, then how it ended. */
function eventAt(story: { planned?: boolean; status: string; error?: string }, scenes: PlayableScene[], i: number): StoryEvent | undefined {
	let n = i;
	if (story.planned) {
		if (n === 0) return { type: "planned" };
		n--;
	}
	if (n < scenes.length) return { type: "scene", scene: scenes[n]! };
	if (n === scenes.length && story.status !== "making")
		// A stopped story keeps its scenes, which play like any other.
		return story.status === "failed" ? { type: "failed", message: story.error ?? "The story could not be made." } : { type: "done" };
	return undefined;
}

export function createStoryService(deps: StoryDeps) {
	const { store, voice } = deps;
	const write = deps.writer?.write ?? writeStory;
	const rewrite = deps.writer?.repair ?? repairScene;
	const convert = deps.convert ?? convertSound;
	const live = new Map<string, Live>();

	const persist = (l: Live, patch: Partial<StoredStory>) => {
		l.meta = { ...l.meta, ...patch };
		if (!l.removed) store.write(l.meta);
		for (const w of [...l.watchers]) w();
	};

	/** The stored record; one that says "making" without a running pipeline was cut short by a restart. */
	function stored(id: string): { meta: StoredStory; scenes: PlayableScene[] } | null {
		const l = live.get(id);
		if (l) return { meta: l.meta, scenes: l.scenes };
		const meta = store.read(id);
		if (!meta) return null;
		const fixed = meta.status === "making" ? (store.update(id, { status: "stopped" }) ?? meta) : meta;
		return { meta: fixed, scenes: store.scenes(id) };
	}

	function steerFor(meta: StoredStory, scenes: PlayableScene[]): LhMarkerMessage | null {
		const kind = meta.delivery?.kind;
		const content =
			kind === "failure"
				? failureText(meta.title, meta.error ?? "unknown reason")
				: kind === "outcome" && meta.outcome
					? outcomeText(meta.title, meta.outcome, scenes, meta.outcomeScene ?? scenes.length - 1)
					: null;
		if (!content) return null;
		return {
			id: STEER_PREFIX + meta.id,
			role: "custom",
			customType: "story-outcome",
			content,
			display: false,
			details: { storyId: meta.id, chatId: meta.chatId },
			timestamp: Date.now(),
		};
	}

	function tell(meta: StoredStory, scenes: PlayableScene[]) {
		const steer = steerFor(meta, scenes);
		if (steer) deps.deliver(steer);
	}

	async function run(l: Live, input: StoryInput) {
		const { signal } = l.controller;
		const id = l.meta.id;
		const usage: Usage[] = [];
		const call = { chatId: l.meta.chatId, signal, onUsage: (u: Usage) => usage.push(u) };
		let model = "";
		let seq = 0;
		let planning = true;
		const tmp = (ext: string) => path.join(store.folder(id), `tmp-${++seq}.${ext}`);

		const begin = (say: string) => {
			const words = parseSay(say);
			const file = tmp("wav");
			const result = voice.speak(spokenTokens(words), file, signal);
			result.catch(() => {});
			return { say, words, file, result };
		};
		type Spoken = ReturnType<typeof begin>;

		/** Waits for the voice, speaks again once if words look dropped, times the words, makes the sound file. */
		async function sound(spoken: Spoken, wait: number) {
			let heard = await spoken.result;
			let file = spoken.file;
			const lost = droppedWords(heard.words);
			if (lost > 0 && !signal.aborted) {
				const again = tmp("wav");
				try {
					const second = await voice.speak(spokenTokens(spoken.words), again, signal, true);
					if (droppedWords(second.words) < lost) {
						fs.rmSync(file, { force: true });
						[heard, file] = [second, again];
					} else fs.rmSync(again, { force: true });
				} catch {
					fs.rmSync(again, { force: true });
				}
			}
			const words: StoryWord[] = (heard.words && mapTimes(spoken.words, heard.words)) || estimateTimes(spoken.words, heard.seconds);
			const kept = await convert(file, file.replace(/\.wav$/, ""));
			return { words, length: heard.seconds + TAIL + wait, ...kept };
		}

		let stage: Promise<StoryScene | undefined> = Promise.resolve(undefined);
		let queue = Promise.resolve();
		// A stage whose own scene could not be sent: the next scene brings it.
		let owed: StoryScene | undefined;
		let early: Spoken | undefined;
		let repaired = 0;

		const finish = (raw: string, voiceEarly: Spoken | undefined) => {
			const stageBefore = stage;
			const checked = stage.then(async (on) => {
				const { scene, bad } = checkScene(raw, on);
				if (!bad.length) return scene;
				repaired++;
				return rewrite({ ...call, engine, topic: input.topic, raw, bad, stage: on });
			});
			stage = checked.then(
				(scene) => (scene.parts ? scene : stageBefore),
				() => stageBefore,
			);
			const ready = (async () => {
				const scene = await checked;
				// What was spoken early still counts if the words stayed the same.
				const spoken = voiceEarly?.say === scene.say ? voiceEarly : begin(scene.say);
				return { scene, ...(await sound(spoken, scene.wait ?? 0)) };
			})();
			ready.catch(() => {});
			queue = queue.then(async () => {
				try {
					const { scene, words, length, file, ext } = await ready;
					if (signal.aborted || l.removed) return fs.rmSync(file, { force: true });
					if (scene.parts) owed = undefined;
					else if (owed) {
						scene.parts = owed.parts;
						scene.hidden = owed.hidden;
						owed = undefined;
					}
					const index = l.scenes.length;
					fs.renameSync(file, store.soundPath(id, index, ext));
					const playable: PlayableScene = { scene, words, length };
					store.appendScene(id, playable);
					l.scenes.push(playable);
					const seconds = +((performance.now() - l.started) / 1000).toFixed(2);
					persist(l, { sound: ext, ...(index === 0 ? { firstReady: seconds } : {}) });
				} catch (e) {
					if (signal.aborted) return;
					console.warn(`[story ${id}] a scene was left out: ${e instanceof Error ? e.message : e}`);
					owed = await checked.then(
						(s) => (s.parts ? s : owed),
						() => owed,
					);
				}
			});
		};

		const chat = deps.chats.getChat(l.meta.chatId);
		let engine!: PiEngine;
		try {
			const built = chat ? await deps.engineFor(chat) : "The chat is gone.";
			if (typeof built === "string") throw new Error(built);
			engine = built;
			model = `${engine.model.provider}:${engine.model.id}`;
			if (!deps.voiceReady()) throw new Error("The voice is not downloaded.");
			fs.mkdirSync(store.folder(id), { recursive: true });
			await write({
				...call,
				engine,
				brief: { title: input.title, topic: input.topic, learner: input.learner, facts: input.facts },
				onSay: (say) => {
					early = begin(say);
				},
				onLine: (line) => {
					const spoken = early;
					early = undefined;
					// The plan line comes first. It isn't shown, only noted: it tells that the writer got going.
					if (planning && /^\s*\{\s*"plan"/.test(line)) {
						planning = false;
						persist(l, { planned: true });
						return;
					}
					planning = false;
					finish(line, spoken);
				},
			});
			await queue;
			if (!signal.aborted && !l.scenes.length) throw new Error("No scene could be made");
			const all = +((performance.now() - l.started) / 1000).toFixed(2);
			const outcome = l.meta.outcome;
			persist(l, signal.aborted ? { status: "stopped" } : { status: "ready", allReady: all });
			if (!outcome && repaired) console.info(`[story ${id}] ${repaired} scene(s) written again`);
		} catch (e) {
			await queue.catch(() => {});
			const reason = e instanceof Error ? e.message : String(e);
			if (signal.aborted) persist(l, { status: "stopped" });
			else {
				const first = !l.meta.outcome;
				persist(l, { status: "failed", error: reason, ...(first ? { delivery: { kind: "failure", status: "pending" } } : {}) });
				if (first) tell(l.meta, l.scenes);
			}
		} finally {
			for (const f of fs.existsSync(store.folder(id)) ? fs.readdirSync(store.folder(id)) : [])
				if (f.startsWith("tmp-")) fs.rmSync(path.join(store.folder(id), f), { force: true });
			const spend = usage.filter(usageWasAdmitted);
			if (spend.length && model) {
				try {
					deps.chats.appendTurnUsage(l.meta.chatId, {
						id: `story_${id}`,
						messageId: id,
						at: new Date().toISOString(),
						model,
						steps: spend.map((u) => ({
							inputTokens: u.input,
							outputTokens: u.output,
							cacheReadTokens: u.cacheRead,
							cacheWriteTokens: u.cacheWrite,
							cacheWrite1hTokens: u.cacheWrite1h ?? 0,
							reasoningTokens: u.reasoning ?? 0,
						})),
					});
				} catch {
					/* a deleted chat has no usage destination */
				}
			}
			live.delete(id);
		}
	}

	function start(chatId: string, input: StoryInput): string {
		if (!deps.chats.getChat(chatId)) throw new Error("Unknown chat");
		const id = `story_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
		const meta: StoredStory = {
			id,
			chatId,
			title: input.title,
			why: input.why,
			action: input.action,
			status: "making",
			createdAt: new Date().toISOString(),
		};
		store.write(meta);
		const l: Live = {
			meta,
			scenes: [],
			controller: new AbortController(),
			watchers: new Set(),
			removed: false,
			started: performance.now(),
			done: Promise.resolve(),
		};
		live.set(id, l);
		l.done = run(l, input);
		return id;
	}

	function get(id: string): StoryRecord | null {
		const s = stored(id);
		if (!s) return null;
		const { planned: _p, outcomeScene: _o, delivery: _d, sound: _s, ...record } = s.meta;
		return { ...record, scenes: s.scenes };
	}

	/** The history as server-sent events, resuming after `last`. */
	function events(id: string, last: number): Response | null {
		const first = stored(id);
		if (!first) return null;
		const encoder = new TextEncoder();
		let close = () => {};
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				let cursor = last + 1;
				let finished = false;
				const l = live.get(id);
				const beat = setInterval(() => send(": ping\n\n"), 15_000);
				const send = (chunk: string) => {
					try {
						controller.enqueue(encoder.encode(chunk));
					} catch {
						close();
					}
				};
				const flush = () => {
					if (finished) return;
					const now = l ? { meta: l.meta, scenes: l.scenes } : first;
					for (let e = eventAt(now.meta, now.scenes, cursor); e; e = eventAt(now.meta, now.scenes, ++cursor)) {
						send(`id: ${cursor}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
						if (e.type === "done" || e.type === "failed") {
							finished = true;
							close();
							return;
						}
					}
				};
				close = () => {
					finished = true;
					clearInterval(beat);
					l?.watchers.delete(flush);
					try {
						controller.close();
					} catch {
						/* already closed */
					}
				};
				l?.watchers.add(flush);
				flush();
			},
			cancel: () => close(),
		});
		return new Response(body, {
			headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" },
		});
	}

	function audio(id: string, index: string, range: string | null): Response {
		const s = stored(id);
		const n = /^\d+$/.test(index) ? Number(index) : -1;
		const file = s && n < s.scenes.length ? store.sound(id, n) : null;
		if (!file) return new Response("Not found", { status: 404 });
		const bytes = fs.readFileSync(file.file);
		const headers: Record<string, string> = { "Content-Type": file.type, "Accept-Ranges": "bytes", "Cache-Control": "no-store" };
		const m = range?.match(/^bytes=(\d*)-(\d*)$/);
		if (m && (m[1] || m[2])) {
			const from = m[1] ? Number(m[1]) : Math.max(bytes.length - Number(m[2]), 0);
			const to = m[1] && m[2] ? Math.min(Number(m[2]), bytes.length - 1) : bytes.length - 1;
			if (from > to || from >= bytes.length)
				return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${bytes.length}` } });
			return new Response(bytes.subarray(from, to + 1), {
				status: 206,
				headers: { ...headers, "Content-Range": `bytes ${from}-${to}/${bytes.length}`, "Content-Length": String(to - from + 1) },
			});
		}
		return new Response(bytes, { headers: { ...headers, "Content-Length": String(bytes.length) } });
	}

	function outcome(id: string, body: StoryOutcomeBody): { status: 200 | 404; recorded?: boolean } {
		const s = stored(id);
		if (!s) return { status: 404 };
		if (s.meta.outcome) return { status: 200, recorded: false };
		const patch: Partial<StoredStory> = {
			outcome: body.outcome,
			outcomeScene: body.scene,
			// A failure was already told; this outcome only closes the story.
			...(s.meta.delivery ? {} : { delivery: { kind: "outcome", status: "pending" } }),
		};
		const l = live.get(id);
		if (l) {
			persist(l, patch);
			if (body.outcome !== "finished") l.controller.abort();
		} else store.update(id, patch);
		const meta = l?.meta ?? ({ ...s.meta, ...patch } as StoredStory);
		if (patch.delivery) tell(meta, s.scenes);
		return { status: 200, recorded: true };
	}

	/** A learner's message carries where they are in a story: the script up to there. */
	function contextFor(chatId: string, pos: StoryPosition): StoryContext | undefined {
		const s = stored(pos.id);
		if (!s || s.meta.chatId !== chatId) return undefined;
		return { id: pos.id, scene: pos.scene, script: positionText(s.meta.title, s.scenes, pos.scene) };
	}

	function deleteForChat(chatId: string): void {
		for (const meta of store.list().filter((m) => m.chatId === chatId)) {
			const l = live.get(meta.id);
			if (l) {
				l.removed = true;
				l.controller.abort();
			}
			store.remove(meta.id);
		}
	}

	/** Notes owed to the tutor that no turn has carried yet (after a restart). */
	function pendingSteers(chatId: string): LhMarkerMessage[] {
		return store
			.list()
			.filter((m) => m.chatId === chatId && m.delivery?.status === "pending")
			.flatMap((m) => steerFor(m, store.scenes(m.id)) ?? []);
	}

	const owed = () => new Set(store.list().flatMap((m) => (m.delivery?.status === "pending" ? [m.chatId] : [])));

	function delivered(steer: LhMarkerMessage): void {
		const id = (steer.details as { storyId?: string } | undefined)?.storyId;
		const l = id ? live.get(id) : undefined;
		const meta = l?.meta ?? (id && store.read(id));
		if (!meta || meta.delivery?.status !== "pending") return;
		const patch = { delivery: { ...meta.delivery, status: "delivered" as const } };
		// A story that is still winding down writes its own copy again, so that copy has to know too.
		if (l) persist(l, patch);
		else store.update(meta.id, patch);
	}

	return {
		start,
		get,
		events,
		audio,
		outcome,
		contextFor,
		deleteForChat,
		pendingSteers,
		owed,
		delivered,
		settled: (id: string) => live.get(id)?.done,
	};
}
export type StoryService = ReturnType<typeof createStoryService>;
export type { StoryOutcome };
