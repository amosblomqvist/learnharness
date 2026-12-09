import type { Reference } from "./reference.ts";
import type { Draft } from "./state.ts";

export type Captured = Omit<Draft, "id" | "revision" | "strokes" | "hasInk" | "color">;
/** Recent pictures by session and by what they show and how: the reference,
 * the app palette, the sheet color, the root font size (which sets the
 * reference width) and the pixel ratio, or the frozen size of a repaint.
 * Opening an unchanged question again reuses its picture instead of laying it
 * out again. */
const recent = new Map<string, Captured>();
const RECENT = 8;
export function captureKey(session: string, reference: Reference, palette: string, background: string, frozenSize?: { width: number; height: number; pixelRatio: number }): string {
  return JSON.stringify([session, reference, palette, background, getComputedStyle(document.documentElement).fontSize,
    frozenSize ?? Math.min(window.devicePixelRatio || 1, 2)]);
}
export function recallCapture(key: string): Captured | undefined {
  const captured = recent.get(key);
  if (captured) { recent.delete(key); recent.set(key, captured); }
  return captured;
}
export function rememberCapture(key: string, captured: Captured): void {
  recent.delete(key); recent.set(key, captured);
  for (const old of recent.keys()) { if (recent.size <= RECENT) break; recent.delete(old); }
}
