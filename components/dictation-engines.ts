"use client";

import {
	deepgramListenUrl, DICTATION_MAX_PCM_BYTES, DICTATION_ENGINES, DICTATION_LANGUAGES,
	type PluginDictationEngine, type PluginDictationSession,
} from "@/src/core";
import type { DictationRunConfig } from "./dictation-preference";

export const DICTATION_KEYLESS = "Dictation needs a Deepgram key";
/** A plugin engine's start is unbounded work in someone else's code. Generous
 * enough for a first-use model load, short enough that a hung engine is not
 * mistaken for listening. */
export const ENGINE_START_TIMEOUT_MS = 20_000;
/** A local engine flushes its tail in finish(): a backlog that grows with how
 * long the learner spoke. Deepgram's 3s network net would cut it short. */
export const ENGINE_FINISH_TIMEOUT_MS = 60_000;
export const WARM_TOKEN_TTL_MS = 3 * 60_000;
export type WarmMinter = { mint: () => Promise<string>; refresh: () => void };

export function createWarmMinter(mint: () => Promise<string>, now: () => number = Date.now, ttlMs = WARM_TOKEN_TTL_MS): WarmMinter {
	let warm: { p: Promise<string>; at: number } | null = null;
	const m: WarmMinter = {
		mint: () => {
			if (!warm || now() - warm.at > ttlMs) {
				const p = mint().catch((error: unknown) => {
					if (warm?.p === p) warm = null;
					throw error;
				});
				warm = { p, at: now() };
			}
			return warm.p;
		},
		refresh: () => { warm = null; m.mint().catch(() => {}); },
	};
	return m;
}

export class DictationSetupError extends Error {
	constructor(message: string, readonly row: string) { super(message); }
}

async function mintFreshToken(): Promise<string> {
	const res = await fetch("/api/stt/token");
	const data = await res.json() as { token?: string; message?: string };
	if (!res.ok || !data.token) {
		if (res.status === 503) throw new DictationSetupError(DICTATION_KEYLESS, "DEEPGRAM_API_KEY");
		throw new Error(data.message ?? `Deepgram token route ${res.status}`);
	}
	return data.token;
}
const warmTokens = createWarmMinter(mintFreshToken);
export const warmDeepgram = () => warmTokens.refresh();

/** One transport for one immutable recording. Only the recorder delivers text.
 * A transport that ends itself settles the same promise as an explicit Stop. */
export interface DictationSession {
	connect(): void;
	push(frame: Int16Array): void;
	finish(): void;
	cancel(): void;
	result: Promise<string>;
}
interface SessionEvents { ready(): void; limit(): void }

/** A terminal streaming failure can still carry finalized speech. Unlike
 * cancel, transport failure must deliver these words before rejecting Finish. */
export class DictationTransportError extends Error {
	constructor(readonly transcript: string, cause: unknown) {
		super(cause instanceof Error ? cause.message : "Deepgram connection lost", { cause });
	}
}

function completion() {
	let resolve!: (text: string) => void;
	let reject!: (error: unknown) => void;
	const result = new Promise<string>((yes, no) => { resolve = yes; reject = no; });
	return { result, resolve, reject };
}

/** Deepgram wire protocol, token cache, reconnect and completion live here.
 * Socket opens only after the mic graph is live; startup speech is queued. */
