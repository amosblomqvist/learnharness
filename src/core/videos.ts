import type { JobUsage } from "./contracts/jobs.ts";

export type VideoKind = "full" | "short";
export type VideoStatus = "writing" | "review" | "queued" | "making" | "ready" | "failed" | "stopped";
export type VideoStep = "sources" | "script" | "review" | "narration" | "code" | "layout" | "render" | "join" | "captions";
export const VIDEO_STEPS: readonly VideoStep[] = ["sources", "script", "review", "narration", "code", "layout", "render", "join", "captions"];

export type KokoroVoice = "af_heart" | "am_puck";
/** A cloned voice is `clone:<voice-store id>`. */
export type VideoVoice = KokoroVoice | `clone:${string}`;
export const VIDEO_VOICES: readonly KokoroVoice[] = ["af_heart", "am_puck"];
export const DEFAULT_VOICE: KokoroVoice = "af_heart";
export const VOICE_LABEL: Record<KokoroVoice, string> = { am_puck: "Kokoro, male", af_heart: "Kokoro, female" };
/** Narration is paced to this after TTS, gaps included, for every voice. */
export const NARRATION_WPM = 150;
const CLONE_VOICE = /^clone:([a-z0-9-]{1,64})$/;

export function cloneVoiceId(voice: string): string | null {
	return CLONE_VOICE.exec(voice)?.[1] ?? null;
}
export const deletedVoiceMessage = (name?: string): string => (name ? `The voice "${name}" was deleted. Pick another voice.` : "That voice was deleted. Pick another voice.");
/** The fingerprint stays on the server. */
export type VoiceSummary = { id: string; name: string; createdAt: string };
/** Null for a cloned voice with no stored name. */
export function voiceLabel(s: { voice: VideoVoice; voiceName?: string }): string | null {
	return VOICE_LABEL[s.voice as KokoroVoice] ?? s.voiceName ?? null;
}

/** Every video is 1080p at 30 fps with burned-in captions plus an .srt. */
export const VIDEO_FPS = 30;
export const LENGTH_PRESETS = [5, 8, 12, 15, 20, 25, 30] as const;
/** A short stays under a minute: about 125 words, at most 135. */
export const SHORT_WORD_TARGET = 125;
export const SHORT_MAX_WORDS = 135;
/** Words in one segment of a full video. */
export const FULL_SEGMENT_WORDS = [60, 100] as const;
export const LAYOUT_ROUNDS = 6;

/** Manim uses one core and ffmpeg another, so about one scene per two cores, ~2 GB each, at most five. */
export function renderSlots(cores: number, memoryBytes: number): number {
	return Math.max(1, Math.min(5, Math.floor(cores / 2), Math.floor(memoryBytes / 2 ** 31)));
}

/** Every started call finishes before the first error (if any) is thrown. */
export async function inParallel<T>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<void>): Promise<void> {
	let next = 0;
	let failure: { error: unknown } | null = null;
	const worker = async () => {
		while (next < items.length && !failure) {
			const i = next++;
			try { await fn(items[i]!, i); } catch (error) { failure ??= { error }; }
		}
	};
	await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
	if (failure) throw (failure as { error: unknown }).error;
}

export interface VideoFile {
	id: string;
	name: string;
	kind: "pdf" | "pptx" | "text";
	pages: number;
	bytes: number;
}

export interface VideoSource {
	kind: "lesson" | "claims" | "file";
	label: string;
	chatId?: string;
	claimIds?: string[];
	file?: VideoFile;
}

export interface VideoSettings {
	kind: VideoKind;
	sources: VideoSource[];
	/** Full videos: a length preset. Shorts: always 1. */
	minutes: number;
	voice: VideoVoice;
	/** Kept for the message if the voice is deleted later. */
	voiceName?: string;
	review: boolean;
	/** Shorts only; optional. */
	concept: string;
}

/** In play order: the question first, named last. */
export type ScenePart = "question" | "build" | "example" | "wrap";
export const SCENE_PARTS: readonly ScenePart[] = ["question", "build", "example", "wrap"];

/**
 * The route a video takes to its idea, picked by the writer to fit the idea (writer.md, "Approach").
 * Different routes to the same standard keep a learner's videos from all sounding alike.
 */
