"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
	DEFAULT_LOCAL_TTS_PREFS,
	StreamingSpeechChunker,
	getCompanionBubbleVoiceUrl,
	sanitizeTextForSpeech,
	splitSpokenText,
	type LocalTtsEngine,
	type LocalTtsPrefs,
	type TtsStatusResponse,
} from "@/src/core";

const TTS_PREFS_KEY = "lh.companion.tts.prefs.v2";
const MAX_PREFETCH_AHEAD = 2;

function readStoredPrefs(): LocalTtsPrefs {
	if (typeof window === "undefined") return DEFAULT_LOCAL_TTS_PREFS;
	try {
		const raw = window.localStorage.getItem(TTS_PREFS_KEY);
		if (!raw) return DEFAULT_LOCAL_TTS_PREFS;
		const parsed = JSON.parse(raw) as Partial<LocalTtsPrefs>;
		return {
			...DEFAULT_LOCAL_TTS_PREFS,
			...parsed,
			rate:
				typeof parsed.rate === "number" && Number.isFinite(parsed.rate)
					? Math.max(0.8, Math.min(1.4, parsed.rate))
					: DEFAULT_LOCAL_TTS_PREFS.rate,
		};
	} catch {
		return DEFAULT_LOCAL_TTS_PREFS;
	}
}

interface QueueItem {
	id: number;
	text: string;
	messageId: string | null;
	staticAudioUrl?: string;
	status: "pending" | "fetching" | "ready" | "playing" | "browser" | "done" | "failed";
	audioBuffer?: AudioBuffer;
	engineUsed?: LocalTtsEngine;
	controller?: AbortController;
}

export interface SpeakTextOptions {
	/** Optional message ID so the transcript UI can highlight which message is playing. */
	messageId?: string;
	/** Interrupt current playback and clear queue before speaking. Default: true. */
	interrupt?: boolean;
	/** Speak even if master `prefs.enabled` is currently false (e.g. explicit click-to-read / test button). */
	force?: boolean;
}

