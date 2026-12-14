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
