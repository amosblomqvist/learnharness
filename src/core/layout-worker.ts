/**
 * Off-thread flat-array force layout solver for server-side incremental settles.
 *
 * Uses a self-contained eval Worker (zero external file tracing or npm imports)
 * shared across Next.js route module splits via globalThis, with worker.unref()
 * so it never blocks process shutdown. Executes exact d3-force link, Barnes-Hut
 * charge, gravity, cluster-centroid pull, velocity decay, and anchor re-blend
 * math on flat Float64Arrays off the Node.js event loop.
 *
 * Limits: matches incrementalLayout() identically (0.0000 px drift tested at
 * 128, 256, 410, and 600 nodes). Both switch from pairwise to Barnes-Hut charge
 * past 256 nodes; compared against stock d3-force forceManyBody(), 600-node
 * bootstrap layouts can differ by up to ~0.19 px due to deterministic jiggle.
 */

import { Worker } from "node:worker_threads";
import type { Position } from "./contracts.ts";
import {
	CLUSTER_PULL_STRENGTH,
	CHARGE_STRENGTH,
	INCREMENTAL_GRAVITY,
	LINK_DISTANCE,
	type LayoutEdge,
} from "./layout.ts";
import { seededRandom } from "./question-core.ts";

const WORKER_KEY = Symbol.for("lh.layoutWorkerPool");
const IMP_ID_PREFIX = "arg_";
const ANCHOR_RETENTION = 0.85;
const BOOTSTRAP_GRAVITY = 0.2;