export function useLocalTts() {
	const [prefs, setPrefs] = useState<LocalTtsPrefs>(DEFAULT_LOCAL_TTS_PREFS);
	const [hydrated, setHydrated] = useState(false);
	const [serverStatus, setServerStatus] = useState<TtsStatusResponse | null>(null);
	const [isSpeakingAudio, setIsSpeakingAudio] = useState(false);
	const [queuedCount, setQueuedCount] = useState(0);
	const [activeEngine, setActiveEngine] = useState<LocalTtsEngine | null>(null);
	const [activeMessageId, setActiveMessageId] = useState<string | null>(null);

	// 60fps real-time RMS audio envelope in [0, 1] — written directly in RAF loop with zero React re-renders
	const audioLevelRef = useRef<number>(0);

	const prefsRef = useRef(prefs);
	prefsRef.current = prefs;

	const queueRef = useRef<QueueItem[]>([]);
	const staticBufferCacheRef = useRef<Map<string, AudioBuffer>>(new Map());
	const nextItemIdRef = useRef(1);
	const generationRef = useRef(0);
	const activeSourceRef = useRef<AudioBufferSourceNode | null>(null);
	const audioCtxRef = useRef<AudioContext | null>(null);
	const analyserRef = useRef<AnalyserNode | null>(null);
	const timeDataRef = useRef<Float32Array<ArrayBuffer> | null>(null);
	const rafIdRef = useRef<number>(0);
	const browserSpeakingRef = useRef(false);
	const browserPulseRef = useRef(0);

	// Streaming incremental chunker state
	const chunkerRef = useRef<StreamingSpeechChunker>(
		new StreamingSpeechChunker({ skipCodeAndMath: DEFAULT_LOCAL_TTS_PREFS.skipCodeAndMath }),
	);
	const streamMessageIdRef = useRef<string | null>(null);

	// Hydrate persisted preferences on mount
	useEffect(() => {
		const stored = readStoredPrefs();
		setPrefs(stored);
		prefsRef.current = stored;
		chunkerRef.current = new StreamingSpeechChunker({ skipCodeAndMath: stored.skipCodeAndMath });
		setHydrated(true);
	}, []);

	// Persist preferences
	useEffect(() => {
		if (!hydrated) return;
		try {
			window.localStorage.setItem(TTS_PREFS_KEY, JSON.stringify(prefs));
		} catch {
			/* ignore storage quota */
		}
	}, [prefs, hydrated]);

	const refreshStatus = useCallback(async () => {
		try {
			const res = await fetch("/api/tts/status", { cache: "no-store" });
			if (!res.ok) return;
			const data = (await res.json()) as Partial<TtsStatusResponse> | null;
			if (data?.engines?.kokoro?.setup) {
				setServerStatus(data as TtsStatusResponse);
			}
		} catch {
			/* ignore transient network errors */
		}
	}, []);

	// Initial status fetch
	useEffect(() => {
		void refreshStatus();
	}, [refreshStatus]);

	// Poll status while Kokoro model weights are downloading in background
	const isDownloadingKokoro = serverStatus?.engines?.kokoro?.setup?.status === "downloading";
	useEffect(() => {
		if (!isDownloadingKokoro) return;
		const id = window.setInterval(() => {
			void refreshStatus();
		}, 1500);
		return () => window.clearInterval(id);
	}, [isDownloadingKokoro, refreshStatus]);

	const startKokoroSetup = useCallback(async () => {
		try {
			const res = await fetch("/api/tts/setup", { method: "POST" });
			if (!res.ok) return;
			const data = (await res.json()) as TtsStatusResponse;
			setServerStatus(data);
		} catch {
			/* ignore */
		}
	}, []);

	const syncQueueCounters = useCallback(() => {
		const active = queueRef.current.filter((it) => it.status !== "done" && it.status !== "failed");
		setQueuedCount(active.length);
		const playing = active.find((it) => it.status === "playing" || it.status === "browser");
		setIsSpeakingAudio(Boolean(playing));
		setActiveMessageId(playing?.messageId ?? active[0]?.messageId ?? null);
	}, []);

	const stopEnvelopeLoop = useCallback(() => {
		if (rafIdRef.current) {
			cancelAnimationFrame(rafIdRef.current);
			rafIdRef.current = 0;
		}
		audioLevelRef.current = 0;
	}, []);

	const startEnvelopeLoop = useCallback(() => {
		if (rafIdRef.current) return;

		const tick = () => {
			const analyser = analyserRef.current;
			const buf = timeDataRef.current;

			if (activeSourceRef.current && analyser && buf) {
				analyser.getFloatTimeDomainData(buf);
				let sumSq = 0;
				for (let i = 0; i < buf.length; i++) {
					const v = buf[i]!;
					sumSq += v * v;
				}
				const rms = Math.sqrt(sumSq / buf.length);
				// Speech RMS typically sits in 0.015..0.22; map sensitively into 0..1 with noise gate
				const rawLevel = rms < 0.012 ? 0 : Math.min(1, Math.pow(rms * 5.2, 0.85));
				audioLevelRef.current = audioLevelRef.current * 0.35 + rawLevel * 0.65;
				rafIdRef.current = requestAnimationFrame(tick);
				return;
			}

			if (browserSpeakingRef.current) {
				// Gentle envelope when browser Web Speech API fallback is speaking (no PCM access)
				browserPulseRef.current = Math.max(0.18, browserPulseRef.current * 0.9);
				const wave = 0.45 + 0.45 * Math.sin(performance.now() * 0.018);
				audioLevelRef.current = Math.min(1, wave * browserPulseRef.current);
				rafIdRef.current = requestAnimationFrame(tick);
				return;
			}

			audioLevelRef.current = 0;
			rafIdRef.current = 0;
		};

		rafIdRef.current = requestAnimationFrame(tick);
	}, []);

	const ensureAudioContext = useCallback((): AudioContext | null => {
		if (typeof window === "undefined") return null;
		const AudioCtx =
			window.AudioContext ||
			(window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
		if (!AudioCtx) return null;

		if (!audioCtxRef.current || audioCtxRef.current.state === "closed") {
			const ctx = new AudioCtx();
			const analyser = ctx.createAnalyser();
			analyser.fftSize = 256;
			analyser.smoothingTimeConstant = 0.65;
			analyser.connect(ctx.destination);
			audioCtxRef.current = ctx;
			analyserRef.current = analyser;
			timeDataRef.current = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
		}
		if (audioCtxRef.current.state === "suspended") {
			void audioCtxRef.current.resume().catch(() => {});
		}
		return audioCtxRef.current;
	}, []);

	// Forward ref for mutual recursion between pumpQueue / prefetch / playNext
	const pumpQueueRef = useRef<() => void>(() => {});

	const playWithBrowserSpeech = useCallback(
		(item: QueueItem, gen: number) => {
			if (typeof window === "undefined" || !("speechSynthesis" in window)) {
				item.status = "failed";
				queueRef.current = queueRef.current.filter((x) => x.id !== item.id);
				syncQueueCounters();
				pumpQueueRef.current();
				return;
			}

			item.status = "browser";
			item.engineUsed = "browser";
			setActiveEngine("browser");
			browserSpeakingRef.current = true;
			browserPulseRef.current = 0.85;
			syncQueueCounters();
			startEnvelopeLoop();

			const utter = new SpeechSynthesisUtterance(item.text);
			utter.rate = Math.max(0.8, Math.min(1.4, prefsRef.current.rate));
			utter.lang = /[\u3400-\u9FFF]/.test(item.text) ? "zh-CN" : "en-US";
			utter.onboundary = () => {
				browserPulseRef.current = 1.0;
			};
			const finish = () => {
				if (generationRef.current !== gen) return;
				browserSpeakingRef.current = false;
				item.status = "done";
				queueRef.current = queueRef.current.filter((x) => x.id !== item.id);
				if (queueRef.current.length === 0) {
					stopEnvelopeLoop();
				}
				syncQueueCounters();
				pumpQueueRef.current();
			};
			utter.onend = finish;
			utter.onerror = finish;

			try {
				window.speechSynthesis.speak(utter);
			} catch {
				finish();
			}
		},
		[startEnvelopeLoop, stopEnvelopeLoop, syncQueueCounters],
	);

	const fetchItemAudio = useCallback(
		async (item: QueueItem, gen: number) => {
			const currentPrefs = prefsRef.current;

			// Fast path: pre-rendered static MP3 asset for fixed companion bubble lines (0ms when cached!)
			if (item.staticAudioUrl) {
				const ctx = ensureAudioContext();
				const cached = staticBufferCacheRef.current.get(item.staticAudioUrl);
				if (cached) {
					item.audioBuffer = cached;
					item.engineUsed = "edge-neural";
					item.status = "ready";
					if (generationRef.current === gen) {
						pumpQueueRef.current();
					}
					return;
				}
				if (ctx) {
					item.status = "fetching";
					const controller = new AbortController();
					item.controller = controller;
					try {
						const res = await fetch(item.staticAudioUrl, { signal: controller.signal });
						if (generationRef.current !== gen) return;
						if (res.ok) {
							const buf = await res.arrayBuffer();
							if (generationRef.current !== gen) return;
							const decoded = await ctx.decodeAudioData(buf.slice(0));
							if (generationRef.current !== gen) return;
							staticBufferCacheRef.current.set(item.staticAudioUrl, decoded);
							item.audioBuffer = decoded;
							item.engineUsed = "edge-neural";
							item.status = "ready";
							item.controller = undefined;
							pumpQueueRef.current();
							return;
						}
					} catch (err) {
						if (generationRef.current !== gen) return;
						if (err instanceof DOMException && err.name === "AbortError") return;
						// Fall through to live TTS synthesis if static file is unavailable
					}
					item.controller = undefined;
				}
			}

			if (currentPrefs.engine === "browser") {
				item.status = "ready";
				item.engineUsed = "browser";
				if (generationRef.current === gen) {
					pumpQueueRef.current();
				}
				return;
			}

			item.status = "fetching";
			const controller = new AbortController();
			item.controller = controller;

			try {
				const res = await fetch("/api/tts", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						text: item.text,
						engine: currentPrefs.engine,
						voice: currentPrefs.voice,
						rate: currentPrefs.rate,
					}),
					signal: controller.signal,
				});

				if (generationRef.current !== gen) return;

				if (!res.ok) {
					// Fallback gracefully to browser speechSynthesis
					item.status = "ready";
					item.engineUsed = "browser";
					pumpQueueRef.current();
					return;
				}

				const headerEngine = res.headers.get("X-TTS-Engine") as LocalTtsEngine | null;
				const fallbackReason = res.headers.get("X-TTS-Fallback");
				if (fallbackReason === "kokoro-downloading") {
					void refreshStatus();
				}

				const arrayBuf = await res.arrayBuffer();
				if (generationRef.current !== gen) return;

				const ctx = ensureAudioContext();
				if (!ctx) {
					item.status = "ready";
					item.engineUsed = "browser";
					pumpQueueRef.current();
					return;
				}

				const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
				if (generationRef.current !== gen) return;

				item.audioBuffer = decoded;
				item.engineUsed = headerEngine ?? currentPrefs.engine;
				item.status = "ready";
				item.controller = undefined;
				pumpQueueRef.current();
			} catch (err) {
				if (generationRef.current !== gen) return;
				if (err instanceof DOMException && err.name === "AbortError") return;
				// Fall back to browser speech on fetch/decode failure
				item.status = "ready";
				item.engineUsed = "browser";
				item.controller = undefined;
				pumpQueueRef.current();
			}
		},
		[ensureAudioContext, refreshStatus],
	);

	const pumpQueue = useCallback(() => {
		const gen = generationRef.current;
		const queue = queueRef.current;
		if (queue.length === 0) {
			stopEnvelopeLoop();
			syncQueueCounters();
			return;
		}

		// 1. Prefetch up to MAX_PREFETCH_AHEAD upcoming items in parallel
		let inFlight = queue.filter((it) => it.status === "fetching").length;
		for (let i = 0; i < queue.length && inFlight < MAX_PREFETCH_AHEAD; i++) {
			const it = queue[i]!;
			if (it.status === "pending") {
				inFlight += 1;
				void fetchItemAudio(it, gen);
			}
		}

		// 2. If nothing is currently playing, start the head item once ready
		const currentlyPlaying = queue.some((it) => it.status === "playing" || it.status === "browser");
		if (currentlyPlaying) {
			syncQueueCounters();
			return;
		}

		const head = queue[0];
		if (!head || head.status !== "ready") {
			syncQueueCounters();
			return;
		}

		if (head.engineUsed === "browser" || !head.audioBuffer) {
			playWithBrowserSpeech(head, gen);
			return;
		}

		const ctx = ensureAudioContext();
		const analyser = analyserRef.current;
		if (!ctx || !analyser) {
			playWithBrowserSpeech(head, gen);
			return;
		}

		head.status = "playing";
		setActiveEngine(head.engineUsed ?? prefsRef.current.engine);

		const source = ctx.createBufferSource();
		source.buffer = head.audioBuffer;
		source.connect(analyser);
		activeSourceRef.current = source;

		source.onended = () => {
			if (activeSourceRef.current === source) {
				activeSourceRef.current = null;
			}
			try {
				source.disconnect();
			} catch {
				/* ignore */
			}
			if (generationRef.current !== gen) return;
			head.status = "done";
			queueRef.current = queueRef.current.filter((x) => x.id !== head.id);
			if (queueRef.current.length === 0) {
				stopEnvelopeLoop();
			}
			syncQueueCounters();
			pumpQueueRef.current();
		};

		syncQueueCounters();
		startEnvelopeLoop();
		try {
			source.start(0);
		} catch {
			activeSourceRef.current = null;
			head.status = "failed";
			queueRef.current = queueRef.current.filter((x) => x.id !== head.id);
			syncQueueCounters();
			pumpQueueRef.current();
		}
	}, [ensureAudioContext, fetchItemAudio, playWithBrowserSpeech, startEnvelopeLoop, stopEnvelopeLoop, syncQueueCounters]);

	pumpQueueRef.current = pumpQueue;

	const stopAll = useCallback(() => {
		generationRef.current += 1;

		for (const item of queueRef.current) {
			try {
				item.controller?.abort();
			} catch {
				/* ignore */
			}
		}
		queueRef.current = [];

		if (activeSourceRef.current) {
			try {
				activeSourceRef.current.onended = null;
				activeSourceRef.current.stop();
				activeSourceRef.current.disconnect();
			} catch {
				/* ignore */
			}
			activeSourceRef.current = null;
		}

		if (browserSpeakingRef.current && typeof window !== "undefined" && "speechSynthesis" in window) {
			try {
				window.speechSynthesis.cancel();
			} catch {
				/* ignore */
			}
		}
		browserSpeakingRef.current = false;

		stopEnvelopeLoop();
		setIsSpeakingAudio(false);
		setQueuedCount(0);
		setActiveMessageId(null);
	}, [stopEnvelopeLoop]);

	const enqueueChunks = useCallback(
		(chunks: string[], messageId: string | null) => {
			if (chunks.length === 0) return;
			// Ensure AudioContext is unlocked early if invoked inside a user gesture
			ensureAudioContext();
			for (const chunk of chunks) {
				const clean = chunk.trim();
				if (!clean) continue;
				queueRef.current.push({
					id: nextItemIdRef.current++,
					text: clean,
					messageId,
					status: "pending",
				});
			}
			syncQueueCounters();
			pumpQueueRef.current();
		},
		[ensureAudioContext, syncQueueCounters],
	);

	/** Speak a complete markdown or plain string immediately (e.g. click-to-read message or voice test). */
	const speakText = useCallback(
		(rawMarkdown: string, opts: SpeakTextOptions = {}) => {
			const { messageId = null, interrupt = true, force = false } = opts;
			if (!force && !prefsRef.current.enabled) return;

			if (interrupt) {
				stopAll();
			}

			const cleaned = sanitizeTextForSpeech(rawMarkdown, {
				skipCodeAndMath: prefsRef.current.skipCodeAndMath,
			});
			if (!cleaned) return;

			const chunks = splitSpokenText(cleaned, 120);
			enqueueChunks(chunks, messageId);
		},
		[enqueueChunks, stopAll],
	);

	/**
	 * Speak a companion encouragement/tap bubble.
	 * Uses pre-rendered static XiaoyiNeural MP3s for all fixed companion lines (instant playback + lip-sync),
	 * and live synthesis for dynamic lines (e.g. streak counts) or custom-selected voices.
	 */
	const speakBubble = useCallback(
		(bubbleText: string) => {
			if (!prefsRef.current.enabled || !prefsRef.current.readBubbles) return;
			// Don't interrupt an ongoing full AI lesson explanation; do interrupt an earlier bubble for snappy taps
			const hasNonBubble = queueRef.current.some(
				(it) => it.messageId !== "__bubble__" && it.status !== "done" && it.status !== "failed",
			);
			if (hasNonBubble) return;
			if (queueRef.current.length > 0 || activeSourceRef.current) {
				stopAll();
			}

			const staticUrl = getCompanionBubbleVoiceUrl(bubbleText);
			const usePreRendered =
				Boolean(staticUrl) &&
				(prefsRef.current.voice === "auto" || prefsRef.current.voice === "zh-CN-XiaoyiNeural");

			if (usePreRendered && staticUrl) {
				ensureAudioContext();
				queueRef.current.push({
					id: nextItemIdRef.current++,
					text: bubbleText.trim(),
					messageId: "__bubble__",
					staticAudioUrl: staticUrl,
					status: "pending",
				});
				syncQueueCounters();
				pumpQueueRef.current();
				return;
			}

			const cleaned = sanitizeTextForSpeech(bubbleText, { skipCodeAndMath: true });
			if (!cleaned) return;
			enqueueChunks([cleaned], "__bubble__");
		},
		[enqueueChunks, ensureAudioContext, stopAll, syncQueueCounters],
	);

	/** Feed growing streaming assistant markdown; emits newly completed clauses into the prefetch queue. */
	const enqueueStreamText = useCallback(
		(messageId: string, fullMarkdown: string) => {
			if (!prefsRef.current.enabled || !prefsRef.current.autoReadStream) return;

			if (streamMessageIdRef.current !== messageId) {
				streamMessageIdRef.current = messageId;
				chunkerRef.current = new StreamingSpeechChunker({
					skipCodeAndMath: prefsRef.current.skipCodeAndMath,
				});
			}

			const chunks = chunkerRef.current.push(fullMarkdown);
			if (chunks.length > 0) {
				enqueueChunks(chunks, messageId);
			}
		},
		[enqueueChunks],
	);

	/** Flush any remaining tail from the active streaming chunker when streaming ends. */
	const flushStream = useCallback(() => {
		if (!prefsRef.current.enabled || !prefsRef.current.autoReadStream) return;
		const messageId = streamMessageIdRef.current;
		const chunks = chunkerRef.current.flush();
		if (chunks.length > 0) {
			enqueueChunks(chunks, messageId);
		}
	}, [enqueueChunks]);

	const resetStream = useCallback(() => {
		streamMessageIdRef.current = null;
		chunkerRef.current = new StreamingSpeechChunker({
			skipCodeAndMath: prefsRef.current.skipCodeAndMath,
		});
	}, []);

	const updatePrefs = useCallback(
		(patch: Partial<LocalTtsPrefs>) => {
			setPrefs((prev) => {
				const next: LocalTtsPrefs = { ...prev, ...patch };
				// Reset voice to "auto" when switching engines so an incompatible voice id isn't kept
				if (patch.engine && patch.engine !== prev.engine && patch.voice === undefined) {
					next.voice = "auto";
				}
				if (patch.skipCodeAndMath !== undefined && patch.skipCodeAndMath !== prev.skipCodeAndMath) {
					chunkerRef.current = new StreamingSpeechChunker({ skipCodeAndMath: next.skipCodeAndMath });
				}
				prefsRef.current = next;
				return next;
			});

			if (patch.enabled === false) {
				stopAll();
			}
		},
		[stopAll],
	);

	const testVoice = useCallback(() => {
		speakText("你好呀！我是你的伴学老师，学累了可以眨眨眼放松一下，接下来我们一起把知识点彻底弄懂～", {
			messageId: "__test__",
			interrupt: true,
			force: true,
		});
	}, [speakText]);

	// Cleanup on unmount or page hidden
	useEffect(() => {
		const onVisibility = () => {
			if (document.visibilityState === "hidden" && activeSourceRef.current) {
				stopAll();
			}
		};
		document.addEventListener("visibilitychange", onVisibility);
		return () => {
			document.removeEventListener("visibilitychange", onVisibility);
			stopAll();
			if (audioCtxRef.current && audioCtxRef.current.state !== "closed") {
				void audioCtxRef.current.close().catch(() => {});
			}
		};
	}, [stopAll]);

	return {
		prefs,
		updatePrefs,
		serverStatus,
		refreshStatus,
		startKokoroSetup,
		isSpeakingAudio,
		queuedCount,
		activeEngine,
		activeMessageId,
		audioLevelRef,
		speakText,
		speakBubble,
		enqueueStreamText,
		flushStream,
		resetStream,
		stopAll,
		testVoice,
	};
}

export type LocalTtsController = ReturnType<typeof useLocalTts>;
