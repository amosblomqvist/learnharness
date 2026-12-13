/**
 * Server-side local offline TTS orchestration:
 * - Primary neural engine: persistent Kokoro-82M v1.1-zh Python worker via `uv`
 *   with automatic on-demand model download into `PATHS.data/tts-models/kokoro-v1.1-zh`
 * - Zero-download fallback: macOS `/usr/bin/say` outputting standard WAV directly
 * - Strict input validation, voice whitelisting, and clean child-process teardown
 */

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, statSync } from "node:fs";
import { mkdir, readFile, rename, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { PATHS } from "../../config.ts";
import {
	EDGE_NEURAL_VOICES,
	KOKORO_CURATED_VOICES,
	detectSpeechLocale,
	type LocalTtsEngine,
	type TtsSetupState,
	type TtsStatusResponse,
	type TtsVoiceInfo,
} from "../core/index.ts";

const execFileAsync = promisify(execFile);

const KOKORO_MODEL_DIR = path.join(/* turbopackIgnore: true */ PATHS.data, "tts-models", "kokoro-v1.1-zh");
const WORKER_SCRIPT_PATH = path.join(/* turbopackIgnore: true */ PATHS.root, "scripts", "local-tts-worker.py");
const EDGE_WORKER_SCRIPT_PATH = path.join(/* turbopackIgnore: true */ PATHS.root, "scripts", "edge-tts-worker.py");

interface ModelAssetSpec {
	filename: string;
	url: string;
	minBytes: number;
}

const KOKORO_ASSETS: readonly ModelAssetSpec[] = [
	{
		filename: "config.json",
		url: "https://huggingface.co/hexgrad/Kokoro-82M-v1.1-zh/resolve/main/config.json",
		minBytes: 500,
	},
	{
		filename: "voices-v1.1-zh.bin",
		url: "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1/voices-v1.1-zh.bin",
		minBytes: 10_000_000,
	},
	{
		filename: "kokoro-v1.1-zh.onnx",
		url: "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1/kokoro-v1.1-zh.onnx",
		minBytes: 100_000_000,
	},
];

interface SayVoiceCache {
	voices: TtsVoiceInfo[];
	allowedNames: Set<string>;
	defaultZh: string | null;
	defaultEn: string | null;
}

interface WorkerState {
	proc: ChildProcess | null;
	port: number | null;
	starting: Promise<number> | null;
	voices: string[] | null;
	lastError: string | null;
}

interface TtsGlobalState {
	uvChecked: boolean;
	uvBin: string | null;
	sayCache: SayVoiceCache | null;
	setup: TtsSetupState;
	setupPromise: Promise<TtsSetupState> | null;
	worker: WorkerState;
	edgeWorker: WorkerState;
	exitHookRegistered: boolean;
}

const GLOBAL_KEY = "__lhLocalTtsState";

function getGlobalState(): TtsGlobalState {
	const g = globalThis as Record<string, unknown>;
	if (!g[GLOBAL_KEY]) {
		g[GLOBAL_KEY] = {
			uvChecked: false,
			uvBin: null,
			sayCache: null,
			setup: {
				status: "idle",
				progress: 0,
				currentFile: null,
				downloadedBytes: 0,
				totalBytes: 0,
				error: null,
			},
			setupPromise: null,
			worker: {
				proc: null,
				port: null,
				starting: null,
				voices: null,
				lastError: null,
			},
			edgeWorker: {
				proc: null,
				port: null,
				starting: null,
				voices: null,
				lastError: null,
			},
			exitHookRegistered: false,
		} satisfies TtsGlobalState;
	}
	const state = g[GLOBAL_KEY] as TtsGlobalState;
	if (!state.edgeWorker) {
		state.edgeWorker = {
			proc: null,
			port: null,
			starting: null,
			voices: null,
			lastError: null,
		};
	}
	return state;
}

function registerExitCleanup(): void {
	const state = getGlobalState();
	if (state.exitHookRegistered) return;
	state.exitHookRegistered = true;

	const killWorkers = () => {
		for (const w of [state.worker, state.edgeWorker]) {
			const proc = w?.proc;
			if (proc && !proc.killed) {
				try {
					proc.kill("SIGTERM");
				} catch {
					/* ignore */
				}
			}
			if (w) {
				w.proc = null;
				w.port = null;
			}
		}
	};

	process.once("exit", killWorkers);
	process.once("SIGINT", killWorkers);
	process.once("SIGTERM", killWorkers);
}

/** Resolve `uv` binary on macOS/Linux (checks PATH + standard Homebrew / Cargo locations). */
async function resolveUvBinary(): Promise<string | null> {
	const state = getGlobalState();
	if (state.uvChecked) return state.uvBin;

	const candidates = [
		"uv",
		"/opt/homebrew/bin/uv",
		"/usr/local/bin/uv",
		path.join(os.homedir(), ".local", "bin", "uv"),
		path.join(os.homedir(), ".cargo", "bin", "uv"),
	];

	for (const candidate of candidates) {
		try {
			await execFileAsync(candidate, ["--version"], { timeout: 3000 });
			state.uvBin = candidate;
			state.uvChecked = true;
			return candidate;
		} catch {
			/* try next */
		}
	}

	state.uvChecked = true;
	state.uvBin = null;
	return null;
}

/** Check whether all Kokoro v1.1-zh model files exist and meet minimum valid size. */
export function areKokoroModelsReady(): boolean {
	for (const asset of KOKORO_ASSETS) {
		const fullPath = path.join(KOKORO_MODEL_DIR, asset.filename);
		if (!existsSync(fullPath)) return false;
		try {
			const st = statSync(fullPath);
			if (!st.isFile() || st.size < asset.minBytes) return false;
		} catch {
			return false;
		}
	}
	return true;
}

/** Start (or join an in-flight) background download of Kokoro-82M v1.1-zh model weights. */
export function startKokoroModelSetup(): Promise<TtsSetupState> {
	const state = getGlobalState();

	if (areKokoroModelsReady()) {
		state.setup = {
			status: "ready",
			progress: 100,
			currentFile: null,
			downloadedBytes: 0,
			totalBytes: 0,
			error: null,
		};
		return Promise.resolve({ ...state.setup });
	}

	if (state.setupPromise) {
		return state.setupPromise;
	}

	state.setup = {
		status: "downloading",
		progress: 0,
		currentFile: KOKORO_ASSETS[0]!.filename,
		downloadedBytes: 0,
		totalBytes: 0,
		error: null,
	};

	const run = async (): Promise<TtsSetupState> => {
		try {
			await mkdir(KOKORO_MODEL_DIR, { recursive: true });

			// Estimate total bytes (~380 MB across the 3 files) and refine from Content-Length headers
			const estimatedTotal = 380_000_000;
			let completedBytes = 0;

			for (let idx = 0; idx < KOKORO_ASSETS.length; idx++) {
				const asset = KOKORO_ASSETS[idx]!;
				const dest = path.join(KOKORO_MODEL_DIR, asset.filename);
				if (existsSync(dest)) {
					const st = statSync(dest);
					if (st.isFile() && st.size >= asset.minBytes) {
						completedBytes += st.size;
						continue;
					}
				}

				state.setup.currentFile = asset.filename;
				const partPath = `${dest}.part`;

				const res = await fetch(asset.url, { redirect: "follow" });
				if (!res.ok || !res.body) {
					throw new Error(`Failed to download ${asset.filename} (HTTP ${res.status})`);
				}

				const contentLen = Number(res.headers.get("content-length") || "0");
				const denom = Math.max(estimatedTotal, completedBytes + contentLen);
				state.setup.totalBytes = denom;

				let fileRead = 0;
				const reader = res.body.getReader();
				const fileStream = createWriteStream(partPath);

				try {
					const nodeReadable = new Readable({
						async read() {
							try {
								const { done, value } = await reader.read();
								if (done) {
									this.push(null);
									return;
								}
								fileRead += value.byteLength;
								state.setup.downloadedBytes = completedBytes + fileRead;
								state.setup.progress = Math.min(
									99,
									Math.round(((completedBytes + fileRead) / Math.max(1, denom)) * 100),
								);
								this.push(Buffer.from(value));
							} catch (err) {
								this.destroy(err instanceof Error ? err : new Error(String(err)));
							}
						},
					});
					await pipeline(nodeReadable, fileStream);
				} catch (err) {
					await unlink(partPath).catch(() => {});
					throw err;
				}

				await rename(partPath, dest);
				completedBytes += fileRead;
			}

			state.setup = {
				status: "ready",
				progress: 100,
				currentFile: null,
				downloadedBytes: completedBytes,
				totalBytes: completedBytes,
				error: null,
			};
			return { ...state.setup };
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			state.setup = {
				status: "error",
				progress: state.setup.progress,
				currentFile: state.setup.currentFile,
				downloadedBytes: state.setup.downloadedBytes,
				totalBytes: state.setup.totalBytes,
				error: msg,
			};
			return { ...state.setup };
		} finally {
			state.setupPromise = null;
		}
	};

	state.setupPromise = run();
	return state.setupPromise;
}

/** Ensure the persistent Kokoro Python worker is running and return its local HTTP port. */
async function ensureKokoroWorker(): Promise<number> {
	const state = getGlobalState();
	if (state.worker.port && state.worker.proc && state.worker.proc.exitCode === null) {
		return state.worker.port;
	}
	if (state.worker.starting) {
		return state.worker.starting;
	}

	const uvBin = await resolveUvBinary();
	if (!uvBin) {
		throw new Error("uv is not installed on this machine");
	}
	if (!areKokoroModelsReady()) {
		throw new Error("Kokoro model weights are not downloaded yet");
	}
	if (!existsSync(WORKER_SCRIPT_PATH)) {
		throw new Error(`Missing TTS worker script: ${WORKER_SCRIPT_PATH}`);
	}

	registerExitCleanup();

	state.worker.starting = new Promise<number>((resolve, reject) => {
		const args = [
			"run",
			"--python",
			"3.12",
			"--with",
			"kokoro-onnx",
			"--with",
			"soundfile",
			"--with",
			"numpy",
			"--with",
			"misaki-fork[zh]",
			WORKER_SCRIPT_PATH,
			"--model-dir",
			KOKORO_MODEL_DIR,
			"--port",
			"0",
			"--idle-seconds",
			"900",
			"--parent-pid",
			String(process.pid),
		];

		const child = spawn(uvBin, args, {
			stdio: ["ignore", "pipe", "pipe"],
			env: { ...process.env },
		});

		state.worker.proc = child;
		state.worker.port = null;
		state.worker.lastError = null;

		let settled = false;
		let stdoutBuf = "";
		let stderrTail = "";

		const timer = setTimeout(() => {
			if (!settled) {
				settled = true;
				try {
					child.kill("SIGTERM");
				} catch {
					/* ignore */
				}
				state.worker.proc = null;
				state.worker.port = null;
				state.worker.starting = null;
				state.worker.lastError = "Kokoro worker timed out during startup";
				reject(new Error(state.worker.lastError));
			}
		}, 120_000);

		child.stdout?.on("data", (chunk: Buffer) => {
			stdoutBuf += chunk.toString("utf8");
			const lines = stdoutBuf.split(/\r?\n/);
			stdoutBuf = lines.pop() ?? "";
			for (const line of lines) {
				const match = /^READY\s+(\d+)$/.exec(line.trim());
				if (match && !settled) {
					const port = Number(match[1]);
					settled = true;
					clearTimeout(timer);
					state.worker.port = port;
					state.worker.starting = null;
					resolve(port);
				}
			}
		});

		child.stderr?.on("data", (chunk: Buffer) => {
			stderrTail = (stderrTail + chunk.toString("utf8")).slice(-1200);
		});

		child.on("error", (err) => {
			if (!settled) {
				settled = true;
				clearTimeout(timer);
				state.worker.proc = null;
				state.worker.port = null;
				state.worker.starting = null;
				state.worker.lastError = err.message;
				reject(err);
			}
		});

		child.on("exit", (code, signal) => {
			const wasActive = state.worker.proc === child;
			if (wasActive) {
				state.worker.proc = null;
				state.worker.port = null;
			}
			if (!settled) {
				settled = true;
				clearTimeout(timer);
				state.worker.starting = null;
				const msg = `Kokoro worker exited early (code=${code}, signal=${signal}): ${stderrTail.slice(-300)}`;
				state.worker.lastError = msg;
				reject(new Error(msg));
			}
		});
	});

	return state.worker.starting;
}

async function synthesizeWithKokoro(text: string, voice: string, rate: number): Promise<Buffer> {
	const port = await ensureKokoroWorker();
	const locale = detectSpeechLocale(text);
	const resolvedVoice =
		voice && voice !== "auto" ? voice : locale === "en" ? "af_maple" : "zf_001";

	const res = await fetch(`http://127.0.0.1:${port}/synthesize`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ text, voice: resolvedVoice, rate }),
		signal: AbortSignal.timeout(30_000),
	});

	if (!res.ok) {
		const errText = await res.text().catch(() => "");
		throw new Error(`Kokoro synthesize failed (${res.status}): ${errText.slice(0, 200)}`);
	}

	return Buffer.from(await res.arrayBuffer());
}

