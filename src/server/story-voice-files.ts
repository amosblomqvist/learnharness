/**
 * The voice files: seven files downloaded once into data/story-voice, only when the learner asks.
 * Each is checked by size and SHA-256 and moved into place in one step; a damaged file is refused.
 * A partly downloaded file is resumed when the server supports ranges.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { PATHS } from "../../config.ts";
import type { StoryVoiceStatus } from "../core/story.ts";

const HF = "https://huggingface.co/yashsingh1/mms-forced-aligner-gguf/resolve/27a009eb567352da0f88adc3e4c02184dd8fe9fe/";
/** Pocket Reader's release of the models it exports from Kyutai's Pocket TTS (CC BY 4.0). Tests point it elsewhere. */
const VOICE_BASE_URL = () =>
	process.env.LH_STORY_VOICE_BASE_URL ?? "https://github.com/sargon17/pocket-reader/releases/download/voice-english_2026-10/";

export interface VoiceFile {
	name: string;
	url: () => string;
	bytes: number;
	sha256: string;
}
const own = (name: string, bytes: number, sha256: string, remote = name): VoiceFile => ({
	name,
	url: () => VOICE_BASE_URL() + remote,
	bytes,
	sha256,
});
export const VOICE_FILES: VoiceFile[] = [
	// Pocket Reader's phone copy: weights in 8-bit blocks of 32, 85 MB instead of 302 MB, as accurate as FP32 there.
	own("flow_lm_main.onnx", 85221975, "2b9ca367d8b3be5003c82e3dabeec2b7c26d42c58bdf80f3176a47cab740a03f", "flow_lm_main_8bit.onnx"),
	own("flow_lm_flow_int8.onnx", 9937248, "64dd8fd784f5f2975c778f738ac6672732403a5474c148969b3b0af78793b271"),
	own("mimi_decoder_int8.onnx", 22638279, "0dc86be7425d4c63922ecaf3b33eee8921a0f3a42b91f8d98119183758a2dced"),
	own("text_conditioner.onnx", 16388310, "102c80a66b6839928f43bf690e8cc29ac6fce6c40fa360a9cf5d8287bfa704f2"),
	own("tokenizer.model", 59339, "d461765ae179566678c93091c5fa6f2984c31bbe990bf1aa62d92c64d91bc3f6"),
	own("michael.kv", 3564308, "9a14d0a8ad3eb6522af57fb41d1175624fd9cf0adddcebf8b92d6b72f37a9214"),
	{
		name: "mms-forced-aligner-q4_k.gguf",
		url: () => HF + "mms-forced-aligner-q4_k.gguf",
		bytes: 205171744,
		sha256: "fe9fddf7040a98e3ed5d8792663556b1d35d58f82790917ed600367a6ec1e9c3",
	},
];

export interface VoiceFilesOptions {
	dir?: string;
	files?: VoiceFile[];
	fetch?: typeof fetch;
	/** False where the build has no voice program. */
	available: () => boolean;
	/** Called before the files are deleted, so a running voice ends first. */
	beforeRemove?: () => void;
}

const sizeOf = (file: string) => {
	try {
		return fs.statSync(file).size;
	} catch {
		return 0;
	}
};
const sha256Of = (file: string) =>
	new Promise<string>((resolve, reject) => {
		const hash = createHash("sha256");
		fs.createReadStream(file)
			.on("data", (c) => hash.update(c))
			.on("end", () => resolve(hash.digest("hex")))
			.on("error", reject);
	});

export function createVoiceFiles(options: VoiceFilesOptions) {
	const dir = options.dir ?? path.join(PATHS.data, "story-voice");
	const files = options.files ?? VOICE_FILES;
	const total = files.reduce((n, f) => n + f.bytes, 0);
	let state: { status: "downloading" | "failed"; error?: string } | undefined;
	let controller: AbortController | undefined;
	let running: Promise<void> | undefined;
	// Bytes of the file being fetched, so progress moves between whole files.
	let partial = 0;

	const complete = (f: VoiceFile) => sizeOf(path.join(dir, f.name)) === f.bytes;
	const allThere = () => files.every(complete);

	async function fetchOne(f: VoiceFile, signal: AbortSignal): Promise<void> {
		const final = path.join(dir, f.name);
		const part = final + ".part";
		let have = sizeOf(part);
		const resumed = have > 0;
		if (have < f.bytes) {
			const response = await (options.fetch ?? fetch)(f.url(), { signal, headers: have ? { Range: `bytes=${have}-` } : {} });
			// A server without ranges sends the whole file: start over.
			if (response.status !== 206) have = 0;
			if (!response.ok || !response.body) throw new Error(`The download failed (HTTP ${response.status}).`);
			partial = have;
			await pipeline(
				response.body as unknown as AsyncIterable<Uint8Array>,
				async function* (chunks: AsyncIterable<Uint8Array>) {
					for await (const chunk of chunks) {
						partial += chunk.length;
						yield chunk;
					}
				},
				fs.createWriteStream(part, { flags: have ? "a" : "w" }),
				{ signal },
			);
		}
		if (sizeOf(part) !== f.bytes || (await sha256Of(part)) !== f.sha256) {
			fs.rmSync(part, { force: true });
			// A part left from an older version of the file can't be resumed: fetch it once from the start.
			if (resumed) return fetchOne(f, signal);
			throw new Error(`${f.name} is damaged and was refused. Try again.`);
		}
		fs.renameSync(part, final);
	}

	async function run(signal: AbortSignal) {
		fs.mkdirSync(dir, { recursive: true });
		try {
			for (const f of files) {
				if (complete(f)) continue;
				await fetchOne(f, signal);
				partial = 0;
			}
			state = undefined;
		} catch (e) {
			partial = 0;
			// Cancelled by the learner: finished files stay, no failure to show.
			state = signal.aborted ? undefined : { status: "failed", error: e instanceof Error ? e.message : String(e) };
		}
	}

	return {
		dir,
		/** Every file is there: stories can be made. */
		ready: () => options.available() && allThere(),
		status(): StoryVoiceStatus {
			if (!options.available()) return { status: "unavailable", bytes: 0, total };
			const done = files.filter(complete).reduce((n, f) => n + f.bytes, 0);
			if (!state && allThere()) return { status: "ready", bytes: total, total };
			if (state?.status === "failed") return { status: "failed", bytes: done, total, error: state.error };
			return { status: running ? "downloading" : "missing", bytes: done + (running ? partial : 0), total };
		},
		/** Only a learner's click starts this. */
		download() {
			if (!options.available() || running || allThere()) return;
			state = { status: "downloading" };
			controller = new AbortController();
			running = run(controller.signal).finally(() => (running = controller = undefined));
		},
		cancel: () => controller?.abort(),
		async remove() {
			controller?.abort();
			await running;
			options.beforeRemove?.();
			fs.rmSync(dir, { recursive: true, force: true });
			state = undefined;
		},
		/** Resolves when a running download has ended. */
		settled: () => running ?? Promise.resolve(),
	};
}
