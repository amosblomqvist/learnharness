"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Loader2Icon, MicIcon, SquareIcon } from "lucide-react";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
import { Hint } from "@/components/ui/hint";
import { DICTATION_SAMPLE_RATE } from "@/src/core";
import { useDictationLanguage } from "@/components/dictation-preference";
import { publishRecording, setDictationActive } from "@/components/dictation-state";
import { dispatchFocusedPluginShortcut } from "@/components/plugin-input-focus";
import { DictationSetupError, DictationTransportError, startDictationSession, warmDeepgram, type DictationSession } from "@/components/dictation-engines";
import { liveDraft, type Dictated, type LiveDraft } from "@/components/live-dictation";
import { isPathInputComposing } from "@/components/path-input";
export { joinDictation, type Dictated } from "@/components/live-dictation";
export { isDictationActive } from "@/components/dictation-state";
export { DICTATION_KEYLESS, WARM_TOKEN_TTL_MS, createWarmMinter, type WarmMinter } from "@/components/dictation-engines";

/** Shared recorder: one mic and a fixed destination. Text arrives in one
 * append after Stop, or as it is heard where both the engine and the field
 * support that. Engine sessions own transport and transcription, never the
 * input. The generation guard retires every pending await on cancellation.
 * Preserve the warmed audio graph and the owner's meter tuning. */
const METER_FLOOR_DB = -50;
const METER_CEILING_DB = -10;
export const METER_TICK_MS = 60;
export const METER_CELLS = 48;
export const DICTATION_ACTIVE_ELSEWHERE = "Dictation is active elsewhere";