// ─── Persistent Edge Neural TTS worker (natural girl voices, zero API key) ──

async function ensureEdgeWorker(): Promise<number> {
	const state = getGlobalState();
	if (state.edgeWorker.port && state.edgeWorker.proc && state.edgeWorker.proc.exitCode === null) {
		return state.edgeWorker.port;
	}
	if (state.edgeWorker.starting) {
		return state.edgeWorker.starting;
	}

	const uvBin = await resolveUvBinary();
	if (!uvBin) {
		throw new Error("uv is not installed on this machine");
	}
	if (!existsSync(EDGE_WORKER_SCRIPT_PATH)) {
		throw new Error(`Missing Edge TTS worker script: ${EDGE_WORKER_SCRIPT_PATH}`);
	}

	registerExitCleanup();

	state.edgeWorker.starting = new Promise<number>((resolve, reject) => {
		const args = [
			"run",
			"--python",
			"3.12",
			"--with",
			"edge-tts",
			EDGE_WORKER_SCRIPT_PATH,
			"--port",
			"0",
			"--idle-seconds",
			"900",
			"--parent-pid",
			String(process.pid),
		];

		const child = spawn(uvBin, args, {
			stdio: ["ignore", "pipe", "pipe"],
			env: { ...process.env },
		});

		state.edgeWorker.proc = child;
		state.edgeWorker.port = null;
		state.edgeWorker.lastError = null;

		let settled = false;
		let stdoutBuf = "";
		let stderrTail = "";

		const timer = setTimeout(() => {
			if (!settled) {
				settled = true;
				try {
					child.kill("SIGTERM");
				} catch {
					/* ignore */
				}
				state.edgeWorker.proc = null;
				state.edgeWorker.port = null;
				state.edgeWorker.starting = null;
				state.edgeWorker.lastError = "Edge TTS worker timed out during startup";
				reject(new Error(state.edgeWorker.lastError));
			}
		}, 45_000);

		child.stdout?.on("data", (chunk: Buffer) => {
			stdoutBuf += chunk.toString("utf8");
			const lines = stdoutBuf.split(/\r?\n/);
			stdoutBuf = lines.pop() ?? "";
			for (const line of lines) {
				const match = /^READY\s+(\d+)$/.exec(line.trim());
				if (match && !settled) {
					const port = Number(match[1]);
					settled = true;
					clearTimeout(timer);
					state.edgeWorker.port = port;
					state.edgeWorker.starting = null;
					resolve(port);
				}
			}
		});

		child.stderr?.on("data", (chunk: Buffer) => {
			stderrTail = (stderrTail + chunk.toString("utf8")).slice(-1200);
		});

		child.on("error", (err) => {
			if (!settled) {
				settled = true;
				clearTimeout(timer);
				state.edgeWorker.proc = null;
				state.edgeWorker.port = null;
				state.edgeWorker.starting = null;
				state.edgeWorker.lastError = err.message;
				reject(err);
			}
		});

		child.on("exit", (code, signal) => {
			if (state.edgeWorker.proc === child) {
				state.edgeWorker.proc = null;
				state.edgeWorker.port = null;
			}
			if (!settled) {
				settled = true;
				clearTimeout(timer);
				state.edgeWorker.starting = null;
				const msg = `Edge TTS worker exited early (code=${code}, signal=${signal}): ${stderrTail.slice(-300)}`;
				state.edgeWorker.lastError = msg;
				reject(new Error(msg));
			}
		});
	});

	return state.edgeWorker.starting;
}