function deepgramSession(config: DictationRunConfig, token: Promise<string>, events: SessionEvents): DictationSession {
	const done = completion();
	let socket: WebSocket | null = null;
	let pending: Int16Array[] = [];
	const finals: string[] = [];
	let ended = false;
	let stopping = false;
	let reconnects = 0;
	let safety: ReturnType<typeof setTimeout> | undefined;
	function close() {
		clearTimeout(safety);
		const ws = socket;
		socket = null;
		pending = [];
		try { ws?.close(); } catch {}
	}
	function settle(error?: unknown) {
		if (ended) return;
		ended = true;
		close();
		const text = finals.join(" ");
		if (error) done.reject(text ? new DictationTransportError(text, error) : error);
		else done.resolve(text);
	}
	function closeStream() {
		if (!socket || socket.readyState !== WebSocket.OPEN) return;
		try { socket.send(JSON.stringify({ type: "CloseStream" })); }
		catch { settle(new Error("Deepgram connection lost")); return; }
		clearTimeout(safety);
		safety = setTimeout(() => settle(), 3000);
	}
	function open(jwt: string) {
		if (ended) return;
		let ws: WebSocket;
		try { ws = new WebSocket(deepgramListenUrl(config.language), ["bearer", jwt]); }
		catch { settle(new Error("Could not connect to Deepgram")); return; }
		socket = ws;
		const live = () => !ended && socket === ws;
		ws.addEventListener("open", () => {
			if (!live()) return;
			try { for (const frame of pending) ws.send(frame); }
			catch { settle(new Error("Deepgram connection lost")); return; }
			pending = [];
			if (stopping) closeStream(); else events.ready();
		});
		ws.addEventListener("message", event => {
			if (!live()) return;
			try {
				const msg = JSON.parse(event.data as string);
				const text: unknown = msg.channel?.alternatives?.[0]?.transcript;
				if (msg.type === "Results" && msg.is_final && typeof text === "string" && text) finals.push(text);
			} catch { /* ignore non-transcript events */ }
		});
		ws.addEventListener("close", event => {
			if (!live()) return;
			if (event.code === 1000) { settle(); return; }
			socket = null;
			if (!stopping && reconnects++ < 1) {
				mintFreshToken().then(open).catch(() => settle(new Error("Deepgram reconnect failed")));
			} else settle(new Error(`Deepgram connection lost (${event.code})`));
		});
	}
	return {
		result: done.result,
		connect: () => { void token.then(open, settle); },
		push(frame) {
			if (ended || stopping) return;
			if (socket?.readyState === WebSocket.OPEN) {
				try { socket.send(frame); } catch { settle(new Error("Deepgram connection lost")); }
			} else { pending.push(frame); if (pending.length > 256) pending.shift(); }
		},
		finish() {
			if (ended || stopping) return;
			stopping = true;
			if (socket?.readyState === WebSocket.OPEN) closeStream();
			else if (!pending.length) settle();
			else safety = setTimeout(() => settle(new Error("Deepgram connection timed out")), 10_000);
		},
		cancel() { if (!ended) { ended = true; close(); done.resolve(""); } },
	};
}

function batchSession(config: DictationRunConfig, events: SessionEvents): DictationSession {
	const done = completion();
	const controller = new AbortController();
	let frames: Int16Array[] = [];
	let bytes = 0;
	let finishing = false;
	const label = DICTATION_ENGINES.find(engine => engine.id === config.engine)!.label;
	return {
		result: done.result,
		connect: events.ready,
		push(frame) {
			if (finishing || controller.signal.aborted) return;
			const remaining = DICTATION_MAX_PCM_BYTES - bytes;
			if (frame.byteLength > remaining) frame = frame.slice(0, remaining / 2);
			if (frame.length) { frames.push(frame); bytes += frame.byteLength; }
			if (bytes >= DICTATION_MAX_PCM_BYTES) events.limit();
		},
		finish() {
			if (finishing || controller.signal.aborted) return;
			finishing = true;
			const pcm = new Uint8Array(bytes);
			let offset = 0;
			for (const frame of frames) {
				pcm.set(new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength), offset);
				offset += frame.byteLength;
			}
			frames = [];
			if (!pcm.length) { done.resolve(""); return; }
			void (async () => {
				try {
					const response = await fetch(`/api/stt/transcribe/${config.engine}`, {
						method: "POST", headers: { "Content-Type": "application/octet-stream", "x-dictation-config": encodeURIComponent(JSON.stringify(config)) },
						body: pcm, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(300_000)]),
					});
					const body = await response.json() as { text?: unknown; message?: unknown };
					if (!response.ok || typeof body.text !== "string") throw new Error(typeof body.message === "string" ? body.message : `${label} transcription failed`);
					done.resolve(body.text);
				} catch (error) { done.reject(error); }
			})();
		},
		cancel() { frames = []; controller.abort(); done.resolve(""); },
	};
}

