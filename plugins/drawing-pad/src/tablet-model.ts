import { endsInClear, type Point, type Stroke } from "./strokes.ts";
import type { SheetMeta, TabletEvent } from "./tablet-protocol.ts";

export const PENDING_MAX_AGE_MS = 8000;
export interface PendingStroke { id: string; stroke: Stroke; at: number }
export interface Applied { ok: boolean; newDraft: boolean }
const samePoint = (a: Point, b: Point) => a.x === b.x && a.y === b.y && a.pressure === b.pressure;
const sameStroke = (a: Stroke, b: Stroke) => a.tool === b.tool && a.points.length === b.points.length && a.points.every((point, i) => samePoint(point, b.points[i]!));

/** What the tablet page knows: the desktop's confirmed history plus strokes drawn
 * here that the desktop has not acknowledged yet. Pure, so it is unit tested without a DOM. */
export class TabletModel {
  meta?: SheetMeta;
  background?: string;
  confirmed: Stroke[] = [];
  pending: PendingStroke[] = [];
  private combined?: { confirmed: Stroke[]; pending: PendingStroke[]; history: readonly Stroke[] };

  /** ok is false when the event does not fit the model: reconnect to get a fresh snapshot. */
  apply(event: TabletEvent): Applied {
    if (event.type === "none") {
      const had = !!this.meta;
      this.meta = undefined; this.background = undefined; this.confirmed = []; this.pending = [];
      return { ok: true, newDraft: had };
    }
    if (event.type === "sheet") {
      const newDraft = this.meta?.draftId !== event.meta.draftId;
      // A snapshot already holds everything the desktop accepted; later strokes arrive as deltas.
      this.pending = [];
      this.meta = event.meta; this.confirmed = event.strokes.slice(); this.background = event.background;
      return { ok: true, newDraft };
    }
    if (event.draftId !== this.meta?.draftId) return { ok: true, newDraft: false };
    if (event.from > this.confirmed.length) return { ok: false, newDraft: false };
    // A new array every time: the stroke helpers memoise by history identity and assume it never mutates.
    // An acknowledged stroke keeps the object drawn here, so the page sees nothing new to paint.
    const acked = this.pending.filter(item => event.acks.includes(item.id));
    const tail = event.tail.map(stroke => acked.find(item => sameStroke(item.stroke, stroke))?.stroke ?? stroke);
    const next = [...this.confirmed.slice(0, event.from), ...tail];
    if (next.length !== event.total) return { ok: false, newDraft: false };
    this.confirmed = next;
    if (event.acks.length) this.pending = this.pending.filter(item => !event.acks.includes(item.id));
    return { ok: true, newDraft: false };
  }
  history(): readonly Stroke[] {
    if (!this.pending.length) return this.confirmed;
    const cache = this.combined;
    if (cache && cache.confirmed === this.confirmed && cache.pending === this.pending) return cache.history;
    const history = [...this.confirmed, ...this.pending.map(item => item.stroke)];
    this.combined = { confirmed: this.confirmed, pending: this.pending, history };
    return history;
  }
  addPending(id: string, stroke: Stroke, now: number): void { this.pending = [...this.pending, { id, stroke, at: now }]; }
  dropPending(): boolean { const had = this.pending.length > 0; this.pending = []; return had; }
  /** Strokes whose acknowledgement never came (pad closed, connection lost) must not linger. */
  prune(now: number): boolean {
    const kept = this.pending.filter(item => now - item.at < PENDING_MAX_AGE_MS);
    if (kept.length === this.pending.length) return false;
    this.pending = kept;
    return true;
  }
  canUndo(): boolean { return !!this.meta && this.history().length > 0; }
  canClear(): boolean { const history = this.history(); return !!this.meta && history.length > 0 && !endsInClear(history); }
}
