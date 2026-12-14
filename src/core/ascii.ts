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
