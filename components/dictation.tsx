"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2Icon, MicIcon } from "lucide-react";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { Hint } from "@/components/ui/hint";
import { type DictationLanguage } from "@/src/core";
import { useDictationLanguage } from "@/components/dictation-preference";
import { setDictationActive } from "@/components/dictation-state";
import { dictationSetup, useRequestFeature, useRetry, useRuntimeStatus } from "@/components/runtime-status";
import { Segmenter } from "@/components/dictation-segmenter";
export { isDictationActive } from "@/components/dictation-state";

// -50..-10 dB shows conversational speech as mid-height bars without pegging.
const METER_FLOOR_DB = -50;
const METER_CEILING_DB = -10;
export const METER_TICK_MS = 60;
// 48 cells x 60ms ≈ 2.9s of recent loudness.
export const METER_CELLS = 48;

export const DICTATION_ACTIVE_ELSEWHERE = "Dictation is active elsewhere";

// Mounted controllers do not claim capture. Only start() acquires the single
// window-wide owner, synchronously, before settings/mic/token awaits.
let recordingOwner: symbol | null = null;
const controllers = new Map<symbol, { primary: boolean; toggle: () => void; cancel: () => void }>();
function toggleGlobalDictation() {
	for (const controller of controllers.values()) {
		if (controller.primary) {
			controller.toggle();
			return;
		}
	}
}
function cancelGlobalDictation() {
	if (recordingOwner) controllers.get(recordingOwner)?.cancel();
}
function registerController(id: symbol, controller: { primary: boolean; toggle: () => void; cancel: () => void }) {
	if (controllers.size === 0) {
		window.addEventListener("lh:kbd-toggle-dictation", toggleGlobalDictation);
		window.addEventListener("lh:kbd-cancel-dictation", cancelGlobalDictation);
	}
	controllers.set(id, controller);
	return () => {
		controllers.delete(id);
		if (controllers.size === 0) {
			window.removeEventListener("lh:kbd-toggle-dictation", toggleGlobalDictation);
			window.removeEventListener("lh:kbd-cancel-dictation", cancelGlobalDictation);
		}
	};
}

async function transcribeSegment(pcm: Int16Array, language: DictationLanguage): Promise<string> {
	const res = await fetch(`/api/dictation/transcribe?language=${encodeURIComponent(language)}`, {
		method: "POST",
		headers: { "Content-Type": "application/octet-stream" },
		body: pcm.buffer as ArrayBuffer,
	});
	const data = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
	if (!res.ok) throw new Error(data.error ?? `Dictation failed (${res.status})`);
	return data.text ?? "";
}

async function warmDictation(language: DictationLanguage): Promise<string | null> {
	try {
		const res = await fetch(`/api/dictation/status?language=${encodeURIComponent(language)}`, { method: "POST" });
		const data = (await res.json()) as { state?: string; message?: string; percent?: number };
		if (data.state === "setting-up") return `Setting up… (${data.percent ?? 0}%)`;
		return data.state === "unsupported" ? data.message ?? "On-device dictation is unavailable." : null;
	} catch {
		return null; // the first segment reports a real failure
	}
}

// One app-lifetime AudioContext, created under the click gesture (autoplay
// policy) and never closed; only per-run nodes disconnect at teardown.
let sharedCtx: AudioContext | null = null;
let workletModule: Promise<void> | null = null;

function ensureAudioGraph(): { ctx: AudioContext; module: Promise<void> } {
	if (!sharedCtx) sharedCtx = new AudioContext({ sampleRate: 16000 });
	if (!workletModule) {
		workletModule = sharedCtx.audioWorklet.addModule("/worklets/pcm-capture.js").catch((e: unknown) => {
			workletModule = null; // retry the load next run
			throw e;
		});
	}
	return { ctx: sharedCtx, module: workletModule };
}

export function rmsToMeter(rms: number): number {
	if (rms <= 0) return 0;
	const db = 20 * Math.log10(rms);
	const t = (db - METER_FLOOR_DB) / (METER_CEILING_DB - METER_FLOOR_DB);
	return Math.max(0, Math.min(1, t));
}

// At most one question input claims the dictation target while mounted; the
// composer is the fallback. Module-level because the claimant is a distant sibling subtree.
let questionTarget: ((text: string) => void | Promise<void>) | null = null;
let composerTarget: ((text: string) => void) | null = null;

