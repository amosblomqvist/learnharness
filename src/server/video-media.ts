import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { VIDEO_FPS, cloneVoiceId, deletedVoiceMessage, ttsScenes, type VideoScript, type VideoSettings } from "../core/videos.ts";
import { pronunciationsFor } from "../core/pronunciations.ts";
import { plainFileInside, type ProjectPaths } from "../store/videos.ts";
import { HEADER_BLOCK, sceneHeader } from "../agent/video/coder.ts";
import { runtimePaths } from "./runtime/paths.ts";
import { ownEspeakData, ownSandbox, ownVoiceHome, toolEnv, toolPaths } from "./own-tools.ts";
import { killTree, runSandboxed, toolsRoot, withoutSecrets, type SandboxResult } from "./video-sandbox.ts";
import { videoPython } from "./video-tools.ts";
import { getVoice, voiceDeps } from "./voices.ts";

/** Give a scene file today's `header` when its fixed header block (the file's start) differs:
 *  old projects' headers point at a tools folder in the home folder that the app no longer uses.
 *  Only that exact block is replaced; a file without it, or that is no plain file inside `dir`,
 *  is left alone. The new text goes to a fresh file beside it that is renamed over the old one,
 *  so a crash never leaves the model's code half-written. */
export function rewriteSceneHeader(file: string, header: string, dir = path.dirname(file)): void {
	const real = plainFileInside(file, dir);
	if (!real) return;
	let text: string;
	let mode: number;
	let fd: number;
	try { fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); } catch { return; }
	try {
		const st = fs.fstatSync(fd);
		if (!st.isFile()) return;
		mode = st.mode & 0o777;
		text = fs.readFileSync(fd, "utf8");
	} finally {
		fs.closeSync(fd);
	}
	const block = HEADER_BLOCK.exec(text)?.[0];
	if (block === undefined || block === header) return;
	const tmp = path.join(path.dirname(real), `.${path.basename(real)}.${process.pid}.${Date.now()}.tmp`);
	try {
		fs.writeFileSync(tmp, `${header}${text.slice(block.length)}`, { flag: "wx", mode });
		// Still the same plain file inside `dir`: never rename over something swapped in meanwhile.
		if (plainFileInside(real, dir) !== real) return;
		fs.renameSync(tmp, real);
	} finally {
		fs.rmSync(tmp, { force: true });
	}
}

/**
 * The mechanical steps of a video (project 3), through the skill's own
 * video_utils: narration (Kokoro, or a cloned voice with ZONOS3-Mini), rendering (sandboxed Manim), joining
 * (ffmpeg) and captions (always on, burned in,
 * in CMU Concrete — the lessons' academic font — with an .srt alongside).
 */

export type RunOpts = { cwd?: string; input?: string; signal?: AbortSignal; onChild?(c: ChildProcess): void; timeoutMs?: number; env?: Record<string, string> };
type RunResult = Pick<SandboxResult, "code" | "stdout" | "stderr">;

function run(cmd: string, args: string[], o: RunOpts, env: NodeJS.ProcessEnv): Promise<RunResult> {
	return new Promise((resolve) => {
		// Its own process group, so Stop also ends what it starts (ffmpeg inside the caption program, LaTeX…).
		const child = spawn(cmd, args, { cwd: o.cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: true });
		o.onChild?.(child);
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8").on("data", (c: string) => { stdout = (stdout + c).slice(-100_000); });
		child.stderr.setEncoding("utf8").on("data", (c: string) => { stderr = (stderr + c).slice(-100_000); });
		const kill = () => killTree(child);
		o.signal?.addEventListener("abort", kill, { once: true });
		const timer = o.timeoutMs ? setTimeout(kill, o.timeoutMs) : undefined;
		child.on("error", (e) => { clearTimeout(timer); resolve({ code: null, stdout, stderr: `${stderr}\n${e.message}` }); });
		child.on("close", (code) => { clearTimeout(timer); o.signal?.removeEventListener("abort", kill); resolve({ code, stdout, stderr }); });
		child.stdin.end(o.input ?? "");
	});
}