let recordingOwner: symbol | null = null;
let recordingTarget: ((text: string) => unknown) | null = null;
const controllers = new Map<symbol, { primary: boolean; toggle: () => void; cancel: () => void }>();
function toggleGlobalDictation() {
	if (dispatchFocusedPluginShortcut("toggle-dictation")) return;
	for (const controller of controllers.values()) {
		if (controller.primary) { controller.toggle(); return; }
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

let sharedCtx: AudioContext | null = null;
let workletModule: Promise<void> | null = null;
function ensureAudioGraph(): { ctx: AudioContext; module: Promise<void> } {
	if (!sharedCtx) sharedCtx = new AudioContext({ sampleRate: DICTATION_SAMPLE_RATE });
	if (!workletModule) {
		workletModule = sharedCtx.audioWorklet.addModule("/worklets/pcm-capture.js").catch((error: unknown) => {
			workletModule = null;
			throw error;
		});
	}
	return { ctx: sharedCtx, module: workletModule };
}

export function rmsToMeter(rms: number): number {
	if (rms <= 0) return 0;
	const db = 20 * Math.log10(rms);
	return Math.max(0, Math.min(1, (db - METER_FLOOR_DB) / (METER_CEILING_DB - METER_FLOOR_DB)));
}

/** `live` also takes a recording's changes to what it wrote. Plugin code and
 * side chats leave it out and receive finished text only. */
interface AppendTarget { append: (text: string) => void | Promise<void>; live?: (text: Dictated) => void }
let questionTarget: AppendTarget | null = null;
let composerTarget: ((text: string) => void) | null = null;

/** File references use the same default destination as dictation. */
export function appendToPrimaryInput(text: string): boolean {
	const target = questionTarget?.append ?? composerTarget;
	if (!target) return false;
	target(text);
	return true;
}
let dictationFinisher: (() => Promise<void>) | null = null;
export function finishDictation(): Promise<void> {
	return dictationFinisher ? dictationFinisher() : Promise.resolve();
}
export function usePluginQuestionDictationTarget(append: (text: string) => void | Promise<void>, claimed: boolean) {
	useEffect(() => {
		if (!claimed) return;
		questionTarget = { append };
		return () => {
			if (questionTarget?.append === append) {
				if (recordingTarget === append) cancelGlobalDictation();
				questionTarget = null;
			}
		};
	}, [append, claimed]);
}
export function useDictationTarget(append: (text: Dictated) => void, claimed: boolean) {
	useEffect(() => {
		if (!claimed) return;
		questionTarget = { append, live: append };
		return () => { if (questionTarget?.append === append) questionTarget = null; };
	}, [append, claimed]);
}

export type DictationPhase = "idle" | "connecting" | "recording" | "stopping";
export interface DictationDestination extends AppendTarget { id: string }
export type DictationSetupRequest = { focusRevision: number | undefined };
export type Dictation = {
	phase: DictationPhase;
	destinationId: string;
	blocked?: boolean;
	toggleFor: (destination: DictationDestination) => void;
	finishFor: (destinationId: string) => Promise<void>;
	error: string | null;
	/** A failed explicit start may offer setup only in its original surface. */
	setupRequest?: DictationSetupRequest | null;
	levelRef: { current: number };
	active: boolean;
	toggle: () => void;
	stop: () => void;
	/** Wait for the final transcript to reach its original destination. */
	finish: () => Promise<void>;
	cancel: () => void;
	clearError: () => void;
	/** For the recording's own Stop button, so a sign knows when it is out of sight. */
	controlRef?: (node: HTMLElement | null) => void | (() => void);
};

export function useDictation({ append, destination = "primary", disabled = false }: { disabled?: boolean } & (
	{ append: (text: Dictated) => void; destination?: "primary" } | { append: (text: string) => void | Promise<void>; destination: "explicit" }
)): Dictation {
	const primary = destination === "primary";
	const owner = useRef(Symbol("dictation")).current;
	const { confirmRecordingConfig, selectedEngine } = useDictationLanguage();
	const layers = useOptionalInteractionLayers();
	const [phase, setPhaseState] = useState<DictationPhase>("idle");
	const phaseRef = useRef<DictationPhase>("idle");
	const setPhase = useCallback((next: DictationPhase) => { phaseRef.current = next; setPhaseState(next); }, []);
	const [destinationId, setDestinationId] = useState("main");
	const destinationRef = useRef<DictationDestination | null>(null);
	const disabledRef = useRef(disabled);
	disabledRef.current = disabled;
	const [error, setError] = useState<string | null>(null);
	const [setupRequest, setSetupRequest] = useState<DictationSetupRequest | null>(null);
	const startFocus = useRef<number | undefined>(undefined);
	const clearError = useCallback(() => { setSetupRequest(null); setError(null); }, []);
	const levelRef = useRef(0);
	const appendRef = useRef<(text: string) => void | Promise<void>>(append);
	appendRef.current = append;
	useEffect(() => {
		if (!primary) return;
		const target = (text: string) => { void appendRef.current(text); };
		composerTarget = target;
		return () => { if (composerTarget === target) composerTarget = null; };
	}, [primary]);

	const controllerRef = useRef<AbortController | null>(null);
	const sessionRef = useRef<DictationSession | null>(null);
	const liveRef = useRef<LiveDraft | null>(null);
	const streamRef = useRef<MediaStream | null>(null);
	const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
	const workletRef = useRef<AudioWorkletNode | null>(null);
	const flushRef = useRef<(() => void) | null>(null);
	const captureFailureRef = useRef<{ error: Error } | undefined>(undefined);
	const genRef = useRef(0);
	const waitersRef = useRef<Array<{ resolve: () => void; reject: (error: unknown) => void }>>([]);
	const appendFailureRef = useRef<{ error: unknown } | null>(null);
	const appendPendingRef = useRef(false);
	const selectedRef = useRef(selectedEngine);
	selectedRef.current = selectedEngine;
	// Warm only the selected streaming engine, not every mounted input.
	useEffect(() => { if (selectedEngine === "deepgram") warmDeepgram(); }, [selectedEngine]);

	const stopMic = useCallback(() => {
		for (const track of streamRef.current?.getTracks() ?? []) track.stop();
		streamRef.current = null;
		sourceRef.current?.disconnect();
		sourceRef.current = null;
	}, []);

	/** Tear down once; preserve finalized streaming words even on failure.
	 * Live text is already in the draft: a failure keeps its finished
	 * sentences, and an empty result (a cancel, or silence) removes it. */
	const cleanup = useCallback((text = "", failure?: { error: unknown }, warmNext = true) => {
		const endGen = ++genRef.current;
		const wasOwner = recordingOwner === owner;
		const live = liveRef.current;
		liveRef.current = null;
		controllerRef.current?.abort(); controllerRef.current = null;
		sessionRef.current?.cancel(); sessionRef.current = null;
		flushRef.current?.(); flushRef.current = null;
		captureFailureRef.current = undefined;
		stopMic();
		workletRef.current?.disconnect(); workletRef.current = null;
		let appended: unknown;
		let deliveryFailure = appendPendingRef.current;
		if (deliveryFailure) failure = { error: new DOMException("Dictation transcript delivery canceled", "AbortError") };
		appendPendingRef.current = false;
		if (!deliveryFailure && (text || live)) {
			try {
				if (!live) appended = (destinationRef.current?.append ?? appendRef.current)(text);
				else if (text) live.write(text, text.length);
				else if (failure) live.settle();
				else if (warmNext) live.cancel(); // not on unmount
			}
			catch (error) { failure = { error }; deliveryFailure = true; }
		}
		const complete = (failed?: { error: unknown }) => {
			if (endGen !== genRef.current) return;
			appendPendingRef.current = false;
			appendFailureRef.current = deliveryFailure && failed ? failed : null;
			if (failed) {
				if (failed.error instanceof DictationSetupError) setSetupRequest({ focusRevision: startFocus.current });
				setError(failed.error instanceof Error ? failed.error.message : "Dictation failed");
			}
			if (recordingOwner === owner) {
				recordingOwner = null; recordingTarget = null; setDictationActive(false);
			}
			setPhase("idle");
			for (const waiter of waitersRef.current.splice(0)) {
				if (failed) waiter.reject(failed.error); else waiter.resolve();
			}
			if (warmNext && wasOwner && selectedRef.current === "deepgram" && !(failed?.error instanceof DictationSetupError)) warmDeepgram();
		};
		if (appended && typeof (appended as PromiseLike<unknown>).then === "function") {
			appendPendingRef.current = true;
			setPhase("stopping");
			void Promise.resolve(appended).then(() => complete(failure), (error: unknown) => { deliveryFailure = true; complete({ error }); });
		} else complete(failure);
	}, [owner, setPhase, stopMic]);

	const stop = useCallback(() => {
		if (phaseRef.current !== "recording" && phaseRef.current !== "connecting") return;
		setPhase("stopping");
		const gen = genRef.current;
		const session = sessionRef.current;
		const worklet = workletRef.current;
		// A pending permission/setup with no capture graph has no audio to keep.
		if (!session || !worklet) { cleanup(); return; }
		// Ask the worklet to drain its final short frame while the source is
		// still live; stopping the track first races the flush handshake. If the
		// acknowledgement never arrives, finish the session with the audio and
		// finalized transcript already received instead of canceling it.
		let finished = false;
		const finish = (incomplete = false) => {
			if (finished) return;
			finished = true;
			flushRef.current = null;
			if (gen !== genRef.current) return;
			// Salvage the captured audio, but don't implicitly submit or leave
			// the draft when the final audio frame may not have arrived.
			if (incomplete) captureFailureRef.current = { error: new Error("Audio capture did not finish. Review the draft before continuing.") };
			stopMic();
			worklet.disconnect();
			if (workletRef.current === worklet) workletRef.current = null;
			session.finish();
		};
		if (typeof worklet.port.postMessage !== "function") { finish(); return; }
		const timer = setTimeout(() => finish(true), 1000);
		flushRef.current = () => { clearTimeout(timer); finish(); };
		try { worklet.port.postMessage({ type: "flush" }); }
		catch { clearTimeout(timer); finish(true); }
	}, [cleanup, setPhase, stopMic]);

	const start = useCallback(async (destination?: DictationDestination) => {
		if (disabledRef.current || phaseRef.current !== "idle") return;
		const append = appendRef.current;
		const target: DictationDestination = destination ?? { id: "main", ...(!primary ? { append } : questionTarget ?? { append, live: append as AppendTarget["live"] }) };
		if (recordingOwner !== null && recordingOwner !== owner) {
			// Report on the mic that was pressed, not the last destination.
			setDestinationId(target.id); setSetupRequest(null); setError(DICTATION_ACTIVE_ELSEWHERE);
			return;
		}
		destinationRef.current = target; setDestinationId(target.id);
		recordingOwner = owner; recordingTarget = target.append; setDictationActive(true);
		clearError(); appendFailureRef.current = null;
		startFocus.current = layers?.getFocusRevision();
		setPhase("connecting");
		const gen = ++genRef.current;
		const controller = new AbortController();
		controllerRef.current = controller;
		try {
			const config = await confirmRecordingConfig();
			if (gen !== genRef.current) return;
			if (!config) throw new DictationSetupError("Choose a dictation engine.");
			const session = await startDictationSession(config, {
				ready: () => { if (gen === genRef.current && phaseRef.current === "connecting") setPhase("recording"); },
				limit: () => { if (gen === genRef.current) stop(); },
				live: target.live && (({ text, settled }) => {
					// An IME owns the field while it composes; the next update has these words too.
					if (gen !== genRef.current || isPathInputComposing(document.activeElement as HTMLDivElement | null)) return;
					(liveRef.current ??= liveDraft(target.live!)).write(text, settled);
				}),
			}, controller.signal);
			if (gen !== genRef.current) { session.cancel(); return; }
			sessionRef.current = session;
			void session.result.then(text => {
				if (gen === genRef.current) cleanup(text, captureFailureRef.current);
			}, error => {
				if (gen === genRef.current) cleanup(error instanceof DictationTransportError ? error.transcript : "", { error });
			});
			const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
			if (gen !== genRef.current) { for (const track of stream.getTracks()) track.stop(); return; }
			streamRef.current = stream;
			const { ctx, module } = ensureAudioGraph();
			await module;
			if (ctx.state === "suspended") await ctx.resume();
			if (gen !== genRef.current) return;
			const worklet = new AudioWorkletNode(ctx, "pcm-capture");
			workletRef.current = worklet;
			worklet.port.onmessage = (event) => {
				if (gen !== genRef.current) return;
				const msg = event.data as { type: string; rms?: number; buffer?: Int16Array | ArrayBuffer };
				if (msg.type === "flushed") flushRef.current?.();
				else if (msg.type === "level") levelRef.current = msg.rms ?? 0;
				else if (msg.type === "audio" && msg.buffer) session.push(msg.buffer instanceof Int16Array ? msg.buffer : new Int16Array(msg.buffer));
			};
			const source = ctx.createMediaStreamSource(stream);
			sourceRef.current = source;
			source.connect(worklet); worklet.connect(ctx.destination);
			session.connect();
		} catch (error) {
			if (gen !== genRef.current) return;
			if (error instanceof DictationSetupError) {
				cleanup("", { error }, false);
				return;
			}
			const message = error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "SecurityError")
				? "Microphone permission denied" : error instanceof Error ? error.message : "Dictation unavailable";
			cleanup("", { error: new Error(message) });
		}
	}, [confirmRecordingConfig, cleanup, clearError, layers, owner, primary, setPhase, stop]);

	const cancel = useCallback(() => { if (phaseRef.current !== "idle") cleanup(); }, [cleanup]);
	const finishCurrent = useCallback((): Promise<void> => new Promise((resolve, reject) => {
		if (phaseRef.current === "idle") {
			if (appendFailureRef.current) reject(appendFailureRef.current.error); else resolve();
			return;
		}
		waitersRef.current.push({ resolve, reject });
		if (phaseRef.current === "recording" || phaseRef.current === "connecting") stop();
	}), [stop]);
	const finishFor = useCallback((id: string) => destinationRef.current?.id === id ? finishCurrent() : Promise.resolve(), [finishCurrent]);
	const finish = useCallback(() => finishFor("main"), [finishFor]);
	useEffect(() => {
		if (!primary) return;
		dictationFinisher = finish;
		return () => { if (dictationFinisher === finish) dictationFinisher = null; };
	}, [finish, primary]);
	const toggleFor = useCallback((destination?: DictationDestination) => {
		if (phaseRef.current === "idle") void start(destination);
		else if (phaseRef.current === "recording" || phaseRef.current === "connecting") stop();
	}, [start, stop]);
	const toggle = useCallback(() => toggleFor(), [toggleFor]);
	useEffect(() => () => cleanup("", undefined, false), [cleanup]);
	const controls = useRef(new Set<HTMLElement>()).current;
	const controlRef = useCallback((node: HTMLElement | null) => {
		if (!node) return;
		controls.add(node);
		return () => { controls.delete(node); };
	}, [controls]);
	const kind = !primary ? "plugin" : destinationId === "main" ? "composer" : "side-question";
	useEffect(() => {
		if (phase === "idle") return;
		return publishRecording({ kind, stopping: phase === "stopping", stop, controls });
	}, [phase, kind, stop, controls]);
	useEffect(() => registerController(owner, { primary, toggle, cancel }), [owner, primary, toggle, cancel]);
	return { phase, destinationId, toggleFor, finishFor, error, setupRequest, levelRef, active: phase !== "idle", toggle, stop, finish, cancel, clearError, controlRef };
}

export function DictationBar({ dictation, disabled = false }: { dictation: Dictation; disabled?: boolean }) {
	const { phase, levelRef, toggle, active, blocked, controlRef } = dictation;
	const [levels, setLevels] = useState<number[]>(() => new Array(METER_CELLS).fill(0));
	const [cellCount, setCellCount] = useState(METER_CELLS);
	const meterRef = useRef<HTMLDivElement | null>(null);
	useEffect(() => {
		if (!active) return;
		setLevels(new Array(METER_CELLS).fill(0));
		const id = setInterval(() => setLevels(ring => [...ring.slice(1), rmsToMeter(levelRef.current)]), METER_TICK_MS);
		return () => clearInterval(id);
	}, [active, levelRef]);
	useLayoutEffect(() => {
		if (!active) return;
		const el = meterRef.current;
		if (!el) return;
		const fit = () => setCellCount(Math.max(1, Math.min(METER_CELLS, Math.floor(el.clientWidth / 4))));
		fit();
		const ro = new ResizeObserver(fit); ro.observe(el);
		return () => ro.disconnect();
	}, [active]);
	// Keep the invoking button mounted while connecting. A modal FocusScope
	// would otherwise replace lost focus, revoking the setup start's ticket.
	return <div className={active ? "flex w-full min-w-0 items-center gap-2" : "contents"} data-testid={active ? "dictation-bar" : undefined}>
		<Hint label={active ? "Stop dictation (Esc)" : "Dictate"} action={active ? undefined : "toggle-dictation"} side="top">
			<button ref={active ? controlRef : undefined} type="button" onClick={toggle}
				disabled={active ? phase === "stopping" : disabled || blocked} aria-label={active ? "Stop dictation" : "Dictate"} data-testid="dictation-toggle"
				className={active
					? "lh-dictation-stop flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-destructive/10 px-2 text-xs font-medium text-destructive transition-colors hover:bg-destructive/20"
					: "lh-dictation-idle flex h-7 w-full items-center justify-center gap-1.5 rounded-md border border-border/50 bg-card/50 text-xs text-muted-foreground/70 shadow-lg backdrop-blur transition-colors hover:border-border hover:text-muted-foreground"}>
				{active ? <>
					{phase === "stopping" ? <Loader2Icon aria-hidden className="size-3.5 animate-spin" /> : <>
						<MicIcon aria-hidden className="lh-dictation-stop-mic size-3.5" />
						<SquareIcon aria-hidden className="lh-dictation-stop-square hidden size-3.5" fill="currentColor" />
					</>}
					<span className="lh-dictation-stop-label">Stop</span>
				</> : <>
					<MicIcon aria-hidden className="size-3.5 shrink-0" />
					<span className="lh-dictate-label max-w-full truncate">Dictate</span>
				</>}
			</button>
		</Hint>
		{active && <>
			<span className="lh-dictation-recording-dot size-1.5 shrink-0 animate-pulse rounded-full bg-destructive" aria-hidden />
			<div ref={meterRef} className="flex h-4 min-w-0 flex-1 items-center gap-[2px]" data-testid="dictation-meter">
				{levels.slice(-cellCount).map((v, i) => <span key={i} className="min-w-0 flex-1 rounded-full bg-foreground/40" style={{ height: `${2 + Math.round(v * 14)}px` }} />)}
			</div>
		</>}
	</div>;
}