export const VIDEO_APPROACHES = {
	puzzle: "Puzzle first",
	myth: "Myth first",
	contrast: "Side by side",
	chain: "Chain of causes",
	invent: "Invent it",
	limit: "Push to the limit",
	result: "Result first",
	case: "One case, then the rule",
} as const;
export type VideoApproach = keyof typeof VIDEO_APPROACHES;
export const APPROACH_IDS = Object.keys(VIDEO_APPROACHES) as VideoApproach[];
export const isApproach = (v: unknown): v is VideoApproach => typeof v === "string" && Object.hasOwn(VIDEO_APPROACHES, v);

// YELLOW is left out: it is reserved for "look here" highlights.
export const LEGEND_COLORS = ["BLUE", "TEAL", "GREEN", "RED", "PINK", "ORANGE", "PURPLE"] as const;
export type LegendColor = (typeof LEGEND_COLORS)[number];
export const LEGEND_HEX: Record<LegendColor, string> = {
	BLUE: "#58C4DD", TEAL: "#5CD0B3", GREEN: "#83C167", RED: "#FC6255", PINK: "#D147BD", ORANGE: "#FF862F", PURPLE: "#9A72AC",
};
/** A colour holds for the whole video. */
export interface LegendEntry { name: string; color: LegendColor; meaning: string }

/** The voice adds PAUSE_SECONDS of silence at this cue. Full videos only; at most two per scene. */
export const PAUSE_CUE = "PAUSE";
export const PAUSE_SECONDS = 3;

export interface VideoBeat {
	/** As in the text, without braces. */
	cue: string;
	show: string;
}

export interface VideoSegment {
	key: string;
	/** Narration with {CUE} markers. */
	text: string;
	/** One per cue in the text, in the same order. */
	beats: VideoBeat[];
	/** Edited by the user: kept word for word from now on. */
	edited?: boolean;
}

export interface VideoScene {
	/** The Manim class name (Scene1_Why). */
	name: string;
	title: string;
	part: ScenePart;
	/** The core visual this scene builds and keeps. */
	visual?: string;
	segments: VideoSegment[];
}

export interface VideoScript {
	title: string;
	slug: string;
	/** Absent on scripts written before approaches existed. */
	approach?: VideoApproach;
	legend?: LegendEntry[];
	scenes: VideoScene[];
	/** The Python check's output for the worked example's numbers. */
	check: string;
	claims: string[];
	/** e.g. "nah kah moo rah". */
	pronunciations?: { word: string; sayLike: string }[];
}

/** One model call or slow tool run, kept to measure where a video's time and tokens go. */
export interface VideoTiming {
	/** When it ended. */
	at: string;
	ms: number;
	/** The model call's role (writer, clarity, coder, reviewer) or the tool's name. */
	what: string;
	model?: string;
	/** A scene's name, or "shared" or "joined" in parallel coding. */
	part?: string;
	tokens?: { input: number; output: number; cacheRead: number; cacheWrite: number };
	/** A tool run that threw: the end of its error. */
	error?: string;
}

export interface VideoRecord {
	version: 1;
	id: string;
	title: string;
	kind: VideoKind;
	createdAt: string;
	updatedAt: string;
	settings: VideoSettings;
	status: VideoStatus;
	step: VideoStep;
	progress?: string;
	error?: { message: string; step: VideoStep };
	script?: VideoScript;
	steps: Partial<Record<VideoStep, { startedAt: string; endedAt?: string }>>;
	chapters?: { title: string; start: number }[];
	outputs?: { video?: string; captioned?: string; srt?: string; cover?: string };
	durationSeconds?: number;
	usage: { writer?: JobUsage; coder?: JobUsage; reviewer?: JobUsage };
	models?: { writer?: string; coder?: string; reviewer?: string };
	/** The full video a short was made from. */
	parent?: string;
	layoutRounds?: number;
	timings?: VideoTiming[];
}

/** All absolute paths. */
export type ProjectPaths = {
	root: string;
	intermediate: string;
	src: string;
	assets: string;
	audio: string;
	review: string;
	output: string;
	final: string;
	sceneFile: string;
	durations: string;
};

