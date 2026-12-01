/**
 * Videos (Just Learn Things, project 3): explainer videos and vertical
 * shorts, rebuilt from the owner's /notes-to-video skill. The record shapes
 * and the pure rules: time split, word targets, script checks, and reading
 * chapters and the transcript out of video_utils' durations.json.
 */
import type { JobUsage } from "./contracts/jobs.ts";

export type VideoKind = "full" | "short";
export type VideoStatus = "writing" | "review" | "queued" | "making" | "ready" | "failed" | "stopped";
export type VideoStep = "sources" | "script" | "review" | "narration" | "code" | "layout" | "render" | "join" | "captions";
export const VIDEO_STEPS: readonly VideoStep[] = ["sources", "script", "review", "narration", "code", "layout", "render", "join", "captions"];

export type KokoroVoice = "am_puck" | "af_heart";
/** A Kokoro voice, or a cloned voice (ZONOS3-Mini) by its id in the voice store. */
export type VideoVoice = KokoroVoice | `clone:${string}`;
export const VIDEO_VOICES: readonly KokoroVoice[] = ["am_puck", "af_heart"];
export const VOICE_LABEL: Record<KokoroVoice, string> = { am_puck: "Kokoro, male", af_heart: "Kokoro, female" };
/** Words per minute including gaps (the skill's Step 2a table). */
export const VOICE_WPM: Record<KokoroVoice, number> = { am_puck: 158, af_heart: 164 };
/** Cloned voices: about 160 words a minute; the post-narration calibration corrects drift. */
const CLONE_WPM = 160;
const CLONE_VOICE = /^clone:([a-z0-9-]{1,64})$/;

/** The voice id of a cloned voice (`clone:<id>`); null for a Kokoro voice. */
export function cloneVoiceId(voice: string): string | null {
	return CLONE_VOICE.exec(voice)?.[1] ?? null;
}
/** The refusal for a cloned voice that no longer exists. */
export const deletedVoiceMessage = (name?: string): string => (name ? `The voice "${name}" was deleted. Pick another voice.` : "That voice was deleted. Pick another voice.");
const voiceWpm = (voice: VideoVoice): number => VOICE_WPM[voice as KokoroVoice] ?? CLONE_WPM;
/** A saved cloned voice as the browser sees it (the fingerprint stays on the server). */
export type VoiceSummary = { id: string; name: string; createdAt: string };
/** What a video's voice is called: Kokoro's label, or a cloned voice's name (null if it has none stored). */
export function voiceLabel(s: { voice: VideoVoice; voiceName?: string }): string | null {
	return VOICE_LABEL[s.voice as KokoroVoice] ?? s.voiceName ?? null;
}

/** Every video (owner): 1080p at 30 fps, captions burned in plus an .srt. No choices. */
export const VIDEO_FPS = 30;
export const LENGTH_PRESETS = [5, 8, 12, 15, 20, 25, 30] as const;
/** The skill's short: under a minute, about 150–160 words. */
export const SHORT_WORD_TARGET = 155;
export const SHORT_MAX_WORDS = 160;
export const LAYOUT_ROUNDS = 6;

/** How many scenes to render at once (owner: "use whatever's fastest").
 *  Manim draws on one core and pipes frames to an ffmpeg that uses another,
 *  so about one scene per two cores, with ~2 GB of memory each, at most five. */
export function renderSlots(cores: number, memoryBytes: number): number {
	return Math.max(1, Math.min(5, Math.floor(cores / 2), Math.floor(memoryBytes / 2 ** 31)));
}

/** Run `fn` over `items`, at most `limit` at a time. Every started call is
 *  allowed to finish; then the first error (if any) is thrown. */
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
	/** A cloned voice's name when the video was made, for the message if the voice is deleted later. */
	voiceName?: string;
	/** Approve the script before it renders. */
	review: boolean;
	/** Shorts: the concept to build it on (optional). */
	concept: string;
}

export interface VideoSegment {
	key: string;
	/** Narration with {CUE} markers. */
	text: string;
	/** What the picture does during this segment. */
	onScreen: string;
	/** The owner changed it: kept word for word from now on. */
	edited?: boolean;
}

export interface VideoScene {
	/** The Manim class name (Scene1_Why). */
	name: string;
	title: string;
	part: "concepts" | "example";
	segments: VideoSegment[];
}

export interface VideoScript {
	title: string;
	slug: string;
	scenes: VideoScene[];
	/** The Python check's output for the worked example's numbers. */
	check: string;
	/** Claim ids the video covers. */
	claims: string[];
	/** Words the narrator may misread, with how they sound ("nah kah moo rah"). */
	pronunciations?: { word: string; sayLike: string }[];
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
}

/** The skill's project folder for one video (all absolute paths). */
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

/** Everything a video is made from, as the writer reads it. */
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

/** The skill's split: ~15 % motivation, ~33 % worked example, 1 min wrap, concepts the rest. */
export function allocation(minutes: number): { motivation: number; concepts: number; example: number; wrap: number } {
	const motivation = Math.max(1, Math.round(minutes * 0.15));
	const example = Math.round(minutes * 0.33);
	const wrap = 1;
	return { motivation, concepts: Math.max(1, minutes - motivation - example - wrap), example, wrap };
}