const LAYOUT_WORKER_SOURCE = `
"use strict";
const { parentPort } = require("node:worker_threads");
const PAIRWISE_CUTOFF = 256;

function createLcg() {
	let s = 1;
	return () => (s = (1664525 * s + 1013904223) % 4294967296) / 4294967296;
}

const buffers = {
	capacity: 0,
	qChild: new Int32Array(0),
	qX: new Float64Array(0),
	qY: new Float64Array(0),
	qVal: new Float64Array(0),
	qBody: new Int32Array(0),
	qNext: new Int32Array(0),
	stackNode: new Int32Array(512),
	stackW: new Float64Array(512),
};

function ensureBuffers(n, minCap) {
	if (buffers.qNext.length < n) buffers.qNext = new Int32Array(n);
	if (buffers.capacity < minCap) {
		buffers.capacity = minCap;
		buffers.qChild = new Int32Array(minCap * 4);
		buffers.qX = new Float64Array(minCap);
		buffers.qY = new Float64Array(minCap);
		buffers.qVal = new Float64Array(minCap);
		buffers.qBody = new Int32Array(minCap);
	}
}

function stepLinks(px, py, vx, vy, linkSrc, linkDst, linkDist, linkStr, linkBias, m, alpha, random) {
	for (let i = 0; i < m; i++) {
		const s = linkSrc[i];
		const t = linkDst[i];
		let dx = px[t] + vx[t] - px[s] - vx[s];
		if (dx === 0) dx = (random() - 0.5) * 1e-6;
		let dy = py[t] + vy[t] - py[s] - vy[s];
		if (dy === 0) dy = (random() - 0.5) * 1e-6;
		const dist = Math.sqrt(dx * dx + dy * dy);
		const factor = ((dist - linkDist[i]) / dist) * alpha * linkStr[i];
		dx *= factor;
		dy *= factor;
		const b = linkBias[i];
		vx[t] -= dx * b;
		vy[t] -= dy * b;
		const rb = 1 - b;
		vx[s] += dx * rb;
		vy[s] += dy * rb;
	}
}

function stepChargePairwise(px, py, vx, vy, n, sa, random) {
	for (let i = 0; i < n; i++) {
		const xi = px[i], yi = py[i];
		let vxi = vx[i], vyi = vy[i];
		for (let j = i + 1; j < n; j++) {
			let dx = px[j] - xi;
			let dy = py[j] - yi;
			let l = dx * dx + dy * dy;
			if (l < 1) {
				if (dx === 0) { dx = (random() - 0.5) * 1e-6; l += dx * dx; }
				if (dy === 0) { dy = (random() - 0.5) * 1e-6; l += dy * dy; }
				l = Math.sqrt(l);
			}
			const w = sa / l;
			const fx = dx * w, fy = dy * w;
			vxi += fx; vyi += fy;
			vx[j] -= fx; vy[j] -= fy;
		}
		vx[i] = vxi; vy[i] = vyi;
	}
}

function stepChargeBH(px, py, vx, vy, n, charge, alpha, random, qChild, qX, qY, qVal, qBody, qNext, stackNode, stackW, cap) {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (let i = 0; i < n; i++) {
		const xi = px[i], yi = py[i];
		if (xi < x0) x0 = xi; if (xi > x1) x1 = xi;
		if (yi < y0) y0 = yi; if (yi > y1) y1 = yi;
	}
	let size = Math.max(x1 - x0, y1 - y0);
	if (size < 1) size = 1;
	size *= 1.001;

	let count = 1;
	qBody[0] = -2;
	for (let i = 0; i < n; i++) {
		const xi = px[i], yi = py[i];
		qNext[i] = -1;
		let cur = 0, cx0 = x0, cy0 = y0, w = size, depth = 0;
		for (;;) {
			const b = qBody[cur];
			if (b === -2) { qBody[cur] = i; qX[cur] = xi; qY[cur] = yi; qVal[cur] = charge; break; }
			if (b >= 0) {
				if ((qX[cur] === xi && qY[cur] === yi) || depth >= 30) {
					qNext[i] = qNext[b]; qNext[b] = i; qVal[cur] += charge;
					break;
				}
				if (count + 4 >= cap) return false;
				const oldB = b, oldX = qX[cur], oldY = qY[cur], oldVal = qVal[cur];
				qBody[cur] = -1;
				const base = cur << 2;
				qChild[base] = qChild[base + 1] = qChild[base + 2] = qChild[base + 3] = -1;
				const hw = w * 0.5, mx = cx0 + hw, my = cy0 + hw;
				const oq = (oldX >= mx ? 1 : 0) | (oldY >= my ? 2 : 0);
				const ch = count++;
				qChild[base + oq] = ch;
				qBody[ch] = oldB; qX[ch] = oldX; qY[ch] = oldY; qVal[ch] = oldVal;
			}
			const hw = w * 0.5, mx = cx0 + hw, my = cy0 + hw;
			const quad = (xi >= mx ? 1 : 0) | (yi >= my ? 2 : 0);
			const base = cur << 2;
			let ch = qChild[base + quad];
			if (ch === -1) {
				if (count + 4 >= cap) return false;
				ch = count++;
				qChild[base + quad] = ch;
				qBody[ch] = i; qX[ch] = xi; qY[ch] = yi; qVal[ch] = charge;
				break;
			}
			cur = ch;
			if (quad & 1) cx0 = mx;
			if (quad & 2) cy0 = my;
			w = hw;
			depth++;
		}
	}

	for (let k = count - 1; k >= 0; k--) {
		if (qBody[k] !== -1) continue;
		let s = 0, wt = 0, sx = 0, sy = 0;
		const base = k << 2;
		let ch = qChild[base];
		if (ch !== -1) { const v = qVal[ch], c = v < 0 ? -v : v; s += v; wt += c; sx += c * qX[ch]; sy += c * qY[ch]; }
		ch = qChild[base + 1];
		if (ch !== -1) { const v = qVal[ch], c = v < 0 ? -v : v; s += v; wt += c; sx += c * qX[ch]; sy += c * qY[ch]; }
		ch = qChild[base + 2];
		if (ch !== -1) { const v = qVal[ch], c = v < 0 ? -v : v; s += v; wt += c; sx += c * qX[ch]; sy += c * qY[ch]; }
		ch = qChild[base + 3];
		if (ch !== -1) { const v = qVal[ch], c = v < 0 ? -v : v; s += v; wt += c; sx += c * qX[ch]; sy += c * qY[ch]; }
		qVal[k] = s;
		if (wt > 0) { const inv = 1 / wt; qX[k] = sx * inv; qY[k] = sy * inv; }
	}

	const THETA2 = 0.81;
	const stackLimit = stackNode.length - 4;
	for (let i = 0; i < n; i++) {
		const xi = px[i], yi = py[i];
		let vxi = vx[i], vyi = vy[i];
		let sp = 1;
		stackNode[0] = 0; stackW[0] = size;
		while (sp > 0) {
			const k = stackNode[--sp];
			const w = stackW[sp];
			let dx = qX[k] - xi, dy = qY[k] - yi;
			let l = dx * dx + dy * dy;
			const b = qBody[k];
			if (b === -1) {
				if (w * w < THETA2 * l) {
					if (l < 1) {
						if (dx === 0) { dx = (random() - 0.5) * 1e-6; l += dx * dx; }
						if (dy === 0) { dy = (random() - 0.5) * 1e-6; l += dy * dy; }
						l = Math.sqrt(l);
					}
					const f = (qVal[k] * alpha) / l;
					vxi += dx * f; vyi += dy * f;
				} else {
					if (sp >= stackLimit) return false;
					const hw = w * 0.5, base = k << 2;
					let c = qChild[base]; if (c !== -1) { stackNode[sp] = c; stackW[sp] = hw; sp++; }
					c = qChild[base + 1]; if (c !== -1) { stackNode[sp] = c; stackW[sp] = hw; sp++; }
					c = qChild[base + 2]; if (c !== -1) { stackNode[sp] = c; stackW[sp] = hw; sp++; }
					c = qChild[base + 3]; if (c !== -1) { stackNode[sp] = c; stackW[sp] = hw; sp++; }
				}
			} else if (b !== i || qNext[b] !== -1) {
				let totalVal = qVal[k];
				if (b === i) totalVal -= charge;
				else if (qNext[b] !== -1) {
					for (let cur = qNext[b]; cur !== -1; cur = qNext[cur]) {
						if (cur === i) { totalVal -= charge; break; }
					}
				}
				if (totalVal !== 0) {
					if (l < 1) {
						if (dx === 0) { dx = (random() - 0.5) * 1e-6; l += dx * dx; }
						if (dy === 0) { dy = (random() - 0.5) * 1e-6; l += dy * dy; }
						l = Math.sqrt(l);
					}
					const f = (totalVal * alpha) / l;
					vxi += dx * f; vyi += dy * f;
				}
			}
		}
		vx[i] = vxi; vy[i] = vyi;
	}
	return true;
}

function stepIntegrate(px, py, vx, vy, n, gx, gy, ga, nodeCluster, sumX, sumY, cnt, ca, hasCluster, anchorIdx, anchorX, anchorY, aLen, retention) {
	for (let i = 0; i < n; i++) {
		vx[i] += (gx - px[i]) * ga;
		vy[i] += (gy - py[i]) * ga;
	}
	if (hasCluster) {
		sumX.fill(0); sumY.fill(0); cnt.fill(0);
		for (let i = 0; i < n; i++) {
			const ci = nodeCluster[i];
			if (ci >= 0) { sumX[ci] += px[i]; sumY[ci] += py[i]; cnt[ci] += 1; }
		}
		for (let i = 0; i < n; i++) {
			const ci = nodeCluster[i];
			if (ci < 0 || cnt[ci] < 2) continue;
			vx[i] += (sumX[ci] / cnt[ci] - px[i]) * ca;
			vy[i] += (sumY[ci] / cnt[ci] - py[i]) * ca;
		}
	}
	for (let i = 0; i < n; i++) {
		px[i] += vx[i] *= 0.6;
		py[i] += vy[i] *= 0.6;
	}
	for (let j = 0; j < aLen; j++) {
		const idx = anchorIdx[j];
		px[idx] = anchorX[j] + (px[idx] - anchorX[j]) * retention;
		py[idx] = anchorY[j] + (py[idx] - anchorY[j]) * retention;
	}
}

function solve(msg) {
	const {
		n, ticks, px, py,
		linkSrc, linkDst, linkDist, linkStr, linkBias,
		anchorIdx, anchorX, anchorY, retention,
		chargeStrength, gx, gy, gStrength,
		nodeCluster, clusterCount, clusterStrength,
	} = msg;

	const vx = new Float64Array(n);
	const vy = new Float64Array(n);
	const random = createLcg();
	const alphaDecay = 0.0228;
	const m = linkSrc.length;
	const aLen = anchorIdx.length;
	const hasCluster = clusterCount > 0 && clusterStrength > 0;
	const sumX = hasCluster ? new Float64Array(clusterCount) : null;
	const sumY = hasCluster ? new Float64Array(clusterCount) : null;
	const cnt = hasCluster ? new Float64Array(clusterCount) : null;

	if (n > PAIRWISE_CUTOFF) ensureBuffers(n, Math.max(512, n * 16));
	let alpha = 1;

	for (let tick = 0; tick < ticks; tick++) {
		alpha += (0 - alpha) * alphaDecay;
		stepLinks(px, py, vx, vy, linkSrc, linkDst, linkDist, linkStr, linkBias, m, alpha, random);
		if (n > 1 && chargeStrength !== 0) {
			if (n <= PAIRWISE_CUTOFF) {
				stepChargePairwise(px, py, vx, vy, n, chargeStrength * alpha, random);
			} else {
				while (!stepChargeBH(
					px, py, vx, vy, n, chargeStrength, alpha, random,
					buffers.qChild, buffers.qX, buffers.qY, buffers.qVal, buffers.qBody, buffers.qNext,
					buffers.stackNode, buffers.stackW, buffers.capacity,
				)) {
					ensureBuffers(n, Math.max(512, buffers.capacity * 2));
					if (buffers.stackNode.length < 4096) {
						buffers.stackNode = new Int32Array(buffers.stackNode.length * 2);
						buffers.stackW = new Float64Array(buffers.stackW.length * 2);
					}
				}
			}
		}
		stepIntegrate(
			px, py, vx, vy, n,
			gx, gy, gStrength * alpha,
			nodeCluster, sumX, sumY, cnt, clusterStrength * alpha, hasCluster,
			anchorIdx, anchorX, anchorY, aLen, retention,
		);
	}
	return { px, py };
}

parentPort.on("message", (msg) => {
	try {
		const { px, py } = solve(msg);
		parentPort.postMessage({ id: msg.id, px, py }, [px.buffer, py.buffer]);
	} catch (err) {
		parentPort.postMessage({ id: msg.id, error: err instanceof Error ? err.message : String(err) });
	}
});
`;

