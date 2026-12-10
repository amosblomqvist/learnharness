/**
 * Apple's on-device recognizer (SpeechAnalyzer, macOS 26+), the "apple"
 * dictation engine. apple-speech.swift is a small
 * executable that runs once per call (status, install, transcribe), so a
 * crash or hang fails that call and never the server. macOS owns the
 * language models: it downloads them on request and shares them with other
 * apps, so there is nothing here to remove.
 *
 * The packaged server ships a signed build at <cwd>/bin/apple-speech
 * (scripts/build-server.mjs). A checkout compiles the source on first use
 * into .next/apple-speech/ when the Swift toolchain can; without either,
 * Apple Speech is unavailable and the engine picker doesn't offer it.
 */
import { createHash } from "node:crypto";
import { execFile, spawn as spawnChild, type ChildProcess, type SpawnOptions } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AppleSpeechLocale, AppleSpeechModelState, AppleSpeechStatus } from "../../core/dictation.ts";
import { transcriberEnv } from "./runtime.ts";

/** Arguments shared with scripts/build-server.mjs. macOS 26 introduced SpeechAnalyzer. */
export function appleSpeechSwiftcArgs(arch: string = process.arch): string[] {
	return ["swiftc", "-parse-as-library", "-O", "-target", `${arch === "x64" ? "x86_64" : "arm64"}-apple-macos26.0`];
}

/** Darwin 25 is macOS 26. */
export function appleSpeechPlatform(platform: string = process.platform, release: string = os.release()): boolean {
	return platform === "darwin" && Number.parseInt(release, 10) >= 25;
}

const STATUS_TIMEOUT_MS = 15_000;
/** A ten-minute clip transcribes in seconds; this only catches a hang. */
const TRANSCRIBE_TIMEOUT_MS = 120_000;
/** The locale list changes only when a model is installed or evicted. */
const PROBE_TTL_MS = 30_000;

interface Probe {
	available: boolean;
	locale: string | null;
	locales: AppleSpeechLocale[];
}

type Spawn = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

export interface AppleSpeechOptions {
	/** Resolves the helper executable, or null when Apple can't run here. */
	locate?: () => Promise<string | null>;
	spawnImpl?: Spawn;
	now?: () => number;
}

/** Runs the helper once. Resolves with its last JSON line; `onLine` sees every line. */
function runHelper(spawn: Spawn, binary: string, args: string[], options: {
	stdin?: Uint8Array;
	timeoutMs?: number;
	onLine?: (line: Record<string, unknown>) => void;
	onChild?: (child: ChildProcess) => void;
	signal?: AbortSignal;
}): Promise<Record<string, unknown>> {
	return new Promise((resolve, reject) => {
		if (options.signal?.aborted) return reject(options.signal.reason);
		const child = spawn(binary, args, {
			env: transcriberEnv(process.env),
			stdio: [options.stdin ? "pipe" : "ignore", "pipe", "pipe"],
		});
		options.onChild?.(child);
		const abort = () => child.kill("SIGKILL");
		options.signal?.addEventListener("abort", abort, { once: true });
		let stdout = "";
		let stderr = "";
		let last: Record<string, unknown> | null = null;
		const timer = options.timeoutMs ? setTimeout(() => child.kill("SIGKILL"), options.timeoutMs) : null;
		const take = (line: string) => {
			if (!line.trim()) return;
			try {
				const parsed = JSON.parse(line) as Record<string, unknown>;
				last = parsed;
				options.onLine?.(parsed);
			} catch {}
		};
		child.stdout?.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
			let at: number;
			while ((at = stdout.indexOf("\n")) >= 0) {
				take(stdout.slice(0, at));
				stdout = stdout.slice(at + 1);
			}
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			stderr = (stderr + chunk.toString("utf8")).slice(-2000);
		});
		child.on("error", (error) => {
			if (timer) clearTimeout(timer);
			options.signal?.removeEventListener("abort", abort);
			reject(error);
		});
		child.on("close", (code, signal) => {
			if (timer) clearTimeout(timer);
			options.signal?.removeEventListener("abort", abort);
			if (options.signal?.aborted) return reject(options.signal.reason);
			take(stdout);
			const reply = last as Record<string, unknown> | null;
			if (reply && typeof reply.error === "string") return reject(new Error(reply.error.slice(0, 300)));
			if (code === 0 && reply) return resolve(reply);
			const detail = signal ? `signal ${signal}` : `exit code ${code}`;
			const tail = stderr.trim().split("\n").pop();
			reject(new Error(`Apple speech recognition stopped unexpectedly (${detail})${tail ? `: ${tail.slice(0, 200)}` : ""}`));
		});
		if (options.stdin && child.stdin) {
			child.stdin.on("error", () => {});
			child.stdin.end(options.stdin);
		}
	});
}

function parseProbe(reply: Record<string, unknown>): Probe {
	const locales = Array.isArray(reply.locales)
		? reply.locales.flatMap((entry): AppleSpeechLocale[] => {
			const item = entry as Record<string, unknown>;
			return typeof item?.id === "string" && typeof item.label === "string" && typeof item.installed === "boolean"
				? [{ id: item.id, label: item.label, installed: item.installed }]
				: [];
		})
		: [];
	return {
		available: reply.available === true && locales.length > 0,
		locale: typeof reply.locale === "string" ? reply.locale : null,
		locales,
	};
}

