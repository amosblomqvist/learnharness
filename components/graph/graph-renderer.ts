import { select } from "d3-selection";
import { zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from "d3-zoom";
import type { Simulation } from "d3-force";
import { degree, fadeFor, groupKey, hops, lineage, litArgs, OUT_OPACITY, type GraphModel, type GroupNode } from "./graph-model.ts";
import { createSimulation, groupAnchors, hierarchicalAnchors, layoutGraph, type LayoutLink, type LayoutNode } from "./graph-layout.ts";
import { placeClaimLabels, placeGroupLabels, type Rect } from "./label-placement.ts";
import { texHtml } from "./inline-tex.ts";

/** The knowledge graph's renderer: one canvas for points and lines, one
 *  HTML layer for labels (KaTeX, constant screen size). One rAF loop runs
 *  only while the layout is moving, the camera is flying, or opacities are
 *  still easing; otherwise nothing is scheduled. DOM-bound, so it is
 *  exercised live; the pure parts live in graph-model, graph-layout and
 *  label-placement. */

const COLORS = {
	canvas: "#2b2622",
	ink: "#f7f5f0",
	strong: "#dad2c1",
	point: "#8a8279",
	pointDim: "#6a635b",
	edge: "#4a443f",
	up: "#c9c0ad",
	down: "#8f877d",
};

const POINT_R = 4.5;
const RING_R = 7;
const PICK_R = 10;
const FLY_MS = 600;
const EASE_MS = 70; // time constant: ~95% of an opacity change in ~210ms
/** Zoom (relative to fit) at which each deeper level begins. */
const LEVEL_STEPS = [1.6, 2.6];
/** Below this many on-screen claims, claim labels show at any level. */
const FEW_ON_SCREEN = 30;

export type RendererCallbacks = {
	onSelect?: (id: string | null) => void;
	onGroupClick?: (path: string[]) => void;
	onLevelChange?: (level: number) => void;
};

type LabelEl = { el: HTMLDivElement; name: string; w: number; h: number; measured: boolean; shown: boolean };
type GroupEl = { el: HTMLElement; group: GroupNode; w: number; h: number; measured: boolean };

const easeCubicInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

export class GraphRenderer {
	private canvas: HTMLCanvasElement;
	private ctx: CanvasRenderingContext2D | null;
	private layer: HTMLDivElement;
	private model: GraphModel | null = null;
	private nodes: LayoutNode[] = [];
	private links: LayoutLink[] = [];
	private nodeById = new Map<string, LayoutNode>();
	private sim: Simulation<LayoutNode, LayoutLink> | null = null;
	private maxDepth = 1;
	private degrees = new Map<string, number>();
	private conclusionOf = new Map<string, string>();

	private tf: ZoomTransform = zoomIdentity;
	private fitK = 1;
	private userMoved = false;
	private zoomer: ZoomBehavior<HTMLCanvasElement, unknown> | null = null;
	private fly: { t0: number; from: [number, number, number]; to: [number, number, number] } | null = null;
	private w = 0;
	private h = 0;
	private dpr = 1;
	private level = 1;

	private selected: string | null = null;
	private hover: string | null = null;
	private spotlight: Set<string> | null = null;
	private lit: { focus: string; hop: Map<string, number>; args: Map<string, number>; up: Set<string>; down: Set<string> } | null = null;

	private nodeAlpha = new Float32Array(0);
	private linkAlpha = new Float32Array(0);
	/** 1 where a link crosses top-level groups (drawn fainter at rest). */
	private crossLink = new Uint8Array(0);
	private labels = new Map<string, LabelEl>();
	private groupEls = new Map<string, GroupEl>();
	private frame = 0;
	private last = 0;
	private drag: { node: LayoutNode; x: number; y: number; moved: boolean } | null = null;
	private resize: ResizeObserver | null = null;
	private destroyed = false;

	constructor(private container: HTMLElement, private opts: RendererCallbacks & { preview?: boolean } = {}) {
		this.canvas = document.createElement("canvas");
		this.canvas.className = "absolute inset-0 block size-full";
		this.canvas.setAttribute("aria-hidden", "true");
		this.ctx = typeof this.canvas.getContext === "function" ? this.canvas.getContext("2d") : null;
		this.layer = document.createElement("div");
		this.layer.className = "jlt-graph-labels pointer-events-none absolute inset-0 overflow-hidden";
		container.append(this.canvas, this.layer);
		this.measureBox();
		if (typeof ResizeObserver === "function") {
			this.resize = new ResizeObserver(() => { this.measureBox(); if (!this.userMoved) this.fit(false); this.schedule(); });
			this.resize.observe(container);
		}
		if (!opts.preview) this.attachInput();
		document.fonts?.ready.then(() => {
			if (this.destroyed) return;
			for (const l of this.labels.values()) l.measured = false;
			for (const g of this.groupEls.values()) g.measured = false;
			this.schedule();
		});
	}

	// ── public API ──────────────────────────────────────────────────────────

	setModel(model: GraphModel) {
		const seed = new Map(this.nodes.map((n) => [n.id, { x: n.x ?? 0, y: n.y ?? 0 }]));
		const first = this.model === null;
		this.model = model;
		this.maxDepth = Math.max(1, ...model.groups.map((g) => g.depth));
		this.degrees = new Map(model.claims.map((c) => [c.id, degree(model, c.id)]));
		this.conclusionOf = new Map(model.args.map((a) => [a.id, a.conclusion]));
		const { nodes, links } = layoutGraph(model);
		this.nodes = nodes;
		this.links = links;
		this.nodeById = new Map(nodes.map((n) => [n.id, n]));
		const anchors = this.maxDepth > 1
			? hierarchicalAnchors(model.groups)
			: groupAnchors(model.groups.map((g) => ({ key: g.key, size: g.members.length })), 0, 0);
		this.sim?.stop();
		this.sim = createSimulation(nodes, links, anchors, first ? undefined : seed);
		const reseeded = !first && nodes.every((n) => seed.has(n.id));
		this.sim.alpha(reseeded ? 0.05 : first ? 1 : 0.4);
		// Settle most of the way before the first paint; big graphs keep
		// moving for a moment after.
		if (first) this.sim.tick(Math.round(Math.min(200, Math.max(20, 30000 / Math.max(1, nodes.length)))));
		this.nodeAlpha = new Float32Array(nodes.length).fill(1);
		this.linkAlpha = new Float32Array(links.length).fill(1);
		const top = (end: LayoutNode | string | number) => (typeof end === "object" ? end.group : String(end)).split("\u0000")[0];
		this.crossLink = Uint8Array.from(links, (l) => (top(l.source) === top(l.target) ? 0 : 1));
		this.syncLabelEls();
		this.syncGroupEls();
		if (this.selected && !model.byId.has(this.selected)) this.selected = null;
		this.recomputeLit();
		if (first || !this.userMoved) this.fit(false);
		this.schedule();
	}

	setSelected(id: string | null) {
		if (id === this.selected) return;
		this.selected = id;
		this.recomputeLit();
		this.schedule();
	}

	setSpotlight(ids: Set<string> | null) {
		this.spotlight = ids;
		this.schedule();
	}

	fit(animated = true) {
		const b = this.bounds(this.nodes.filter((n) => n.kind === "claim"));
		if (!b || this.w === 0) return;
		const pad = this.opts.preview ? 28 : 100;
		const k = Math.min(2, Math.max(0.02, Math.min(this.w / (b.w + pad * 2), this.h / (b.h + pad * 2))));
		this.fitK = k;
		this.zoomer?.scaleExtent([k * 0.4, k * 10]);
		// Leave room above the top cluster for its name.
		this.flyTo(b.cx, b.cy - 16 / k, k, animated);
		if (!animated) this.userMoved = false;
	}

	flyToGroup(path: string[]) {
		const g = this.model?.groups.find((x) => x.key === groupKey(path));
		if (!g) return;
		const b = this.bounds(g.members.map((id) => this.nodeById.get(id)!).filter(Boolean));
		if (!b) return;
		const want = this.fitK * ((LEVEL_STEPS[g.depth - 1] ?? LEVEL_STEPS.at(-1)!) + 0.1);
		const fitB = Math.min(this.w / (b.w + 200), this.h / (b.h + 200));
		this.userMoved = true;
		this.flyTo(b.cx, b.cy, Math.min(this.fitK * 10, Math.max(want, fitB)), true);
	}

	flyToClaim(id: string) {
		const n = this.nodeById.get(id);
		if (!n) return;
		this.userMoved = true;
		const claimLevelK = this.fitK * ((LEVEL_STEPS[this.maxDepth - 1] ?? 1.6) + 0.2);
		this.flyTo(n.x ?? 0, n.y ?? 0, Math.max(this.tf.k, claimLevelK), true);
	}

	destroy() {
		this.destroyed = true;
		cancelAnimationFrame(this.frame);
		this.sim?.stop();
		this.resize?.disconnect();
		if (this.zoomer) select(this.canvas).on(".zoom", null);
		this.canvas.remove();
		this.layer.remove();
	}

	// ── input ───────────────────────────────────────────────────────────────

	private attachInput() {
		const canvas = this.canvas;
		this.zoomer = zoom<HTMLCanvasElement, unknown>()
			.extent((): [[number, number], [number, number]] => [[0, 0], [Math.max(1, this.w), Math.max(1, this.h)]])
			.filter((e: MouseEvent & WheelEvent) => (!e.ctrlKey || e.type === "wheel") && !e.button && !(e.type === "mousedown" && this.pickEvent(e)))
			.on("zoom", (e: { transform: ZoomTransform; sourceEvent: unknown }) => {
				this.tf = e.transform;
				if (e.sourceEvent) { this.userMoved = true; this.fly = null; }
				this.updateLevel();
				this.schedule();
			});
		select(canvas).call(this.zoomer).on("dblclick.zoom", null);
		canvas.addEventListener("pointerdown", (e) => {
			const n = this.pickEvent(e);
			if (!n) return;
			this.drag = { node: n, x: e.clientX, y: e.clientY, moved: false };
			canvas.setPointerCapture?.(e.pointerId);
		});
		canvas.addEventListener("pointermove", (e) => {
			if (this.drag) {
				const d = this.drag;
				if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 3) return;
				d.moved = true;
				const [x, y] = this.toWorld(e);
				d.node.fx = x;
				d.node.fy = y;
				this.sim?.alphaTarget(0.25);
				if ((this.sim?.alpha() ?? 0) < 0.25) this.sim?.alpha(0.25);
				this.schedule();
				return;
			}
			const n = this.pickEvent(e);
			canvas.style.cursor = n ? "pointer" : "";
			const id = n?.id ?? null;
			if (id !== this.hover) { this.hover = id; this.recomputeLit(); this.schedule(); }
		});
		const release = (e: PointerEvent) => {
			const d = this.drag;
			if (!d) return;
			this.drag = null;
			d.node.fx = null;
			d.node.fy = null;
			this.sim?.alphaTarget(0);
			canvas.releasePointerCapture?.(e.pointerId);
			if (!d.moved) this.opts.onSelect?.(d.node.id);
		};
		canvas.addEventListener("pointerup", release);
		canvas.addEventListener("pointercancel", release);
		canvas.addEventListener("pointerleave", () => {
			if (this.drag || this.hover === null) return;
			this.hover = null;
			this.recomputeLit();
			this.schedule();
		});
		canvas.addEventListener("click", (e) => {
			if (!this.pickEvent(e)) this.opts.onSelect?.(null);
		});
	}

	private toWorld(e: { clientX: number; clientY: number }): [number, number] {
		const r = this.canvas.getBoundingClientRect();
		return this.tf.invert([e.clientX - r.left, e.clientY - r.top]);
	}

	private pickEvent(e: { clientX: number; clientY: number }): LayoutNode | null {
		if (!this.model) return null;
		const r = this.canvas.getBoundingClientRect();
		const sx = e.clientX - r.left;
		const sy = e.clientY - r.top;
		let best: LayoutNode | null = null;
		let bestD = PICK_R;
		for (let i = 0; i < this.nodes.length; i++) {
			const n = this.nodes[i]!;
			if (n.kind !== "claim" || this.nodeAlpha[i]! < 0.2) continue;
			const d = Math.hypot(this.tf.applyX(n.x ?? 0) - sx, this.tf.applyY(n.y ?? 0) - sy);
			if (d < bestD) { bestD = d; best = n; }
		}
		return best;
	}

	// ── state ───────────────────────────────────────────────────────────────

	private recomputeLit() {
		const focus = this.selected ?? this.hover;
		if (!focus || !this.model?.byId.has(focus)) { this.lit = null; return; }
		const hop = hops(this.model, focus);
		const { up, down } = lineage(this.model, focus);
		this.lit = { focus, hop, args: litArgs(this.model, focus, hop), up, down };
	}

	private updateLevel() {
		const rel = this.tf.k / this.fitK;
		const steps = LEVEL_STEPS.slice(0, this.maxDepth);
		const level = this.opts.preview ? 1 : 1 + steps.filter((t) => rel >= t).length;
		if (level !== this.level) {
			this.level = level;
			this.opts.onLevelChange?.(level);
		}
	}

	private measureBox() {
		const r = this.container.getBoundingClientRect();
		this.w = r.width;
		this.h = r.height;
		this.dpr = typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
		this.canvas.width = Math.max(1, Math.round(this.w * this.dpr));
		this.canvas.height = Math.max(1, Math.round(this.h * this.dpr));
	}

	private bounds(nodes: LayoutNode[]) {
		if (nodes.length === 0) return null;
		let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
		for (const n of nodes) {
			x0 = Math.min(x0, n.x ?? 0); x1 = Math.max(x1, n.x ?? 0);
			y0 = Math.min(y0, n.y ?? 0); y1 = Math.max(y1, n.y ?? 0);
		}
		return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, w: Math.max(80, x1 - x0), h: Math.max(80, y1 - y0) };
	}

	private flyTo(cx: number, cy: number, k: number, animated: boolean) {
		if (this.w === 0) return;
		if (!animated || reducedMotion()) {
			this.fly = null;
			this.applyCamera(cx, cy, k);
			return;
		}
		const [fx, fy] = this.tf.invert([this.w / 2, this.h / 2]);
		this.fly = { t0: performance.now(), from: [fx, fy, this.tf.k], to: [cx, cy, k] };
		this.schedule();
	}

	private applyCamera(cx: number, cy: number, k: number) {
		const t = zoomIdentity.translate(this.w / 2 - cx * k, this.h / 2 - cy * k).scale(k);
		if (this.zoomer) this.zoomer.transform(select(this.canvas), t);
		else { this.tf = t; this.updateLevel(); }
		this.schedule();
	}

	// ── labels ──────────────────────────────────────────────────────────────

	private syncLabelEls() {
		const keep = new Set<string>();
		for (const c of this.model?.claims ?? []) {
			keep.add(c.id);
			const prev = this.labels.get(c.id);
			if (prev && prev.name === c.name) continue;
			prev?.el.remove();
			const el = document.createElement("div");
			el.className = "jlt-graph-label";
			el.style.opacity = "0";
			this.layer.append(el);
			this.labels.set(c.id, { el, name: c.name, w: 0, h: 0, measured: false, shown: false });
		}
		for (const [id, l] of this.labels) if (!keep.has(id)) { l.el.remove(); this.labels.delete(id); }
	}

	private syncGroupEls() {
		const keep = new Set<string>();
		for (const g of this.model?.groups ?? []) {
			keep.add(g.key);
			const prev = this.groupEls.get(g.key);
			if (prev) { prev.group = g; continue; }
			const el = document.createElement("button");
			el.type = "button";
			el.tabIndex = -1;
			el.className = `jlt-graph-group ${g.depth === 1 && this.maxDepth > 1 ? "jlt-graph-group-top" : ""}`;
			el.textContent = g.name;
			el.style.opacity = "0";
			el.addEventListener("click", (e) => { e.stopPropagation(); const cur = this.groupEls.get(g.key)?.group; if (cur) this.opts.onGroupClick?.(cur.path); });
			this.layer.append(el);
			this.groupEls.set(g.key, { el, group: g, w: 0, h: 0, measured: false });
		}
		for (const [key, g] of this.groupEls) if (!keep.has(key)) { g.el.remove(); this.groupEls.delete(key); }
	}

	private placeLabels() {
		const model = this.model;
		if (!model) return;
		const view = { w: this.w, h: this.h };
		const lit = this.lit;
		const dimmed = lit !== null || this.spotlight !== null;

		// Group bounds in screen space.
		const gb = new Map<string, { x0: number; x1: number; y0: number }>();
		const onScreen: { id: string; x: number; y: number }[] = [];
		for (const c of model.claims) {
			const n = this.nodeById.get(c.id);
			if (!n) continue;
			const x = this.tf.applyX(n.x ?? 0), y = this.tf.applyY(n.y ?? 0);
			if (x >= -20 && y >= -20 && x <= this.w + 20 && y <= this.h + 20) onScreen.push({ id: c.id, x, y });
			for (let d = 1; d <= c.group.length; d++) {
				const key = groupKey(c.group.slice(0, d));
				const b = gb.get(key);
				if (!b) gb.set(key, { x0: x, x1: x, y0: y });
				else { b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x); b.y0 = Math.min(b.y0, y); }
			}
		}
		const groups = [...this.groupEls.values()];
		for (const g of groups) if (!g.measured) { g.w = g.el.offsetWidth; g.h = g.el.offsetHeight; g.measured = g.w > 0; }
		const groupOpacity = (g: GroupNode) => {
			let o = g.depth === this.level ? 1 : g.depth === this.level - 1 ? 0.3 : 0;
			if (this.opts.preview) o = g.depth === 1 ? 1 : 0;
			return dimmed ? o * 0.2 : o;
		};
		const groupIn = groups
			.map((g) => ({ g, b: gb.get(g.group.key), o: groupOpacity(g.group) }))
			.filter((x) => x.b)
			.sort((a, b) => b.o - a.o || b.g.group.members.length - a.g.group.members.length)
			.map((x) => ({ key: x.g.group.key, w: x.g.w || 80, h: x.g.h || 20, cx: (x.b!.x0 + x.b!.x1) / 2, top: x.b!.y0, opacity: x.o }));
		const placedGroups = placeGroupLabels(groupIn, view);
		const obstacles: Rect[] = [];
		for (const p of placedGroups) {
			const g = this.groupEls.get(p.key)!;
			g.el.style.transform = `translate(${p.x}px, ${p.y}px)`;
			g.el.style.opacity = String(p.opacity);
			g.el.style.pointerEvents = p.opacity >= 0.4 && !this.opts.preview ? "auto" : "none";
			if (p.rect) obstacles.push(p.rect);
		}
		for (const g of groups) if (!gb.has(g.group.key)) g.el.style.opacity = "0";

		// Which claims want a label, how strongly, and at what opacity.
		const want = new Map<string, { opacity: number; priority: number; force: boolean }>();
		if (!this.opts.preview) {
			if (lit) {
				for (const [id, h] of lit.hop) want.set(id, { opacity: fadeFor(h), priority: h, force: id === lit.focus });
			} else if (this.spotlight) {
				for (const id of this.spotlight) want.set(id, { opacity: 1, priority: -(this.degrees.get(id) ?? 0), force: false });
			} else if (this.level > this.maxDepth || onScreen.length <= FEW_ON_SCREEN) {
				for (const p of onScreen) want.set(p.id, { opacity: 1, priority: -(this.degrees.get(p.id) ?? 0), force: false });
			}
		}
		// Render and measure newly needed labels in two passes (write, then read).
		const fresh: LabelEl[] = [];
		for (const id of want.keys()) {
			const l = this.labels.get(id);
			if (l && !l.measured) {
				if (!l.el.innerHTML) l.el.innerHTML = texHtml(l.name);
				fresh.push(l);
			}
		}
		for (const l of fresh) { l.w = l.el.offsetWidth; l.h = l.el.offsetHeight; l.measured = l.w > 0; }
		const items = [];
		for (const p of onScreen) {
			const w = want.get(p.id);
			const l = this.labels.get(p.id);
			if (!w || !l) continue;
			items.push({ id: p.id, x: p.x, y: p.y, w: (l.w || 60) * (w.force ? 1.08 : 1), h: l.h || 20, priority: w.priority, force: w.force });
		}
		if (lit && !items.some((i) => i.id === lit.focus)) {
			const n = this.nodeById.get(lit.focus), l = this.labels.get(lit.focus);
			if (n && l) items.push({ id: lit.focus, x: this.tf.applyX(n.x ?? 0), y: this.tf.applyY(n.y ?? 0), w: l.w || 60, h: l.h || 20, priority: -1, force: true });
		}
		// Faded points do not block labels; only what is visibly lit does.
		const blocking = lit ? onScreen.filter((p) => lit.hop.has(p.id)) : this.spotlight ? onScreen.filter((p) => this.spotlight!.has(p.id)) : onScreen;
		const placed = placeClaimLabels(items, obstacles, blocking, view);
		for (const [id, l] of this.labels) {
			const spot = placed.get(id);
			if (spot) {
				l.el.style.transform = `translate(${spot.x}px, ${spot.y}px)`;
				l.el.style.opacity = String(want.get(id)?.opacity ?? 1);
				l.el.classList.toggle("jlt-graph-label-focus", lit?.focus === id);
				l.shown = true;
			} else if (l.shown) {
				l.el.style.opacity = "0";
				l.el.classList.remove("jlt-graph-label-focus");
				l.shown = false;
			}
		}
	}

	// ── frame loop ──────────────────────────────────────────────────────────

	private schedule() {
		if (this.frame || this.destroyed) return;
		this.frame = requestAnimationFrame((now) => this.tick(now));
	}

	private tick(now: number) {
		this.frame = 0;
		const dt = this.last ? Math.min(64, now - this.last) : 16;
		this.last = now;
		let again = false;
		if (this.sim && this.sim.alpha() > this.sim.alphaMin()) {
			this.sim.tick();
			again = true;
			if (!this.userMoved && !this.fly) this.fit(false);
		}
		if (this.fly) {
			const t = Math.min(1, (now - this.fly.t0) / FLY_MS);
			const e = easeCubicInOut(t);
			const [x0, y0, k0] = this.fly.from, [x1, y1, k1] = this.fly.to;
			const k = Math.exp(Math.log(k0) + (Math.log(k1) - Math.log(k0)) * e);
			const done = t >= 1;
			if (done) this.fly = null;
			this.applyCamera(x0 + (x1 - x0) * e, y0 + (y1 - y0) * e, k);
			again ||= !done;
		}
		again = this.easeAlphas(dt) || again;
		this.draw();
		this.placeLabels();
		if (again) this.schedule();
		else this.last = 0;
	}

	private targetNodeAlpha(n: LayoutNode): number {
		if (n.kind === "junction") return 0;
		if (this.lit) return fadeFor(this.lit.hop.get(n.id));
		if (this.spotlight) return this.spotlight.has(n.id) ? 1 : OUT_OPACITY;
		return 1;
	}

	private targetLinkAlpha(l: LayoutLink, index: number): number {
		if (this.lit) { const d = this.lit.args.get(l.arg); return d === undefined ? OUT_OPACITY : fadeFor(d); }
		if (this.spotlight) {
			const s = (l.source as LayoutNode).id, t = (l.target as LayoutNode).id;
			const inS = (id: string) => this.spotlight!.has(id) || id.startsWith("j:");
			return inS(s) && inS(t) ? 0.9 : OUT_OPACITY;
		}
		return this.crossLink[index] ? 0.4 : 1;
	}

	private easeAlphas(dt: number): boolean {
		const f = 1 - Math.exp(-dt / EASE_MS);
		let moving = false;
		for (let i = 0; i < this.nodes.length; i++) {
			const target = this.targetNodeAlpha(this.nodes[i]!);
			const cur = this.nodeAlpha[i]!;
			if (Math.abs(target - cur) < 0.005) { this.nodeAlpha[i] = target; continue; }
			this.nodeAlpha[i] = cur + (target - cur) * f;
			moving = true;
		}
		for (let i = 0; i < this.links.length; i++) {
			const target = this.targetLinkAlpha(this.links[i]!, i);
			const cur = this.linkAlpha[i]!;
			if (Math.abs(target - cur) < 0.005) { this.linkAlpha[i] = target; continue; }
			this.linkAlpha[i] = cur + (target - cur) * f;
			moving = true;
		}
		return moving;
	}

	private draw() {
		const ctx = this.ctx;
		if (!ctx) return;
		const k = this.tf.k;
		ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
		ctx.clearRect(0, 0, this.w, this.h);
		ctx.save();
		ctx.translate(this.tf.x, this.tf.y);
		ctx.scale(k, k);
		const lit = this.lit;

		// Edges.
		ctx.lineWidth = 1 / k;
		for (let i = 0; i < this.links.length; i++) {
			const l = this.links[i]!;
			const a = this.linkAlpha[i]!;
			if (a < 0.01) continue;
			const s = l.source as LayoutNode, t = l.target as LayoutNode;
			const onChain = lit?.args.has(l.arg);
			const conclusion = this.conclusionOf.get(l.arg);
			const upstream = onChain && conclusion !== undefined && (conclusion === lit!.focus || lit!.up.has(conclusion));
			ctx.globalAlpha = a;
			ctx.strokeStyle = onChain ? (upstream ? COLORS.up : COLORS.down) : COLORS.edge;
			ctx.setLineDash(onChain && !upstream ? [3 / k, 3 / k] : []);
			ctx.beginPath();
			ctx.moveTo(s.x ?? 0, s.y ?? 0);
			ctx.lineTo(t.x ?? 0, t.y ?? 0);
			ctx.stroke();
			if (onChain && l.arrow) this.arrowHead(ctx, s, t, k);
		}
		ctx.setLineDash([]);

		// Junctions (lit chain only).
		if (lit) {
			ctx.fillStyle = COLORS.down;
			for (const n of this.nodes) {
				if (n.kind !== "junction") continue;
				const d = lit.args.get(n.id.slice(2));
				if (d === undefined) continue;
				ctx.globalAlpha = fadeFor(d);
				ctx.beginPath();
				ctx.arc(n.x ?? 0, n.y ?? 0, 2.5 / k, 0, Math.PI * 2);
				ctx.fill();
			}
		}

		// Points.
		const r = (this.opts.preview ? 2.5 : POINT_R) / k;
		ctx.lineWidth = (this.opts.preview ? 1 : 2) / k;
		ctx.strokeStyle = COLORS.canvas;
		const base = this.level === 1 && !this.opts.preview && !lit && !this.spotlight ? COLORS.pointDim : COLORS.point;
		for (let i = 0; i < this.nodes.length; i++) {
			const n = this.nodes[i]!;
			if (n.kind !== "claim") continue;
			const a = this.nodeAlpha[i]!;
			if (a < 0.01 || n.id === this.selected) continue;
			ctx.globalAlpha = a;
			ctx.fillStyle = lit && n.id === lit.focus ? COLORS.ink : lit && (lit.up.has(n.id) || lit.down.has(n.id)) ? COLORS.strong : this.spotlight?.has(n.id) ? COLORS.strong : base;
			ctx.beginPath();
			ctx.arc(n.x ?? 0, n.y ?? 0, r, 0, Math.PI * 2);
			ctx.fill();
			ctx.stroke();
		}

		// The selected claim: a larger hollow ring.
		const sel = this.selected ? this.nodeById.get(this.selected) : undefined;
		if (sel) {
			ctx.globalAlpha = 1;
			ctx.fillStyle = COLORS.canvas;
			ctx.strokeStyle = COLORS.ink;
			ctx.lineWidth = 2.5 / k;
			ctx.beginPath();
			ctx.arc(sel.x ?? 0, sel.y ?? 0, RING_R / k, 0, Math.PI * 2);
			ctx.fill();
			ctx.stroke();
		}
		ctx.restore();
		ctx.globalAlpha = 1;
	}

	private arrowHead(ctx: CanvasRenderingContext2D, s: LayoutNode, t: LayoutNode, k: number) {
		const dx = (t.x ?? 0) - (s.x ?? 0), dy = (t.y ?? 0) - (s.y ?? 0);
		const len = Math.hypot(dx, dy);
		if (len < 1e-6) return;
		const ux = dx / len, uy = dy / len;
		const back = ((t.id === this.selected ? RING_R : POINT_R) + 3) / k;
		const tipX = (t.x ?? 0) - ux * back, tipY = (t.y ?? 0) - uy * back;
		const size = 6 / k;
		ctx.setLineDash([]);
		ctx.beginPath();
		ctx.moveTo(tipX - ux * size - uy * size * 0.6, tipY - uy * size + ux * size * 0.6);
		ctx.lineTo(tipX, tipY);
		ctx.lineTo(tipX - ux * size + uy * size * 0.6, tipY - uy * size - ux * size * 0.6);
		ctx.stroke();
	}
}
