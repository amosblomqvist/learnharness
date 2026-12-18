"use client";

import type { CompanionSfxCue } from "@/src/core";

let sharedCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
	if (typeof window === "undefined") return null;
	const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
	if (!Ctor) return null;
	if (!sharedCtx) {
		try {
			sharedCtx = new Ctor();
		} catch {
			return null;
		}
	}
	if (sharedCtx.state === "suspended") {
		void sharedCtx.resume().catch(() => {});
	}
	return sharedCtx;
}

function playTone(
	ctx: AudioContext,
	freq: number,
	startOffset: number,
	duration: number,
	peakGain: number,
	type: OscillatorType = "sine",
): void {
	const now = ctx.currentTime + startOffset;
	const osc = ctx.createOscillator();
	const gain = ctx.createGain();
	osc.type = type;
	osc.frequency.setValueAtTime(freq, now);

	gain.gain.setValueAtTime(0.0001, now);
	gain.gain.exponentialRampToValueAtTime(peakGain, now + 0.015);
	gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

	osc.connect(gain);
	gain.connect(ctx.destination);
	osc.start(now);
	osc.stop(now + duration + 0.02);
}

/** Gentle, zero-asset Web Audio feedback chimes designed to feel encouraging, never jarring. */
export function playCompanionSfx(cue: CompanionSfxCue, muted: boolean): void {
	if (muted || cue === "none") return;
	const ctx = getAudioContext();
	if (!ctx) return;

	try {
		switch (cue) {
			case "correct":
				// Warm bright C5 -> E5 -> G5 soft chime
				playTone(ctx, 523.25, 0.0, 0.22, 0.055, "triangle");
				playTone(ctx, 659.25, 0.075, 0.26, 0.06, "triangle");
				playTone(ctx, 783.99, 0.15, 0.36, 0.05, "sine");
				break;
			case "streak":
				// Joyful ascending major 9th sparkle arpeggio
				playTone(ctx, 523.25, 0.0, 0.2, 0.055, "triangle");
				playTone(ctx, 659.25, 0.065, 0.22, 0.06, "triangle");
				playTone(ctx, 783.99, 0.13, 0.25, 0.06, "triangle");
				playTone(ctx, 1046.5, 0.2, 0.42, 0.065, "sine");
				break;
			case "encourage":
				// Gentle, warm two-note descending-then-resolving soft pad
				playTone(ctx, 392.0, 0.0, 0.26, 0.04, "sine");
				playTone(ctx, 440.0, 0.11, 0.34, 0.04, "sine");
				break;
			case "tap":
				playTone(ctx, 660.0, 0.0, 0.1, 0.032, "sine");
				break;
			case "pat":
				// Soft warm affectionate two-tone bell (E5 -> A5)
				playTone(ctx, 659.25, 0.0, 0.18, 0.042, "sine");
				playTone(ctx, 880.0, 0.075, 0.28, 0.048, "triangle");
				break;
			case "glint":
				// Crisp anime glasses sparkle ding (B5 -> E6)
				playTone(ctx, 987.77, 0.0, 0.12, 0.035, "sine");
				playTone(ctx, 1318.5, 0.045, 0.22, 0.042, "sine");
				break;
			case "bond_up":
				// Radiant romantic/warm ascending arpeggio (F5 -> A5 -> C6 -> F6)
				playTone(ctx, 698.46, 0.0, 0.22, 0.05, "triangle");
				playTone(ctx, 880.0, 0.07, 0.24, 0.055, "triangle");
				playTone(ctx, 1046.5, 0.14, 0.28, 0.058, "triangle");
				playTone(ctx, 1396.9, 0.22, 0.48, 0.06, "sine");
				break;
		}
	} catch {
		/* Ignore audio context restrictions */
	}
}
