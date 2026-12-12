"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2Icon, MicIcon } from "lucide-react";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { Hint } from "@/components/ui/hint";
import { bindingForAction, dictationLanguageName, dictationLanguageTag, dictationSwitchPair, DICTATION_SAMPLE_RATE, isBindingRelease, type DictationLanguage, type DictationSwitchMode } from "@/src/core";
import { useDictationLanguage } from "@/components/dictation-preference";
import { setDictationActive } from "@/components/dictation-state";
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
type Controller = { primary: boolean; toggle: () => void; cancel: () => void; switchKey: () => void };
const controllers = new Map<symbol, Controller>();
function toggleGlobalDictation() {
	if (dispatchFocusedPluginShortcut("toggle-dictation")) return;
	for (const controller of controllers.values()) {
		if (controller.primary) { controller.toggle(); return; }
	}
}
function cancelGlobalDictation() {
	if (recordingOwner) controllers.get(recordingOwner)?.cancel();
}
// The switch key goes to whichever hook is recording, plugin recordings included.
function switchGlobalDictationLanguage() {
	if (recordingOwner) controllers.get(recordingOwner)?.switchKey();
}
function registerController(id: symbol, controller: Controller) {
	if (controllers.size === 0) {
		window.addEventListener("lh:kbd-toggle-dictation", toggleGlobalDictation);
		window.addEventListener("lh:kbd-cancel-dictation", cancelGlobalDictation);
		window.addEventListener("lh:kbd-switch-dictation-language", switchGlobalDictationLanguage);
	}
	controllers.set(id, controller);
	return () => {
		controllers.delete(id);
		if (controllers.size === 0) {
			window.removeEventListener("lh:kbd-toggle-dictation", toggleGlobalDictation);
			window.removeEventListener("lh:kbd-cancel-dictation", cancelGlobalDictation);
			window.removeEventListener("lh:kbd-switch-dictation-language", switchGlobalDictationLanguage);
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
export type DictationLanguageSwitch = { active: DictationLanguage; first: DictationLanguage; second: DictationLanguage };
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
	/** The language pair, fixed at Start; null when the switch is off. */
	languageSwitch: DictationLanguageSwitch | null;
	/** Flip between the two languages. */
	switchLanguage: () => void;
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
	const genRef = useRef(0);
	const waitersRef = useRef<Array<{ resolve: () => void; reject: (error: unknown) => void }>>([]);
	const appendFailureRef = useRef<{ error: unknown } | null>(null);
	const appendPendingRef = useRef(false);
	const [languageSwitch, setLanguageSwitch] = useState<DictationLanguageSwitch | null>(null);
	const switchRef = useRef<(DictationLanguageSwitch & { mode: DictationSwitchMode }) | null>(null);
	const endHoldRef = useRef<(() => void) | null>(null);
	/** Switch-key presses made before the session and its language pair exist. */
	const pendingKeyRef = useRef<{ presses: number; held: boolean } | null>(null);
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
		endHoldRef.current?.(); pendingKeyRef.current = null;
		switchRef.current = null; setLanguageSwitch(null);
		controllerRef.current?.abort(); controllerRef.current = null;
		sessionRef.current?.cancel(); sessionRef.current = null;
		flushRef.current?.(); flushRef.current = null;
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
		stopMic();
		// A pending permission/setup with no capture graph has no audio to keep.
		if (!session || !worklet) { cleanup(); return; }
		// Drain messages already posted by the worklet and its final short frame.
		// Cancel releases the flush waiter too, but the generation is then stale.
		const finish = () => {
			flushRef.current = null;
			if (gen !== genRef.current) return;
			worklet.disconnect(); workletRef.current = null;
			session.finish();
		};
		if (typeof worklet.port.postMessage !== "function") { finish(); return; }
		const timer = setTimeout(() => {
			if (gen === genRef.current) cleanup("", { error: new Error("Could not finish audio capture") });
		}, 1000);
		flushRef.current = () => { clearTimeout(timer); finish(); };
		worklet.port.postMessage({ type: "flush" });
	}, [cleanup, setPhase, stopMic]);

	const switchTo = useCallback((language: DictationLanguage) => {
		const run = switchRef.current;
		const session = sessionRef.current;
		if (!run || !session || (phaseRef.current !== "recording" && phaseRef.current !== "connecting")) return false;
		if (run.active !== language) {
			run.active = language;
			session.switchLanguage?.(language);
			setLanguageSwitch({ active: language, first: run.first, second: run.second });
		}
		return true;
	}, []);
	const switchLanguage = useCallback(() => {
		const run = switchRef.current;
		if (run) switchTo(run.active === run.first ? run.second : run.first);
	}, [switchTo]);
	/** A release of the switch key or of any of its modifiers, or losing window focus. */
	const watchRelease = useCallback((onRelease: () => void) => {
		const binding = bindingForAction("switch-dictation-language");
		const release = () => { endHoldRef.current?.(); onRelease(); };
		const onKeyUp = (event: KeyboardEvent) => { if (isBindingRelease(binding, event)) release(); };
		window.addEventListener("keyup", onKeyUp, true);
		window.addEventListener("blur", release);
		endHoldRef.current = () => {
			window.removeEventListener("keyup", onKeyUp, true);
			window.removeEventListener("blur", release);
			endHoldRef.current = null;
		};
	}, []);
	const switchKey = useCallback(() => {
		const run = switchRef.current;
		if (!run) {
			// Start is still confirming settings: remember the press until the
			// language pair is known, and whether the key is still held.
			if (phaseRef.current !== "connecting" || sessionRef.current) return;
			const pending = pendingKeyRef.current ??= { presses: 0, held: false };
			pending.presses++;
			pending.held = true;
			if (!endHoldRef.current) watchRelease(() => { pending.held = false; });
			return;
		}
		if (run.mode === "press") { switchLanguage(); return; }
		if (!switchTo(run.second) || endHoldRef.current) return;
		// Hold mode: a release returns to the first language, also after a click flip.
		watchRelease(() => switchTo(run.first));
	}, [switchLanguage, switchTo, watchRelease]);

	const start = useCallback(async (destination?: DictationDestination) => {
		if (disabledRef.current || phaseRef.current !== "idle") return;
		if (recordingOwner !== null && recordingOwner !== owner) { setError(DICTATION_ACTIVE_ELSEWHERE); return; }
		const target = destination ?? { id: "main", append: primary ? questionTarget ?? appendRef.current : (text: string) => appendRef.current(text) };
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
			const pair = dictationSwitchPair(config);
			switchRef.current = pair ? { ...pair, active: pair.first, mode: config.switchMode } : null;
			setLanguageSwitch(pair ? { ...pair, active: pair.first } : null);
			const pending = pendingKeyRef.current;
			pendingKeyRef.current = null;
			endHoldRef.current?.();
			if (pending && pair) {
				if (config.switchMode === "hold") { if (pending.held) switchKey(); }
				else if (pending.presses % 2) switchLanguage();
			}
			void session.result.then(text => {
				if (gen === genRef.current) cleanup(text);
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
	}, [confirmRecordingConfig, cleanup, owner, primary, setPhase, stop, switchKey, switchLanguage]);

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
	useEffect(() => registerController(owner, { primary, toggle, cancel, switchKey }), [owner, primary, toggle, cancel, switchKey]);
	return { phase, destinationId, toggleFor, finishFor, error, setupRow, levelRef, active: phase !== "idle", toggle, stop, finish, cancel, clearError: () => { setError(null); setSetupRow(null); }, languageSwitch, switchLanguage };
}

/** The active language of a dictation with a language pair. A click flips it;
 * changes, not the start, are announced to screen readers. */
export function DictationLanguagePill({ languageSwitch, switchLanguage }: { languageSwitch: DictationLanguageSwitch; switchLanguage: () => void }) {
	const name = dictationLanguageName(languageSwitch.active);
	const label = `Dictating in ${name}. Switch language`;
	const [seen, setSeen] = useState(languageSwitch.active);
	const [announcement, setAnnouncement] = useState("");
	if (seen !== languageSwitch.active) {
		setSeen(languageSwitch.active);
		setAnnouncement(`Dictating in ${name}`);
	}
	return <>
		<Hint label={label} action="switch-dictation-language" side="top">
			<button type="button" onMouseDown={event => event.preventDefault()} onClick={switchLanguage} aria-label={label} data-testid="dictation-language"
				className="flex h-5 shrink-0 items-center rounded-md border border-border/50 bg-card/50 px-1.5 text-[11px] font-medium tracking-wide text-muted-foreground transition-colors hover:border-border hover:text-foreground">
				{dictationLanguageTag(languageSwitch.active)}
			</button>
		</Hint>
		<span role="status" className="sr-only">{announcement}</span>
	</>;
}

/** The meter is the only live recording feedback. */
export function DictationBar({ dictation, disabled = false }: { dictation: Dictation; disabled?: boolean }) {
	const { phase, error, levelRef, toggle, active, clearError, blocked, setupRow, languageSwitch, switchLanguage } = dictation;
	const { open: openSettings } = useSettingsDialog();
	const row = setupRow ?? (error === DICTATION_KEYLESS ? "dictation" : null);
	const [levels, setLevels] = useState<number[]>(() => new Array(METER_CELLS).fill(0));
	const [cellCount, setCellCount] = useState(METER_CELLS);
	const meterRef = useRef<HTMLDivElement | null>(null);
	useEffect(() => {
		if (!active) return;
		setLevels(new Array(METER_CELLS).fill(0));
		const id = setInterval(() => setLevels(ring => [...ring.slice(1), rmsToMeter(levelRef.current)]), METER_TICK_MS);
		return () => clearInterval(id);
	}, [active, levelRef]);
	useEffect(() => {
		if (!active) return;
		const el = meterRef.current;
		if (!el) return;
		const fit = () => setCellCount(Math.max(8, Math.min(METER_CELLS, Math.floor(el.clientWidth / 4))));
		fit();
		const ro = new ResizeObserver(fit); ro.observe(el);
		return () => ro.disconnect();
	}, [active]);
	if (!active) {
		return <Hint label={error ?? "Dictate"} action={error ? undefined : "toggle-dictation"} side="top">
			<button type="button" onClick={() => {
				if (row) { clearError(); openSettings("keys", row); } else toggle();
			}} disabled={disabled || blocked} aria-label={error ? `Dictation failed: ${error}` : "Start dictation"} data-testid="dictation-toggle"
				className="flex h-7 w-full items-center justify-center gap-1.5 rounded-md border border-border/50 bg-card/50 text-xs text-muted-foreground/70 shadow-lg backdrop-blur transition-colors hover:border-border hover:text-muted-foreground">
				<MicIcon className="size-3.5" /><span className="max-w-full truncate">{error ?? "Dictate"}</span>
			</button>
		</Hint>;
	}
	// The marker tells the switch key where the running recording lives.
	return <div className="flex w-full min-w-0 items-center gap-2" data-testid="dictation-bar" data-dictation-recording="">
		<Hint label="Stop dictation (Esc)" side="top">
			<button type="button" onClick={toggle} disabled={phase === "stopping"} aria-label="Stop dictation" data-testid="dictation-toggle"
				className="flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-destructive/10 px-2 text-xs font-medium text-destructive transition-colors hover:bg-destructive/20">
				{phase === "stopping" ? <Loader2Icon className="size-3.5 animate-spin" /> : <MicIcon className="size-3.5" />}Stop
			</button>
		</Hint>
		<span className="size-1.5 shrink-0 animate-pulse rounded-full bg-destructive" aria-hidden />
		{languageSwitch && <DictationLanguagePill languageSwitch={languageSwitch} switchLanguage={switchLanguage} />}
		<div ref={meterRef} className="flex h-4 min-w-0 flex-1 items-center gap-[2px]" data-testid="dictation-meter">
			{levels.slice(-cellCount).map((v, i) => <span key={i} className="min-w-0 flex-1 rounded-full bg-foreground/40" style={{ height: `${2 + Math.round(v * 14)}px` }} />)}
		</div>
	</div>;
}