function isPluginDictationSession(value: unknown): value is PluginDictationSession {
	return !!value && typeof value === "object"
		&& typeof (value as PluginDictationSession).push === "function"
		&& typeof (value as PluginDictationSession).finish === "function"
		&& typeof (value as PluginDictationSession).cancel === "function";
}

/** Picker label for a stored dictation language code. */
export function dictationLanguageLabel(code: string | undefined): string {
	return DICTATION_LANGUAGES.find(item => item.code === code)?.label ?? "this language";
}

/** Adapter: a plugin engine's transport presented as the host's DictationSession.
 * The host owns the mic, the meter and the deferred transcript; the engine owns
 * only prepared PCM -> committed text. Defensive by design: every call into
 * plugin code is guarded, start and finish have watchdogs, and a failure still
 * delivers already-finalized words via DictationTransportError. */
function pluginDictationSession(engine: PluginDictationEngine, config: DictationRunConfig, events: SessionEvents, signal: AbortSignal): DictationSession {
	const done = completion();
	const finals: string[] = [];
	let plugin: PluginDictationSession | null = null;
	let pending: Int16Array[] = [];
	let ended = false;
	let stopping = false;
	let connecting = false;
	let startAbort: AbortController | null = null;
	let startWatch: ReturnType<typeof setTimeout> | undefined;
	let finishWatch: ReturnType<typeof setTimeout> | undefined;
	const safeCancel = (session: PluginDictationSession | null) => { try { session?.cancel(); } catch { /* plugin teardown is best effort */ } };
	function settle(error?: unknown, release = true) {
		if (ended) return;
		ended = true;
		clearTimeout(startWatch); clearTimeout(finishWatch);
		startAbort?.abort();
		startAbort = null;
		const session = plugin; plugin = null;
		// A session whose finish() resolved has already released what it opened;
		// cancel() there would be a second teardown the plugin never asked for.
		if (release) safeCancel(session);
		pending = [];
		const text = finals.join(" ");
		if (error) done.reject(text ? new DictationTransportError(text, error) : error);
		else done.resolve(text);
	}
	function finishPlugin() {
		if (ended || !plugin) return;
		stopping = true;
		clearTimeout(finishWatch);
		finishWatch = setTimeout(() => settle(new Error(`${engine.label} did not finish`)), ENGINE_FINISH_TIMEOUT_MS);
		let flushing: Promise<void>;
		try { flushing = Promise.resolve(plugin.finish()); }
		catch (error) { flushing = Promise.reject(error); }
		void flushing.then(() => settle(undefined, false), error => settle(error));
	}
	function failStart(error: unknown) { settle(error); }
	return {
		result: done.result,
		connect() {
			if (ended || connecting) return;
			connecting = true;
			const abort = new AbortController();
			startAbort = abort;
			const combined = AbortSignal.any([signal, abort.signal]);
			void (async () => {
				try {
					if (ended) return;
					startWatch = setTimeout(() => failStart(new Error(`${engine.label} did not start`)), ENGINE_START_TIMEOUT_MS);
					let opened: PluginDictationSession;
					try {
						opened = await engine.open({
							language: config.language,
							onTranscript: text => { if (!ended && text) finals.push(text); },
							onError: error => {
								if (ended) return;
								settle(error instanceof Error ? error : new Error(`${engine.label} failed`));
							},
							onClose: () => { if (!ended) settle(); },
							signal: combined,
						});
					} catch (error) {
						if (ended) return;
						throw error instanceof Error ? error : new Error(`${engine.label} could not start`);
					}
					if (ended) { safeCancel(opened); return; }
					if (!isPluginDictationSession(opened)) throw new Error(`${engine.label} did not return a usable session`);
					clearTimeout(startWatch);
					plugin = opened;
					for (const frame of pending) { try { opened.push(frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength) as ArrayBuffer); } catch (error) { settle(error); return; } }
					pending = [];
					if (stopping) { finishPlugin(); return; }
					events.ready();
				} catch (error) {
					if (!ended) failStart(error);
				}
			})();
		},
		push(frame) {
			if (ended || stopping) return;
			const bytes = frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength) as ArrayBuffer;
			if (plugin) {
				try { plugin.push(bytes); }
				catch (error) { settle(error); }
				return;
			}
			pending.push(frame);
			if (pending.length > 256) pending.shift();
		},
		finish() {
			if (ended || stopping) return;
			if (!plugin) {
				// Still opening: the finish budget governs from here, not the start one.
				stopping = true;
				clearTimeout(startWatch);
				finishWatch = setTimeout(() => settle(new Error(`${engine.label} did not finish`)), ENGINE_FINISH_TIMEOUT_MS);
				return;
			}
			finishPlugin();
		},
		cancel() {
			if (ended) return;
			settle();
		},
	};
}