async function synthesizeWithEdgeNeural(text: string, voice: string, rate: number): Promise<Buffer> {
	const port = await ensureEdgeWorker();
	const locale = detectSpeechLocale(text);
	const resolvedVoice =
		voice && voice !== "auto"
			? voice
			: locale === "en"
				? "en-US-JennyNeural"
				: "zh-CN-XiaoyiNeural";

	const res = await fetch(`http://127.0.0.1:${port}/synthesize`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ text, voice: resolvedVoice, rate }),
		signal: AbortSignal.timeout(12_000),
	});

	if (!res.ok) {
		const errText = await res.text().catch(() => "");
		throw new Error(`Edge Neural synthesize failed (${res.status}): ${errText.slice(0, 200)}`);
	}

	return Buffer.from(await res.arrayBuffer());
}

// ─── macOS native /usr/bin/say zero-download engine ────────────────────────

const PREFERRED_SAY_VOICES: ReadonlyArray<{
	base: string;
	label: string;
	lang: string;
	recommended?: boolean;
}> = [
	{ base: "Tingting", label: "婷婷 (中文女声)", lang: "zh-CN", recommended: true },
	{ base: "Meijia", label: "美佳 (中文台湾女声)", lang: "zh-TW" },
	{ base: "Sinji", label: "善怡 (粤语女声)", lang: "zh-HK" },
	{ base: "Samantha", label: "Samantha (English Female)", lang: "en-US" },
	{ base: "Shelley", label: "Shelley (中文女声)", lang: "zh-CN" },
	{ base: "Sandy", label: "Sandy (中文女声)", lang: "zh-CN" },
	{ base: "Eddy", label: "Eddy (中文男声)", lang: "zh-CN" },
];

