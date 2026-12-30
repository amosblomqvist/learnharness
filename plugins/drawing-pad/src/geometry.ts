import { strokeWidth, visibleStrokes, type Stroke } from "./strokes.ts";
import type { Translate } from "learnharness-plugin-api";
import { enDefault } from "./i18n-defaults.ts";

export interface Offset { x: number; y: number }
export interface Bounds extends Offset { width: number; height: number }
/** Bound only the export raster, never world geometry or the display camera. */
export function exportRaster(bounds: Bounds, pixelRatio: number, imageScale: number, t: Translate = enDefault): { width: number; height: number } {
  if (![bounds.x, bounds.y, bounds.width, bounds.height, pixelRatio, imageScale].every(Number.isFinite) ||
    bounds.width <= 0 || bounds.height <= 0 || pixelRatio <= 0 || imageScale <= 0 || imageScale > 100) throw new Error(t("capture.boundsCannotExport"));
  const scale = Math.min(pixelRatio * imageScale / 100, 2000 / bounds.width, 2000 / bounds.height);
  return { width: Math.max(1, Math.min(2000, Math.round(bounds.width * scale))),
    height: Math.max(1, Math.min(2000, Math.round(bounds.height * scale))) };
}
/** Room under an anchored question for the zoom buttons: 32px, 12px from the edge
 * and 12px clear of them. */
const ANCHOR_GAP = 56;
/** A camera translation; zoom scales around it. World (0, 0) is shown here and a
 * point lands at origin + zoom * world. A sheet opened for a question anchors the
 * origin near the bottom edge; other blank sheets center it. Neither depends on
 * the question's size, so ink never moves when its picture arrives. */
export function viewOrigin(width: number, height: number, pan: Offset, anchored = false): Offset {
  return { x: width / 2 + pan.x, y: (anchored ? height - ANCHOR_GAP : height / 2) + pan.y };
}
/** The width a question wraps to in a pad this wide, with a 12px margin each side.
 * A wide pad stops at the app's normal question-content width, whatever the window:
 * 46rem column - 2rem outer padding - 2px shell borders - 2rem question padding. */
export function questionWrap(padWidth: number, rootFontSize: number): number {
  return Math.round(Math.max(160, Math.min(42 * rootFontSize - 2, padWidth - 24)));
}
/** The levels the zoom buttons step through. The ends are the camera's limits:
 * capping zoom-in keeps ink written while zoomed in large enough in world units
 * to stay readable in the exported image. */
export const ZOOM_STEPS = [.5, .67, .75, .8, .9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const;
const clampZoom = (zoom: number) => Math.min(ZOOM_STEPS.at(-1)!, Math.max(ZOOM_STEPS[0], zoom));
/** The next zoom step in (direction < 0) or out from any zoom, stepped or not. */
export function zoomStep(zoom: number, direction: number): number {
  return direction < 0 ? ZOOM_STEPS.find(step => step > zoom + 1e-6) ?? ZOOM_STEPS.at(-1)!
    : ZOOM_STEPS.findLast(step => step < zoom - 1e-6) ?? ZOOM_STEPS[0];
}
/** One wheel click, as a natural-log change of zoom (about 10%). */
const CLICK = Math.log(1.1);
/** What one wheel event asks for, as a natural-log change of zoom. */
export function wheelZoom(event: { deltaY: number; deltaMode: number; ctrlKey: boolean; wheelDeltaY?: number }): number {
  const { deltaY, deltaMode, ctrlKey, wheelDeltaY = 0 } = event;
  if (!deltaY) return 0;
  // A trackpad pinch arrives as Ctrl+wheel with deltaY = -100 × ln(finger scale).
  if (ctrlKey && !deltaMode && Math.abs(deltaY) < 50) return -deltaY / 100;
  // A notched wheel gives one even click however far the platform says it went
  // (macOS reports a slow click as about 4 pixels). Chromium reports pixel
  // scrolling with wheelDeltaY = -3 × deltaY; notches break that ratio and are large.
  const notch = deltaMode !== 0 || (Math.abs(wheelDeltaY) >= 50 && Math.abs(wheelDeltaY + 3 * deltaY) > 3);
  return notch ? -Math.sign(deltaY) * CLICK : -deltaY / 100 * CLICK;
}
const CATCH = .05, NEAR = .02;
/** Continuous zoom with a gentle catch at 100%: a change that reaches or passes it
 * stops on it, and the next little pinch or scroll input is used up (`held`)
 * before the zoom moves again. A wheel click is larger and leaves at once. */
export function catchZoom(zoom: number, change: number, held: number): { zoom: number; held: number } {
  if (zoom === 1 && Math.abs(change) < held) return { zoom, held: held - Math.abs(change) };
  const next = clampZoom(zoom * Math.exp(change)), from = Math.log(zoom), to = Math.log(next);
  const arrives = zoom !== 1 && (from * to <= 0 || (Math.abs(to) < NEAR && Math.abs(from) >= NEAR));
  return arrives ? { zoom: 1, held: CATCH } : { zoom: next, held: 0 };
}
/** Zoom to `target` (clamped to the limits), keeping the world point under
 * `cursor` (screen position relative to the unpanned viewOrigin) fixed. */
export function zoomAt(pan: Offset, zoom: number, target: number, cursor: Offset): { pan: Offset; zoom: number } {
  const next = clampZoom(target), ratio = next / zoom;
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
