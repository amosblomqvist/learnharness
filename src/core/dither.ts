/**
 * Ordered (Bayer) dithering for the Brutalist theme. Pure, browser-safe.
 * A tile is an n×n SVG whose black pixels cover `level` of the area, so
 * a CSS background built from it reads as a flat halftone tint.
 */

export type BayerSize = 2 | 4 | 8;

/** Tint levels in percent; ditherCssVars() emits one custom property per level. */
export const DITHER_LEVELS = [12, 25, 50, 75] as const;

/** Standard recursive Bayer index matrix: each doubling interleaves four copies. */
export function bayerMatrix(n: BayerSize): number[][] {
	let m: number[][] = [[0]];
	for (let s = n; s > 1; s /= 2) {
		m = [
			...m.map((row) => [...row.map((v) => 4 * v), ...row.map((v) => 4 * v + 2)]),
			...m.map((row) => [...row.map((v) => 4 * v + 3), ...row.map((v) => 4 * v + 1)]),
		];
	}
	return m;
}

export function ditherTileSvg(level: number, n: BayerSize = 4): string {
	const t = Math.min(1, Math.max(0, level));
	const rects: string[] = [];
	bayerMatrix(n).forEach((row, y) =>
		row.forEach((v, x) => {
			if ((v + 0.5) / (n * n) < t) rects.push(`<rect x="${x}" y="${y}" width="1" height="1" fill="#000"/>`);
		}),
	);
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${n}" height="${n}" shape-rendering="crispEdges">${rects.join("")}</svg>`;
}

export function ditherTileDataUri(level: number, n: BayerSize = 4): string {
	return `url("data:image/svg+xml,${encodeURIComponent(ditherTileSvg(level, n))}")`;
}

export function ditherCssVars(): Record<string, string> {
	return Object.fromEntries(DITHER_LEVELS.map((p) => [`--lh-dither-${p}`, ditherTileDataUri(p / 100)]));
}
