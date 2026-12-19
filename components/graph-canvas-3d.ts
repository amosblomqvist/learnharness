"use client";

/**
 * The 3D knowledge-graph renderer (approved 3D-graph plan, 2026-12-07):
 * the 2D GraphCanvasRenderer's twin, drawn with three.js. It sits BESIDE
 * the 2D renderer (a 2D/3D toggle) and speaks the same contract — the
 * same data shape (plus z), the same settings, the same callbacks — so
 * graph-view.tsx feeds either one the same way.
 *
 * Architecture (the 2D renderer's discipline, carried over):
 *   - A DUMB DRAW FUNCTION over plain data: positions arrive from the 3D
 *     ledger / client settle (core/layout-3d.ts); this module only moves
 *     nodes inside its own live drag physics.
 *   - ONE requestAnimationFrame loop with a dirty flag: input only
 *     mutates state; an idle graph schedules no frame at all.
 *   - Layers, back to front: cluster glow clouds → edges + cone heads →
 *     lit node spheres → (overlay canvas) node labels → hover glow +
 *     name → cluster labels (topmost, as in 2D).
 *
 * Cluster clouds (approved: "soft glow clouds"): every visible member
 * paints a camera-facing smooth kernel in its cluster's hue into a
 * half-resolution FLOAT target, ADDITIVELY — a density field (color
 * weighted by the same kernel). The composite turns the field into
 * coverage with one smoothstep (metaballs: neighboring glows merge into
 * one smooth outline instead of a scalloped union of discs, the 3D
 * stand-in for the 2D blur) and capped at 1 — the 2D region law
 * "overlaps never double-count" — then applies edgeAlpha ONCE, under
 * everything (the 2D splat's once-at-the-end alpha). Glow reach =
 * dilation (solid core) + blur (soft falloff), world units.
 *
 * Labels (approved: per node, by distance): a 2D overlay canvas draws
 * text at projected positions each frame. Each node's label fades with
 * ITS OWN camera distance using the 2D gate function — ratio =
 * distance / fitDistance against the same labelZoom setting — and each
 * cluster label fades the opposite way by its centroid's distance.
 * Node labels are world-sized (they grow as you approach, like 2D);
 * cluster labels stay screen-fixed (clusterLabelSize px).
 *
 * Camera (approved: orbit): left-drag on empty space orbits the target,
 * Shift+drag pans (OrbitControls' modifier rule), the wheel glides
 * toward the cursor (our own eased dolly, the 2D glide's feel), and
 * right-click stays the caller's context menu. Left-drag on a node
 * drags it in the camera-facing plane with live 3D physics; the settled
 * rest state is debounced-committed through onCommit.
 *
 * Color: three's color management is switched OFF (the app's theme hexes
 * must land on screen exactly as the 2D canvas paints them), and the
 * output is written untouched (LinearSRGBColorSpace = no encode).
 */