/** Server-owned processes: no secrets, the user's own tools then the runtime's, the runtime's
 *  caches, and Hugging Face offline, so Kokoro loads its pinned snapshot and never fetches or moves refs. */
export const serverEnv = (): NodeJS.ProcessEnv => ({ ...toolEnv(withoutSecrets(process.env) as NodeJS.ProcessEnv), HF_HUB_OFFLINE: "1", PYTHONDONTWRITEBYTECODE: "1" });

export const mediaDeps = {
	/** The app's own Python: always isolated (-I), so nothing in its working folder is ever imported,
	 *  and writing no bytecode (-B; -I ignores PYTHONDONTWRITEBYTECODE), so python/video_utils stays clean. */
	python: (args: string[], o: RunOpts): Promise<RunResult> => run(videoPython(), ["-B", ...(args[0] === "-I" ? args : ["-I", ...args])], o, { ...serverEnv(), ...o.env }),
	/** The Voice clone Python (ZONOS3-Mini and mlx-whisper), isolated and writing no bytecode like the app's,
	 *  with ZONOS3's tokenizer cache in the runtime (it would otherwise write ~/.cache/zonos3-mlx). */
	zonosPython: (args: string[], o: RunOpts): Promise<RunResult> => run(toolPaths().zonosPython, ["-B", ...args], o, { ...serverEnv(), ZONOS3_MLX_CACHE: path.join(runtimePaths().cache, "zonos3-mlx"), ...o.env }),
	ffmpeg: (args: string[], o: RunOpts): Promise<RunResult> => run(toolPaths().ffmpeg, args, o, serverEnv()),
	sandboxed: runSandboxed,
	/** A media file's length in seconds (ffprobe); 0 when it can't be read. */
	probe: async (file: string): Promise<number> => {
		const r = await run(toolPaths().ffprobe, ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file], { timeoutMs: 30_000 }, serverEnv());
		const n = Number(r.stdout.trim());
		return Number.isFinite(n) ? n : 0;
	},
	/** The video env's espeak-ng data (espeakng_loader's copy), which Kokoro's misaki uses for unknown words.
	 *  Your own Video Python's is where its check found it. */
	espeakData: (): string => {
		if (toolPaths().own.videoPython) {
			const data = ownEspeakData();
			if (!data) throw new Error("Your Video Python no longer works: can't import espeakng_loader");
			return data;
		}
		const lib = path.join(runtimePaths().videoEnv, "lib");
		const py = fs.readdirSync(lib).find((n) => /^python3\.\d+$/.test(n)) ?? "python3.12";
		return path.join(lib, py, "site-packages", "espeakng_loader", "espeak-ng-data");
	},
	/** The folder holding CMU Concrete's OTF files (cm-unicode, in the TeX in use). */
	captionFontsDir: (): string => {
		const p = runtimePaths();
		const fallback = path.join(p.texRoot, "texmf-dist", "fonts", "opentype", "public", "cm-unicode");
		try {
			const out = execFileSync(path.join(toolPaths().latexBin, "kpsewhich"), ["cmunorm.otf"], { encoding: "utf8", env: serverEnv() });
			return out.trim() ? path.dirname(out.trim()) : fallback;
		} catch { return fallback; }
	},
};

export type StepOpts = { signal?: AbortSignal; onChild?(c: ChildProcess): void };

const lastLine = (s: string) => s.trim().split("\n").filter(Boolean).at(-1) ?? "";
function check(r: RunResult & { denied?: string[]; timedOut?: boolean }, what: string): void {
	if (r.code === 0) return;
	if (r.denied?.length) throw new Error(`${what} failed: the sandbox blocked ${r.denied[0]}`);
	if (r.timedOut) throw new Error(`${what} took too long and was stopped.`);
	throw new Error(`${what} failed: ${lastLine(r.stderr) || `exit ${r.code}`}`);
}

const py = (lines: string[]) => ["-I", "-c", lines.join("\n")];

