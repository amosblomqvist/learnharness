import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "../store/atomic-write.ts";
import { toolPaths } from "./own-tools.ts";
import { runtimePaths } from "./runtime/paths.ts";
import { runtimeStatus } from "./runtime/setup.ts";
import { killTree, toolsRoot } from "./video-sandbox.ts";
import { mediaDeps, serverEnv } from "./video-media.ts";

/**
 * Cloned voices (ZONOS3-Mini): each is only a 192-number fingerprint (speaker embedding),
 * kept in `<data>/voices/<id>.json`. The uploaded clip and its converted WAV live in a temp
 * folder under `<data>/tmp` while the fingerprint is made, and are deleted whatever happens.
 */

export type SavedVoice = { id: string; name: string; embedding: number[]; createdAt: string };
export type VoiceSummary = Omit<SavedVoice, "embedding">;

export class VoiceInputError extends Error {}
/** The fingerprint couldn't be made (a tool problem, not the clip's length or format): the route answers 500. */
export class VoiceEmbedError extends Error {
	constructor(cause: unknown) {
		super("Couldn't make a voice from that clip. Try another clip.", { cause });
	}
}

export const MAX_VOICES = 4;
const MAX_NAME = 30;
const MIN_SECONDS = 10;
const MAX_SECONDS = 60;
const EMBEDDING_LENGTH = 192;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
/** Conversion stops a little past the limit, so a long upload never makes a long WAV. */
const CONVERT_SECONDS = MAX_SECONDS + 1;
const ID = /^[a-z0-9-]{1,64}$/;
const AUDIO_EXT = new Set([".mp3", ".wav", ".m4a"]);

type Tools = "ready" | "not-ready" | "unsupported";

/** Test seams. */
export const voiceDeps = {
	dataDir: (): string => PATHS.data,
	/** Whether the voice tools can be used here. */
	tools: (): Tools => {
		const s = runtimeStatus();
		if (!s.supported) return "unsupported";
		return s.stage.voice === "ready" ? "ready" : "not-ready";
	},
	/** The upload as a 44.1 kHz mono WAV (the runtime's ffmpeg); false when ffmpeg can't read it. */
	convert: async (input: string, output: string): Promise<boolean> => {
		const r = await mediaDeps.ffmpeg(["-nostdin", "-v", "error", "-y", "-i", input, "-vn", "-ac", "1", "-ar", "44100", "-c:a", "pcm_s16le", "-t", String(CONVERT_SECONDS), output], { timeoutMs: 120_000 });
		return r.code === 0;
	},
	/** Seconds of audio (ffprobe); 0 when it can't be read. */
	probe: (file: string): Promise<number> => mediaDeps.probe(file),
	/** The fingerprint, from the Voice clone Python and model (python/video_utils/zonos_embed.py). */
	embed: (wav: string, tmpDir: string): Promise<number[]> => embedWithZonos(wav, tmpDir),
};

const voicesDir = () => path.join(voiceDeps.dataDir(), "voices");
const tmpRoot = () => path.join(voiceDeps.dataDir(), "tmp");
const voiceFile = (id: string) => path.join(voicesDir(), `${id}.json`);

// The temp folders of adds in progress, on globalThis: Next dev gives each route its own module
// instances (the jobs.ts lesson), and one route's sweep must never remove another's folder.
type VoicesGlobal = { active: Set<string>; swept: boolean };
const g = globalThis as typeof globalThis & { __jltVoices?: VoicesGlobal };
const V = (g.__jltVoices ??= { active: new Set(), swept: false });

/** Removes the upload folders a killed process left in `<data>/tmp` (every voice-* folder no add here is using). */
function sweepTemps(): void {
	V.swept = true;
	let names: string[];
	try { names = fs.readdirSync(tmpRoot()); } catch { return; }
	for (const n of names) {
		const p = path.join(tmpRoot(), n);
		if (!n.startsWith("voice-") || V.active.has(p)) continue;
		try { fs.rmSync(p, { recursive: true, force: true }); } catch (error) { console.warn(`[voices] could not remove ${p}:`, error); }
	}
}
/** Once per server process, on the first use of the voices. */
const sweepOnce = () => { if (!V.swept) sweepTemps(); };

function isVoice(v: unknown): v is SavedVoice {
	const o = v as Partial<SavedVoice> | null;
	return !!o && typeof o.id === "string" && ID.test(o.id) && typeof o.name === "string" && typeof o.createdAt === "string"
		&& Array.isArray(o.embedding) && o.embedding.length === EMBEDDING_LENGTH && o.embedding.every((n) => typeof n === "number" && Number.isFinite(n));
}

function readVoice(file: string): SavedVoice | null {
	try {
		const v: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
		if (!isVoice(v) || file !== voiceFile(v.id)) return null;
		const { id, name, embedding, createdAt } = v; // files from before the owner dropped the consent box also carry consentedAt
		return { id, name, embedding, createdAt };
	} catch {
		return null;
	}
}