// A focused editor inserts at its caret instead; callers use this only as the fallback.
export function appendToPrimaryInput(text: string): boolean {
	const target = questionTarget ?? composerTarget;
	if (!target) return false;
	target(text);
	return true;
}

let dictationFinisher: (() => Promise<void>) | null = null;

export function finishDictation(): Promise<void> {
	return dictationFinisher ? dictationFinisher() : Promise.resolve();
}

export function joinDictation(current: string, final: string): string {
	return current ? current.replace(/\s+$/, "") + " " + final : final;
}

// The unmount guard is identity-based so double-invoked dev effects can't clear another claimant.
export function useDictationTarget(append: (text: string) => void, claimed: boolean) {
	useEffect(() => {
		if (!claimed) return;
		questionTarget = append;
		return () => {
			if (questionTarget === append) questionTarget = null;
		};
	}, [append, claimed]);
}

export type DictationPhase = "idle" | "connecting" | "recording" | "stopping";

export interface DictationDestination { id: string; append: (text: string) => void | Promise<void> }

export type Dictation = {
	phase: DictationPhase;
	// One shared recorder; an explicit side destination never claims the main input.
	destinationId: string;
	blocked?: boolean;
	toggleFor: (destination: DictationDestination) => void;
	finishFor: (destinationId: string) => Promise<void>;
	// Shown inside the wide button; cleared on the next start.
	error: string | null;
	// Latest RMS, 0..1. Never reset, so a tick without fresh audio repeats the last level.
	levelRef: { current: number };
	// True from the click until the stop completes (the meter shows optimistically).
	active: boolean;
	// Ends the run and flushes the buffered transcript into the target.
	toggle: () => void;
	stop: () => void;
	// Stops a live run and resolves once its transcript has landed, so a submit
	// can await it without losing speech. Resolves immediately when idle.
	// Rejects if cancel/dispose interrupts an async transcript delivery, so a
	// waiting submit cannot send stale text.
	finish: () => Promise<void>;
	// Ends the run and discards the transcript (Esc).
	cancel: () => void;
	// Clears the error without starting a run, e.g. after leaving for Settings.
	clearError: () => void;
};

