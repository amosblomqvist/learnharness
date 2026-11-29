/** Greedy label placement for the knowledge graph's HTML label layer.
 *  Group names go first, centred above their cluster, and never stack.
 *  Claim labels follow in priority order, each trying eight spots around
 *  its point and taking the first that stays on screen and overlaps
 *  nothing placed so far and no point. A label with no free spot is hidden,
 *  except a forced one (the selected claim). */

export type Rect = [x0: number, y0: number, x1: number, y1: number];

const overlaps = (a: Rect, b: Rect) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

const CELL = 64;
const POINT_HALF = 7;

/** A uniform grid over screen space: rects are bucketed by the cells they
 *  touch, so a test only looks at nearby rects. */
class Grid {
	private cells = new Map<number, Rect[]>();
	private key(cx: number, cy: number) { return cx * 100003 + cy; }
	private span(r: Rect, f: (k: number) => void) {
		const x0 = Math.floor(r[0] / CELL), x1 = Math.floor(r[2] / CELL);
		const y0 = Math.floor(r[1] / CELL), y1 = Math.floor(r[3] / CELL);
		for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) f(this.key(x, y));
	}
	add(r: Rect) { this.span(r, (k) => { const list = this.cells.get(k); if (list) list.push(r); else this.cells.set(k, [r]); }); }
	hits(r: Rect) {
		let hit = false;
		this.span(r, (k) => { if (!hit && this.cells.get(k)?.some((o) => overlaps(o, r))) hit = true; });
		return hit;
	}
}

export type GroupLabelIn = { key: string; w: number; h: number; cx: number; top: number; opacity: number };
export type GroupLabelOut = { key: string; x: number; y: number; opacity: number; rect: Rect | null };

export function placeGroupLabels(groups: readonly GroupLabelIn[], view: { w: number; h: number }): GroupLabelOut[] {
	const placed: Rect[] = [];
	return groups.map((g) => {
		const x = g.cx - g.w / 2;
		const y = g.top - g.h - 14;
		const rect: Rect = [x - 6, y - 3, x + g.w + 6, y + g.h + 3];
		const offscreen = rect[2] < 0 || rect[0] > view.w || rect[3] < 0 || rect[1] > view.h;
		if (g.opacity <= 0 || offscreen || placed.some((p) => overlaps(p, rect))) return { key: g.key, x, y, opacity: 0, rect: null };
		placed.push(rect);
		return { key: g.key, x, y, opacity: g.opacity, rect };
	});
}

export type ClaimLabelIn = { id: string; x: number; y: number; w: number; h: number; priority: number; force?: boolean };

export function placeClaimLabels(
	items: readonly ClaimLabelIn[],
	obstacles: readonly Rect[],
	points: readonly { x: number; y: number }[],
	view: { w: number; h: number },
	cap = 160,
): Map<string, { x: number; y: number }> {
	const out = new Map<string, { x: number; y: number }>();
	const labels = new Grid();
	const dots = new Grid();
	for (const o of obstacles) labels.add(o);
	for (const p of points) {
		if (p.x < -CELL || p.y < -CELL || p.x > view.w + CELL || p.y > view.h + CELL) continue;
		dots.add([p.x - POINT_HALF, p.y - POINT_HALF, p.x + POINT_HALF, p.y + POINT_HALF]);
	}
	const sorted = [...items].sort((a, b) => (b.force ? 1 : 0) - (a.force ? 1 : 0) || a.priority - b.priority);
	for (const it of sorted) {
		if (out.size >= cap && !it.force) break;
		const { x, y, w, h } = it;
		const g = it.force ? 13 : 10;
		const candidates: [number, number][] = [
			[x + g, y - h / 2], [x - g - w, y - h / 2], [x - w / 2, y - g - h], [x - w / 2, y + g],
			[x + g, y - h + 2], [x + g, y - 2], [x - g - w, y - h + 2], [x - g - w, y - 2],
		];
		let spot: [number, number] | null = null;
		for (const [cx, cy] of candidates) {
			const r: Rect = [cx - 3, cy - 2, cx + w + 3, cy + h + 2];
			if (r[0] < 0 || r[2] > view.w || r[1] < 0 || r[3] > view.h) continue;
			// A point's own box never blocks its label: candidates start `g` px away.
			if (labels.hits(r) || dots.hits(r)) continue;
			spot = [cx, cy];
			break;
		}
		if (!spot && it.force) spot = candidates[0]!;
		if (!spot) continue;
		labels.add([spot[0] - 3, spot[1] - 2, spot[0] + w + 3, spot[1] + h + 2]);
		out.set(it.id, { x: spot[0], y: spot[1] });
	}
	return out;
}
