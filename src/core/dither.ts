/**
 * Ordered (Bayer) dithering index matrix. Pure, browser-safe. The Brutalist
 * ASCII feed dithers between neighbouring glyphs with it (src/core/ascii.ts).
 */

export type BayerSize = 2 | 4 | 8;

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
