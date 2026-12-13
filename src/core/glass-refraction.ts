/**
 * Liquid Glass lens refraction (style "glass", docs/themes.md). A convex
 * squircle bezel refracts light by Snell's law; the result is a
 * displacement map for an SVG feDisplacementMap used as a backdrop-filter.
 *
 * The map is an SVG image sized by the filter region, so one filter fits
 * every surface: the bezel is a fixed width in px at each edge, the rest
 * is neutral (128 = no displacement). Red carries x, green carries y.
 */

export const GLASS_REFRACT_FILTER_ID = "lh-glass-refract";
/** feDisplacementMap scale: peak shift is about half of it, in px. */
export const GLASS_REFRACT_SCALE = 56;
export const GLASS_BEZEL_PX = 36;
/**
 * Chromatic dispersion: red bends a little less than green, blue a little
 * more, so a faint colour fringe appears where the glass refracts (the
 * bezel) and nowhere in the neutral centre.
 */
export const GLASS_DISPERSION = 4;

/** feDisplacementMap scale per channel, red then green then blue. */
export function glassChannelScales(scale: number = GLASS_REFRACT_SCALE, dispersion: number = GLASS_DISPERSION): readonly [number, number, number] {
	return [scale - dispersion, scale, scale + dispersion];
}

const GLASS_INDEX = 1.5;
const STOPS = 16;

function squircle(x: number): number {
	return (1 - (1 - x) ** 4) ** 0.25;
}

/**
 * Normalised (0..1) lateral shift of a ray entering the bezel at distance
 * x (0 = outer edge, 1 = start of the flat centre), one refraction in
 * glass of index 1.5. Peaks at the edge, zero in the centre.
 */
export function refractionProfile(x: number): number {
	const d = 0.001;
	const lo = Math.max(0, x - d);
	const hi = Math.min(1, x + d);
	const slope = (squircle(hi) - squircle(lo)) / (hi - lo);
	const incident = Math.atan(slope);
	const refracted = Math.asin(Math.sin(incident) / GLASS_INDEX);
	return Math.tan(incident - refracted);
}

function normalisedProfile(): number[] {
	const raw = Array.from({ length: STOPS }, (_, i) => refractionProfile(Math.min(i / (STOPS - 1), 0.995)));
	const peak = Math.max(...raw);
	return raw.map((v) => (v / peak) ** 0.6);
}

function stops(channel: "r" | "g", sign: 1 | -1, profile: readonly number[], reverse: boolean): string {
	const ordered = reverse ? [...profile].reverse() : profile;
	return ordered
		.map((m, i) => {
			const v = Math.round(128 + sign * m * 127);
			const color = channel === "r" ? `rgb(${v},0,0)` : `rgb(0,${v},0)`;
			return `<stop offset="${(i / (STOPS - 1)).toFixed(4)}" stop-color="${color}"/>`;
		})
		.join("");
}

/** The displacement map as an SVG document. Edge pixels sample inward. */
export function glassDisplacementMapSvg(bezel: number = GLASS_BEZEL_PX): string {
	const p = normalisedProfile();
	const b = bezel;
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">` +
		`<defs>` +
		`<linearGradient id="l" x1="0" y1="0" x2="1" y2="0">${stops("r", 1, p, false)}</linearGradient>` +
		`<linearGradient id="r" x1="0" y1="0" x2="1" y2="0">${stops("r", -1, p, true)}</linearGradient>` +
		`<linearGradient id="t" x1="0" y1="0" x2="0" y2="1">${stops("g", 1, p, false)}</linearGradient>` +
		`<linearGradient id="b" x1="0" y1="0" x2="0" y2="1">${stops("g", -1, p, true)}</linearGradient>` +
		`</defs>` +
		`<rect width="100%" height="100%" fill="rgb(128,0,0)"/>` +
		`<rect width="${b}" height="100%" fill="url(#l)"/>` +
		`<svg x="100%" width="0" height="100%" overflow="visible"><rect x="-${b}" width="${b}" height="100%" fill="url(#r)"/></svg>` +
		`<g style="mix-blend-mode:plus-lighter">` +
		`<rect width="100%" height="100%" fill="rgb(0,128,0)"/>` +
		`<rect width="100%" height="${b}" fill="url(#t)"/>` +
		`<svg y="100%" width="100%" height="0" overflow="visible"><rect y="-${b}" width="100%" height="${b}" fill="url(#b)"/></svg>` +
		`</g></svg>`
	);
}

export function glassDisplacementMapHref(bezel: number = GLASS_BEZEL_PX): string {
	return `data:image/svg+xml,${encodeURIComponent(glassDisplacementMapSvg(bezel))}`;
}
