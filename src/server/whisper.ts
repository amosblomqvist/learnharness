import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { ROOT } from "../../config.ts";

/**
 * On-device dictation (Just Learn Things, plan 6): Whisper Large v3 Turbo
 * through mlx-whisper, in one long-lived Python worker that keeps the model
 * loaded. Audio never leaves the machine. The worker runs through `uv`, so
 * mlx-whisper needs no global install; the model comes from the Hugging
 * Face cache (downloaded on first use if it is not there yet).
 */

export const WHISPER_MODEL = "mlx-community/whisper-large-v3-turbo";
export const WHISPER_MODEL_LABEL = "Whisper Large v3 Turbo";

export type WhisperState =
	| { state: "unsupported"; message: string }
	| { state: "missing-uv"; message: string }
	| { state: "idle" | "starting" | "ready" }
	| { state: "failed"; message: string };

type Pending = { resolve: (text: string) => void; reject: (error: Error) => void };

/** Test seams. */
export const whisperDeps = {
	platform: () => `${process.platform}-${process.arch}`,
	findUv: (): string | null => {
		const home = os.homedir();
		const candidates = [process.env.LH_UV_PATH, "/opt/homebrew/bin/uv", "/usr/local/bin/uv", path.join(home, ".local", "bin", "uv"), path.join(home, ".cargo", "bin", "uv")];
		return candidates.find((p): p is string => !!p && fs.existsSync(p)) ?? null;
	},
	/** The cached model's snapshot folder (config + weights), or null. */
	modelPath: (): string | null => {
		const hub = process.env.HF_HUB_CACHE ?? path.join(process.env.HF_HOME ?? path.join(os.homedir(), ".cache", "huggingface"), "hub");
		const snapshots = path.join(hub, `models--${WHISPER_MODEL.replace("/", "--")}`, "snapshots");
		try {
			for (const name of fs.readdirSync(snapshots)) {
				const dir = path.join(snapshots, name);
				if (fs.existsSync(path.join(dir, "config.json")) && fs.readdirSync(dir).some((f) => f.endsWith(".safetensors") || f.endsWith(".npz"))) return dir;
			}
		} catch { /* not cached */ }
		return null;
	},
	/** `model` is a local snapshot folder when cached, else the repo id (downloads once). */
	spawnWorker: (uv: string, model: string): ChildProcessWithoutNullStreams =>
		spawn(uv, ["run", "--quiet", "--with", "mlx-whisper", "python", path.join(/* turbopackIgnore: true */ ROOT, "src", "server", "whisper", "worker.py"), model], {
			env: { ...process.env, PYTHONUNBUFFERED: "1" },
			stdio: ["pipe", "pipe", "pipe"],
		}),
};

// One worker per server process. State lives on globalThis because Next dev
// gives each route its own module instances (the jobs.ts lesson); a
// module-level variable would start a second worker and load the model twice.
type WhisperGlobal = { worker: ChildProcessWithoutNullStreams | null; ready: Promise<void> | null; state: WhisperState; pending: Map<string, Pending> };
const g = globalThis as typeof globalThis & { __jltWhisper?: WhisperGlobal };
const W = (g.__jltWhisper ??= { worker: null, ready: null, state: { state: "idle" }, pending: new Map() });
const pending = W.pending;

export function whisperState(): WhisperState {
	if (whisperDeps.platform() !== "darwin-arm64") return { state: "unsupported", message: "On-device dictation needs a Mac with Apple silicon." };
	if (W.state.state === "idle" && !whisperDeps.findUv()) return { state: "missing-uv", message: "On-device dictation needs uv (brew install uv)." };
	return W.state;
}

function fail(message: string) {
	W.state = { state: "failed", message };
	for (const p of pending.values()) p.reject(new Error(message));
	pending.clear();
	W.worker = null;
	W.ready = null;
}

/** Start the worker (and load the model) if it is not running. */
export function warmWhisper(): Promise<void> {
	const current = whisperState();
	if (current.state === "unsupported" || current.state === "missing-uv") return Promise.reject(new Error(current.message));
	if (W.ready) return W.ready;
	const uv = whisperDeps.findUv()!;
	W.state = { state: "starting" };
	const child = whisperDeps.spawnWorker(uv, whisperDeps.modelPath() ?? WHISPER_MODEL);
	W.worker = child;
	let stderr = "";
	W.ready = new Promise<void>((resolve, reject) => {
		let buffered = "";
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => {
			buffered += chunk;
			let newline;
			while ((newline = buffered.indexOf("\n")) >= 0) {
				const line = buffered.slice(0, newline).trim();
				buffered = buffered.slice(newline + 1);
				if (!line) continue;
				let msg: { ready?: boolean; id?: string; text?: string; error?: string };
				try { msg = JSON.parse(line); } catch { continue; }
				if (msg.ready) { W.state = { state: "ready" }; resolve(); continue; }
				const waiter = msg.id ? pending.get(msg.id) : undefined;
				if (!waiter) continue;
				pending.delete(msg.id!);
				if (msg.error) waiter.reject(new Error(msg.error));
				else waiter.resolve(msg.text ?? "");
			}
		});
		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-2000); });
		child.on("error", (error) => { fail(`Couldn't start the dictation worker: ${error.message}`); reject(error); });
		child.on("exit", (code) => {
			if (W.worker !== child) return;
			const last = stderr.trim().split("\n").at(-1) ?? "";
			const message = `The dictation worker stopped (${code ?? "signal"})${last ? `: ${last}` : ""}`;
			fail(message);
			reject(new Error(message));
		});
	});
	W.ready.catch(() => {});
	return W.ready;
}

/** 16 kHz mono 16-bit PCM → a WAV file's bytes. */
export function pcmToWav(pcm: Buffer, sampleRate = 16000): Buffer {
	const header = Buffer.alloc(44);
	header.write("RIFF", 0);
	header.writeUInt32LE(36 + pcm.length, 4);
	header.write("WAVE", 8);
	header.write("fmt ", 12);
	header.writeUInt32LE(16, 16);
	header.writeUInt16LE(1, 20); // PCM
	header.writeUInt16LE(1, 22); // mono
	header.writeUInt32LE(sampleRate, 24);
	header.writeUInt32LE(sampleRate * 2, 28);
	header.writeUInt16LE(2, 32);
	header.writeUInt16LE(16, 34);
	header.write("data", 36);
	header.writeUInt32LE(pcm.length, 40);
	return Buffer.concat([header, pcm]);
}

/** Whisper's language code for a stored dictation language ("en-US" → "en"; "multi" → detect). */
export function whisperLanguage(language: string | null | undefined): string | null {
	if (!language || language === "multi") return null;
	return language.split("-")[0]!.toLowerCase();
}

export async function transcribePcm(pcm: Buffer, language?: string | null): Promise<string> {
	if (pcm.length < 3200) return ""; // under 0.1s: nothing to hear
	await warmWhisper();
	const child = W.worker;
	if (!child) throw new Error("The dictation worker is not running.");
	const id = randomUUID();
	const file = path.join(os.tmpdir(), `jlt-dictation-${id}.wav`);
	fs.writeFileSync(file, pcmToWav(pcm));
	try {
		return await new Promise<string>((resolve, reject) => {
			pending.set(id, { resolve, reject });
			child.stdin.write(`${JSON.stringify({ id, path: file, language: whisperLanguage(language) })}\n`);
		});
	} finally {
		fs.rmSync(file, { force: true });
	}
}

/** Tests only: forget the worker. */
export function resetWhisperForTests() {
	W.worker?.kill();
	W.worker = null;
	W.ready = null;
	W.state = { state: "idle" };
	pending.clear();
}
