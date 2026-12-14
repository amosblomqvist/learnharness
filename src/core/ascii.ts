/**
 * ASCII-art shading for the Brutalist theme. Pure, browser-safe.
 * The shader picks a ramp glyph per cell by luminance, dithering between the
 * two neighbouring glyphs with a 4x4 Bayer matrix.
 */

import { bayerMatrix } from "./dither.ts";

/** dark → bright */
export const ASCII_RAMP = " .:-=+*#%@";

const BAYER4 = bayerMatrix(4).flat();

/** Glyph cell in CSS px; the renderer scales it by the capped device pixel ratio. */
export const ASCII_CELL = { w: 8, h: 14 } as const;

const ASCII_FPS = 24;

/** True when a frame at `now` (ms) is due, given the last drawn frame's time. */
export function asciiFrameDue(now: number, last: number): boolean {
	return now - last >= 1000 / ASCII_FPS - 1;
}

/** The 4×4 Bayer matrix as a GLSL ES 3.00 float array. */
export function bayer4Glsl(): string {
	return `float[16](${BAYER4.map((v) => `${v}.0`).join(", ")})`;
}

/** Pointer trail points, click ripples and typing energy the feed reacts to. */
export const ASCII_TRAIL_POINTS = 24;
export const ASCII_RIPPLES = 4;
/** Lifetimes in ms. */
export const ASCII_TRAIL_LIFE = 1000;
export const ASCII_RIPPLE_LIFE = 1400;
const ENERGY_DECAY = 1500;
const ENERGY_STEP = 0.2;
/** Minimum pointer travel (CSS px) before a new trail point, so faster strokes leave longer trails. */
const TRAIL_SPACING = 6;

interface Mark {
	x: number;
	y: number;
	t: number;
}

export interface AsciiInput {
	trail: Mark[];
	ripples: Mark[];
	energy: number;
	energyAt: number;
}

export function createAsciiInput(): AsciiInput {
	return { trail: [], ripples: [], energy: 0, energyAt: 0 };
}

export function pushTrail(input: AsciiInput, x: number, y: number, now: number): void {
	const prev = input.trail.at(-1);
	if (prev && now - prev.t < ASCII_TRAIL_LIFE && Math.hypot(x - prev.x, y - prev.y) < TRAIL_SPACING) return;
	input.trail.push({ x, y, t: now });
	if (input.trail.length > ASCII_TRAIL_POINTS) input.trail.shift();
}

export function pushRipple(input: AsciiInput, x: number, y: number, now: number): void {
	input.ripples.push({ x, y, t: now });
	if (input.ripples.length > ASCII_RIPPLES) input.ripples.shift();
}

/** Typing energy in [0,1] at `now`, decaying exponentially since the last keystroke. */
export function asciiEnergy(input: AsciiInput, now: number): number {
	return input.energy * Math.exp(-Math.max(0, now - input.energyAt) / ENERGY_DECAY);
}

export function bumpEnergy(input: AsciiInput, now: number): void {
	input.energy = Math.min(1, asciiEnergy(input, now) + ENERGY_STEP);
	input.energyAt = now;
}

/**
 * Packs marks as vec4s for the shader: x, y (scaled by `scale`), age in
 * seconds, and 1 while alive (0 for empty or expired slots).
 */
export function packMarks(marks: readonly Mark[], slots: number, life: number, now: number, scale: number, out: Float32Array): Float32Array {
	out.fill(0, 0, slots * 4);
	marks.slice(-slots).forEach((m, i) => {
		const age = now - m.t;
		if (age < 0 || age >= life) return;
		out.set([m.x * scale, m.y * scale, age / 1000, 1], i * 4);
	});
	return out;
}
