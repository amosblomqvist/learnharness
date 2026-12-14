/**
 * ASCII-art shading for the Brutalist theme. Pure, browser-safe.
 * Luminance picks a glyph from the ramp; ordered dithering between the two
 * neighbouring glyphs keeps the average tone of a region close to its luminance.
 */

import { bayerMatrix } from "./dither.ts";

/** dark → bright */
export const ASCII_RAMP = " .:-=+*#%@";

const BAYER4 = bayerMatrix(4).flat();

/** Rec. 709 luma of 0..1 channels. */
export function luminance(r: number, g: number, b: number): number {
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function glyphIndex(l: number, x: number, y: number, len = ASCII_RAMP.length): number {
	const scaled = Math.min(1, Math.max(0, l)) * (len - 1);
	const base = Math.floor(scaled);
	const threshold = ((BAYER4[(y % 4) * 4 + (x % 4)] ?? 0) + 0.5) / 16;
	const index = base + (scaled - base > threshold ? 1 : 0);
	return Math.min(len - 1, Math.max(0, index));
}

export function asciiGrid(width: number, height: number, cellW: number, cellH: number): { cols: number; rows: number } {
	return { cols: Math.max(1, Math.floor(width / cellW)), rows: Math.max(1, Math.floor(height / cellH)) };
}

/** Glyph cell in CSS px; the renderer scales it by the capped device pixel ratio. */
export const ASCII_CELL = { w: 8, h: 14 } as const;

export const ASCII_FPS = 24;

/** True when a frame at `now` (ms) is due, given the last drawn frame's time. */
export function asciiFrameDue(now: number, last: number, fps = ASCII_FPS): boolean {
	return now - last >= 1000 / fps - 1;
}

/** The 4×4 Bayer matrix as a GLSL ES 3.00 float array, so the shader dithers exactly like glyphIndex. */
export function bayer4Glsl(): string {
	return `float[16](${BAYER4.map((v) => `${v}.0`).join(", ")})`;
}