// One window-wide recording owner, acquired synchronously in start(). Each run
// keeps the destination it started with.
export function useDictation({ append }: { append: (text: string) => void }): Dictation {
	const owner = useRef(Symbol("dictation")).current;
	const { getLanguage } = useDictationLanguage();
	const [phase, setPhaseState] = useState<DictationPhase>("idle");
	const phaseRef = useRef<DictationPhase>("idle");
	const setPhase = useCallback((next: DictationPhase) => {
		phaseRef.current = next;
		setPhaseState(next);
	}, []);
	const [destinationId, setDestinationId] = useState("main");
	const destinationRef = useRef<DictationDestination | null>(null);
	const [error, setError] = useState<string | null>(null);
	const levelRef = useRef(0);
	// Fresh fallback for the next start; a live run retains its own target.
	const appendRef = useRef(append);
	appendRef.current = append;
	useEffect(() => {
		const target = (text: string) => appendRef.current(text);
		composerTarget = target;
		return () => {
			if (composerTarget === target) composerTarget = null;
		};
	}, []);

	const streamRef = useRef<MediaStream | null>(null);
	const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
	const workletRef = useRef<AudioWorkletNode | null>(null);
	// Segments are transcribed in order while recording continues, so stopping only waits for the tail.
	const segmenterRef = useRef<Segmenter | null>(null);
	const chainRef = useRef<Promise<void>>(Promise.resolve());
	const languageRef = useRef<DictationLanguage>("multi");
	const genRef = useRef(0); // bumped on every start/stop; stale async handlers no-op
	const safetyRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	// Finals collect here and flush into the target once, at teardown.
	const bufferRef = useRef<string[]>([]);
	// Released by cleanup(), which every terminal path runs.
	const waitersRef = useRef<Array<{ resolve: () => void; reject: (error: unknown) => void }>>([]);
	const appendFailureRef = useRef<{ error: unknown } | null>(null);
	const appendPendingRef = useRef(false);

	// Called once at cleanup; the buffer clears itself so a second cleanup is a no-op.
	const flush = useCallback((): unknown => {
		if (bufferRef.current.length === 0) return;
		const text = bufferRef.current.join(" ");
		bufferRef.current = [];
		return (destinationRef.current?.append ?? appendRef.current)(text);
	}, []);

	const cleanup = useCallback((warmNext = true) => {
		const endGen = ++genRef.current;
		let appended: unknown;
		// A second cleanup (cancel/dispose) cannot turn an unfinished async
		// append into a successful finish: that would send the old draft.
		let failure: { error: unknown } | null = appendPendingRef.current
			? { error: new DOMException("Dictation transcript delivery canceled", "AbortError") }
			: null;
		appendPendingRef.current = false;
		try {
			appended = flush(); // exactly one append, after the final transcript
		} catch (error) {
			failure = { error };
		}
		if (safetyRef.current) {
			clearTimeout(safetyRef.current);
			safetyRef.current = null;
		}
		segmenterRef.current = null;
		for (const track of streamRef.current?.getTracks() ?? []) track.stop();
		streamRef.current = null;
		sourceRef.current?.disconnect();
		sourceRef.current = null;
		workletRef.current?.disconnect();
		workletRef.current = null;
		const complete = (failed: { error: unknown } | null) => {
			if (endGen !== genRef.current) return;
			appendPendingRef.current = false;
			appendFailureRef.current = failed;
			if (failed) setError(failed.error instanceof Error ? failed.error.message : "Dictation transcript could not be applied");
			if (recordingOwner === owner) {
				recordingOwner = null;
				setDictationActive(false);
			}
			setPhase("idle");
			// An async transcript delivery is part of finishing, not a
			// fire-and-forget notification: send must see the delivered text.
			for (const waiter of waitersRef.current.splice(0)) {
				if (failed) waiter.reject(failed.error);
				else waiter.resolve();
			}
			void warmNext;
		};
		if (appended && typeof (appended as PromiseLike<unknown>).then === "function") {
			appendPendingRef.current = true;
			setPhase("stopping");
			// Both branches consume the promise, including stop-without-finish.
			void Promise.resolve(appended).then(() => complete(null), (error: unknown) => complete({ error }));
		} else complete(failure);
	}, [flush, owner, setPhase]);

	const enqueue = useCallback((gen: number, pcm: Int16Array) => {
		const language = languageRef.current;
		chainRef.current = chainRef.current.then(async () => {
			if (gen !== genRef.current) return;
			try {
				const text = (await transcribeSegment(pcm, language)).trim();
				if (gen === genRef.current && text) bufferRef.current.push(text);
			} catch (e) {
				if (gen === genRef.current) setError(e instanceof Error ? e.message : "Dictation failed");
			}
		});
	}, []);

	const start = useCallback(async (destination?: DictationDestination) => {
		if (phaseRef.current !== "idle") return;
		if (recordingOwner !== null && recordingOwner !== owner) {
			setError(DICTATION_ACTIVE_ELSEWHERE);
			return;
		}
		const target = destination ?? { id: "main", append: questionTarget ?? appendRef.current };
		destinationRef.current = target;
		setDestinationId(target.id);
		recordingOwner = owner;
		setDictationActive(true);
		setError(null);
		appendFailureRef.current = null;
		setPhase("connecting");
		bufferRef.current = [];
		segmenterRef.current = new Segmenter();
		chainRef.current = Promise.resolve();
		const gen = ++genRef.current;
		let language: DictationLanguage;
		try {
			language = await getLanguage();
		} catch (e) {
			if (gen !== genRef.current) return;
			setError(e instanceof Error ? e.message : "Dictation language unavailable");
			cleanup();
			return;
		}
		if (gen !== genRef.current) return;
		languageRef.current = language;

		// The worker warms (model load) while the mic opens; a machine that
		// cannot run on-device dictation says so before anything records.
		const blocker = await warmDictation(language);
		if (gen !== genRef.current) return;
		if (blocker) {
			setError(blocker);
			cleanup();
			return;
		}

		// 127.0.0.1 is a secure context, so getUserMedia works without TLS.
		const micPromise = navigator.mediaDevices.getUserMedia({
			audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
		});
		let stream: MediaStream;
		try {
			stream = await micPromise;
			if (gen !== genRef.current) {
				for (const track of stream.getTracks()) track.stop();
				return;
			}
			streamRef.current = stream;

			const { ctx, module } = ensureAudioGraph();
			await module;
			if (ctx.state === "suspended") await ctx.resume();
			if (gen !== genRef.current) return;

			const worklet = new AudioWorkletNode(ctx, "pcm-capture");
			workletRef.current = worklet;
			worklet.port.onmessage = (e) => {
				if (gen !== genRef.current) return;
				const msg = e.data as { type: string; rms?: number; buffer?: ArrayBuffer };
				if (msg.type === "level") {
					levelRef.current = msg.rms ?? 0; // never reset to zero
				} else if (msg.type === "audio") {
					const segment = segmenterRef.current?.push(new Int16Array(msg.buffer!));
					if (segment) enqueue(gen, segment);
				}
			};
			const source = ctx.createMediaStreamSource(stream);
			sourceRef.current = source;
			source.connect(worklet);
			// Pull the graph with silence out (the worklet writes no output) —
			// an unconnected worklet node is never clocked.
			worklet.connect(ctx.destination);
		} catch (e) {
			if (gen !== genRef.current) return;
			const msg =
				e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "SecurityError")
					? "Microphone permission denied"
					: e instanceof Error
						? e.message
						: "mic unavailable";
			setError(msg);
			cleanup();
			return;
		}
		if (gen !== genRef.current) return;
		setPhase("recording");
	}, [enqueue, cleanup, getLanguage, owner, setPhase]);

	const stop = useCallback(() => {
		const gen = genRef.current;
		if (phaseRef.current !== "recording" && phaseRef.current !== "connecting") return;
		setPhase("stopping");

		// Mic dies first so no more audio enqueues.
		for (const track of streamRef.current?.getTracks() ?? []) track.stop();
		streamRef.current = null;
		sourceRef.current?.disconnect();
		sourceRef.current = null;
		workletRef.current?.disconnect();
		workletRef.current = null;

		// The tail goes last; the run ends once every segment is back. The
		// safety net ends it anyway if the worker never answers.
		const tail = segmenterRef.current?.flush();
		segmenterRef.current = null;
		if (tail) enqueue(gen, tail);
		safetyRef.current = setTimeout(() => {
			if (gen === genRef.current) {
				setError("Dictation took too long to finish");
				cleanup();
			}
		}, 60_000);
		void chainRef.current.then(() => {
			if (gen === genRef.current) cleanup();
		});
	}, [cleanup, enqueue, setPhase]);

	const cancel = useCallback(() => {
		if (phaseRef.current === "idle") return;
		// Discard first, teardown second — cleanup() flushes, and the now-empty
		// buffer makes that flush a no-op. Also kills a "stopping" run: the
		// flush already underway is abandoned (its timer is cleared inside).
		bufferRef.current = [];
		cleanup();
	}, [cleanup]);

	const finishCurrent = useCallback((): Promise<void> => {
		return new Promise((resolve, reject) => {
			if (phaseRef.current === "idle") {
				if (appendFailureRef.current) reject(appendFailureRef.current.error);
				else resolve();
				return;
			}
			waitersRef.current.push({ resolve, reject });
			// "stopping" is already ending; the waiter rides along to cleanup.
			if (phaseRef.current === "recording" || phaseRef.current === "connecting") stop();
		});
	}, [stop]);
	const finishFor = useCallback((id: string) => destinationRef.current?.id === id ? finishCurrent() : Promise.resolve(), [finishCurrent]);
	// A main submission must not stop or wait for side-input recording.
	const finish = useCallback(() => finishFor("main"), [finishFor]);

	useEffect(() => {
		dictationFinisher = finish;
		return () => {
			if (dictationFinisher === finish) dictationFinisher = null;
		};
	}, [finish]);

	const toggleFor = useCallback((destination?: DictationDestination) => {
		if (phaseRef.current === "idle") void start(destination);
		else if (phaseRef.current === "recording" || phaseRef.current === "connecting") stop();
		// An active run always stops into its original destination, even after focus moves.
	}, [start, stop]);
	const toggle = useCallback(() => toggleFor(), [toggleFor]);

	useEffect(() => {
		return () => {
			// Navigation cancels capture: invalidate every pending await before
			// releasing resources, and never append into a different page's input.
			bufferRef.current = [];
			cleanup(false);
		};
	}, [cleanup]);
	useEffect(() => registerController(owner, { primary: true, toggle, cancel }), [owner, toggle, cancel]);

	return {
		phase,
		destinationId,
		toggleFor,
		finishFor,
		error,
		levelRef,
		active: phase !== "idle",
		toggle,
		stop,
		finish,
		cancel,
		clearError: () => setError(null),
	};
}