export type GatheredSources = {
	text: { name: string; body: string }[];
	claims: { id: string; name: string; statement: string }[];
	assets: string[];
};

export interface VideoSummary {
	id: string;
	title: string;
	kind: VideoKind;
	status: VideoStatus;
	step: VideoStep;
	progress?: string;
	durationSeconds?: number;
	createdAt: string;
	updatedAt: string;
}

const round15 = (seconds: number) => Math.round(seconds / 15) * 15;

/** Seconds, rounded to 15 s: ~10 % question, ~25 % worked example, ~5 % wrap, the build the rest. */
export function allocation(minutes: number): { question: number; build: number; example: number; wrap: number } {
	const total = minutes * 60;
	const question = Math.max(15, round15(total * 0.1));
	const example = round15(total * 0.25);
	const wrap = Math.max(15, round15(total * 0.05));
	return { question, build: total - question - example - wrap, example, wrap };
}

const mss = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`;

/** "0:30 question → 3:00 build → 1:15 worked example → 0:15 wrap". */
export function allocationText(minutes: number): string {
	const a = allocation(minutes);
	return `${mss(a.question)} question → ${mss(a.build)} build → ${mss(a.example)} worked example → ${mss(a.wrap)} wrap`;
}

/** Fewer words when this voice's measured pace would run past 57 s of speech. */
export function shortRewriteTarget(measuredWpm: number): number {
	return Math.min(SHORT_WORD_TARGET, Math.floor((57 * measuredWpm) / 60));
}
export function wordTarget(s: Pick<VideoSettings, "kind" | "minutes" | "voice">): number {
	return s.kind === "short" ? SHORT_WORD_TARGET : Math.round(s.minutes * NARRATION_WPM);
}

const CUE = /\{([^{}]*)\}/g;

// {CUE} markers don't count.
export function segmentWords(text: string): number {
	return text.replace(CUE, " ").split(/\s+/).filter(Boolean).length;
}

export function segmentCues(text: string): string[] {
	return [...text.matchAll(CUE)].map((m) => m[1]!);
}

export function scriptWords(script: Pick<VideoScript, "scenes">): number {
	return script.scenes.reduce((n, sc) => n + sc.segments.reduce((m, sg) => m + segmentWords(sg.text), 0), 0);
}

/** The narration as spoken, sentence by sentence in play order, each with its segment: cues removed. */
export function narrationSentences(script: Pick<VideoScript, "scenes">): { key: string; text: string; edited: boolean }[] {
	return script.scenes.flatMap((sc) => sc.segments.flatMap((sg) => sg.text
		.replace(CUE, " ")
		.replace(/\s+/g, " ")
		.split(/(?<=[.?!])\s+(?=["'“‘(]?[A-Z0-9])/)
		.map((t) => t.trim())
		.filter(Boolean)
		.map((text) => ({ key: sg.key, text, edited: !!sg.edited }))));
}

/** What a writer needs to know about one of the learner's earlier videos so the new one doesn't repeat it. */
export interface EarlierVideo {
	kind: VideoKind;
	title: string;
	approach?: VideoApproach;
	/** The same concept, or the same material with no narrower concept named. */
	sameTopic: boolean;
	opening: string;
	ending: string;
	/** The first scene's core visual: the example it was built on. */
	example: string;
}

const EARLIER_RECENT = 6;
const EARLIER_MAX = 10;
const conceptKey = (s: string | undefined) => (s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
const sourceKeys = (s: VideoSettings) => s.sources.flatMap((x) => [
	...(x.file ? [`file:${x.file.name.toLowerCase()}`] : []),
	...(x.chatId ? [`chat:${x.chatId}`] : []),
	...(x.claimIds ?? []).map((c) => `claim:${c}`),
]);

/**
 * The learner's other scripted videos, newest first: the most recent few plus every one on the same topic.
 * The video a short was cut from is left out: a short made from a video is meant to match it.
 */
export function earlierVideos(current: Pick<VideoRecord, "id" | "parent" | "settings">, all: readonly VideoRecord[]): EarlierVideo[] {
	const concept = conceptKey(current.settings.concept);
	const sources = new Set(sourceKeys(current.settings));
	const sameTopic = (r: VideoRecord) => {
		const other = conceptKey(r.settings.concept);
		if (concept && other) return concept === other;
		return sourceKeys(r.settings).some((k) => sources.has(k));
	};
	const others = all
		.filter((r) => r.id !== current.id && r.id !== current.parent && r.script && r.script.scenes.length > 0)
		.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	const picked = others.filter((r, i) => i < EARLIER_RECENT || sameTopic(r)).slice(0, EARLIER_MAX);
	return picked.map((r) => {
		const said = narrationSentences(r.script!);
		return {
			kind: r.kind,
			title: r.script!.title,
			...(isApproach(r.script!.approach) ? { approach: r.script!.approach } : {}),
			sameTopic: sameTopic(r),
			opening: said[0]?.text ?? "",
			ending: said.at(-1)?.text ?? "",
			example: r.script!.scenes[0]!.visual ?? "",
		};
	});
}

/** `_voice` is unused; every voice runs at NARRATION_WPM. */
export function estimateSeconds(words: number, _voice: VideoVoice): number {
	return Math.round((words / NARRATION_WPM) * 60);
}

const SCENE_NAME = /^Scene\d+_[A-Za-z0-9_]+$/;
const PART_RANK: Record<VideoScene["part"], number> = { question: 0, build: 1, example: 2, wrap: 3 };
/** Counting the segment's start and end: about 11 s full, 7 s short. */
export const BEAT_GAP_WORDS = { full: 30, short: 20 } as const;

function checkParts(scenes: readonly VideoScene[]): string | null {
	const order = "parts go question → build → example → wrap";
	for (const sc of scenes) if (!Object.hasOwn(PART_RANK, sc.part)) return `${sc.name}: part "${sc.part}" must be question, build, example or wrap.`;
	const first = scenes[0]!;
	if (first.part !== "question") return `A full video starts with a question scene (a concrete question or instance); ${first.name} is "${first.part}".`;
	for (let i = 1; i < scenes.length; i++) {
		const sc = scenes[i]!;
		const prev = scenes[i - 1]!;
		if (PART_RANK[sc.part] < PART_RANK[prev.part]) return `${sc.name} ("${sc.part}") comes after ${prev.name} ("${prev.part}"); ${order}.`;
	}
	if (!scenes.some((sc) => sc.part === "build")) return `Add a build scene after the question: ${order}.`;
	if (!scenes.some((sc) => sc.part === "example")) return `Add a worked example scene after the build: ${order}.`;
	const wrap = scenes.find((sc) => sc.part === "wrap");
	if (!wrap) return `End with a wrap scene: the opening question asked again for the viewer to answer from memory, with {${PAUSE_CUE}} after it, then the answer in one sentence (${order}).`;
	if (!wrap.segments.some((sg) => segmentCues(sg.text).includes(PAUSE_CUE))) return `${wrap.name}: the wrap asks the opening question again for the viewer to answer from memory, with {${PAUSE_CUE}} right after its question mark, then answers it in one sentence.`;
	return null;
}

function checkLegend(legend: readonly LegendEntry[] | undefined): string | null {
	const colors = LEGEND_COLORS.join(", ");
	if (!legend?.length) return `Give the video a legend: 1–7 entries, each a symbol or concept, its colour (one of ${colors}) and what it means.`;
	if (legend.length > LEGEND_COLORS.length) return `The legend has ${legend.length} entries; use at most ${LEGEND_COLORS.length} (one colour each).`;
	const names = new Set<string>();
	const used = new Map<string, string>();
	for (const [i, e] of legend.entries()) {
		const name = e.name.trim();
		if (!name) return `Legend entry ${i + 1} has no name; name the symbol or concept it colours.`;
		if (names.has(name)) return `The legend lists "${name}" twice; list each name once.`;
		names.add(name);
		if (!(LEGEND_COLORS as readonly string[]).includes(e.color)) return `Legend "${name}": colour ${e.color} isn't one of ${colors} (yellow is kept for highlights).`;
		if (used.has(e.color)) return `The legend gives ${e.color} to both "${used.get(e.color)}" and "${name}"; use each colour once.`;
		used.set(e.color, name);
		if (!e.meaning.trim()) return `Legend "${name}" has no meaning; say what it stands for.`;
	}
	return null;
}

