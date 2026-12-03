/**
 * Sizes (nodeSize, labelSize, arrowLength, regions.dilation) are world units, so
 * identical settings render identically at any graph size and zoom. labelZoom is a
 * camera-ratio threshold (1 = fit zoom, smaller = zoomed in). Non-physics knobs snap
 * to 11-stop ladders with the default at the center; physics uses log sliders.
 * Anything from disk or network goes through sanitizeRenderSettings first.
 */

import {
	CHARGE_STRENGTH,
	CLUSTER_PULL_STRENGTH,
	INCREMENTAL_GRAVITY,
	LINK_DISTANCE,
	type DepthAnchorMode,
} from "./layout.ts";

export interface GraphRenderSettings {
	sizeUnits: "world";
	nodeSize: number;
	edgeWidth: number;
	arrowLength: number;
	/** Camera ratio: node labels show at ratio <= labelZoom. */
	labelZoom: number;
	/** World units (scales with the camera). */
	labelSize: number;
	/** Hulls always draw. */
	clusterLabels: boolean;
	/** Screen px, constant at any zoom (unlike labelSize). */
	clusterLabelSize: number;
	regions: RegionTuning;
	physics: PhysicsTuning;
}

const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);

/** Missing keys fall back to defaults, out-of-range values clamp, wrong types reset. Never throws. */
export function sanitizeRenderSettings(raw: unknown): GraphRenderSettings {
	const r = (raw ?? {}) as Partial<GraphRenderSettings>;
	// Snaps to the nearest ladder entry (ties break low); non-numbers fall back to the default.
	const ladd = (v: unknown, ladder: readonly number[], dflt: number) =>
		typeof v === "number" && Number.isFinite(v) ? snapToLadder(v, ladder) : dflt;
	return {
		sizeUnits: "world",
		nodeSize: ladd(r.nodeSize, NODE_SIZE_LADDER, DEFAULT_RENDER_SETTINGS.nodeSize),
		edgeWidth: ladd(r.edgeWidth, EDGE_WIDTH_LADDER, DEFAULT_RENDER_SETTINGS.edgeWidth),
		arrowLength: ladd(r.arrowLength, ARROW_LENGTH_LADDER, DEFAULT_RENDER_SETTINGS.arrowLength),
		labelZoom: ladd(r.labelZoom, LABEL_ZOOM_LADDER, DEFAULT_RENDER_SETTINGS.labelZoom),
		labelSize: ladd(r.labelSize, LABEL_SIZE_LADDER, DEFAULT_RENDER_SETTINGS.labelSize),
		clusterLabels:
			typeof r.clusterLabels === "boolean" ? r.clusterLabels : DEFAULT_RENDER_SETTINGS.clusterLabels,
		clusterLabelSize: ladd(
			r.clusterLabelSize,
			CLUSTER_LABEL_SIZE_LADDER,
			DEFAULT_RENDER_SETTINGS.clusterLabelSize,
		),
		regions: sanitizeRegionTuning(r.regions),
		physics: sanitizePhysicsTuning(r.physics),
	};
}

// The clamps are sweep-validated safe ranges on a real graph: every range corner settles
// without NaN or explosion (linkStrength ≥ 8 explodes, so cap 4; velocityDecay 0 never damps).

export interface RegionTuning {
	/** World units: half-width of the strokes that expand the cluster skeleton. */
	dilation: number;
	/** The blur's reach, world units (3 box-blur passes ≈ Gaussian). */
	blur: number;
	/** Max bitmap dimension (cell = worldSpan / this); one of REGION_BITMAP_OPTIONS. */
	bitmap: number;
	/** Applied once after the blur, so overlaps of any count never stack. */
	edgeAlpha: number;
	/** False skips the region build entirely, not just its paint. Cluster labels follow `clusterLabels`. */
	enabled: boolean;
}

export const REGION_BITMAP_OPTIONS = [128, 192, 256, 384, 512] as const;
export const DEFAULT_REGION_TUNING: RegionTuning = {
	dilation: 20,
	blur: 40,
	bitmap: 256,
	edgeAlpha: 0.2,
	enabled: true,
};

function snapToOption(value: number, options: readonly number[]): number {
	return options.reduce((best, o) => (Math.abs(o - value) < Math.abs(best - value) ? o : best), options[0] as number);
}