async function loadMacOsSayVoices(): Promise<SayVoiceCache> {
	const state = getGlobalState();
	if (state.sayCache) return state.sayCache;

	if (process.platform !== "darwin") {
		state.sayCache = { voices: [], allowedNames: new Set(), defaultZh: null, defaultEn: null };
		return state.sayCache;
	}

	const allowedNames = new Set<string>();
	const discovered: Array<{ full: string; base: string; lang: string }> = [];

	try {
		const { stdout } = await execFileAsync("/usr/bin/say", ["-v", "?"], { timeout: 4000 });
		for (const rawLine of stdout.split(/\r?\n/)) {
			// Format: "Tingting (中文（中国大陆）) zh_CN    # 你好！我叫婷婷。"
			const match = /^(.+?)\s+([a-z]{2}_[A-Z]{2})\s+#/.exec(rawLine.trim());
			if (!match) continue;
			const full = match[1]!.trim();
			const lang = match[2]!.replace("_", "-");
			const base = full.replace(/\s*\(.*\)$/, "").trim();
			allowedNames.add(full);
			if (base) allowedNames.add(base);
			discovered.push({ full, base, lang });
		}
	} catch {
		state.sayCache = { voices: [], allowedNames: new Set(), defaultZh: null, defaultEn: null };
		return state.sayCache;
	}

	const voices: TtsVoiceInfo[] = [];
	const seenIds = new Set<string>();

	for (const pref of PREFERRED_SAY_VOICES) {
		const match = discovered.find(
			(d) =>
				d.base.toLowerCase() === pref.base.toLowerCase() &&
				d.lang.toLowerCase().startsWith(pref.lang.slice(0, 2).toLowerCase()),
		);
		if (!match) continue;
		// Prefer exact listed full name when there are multi-locale siblings (e.g. Shelley/Eddy)
		const hasMultipleLocales =
			discovered.filter((d) => d.base.toLowerCase() === pref.base.toLowerCase()).length > 1;
		const id = hasMultipleLocales ? match.full : match.base;
		if (seenIds.has(id)) continue;
		seenIds.add(id);
		voices.push({
			id,
			name: pref.label,
			lang: match.lang,
			engine: "macos-say",
			recommended: pref.recommended,
		});
	}

	// Ensure at least one voice if curated list didn't match
	if (voices.length === 0 && discovered.length > 0) {
		const first = discovered[0]!;
		voices.push({
			id: first.full,
			name: first.full,
			lang: first.lang,
			engine: "macos-say",
			recommended: true,
		});
	}

	const defaultZh =
		voices.find((v) => v.lang.startsWith("zh"))?.id ??
		discovered.find((d) => d.lang.startsWith("zh"))?.full ??
		null;
	const defaultEn =
		voices.find((v) => v.lang.startsWith("en"))?.id ??
		discovered.find((d) => d.lang.startsWith("en"))?.full ??
		null;

	state.sayCache = { voices, allowedNames, defaultZh, defaultEn };
	return state.sayCache;
}