/** Seconds the picture must hold its last frame so the voice isn't cut (0 when it already lasts). */
async function holdFor(video: string, audio: string): Promise<number> {
	const gap = (await mediaDeps.probe(audio)) - (await mediaDeps.probe(video));
	return gap > 0.05 ? Math.round(gap * 1000) / 1000 : 0;
}
const ENCODE = ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "18"];
/** The narration at -16 LUFS, true peak under -1.5 dB (podcast and phone level; every sentence was already
 *  set to one level as it was spoken, video_utils/loudness.py), as AAC. */
export const NARRATION_AUDIO = ["-af", "loudnorm=I=-16:TP=-1.5:LRA=11", "-ar", "48000", "-c:a", "aac", "-b:a", "192k"];
const holdArgs = (seconds: number) => ["-vf", `tpad=stop_mode=clone:stop_duration=${seconds}`, ...ENCODE];

/** Moments worth a frame in one scene: each cue and the end of each segment (scene time). */
export function frameTimes(durations: unknown, scene: { name: string; segments: { key: string }[] }): number[] {
	const d = (durations ?? {}) as Record<string, { segments?: Record<string, { duration?: number; cues?: Record<string, number> }> }> & { meta?: { segment_gap?: number } };
	const gap = typeof d.meta?.segment_gap === "number" ? d.meta.segment_gap : 0.5;
	const out: number[] = [];
	let t = 0;
	scene.segments.forEach((sg, i) => {
		if (i > 0) t += gap;
		const seg = (d[scene.name] as { segments?: Record<string, { duration?: number; cues?: Record<string, number> }> } | undefined)?.segments?.[sg.key];
		for (const c of Object.values(seg?.cues ?? {})) out.push(Math.round((t + c) * 1000) / 1000);
		t += seg?.duration ?? 0;
		out.push(Math.round((t - 0.05) * 1000) / 1000);
	});
	return [...new Set(out)].sort((a, b) => a - b);
}

// ─── Narration ─────────────────────────────────────────────────────────────

const TTS_PROGRAM = [
	"import json, os, re, sys",
	"cfg = json.load(sys.stdin)",
	"sys.path.insert(0, cfg['root'])",
	// misaki points espeak at the env's own data when it is imported; point it at the short copy instead.
	"import misaki.espeak",
	"from phonemizer.backend.espeak.wrapper import EspeakWrapper",
	"EspeakWrapper.set_data_path(cfg['espeak_data'])",
	"from video_utils.tts import generate_and_save",
	// Hard words: Kokoro reads [Word](/sound/) with that sound; respellings become sounds through Kokoro's own G2P.
	"say = dict(cfg['phonemes'])",
	"if cfg['respell']:",
	"    from video_utils.tts_kokoro import _pipeline",
	"    pl = _pipeline(cfg['voice'])",
	"    for w, r in cfg['respell'].items(): say[w] = pl.g2p(r)[0]",
	"def mark(text):",
	"    for w in sorted(say, key=len, reverse=True):",
	"        text = re.sub(r'(?<![\\w\\[])' + re.escape(w) + r'(?![\\w\\]])', lambda m, w=w: '[' + m.group(0) + '](/' + say[w] + '/)', text)",
	"    return text",
	"scenes = {n: {'segments': {k: mark(t) for k, t in s['segments'].items()}} for n, s in cfg['scenes'].items()}",
	"generate_and_save(scenes, cfg['audio_dir'], short=cfg['short'], voice=cfg['voice'])",
	// Captions and the transcript read durations.json: put the plain spelling back.
	"MARK = re.compile(r'\\[([^\\]]+)\\]\\(/[^)]*/\\)')",
	"def clean(v):",
	"    if isinstance(v, str): return MARK.sub(r'\\1', v)",
	"    if isinstance(v, list): return [clean(x) for x in v]",
	"    if isinstance(v, dict): return {k: clean(x) for k, x in v.items()}",
	"    return v",
	"p = os.path.join(cfg['audio_dir'], 'durations.json')",
	"d = clean(json.load(open(p)))",
	"json.dump(d, open(p, 'w'), indent=2)",
];