/** The helper next to the packaged server, else one compiled from this checkout's source. */
export function locateAppleSpeech(cwd: string = process.cwd()): () => Promise<string | null> {
	let located: Promise<string | null> | null = null;
	return () => {
		if (!appleSpeechPlatform()) return Promise.resolve(null);
		located ??= (async () => {
			const packaged = path.join(/* turbopackIgnore: true */ cwd, "bin", "apple-speech");
			if (fs.existsSync(packaged)) return packaged;
			const source = path.join(/* turbopackIgnore: true */ cwd, "src", "server", "local-stt", "apple-speech.swift");
			if (!fs.existsSync(source)) return null;
			const digest = createHash("sha256").update(fs.readFileSync(source)).digest("hex").slice(0, 12);
			const dir = path.join(/* turbopackIgnore: true */ cwd, ".next", "apple-speech");
			const out = path.join(dir, `apple-speech-${digest}`);
			if (fs.existsSync(out)) return out;
			fs.mkdirSync(dir, { recursive: true });
			const partial = `${out}.${process.pid}.partial`;
			try {
				await new Promise<void>((resolve, reject) => {
					execFile("xcrun", [...appleSpeechSwiftcArgs(), source, "-o", partial], { timeout: 180_000 }, (error) => error ? reject(error) : resolve());
				});
				fs.renameSync(partial, out);
				return out;
			} catch (error) {
				fs.rmSync(partial, { force: true });
				console.warn(`[dictation] Apple speech helper could not be compiled; Apple Speech is unavailable: ${error instanceof Error ? error.message.split("\n")[0] : error}`);
				return null;
			}
		})();
		return located;
	};
}

export function createAppleSpeech(options: AppleSpeechOptions = {}) {
	const locate = options.locate ?? locateAppleSpeech();
	const spawn: Spawn = options.spawnImpl ?? ((command, args, spawnOptions) => spawnChild(command, args, spawnOptions));
	const now = options.now ?? Date.now;
	const probes = new Map<string, { at: number; probe: Promise<Probe | null> }>();
	const installs = new Map<string, { fraction: number; child: ChildProcess | null; cancelled: boolean }>();
	const failures = new Map<string, string>();

	const forget = () => probes.clear();

	/** Null when Apple can't run here: no helper, or SpeechTranscriber unavailable. */
	function probe(requested?: string): Promise<Probe | null> {
		const key = requested ?? "";
		const cached = probes.get(key);
		if (cached && now() - cached.at < PROBE_TTL_MS) return cached.probe;
		const next = (async () => {
			const binary = await locate();
			if (!binary) return null;
			const reply = await runHelper(spawn, binary, requested ? ["status", requested] : ["status"], { timeoutMs: STATUS_TIMEOUT_MS });
			const parsed = parseProbe(reply);
			return parsed.available && parsed.locale ? parsed : null;
		})().catch((error: unknown) => {
			console.warn(`[dictation] Apple speech recognition unavailable: ${error instanceof Error ? error.message : error}`);
			return null;
		});
		probes.set(key, { at: now(), probe: next });
		// A failed probe is retried on the next request, not cached.
		void next.then((result) => {
			if (!result && probes.get(key)?.probe === next) probes.delete(key);
		});
		return next;
	}

	function modelState(probe: Probe, locale: string): AppleSpeechModelState {
		const install = installs.get(locale);
		if (install) return { state: "downloading", fraction: install.fraction };
		if (probe.locales.find((item) => item.id === locale)?.installed) return { state: "ready" };
		const error = failures.get(locale);
		return error ? { state: "missing", error } : { state: "missing" };
	}

	return {
		/** The engine's status for the saved language (unset or unsupported: the Mac's). */
		async status(requested?: string): Promise<AppleSpeechStatus> {
			const result = await probe(requested);
			if (!result?.locale) return { available: false };
			const locale = result.locale;
			const label = result.locales.find((item) => item.id === locale)?.label ?? locale;
			return { ...modelState(result, locale), available: true, locale, label, locales: result.locales };
		},

		/** Whether a language is one this Mac's recognizer offers. */
		async supports(locale: string): Promise<boolean> {
			const result = await probe();
			return Boolean(result?.locales.some((item) => item.id === locale));
		},

		/** Asks macOS for the language's model and returns at once; status shows the progress. */
		install(locale: string): void {
			if (installs.has(locale)) return;
			const entry: { fraction: number; child: ChildProcess | null; cancelled: boolean } = { fraction: 0, child: null, cancelled: false };
			installs.set(locale, entry);
			failures.delete(locale);
			void (async () => {
				try {
					const binary = await locate();
					if (!binary) throw new Error("Apple speech recognition is unavailable");
					await runHelper(spawn, binary, ["install", locale], {
						onChild: (child) => { entry.child = child; if (entry.cancelled) child.kill(); },
						onLine: (line) => {
							if (typeof line.progress === "number") entry.fraction = Math.min(1, Math.max(0, line.progress));
						},
					});
				} catch (error) {
					if (!entry.cancelled) failures.set(locale, error instanceof Error ? error.message : "The speech model could not be downloaded");
				} finally {
					if (installs.get(locale) === entry) installs.delete(locale);
					forget();
				}
			})();
		},

		/** Stops a download in progress; the models themselves belong to macOS. */
		cancel(locale: string): void {
			const entry = installs.get(locale);
			if (!entry) return;
			entry.cancelled = true;
			entry.child?.kill();
		},

		/** `pcm`: mono 16 kHz signed 16-bit little-endian samples. */
		async transcribe(locale: string, pcm: Uint8Array, signal?: AbortSignal): Promise<string> {
			const binary = await locate();
			if (!binary) throw new Error("Apple speech recognition is unavailable");
			const reply = await runHelper(spawn, binary, ["transcribe", locale], { stdin: pcm, timeoutMs: TRANSCRIBE_TIMEOUT_MS, signal });
			return typeof reply.text === "string" ? reply.text : "";
		},
	};
}

export type AppleSpeech = ReturnType<typeof createAppleSpeech>;