export function sanitizeRegionTuning(input: Partial<RegionTuning> | null | undefined): RegionTuning {
	const d = DEFAULT_REGION_TUNING;
	const num = (v: unknown, fallback: number): number =>
		typeof v === "number" && Number.isFinite(v) ? v : fallback;
	const bitmap = num(input?.bitmap, d.bitmap);
	const ladd = (v: unknown, ladder: readonly number[], dflt: number) =>
		typeof v === "number" && Number.isFinite(v) ? snapToLadder(v, ladder) : dflt;
	return {
		dilation: ladd(input?.dilation, REGION_DILATION_LADDER, d.dilation),
		blur: ladd(input?.blur, REGION_BLUR_LADDER, d.blur),
		bitmap: snapToOption(bitmap, REGION_BITMAP_OPTIONS),
		edgeAlpha: ladd(input?.edgeAlpha, REGION_EDGE_ALPHA_LADDER, d.edgeAlpha),
		// Older files lack the switch: missing → on.
		enabled: typeof input?.enabled === "boolean" ? input.enabled : true,
	};
}

/** Feeds createGraphSimulation, the same engine the server settle runs, so tuning
 *  changes exactly what a drag relaxes toward. */
export interface PhysicsTuning {
	/** d3 charge; negative pushes apart. */
	chargeStrength: number;
	/** Link-spring stiffness multiplier (1 = d3 default). */
	linkStrength: number;
	/** World units. */
	linkDistance: number;
	gravity: number;
	/** 0 = off. */
	clusterPull: number;
	velocityDecay: number;
	depthMode: DepthAnchorMode;
	depthStrength: number;
	/** World units. */
	depthSpacing: number;
	/** Radial mode, world units. */
	depthBaseRadius: number;
}

export const DEFAULT_PHYSICS_TUNING: PhysicsTuning = {
	chargeStrength: CHARGE_STRENGTH,
	linkStrength: 1,
	linkDistance: LINK_DISTANCE,
	gravity: INCREMENTAL_GRAVITY,
	clusterPull: CLUSTER_PULL_STRENGTH,
	velocityDecay: 0.4,
	depthMode: "off",
	// Chosen by sweep on a real graph: arrows read upward with organic sag; 1.5 gives crisp rows.
	depthStrength: 0.8,
	depthSpacing: 60,
	depthBaseRadius: 220,
};

export function sanitizePhysicsTuning(input: Partial<PhysicsTuning> | null | undefined): PhysicsTuning {
	const d = DEFAULT_PHYSICS_TUNING;
	const num = (v: unknown, fallback: number): number =>
		typeof v === "number" && Number.isFinite(v) ? v : fallback;
	return {
		chargeStrength: Math.min(Math.max(num(input?.chargeStrength, d.chargeStrength), CHARGE_RANGE.min), CHARGE_RANGE.max),
		linkStrength: Math.min(Math.max(num(input?.linkStrength, d.linkStrength), LINK_STRENGTH_RANGE.min), LINK_STRENGTH_RANGE.max),
		linkDistance: Math.min(Math.max(num(input?.linkDistance, d.linkDistance), LINK_DISTANCE_RANGE.min), LINK_DISTANCE_RANGE.max),
		gravity: Math.min(Math.max(num(input?.gravity, d.gravity), GRAVITY_RANGE.min), GRAVITY_RANGE.max),
		clusterPull: Math.min(Math.max(num(input?.clusterPull, d.clusterPull), 0), CLUSTER_PULL_RANGE.max),
		velocityDecay: Math.min(Math.max(num(input?.velocityDecay, d.velocityDecay), VELOCITY_DECAY_RANGE.min), VELOCITY_DECAY_RANGE.max),
		depthMode: input?.depthMode === "vertical" || input?.depthMode === "radial" ? input.depthMode : "off",
		depthStrength: Math.min(Math.max(num(input?.depthStrength, d.depthStrength), DEPTH_STRENGTH_RANGE.min), DEPTH_STRENGTH_RANGE.max),
		depthSpacing: Math.min(Math.max(num(input?.depthSpacing, d.depthSpacing), DEPTH_SPACING_RANGE.min), DEPTH_SPACING_RANGE.max),
		depthBaseRadius: Math.min(Math.max(num(input?.depthBaseRadius, d.depthBaseRadius), DEPTH_BASE_RADIUS_RANGE.min), DEPTH_BASE_RADIUS_RANGE.max),
	};
}

