/**
 * Liquid Glass lens refraction (style "glass", docs/themes.md). A convex
 * squircle bezel refracts light by Snell's law; the result is a
 * displacement map for an SVG feDisplacementMap used as a backdrop-filter.
 *
 * The map follows the real shape of each surface: a rounded rectangle of
 * its own width, height and corner radius, so a pill bends along its round
 * ends and a panel along its corners. Red carries x, green carries y, 128
 * is no displacement.
 */

/** Filter ids are this prefix plus glassLensKey(). */
export const GLASS_LENS_ID_PREFIX = "lh-glass-lens-";
/** feDisplacementMap scale at a full bezel: peak shift is about half of it, in px. */
export const GLASS_REFRACT_SCALE = 56;
/** Widest bezel, in px. Smaller surfaces get a bezel of half their short side. */
export const GLASS_BEZEL_PX = 36;
/** Sizes snap to this step, so a resizing surface does not rebuild its map every frame. */
export const GLASS_LENS_STEP_PX = 4;

const GLASS_INDEX = 1.5;
const STOPS = 64;

export interface GlassLens {
	readonly width: number;
	readonly height: number;
	readonly radius: number;
	readonly bezel: number;
	/** feDisplacementMap scale, proportional to the bezel. */
	readonly scale: number;
}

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

let profileCache: readonly number[] | null = null;

function normalisedProfile(): readonly number[] {
	if (profileCache) return profileCache;
	const raw = Array.from({ length: STOPS }, (_, i) => refractionProfile(Math.min(i / (STOPS - 1), 0.995)));
	const peak = Math.max(...raw);
	profileCache = raw.map((v) => (v / peak) ** 0.6);
	return profileCache;
}

/** Displacement magnitude (0..1) at depth t (0 = edge, 1 = end of bezel). */
export function lensMagnitude(t: number): number {
	if (t <= 0) return 1;
	if (t >= 1) return 0;
	const p = normalisedProfile();
	const f = t * (STOPS - 1);
	const i = Math.floor(f);
	const a = p[i] ?? 0;
	const b = p[Math.min(i + 1, STOPS - 1)] ?? a;
	return a + (b - a) * (f - i);
}

function snap(v: number): number {
	return Math.max(GLASS_LENS_STEP_PX, Math.round(v / GLASS_LENS_STEP_PX) * GLASS_LENS_STEP_PX);
}

/** The lens for a surface of this size and corner radius (px). */
export function glassLensFor(width: number, height: number, radius: number): GlassLens {
	const w = snap(width);
	const h = snap(height);
	const half = Math.min(w, h) / 2;
	const r = Math.round(Math.min(Math.max(radius, 0), half));
	const bezel = Math.max(1, Math.round(Math.min(GLASS_BEZEL_PX, half)));
	const scale = Math.round((GLASS_REFRACT_SCALE * bezel) / GLASS_BEZEL_PX);
	return { width: w, height: h, radius: r, bezel, scale };
}

export function glassLensKey(lens: GlassLens): string {
	return `${lens.width}x${lens.height}r${lens.radius}`;
}

/**
 * RGBA pixels of the displacement map, row by row. Each pixel inside the
 * bezel samples inward along the normal of the nearest edge (a corner's
 * normal points from its arc centre), by the refraction profile at its
 * depth. The centre and the pixels outside the rounded corners are 128.
 */
interface EdgeSample {
	/** Distance inside the shape from its edge, px (negative outside). */
	readonly depth: number;
	/** Outward normal of the nearest edge. */
	readonly nx: number;
	readonly ny: number;
}

/** Nearest-edge depth and outward normal of a rounded rectangle at pixel (x, y). */
function edgeAt(lens: GlassLens, x: number, y: number): EdgeSample {
	const { width: w, height: h, radius: r } = lens;
	const px = x + 0.5 - w / 2;
	const py = y + 0.5 - h / 2;
	const qx = Math.abs(px) - (w / 2 - r);
	const qy = Math.abs(py) - (h / 2 - r);
	const sx = Math.sign(px);
	const sy = Math.sign(py);
	if (qx > 0 && qy > 0) {
		const len = Math.hypot(qx, qy);
		return { depth: r - len, nx: (qx / len) * sx, ny: (qy / len) * sy };
	}
	if (qx > qy) return { depth: r - qx, nx: sx, ny: 0 };
	return { depth: r - qy, nx: 0, ny: sy };
}

/**
 * RGBA pixels of the displacement map, row by row. Each pixel inside the
 * bezel samples inward along the normal of the nearest edge (a corner's
 * normal points from its arc centre), by the refraction profile at its
 * depth. The centre and the pixels outside the rounded corners are 128.
 */
export function glassLensPixels(lens: GlassLens): Uint8ClampedArray {
	const { width: w, height: h, bezel } = lens;
	const out = new Uint8ClampedArray(w * h * 4);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const { depth, nx, ny } = edgeAt(lens, x, y);
			const m = depth > 0 ? lensMagnitude(depth / bezel) : 0;
			const o = (y * w + x) * 4;
			// Inward is against the outward normal.
			out[o] = Math.round(128 - nx * m * 127);
			out[o + 1] = Math.round(128 - ny * m * 127);
			out[o + 2] = 0;
			out[o + 3] = 255;
		}
	}
	return out;
}

/** Light comes from the top left, as on macOS. */
export const GLASS_LIGHT: readonly [number, number] = [-Math.SQRT1_2, -Math.SQRT1_2];
/** Width of the specular highlight inside the edge, px. */
export const GLASS_SPECULAR_PX = 1.5;

/**
 * RGBA pixels of the specular highlight: white, with alpha only on the
 * stretch of the edge that faces the light. It peaks where the edge
 * normal points at the light and fades to nothing a quarter turn away,
 * so it is a partial arc, never an outline. The filter scales it by the
 * theme's strength.
 */
export function glassHighlightPixels(lens: GlassLens, light: readonly [number, number] = GLASS_LIGHT): Uint8ClampedArray {
	const { width: w, height: h } = lens;
	const out = new Uint8ClampedArray(w * h * 4);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const { depth, nx, ny } = edgeAt(lens, x, y);
			const facing = Math.max(0, nx * light[0] + ny * light[1]);
			const band = depth > 0 ? Math.max(0, 1 - (depth - 0.5) / GLASS_SPECULAR_PX) : 0;
			const o = (y * w + x) * 4;
			out[o] = 255;
			out[o + 1] = 255;
			out[o + 2] = 255;
			out[o + 3] = Math.round(255 * Math.min(1, band) * facing ** 2);
		}
	}
	return out;
}
