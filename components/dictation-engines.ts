"use client";

import { deepgramListenUrl, DICTATION_MAX_PCM_BYTES, DICTATION_ENGINES, type DictationLanguage } from "@/src/core";
import type { DictationRunConfig } from "./dictation-preference";

export const DICTATION_KEYLESS = "Dictation needs a Deepgram key";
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
	/** Deepgram only: start a new stretch in this language. */
	switchLanguage?(language: DictationLanguage): void;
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

/** One run of speech in a single language, on its own socket. */
interface Stretch {
	index: number;
	language: DictationLanguage;
	finals: string[];
	socket: WebSocket | null;
	/** Frames waiting for this stretch's socket to open. */
	pending: Int16Array[];
	opened: boolean;
	/** The socket opened at least once, so the switch itself worked. */
	hasOpened: boolean;
	/** A language switch moved on from this stretch. */
	left: boolean;
	closed: boolean;
	retried: boolean;
}

/** Deepgram wire protocol, token cache, reconnect and completion live here.
 * Socket opens only after the mic graph is live; startup speech is queued.
 * Each language switch starts a new stretch with its own socket. */
function deepgramSession(config: DictationRunConfig, token: Promise<string>, events: SessionEvents): DictationSession {
	const done = completion();
	const stretches: Stretch[] = [];
	const addStretch = (language: DictationLanguage): Stretch => {
		const stretch: Stretch = { index: stretches.length, language, finals: [], socket: null, pending: [], opened: false, hasOpened: false, left: false, closed: false, retried: false };
		stretches.push(stretch);
		return stretch;
	};
	const current = () => stretches[stretches.length - 1]!;
	addStretch(config.language);
	let ended = false;
	let stopping = false;
	let connected = false;
	let everOpened = false;
	let safety: ReturnType<typeof setTimeout> | undefined;
	let safetyWaitsForOpen = false;
	const send = (ws: WebSocket, type: string) => ws.send(JSON.stringify({ type }));
	function closeAll() {
		clearTimeout(safety);
		for (const stretch of stretches) {
			const ws = stretch.socket;
			stretch.socket = null;
			stretch.pending = [];
			try { ws?.close(); } catch {}
		}
	}
	function settle(error?: unknown) {
		if (ended) return;
		ended = true;
		closeAll();
		const text = stretches.map(stretch => stretch.finals.join(" ")).filter(Boolean).join(" ");
		if (error) done.reject(text ? new DictationTransportError(text, error) : error);
		else done.resolve(text);
	}
	/** After Stop: 3 s once every socket has opened, 10 s while one still connects.
	 * Only the current stretch failing to open is an error; a left stretch that
	 * never opened is dropped silently. */
	function armSafety() {
		const waitsForOpen = stretches.some(stretch => !stretch.closed && !stretch.opened);
		if (safety !== undefined && waitsForOpen && safetyWaitsForOpen) return;
		clearTimeout(safety);
		safetyWaitsForOpen = waitsForOpen;
		safety = waitsForOpen
			? setTimeout(() => {
				const stretch = current();
				settle(!stretch.closed && !stretch.opened ? new Error("Deepgram connection timed out") : undefined);
			}, 10_000)
			: setTimeout(() => settle(), 3000);
	}
	function settleWhenClosed() {
		if (!stopping) return;
		if (stretches.every(stretch => stretch.closed)) settle();
		else armSafety();
	}
	function markClosed(stretch: Stretch) {
		stretch.closed = true;
		const ws = stretch.socket;
		stretch.socket = null;
		stretch.pending = [];
		try { ws?.close(); } catch {}
	}
	/** A left stretch flushes, then asks Deepgram for its last words and closes. */
	function leave(stretch: Stretch) {
		const ws = stretch.socket;
		if (!ws || ws.readyState !== WebSocket.OPEN) return;
		try { send(ws, "Finalize"); send(ws, "CloseStream"); }
		catch { markClosed(stretch); settleWhenClosed(); }
	}
	function fail(stretch: Stretch, error: Error) {
		// A stretch closed by Stop before its socket opened holds no audio to lose.
		if (ended || stretch.closed) return;
		stretch.socket = null;
		stretch.opened = false;
		// Only a switch that never connected failed as a switch; a stretch that
		// had opened fails as the first one does.
		const switchFailed = stretch.index > 0 && !stretch.hasOpened;
		// A left socket that opened keeps the words it already gave, and one with
		// no queued speech has none to lose: no retry and no error. After Stop a
		// left stretch is dropped. A left switch that never opened and holds
		// speech is a failed switch, retried like the current one.
		const dropped = () => stretch.left && (stretch.hasOpened || !stretch.pending.length || stopping);
		if (dropped()) { markClosed(stretch); settleWhenClosed(); return; }
		if (!stopping && !stretch.retried) {
			stretch.retried = true;
			mintFreshToken().then(jwt => open(stretch, jwt)).catch(() => {
				if (stretch.closed || dropped()) { markClosed(stretch); settleWhenClosed(); }
				else settle(switchFailed ? new Error("Could not switch dictation language") : new Error("Deepgram reconnect failed"));
			});
			return;
		}
		settle(stretch.retried && switchFailed ? new Error("Could not switch dictation language") : error);
	}
	function open(stretch: Stretch, jwt: string) {
		if (ended || stretch.closed) return;
		let ws: WebSocket;
		try { ws = new WebSocket(deepgramListenUrl(stretch.language), ["bearer", jwt]); }
		catch { settle(new Error("Could not connect to Deepgram")); return; }
		stretch.socket = ws;
		// Late results of a left stretch still count; only a replaced socket is ignored.
		const live = () => !ended && stretch.socket === ws;
		ws.addEventListener("open", () => {
			if (!live()) return;
			stretch.opened = true;
			stretch.hasOpened = true;
			try { for (const frame of stretch.pending) ws.send(frame); }
			catch { settle(new Error("Deepgram connection lost")); return; }
			stretch.pending = [];
			if (stretch.left) leave(stretch);
			else if (stopping) {
				try { send(ws, "CloseStream"); } catch { settle(new Error("Deepgram connection lost")); return; }
			}
			if (!everOpened) { everOpened = true; if (!stopping) events.ready(); }
			if (stopping) armSafety();
		});
		ws.addEventListener("message", event => {
			if (!live()) return;
			try {
				const msg = JSON.parse(event.data as string);
				const text: unknown = msg.channel?.alternatives?.[0]?.transcript;
				if (msg.type === "Results" && msg.is_final && typeof text === "string" && text) stretch.finals.push(text);
			} catch { /* ignore non-transcript events */ }
		});
		ws.addEventListener("close", event => {
			if (!live()) return;
			if (event.code !== 1000) { fail(stretch, new Error(`Deepgram connection lost (${event.code})`)); return; }
			stretch.socket = null;
			stretch.closed = true;
			// The current socket closing on its own ends the dictation, as a Stop would.
			if (stretch === current()) stopping = true;
			settleWhenClosed();
		});
	}
	return {
		result: done.result,
		connect: () => {
			connected = true;
			void token.then(jwt => open(stretches[0]!, jwt), settle);
		},
		push(frame) {
			if (ended || stopping) return;
			const stretch = current();
			if (stretch.socket?.readyState === WebSocket.OPEN) {
				try { stretch.socket.send(frame); } catch { settle(new Error("Deepgram connection lost")); }
			} else { stretch.pending.push(frame); if (stretch.pending.length > 256) stretch.pending.shift(); }
		},
		switchLanguage(language) {
			if (ended || stopping) return;
			const previous = current();
			if (language === previous.language) return;
			// Before the mic is live no socket is open yet: the first stretch
			// simply starts in the new language.
			if (!connected) { previous.language = language; return; }
			previous.left = true;
			leave(previous);
			const next = addStretch(language);
			warmTokens.mint().then(jwt => open(next, jwt)).catch((error: unknown) => fail(next, error instanceof Error ? error : new Error("Could not switch dictation language")));
		},
		finish() {
			if (ended || stopping) return;
			stopping = true;
			const stretch = current();
			if (stretch.socket?.readyState === WebSocket.OPEN) {
				try { send(stretch.socket, "CloseStream"); }
				catch { settle(new Error("Deepgram connection lost")); return; }
			}
			// A socket that never opened and holds no audio has nothing to wait for.
			for (const other of stretches) if (!other.closed && !other.opened && !other.pending.length) markClosed(other);
			settleWhenClosed();
		},
		cancel() { if (!ended) { ended = true; closeAll(); done.resolve(""); } },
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

/** Refuse missing setup before opening the mic. No other engine is tried. */
export async function startDictationSession(config: DictationRunConfig, events: SessionEvents, signal: AbortSignal): Promise<DictationSession> {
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