async function synthesizeWithMacOsSay(text: string, voice: string, rate: number): Promise<Buffer> {
	if (process.platform !== "darwin") {
		throw new Error("macOS say is only available on darwin");
	}
	const cache = await loadMacOsSayVoices();
	const locale = detectSpeechLocale(text);

	let selectedVoice: string | null = null;
	if (voice && voice !== "auto" && cache.allowedNames.has(voice)) {
		selectedVoice = voice;
	} else {
		selectedVoice = locale === "en" ? (cache.defaultEn ?? cache.defaultZh) : (cache.defaultZh ?? cache.defaultEn);
	}

	const clampedRate = Math.max(0.7, Math.min(1.6, Number.isFinite(rate) ? rate : 1.0));
	const wpm = Math.round(185 * clampedRate);
	const tmpPath = path.join(os.tmpdir(), `lh-tts-${randomUUID()}.wav`);

	const args: string[] = [];
	if (selectedVoice) {
		args.push("-v", selectedVoice);
	}
	args.push(
		"-r",
		String(wpm),
		"--file-format=WAVE",
		"--data-format=LEI16@22050",
		"-o",
		tmpPath,
		"--",
		text,
	);

	try {
		await execFileAsync("/usr/bin/say", args, { timeout: 25_000 });
		return await readFile(tmpPath);
	} finally {
		await unlink(tmpPath).catch(() => {});
	}
}