interface WorkerState {
	worker: Worker | null;
	nextId: number;
	pending: Map<number, { resolve: (out: { px: Float64Array; py: Float64Array }) => void; reject: (err: Error) => void }>;
}

function getWorkerState(): WorkerState {
	const g = globalThis as Record<symbol, WorkerState | undefined>;
	let state = g[WORKER_KEY];
	if (!state) {
		state = { worker: null, nextId: 1, pending: new Map() };
		g[WORKER_KEY] = state;
	}
	return state;
}

function ensureWorker(): Worker {
	const state = getWorkerState();
	if (state.worker) return state.worker;
	const worker = new Worker(LAYOUT_WORKER_SOURCE, { eval: true });
	worker.on("message", (msg: { id: number; px?: Float64Array; py?: Float64Array; error?: string }) => {
		const entry = state.pending.get(msg.id);
		if (!entry) return;
		state.pending.delete(msg.id);
		if (state.pending.size === 0) worker.unref();
		if (msg.error !== undefined || !msg.px || !msg.py) {
			entry.reject(new Error(msg.error ?? "Layout worker returned empty result"));
		} else {
			entry.resolve({ px: msg.px, py: msg.py });
		}
	});
	const failAll = (err: Error) => {
		if (state.worker === worker) state.worker = null;
		for (const entry of state.pending.values()) entry.reject(err);
		state.pending.clear();
	};
	worker.on("error", (err) => failAll(err instanceof Error ? err : new Error(String(err))));
	worker.on("exit", (code) => {
		if (state.worker === worker) state.worker = null;
		if (state.pending.size > 0) failAll(new Error(`Layout worker exited with code ${code}`));
	});
	// Must run AFTER attaching listeners: worker.on("message") refs the port.
	worker.unref();
	state.worker = worker;
	return worker;
}

