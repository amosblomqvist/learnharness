/** Managed Parakeet model, adapted from PR #905 (and its downloader from #478). */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { LocalSttModelState } from "../../core/local-stt.ts";
import { TINYASR_PACKS, tinyAsrModelId } from "../../core/tinyasr.ts";

export interface LocalSttModelFile {
	name: string;
	size: number;
	sha256: string;
}

export interface LocalSttModelSpec {
	id: string;
	label: string;
	repo: string;
	revision: string;
	/** Repository folder holding the files, when not its root. */
	folder?: string;
	files: readonly LocalSttModelFile[];
}

/** NVIDIA Parakeet TDT 0.6B v3 (CC-BY-4.0), int8 export by the sherpa-onnx project. */
export const PARAKEET_V3: LocalSttModelSpec = {
	id: "parakeet-tdt-0.6b-v3-int8",
	label: "Parakeet v3",
	repo: "csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8",
	revision: "ed5d745623472f97cfc2e6c2916ee248798fc5a8",
	files: [
		{ name: "tokens.txt", size: 93_939, sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d" },
		{ name: "decoder.int8.onnx", size: 11_845_274, sha256: "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5" },
		{ name: "joiner.int8.onnx", size: 6_355_277, sha256: "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98" },
		{ name: "encoder.int8.onnx", size: 652_282_294, sha256: "1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479" },
	],
};

/** TinyASR by Telegram (Apache-2.0): one language pack plus Silero VAD (MIT). */
export function tinyAsrSpec(id: string): LocalSttModelSpec | undefined {
	const pack = TINYASR_PACKS.find((item) => tinyAsrModelId(item) === id);
	return pack && {
		id,
		label: "TinyASR",
		repo: "TelegramMessenger/TinyASR",
		revision: "0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239",
		folder: "models",
		files: [
			{ name: `${pack.name}.tzf.gz`, size: pack.size, sha256: pack.sha256 },
			{ name: "silero_vad.onnx.gz", size: 1_936_861, sha256: "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13" },
		],
	};
}

export function modelFileUrl(spec: LocalSttModelSpec, name: string): string {
	return `https://huggingface.co/${spec.repo}/resolve/${spec.revision}/${spec.folder ? `${spec.folder}/` : ""}${encodeURIComponent(name)}`;
}

export function modelBytes(spec: LocalSttModelSpec): number {
	return spec.files.reduce((total, file) => total + file.size, 0);
}

export const DOWNLOAD_CANCELLED = "Download cancelled";
const DOWNLOAD_TIMEOUT_MS = 60 * 60_000;
const DOWNLOAD_STALL_MS = 60_000;

interface ActiveDownload {
	receivedBytes: number;
	controller: AbortController;
	promise: Promise<void>;
}

export interface LocalSttModelOptions {
	spec: LocalSttModelSpec;
	dir: string;
	fetchImpl?: typeof fetch;
	stallMs?: number;
	timeoutMs?: number;
}

export function createLocalSttModel(options: LocalSttModelOptions) {
	const { spec, dir } = options;
	const partial = `${dir}.partial`;
	const request = options.fetchImpl ?? fetch;
	const totalBytes = modelBytes(spec);
	let active: ActiveDownload | null = null;
	let lastError: string | undefined;

	// Hashes are verified before publishing; check for missing/truncated files
	// on status/load without re-reading hundreds of MiB on each poll.
	const installed = () => {
		try {
			if (!fs.lstatSync(dir).isDirectory()) return false;
			return spec.files.every((file) => {
				const stat = fs.lstatSync(path.join(dir, file.name));
				return stat.isFile() && stat.size === file.size;
			});
		} catch {
			return false;
		}
	};

	async function fetchFile(file: LocalSttModelFile, target: string, download: ActiveDownload) {
		const signal = download.controller.signal;
		let timer: ReturnType<typeof setTimeout>;
		function resetStallTimer() {
			clearTimeout(timer);
			timer = setTimeout(() => download.controller.abort(new Error("Model download stalled")), options.stallMs ?? DOWNLOAD_STALL_MS);
			timer.unref?.();
		}
		resetStallTimer();
		try {
			const res = await request(modelFileUrl(spec, file.name), { signal, redirect: "follow" });
			if (!res.ok || !res.body) {
				await res.body?.cancel().catch(() => {});
				throw new Error(`Download failed: HTTP ${res.status}`);
			}
			const hash = createHash("sha256");
			let fileBytes = 0;
			const counter = new Transform({
				transform(chunk: Buffer, _encoding, done) {
					resetStallTimer();
					fileBytes += chunk.length;
					if (fileBytes > file.size) return done(new Error("Download is larger than expected"));
					download.receivedBytes += chunk.length;
					hash.update(chunk);
					done(null, chunk);
				},
			});
			await pipeline(
				Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]),
				counter,
				fs.createWriteStream(target, { flags: "wx" }),
				{ signal },
			);
			if (fileBytes !== file.size) throw new Error("Download ended early");
			if (hash.digest("hex") !== file.sha256) throw new Error("Model integrity check failed (checksum mismatch)");
		} finally {
			clearTimeout(timer!);
		}
	}

	async function run(download: ActiveDownload) {
		const signal = download.controller.signal;
		const timer = setTimeout(() => download.controller.abort(new Error("Model download timed out")), options.timeoutMs ?? DOWNLOAD_TIMEOUT_MS);
		timer.unref?.();
		try {
			fs.rmSync(partial, { recursive: true, force: true });
			fs.mkdirSync(partial, { recursive: true });
			for (const file of spec.files) await fetchFile(file, path.join(partial, file.name), download);
			// Never publish a partial, corrupt or cancelled model.
			signal.throwIfAborted();
			fs.rmSync(dir, { recursive: true, force: true });
			fs.renameSync(partial, dir);
		} finally {
			clearTimeout(timer);
			fs.rmSync(partial, { recursive: true, force: true });
		}
	}

	function download(): Promise<void> {
		if (active) return active.promise;
		if (installed()) return Promise.resolve();
		lastError = undefined;
		const current: ActiveDownload = { receivedBytes: 0, controller: new AbortController(), promise: Promise.resolve() };
		current.promise = run(current).catch((error: unknown) => {
			const reason = current.controller.signal.aborted ? current.controller.signal.reason : error;
			const message = reason instanceof Error ? reason.message : "Download failed";
			if (message !== DOWNLOAD_CANCELLED) lastError = message.slice(0, 300);
			throw new Error(message);
		}).finally(() => { active = null; });
		active = current;
		return current.promise;
	}

	return {
		spec,
		status(): LocalSttModelState {
			if (active) return { state: "downloading", receivedBytes: active.receivedBytes, totalBytes };
			if (installed()) return { state: "ready", totalBytes };
			return lastError ? { state: "missing", totalBytes, error: lastError } : { state: "missing", totalBytes };
		},
		directory(): string | null {
			return !active && installed() ? dir : null;
		},
		download,
		async remove(): Promise<void> {
			if (active) {
				active.controller.abort(new Error(DOWNLOAD_CANCELLED));
				await active.promise.catch(() => {});
			}
			lastError = undefined;
			fs.rmSync(dir, { recursive: true, force: true });
			fs.rmSync(partial, { recursive: true, force: true });
		},
	};
}

export type LocalSttModel = ReturnType<typeof createLocalSttModel>;