// ─── Public server facade ──────────────────────────────────────────────────

export interface SynthesizeLocalTtsRequest {
	text: string;
	engine?: LocalTtsEngine;
	voice?: string;
	rate?: number;
}

export interface SynthesizeLocalTtsResult {
	audio: Buffer;
	contentType: "audio/mpeg" | "audio/wav";
	engine: Exclude<LocalTtsEngine, "browser">;
	fallbackReason?: string;
}

/** Return availability, download progress, and available voices across local engines. */
export async function getLocalTtsStatus(): Promise<TtsStatusResponse> {
	const state = getGlobalState();
	const uvBin = await resolveUvBinary();
	const modelsReady = areKokoroModelsReady();
	const sayCache = await loadMacOsSayVoices();

	if (modelsReady && state.setup.status !== "ready") {
		state.setup = {
			status: "ready",
			progress: 100,
			currentFile: null,
			downloadedBytes: state.setup.downloadedBytes,
			totalBytes: state.setup.totalBytes,
			error: null,
		};
	}

	const edgeAvailable = Boolean(uvBin);
	const kokoroAvailable = Boolean(uvBin);
	const macOsAvailable = process.platform === "darwin" && sayCache.voices.length > 0;

	return {
		platform: process.platform,
		defaultEngine: edgeAvailable ? "edge-neural" : kokoroAvailable ? "kokoro" : macOsAvailable ? "macos-say" : "browser",
		engines: {
			"edge-neural": {
				available: edgeAvailable,
				workerRunning: Boolean(
					state.edgeWorker.port && state.edgeWorker.proc && state.edgeWorker.proc.exitCode === null,
				),
				voices: [...EDGE_NEURAL_VOICES],
			},
			kokoro: {
				available: kokoroAvailable,
				uvAvailable: Boolean(uvBin),
				modelsReady,
				workerRunning: Boolean(state.worker.port && state.worker.proc && state.worker.proc.exitCode === null),
				setup: { ...state.setup },
				voices: [...KOKORO_CURATED_VOICES],
			},
			"macos-say": {
				available: macOsAvailable,
				voices: [...sayCache.voices],
			},
		},
	};
}