import {
	AmbientLight,
	BufferAttribute,
	Color,
	ColorManagement,
	ConeGeometry,
	CustomBlending,
	DirectionalLight,
	DynamicDrawUsage,
	InstancedBufferAttribute,
	InstancedBufferGeometry,
	InstancedMesh,
	HalfFloatType,
	LinearSRGBColorSpace,
	Matrix4,
	Mesh,
	MeshBasicMaterial,
	MeshLambertMaterial,
	OneFactor,
	OneMinusSrcAlphaFactor,
	AddEquation,
	OrthographicCamera,
	PerspectiveCamera,
	Plane,
	PlaneGeometry,
	Quaternion,
	Raycaster,
	Scene,
	ShaderMaterial,
	SphereGeometry,
	Vector2,
	Vector3,
	WebGLRenderer,
	WebGLRenderTarget,
	MOUSE,
	type InterleavedBufferAttribute,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import {
	DEFAULT_PHYSICS_TUNING,
	DEFAULT_REGION_TUNING,
	sanitizePhysicsTuning,
	sanitizeRegionTuning,
	type GraphRenderSettings,
	type Layout3DModule,
	type LayoutNode3D,
	type PhysicsTuning,
	type Position3D,
	type RegionTuning,
	type Simulation3D,
} from "@/src/core";
import { clusterHue, type Pt } from "./cluster-geometry.ts";
import {
	applyClusterLabels,
	isImpNodeId,
	labelAlpha,
	wrapRegionLabel,
	type CanvasCluster,
	type CanvasColors,
	type CanvasEdge,
} from "./graph-canvas.ts";

// ─── Public data contract ──────────────────────────────────────────────────

/** One node to draw: 3D world position (three.js Y-up) + label. */
export interface CanvasNode3D {
	id: string;
	x: number;
	y: number;
	z: number;
	label: string;
}

export interface CanvasData3D {
	nodes: CanvasNode3D[];
	edges: CanvasEdge[];
	logicalEdges?: CanvasEdge[];
	impLinks?: ReadonlyArray<{ id: string; premises: ReadonlyArray<string>; conclusion: string }>;
	clusters: CanvasCluster[];
	colors: CanvasColors;
	fontFamily: string;
}

/** The persisted 3D camera (view state — localStorage, per device). */
export interface Camera3D {
	position: Position3D;
	target: Position3D;
}

export interface Renderer3DCallbacks {
	onSelect: (nodeId: string, screenPos: Pt) => void;
	onContext: (nodeId: string | null, screenPos: Pt) => void;
	onStageClick: () => void;
	onCameraMove: (camera: Camera3D) => void;
	onCommit: (positions: Record<string, Position3D>) => void;
}

// ─── Constants ──────────────────────────────────────────────────────────────

const FOV = 50; // vertical field of view, degrees
const LABEL_SIZE = 12; // reference size for the wrap-width ratio (2D's)
const LABEL_WEIGHT = "500";
const LABEL_MAX_WIDTH = 170; // world units at the reference size (2D's)
const LABEL_GAP = 2.9; // world units between sphere and first line (2D's)
const LABEL_LINE_HEIGHT = 1.3;
const LABEL_MIN_PX = 6; // below this the text is unreadable — skip the draw
const REGION_LABEL_MAX_WIDTH = 220; // screen px (2D's)
const REGION_LABEL_MAX_LINES = 3;
const REGION_LABEL_LINE_HEIGHT = 1.3;
const GLOW_SCALE = 1.7; // hover halo outer radius = node radius × this
const GLOW_ALPHA = 0.3;
const HOVER_FADE_MS = 180;
const ZOOM_EASE_MS = 45; // wheel glide time constant (2D's)
const PICKING_PAD = 10; // px beyond the sphere's silhouette
const CLICK_SLOP = 4;
const LIVE_ALPHA_DECAY = 0.05;
const DRAG_ALPHA_TARGET = 0.3;
const SIM_SETTLE_ALPHA = 0.005;
const COMMIT_DEBOUNCE_MS = 250;
const FIT_PADDING = 1.08; // fit distance multiplier (breathing room)

// ─── Pure helpers (unit-tested) ─────────────────────────────────────────────

/** Bounding sphere of a point set: bbox center + max distance to it.
 *  Null for an empty set. */
export function boundingSphere(
	points: ReadonlyArray<{ x: number; y: number; z: number }>,
): { center: Position3D; radius: number } | null {
	if (points.length === 0) return null;
	let minX = Infinity, minY = Infinity, minZ = Infinity;
	let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
	for (const p of points) {
		if (p.x < minX) minX = p.x;
		if (p.y < minY) minY = p.y;
		if (p.z < minZ) minZ = p.z;
		if (p.x > maxX) maxX = p.x;
		if (p.y > maxY) maxY = p.y;
		if (p.z > maxZ) maxZ = p.z;
	}
	const center = { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 };
	let radius = 0;
	for (const p of points) {
		const d = Math.hypot(p.x - center.x, p.y - center.y, p.z - center.z);
		if (d > radius) radius = d;
	}
	return { center, radius };
}

/** Camera distance that frames a sphere of `radius` in a perspective
 *  view (vertical fov in degrees, aspect = w/h): the tighter of the two
 *  half-angles bounds it. This is the 3D "1×" — the label gate's
 *  reference, like the 2D kFit. */
export function fitDistance(radius: number, fovDeg: number, aspect: number): number {
	const halfV = (fovDeg * Math.PI) / 360;
	const halfH = Math.atan(Math.tan(halfV) * Math.max(aspect, 1e-6));
	const half = Math.min(halfV, halfH);
	return (Math.max(radius, 1) / Math.sin(half)) * FIT_PADDING;
}

/** Screen-space pick over projected nodes. A DIRECT hit (cursor inside
 *  the silhouette) wins, nearest to the camera first — what you see in
 *  front is what you get. Otherwise the closest silhouette within the
 *  picking pad. Null when nothing is in reach. */
export function pickProjected<T extends { x: number; y: number; r: number; depth: number }>(
	projected: ReadonlyArray<T>,
	px: number,
	py: number,
	pad: number,
): T | null {
	let direct: T | null = null;
	let near: T | null = null;
	let nearGap = Infinity;
	for (const p of projected) {
		const d = Math.hypot(p.x - px, p.y - py);
		if (d <= p.r) {
			if (!direct || p.depth < direct.depth) direct = p;
		} else if (d - p.r <= pad && d - p.r < nearGap) {
			nearGap = d - p.r;
			near = p;
		}
	}
	return direct ?? near;
}

/** The 3D arrow for a directed edge a→b: shaft endpoints clear of both
 *  spheres, the head's tip on the target sphere, and the unit direction
 *  (the cone's axis). Null for coincident endpoints. */
export function arrowGeometry3D(
	a: Position3D,
	b: Position3D,
	fromRadius: number,
	toRadius: number,
	headLength: number,
): { shaftFrom: Position3D; shaftTo: Position3D; tip: Position3D; dir: Position3D } | null {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const dz = b.z - a.z;
	const len = Math.hypot(dx, dy, dz);
	if (len < 1e-6) return null;
	const dir = { x: dx / len, y: dy / len, z: dz / len };
	const tip = { x: b.x - dir.x * toRadius, y: b.y - dir.y * toRadius, z: b.z - dir.z * toRadius };
	return {
		shaftFrom: { x: a.x + dir.x * fromRadius, y: a.y + dir.y * fromRadius, z: a.z + dir.z * fromRadius },
		shaftTo: { x: tip.x - dir.x * headLength, y: tip.y - dir.y * headLength, z: tip.z - dir.z * headLength },
		tip,
		dir,
	};
}

/** Cluster glow profile: the solid-core fraction of the glow radius
 *  (dilation is the solid reach, blur the soft falloff beyond it — the
 *  2D "dilate, then blur" order). Exported for tests. */
export function glowCore(dilation: number, blur: number): number {
	const reach = dilation + blur;
	return reach > 0 ? Math.min(Math.max(dilation / reach, 0), 0.999) : 0;
}

/** The glow kernel: (1 − r²)² on the unit disc — smooth, compact, 1 at
 *  the center (the shader computes the same). */
export function glowKernel(r: number): number {
	if (r >= 1) return 0;
	const t = 1 - r * r;
	return t * t;
}

/** Field → coverage thresholds for the composite smoothstep. An isolated
 *  node is SOLID out to the dilation share of its reach (hi = the kernel
 *  there) and fades to nothing near the reach's end (lo); merged
 *  neighbors cross hi sooner — the clouds. hi stays above lo so the
 *  smoothstep never degenerates (blur 0 → a crisp edge). */
export function glowThresholds(dilation: number, blur: number): { lo: number; hi: number } {
	const lo = 0.02;
	return { lo, hi: Math.max(glowKernel(glowCore(dilation, blur)), lo + 0.05) };
}

// ─── Text helpers ───────────────────────────────────────────────────────────

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
function graphemes(s: string): string[] {
	return Array.from(graphemeSegmenter.segment(s), (g) => g.segment);
}

/** Word-wrap (the 2D node-label discipline): never truncates; overlong
 *  words hard-break by grapheme. */
function wrapLabel(context: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
	const lines: string[] = [];
	for (const word of text.split(/\s+/).filter(Boolean)) {
		const last = lines.length > 0 ? lines[lines.length - 1]! : null;
		if (last !== null) {
			const joined = `${last} ${word}`;
			if (context.measureText(joined).width <= maxWidth) {
				lines[lines.length - 1] = joined;
				continue;
			}
		}
		let chunk = "";
		for (const char of graphemes(word)) {
			if (chunk && context.measureText(`${chunk}${char}`).width > maxWidth) {
				lines.push(chunk);
				chunk = char;
			} else {
				chunk += char;
			}
		}
		if (chunk) lines.push(chunk);
	}
	return lines;
}

function rgbaFromHex(hex: string, alpha: number): string {
	const r = Number.parseInt(hex.slice(1, 3), 16);
	const g = Number.parseInt(hex.slice(3, 5), 16);
	const b = Number.parseInt(hex.slice(5, 7), 16);
	return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// ─── Shaders (cluster glow clouds) ─────────────────────────────────────────

const GLOW_VERTEX = /* glsl */ `
attribute vec3 aOffset;
attribute vec3 aColor;
attribute float aScale;
varying vec2 vUv;
varying vec3 vColor;
void main() {
	vUv = position.xy;
	vColor = aColor;
	vec4 mv = modelViewMatrix * vec4(aOffset, 1.0);
	mv.xy += position.xy * aScale;
	gl_Position = projectionMatrix * mv;
}`;

const GLOW_FRAGMENT = /* glsl */ `
varying vec2 vUv;
varying vec3 vColor;
void main() {
	float r2 = dot(vUv, vUv);
	if (r2 >= 1.0) discard;
	float k = (1.0 - r2) * (1.0 - r2);
	gl_FragColor = vec4(vColor * k, k);
}`;

const COMPOSITE_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
	vUv = uv;
	gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const COMPOSITE_FRAGMENT = /* glsl */ `
uniform sampler2D tMap;
uniform float uAlpha;
uniform float uLo;
uniform float uHi;
varying vec2 vUv;
void main() {
	vec4 t = texture2D(tMap, vUv);
	float f = t.a;
	if (f <= 0.0) discard;
	vec3 color = t.rgb / f; // kernel-weighted mean hue
	float coverage = smoothstep(uLo, uHi, f);
	gl_FragColor = vec4(color * coverage, coverage) * uAlpha;
}`;

// ─── The renderer ───────────────────────────────────────────────────────────

interface Projected {
	id: string;
	x: number;
	y: number;
	r: number; // sphere silhouette radius, px
	depth: number; // camera distance, world units
	ppw: number; // px per world unit at the node's depth
}

export class GraphCanvas3DRenderer {
	private canvas: HTMLCanvasElement;
	/** The 3D layout engine (core/layout-3d.ts via loadLayout3D): injected
	 *  by the caller, which loads it alongside this module on demand. */
	private layout: Layout3DModule;
	private labelCanvas: HTMLCanvasElement;
	private labelCtx: CanvasRenderingContext2D;
	private callbacks: Renderer3DCallbacks;
	private renderer: WebGLRenderer;
	private scene = new Scene();
	private glowScene = new Scene();
	private compositeScene = new Scene();
	private camera: PerspectiveCamera;
	private orthoCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
	private controls: OrbitControls;
	private glowTarget: WebGLRenderTarget;

	// Scene objects (built lazily per data capacity).
	private sphereGeometry = new SphereGeometry(1, 24, 16);
	private nodeMaterial = new MeshLambertMaterial({ color: 0xffffff });
	private nodeMesh: InstancedMesh | null = null;
	private nodeIds: string[] = []; // instance index → node id
	private coneGeometry = new ConeGeometry(0.4, 1, 14).translate(0, -0.5, 0); // tip at the origin, +Y axis
	private headMaterial = new MeshBasicMaterial({ color: 0xffffff });
	private headMesh: InstancedMesh | null = null;
	private edgeMaterial = new LineMaterial({ color: 0xffffff, linewidth: 1, worldUnits: false });
	private edgeGeometry: LineSegmentsGeometry | null = null;
	private edgeLines: LineSegments2 | null = null;
	private edgeSegments = -1; // segment count the line geometry was built for
	private glowGeometry: InstancedBufferGeometry | null = null;
	private glowMaterial: ShaderMaterial;
	private glowMesh: Mesh | null = null;
	private compositeMaterial: ShaderMaterial;

	private hasFit = false;
	private fitDist = 1;
	private sphere: { center: Position3D; radius: number } | null = null;
	private viewW = 0;
	private viewH = 0;

	private data: CanvasData3D | null = null;
	private nodeById = new Map<string, CanvasNode3D>();
	private settings: GraphRenderSettings | null = null;
	private visible: ReadonlySet<string> | null = null;
	private regionTuning: RegionTuning = DEFAULT_REGION_TUNING;
	private physicsTuning: PhysicsTuning = DEFAULT_PHYSICS_TUNING;

	// Live physics (the 2D model, one axis up).
	private sim: Simulation3D | null = null;
	private simById = new Map<string, LayoutNode3D>();
	private simActive = false;
	private simMoved = false;
	private simCenter: Position3D = { x: 0, y: 0, z: 0 };
	private dragId: string | null = null;
	private dragOrigin: Pt | null = null;
	private dragPlane = new Plane();
	private commitTimer: ReturnType<typeof setTimeout> | null = null;

	// Loop.
	private frameId: number | null = null;
	private inTick = false;
	private lastTickAt = 0;
	private geoVersion = 0;
	private builtVersion = -1;
	private labelsVersion = 0;
	private labelsBuiltVersion = -1;

	// Hover (2D semantics: the glow node outlives hoverId for the fade-out).
	private hoverId: string | null = null;
	private hoverNode: CanvasNode3D | null = null;
	private hoverFade = 0;
	private hoverFrom = 0;
	private hoverTarget = 0;
	private hoverStart = 0;

	// Wheel glide: target camera distance + the world point it zooms about.
	private zoomTarget: { distance: number; anchor: Vector3 } | null = null;
	private downPos: Pt | null = null;

	// Label caches.
	private labelLines = new Map<string, string[]>();
	private regionMeta: { id: string; label: string | null; lines: string[] | null; center: Position3D; hue: number }[] = [];

	// Scratch objects (zero per-frame allocation in the hot paths).
	private tmpV = new Vector3();
	private tmpM = new Matrix4();
	private tmpQ = new Quaternion();
	private tmpS = new Vector3();
	private upAxis = new Vector3(0, 1, 0);
	private raycaster = new Raycaster();
	private ndc = new Vector2();

	private resizeObserver: ResizeObserver;

	constructor(
		canvas: HTMLCanvasElement,
		labelCanvas: HTMLCanvasElement,
		layout: Layout3DModule,
		callbacks: Renderer3DCallbacks,
		initialCamera?: Camera3D | null,
	) {
		// The app's theme hexes must reach the screen exactly as the 2D
		// canvas paints them: no sRGB↔linear conversion anywhere.
		ColorManagement.enabled = false;
		this.canvas = canvas;
		this.layout = layout;
		this.labelCanvas = labelCanvas;
		const labelCtx = labelCanvas.getContext("2d");
		if (!labelCtx) throw new Error("2d context unavailable");
		this.labelCtx = labelCtx;
		this.callbacks = callbacks;

		// Throws when WebGL is unavailable — the caller falls back to 2D.
		this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, premultipliedAlpha: true });
		this.renderer.outputColorSpace = LinearSRGBColorSpace;
		this.renderer.setClearColor(0x000000, 0);
		this.renderer.autoClear = false;

		this.camera = new PerspectiveCamera(FOV, 1, 0.5, 200000);
		// Headlight shading: soft ambient + a light riding on the camera,
		// so every sphere reads lit from the viewer's side.
		this.scene.add(new AmbientLight(0xffffff, 1.4));
		const headlight = new DirectionalLight(0xffffff, 1.8);
		headlight.position.set(0.4, 0.6, 1);
		this.camera.add(headlight);
		this.scene.add(this.camera);

		// Float: the density field sums past 1 where members crowd.
		this.glowTarget = new WebGLRenderTarget(1, 1, { type: HalfFloatType });
		this.glowMaterial = new ShaderMaterial({
			vertexShader: GLOW_VERTEX,
			fragmentShader: GLOW_FRAGMENT,
			transparent: true,
			depthTest: false,
			depthWrite: false,
			// Additive: the field accumulates; the composite thresholds it.
			blending: CustomBlending,
			blendEquation: AddEquation,
			blendEquationAlpha: AddEquation,
			blendSrc: OneFactor,
			blendDst: OneFactor,
			blendSrcAlpha: OneFactor,
			blendDstAlpha: OneFactor,
		});
		this.compositeMaterial = new ShaderMaterial({
			vertexShader: COMPOSITE_VERTEX,
			fragmentShader: COMPOSITE_FRAGMENT,
			uniforms: {
				tMap: { value: this.glowTarget.texture },
				uAlpha: { value: DEFAULT_REGION_TUNING.edgeAlpha },
				uLo: { value: 0.02 },
				uHi: { value: 0.8 },
			},
			transparent: true,
			depthTest: false,
			depthWrite: false,
			// Premultiplied "over".
			blending: CustomBlending,
			blendEquation: AddEquation,
			blendSrc: OneFactor,
			blendDst: OneMinusSrcAlphaFactor,
		});
		const composite = new Mesh(new PlaneGeometry(2, 2), this.compositeMaterial);
		composite.frustumCulled = false;
		this.compositeScene.add(composite);

		// Our pointer handlers run in the CAPTURE phase so a node press can
		// stop the event before OrbitControls starts an orbit.
		canvas.addEventListener("pointerdown", this.onPointerDown, { capture: true });
		canvas.addEventListener("pointermove", this.onPointerMove);
		canvas.addEventListener("pointerup", this.onPointerUp);
		canvas.addEventListener("pointerleave", this.onPointerLeave);
		canvas.addEventListener("contextmenu", this.onContextMenu);
		canvas.addEventListener("wheel", this.onWheel, { passive: false });

		this.controls = new OrbitControls(this.camera, canvas);
		this.controls.enableDamping = true;
		this.controls.dampingFactor = 0.12;
		this.controls.enableZoom = false; // the wheel glide is ours
		this.controls.screenSpacePanning = true;
		// Right button belongs to the context menu; Shift/Ctrl/Meta+left
		// pans (OrbitControls' built-in modifier rule for ROTATE).
		this.controls.mouseButtons = { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.PAN, RIGHT: null };
		this.controls.addEventListener("change", this.onControlsChange);

		if (initialCamera && isCamera3D(initialCamera)) {
			this.hasFit = true;
			this.camera.position.set(initialCamera.position.x, initialCamera.position.y, initialCamera.position.z);
			this.controls.target.set(initialCamera.target.x, initialCamera.target.y, initialCamera.target.z);
			this.controls.update();
		}

		this.resizeObserver = new ResizeObserver(() => {
			this.syncSize();
			if (!this.hasFit) this.fit();
			else this.refreshFitDistance();
			// Synchronous: a resize clears the backing stores (the 2D
			// renderer's resize-blanking lesson).
			this.draw();
		});
		this.resizeObserver.observe(canvas);
		this.syncSize();
	}

	// ── Public API (the 2D renderer's, with 3D payloads) ──

	setData(data: CanvasData3D): void {
		this.data = data;
		this.nodeById = new Map(data.nodes.map((n) => [n.id, n]));
		this.sphere = boundingSphere(data.nodes);
		this.nodeMaterial.color.set(data.colors.node);
		this.headMaterial.color.set(data.colors.edge);
		this.edgeMaterial.color.set(data.colors.edge);
		this.ensureCapacity(data);
		if (!this.hasFit && data.nodes.length > 0) this.fit();
		else this.refreshFitDistance();
		if (this.commitTimer) {
			clearTimeout(this.commitTimer);
			this.commitTimer = null;
		}
		this.simActive = false;
		this.dragId = null;
		this.simMoved = false;
		this.simCenter = this.sphere?.center ?? { x: 0, y: 0, z: 0 };
		this.buildSim();
		this.geoVersion++;
		this.labelsVersion++;
		this.markDirty();
	}

	setSettings(settings: GraphRenderSettings): void {
		this.settings = settings;
		this.geoVersion++;
		this.labelsVersion++;
		this.markDirty();
	}

	setRegionTuning(input: Partial<RegionTuning>): void {
		this.regionTuning = sanitizeRegionTuning(input);
		this.geoVersion++;
		this.markDirty();
	}

	setPhysicsTuning(input: Partial<PhysicsTuning>, reheat = true): void {
		this.physicsTuning = sanitizePhysicsTuning(input);
		this.buildSim();
		// Reheat (the 2D rule): a user tuning change visibly re-forms the
		// graph; the initial feed (saved tuning on load) leaves it still.
		if (this.sim && reheat) {
			this.sim.alpha(1);
			this.simActive = true;
		}
		this.markDirty();
	}

	/** Label-only channel (the 2D rename-shuffle fix): patch cluster
	 *  label text without touching nodes, the sim or a pending commit. */
	setClusterLabels(labels: ReadonlyMap<string, string | null>): void {
		const data = this.data;
		if (!data) return;
		const settings = this.settings;
		const ctx = this.labelCtx;
		const prevFont = ctx.font;
		if (settings) ctx.font = `${LABEL_WEIGHT} ${settings.clusterLabelSize}px ${data.fontFamily}`;
		const changed = applyClusterLabels(
			data.clusters,
			settings ? this.regionMeta : [],
			labels,
			REGION_LABEL_MAX_WIDTH,
			REGION_LABEL_MAX_LINES,
			settings ? (s) => ctx.measureText(s).width : () => 0,
		);
		ctx.font = prevFont;
		if (changed) this.markDirty();
	}

	setVisible(visible: ReadonlySet<string> | null): void {
		this.visible = visible;
		this.geoVersion++;
		this.labelsVersion++;
		this.markDirty();
	}

	/** Frame the whole graph from the front (first open only, ever —
	 *  afterwards the caller-persisted camera wins, as in 2D). */
	fit(): void {
		if (!this.sphere || this.viewW < 10 || this.viewH < 10) return;
		this.refreshFitDistance();
		const c = this.sphere.center;
		this.controls.target.set(c.x, c.y, c.z);
		this.camera.position.set(c.x, c.y, c.z + this.fitDist);
		this.hasFit = true;
		this.controls.update();
		this.markDirty();
	}

	destroy(): void {
		if (this.frameId !== null) cancelAnimationFrame(this.frameId);
		if (this.commitTimer) clearTimeout(this.commitTimer);
		this.sim = null;
		this.resizeObserver.disconnect();
		this.controls.removeEventListener("change", this.onControlsChange);
		this.controls.dispose();
		this.canvas.removeEventListener("pointerdown", this.onPointerDown, { capture: true });
		this.canvas.removeEventListener("pointermove", this.onPointerMove);
		this.canvas.removeEventListener("pointerup", this.onPointerUp);
		this.canvas.removeEventListener("pointerleave", this.onPointerLeave);
		this.canvas.removeEventListener("contextmenu", this.onContextMenu);
		this.canvas.removeEventListener("wheel", this.onWheel);
		this.canvas.style.cursor = "";
		this.nodeMesh?.dispose();
		this.headMesh?.dispose();
		this.edgeGeometry?.dispose();
		this.glowGeometry?.dispose();
		this.sphereGeometry.dispose();
		this.coneGeometry.dispose();
		this.nodeMaterial.dispose();
		this.headMaterial.dispose();
		this.edgeMaterial.dispose();
		this.glowMaterial.dispose();
		this.compositeMaterial.dispose();
		this.glowTarget.dispose();
		this.renderer.dispose();
		// Free the GL context now: toggling 2D/3D repeatedly must never
		// run into the browser's live-context cap.
		this.renderer.forceContextLoss();
	}

	// ── Event handlers (state mutation only) ──

	private onControlsChange = () => {
		this.markDirty();
		this.callbacks.onCameraMove(this.cameraState());
	};

	private onWheel = (e: WheelEvent) => {
		e.preventDefault();
		if (!this.data) return;
		const delta = -e.deltaY * (e.deltaMode === 1 ? 0.05 : e.deltaMode ? 1 : 0.002);
		const current = this.zoomTarget?.distance ?? this.camera.position.distanceTo(this.controls.target);
		const distance = Math.min(Math.max(current / Math.exp(delta), this.minDistance()), this.fitDist * 20);
		// The anchor: where the cursor ray meets the plane through the orbit
		// target facing the camera — the world point that stays put.
		const pos = this.eventPos(e);
		this.setNdc(pos);
		this.raycaster.setFromCamera(this.ndc, this.camera);
		const normal = this.camera.getWorldDirection(new Vector3());
		const plane = new Plane().setFromNormalAndCoplanarPoint(normal, this.controls.target);
		const anchor = new Vector3();
		if (!this.raycaster.ray.intersectPlane(plane, anchor)) anchor.copy(this.controls.target);
		this.zoomTarget = { distance, anchor };
		this.lastTickAt = performance.now();
		this.markDirty();
	};

	private onPointerDown = (e: PointerEvent) => {
		if (e.button !== 0) return;
		const pos = this.eventPos(e);
		const hit = this.pickAt(pos.x, pos.y);
		if (hit && this.sim) {
			// Node press: the orbit never starts (capture phase + stop).
			e.preventDefault();
			e.stopImmediatePropagation();
			try {
				this.canvas.setPointerCapture(e.pointerId);
			} catch {
				/* best-effort */
			}
			this.controls.enabled = false;
			this.dragId = hit.id;
			this.dragOrigin = pos;
			const n = this.simById.get(hit.id);
			if (n) {
				n.fx = n.x;
				n.fy = n.y;
				n.fz = n.z;
				this.dragPlane.setFromNormalAndCoplanarPoint(
					this.camera.getWorldDirection(this.tmpV),
					new Vector3(n.x ?? 0, n.y ?? 0, n.z ?? 0),
				);
			}
			this.canvas.style.cursor = "grabbing";
			this.markDirty();
			return;
		}
		this.downPos = pos;
		this.zoomTarget = null; // an orbit/pan takes over
	};

	private onPointerMove = (e: PointerEvent) => {
		const pos = this.eventPos(e);
		if (this.dragId) {
			const n = this.simById.get(this.dragId);
			if (!n) return;
			const moved =
				this.dragOrigin !== null && Math.hypot(pos.x - this.dragOrigin.x, pos.y - this.dragOrigin.y) > CLICK_SLOP;
			if (moved && !this.simActive) {
				if (this.commitTimer) {
					clearTimeout(this.commitTimer);
					this.commitTimer = null;
				}
				this.sim?.alphaTarget(DRAG_ALPHA_TARGET);
				this.simActive = true;
				this.markDirty();
			}
			if (moved || this.simActive) {
				this.setNdc(pos);
				this.raycaster.setFromCamera(this.ndc, this.camera);
				const hitPoint = this.raycaster.ray.intersectPlane(this.dragPlane, this.tmpV);
				if (hitPoint) {
					n.fx = hitPoint.x;
					n.fy = hitPoint.y;
					n.fz = hitPoint.z;
				}
			}
			return;
		}
		if (e.buttons !== 0) return; // orbiting/panning: no hover churn
		const hit = this.pickAt(pos.x, pos.y);
		if ((hit?.id ?? null) !== this.hoverId) this.setHover(hit?.id ?? null);
		this.canvas.style.cursor = hit ? "pointer" : "";
	};

	private onPointerUp = (e: PointerEvent) => {
		if (e.button !== 0) return;
		if (this.dragId) {
			const id = this.dragId;
			this.dragId = null;
			this.dragOrigin = null;
			this.controls.enabled = true;
			try {
				this.canvas.releasePointerCapture(e.pointerId);
			} catch {
				/* already released */
			}
			this.canvas.style.cursor = "";
			const n = this.simById.get(id);
			if (n) {
				n.fx = null;
				n.fy = null;
				n.fz = null;
			}
			if (this.simActive) {
				this.sim?.alphaTarget(0);
				this.markDirty();
			} else {
				this.callbacks.onSelect(id, this.eventPos(e));
			}
			return;
		}
		if (!this.downPos) return;
		const pos = this.eventPos(e);
		const moved = Math.hypot(pos.x - this.downPos.x, pos.y - this.downPos.y);
		this.downPos = null;
		if (moved > CLICK_SLOP) return; // an orbit/pan, not a click
		const hit = this.pickAt(pos.x, pos.y);
		if (hit) this.callbacks.onSelect(hit.id, pos);
		else this.callbacks.onStageClick();
	};

	private onContextMenu = (e: MouseEvent) => {
		e.preventDefault();
		const pos = this.eventPos(e);
		const hit = this.pickAt(pos.x, pos.y);
		this.callbacks.onContext(hit?.id ?? null, pos);
	};

	private onPointerLeave = () => {
		if (this.dragId) return;
		this.downPos = null;
		this.setHover(null);
	};

	// ── Internals ──

	private eventPos(e: { clientX: number; clientY: number }): Pt {
		const rect = this.canvas.getBoundingClientRect();
		return { x: e.clientX - rect.left, y: e.clientY - rect.top };
	}

	private setNdc(pos: Pt): void {
		this.ndc.set((pos.x / Math.max(this.viewW, 1)) * 2 - 1, -(pos.y / Math.max(this.viewH, 1)) * 2 + 1);
	}

	private cameraState(): Camera3D {
		const p = this.camera.position;
		const t = this.controls.target;
		return { position: { x: p.x, y: p.y, z: p.z }, target: { x: t.x, y: t.y, z: t.z } };
	}

	private minDistance(): number {
		return Math.max((this.settings?.nodeSize ?? 2) * 3, 1);
	}

	private refreshFitDistance(): void {
		if (!this.sphere || this.viewW < 10 || this.viewH < 10) return;
		const r = this.sphere.radius + (this.settings?.nodeSize ?? 2);
		this.fitDist = fitDistance(r, FOV, this.viewW / this.viewH);
	}

	/** Every visible, pickable (non-imp) node projected to screen. */
	private project(): Projected[] {
		const out: Projected[] = [];
		const data = this.data;
		const settings = this.settings;
		if (!data || !settings) return out;
		const camPos = this.camera.position;
		const tanHalf = Math.tan((FOV * Math.PI) / 360);
		for (const n of data.nodes) {
			if (isImpNodeId(n.id)) continue;
			if (this.visible && !this.visible.has(n.id)) continue;
			const v = this.tmpV.set(n.x, n.y, n.z).project(this.camera);
			if (v.z < -1 || v.z > 1) continue; // behind the camera / clipped
			const depth = Math.hypot(n.x - camPos.x, n.y - camPos.y, n.z - camPos.z);
			const ppw = this.viewH / (2 * Math.max(depth, 1e-6) * tanHalf);
			out.push({
				id: n.id,
				x: ((v.x + 1) / 2) * this.viewW,
				y: ((1 - v.y) / 2) * this.viewH,
				r: settings.nodeSize * ppw,
				depth,
				ppw,
			});
		}
		return out;
	}

	private pickAt(px: number, py: number): CanvasNode3D | null {
		const hit = pickProjected(this.project(), px, py, PICKING_PAD);
		return hit ? this.nodeById.get(hit.id) ?? null : null;
	}

	private setHover(nodeId: string | null): void {
		if (nodeId === this.hoverId && this.hoverTarget === (nodeId ? 1 : 0)) return;
		this.hoverId = nodeId;
		if (nodeId) this.hoverNode = this.nodeById.get(nodeId) ?? null;
		this.hoverFrom = this.hoverFade;
		this.hoverTarget = nodeId ? 1 : 0;
		this.hoverStart = performance.now();
		this.markDirty();
	}

	private markDirty(): void {
		if (this.frameId === null && !this.inTick) {
			this.frameId = requestAnimationFrame(() => {
				this.frameId = null;
				this.tick();
			});
		}
	}

	private tick(): void {
		this.inTick = true;
		let animating = false;
		try {
			const now = performance.now();
			const dt = Math.min(Math.max(now - this.lastTickAt, 8), 100);
			this.lastTickAt = now;
			const hoverAnim = this.advanceHover();
			const zoomAnim = this.advanceZoom(dt);
			const controlsAnim = this.controls.update(); // damping glide
			const simAnim = this.advanceSim();
			this.draw();
			animating = hoverAnim || zoomAnim || controlsAnim || simAnim;
		} finally {
			this.inTick = false;
		}
		if (animating) {
			this.frameId = requestAnimationFrame(() => {
				this.frameId = null;
				this.tick();
			});
		}
	}

	private advanceHover(): boolean {
		if (this.hoverFade === this.hoverTarget) return false;
		const t = Math.min((performance.now() - this.hoverStart) / HOVER_FADE_MS, 1);
		this.hoverFade = this.hoverFrom + (this.hoverTarget - this.hoverFrom) * t;
		if (this.hoverTarget === 0 && this.hoverFade === 0) this.hoverNode = null;
		return t < 1;
	}

	/** Wheel glide: ease the camera distance toward the target, scaling
	 *  camera AND orbit target about the cursor anchor (zoom-to-point). */
	private advanceZoom(dt: number): boolean {
		const z = this.zoomTarget;
		if (!z) return false;
		const target = this.controls.target;
		const current = this.camera.position.distanceTo(target);
		const blend = 1 - Math.exp(-dt / ZOOM_EASE_MS);
		let next = current + (z.distance - current) * blend;
		let done = false;
		if (Math.abs(z.distance - next) / z.distance < 0.002) {
			next = z.distance;
			done = true;
		}
		const s = next / Math.max(current, 1e-9);
		this.camera.position.sub(z.anchor).multiplyScalar(s).add(z.anchor);
		target.sub(z.anchor).multiplyScalar(s).add(z.anchor);
		if (done) this.zoomTarget = null;
		this.controls.update(); // emits "change" → persistence + card dismiss
		return !done;
	}

	private advanceSim(): boolean {
		if (!this.sim || !this.simActive) return false;
		this.sim.tick();
		for (const n of this.sim.nodes()) {
			if (n.vx || n.vy || n.vz) {
				this.simMoved = true;
				break;
			}
		}
		this.geoVersion++;
		if (!this.dragId && this.sim.alpha() < SIM_SETTLE_ALPHA) {
			this.simActive = false;
			this.scheduleCommit();
			return false;
		}
		return true;
	}

	private scheduleCommit(): void {
		if (this.commitTimer) clearTimeout(this.commitTimer);
		this.commitTimer = setTimeout(() => {
			this.commitTimer = null;
			if (!this.data || !this.simMoved) return;
			this.simMoved = false;
			const positions: Record<string, Position3D> = {};
			for (const n of this.data.nodes) positions[n.id] = { x: n.x, y: n.y, z: n.z };
			this.callbacks.onCommit(positions);
		}, COMMIT_DEBOUNCE_MS);
	}

	private buildSim(): void {
		const data = this.data;
		if (!data || data.nodes.length === 0) {
			this.sim = null;
			this.simById = new Map();
			return;
		}
		const t = this.physicsTuning;
		// The data nodes ARE the sim nodes (zero copying, the 2D design):
		// the sim mutates x/y/z in place and the draw reads them.
		const nodes = data.nodes as unknown as LayoutNode3D[];
		this.sim = this.layout.createGraphSimulation3D(nodes, data.edges, {
			logicalEdges: data.logicalEdges,
			impLinks: data.impLinks,
			gravity: { ...this.simCenter, strength: t.gravity },
			alphaDecay: LIVE_ALPHA_DECAY,
			velocityDecay: t.velocityDecay,
			chargeStrength: t.chargeStrength,
			linkStrength: t.linkStrength,
			linkDistance: t.linkDistance,
			clusterPull: data.clusters.length > 0 ? { clusters: data.clusters, strength: t.clusterPull } : undefined,
			depthAnchor:
				t.depthMode === "off"
					? undefined
					: {
							mode: t.depthMode,
							strength: t.depthStrength,
							spacing: t.depthSpacing,
							baseRadius: t.depthBaseRadius,
							center: this.simCenter,
						},
		});
		this.simById = new Map(nodes.map((n) => [n.id, n]));
		// Start at the settle floor (the 2D hygiene fix): the first drag
		// warms up gently instead of re-annealing at full strength.
		this.sim.alpha(SIM_SETTLE_ALPHA);
	}

	private syncSize(): void {
		const w = this.canvas.clientWidth;
		const h = this.canvas.clientHeight;
		const dpr = window.devicePixelRatio || 1;
		this.viewW = w;
		this.viewH = h;
		this.renderer.setPixelRatio(dpr);
		this.renderer.setSize(Math.max(w, 1), Math.max(h, 1), false);
		this.camera.aspect = w > 0 && h > 0 ? w / h : 1;
		this.camera.updateProjectionMatrix();
		this.edgeMaterial.resolution.set(Math.max(w, 1), Math.max(h, 1));
		// Clouds are soft by design: a half-resolution target is plenty.
		this.glowTarget.setSize(Math.max(1, Math.round((w * dpr) / 2)), Math.max(1, Math.round((h * dpr) / 2)));
		const bw = Math.max(1, Math.round(w * dpr));
		const bh = Math.max(1, Math.round(h * dpr));
		if (this.labelCanvas.width !== bw || this.labelCanvas.height !== bh) {
			this.labelCanvas.width = bw;
			this.labelCanvas.height = bh;
		}
	}

	/** (Re)allocate instanced meshes for the data's node/edge counts. */
	private ensureCapacity(data: CanvasData3D): void {
		const nodeCap = Math.max(data.nodes.length, 1);
		if (!this.nodeMesh || this.nodeMesh.instanceMatrix.count < nodeCap) {
			if (this.nodeMesh) {
				this.scene.remove(this.nodeMesh);
				this.nodeMesh.dispose();
			}
			this.nodeMesh = new InstancedMesh(this.sphereGeometry, this.nodeMaterial, nodeCap);
			this.nodeMesh.instanceMatrix.setUsage(DynamicDrawUsage);
			this.nodeMesh.frustumCulled = false;
			this.scene.add(this.nodeMesh);
		}
		const edgeCap = Math.max(data.edges.length, 1);
		if (!this.headMesh || this.headMesh.instanceMatrix.count < edgeCap) {
			if (this.headMesh) {
				this.scene.remove(this.headMesh);
				this.headMesh.dispose();
			}
			this.headMesh = new InstancedMesh(this.coneGeometry, this.headMaterial, edgeCap);
			this.headMesh.instanceMatrix.setUsage(DynamicDrawUsage);
			this.headMesh.frustumCulled = false;
			this.scene.add(this.headMesh);
		}
		const glowCap = nodeCap;
		const glowAttr = this.glowGeometry?.getAttribute("aOffset") as InstancedBufferAttribute | undefined;
		if (!this.glowGeometry || !glowAttr || glowAttr.count < glowCap) {
			if (this.glowMesh) this.glowScene.remove(this.glowMesh);
			this.glowGeometry?.dispose();
			const g = new InstancedBufferGeometry();
			g.setAttribute(
				"position",
				new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3),
			);
			g.setIndex([0, 1, 2, 0, 2, 3]);
			g.setAttribute("aOffset", new InstancedBufferAttribute(new Float32Array(glowCap * 3), 3).setUsage(DynamicDrawUsage));
			g.setAttribute("aColor", new InstancedBufferAttribute(new Float32Array(glowCap * 3), 3).setUsage(DynamicDrawUsage));
			g.setAttribute("aScale", new InstancedBufferAttribute(new Float32Array(glowCap), 1).setUsage(DynamicDrawUsage));
			g.instanceCount = 0;
			this.glowGeometry = g;
			this.glowMesh = new Mesh(g, this.glowMaterial);
			this.glowMesh.frustumCulled = false;
			this.glowScene.add(this.glowMesh);
		}
	}

	/** Write every positional buffer from the current node positions.
	 *  Runs only when geoVersion moved (data, settings, visibility, or a
	 *  live-sim tick) — never per camera move. */
	private buildGeometry(): void {
		this.builtVersion = this.geoVersion;
		const data = this.data;
		const settings = this.settings;
		if (!data || !settings || !this.nodeMesh || !this.headMesh || !this.glowGeometry) return;
		const visible = this.visible;
		const isVisible = (id: string) => !visible || visible.has(id);
		const nodeR = settings.nodeSize;

		// Spheres.
		let ni = 0;
		this.nodeIds.length = 0;
		this.tmpQ.identity();
		this.tmpS.set(nodeR, nodeR, nodeR);
		for (const n of data.nodes) {
			if (!isVisible(n.id) || isImpNodeId(n.id)) continue;
			this.tmpM.compose(this.tmpV.set(n.x, n.y, n.z), this.tmpQ, this.tmpS);
			this.nodeMesh.setMatrixAt(ni++, this.tmpM);
			this.nodeIds.push(n.id);
		}
		this.nodeMesh.count = ni;
		this.nodeMesh.instanceMatrix.needsUpdate = true;

		// Edges + cone heads (the 2D argument geometry: lines INTO an
		// implication node are headless and meet at its center; the line
		// OUT of it carries the head onto the conclusion's sphere).
		const arrowLen = settings.arrowLength;
		const segs: number[] = [];
		let hi = 0;
		this.tmpS.set(arrowLen, arrowLen, arrowLen);
		const dir = new Vector3();
		for (const e of data.edges) {
			if (!isVisible(e.from) || !isVisible(e.to)) continue;
			const a = this.nodeById.get(e.from);
			const b = this.nodeById.get(e.to);
			if (!a || !b) continue;
			const intoImp = isImpNodeId(e.to);
			const outOfImp = isImpNodeId(e.from);
			const g = arrowGeometry3D(a, b, outOfImp ? 0 : nodeR, intoImp ? 0 : nodeR, intoImp ? 0 : arrowLen);
			if (!g) continue;
			segs.push(g.shaftFrom.x, g.shaftFrom.y, g.shaftFrom.z, g.shaftTo.x, g.shaftTo.y, g.shaftTo.z);
			if (!intoImp) {
				this.tmpQ.setFromUnitVectors(this.upAxis, dir.set(g.dir.x, g.dir.y, g.dir.z));
				this.tmpM.compose(this.tmpV.set(g.tip.x, g.tip.y, g.tip.z), this.tmpQ, this.tmpS);
				this.headMesh.setMatrixAt(hi++, this.tmpM);
			}
		}
		this.headMesh.count = hi;
		this.headMesh.instanceMatrix.needsUpdate = true;
		this.writeEdgeSegments(segs);
		const showEdges = settings.edgeWidth > 0;
		this.edgeMaterial.linewidth = Math.max(settings.edgeWidth, 0.5);
		this.headMesh.visible = showEdges;
		if (this.edgeLines) this.edgeLines.visible = showEdges && segs.length > 0;

		// Cluster glow clouds + label centroids.
		this.buildRegions(isVisible);
	}

	/** Update the fat-line buffer in place when the segment count is
	 *  unchanged (every live-sim tick); rebuild it when it changed (data or
	 *  visibility) — replacing attributes per tick would leak GL buffers. */
	private writeEdgeSegments(segs: number[]): void {
		const count = segs.length / 6;
		if (count === 0) {
			if (this.edgeLines) this.edgeLines.visible = false;
			return;
		}
		if (this.edgeGeometry && this.edgeSegments === count) {
			const attr = this.edgeGeometry.getAttribute("instanceStart") as InterleavedBufferAttribute;
			const array = attr.data.array as Float32Array;
			array.set(segs);
			attr.data.needsUpdate = true;
			return;
		}
		if (this.edgeLines) this.scene.remove(this.edgeLines);
		this.edgeGeometry?.dispose();
		this.edgeGeometry = new LineSegmentsGeometry();
		this.edgeGeometry.setPositions(segs);
		this.edgeSegments = count;
		this.edgeLines = new LineSegments2(this.edgeGeometry, this.edgeMaterial);
		this.edgeLines.frustumCulled = false;
		this.scene.add(this.edgeLines);
	}

	private buildRegions(isVisible: (id: string) => boolean): void {
		const data = this.data!;
		const geom = this.glowGeometry!;
		const tuning = this.regionTuning;
		const offsets = geom.getAttribute("aOffset") as InstancedBufferAttribute;
		const colors = geom.getAttribute("aColor") as InstancedBufferAttribute;
		const scales = geom.getAttribute("aScale") as InstancedBufferAttribute;
		const reach = tuning.dilation + tuning.blur;
		const color = new Color();
		const nextMeta: typeof this.regionMeta = [];
		let gi = 0;
		for (const cluster of data.clusters) {
			const hue = clusterHue(cluster.id);
			color.setHSL(hue / 360, 0.65, data.colors.clusterLightness.ring / 100);
			let members = 0;
			let sx = 0;
			let sy = 0;
			let sz = 0;
			for (const id of cluster.members) {
				if (!isVisible(id)) continue;
				const n = this.nodeById.get(id);
				if (!n) continue;
				members++;
				sx += n.x;
				sy += n.y;
				sz += n.z;
				if (tuning.enabled && reach > 0 && gi < offsets.count) {
					offsets.setXYZ(gi, n.x, n.y, n.z);
					colors.setXYZ(gi, color.r, color.g, color.b);
					scales.setX(gi, reach);
					gi++;
				}
			}
			if (members > 0) {
				const prev = this.regionMeta.find((m) => m.id === cluster.id);
				nextMeta.push({
					id: cluster.id,
					label: cluster.label || null,
					lines: prev && prev.label === (cluster.label || null) ? prev.lines : null,
					center: { x: sx / members, y: sy / members, z: sz / members },
					hue,
				});
			}
		}
		this.regionMeta = nextMeta;
		geom.instanceCount = gi;
		offsets.needsUpdate = true;
		colors.needsUpdate = true;
		scales.needsUpdate = true;
		const { lo, hi } = glowThresholds(tuning.dilation, tuning.blur);
		(this.compositeMaterial.uniforms.uLo as { value: number }).value = lo;
		(this.compositeMaterial.uniforms.uHi as { value: number }).value = hi;
		(this.compositeMaterial.uniforms.uAlpha as { value: number }).value = tuning.edgeAlpha;
	}

	/** Wrap node + cluster labels — only when data, settings or
	 *  visibility changed (never per sim tick: text does not move). */
	private buildLabels(): void {
		this.labelsBuiltVersion = this.labelsVersion;
		const data = this.data;
		const settings = this.settings;
		if (!data || !settings) return;
		const ctx = this.labelCtx;
		const prevFont = ctx.font;
		ctx.font = `${LABEL_WEIGHT} ${settings.labelSize}px ${data.fontFamily}`;
		const maxW = LABEL_MAX_WIDTH * (settings.labelSize / LABEL_SIZE);
		this.labelLines = new Map();
		for (const n of data.nodes) {
			if (isImpNodeId(n.id)) continue;
			if (this.visible && !this.visible.has(n.id)) continue;
			this.labelLines.set(n.id, wrapLabel(ctx, n.label, maxW));
		}
		ctx.font = `${LABEL_WEIGHT} ${settings.clusterLabelSize}px ${data.fontFamily}`;
		for (const rm of this.regionMeta) {
			rm.lines = rm.label
				? wrapRegionLabel(rm.label, REGION_LABEL_MAX_WIDTH, REGION_LABEL_MAX_LINES, (s) => ctx.measureText(s).width)
				: null;
		}
		ctx.font = prevFont;
	}

	private draw(): void {
		const data = this.data;
		const settings = this.settings;
		if (!data || !settings) return;
		if (this.builtVersion !== this.geoVersion) this.buildGeometry();
		if (this.labelsBuiltVersion !== this.labelsVersion || this.regionMeta.some((m) => m.label && !m.lines)) {
			this.buildLabels();
		}

		const r = this.renderer;
		this.camera.updateMatrixWorld();
		// 1. Cluster clouds → offscreen (MAX blend) → composited under all.
		r.setRenderTarget(null);
		r.clear(true, true, true);
		const clouds = this.regionTuning.enabled && (this.glowGeometry?.instanceCount ?? 0) > 0;
		if (clouds) {
			r.setRenderTarget(this.glowTarget);
			r.setClearColor(0x000000, 0);
			r.clear(true, false, false);
			r.render(this.glowScene, this.camera);
			r.setRenderTarget(null);
			r.render(this.compositeScene, this.orthoCamera);
		}
		// 2. Edges, heads, spheres (depth-tested among themselves).
		r.clearDepth();
		r.render(this.scene, this.camera);

		// 3. The overlay: labels, hover, cluster labels.
		this.drawOverlay(data, settings);
	}

	private drawOverlay(data: CanvasData3D, settings: GraphRenderSettings): void {
		const ctx = this.labelCtx;
		const dpr = window.devicePixelRatio || 1;
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, this.viewW, this.viewH);
		const projected = this.project();
		const byId = new Map(projected.map((p) => [p.id, p]));
		const worldFont = `${LABEL_WEIGHT} ${settings.labelSize}px ${data.fontFamily}`;
		const nodeR = settings.nodeSize;

		// Node labels, far first so nearer text lands on top. Each fades
		// by its own distance (the 2D gate, per node).
		projected.sort((a, b) => b.depth - a.depth);
		ctx.font = worldFont;
		ctx.textAlign = "center";
		ctx.textBaseline = "top";
		ctx.fillStyle = data.colors.label;
		for (const p of projected) {
			if (p.id === this.hoverId && this.hoverFade > 0.98) continue; // the hover pass draws it
			const alpha = labelAlpha(p.depth / this.fitDist, settings.labelZoom);
			if (alpha <= 0.01 || settings.labelSize * p.ppw < LABEL_MIN_PX) continue;
			const lines = this.labelLines.get(p.id);
			if (!lines) continue;
			ctx.globalAlpha = alpha;
			this.drawNameLines(ctx, p, lines, settings, nodeR);
		}
		ctx.globalAlpha = 1;

		// Hover: halo ring in the node color + the brightened name.
		const hn = this.hoverNode;
		if (hn && this.hoverFade > 0.02) {
			const p = byId.get(hn.id);
			if (p) {
				const inner = p.r;
				const outer = p.r * GLOW_SCALE;
				const glow = ctx.createRadialGradient(p.x, p.y, inner, p.x, p.y, outer);
				glow.addColorStop(0, rgbaFromHex(data.colors.node, GLOW_ALPHA * this.hoverFade));
				glow.addColorStop(1, rgbaFromHex(data.colors.node, 0));
				ctx.fillStyle = glow;
				ctx.beginPath();
				ctx.arc(p.x, p.y, outer, 0, Math.PI * 2);
				ctx.arc(p.x, p.y, inner, 0, Math.PI * 2, true);
				ctx.fill("evenodd");
				const lines = this.labelLines.get(p.id);
				if (lines) {
					ctx.globalAlpha = this.hoverFade;
					ctx.fillStyle = data.colors.hoverText;
					ctx.font = worldFont;
					this.drawNameLines(ctx, p, lines, settings, nodeR);
					ctx.globalAlpha = 1;
				}
			}
		}

		// Cluster labels — topmost, screen-fixed, fading IN with distance
		// (the inverse of the node gate, per cluster centroid).
		if (settings.clusterLabels) {
			ctx.font = `${LABEL_WEIGHT} ${settings.clusterLabelSize}px ${data.fontFamily}`;
			ctx.textAlign = "center";
			ctx.textBaseline = "middle";
			const lineH = settings.clusterLabelSize * REGION_LABEL_LINE_HEIGHT;
			const camPos = this.camera.position;
			for (const rm of this.regionMeta) {
				if (!rm.lines) continue;
				const c = rm.center;
				const v = this.tmpV.set(c.x, c.y, c.z).project(this.camera);
				if (v.z < -1 || v.z > 1) continue;
				const depth = Math.hypot(c.x - camPos.x, c.y - camPos.y, c.z - camPos.z);
				const alpha = 1 - labelAlpha(depth / this.fitDist, settings.labelZoom);
				if (alpha <= 0.01) continue;
				const sx = ((v.x + 1) / 2) * this.viewW;
				const sy = ((1 - v.y) / 2) * this.viewH;
				ctx.globalAlpha = alpha;
				ctx.fillStyle = `hsla(${rm.hue}, 55%, ${data.colors.clusterLightness.label}%, 0.85)`;
				const first = (-(rm.lines.length - 1) / 2) * lineH;
				for (let i = 0; i < rm.lines.length; i++) ctx.fillText(rm.lines[i]!, sx, sy + first + i * lineH);
			}
			ctx.globalAlpha = 1;
		}
	}

	/** World-sized name lines centered under the sphere: drawn in world
	 *  units under a per-node scale (px per world unit at its depth), so
	 *  the wrap measured once at the world font stays exact. */
	private drawNameLines(
		ctx: CanvasRenderingContext2D,
		p: Projected,
		lines: string[],
		settings: GraphRenderSettings,
		nodeR: number,
	): void {
		ctx.save();
		ctx.translate(p.x, p.y);
		ctx.scale(p.ppw, p.ppw);
		const firstTop = nodeR + LABEL_GAP;
		for (let i = 0; i < lines.length; i++) {
			ctx.fillText(lines[i]!, 0, firstTop + i * settings.labelSize * LABEL_LINE_HEIGHT);
		}
		ctx.restore();
	}
}

/** Shape check for a persisted camera (corrupt storage → fit instead). */
export function isCamera3D(value: unknown): value is Camera3D {
	const finite = (v: unknown) => typeof v === "number" && Number.isFinite(v);
	const point = (v: unknown) =>
		typeof v === "object" && v !== null &&
		finite((v as Position3D).x) && finite((v as Position3D).y) && finite((v as Position3D).z);
	if (typeof value !== "object" || value === null) return false;
	const c = value as Camera3D;
	if (!point(c.position) || !point(c.target)) return false;
	// A camera sitting exactly on its target has no view direction.
	return Math.hypot(c.position.x - c.target.x, c.position.y - c.target.y, c.position.z - c.target.z) > 1e-6;
}