function allVoices(): SavedVoice[] {
	let names: string[];
	try { names = fs.readdirSync(voicesDir()); } catch { return []; }
	return names
		.filter((n) => n.endsWith(".json"))
		.map((n) => readVoice(path.join(voicesDir(), n)))
		.filter((v): v is SavedVoice => v !== null)
		.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

const summary = ({ id, name, createdAt }: SavedVoice): VoiceSummary => ({ id, name, createdAt });

/** The saved voices, oldest first, without their fingerprints. */
export function listVoices(): VoiceSummary[] {
	sweepOnce();
	return allVoices().map(summary);
}

export function getVoice(id: string): SavedVoice | null {
	sweepOnce();
	return ID.test(id) ? readVoice(voiceFile(id)) : null;
}

/** Deletes the voice's file (its fingerprint is gone for good); false when there is none. */
export function deleteVoice(id: string): boolean {
	if (!getVoice(id)) return false;
	fs.rmSync(voiceFile(id), { force: true });
	removeLeftoverTemps(voiceFile(id));
	return true;
}

/** Refuses a fifth voice, or a name already used (in any case). */
function checkRoom(name: string): void {
	const voices = allVoices();
	if (voices.length >= MAX_VOICES) throw new VoiceInputError(`You can keep up to ${MAX_VOICES} voices. Delete one first.`);
	const same = voices.find((v) => v.name.toLowerCase() === name.toLowerCase());
	if (same) throw new VoiceInputError(`You already have a voice called ${same.name}.`);
}

function newId(name: string): string {
	const slug = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "voice";
	return `${slug}-${randomBytes(3).toString("hex")}`;
}

/** Makes a voice from a 10–60 s clip: only its fingerprint is kept. */
export async function addVoice(o: { name: string; bytes: Uint8Array; filename: string }): Promise<VoiceSummary> {
	sweepTemps();
	const name = o.name.trim();
	if (!name) throw new VoiceInputError("Give the voice a name.");
	if (name.length > MAX_NAME) throw new VoiceInputError(`Use a name of up to ${MAX_NAME} characters.`);
	checkRoom(name);
	const tools = voiceDeps.tools();
	if (tools === "unsupported") throw new VoiceInputError("Cloned voices need a Mac with Apple silicon.");
	if (tools !== "ready") throw new VoiceInputError("Voice tools aren't set up yet.");
	if (o.bytes.byteLength === 0) throw new VoiceInputError("That file isn't audio we can read.");
	if (o.bytes.byteLength > MAX_UPLOAD_BYTES) throw new VoiceInputError("That file is over 25 MB.");

	fs.mkdirSync(tmpRoot(), { recursive: true });
	const tmp = fs.mkdtempSync(path.join(tmpRoot(), "voice-"));
	V.active.add(tmp);
	let embedding: number[];
	try {
		const ext = path.extname(o.filename).toLowerCase();
		const upload = path.join(tmp, `upload${AUDIO_EXT.has(ext) ? ext : ""}`);
		const wav = path.join(tmp, "clip.wav");
		fs.writeFileSync(upload, o.bytes);
		if (!(await voiceDeps.convert(upload, wav))) throw new VoiceInputError("That file isn't audio we can read.");
		const seconds = await voiceDeps.probe(wav);
		if (!(seconds > 0)) throw new VoiceInputError("That file isn't audio we can read.");
		// Tenths: a "60-second" export that measures 60.04 s still counts as 60.
		const tenths = Math.round(seconds * 10) / 10;
		if (tenths < MIN_SECONDS || tenths > MAX_SECONDS) throw new VoiceInputError(`Use a clip between ${MIN_SECONDS} and ${MAX_SECONDS} seconds.`);
		try {
			embedding = await voiceDeps.embed(wav, tmp);
		} catch (error) {
			throw new VoiceEmbedError(error);
		}
		if (embedding.length !== EMBEDDING_LENGTH || !embedding.every((n) => Number.isFinite(n))) throw new VoiceEmbedError(new Error(`a fingerprint of ${embedding.length} numbers`));
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
		V.active.delete(tmp);
	}

	checkRoom(name); // another add may have landed meanwhile
	const voice: SavedVoice = { id: newId(name), name, embedding, createdAt: new Date().toISOString() };
	fs.mkdirSync(voicesDir(), { recursive: true });
	writeFileAtomicSync(voiceFile(voice.id), `${JSON.stringify(voice)}\n`);
	return summary(voice);
}

// ─── The fingerprint ─────────────────────────────────────────────────────

/** Runs zonos_embed.py with the Voice clone Python: no secrets, offline, its caches in the runtime
 *  (ZONOS3_MLX_CACHE) and its own temp files in `tmpDir`, decoding with the runtime's ffmpeg. */
function embedWithZonos(wav: string, tmpDir: string): Promise<number[]> {
	const tools = toolPaths();
	const script = path.join(toolsRoot(), "video_utils", "zonos_embed.py");
	const env: NodeJS.ProcessEnv = {
		...serverEnv(),
		ZONOS3_MLX_CACHE: path.join(runtimePaths().cache, "zonos3-mlx"),
		ZONOS3_FFMPEG: tools.ffmpeg,
		TMPDIR: tmpDir,
	};
	return new Promise((resolve, reject) => {
		const child = spawn(/* turbopackIgnore: true */ tools.zonosPython, ["-I", "-B", script, path.join(tools.zonosModel, "spk-encoder.gguf"), wav], { cwd: tmpDir, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8").on("data", (c: string) => { stdout = (stdout + c).slice(-100_000); });
		child.stderr.setEncoding("utf8").on("data", (c: string) => { stderr = (stderr + c).slice(-20_000); });
		const timer = setTimeout(() => killTree(child), 180_000);
		child.on("error", (e) => { clearTimeout(timer); reject(new Error(`Couldn't make the voice fingerprint: ${e.message}`)); });
		child.on("close", (code) => {
			clearTimeout(timer);
			const last = (s: string) => s.trim().split("\n").filter(Boolean).at(-1) ?? "";
			if (code !== 0) return reject(new Error(`Couldn't make the voice fingerprint: ${last(stderr) || `exit ${code}`}`));
			try {
				const v: unknown = JSON.parse(last(stdout));
				if (!Array.isArray(v) || !v.every((n) => typeof n === "number")) throw new Error("not a list of numbers");
				resolve(v as number[]);
			} catch (e) {
				reject(new Error(`Couldn't make the voice fingerprint: ${e instanceof Error ? e.message : String(e)}`));
			}
		});
	});
}
