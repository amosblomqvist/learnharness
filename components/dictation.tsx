"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Loader2Icon, MicIcon, SquareIcon, XIcon } from "lucide-react";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { Hint } from "@/components/ui/hint";
import { useAnchoredPlacement } from "@/components/anchored-popup-placement";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
import { DICTATION_SAMPLE_RATE } from "@/src/core";
import { useDictationLanguage } from "@/components/dictation-preference";
import { publishRecording, setDictationActive } from "@/components/dictation-state";
import { dispatchFocusedPluginShortcut } from "@/components/plugin-input-focus";
import { DICTATION_KEYLESS, DictationSetupError, DictationTransportError, startDictationSession, warmDeepgram, type DictationSession } from "@/components/dictation-engines";
export { isDictationActive } from "@/components/dictation-state";
export { DICTATION_KEYLESS, WARM_TOKEN_TTL_MS, createWarmMinter, type WarmMinter } from "@/components/dictation-engines";

/** Shared recorder: one mic, a fixed destination, meter-only feedback, and
 * one deferred append. Engine sessions own transport and transcription, never
 * the input. The generation guard retires every pending await on cancellation.
 * Preserve the warmed audio graph and the owner's meter tuning. */
const METER_FLOOR_DB = -50;
const METER_CEILING_DB = -10;
export const METER_TICK_MS = 60;
export const METER_CELLS = 48;
export const DEEPGRAM_KEY_ID = "DEEPGRAM_API_KEY";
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

let questionTarget: ((text: string) => void | Promise<void>) | null = null;
let composerTarget: ((text: string) => void) | null = null;

/** File references use the same default destination as dictation. */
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
export function usePluginQuestionDictationTarget(append: (text: string) => void | Promise<void>, claimed: boolean) {
	useEffect(() => {
		if (!claimed) return;
		questionTarget = append;
		return () => {
			if (questionTarget === append) {
				if (recordingTarget === append) cancelGlobalDictation();
				questionTarget = null;
			}
		};
	}, [append, claimed]);
}
export function useDictationTarget(append: (text: string) => void, claimed: boolean) {
	useEffect(() => {
		if (!claimed) return;
		questionTarget = append;
		return () => { if (questionTarget === append) questionTarget = null; };
	}, [append, claimed]);
}