/**
 * Synthesize a single speech chunk into MP3/WAV bytes using the requested engine,
 * with automatic offline fallback (Edge Neural -> Kokoro-82M -> macOS say).
 */
export async function synthesizeLocalTts(req: SynthesizeLocalTtsRequest): Promise<SynthesizeLocalTtsResult> {
	const text = (req.text ?? "").trim();
	if (!text) {
		throw new Error("TTS text must not be empty");
	}
	if (text.length > 600) {
		throw new Error("TTS text exceeds 600 character limit");
	}

	const requestedEngine = req.engine ?? "edge-neural";
	const voice = typeof req.voice === "string" ? req.voice.trim() : "auto";
	const rate = typeof req.rate === "number" && Number.isFinite(req.rate)
		? Math.max(0.7, Math.min(1.6, req.rate))
		: 1.04;

	if (requestedEngine === "macos-say") {
		const audio = await synthesizeWithMacOsSay(text, voice, rate);
		return { audio, contentType: "audio/wav", engine: "macos-say" };
	}

	// Primary natural girl voice: Edge Neural TTS (XiaoyiNeural / XiaoxiaoNeural), with offline fallback
	if (requestedEngine === "edge-neural") {
		const uvBin = await resolveUvBinary();
		if (uvBin) {
			try {
				const audio = await synthesizeWithEdgeNeural(text, voice, rate);
				return { audio, contentType: "audio/mpeg", engine: "edge-neural" };
			} catch (err) {
				const reason = err instanceof Error ? err.message : "edge-offline-fallback";
				// Offline fallback 1: local Kokoro-82M if models are ready
				if (areKokoroModelsReady()) {
					try {
						const audio = await synthesizeWithKokoro(text, "auto", rate);
						return { audio, contentType: "audio/wav", engine: "kokoro", fallbackReason: reason };
					} catch {
						/* fall through to macOS say */
					}
				}
				// Offline fallback 2: macOS say
				if (process.platform === "darwin") {
					const audio = await synthesizeWithMacOsSay(text, "auto", rate);
					return { audio, contentType: "audio/wav", engine: "macos-say", fallbackReason: reason };
				}
				throw err;
			}
		}
		if (process.platform === "darwin") {
			const audio = await synthesizeWithMacOsSay(text, "auto", rate);
			return { audio, contentType: "audio/wav", engine: "macos-say", fallbackReason: "uv-not-installed" };
		}
		throw new Error("No server TTS engine available on this platform");
	}

	// Local offline neural path: Kokoro-82M
	const uvBin = await resolveUvBinary();
	if (uvBin && areKokoroModelsReady()) {
		try {
			const audio = await synthesizeWithKokoro(text, voice, rate);
			return { audio, contentType: "audio/wav", engine: "kokoro" };
		} catch (err) {
			// Graceful degradation to macOS say if worker fails
			if (process.platform === "darwin") {
				const audio = await synthesizeWithMacOsSay(text, "auto", rate);
				return {
					audio,
					contentType: "audio/wav",
					engine: "macos-say",
					fallbackReason: err instanceof Error ? err.message : "kokoro-worker-error",
				};
			}
			throw err;
		}
	}

	// Auto-download Kokoro weights in background on first use while serving immediate macOS say audio
	if (uvBin && !areKokoroModelsReady()) {
		const state = getGlobalState();
		if (state.setup.status === "idle") {
			void startKokoroModelSetup();
		}
		if (process.platform === "darwin") {
			const audio = await synthesizeWithMacOsSay(text, "auto", rate);
			return {
				audio,
				contentType: "audio/wav",
				engine: "macos-say",
				fallbackReason: "kokoro-downloading",
			};
		}
		throw new Error("Kokoro models are downloading; please retry shortly or use browser voice");
	}

	// No uv installed: fall back to macOS say
	if (process.platform === "darwin") {
		const audio = await synthesizeWithMacOsSay(text, "auto", rate);
		return {
			audio,
			contentType: "audio/wav",
			engine: "macos-say",
			fallbackReason: "uv-not-installed",
		};
	}

	throw new Error("No local server TTS engine available on this platform");
}