function checkBeats(sg: VideoSegment, cues: readonly string[], short: boolean): string | null {
	if (cues.length === 0) return `${sg.key} has no {CUE} markers; put a cue at each visual moment (about one per sentence or clause) and give each one a beat.`;
	const beats = sg.beats;
	if (beats.length === 0) return `${sg.key} has no beats; give one beat per {CUE} in its text (${cues.join(", ")}), in order, each saying what happens on screen.`;
	const planned = beats.map((b) => b.cue);
	const missing = cues.find((c) => !planned.includes(c));
	if (missing !== undefined) return `${sg.key}: cue {${missing}} has no beat; add one saying what happens on screen at it.`;
	const extra = planned.find((c) => !cues.includes(c));
	if (extra !== undefined) return `${sg.key}: beat "${extra}" has no {${extra}} in the text; beats use the text's cue names (${cues.join(", ")}), without braces.`;
	const twice = planned.find((c, i) => planned.indexOf(c) !== i);
	if (twice !== undefined) return `${sg.key}: cue {${twice}} has more than one beat; give each cue exactly one.`;
	if (planned.some((c, i) => c !== cues[i])) return `${sg.key}: the beats must follow the cues' order in the text: ${cues.join(", ")}.`;
	const empty = beats.find((b) => !b.show.trim());
	if (empty) return `${sg.key}: beat {${empty.cue}} has no show; say what happens on screen at that cue.`;
	const max = short ? BEAT_GAP_WORDS.short : BEAT_GAP_WORDS.full;
	const chunks = sg.text.split(/\{[^{}]*\}/);
	for (const [i, chunk] of chunks.entries()) {
		const n = segmentWords(chunk);
		if (n <= max) continue;
		const where = i === 0 ? `from the segment's start to {${cues[0]}}` : i === cues.length ? `from {${cues[i - 1]}} to the segment's end` : `between {${cues[i - 1]}} and {${cues[i]}}`;
		return `${sg.key}: ${n} spoken words run ${where} with no beat; ${short ? "shorts" : "full videos"} keep it to ${max}. Add a {CUE} and its beat in between.`;
	}
	return null;
}

