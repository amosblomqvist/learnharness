import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import type { VoiceSummary } from "../core/videos.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "../store/atomic-write.ts";
import { toolPaths } from "./own-tools.ts";
import { runtimePaths } from "./runtime/paths.ts";
import { runtimeStatus } from "./runtime/setup.ts";
import { killTree, toolsRoot } from "./video-sandbox.ts";
import { mediaSeconds, runFfmpeg, serverEnv } from "./video-media.ts";

// Only the speaker fingerprint is kept; the uploaded clip and its WAV are deleted whatever happens.

export type { VoiceSummary };
export type SavedVoice = VoiceSummary & { embedding: number[] };

export class VoiceInputError extends Error {}
// A tool problem, not the clip's fault.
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
const CONVERT_SECONDS = MAX_SECONDS + 1;
const ID = /^[a-z0-9-]{1,64}$/;
const AUDIO_EXT = new Set([".mp3", ".wav", ".m4a"]);

type Tools = "ready" | "not-ready" | "unsupported";

export function voiceTools(): Tools {
	const s = runtimeStatus();
	if (!s.supported) return "unsupported";
	return s.stage.voice === "ready" ? "ready" : "not-ready";
}

async function convertUpload(input: string, output: string): Promise<boolean> {
	const r = await runFfmpeg(["-nostdin", "-v", "error", "-y", "-i", input, "-vn", "-ac", "1", "-ar", "44100", "-c:a", "pcm_s16le", "-t", String(CONVERT_SECONDS), output], { timeoutMs: 120_000 });
	return r.code === 0;
}

const voicesDir = () => path.join(/* turbopackIgnore: true */ PATHS.data, "voices");
const tmpRoot = () => path.join(/* turbopackIgnore: true */ PATHS.data, "tmp");
const voiceFile = (id: string) => path.join(voicesDir(), `${id}.json`);

// globalThis: Next dev gives each route its own module copy, and one route's sweep must never
// remove another's folder.
type VoicesGlobal = { active: Set<string>; swept: boolean };
const g = globalThis as typeof globalThis & { __jltVoices?: VoicesGlobal };
const V = (g.__jltVoices ??= { active: new Set(), swept: false });

// Removes upload folders a killed process left behind.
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
		const { id, name, embedding, createdAt } = v; // older files also carry consentedAt, which is dropped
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

export function listVoices(): VoiceSummary[] {
	sweepOnce();
	return allVoices().map(summary);
}

export function getVoice(id: string): SavedVoice | null {
	sweepOnce();
	return ID.test(id) ? readVoice(voiceFile(id)) : null;
}

export function deleteVoice(id: string): boolean {
	if (!getVoice(id)) return false;
	fs.rmSync(voiceFile(id), { force: true });
	removeLeftoverTemps(voiceFile(id));
	return true;
}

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

export async function addVoice(o: { name: string; bytes: Uint8Array; filename: string }): Promise<VoiceSummary> {
	sweepTemps();
	const name = o.name.trim();
	if (!name) throw new VoiceInputError("Give the voice a name.");
	if (name.length > MAX_NAME) throw new VoiceInputError(`Use a name of up to ${MAX_NAME} characters.`);
	checkRoom(name);
	const tools = voiceTools();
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
		if (!(await convertUpload(upload, wav))) throw new VoiceInputError("That file isn't audio we can read.");
		const seconds = await mediaSeconds(wav);
		if (!(seconds > 0)) throw new VoiceInputError("That file isn't audio we can read.");
		// A "60-second" export that measures 60.04 s still counts as 60.
		const tenths = Math.round(seconds * 10) / 10;
		if (tenths < MIN_SECONDS || tenths > MAX_SECONDS) throw new VoiceInputError(`Use a clip between ${MIN_SECONDS} and ${MAX_SECONDS} seconds.`);
		try {
			embedding = await embedWithZonos(wav, tmp);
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