/** A short's rewrite target: the usual one, or fewer words when this voice's measured pace would run past a minute. */
export function shortRewriteTarget(measuredWpm: number): number {
	return Math.min(SHORT_WORD_TARGET, Math.floor((57 * measuredWpm) / 60));
}
export function wordTarget(s: Pick<VideoSettings, "kind" | "minutes" | "voice">): number {
	return s.kind === "short" ? SHORT_WORD_TARGET : Math.round(s.minutes * voiceWpm(s.voice));
}

const CUE = /\{([^{}]*)\}/g;

/** Spoken words in a narration line; {CUE} markers don't count. */
export function segmentWords(text: string): number {
	return text.replace(CUE, " ").split(/\s+/).filter(Boolean).length;
}

export function scriptWords(script: Pick<VideoScript, "scenes">): number {
	return script.scenes.reduce((n, sc) => n + sc.segments.reduce((m, sg) => m + segmentWords(sg.text), 0), 0);
}

export function estimateSeconds(words: number, voice: VideoVoice): number {
	return Math.round((words / voiceWpm(voice)) * 60);
}

const SCENE_NAME = /^Scene\d+_[A-Za-z0-9_]+$/;

/** Checks a script against the skill's rules; null when it fits. */
export function validateScript(script: VideoScript, s: VideoSettings, knownClaims: ReadonlySet<string>): string | null {
	if (!script.title.trim()) return "Give the video a title.";
	if (script.scenes.length === 0) return "Write at least one scene.";
	const short = s.kind === "short";
	const keys = new Set<string>();
	const names = new Set<string>();
	for (const sc of script.scenes) {
		if (!SCENE_NAME.test(sc.name)) return `Scene name "${sc.name}" must look like Scene1_Name (a Python class name).`;
		if (names.has(sc.name)) return `Scene name ${sc.name} is used twice.`;
		names.add(sc.name);
		if (!short && (sc.segments.length < 3 || sc.segments.length > 5)) return `${sc.name} has ${sc.segments.length} segments; full videos use 3–5 per scene.`;
		for (const sg of sc.segments) {
			if (keys.has(sg.key)) return `Segment key ${sg.key} is used twice.`;
			keys.add(sg.key);
			const cues = [...sg.text.matchAll(CUE)].map((m) => m[1]!);
			const bad = cues.find((c) => !/^[A-Z0-9_]+$/.test(c));
			if (bad !== undefined) return `${sg.key}: cue {${bad}} must be capital letters, digits and underscores.`;
			const dup = cues.find((c, i) => cues.indexOf(c) !== i);
			if (dup) return `${sg.key}: cue ${dup} appears twice; each cue name is used once per segment.`;
			if (sg.edited) continue; // the owner's words are theirs
			const n = segmentWords(sg.text);
			const [lo, hi] = short ? [20, 50] : [60, 100];
			if (n < lo || n > hi) return `${sg.key} has ${n} words; ${short ? "short" : "full-video"} segments are ${lo}–${hi}.`;
		}
	}
	const unknown = script.claims.find((c) => !knownClaims.has(c));
	if (unknown) return `unknown claim id ${unknown}; use only ids from the claim list.`;
	const total = scriptWords(script);
	if (short) {
		if (total > SHORT_MAX_WORDS) return `The script has ${total} words; a short has at most ${SHORT_MAX_WORDS}.`;
		return null;
	}
	const target = wordTarget(s);
	if (Math.abs(total - target) / target > 0.15) return `The script has ${total} words; aim for ${target} (within 15 %).`;
	return null;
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

/** One chapter per scene, starting where its audio starts. Empty before narration exists. */
export function chaptersFrom(durations: unknown, script: Pick<VideoScript, "scenes">): { title: string; start: number }[] {
	return sceneTimings(durations, script)?.map(({ scene, start }) => ({ title: scene.title, start: round3(start) })) ?? [];
}

/** Every spoken sentence with its time in the finished video. */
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

export function parseVideoSettings(raw: unknown): { ok: true; settings: VideoSettings } | { ok: false; error: string } {
	if (!raw || typeof raw !== "object") return { ok: false, error: "Send the video settings." };
	const r = raw as Record<string, unknown>;
	const kind: VideoKind = r.kind === "short" ? "short" : "full";
	const sources = (Array.isArray(r.sources) ? r.sources : []).map(parseSource).filter((s): s is VideoSource => s !== null).slice(0, 12);
	if (sources.length === 0) return { ok: false, error: "Add a lesson, some claims or notes to make it from." };
	const voice: VideoVoice = VIDEO_VOICES.includes(r.voice as KokoroVoice) || (typeof r.voice === "string" && cloneVoiceId(r.voice)) ? (r.voice as VideoVoice) : "am_puck";
	return {
		ok: true,
		settings: {
			kind,
			sources,
			minutes: kind === "short" ? 1 : nearestPreset(r.minutes),
			voice,
			review: r.review !== false,
			concept: typeof r.concept === "string" ? r.concept.trim().slice(0, 300) : "",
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

/** The skill's project slug: short, lowercase, filename-safe. */
export function slugify(title: string): string {
	const s = title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 24).replace(/_+$/g, "");
	return s || "video";
}