/** Null when the script fits. */
/** Every problem at once, one per line, so a single resubmit can fix them all. */
export function validateScript(script: VideoScript, s: VideoSettings, knownClaims: ReadonlySet<string>): string | null {
	if (script.scenes.length === 0) return "Write at least one scene.";
	const problems: string[] = [];
	const add = (p: string | null | false | undefined) => { if (p) problems.push(p); };
	if (!script.title.trim()) add("Give the video a title.");
	if (script.approach !== undefined && !isApproach(script.approach)) add(`approach "${script.approach}" must be one of ${APPROACH_IDS.join(", ")}.`);
	const short = s.kind === "short";
	if (!short) add(checkParts(script.scenes));
	add(checkLegend(script.legend));
	const keys = new Set<string>();
	const names = new Set<string>();
	for (const sc of script.scenes) {
		if (!SCENE_NAME.test(sc.name)) add(`Scene name "${sc.name}" must look like Scene1_Name (a Python class name).`);
		if (names.has(sc.name)) add(`Scene name ${sc.name} is used twice.`);
		names.add(sc.name);
		if (!sc.visual?.trim()) add(`${sc.name} has no visual; name the core visual this scene builds and keeps.`);
		if (!short) {
			const [lo, hi] = sc.part === "question" || sc.part === "wrap" ? [1, 3] : [3, 5];
			if (sc.segments.length < lo || sc.segments.length > hi) add(`${sc.name} has ${sc.segments.length} segments; ${sc.part} scenes use ${lo}–${hi}.`);
		}
		let pauses = 0;
		let pauseIn: string | null = null;
		for (const sg of sc.segments) {
			if (keys.has(sg.key)) add(`Segment key ${sg.key} is used twice.`);
			keys.add(sg.key);
			const cues = segmentCues(sg.text);
			const bad = cues.find((c) => !/^[A-Z0-9_]+$/.test(c));
			if (bad !== undefined) add(`${sg.key}: cue {${bad}} must be capital letters, digits and underscores.`);
			const dup = cues.find((c, i) => cues.indexOf(c) !== i);
			if (dup) add(`${sg.key}: cue ${dup} appears twice; each cue name is used once per segment.`);
			const hasPause = cues.includes(PAUSE_CUE);
			if (hasPause) pauses++;
			if (sg.edited) continue;
			if (hasPause && short) add(`${sg.key}: a short has no {${PAUSE_CUE}} and no prediction question; its steps lead straight into the answer. Remove the question, {${PAUSE_CUE}} and its beat.`);
			const n = segmentWords(sg.text);
			const [lo, hi] = short ? [20, 50] : FULL_SEGMENT_WORDS;
			if (n < lo || n > hi) add(`${sg.key} has ${n} words; ${short ? "short" : "full-video"} segments are ${lo}–${hi}.`);
			if (hasPause && !short) {
				const at = sg.text.indexOf(`{${PAUSE_CUE}}`);
				if (!sg.text.slice(0, at).trimEnd().endsWith("?")) add(`${sg.key}: {${PAUSE_CUE}} must come right after a question mark ("…which way does it roll? {${PAUSE_CUE}}"); move it there or remove it.`);
				pauseIn ??= sg.key;
			}
			if (bad === undefined && !dup) add(checkBeats(sg, cues, short));
		}
		if (!short && pauses > 2 && pauseIn) add(`${sc.name} has ${pauses} {${PAUSE_CUE}} cues; use at most two per scene (a prediction and a recall question): remove the one in ${pauseIn} (and its beat).`);
	}
	const unknown = [...new Set(script.claims.filter((c) => !knownClaims.has(c)))];
	if (unknown.length) add(`unknown claim id${unknown.length > 1 ? "s" : ""} ${unknown.join(", ")}; use only ids from the claim list.`);
	const total = scriptWords(script);
	if (short) {
		if (total > SHORT_MAX_WORDS) add(`The script has ${total} words; a short has at most ${SHORT_MAX_WORDS}.`);
	} else {
		const target = wordTarget(s);
		if (Math.abs(total - target) / target > 0.15) add(`The script has ${total} words; aim for ${target} (within 15 %).`);
	}
	return problems.length ? problems.join("\n") : null;
}