/** Refuse missing setup before opening the mic. No other engine is tried. */
export async function startDictationSession(
	config: DictationRunConfig, events: SessionEvents, signal: AbortSignal,
	pluginEngines: readonly PluginDictationEngine[] = [],
): Promise<DictationSession> {
	const builtin = DICTATION_ENGINES.find(engine => engine.id === config.engine);
	if (!builtin) {
		const engine = pluginEngines.find(candidate => candidate.id === config.engine);
		if (!engine) throw new DictationSetupError("Choose a dictation engine in Settings.", "dictation");
		if (!engine.languages.includes(config.language)) {
			throw new DictationSetupError(`${engine.label} cannot transcribe ${dictationLanguageLabel(config.language)}`, "dictation");
		}
		// Preparation belongs before the microphone opens, as the plugin
		// contract promises: a first-use model download is cancellable through
		// the recording signal and must not time out like a stuck engine.
		// The start watchdog therefore bounds open(), never ready().
		if (engine.ready) {
			const status = await engine.ready(config.language, { signal });
			if (!status?.ready) {
				throw new Error(typeof status?.detail === "string" && status.detail ? status.detail : `${engine.label} is not ready`);
			}
		}
		return pluginDictationSession(engine, config, events, signal);
	}
	if (config.engine === "deepgram") {
		// Mint concurrently with mic initialization; the socket remains mic-gated.
		const token = warmTokens.mint();
		void token.catch(() => {});
		return deepgramSession(config, token, events);
	}
	if (config.engine === "parakeet") {
		const response = await fetch("/api/stt/local", { signal });
		const status = await response.json() as { model?: { state?: string } };
		if (!response.ok || status.model?.state !== "ready") throw new DictationSetupError("Download the Parakeet speech model", "dictation");
	} else if (config.engine === "custom") {
		if (!config.customBaseUrl || !config.customModel) throw new DictationSetupError("Set up the transcription server", "dictation");
	} else {
		const keyId = config.engine === "openai" ? "OPENAI_API_KEY" : "GROQ_API_KEY";
		const response = await fetch("/api/keys", { signal });
		const body = await response.json() as { keys?: { id: string; present: boolean }[] };
		if (!response.ok || !Array.isArray(body.keys)) throw new Error("Could not check dictation credentials");
		if (!body.keys.some(key => key.id === keyId && key.present)) throw new DictationSetupError(`Dictation needs ${config.engine === "openai" ? "an OpenAI" : "a Groq"} API key`, "dictation");
	}
	return batchSession(config, events);
}