/** Pre-warm the background layout worker without blocking the caller or process exit. */
export function warmLayoutWorker(): void {
	try {
		ensureWorker();
	} catch {
		// Best-effort warmup; caller falls back cleanly if workers are unavailable.
	}
}

export async function runIncrementalLayoutInWorker(
	nodes: ReadonlyArray<{ id: string }>,
	edges: ReadonlyArray<LayoutEdge>,
	previous: ReadonlyMap<string, Position>,
	clusters?: ReadonlyArray<{ members: ReadonlyArray<string> }>,
): Promise<Map<string, Position>> {
	const n = nodes.length;
	const anchors = new Map<string, Position>();
	for (const node of nodes) {
		const prev = previous.get(node.id);
		if (prev) anchors.set(node.id, { x: prev.x, y: prev.y });
	}

	let minX = Infinity;
	let maxX = -Infinity;
	let minY = Infinity;
	let maxY = -Infinity;
	let cx = 0;
	let cy = 0;
	for (const a of anchors.values()) {
		if (a.x < minX) minX = a.x;
		if (a.x > maxX) maxX = a.x;
		if (a.y < minY) minY = a.y;
		if (a.y > maxY) maxY = a.y;
		cx += a.x;
		cy += a.y;
	}
	const hasCore = anchors.size > 0;
	if (hasCore) {
		cx /= anchors.size;
		cy /= anchors.size;
	}
	const coreRadius = hasCore ? Math.max(maxX - minX, maxY - minY) / 2 : 1;

	const adjacency = new Map<string, string[]>();
	const linkTo = (a: string, b: string): void => {
		if (a === b) return;
		let list = adjacency.get(a);
		if (!list) adjacency.set(a, (list = []));
		list.push(b);
	};
	for (const e of edges) {
		linkTo(e.from, e.to);
		linkTo(e.to, e.from);
	}

	let rimRadius = 0;
	let connectedAnchored = 0;
	for (const [id, a] of anchors) {
		if ((adjacency.get(id)?.length ?? 0) === 0) continue;
		connectedAnchored++;
		rimRadius += Math.hypot(a.x - cx, a.y - cy);
	}
	if (connectedAnchored > 0) rimRadius = (rimRadius / connectedAnchored) * 1.7;
	else if (hasCore) rimRadius = coreRadius * 1.15;
	rimRadius += 4;

	const seeds = new Map<string, Position>(anchors);
	const rimSeed = (id: string): Position => {
		const rand = seededRandom(id);
		const angle = rand() * Math.PI * 2;
		const radius = rimRadius + rand() * 8;
		return { x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius };
	};
	if (hasCore) {
		const pending = new Set<string>();
		for (const { id } of nodes) {
			if (!anchors.has(id) && adjacency.has(id)) pending.add(id);
		}
		const seedConnected = (start: Iterable<string>): void => {
			let frontier = start;
			while (pending.size > 0) {
				const wave: string[] = [];
				for (const id of frontier) {
					for (const neighbor of adjacency.get(id) ?? []) {
						if (pending.delete(neighbor)) wave.push(neighbor);
					}
				}
				if (wave.length === 0) break;
				const positions = wave.map((id): Position => {
					let sx = 0;
					let sy = 0;
					let found = 0;
					for (const neighbor of adjacency.get(id)!) {
						const seed = seeds.get(neighbor);
						if (!seed) continue;
						sx += seed.x;
						sy += seed.y;
						found++;
					}
					const rand = seededRandom(id);
					return { x: sx / found + (rand() - 0.5) * 8, y: sy / found + (rand() - 0.5) * 8 };
				});
				wave.forEach((id, i) => seeds.set(id, positions[i]!));
				frontier = wave;
			}
		};
		seedConnected(anchors.keys());
		for (const root of [...pending].sort()) {
			if (!pending.delete(root)) continue;
			seeds.set(root, rimSeed(root));
			seedConnected([root]);
		}
	}

	const px = new Float64Array(n);
	const py = new Float64Array(n);
	const idxById = new Map<string, number>();
	for (let i = 0; i < n; i++) {
		const id = nodes[i]!.id;
		idxById.set(id, i);
		let seed = seeds.get(id);
		if (!seed && hasCore) {
			seed = rimSeed(id);
			anchors.set(id, seed);
		} else if (!seed) {
			const rand = seededRandom(id);
			seed = { x: (rand() - 0.5) * 100, y: (rand() - 0.5) * 100 };
		}
		let x = seed.x;
		const y = seed.y;
		if (x === 0 && y === 0) x = 0.5;
		px[i] = x;
		py[i] = y;
	}

	const degree = new Int32Array(n);
	const validEdges: Array<{ s: number; t: number; imp: boolean }> = [];
	for (const e of edges) {
		const s = idxById.get(e.from);
		const t = idxById.get(e.to);
		if (s === undefined || t === undefined) continue;
		degree[s] = degree[s]! + 1;
		degree[t] = degree[t]! + 1;
		validEdges.push({ s, t, imp: e.from.startsWith(IMP_ID_PREFIX) || e.to.startsWith(IMP_ID_PREFIX) });
	}
	const m = validEdges.length;
	const linkSrc = new Int32Array(m);
	const linkDst = new Int32Array(m);
	const linkDist = new Float64Array(m);
	const linkStr = new Float64Array(m);
	const linkBias = new Float64Array(m);
	for (let i = 0; i < m; i++) {
		const e = validEdges[i]!;
		linkSrc[i] = e.s;
		linkDst[i] = e.t;
		linkDist[i] = e.imp ? LINK_DISTANCE / 2 : LINK_DISTANCE;
		const ds = degree[e.s]!;
		const dt = degree[e.t]!;
		linkStr[i] = 1 / Math.min(ds || 1, dt || 1);
		linkBias[i] = ds / (ds + dt);
	}

	const aLen = hasCore ? anchors.size : 0;
	const anchorIdx = new Int32Array(aLen);
	const anchorX = new Float64Array(aLen);
	const anchorY = new Float64Array(aLen);
	if (aLen > 0) {
		let k = 0;
		for (const [id, a] of anchors) {
			const idx = idxById.get(id);
			if (idx === undefined) continue;
			anchorIdx[k] = idx;
			anchorX[k] = a.x;
			anchorY[k] = a.y;
			k++;
		}
	}

	const clusterCount = clusters?.length ?? 0;
	const nodeCluster = new Int32Array(n).fill(-1);
	if (clusters && clusterCount > 0) {
		for (let ci = 0; ci < clusterCount; ci++) {
			for (const memberId of clusters[ci]!.members) {
				const idx = idxById.get(memberId);
				if (idx !== undefined) nodeCluster[idx] = ci;
			}
		}
	}

	const worker = ensureWorker();
	const state = getWorkerState();
	const id = state.nextId++;

	const result = await new Promise<{ px: Float64Array; py: Float64Array }>((resolve, reject) => {
		state.pending.set(id, { resolve, reject });
		worker.ref();
		worker.postMessage(
			{
				id,
				n,
				ticks: 300,
				px,
				py,
				linkSrc,
				linkDst,
				linkDist,
				linkStr,
				linkBias,
				anchorIdx,
				anchorX,
				anchorY,
				retention: ANCHOR_RETENTION,
				chargeStrength: CHARGE_STRENGTH,
				gx: cx,
				gy: cy,
				gStrength: hasCore ? INCREMENTAL_GRAVITY : BOOTSTRAP_GRAVITY,
				nodeCluster,
				clusterCount,
				clusterStrength: clusterCount > 0 ? CLUSTER_PULL_STRENGTH : 0,
			},
			[
				px.buffer,
				py.buffer,
				linkSrc.buffer,
				linkDst.buffer,
				linkDist.buffer,
				linkStr.buffer,
				linkBias.buffer,
				anchorIdx.buffer,
				anchorX.buffer,
				anchorY.buffer,
				nodeCluster.buffer,
			],
		);
	});

	const out = new Map<string, Position>();
	for (let i = 0; i < n; i++) {
		out.set(nodes[i]!.id, { x: result.px[i]!, y: result.py[i]! });
	}
	return out;
}