export const DEFAULT_RENDER_SETTINGS: GraphRenderSettings = {
	sizeUnits: "world",
	nodeSize: 2,
	edgeWidth: 1,
	arrowLength: 2,
	// Shows as 1× on the slider (display is ratio / 0.5): labels once zoomed past fit.
	labelZoom: 0.5,
	labelSize: 3,
	clusterLabels: true,
	clusterLabelSize: 14,
	regions: DEFAULT_REGION_TUNING,
	physics: DEFAULT_PHYSICS_TUNING,
};

export const NODE_SIZE_LADDER = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12] as const;
export const EDGE_WIDTH_LADDER = [0.1, 0.2, 0.4, 0.6, 0.8, 1, 1.5, 2, 3, 4, 6] as const;
export const ARROW_LENGTH_LADDER = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12] as const;
export const LABEL_SIZE_LADDER = [0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16] as const;
// Screen px at any zoom.
export const CLUSTER_LABEL_SIZE_LADDER = [7, 8, 9, 10, 12, 14, 16, 18, 20, 24, 28] as const;
export const LABEL_ZOOM_LADDER = [0.125, 0.175, 0.25, 0.35, 0.45, 0.5, 0.75, 1, 1.5, 2, 3] as const;

export const REGION_DILATION_LADDER = [4, 5, 7.5, 10, 15, 20, 30, 40, 60, 80, 120] as const; // world units
export const REGION_BLUR_LADDER = [10, 15, 20, 25, 30, 40, 50, 60, 80, 100, 120] as const; // world units
export const REGION_EDGE_ALPHA_LADDER = [0.025, 0.05, 0.075, 0.1, 0.15, 0.2, 0.3, 0.4, 0.6, 0.8, 1] as const;

// Log-scaled with the default at 50, so each default is the geometric mean of its range.
// chargeStrength is negative (the slider maps |charge|); clusterPull position 0 is exactly 0 (off).
export const CHARGE_RANGE = { min: -480, max: -120 } as const;
export const LINK_STRENGTH_RANGE = { min: 0.25, max: 4 } as const;
export const LINK_DISTANCE_RANGE = { min: 10, max: 160 } as const;
export const GRAVITY_RANGE = { min: 0.03, max: 0.48 } as const;
export const CLUSTER_PULL_RANGE = { min: 0.0225, max: 1 } as const;
export const VELOCITY_DECAY_RANGE = { min: 0.18, max: 0.9 } as const;
export const DEPTH_STRENGTH_RANGE = { min: 0.2, max: 3.2 } as const;
export const DEPTH_SPACING_RANGE = { min: 15, max: 240 } as const;
export const DEPTH_BASE_RADIUS_RANGE = { min: 55, max: 880 } as const;

// Ties break low.
export function snapToLadder(value: number, ladder: readonly number[]): number {
	return ladder.reduce((best, v) => (Math.abs(v - value) < Math.abs(best - value) ? v : best), ladder[0] as number);
}

/** Position 0 → value 0 (off); the log range starts one step in. */
export function toOffSliderPosition(value: number, min: number, max: number): number {
	if (value <= 0) return 0;
	return toSliderPosition(value, min, max);
}

export function fromOffSliderPosition(position: number, min: number, max: number): number {
	if (position <= 0) return 0;
	return fromSliderPosition(position, min, max);
}

/** Value → slider position [0, 100], log scale. */
export function toSliderPosition(value: number, min: number, max: number): number {
	const v = clamp(value, min, max);
	const logSpan = Math.log(max / min);
	return (100 * Math.log(v / min)) / logSpan;
}

export function fromSliderPosition(position: number, min: number, max: number): number {
	const p = clamp(position, 0, 100) / 100;
	const logSpan = Math.log(max / min);
	return min * Math.exp(p * logSpan);
}

/** Shown as ratio / 0.5. */
export function labelZoomDisplay(labelZoom: number): string {
	const v = Math.round((labelZoom / 0.5) * 100) / 100;
	return `${v}×`;
}