export type DictationPhase = "idle" | "connecting" | "recording" | "stopping";
export interface DictationDestination { id: string; append: (text: string) => void | Promise<void> }
export type Dictation = {
	phase: DictationPhase;
	destinationId: string;
	blocked?: boolean;
	toggleFor: (destination: DictationDestination) => void;
	finishFor: (destinationId: string) => Promise<void>;
	error: string | null;
	/** Settings destination for missing setup, not a transport failure. */
	setupRow?: string | null;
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

export function useDictation({ append, destination = "primary", disabled = false }: {
	append: (text: string) => void;
	destination?: "primary" | "explicit";
	disabled?: boolean;
}): Dictation {
	const primary = destination === "primary";
	const owner = useRef(Symbol("dictation")).current;
	const { confirmRecordingConfig, selectedEngine } = useDictationLanguage();
	const [phase, setPhaseState] = useState<DictationPhase>("idle");
	const phaseRef = useRef<DictationPhase>("idle");
	const setPhase = useCallback((next: DictationPhase) => { phaseRef.current = next; setPhaseState(next); }, []);
	const [destinationId, setDestinationId] = useState("main");
	const destinationRef = useRef<DictationDestination | null>(null);
	const disabledRef = useRef(disabled);
	disabledRef.current = disabled;
	const [error, setError] = useState<string | null>(null);
	const [setupRow, setSetupRow] = useState<string | null>(null);
	const levelRef = useRef(0);
	const appendRef = useRef(append);
	appendRef.current = append;
	useEffect(() => {
		if (!primary) return;
		const target = (text: string) => appendRef.current(text);
		composerTarget = target;
		return () => { if (composerTarget === target) composerTarget = null; };
	}, [primary]);

	const controllerRef = useRef<AbortController | null>(null);
	const sessionRef = useRef<DictationSession | null>(null);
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
	useEffect(() => { if (phaseRef.current === "idle") { setError(null); setSetupRow(null); } }, [selectedEngine]);

	const stopMic = useCallback(() => {
		for (const track of streamRef.current?.getTracks() ?? []) track.stop();
		streamRef.current = null;
		sourceRef.current?.disconnect();
		sourceRef.current = null;
	}, []);

	/** Tear down once; preserve finalized streaming words even on failure. */
	const cleanup = useCallback((text = "", failure?: { error: unknown }, warmNext = true) => {
		const endGen = ++genRef.current;
		const wasOwner = recordingOwner === owner;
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
		if (text && !deliveryFailure) {
			try { appended = (destinationRef.current?.append ?? appendRef.current)(text); }
			catch (error) { failure = { error }; deliveryFailure = true; }
		}
		const complete = (failed?: { error: unknown }) => {
			if (endGen !== genRef.current) return;
			appendPendingRef.current = false;
			appendFailureRef.current = deliveryFailure && failed ? failed : null;
			if (failed) {
				if (failed.error instanceof DictationSetupError) setSetupRow("dictation");
				setError(failed.error instanceof Error ? failed.error.message : "Dictation failed");
			}
			if (recordingOwner === owner) {
				recordingOwner = null; recordingTarget = null; setDictationActive(false);
			}
			setPhase("idle");
			for (const waiter of waitersRef.current.splice(0)) {
				if (failed) waiter.reject(failed.error); else waiter.resolve();
			}
			if (warmNext && wasOwner && selectedRef.current === "deepgram") warmDeepgram();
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
		const target = destination ?? { id: "main", append: primary ? questionTarget ?? appendRef.current : (text: string) => appendRef.current(text) };
		if (recordingOwner !== null && recordingOwner !== owner) {
			// Report on the mic that was pressed, not the last destination.
			setDestinationId(target.id); setSetupRow(null); setError(DICTATION_ACTIVE_ELSEWHERE);
			return;
		}
		destinationRef.current = target; setDestinationId(target.id);
		recordingOwner = owner; recordingTarget = target.append; setDictationActive(true);
		setError(null); setSetupRow(null); appendFailureRef.current = null;
		setPhase("connecting");
		const gen = ++genRef.current;
		const controller = new AbortController();
		controllerRef.current = controller;
		try {
			const config = await confirmRecordingConfig();
			if (gen !== genRef.current) return;
			if (!config) throw new DictationSetupError("Choose a dictation engine in Settings.", "dictation");
			const session = await startDictationSession(config, {
				ready: () => { if (gen === genRef.current && phaseRef.current === "connecting") setPhase("recording"); },
				limit: () => { if (gen === genRef.current) stop(); },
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
				// The next click opens the engine chooser, just as a keyless
				// Deepgram recording previously opened the key row.
				cleanup("", { error }, false);
				return;
			}
			const message = error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "SecurityError")
				? "Microphone permission denied" : error instanceof Error ? error.message : "Dictation unavailable";
			cleanup("", { error: new Error(message) });
		}
	}, [confirmRecordingConfig, cleanup, owner, primary, setPhase, stop]);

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
	return { phase, destinationId, toggleFor, finishFor, error, setupRow, levelRef, active: phase !== "idle", toggle, stop, finish, cancel, clearError: () => { setError(null); setSetupRow(null); }, controlRef };
}

/** Portal the notice outside the toolbar lane's clip-path. */
function DictationErrorNotice({ anchorRef, error, setupRow, onSetup, onDismiss }: {
	anchorRef: RefObject<HTMLElement | null>;
	error: string;
	setupRow: string | null;
	onSetup: () => void;
	onDismiss: () => void;
}) {
	const layers = useOptionalInteractionLayers();
	const rootRef = useRef<HTMLDivElement>(null);
	const [visible, setVisible] = useState(false);
	const visibleRef = useRef(false);
	const [intersects, setIntersects] = useState(typeof IntersectionObserver === "undefined");
	useLayoutEffect(() => {
		const anchor = anchorRef.current;
		if (!anchor || typeof IntersectionObserver === "undefined") return;
		const observer = new IntersectionObserver(([entry]) => { if (entry) setIntersects(entry.isIntersecting); });
		observer.observe(anchor);
		return () => observer.disconnect();
	}, [anchorRef]);
	const trackAnchor = () => {
		const anchor = anchorRef.current;
		const next = !!anchor?.isConnected && !anchor.closest('[hidden], [inert], [aria-hidden="true"]') &&
			(anchor.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) ?? true);
		if (next !== visibleRef.current) {
			visibleRef.current = next;
			setVisible(next);
		}
		return next;
	};
	// The local dock includes any actions above the box and the question
	// dock's reading field. Plugin presets supply their own composer wrapper.
	// A standalone plugin mic has neither, so it anchors to itself.
	const getAnchorRect = () => {
		const mic = anchorRef.current;
		if (!mic) return null;
		const dock = mic.closest("[data-dictation-dock], [data-plugin-standard-composer]") ?? mic;
		const box = dock.querySelector("[data-attachment-composer]") ?? dock;
		const { left, right } = box.getBoundingClientRect();
		const { top, bottom } = dock.getBoundingClientRect();
		// Center the notice over the box; placement still clamps it on screen.
		const inset = (right - left - (rootRef.current?.getBoundingClientRect().width ?? 0)) / 2;
		return { left: left + inset, right: right - inset, top, bottom };
	};
	// A mic inside a dialog needs its notice above that dialog's backdrop.
	const [portal, setPortal] = useState<HTMLElement | null>(null);
	useLayoutEffect(() => {
		setPortal(layers?.getPortalContainer(anchorRef.current) ?? document.body);
	}, [layers, anchorRef]);
	const placement = useAnchoredPlacement({ root: rootRef, content: rootRef, anchorRef, getAnchorRect,
		preferredSide: "up", align: "left", gap: 6, flip: false, portal, trackAnchor });
	if (!portal) return null;
	const shown = visible && intersects && !!placement && placement.maxHeight > 0;
	const dismiss = (
		<button type="button" aria-label="Dismiss" data-testid="dictation-notice-dismiss"
			onClick={onDismiss} className="flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring">
			<XIcon aria-hidden className="size-3" />
		</button>
	);
	return createPortal(
		<div ref={rootRef} role="alert" data-testid="dictation-error-notice" aria-hidden={!shown || undefined}
			className="w-max overflow-y-auto rounded-lg border border-border bg-card p-2 font-ui text-xs shadow-lg"
			style={{ position: "fixed", zIndex: 40, ...(placement?.style ?? { left: 0, top: 0 }),
				maxWidth: "min(18rem, calc(100vw - 16px))", maxHeight: placement?.maxHeight, visibility: shown ? undefined : "hidden" }}>
			<div className="flex items-start gap-2">
				<p className="min-w-0 text-destructive [overflow-wrap:anywhere]">{error}</p>
				{!setupRow && dismiss}
			</div>
			{setupRow && <div className="mt-1.5 flex items-center justify-end gap-1.5">
				<button type="button" data-testid="dictation-setup-button" onClick={onSetup}
					className="rounded-md border border-border/60 px-2 py-0.5 font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring">
					Set up dictation
				</button>
				{dismiss}
			</div>}
		</div>, portal);
}

/** The meter is the only live recording feedback. */
export function DictationBar({ dictation, disabled = false }: { dictation: Dictation; disabled?: boolean }) {
	const { phase, error, levelRef, toggle, active, clearError, blocked, setupRow, controlRef } = dictation;
	const { open: openSettings } = useSettingsDialog();
	const row = setupRow ?? (error === DICTATION_KEYLESS ? "dictation" : null);
	const anchorRef = useRef<HTMLButtonElement | null>(null);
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
	if (!active) {
		const openSetup = () => {
			if (!row) return;
			clearError();
			openSettings("keys", row);
		};
		const mic = <button ref={error ? anchorRef : undefined} type="button" onClick={row ? openSetup : toggle} disabled={disabled || blocked} aria-label={error ? `Dictation failed: ${error}` : "Dictate"}
			data-testid="dictation-toggle" data-dictation-error={error ? "" : undefined}
			className="flex h-7 w-full items-center justify-center gap-1.5 rounded-md border border-border/50 bg-card/50 text-xs text-muted-foreground/70 shadow-lg backdrop-blur transition-colors hover:border-border hover:text-muted-foreground">
			<MicIcon aria-hidden className={error ? "size-3.5 shrink-0 text-destructive" : "size-3.5 shrink-0"} />
			<span className="lh-dictate-label max-w-full truncate">Dictate</span>
		</button>;
		if (!error) return <Hint label="Dictate" action="toggle-dictation" side="top">{mic}</Hint>;
		return <>{mic}
			<DictationErrorNotice anchorRef={anchorRef} error={error} setupRow={row}
				onSetup={openSetup}
				onDismiss={clearError} /></>;
	}
	return <div className="flex w-full min-w-0 items-center gap-2" data-testid="dictation-bar">
		<Hint label="Stop dictation (Esc)" side="top">
			<button ref={controlRef} type="button" onClick={toggle} disabled={phase === "stopping"} aria-label="Stop dictation" data-testid="dictation-toggle"
				className="lh-dictation-stop flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-destructive/10 px-2 text-xs font-medium text-destructive transition-colors hover:bg-destructive/20">
				{phase === "stopping" ? <Loader2Icon aria-hidden className="size-3.5 animate-spin" /> : <>
					<MicIcon aria-hidden className="lh-dictation-stop-mic size-3.5" />
					<SquareIcon aria-hidden className="lh-dictation-stop-square hidden size-3.5" fill="currentColor" />
				</>}
				<span className="lh-dictation-stop-label">Stop</span>
			</button>
		</Hint>
		<span className="lh-dictation-recording-dot size-1.5 shrink-0 animate-pulse rounded-full bg-destructive" aria-hidden />
		<div ref={meterRef} className="flex h-4 min-w-0 flex-1 items-center gap-[2px]" data-testid="dictation-meter">
			{levels.slice(-cellCount).map((v, i) => <span key={i} className="min-w-0 flex-1 rounded-full bg-foreground/40" style={{ height: `${2 + Math.round(v * 14)}px` }} />)}
		</div>
	</div>;
}