export function DictationBar({ dictation }: { dictation: Dictation }) {
	const { phase, error, levelRef, toggle, active, clearError, blocked } = dictation;
	const { open: openSettings } = useSettingsDialog();
	const runtime = useRuntimeStatus();
	const setup = dictationSetup(runtime);
	const setupLabel = setup?.kind === "failed" ? "Setup failed · Retry" : setup?.kind === "progress" ? `Setting up… (${setup.percent}%)` : null;
	const { pending: retrying, retry } = useRetry();
	const { pending: requesting, request } = useRequestFeature("dictation");
	// Unavailable on this machine: the button opens Settings → Dictation, which says why.
	const unavailable = !!error && error.startsWith("On-device dictation");
	const [levels, setLevels] = useState<number[]>(() => new Array(METER_CELLS).fill(0));
	const [cellCount, setCellCount] = useState(METER_CELLS);
	const meterRef = useRef<HTMLDivElement | null>(null);

	// The meter has its own 60ms tick so only this strip re-renders, not the page.
	useEffect(() => {
		if (!active) return;
		setLevels(new Array(METER_CELLS).fill(0));
		const id = setInterval(() => {
			setLevels((ring) => {
				const next = ring.slice(1);
				next.push(rmsToMeter(levelRef.current));
				return next;
			});
		}, METER_TICK_MS);
		return () => clearInterval(id);
	}, [active, levelRef]);

	// 4px per cell (2px bar + 2px gap), clamped 8..48, so narrow rows show fewer bars.
	useEffect(() => {
		if (!active) return;
		const el = meterRef.current;
		if (!el) return;
		const fit = () => {
			const w = el.clientWidth;
			setCellCount(Math.max(8, Math.min(METER_CELLS, Math.floor(w / 4))));
		};
		fit();
		const ro = new ResizeObserver(fit);
		ro.observe(el);
		return () => ro.disconnect();
	}, [active]);

	if (!active) {
		return (
			<Hint
				// The error line truncates in the button; its tooltip reveals it.
				label={setup?.kind === "failed" ? setup.reason ?? setupLabel! : setupLabel ?? error ?? "Dictate"}
				action={error || setupLabel ? undefined : "toggle-dictation"}
				side="top"
			>
				<button
					type="button"
					onClick={() => {
						if (setup?.kind === "failed") {
							retry();
						} else if (setup?.kind === "needs-choice") {
							// The first turn-on asks for dictation's download; the button then shows its progress.
							request();
						} else if (unavailable) {
							clearError();
							openSettings("dictation");
						} else {
							toggle();
						}
					}}
					disabled={blocked || setup?.kind === "progress" || retrying || requesting}
					aria-label={setupLabel ?? (error ? `Dictation failed: ${error}` : "Start dictation")}
					data-testid="dictation-toggle"
					className="flex h-7 w-full items-center justify-center gap-1.5 rounded-sm border border-border font-ui text-xs text-jlt-mute transition-colors duration-100 hover:bg-jlt-hover hover:text-foreground"
				>
					<MicIcon className="size-3.5" />
					<span className="max-w-full truncate">{setupLabel ?? error ?? "Dictate"}</span>
				</button>
			</Hint>
		);
	}

	return (
		<div className="flex w-full min-w-0 items-center gap-2" data-testid="dictation-bar">
			<Hint label="Stop dictation (Esc)" side="top">
				<button
					type="button"
					onClick={toggle}
					disabled={phase === "stopping"}
					aria-label="Stop dictation"
					data-testid="dictation-toggle"
					className="flex h-7 shrink-0 items-center gap-1.5 rounded-sm bg-jlt-active px-2 font-ui text-xs text-foreground transition-colors duration-100 hover:bg-jlt-hover"
				>
					{phase === "stopping" ? <Loader2Icon className="size-3.5 animate-spin" /> : <MicIcon className="size-3.5" />}
					Stop
				</button>
			</Hint>
			<div ref={meterRef} className="flex h-4 min-w-0 flex-1 items-center gap-[2px]" data-testid="dictation-meter">
				{levels.slice(-cellCount).map((v, i) => (
					<span
						key={i}
						className="min-w-0 flex-1 rounded-[1px] bg-jlt-strong/60"
						style={{ height: `${2 + Math.round(v * 14)}px` }}
					/>
				))}
			</div>
		</div>
	);
}
