import { strokeWidth, visibleStrokes, type Stroke } from "./strokes.ts";

export interface Offset { x: number; y: number }
export interface Bounds extends Offset { width: number; height: number }
/** Bound only the export raster, never world geometry or the display camera. */
export function exportRaster(bounds: Bounds, pixelRatio: number, imageScale: number): { width: number; height: number } {
  if (![bounds.x, bounds.y, bounds.width, bounds.height, pixelRatio, imageScale].every(Number.isFinite) ||
    bounds.width <= 0 || bounds.height <= 0 || pixelRatio <= 0 || imageScale <= 0 || imageScale > 100) throw new Error("The drawing bounds cannot be exported. Your drawing has been kept.");
  const scale = Math.min(pixelRatio * imageScale / 100, 2000 / bounds.width, 2000 / bounds.height);
  return { width: Math.max(1, Math.min(2000, Math.round(bounds.width * scale))),
    height: Math.max(1, Math.min(2000, Math.round(bounds.height * scale))) };
}
/** Where world (0, 0) sits on screen; a point lands at origin + zoom * world. A
 * sheet opened for a question anchors the origin 24px above the bottom edge; other
 * blank sheets center it. Neither depends on the question's size, so ink never
 * moves when its picture arrives. */
export function viewOrigin(width: number, height: number, pan: Offset, anchored = false): Offset {
  return { x: width / 2 + pan.x, y: (anchored ? height - 24 : height / 2) + pan.y };
}
/** Camera zoom levels, one per wheel notch, always passing through 100%.
 * Capping zoom-in keeps ink written while zoomed in large enough in world
 * units to stay readable in the exported image. */
export const ZOOM_STEPS = [.5, .67, .75, .8, .9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const;
/** The next zoom step in (direction < 0) or out from any zoom, stepped or not. */
export function zoomStep(zoom: number, direction: number): number {
  return direction < 0 ? ZOOM_STEPS.find(step => step > zoom + 1e-6) ?? ZOOM_STEPS.at(-1)!
    : ZOOM_STEPS.findLast(step => step < zoom - 1e-6) ?? ZOOM_STEPS[0];
}
/** A zoom within 2% of a step, snapped onto it; any other zoom unchanged. */
export function snapZoom(zoom: number): number {
  return ZOOM_STEPS.find(step => Math.abs(zoom / step - 1) < .02) ?? zoom;
}
/** Zoom to `target` (clamped to the step range), keeping the world point under
 * `cursor` (screen position relative to the unpanned viewOrigin) fixed. */
export function zoomAt(pan: Offset, zoom: number, target: number, cursor: Offset): { pan: Offset; zoom: number } {
  const next = Math.min(ZOOM_STEPS.at(-1)!, Math.max(ZOOM_STEPS[0], target));
  const ratio = next / zoom;
  return { zoom: next, pan: { x: cursor.x - (cursor.x - pan.x) * ratio, y: cursor.y - (cursor.y - pan.y) * ratio } };
}
/** A reference sits centered on top of the world origin. */
export function referenceBounds(width: number, height: number): Bounds {
  return { x: -width / 2, y: -height, width, height };
}
/** Includes round caps and each pressure-dependent segment's full painted extent. */
export function inkBounds(history: readonly Stroke[]): Bounds | undefined {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const stroke of visibleStrokes(history)) {
    for (let i = 0; i < stroke.points.length; i++) {
      const a = stroke.points[Math.max(0, i - 1)]!, b = stroke.points[i]!;
      const radius = strokeWidth(a, b) / 2;
      left = Math.min(left, a.x - radius, b.x - radius); top = Math.min(top, a.y - radius, b.y - radius);
      right = Math.max(right, a.x + radius, b.x + radius); bottom = Math.max(bottom, a.y + radius, b.y + radius);
    }
  }
  return left === Infinity ? undefined : { x: left, y: top, width: right - left, height: bottom - top };
}
/** Independent of camera, viewport, and erased history. Reuse the existing 24px margin. */
export function exportBounds(width: number, height: number, history: readonly Stroke[], padding = 24): Bounds | undefined {
  const ink = inkBounds(history);
  if (!ink) return undefined;
  const reference = referenceBounds(width, height);
  const hasReference = width > 0 && height > 0;
  const x = Math.floor(Math.min(ink.x, hasReference ? reference.x : ink.x) - padding);
  const y = Math.floor(Math.min(ink.y, hasReference ? reference.y : ink.y) - padding);
  const right = Math.ceil(Math.max(ink.x + ink.width, hasReference ? reference.x + width : ink.x + ink.width) + padding);
  const bottom = Math.ceil(Math.max(ink.y + ink.height, hasReference ? reference.y + height : ink.y + ink.height) + padding);
  return { x, y, width: right - x, height: bottom - y };
}