/** video_utils.tts.generate_and_save input, in script order. */
export function ttsScenes(script: Pick<VideoScript, "scenes">): Record<string, { segments: Record<string, string> }> {
	const out: Record<string, { segments: Record<string, string> }> = {};
	for (const sc of script.scenes) out[sc.name] = { segments: Object.fromEntries(sc.segments.map((sg) => [sg.key, sg.text])) };
	return out;
}

type SceneTiming = { scene_duration?: number; segments?: Record<string, { duration?: number; sentences?: { text: string; start: number; end: number }[] }> };

function sceneTimings(durations: unknown, script: Pick<VideoScript, "scenes">): { scene: VideoScene; start: number; timing: SceneTiming }[] | null {
	if (!durations || typeof durations !== "object") return null;
	const d = durations as Record<string, SceneTiming>;
	const out: { scene: VideoScene; start: number; timing: SceneTiming }[] = [];
	let t = 0;
	for (const scene of script.scenes) {
		const timing = d[scene.name];
		if (!timing || typeof timing.scene_duration !== "number") return null;
		out.push({ scene, start: t, timing });
		t += timing.scene_duration;
	}
	return out;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Empty before narration exists. */
export function chaptersFrom(durations: unknown, script: Pick<VideoScript, "scenes">): { title: string; start: number }[] {
	return sceneTimings(durations, script)?.map(({ scene, start }) => ({ title: scene.title, start: round3(start) })) ?? [];
}

export function transcriptFrom(durations: unknown, script: Pick<VideoScript, "scenes">): { text: string; start: number; end: number }[] {
	const scenes = sceneTimings(durations, script);
	if (!scenes) return [];
	const meta = (durations as { meta?: { segment_gap?: number } }).meta;
	const gap = typeof meta?.segment_gap === "number" ? meta.segment_gap : 0.5;
	const out: { text: string; start: number; end: number }[] = [];
	for (const { scene, start, timing } of scenes) {
		let t = start;
		scene.segments.forEach((sg, i) => {
			const seg = timing.segments?.[sg.key];
			if (i > 0) t += gap;
			for (const s of seg?.sentences ?? []) out.push({ text: s.text, start: round3(t + s.start), end: round3(t + s.end) });
			t += seg?.duration ?? 0;
		});
	}
	return out;
}

function isFile(v: unknown): v is VideoFile {
	if (!v || typeof v !== "object") return false;
	const f = v as VideoFile;
	return typeof f.id === "string" && /^[a-z0-9_-]{6,64}$/i.test(f.id) && typeof f.name === "string" && ["pdf", "pptx", "text"].includes(f.kind)
		&& Number.isFinite(f.pages) && Number.isFinite(f.bytes);
}

function parseSource(v: unknown): VideoSource | null {
	if (!v || typeof v !== "object") return null;
	const r = v as Record<string, unknown>;
	const label = typeof r.label === "string" ? r.label.trim().slice(0, 200) : "";
	if (r.kind === "lesson" && typeof r.chatId === "string" && /^[A-Za-z0-9_-]+$/.test(r.chatId)) return { kind: "lesson", label: label || "Lesson", chatId: r.chatId };
	if (r.kind === "claims" && Array.isArray(r.claimIds)) {
		const ids = r.claimIds.filter((x): x is string => typeof x === "string").slice(0, 400);
		return ids.length ? { kind: "claims", label: label || "Claims", claimIds: ids } : null;
	}
	if (r.kind === "file" && isFile(r.file)) return { kind: "file", label: label || r.file.name, file: r.file };
	return null;
}

const nearestPreset = (m: unknown) => {
	const n = typeof m === "number" && Number.isFinite(m) ? m : 12;
	return LENGTH_PRESETS.reduce((best, p) => (Math.abs(p - n) < Math.abs(best - n) ? p : best), LENGTH_PRESETS[0] as number);
};

/** A video needs something to be made from: a source, or for a short, just its concept. */
export const hasVideoMaterial = (s: Pick<VideoSettings, "kind" | "sources" | "concept">) => s.sources.length > 0 || (s.kind === "short" && s.concept.trim() !== "");

export function parseVideoSettings(raw: unknown): { ok: true; settings: VideoSettings } | { ok: false; error: string } {
	if (!raw || typeof raw !== "object") return { ok: false, error: "Send the video settings." };
	const r = raw as Record<string, unknown>;
	const kind: VideoKind = r.kind === "short" ? "short" : "full";
	const sources = (Array.isArray(r.sources) ? r.sources : []).map(parseSource).filter((s): s is VideoSource => s !== null).slice(0, 12);
	const concept = typeof r.concept === "string" ? r.concept.trim().slice(0, 300) : "";
	if (!hasVideoMaterial({ kind, sources, concept })) return { ok: false, error: kind === "short" ? "Name the concept, or add a lesson, some claims or notes to make it from." : "Add a lesson, some claims or notes to make it from." };
	const voice: VideoVoice = VIDEO_VOICES.includes(r.voice as KokoroVoice) || (typeof r.voice === "string" && cloneVoiceId(r.voice)) ? (r.voice as VideoVoice) : DEFAULT_VOICE;
	return {
		ok: true,
		settings: {
			kind,
			sources,
			minutes: kind === "short" ? 1 : nearestPreset(r.minutes),
			voice,
			review: r.review !== false,
			concept,
		},
	};
}

export function videoSummary(r: VideoRecord): VideoSummary {
	return {
		id: r.id, title: r.title, kind: r.kind, status: r.status, step: r.step,
		...(r.progress ? { progress: r.progress } : {}),
		...(r.durationSeconds !== undefined ? { durationSeconds: r.durationSeconds } : {}),
		createdAt: r.createdAt, updatedAt: r.updatedAt,
	};
}

export function slugify(title: string): string {
	const s = title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 24).replace(/_+$/g, "");
	return s || "video";
}