/** espeak-ng ignores a data folder path of 160 characters or more (a fixed buffer) and falls
 *  back to its build machine's path, so a runtime folder deep in the file system broke narration.
 *  Each run gets a copy of the data in a short private temp folder, removed when the run ends.
 *  A copy, not a symlink: phonemizer resolves the path it is given. On APFS the copy is a clone. */
async function withShortEspeakData<T>(run: (data: string) => Promise<T>): Promise<T> {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jlt-espeak-"));
	try {
		const data = path.join(dir, "espeak-ng-data");
		fs.cpSync(mediaDeps.espeakData(), data, { recursive: true, mode: fs.constants.COPYFILE_FICLONE });
		return await run(data);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

/** A cloned voice (ZONOS3-Mini): the voice's fingerprint, the GGUFs, and the dictation model that times the words.
 *  Of the pronunciations, only the respellings apply (said as plain text); the sounds are Kokoro's own codes. */
const CLONE_TTS_PROGRAM = [
	"import json, sys",
	"cfg = json.load(sys.stdin)",
	"sys.path.insert(0, cfg['root'])",
	"from video_utils.tts import generate_and_save",
	"generate_and_save(cfg['scenes'], cfg['audio_dir'], short=cfg['short'], zonos=cfg['zonos'])",
];

/** A cloned voice's fingerprint, or a readable refusal: the voice was deleted, or its tools can't run here yet. */
function cloneVoice(id: string, settings: VideoSettings): number[] {
	const voice = getVoice(id);
	if (!voice) throw new Error(deletedVoiceMessage(settings.voiceName));
	const tools = voiceDeps.tools();
	if (tools === "unsupported") throw new Error("Cloned voices need a Mac with Apple silicon.");
	if (tools !== "ready") throw new Error("Voice tools aren't set up yet.");
	return voice.embedding;
}

export async function generateNarration(script: Pick<VideoScript, "scenes" | "pronunciations">, paths: ProjectPaths, settings: VideoSettings, o: StepOpts = {}): Promise<unknown> {
	const clone = cloneVoiceId(settings.voice);
	const embedding = clone ? cloneVoice(clone, settings) : null;
	fs.rmSync(paths.audio, { recursive: true, force: true }); // never append to old audio
	fs.mkdirSync(paths.audio, { recursive: true });
	const base = { root: toolsRoot(), scenes: ttsScenes(script), audio_dir: paths.audio, short: settings.kind === "short" };
	let r: RunResult;
	if (embedding) {
		const t = toolPaths();
		const input = JSON.stringify({ ...base, zonos: { model_dir: t.zonosModel, embedding, whisper_model: t.dictationModel, respell: pronunciationsFor(script).respell } });
		r = await mediaDeps.zonosPython(py(CLONE_TTS_PROGRAM), { ...o, input, cwd: paths.root, timeoutMs: 3 * 60 * 60_000 });
	} else {
		const { phonemes, respell } = pronunciationsFor(script);
		// Your own voice model: Kokoro finds it by name in a Hugging Face home of its own for this run.
		const voice = ownVoiceHome();
		r = await withShortEspeakData((espeak_data) => {
			const input = JSON.stringify({ ...base, voice: settings.voice, phonemes, respell, espeak_data });
			return mediaDeps.python(py(TTS_PROGRAM), { ...o, input, cwd: paths.root, timeoutMs: 3 * 60 * 60_000, ...(voice ? { env: { HF_HOME: voice.home } } : {}) });
		}).finally(() => voice?.cleanup());
	}
	check(r, "Narration");
	return JSON.parse(fs.readFileSync(paths.durations, "utf8")) as unknown;
}

// ─── Render ────────────────────────────────────────────────────────────────

const slugOf = (paths: ProjectPaths) => path.basename(paths.sceneFile).replace(/^video_|\.py$/g, "");

/** Where Manim writes a scene: media/videos/video_<slug>/<res>/<Scene>.mp4 */
export function renderedPath(name: string, paths: ProjectPaths, settings: Pick<VideoSettings, "kind">): string {
	const res = settings.kind === "short" ? "1920p30" : `1080p${VIDEO_FPS}`;
	return path.join(paths.intermediate, "media", "videos", `video_${slugOf(paths)}`, res, `${name}.mp4`);
}

/** Today's scene header on the scene file before anything runs it: an old project's
 *  header can point at a tools folder that no longer holds video_utils. Only a plain
 *  file inside the project is touched (the sandbox can write that folder). */
export function refreshSceneHeader(paths: ProjectPaths, kind: VideoSettings["kind"]): void {
	rewriteSceneHeader(paths.sceneFile, sceneHeader({ toolsRoot: toolsRoot(), durations: paths.durations, kind }), paths.intermediate);
}

/** Render one scene. `own`: in its own Manim folder, for rendering beside other
 *  scenes (Manim's shared LaTeX cache isn't safe for two at once); the video is
 *  then moved to where join looks for it. */
export async function renderScene(name: string, paths: ProjectPaths, settings: VideoSettings, o: StepOpts & { quality?: "-ql" | "-qh"; own?: boolean } = {}): Promise<string> {
	refreshSceneHeader(paths, settings.kind);
	const ownDir = `media/scenes/${name}`;
	// vertical() in the scene file sets 1080×1920 @ 30 for shorts; full videos are 1080p at 30 fps.
	const args = [videoPython(), "-m", "manim", "render", o.quality ?? "-qh", ...(settings.kind === "full" ? ["--fps", String(VIDEO_FPS)] : []), "--disable_caching", ...(o.own ? ["--media_dir", ownDir] : []), `src/${path.basename(paths.sceneFile)}`, name];
	const r = await mediaDeps.sandboxed(args, { cwd: paths.intermediate, writeDir: paths.intermediate, timeoutMs: 2 * 60 * 60_000, signal: o.signal, onChild: o.onChild, ...ownSandbox() });
	check(r, `Rendering ${name}`);
	const out = renderedPath(name, paths, settings);
	if (o.own) {
		const made = path.join(paths.intermediate, ownDir, path.relative(path.join(paths.intermediate, "media"), out));
		if (!plainFileInside(made, paths.intermediate)) throw new Error(`Rendering ${name} made no plain video file. Try again rewrites the scene code.`);
		fs.mkdirSync(path.dirname(out), { recursive: true });
		fs.renameSync(made, out);
	}
	return out;
}

// ─── Join ──────────────────────────────────────────────────────────────────

export async function joinVideo(sceneNames: string[], paths: ProjectPaths, settings: VideoSettings, o: StepOpts = {}): Promise<{ video: string; cover?: string }> {
	const slug = slugOf(paths);
	fs.mkdirSync(paths.output, { recursive: true });
	fs.mkdirSync(paths.final, { recursive: true });
	const listFile = (name: string, files: string[]) => {
		const f = path.join(paths.output, name);
		fs.writeFileSync(f, files.map((x) => `file '${x.replace(/'/g, "'\\''")}'`).join("\n"));
		return f;
	};
	if (settings.kind === "full") {
		const muxed: string[] = [];
		for (const name of sceneNames) {
			const out = path.join(paths.output, `${name}.mp4`);
			const picture = renderedPath(name, paths, settings);
			const voice = path.join(paths.audio, `${name}.mp3`);
			const hold = await holdFor(picture, voice);
			check(await mediaDeps.ffmpeg(["-y", "-i", picture, "-i", voice, ...(hold ? holdArgs(hold) : ENCODE), ...NARRATION_AUDIO, "-shortest", out], o), `Joining ${name}`);
			muxed.push(out);
		}
		const video = path.join(paths.final, `${slug}.mp4`);
		check(await mediaDeps.ffmpeg(["-y", "-f", "concat", "-safe", "0", "-i", listFile("list.txt", muxed), "-c", "copy", video], o), "Joining the scenes");
		return { video };
	}
	// Short: the picture, held until the narration ends, with the narration over it.
	const raw = path.join(paths.output, `${slug}_scenes.mp4`);
	check(await mediaDeps.ffmpeg(["-y", "-f", "concat", "-safe", "0", "-i", listFile("scenes.txt", sceneNames.map((n) => renderedPath(n, paths, settings))), "-c", "copy", raw], o), "Joining the scenes");
	const narration = path.join(paths.output, `${slug}_narration.mp3`);
	check(await mediaDeps.ffmpeg(["-y", "-f", "concat", "-safe", "0", "-i", listFile("audio.txt", sceneNames.map((n) => path.join(paths.audio, `${n}.mp3`))), "-c", "copy", narration], o), "Joining the narration");
	// The picture must last as long as the voice, or the last words are cut.
	let picture = raw;
	const hold = await holdFor(raw, narration);
	if (hold) {
		picture = path.join(paths.output, `${slug}_padded.mp4`);
		check(await mediaDeps.ffmpeg(["-y", "-i", raw, ...holdArgs(hold), "-an", picture], o), "Holding the last frame");
	}
	const video = path.join(paths.output, `${slug}_short_raw.mp4`);
	check(await mediaDeps.ffmpeg(["-y", "-i", picture, "-i", narration, "-c:v", "copy", ...NARRATION_AUDIO, "-shortest", video], o), "Adding the narration");
	const cover = path.join(paths.final, `${slug}_cover.png`);
	check(await mediaDeps.ffmpeg(["-y", "-ss", "1", "-i", video, "-frames:v", "1", cover], o), "The cover frame");
	return { video, cover };
}

// ─── Captions ──────────────────────────────────────────────────────────────

/** The skill's SRT look (small, bottom-hugging, semi-transparent box) in CMU Concrete. */
export const CAPTION_FONT = "CMU Concrete";

function captionProgram(kind: "full" | "short"): string[] {
	return [
		"import json, subprocess, sys",
		"cfg = json.load(sys.stdin)",
		"sys.path.insert(0, cfg['root'])",
		"from video_utils.captions import SRT_STYLE, ffmpeg_with_libass, generate_ass_words, generate_srt",
		"generate_srt(cfg['durations'], cfg['srt'])",
		...(kind === "short"
			? [`generate_ass_words(cfg['durations'], cfg['ass'], font="${CAPTION_FONT}")`, "vf = f\"ass='{cfg['ass_name']}':fontsdir='{cfg['fonts']}'\""]
			: [`style = SRT_STYLE.replace('FontName=Arial', 'FontName=${CAPTION_FONT}')`, "vf = f\"subtitles='{cfg['srt_name']}':fontsdir='{cfg['fonts']}':force_style='{style}'\""]),
		"subprocess.run([ffmpeg_with_libass(), '-y', '-i', cfg['video'], '-vf', vf, '-c:a', 'copy', cfg['output']], cwd=cfg['dir'], check=True, capture_output=True)",
	];
}

export async function addCaptions(paths: ProjectPaths, settings: VideoSettings, o: StepOpts & { video?: string } = {}): Promise<{ srt: string; captioned: string }> {
	const slug = slugOf(paths);
	const short = settings.kind === "short";
	const srt = path.join(paths.final, short ? `${slug}_short.srt` : `${slug}.srt`);
	const ass = path.join(paths.output, `${slug}_short.ass`);
	const captioned = path.join(paths.final, short ? `${slug}_short.mp4` : `${slug}_captioned.mp4`);
	const video = o.video ?? (short ? path.join(paths.output, `${slug}_short_raw.mp4`) : path.join(paths.final, `${slug}.mp4`));
	const input = JSON.stringify({
		root: toolsRoot(), durations: paths.durations, srt, ass, video, output: captioned, fonts: mediaDeps.captionFontsDir(),
		// Filter arguments use names relative to `dir`, so paths never need filter escaping.
		dir: short ? paths.output : paths.final, ass_name: path.basename(ass), srt_name: path.basename(srt),
	});
	check(await mediaDeps.python(py(captionProgram(short ? "short" : "full")), { ...o, cwd: paths.root, input }), "Captions");
	return { srt, captioned };
}
