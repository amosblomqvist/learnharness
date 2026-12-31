import type { Point, Stroke } from "./strokes.ts";

/** Wire types shared by the desktop pad, the plugin backend and the tablet page.
 * Everything that reaches the backend, from a tablet or the desktop pad, is validated here, never trusted.
 * What the backend sends to its own pages is not checked again. */
export const TABLET_DEFAULT_PORT = 47831;
export const MIN_TABLET_PORT = 1024;
export const MAX_TABLET_PORT = 65535;
const MAX_STROKE_POINTS = 50_000;
const MAX_LIVE_POINTS = 2_000;
const MAX_TAIL_STROKES = 100_000;
const COORDINATE_LIMIT = 1_000_000;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** App theme colors for the page around the drawing. */
export interface TabletTheme { background: string; foreground: string; muted: string; border: string }
/** The app's Default dark theme, until the desktop sends its own. */
export const DEFAULT_TABLET_THEME: TabletTheme = { background: "#141414", foreground: "#e6e6e6", muted: "#8d8d8d", border: "#434343" };
/** Every app window numbers its drawings from 1, and all windows receive a tablet's operations. The window
 * is part of the id on the wire, so ink never lands in another window's drawing. Stays a safe integer. */
const WINDOW_UNIT = 2 ** 32;
export const newWindow = () => Math.floor(Math.random() * 2 ** 20);
export const wireDraftId = (window: number, draftId: number) => window * WINDOW_UNIT + draftId;
export const windowOf = (wireId: number) => Math.floor(wireId / WINDOW_UNIT);
export interface SheetMeta {
  /** From wireDraftId. */
  draftId: number;
  /** Reference size in CSS pixels; 0 while no question is shown. */
  width: number;
  height: number;
  pixelRatio: number;
  /** Ink colour and the paper colour that goes with this reference raster. */
  color: string;
  backgroundColor: string;
  hasBackground: boolean;
  /** Opened for a question: the sheet starts at the bottom edge, whether or not the question is shown. */
  anchored: boolean;
  theme: TabletTheme;
}
/** Desktop pad -> backend. Strokes are a splice of the draft's append-only history:
 * keep `from` strokes, then add `tail`; `total` lets the backend detect drift. */
export type PublishMessage =
  | { kind: "none"; window: number }
  | { kind: "sheet"; meta: SheetMeta; revision: number; from: number; tail: Stroke[]; total: number; background?: string; acks: string[] };
/** Backend -> tablet (server-sent events). */
export type TabletEvent =
  | { type: "none" }
  | { type: "sheet"; meta: SheetMeta; revision: number; strokes: Stroke[]; background?: string }
  | { type: "strokes"; draftId: number; revision: number; from: number; tail: Stroke[]; total: number; acks: string[] };
/** Tablet -> backend -> desktop pad. Ink is applied only by the desktop sheet. */
export type TabletOp =
  | { kind: "stroke"; draftId: number; id: string; stroke: Stroke }
  | { kind: "undo" | "clear"; draftId: number; id: string }
  | { kind: "live"; draftId: number; id: string; reset: boolean; points: Point[] }
  | { kind: "live-cancel"; draftId: number; id: string };

export interface TabletDevice { id: string; name: string; createdAt: number; lastSeen: number; connected: boolean }
export interface TabletAddress { label: string; host: string }
export interface TabletStatus {
  enabled: boolean;
  port: number;
  listening: boolean;
  error?: string;
  addresses: TabletAddress[];
  devices: TabletDevice[];
}
export interface TabletPairing { code: string; expiresAt: number; urls: { label: string; url: string }[] }

function record(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${what} must be an object.`);
  return value as Record<string, unknown>;
}
function exactKeys(input: Record<string, unknown>, keys: readonly string[], what: string): void {
  for (const key of Object.keys(input)) if (!keys.includes(key)) throw new Error(`Unexpected field ${key} in ${what}.`);
}
function finite(value: unknown, what: string, limit = COORDINATE_LIMIT): number {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > limit) throw new Error(`${what} must be a finite number.`);
  return value;
}
function count(value: unknown, what: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`${what} must be a non-negative integer.`);
  return value as number;
}
export function parseId(value: unknown): string {
  if (typeof value !== "string" || !ID.test(value)) throw new Error("Invalid id.");
  return value;
}
export function parsePoint(value: unknown): Point {
  const input = record(value, "Point");
  exactKeys(input, ["x", "y", "pressure"], "point");
  const pressure = finite(input.pressure, "pressure", 1);
  if (pressure < 0) throw new Error("pressure must be between 0 and 1.");
  return { x: finite(input.x, "x"), y: finite(input.y, "y"), pressure };
}
/** `clear` entries exist only in desktop history; tablets can only draw or erase. */
export function parseStroke(value: unknown, allowClear = false): Stroke {
  const input = record(value, "Stroke");
  exactKeys(input, ["tool", "points"], "stroke");
  const tool = input.tool;
  if (tool !== "pen" && tool !== "eraser" && !(allowClear && tool === "clear")) throw new Error("Invalid stroke tool.");
  if (!Array.isArray(input.points) || input.points.length > MAX_STROKE_POINTS) throw new Error("Invalid stroke points.");
  if (tool === "clear" ? input.points.length !== 0 : input.points.length === 0) throw new Error("Invalid stroke points.");
  return { tool, points: input.points.map(parsePoint) };
}
export function parseOp(value: unknown): TabletOp {
  const input = record(value, "Operation");
  const draftId = count(input.draftId, "draftId"), id = parseId(input.id);
  switch (input.kind) {
    case "stroke": exactKeys(input, ["kind", "draftId", "id", "stroke"], "operation");
      return { kind: "stroke", draftId, id, stroke: parseStroke(input.stroke) };
    case "undo": case "clear": exactKeys(input, ["kind", "draftId", "id"], "operation");
      return { kind: input.kind, draftId, id };
    case "live": {
      exactKeys(input, ["kind", "draftId", "id", "reset", "points"], "operation");
      if (typeof input.reset !== "boolean" || !Array.isArray(input.points) || input.points.length > MAX_LIVE_POINTS) throw new Error("Invalid live points.");
      return { kind: "live", draftId, id, reset: input.reset, points: input.points.map(parsePoint) };
    }
    case "live-cancel": exactKeys(input, ["kind", "draftId", "id"], "operation");
      return { kind: "live-cancel", draftId, id };
    default: throw new Error("Unknown operation.");
  }
}
function cssColor(value: unknown, what: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 100 || /[;{}<>"'\\]/.test(value)) throw new Error(`${what} is not a safe CSS colour.`);
  return value;
}
function parseTheme(value: unknown): TabletTheme {
  const input = record(value, "Theme");
  exactKeys(input, ["background", "foreground", "muted", "border"], "theme");
  return { background: cssColor(input.background, "background"), foreground: cssColor(input.foreground, "foreground"),
    muted: cssColor(input.muted, "muted"), border: cssColor(input.border, "border") };
}
export function parseMeta(value: unknown): SheetMeta {
  const input = record(value, "Sheet");
  exactKeys(input, ["draftId", "width", "height", "pixelRatio", "color", "backgroundColor", "hasBackground", "anchored", "theme"], "sheet");
  if (typeof input.hasBackground !== "boolean" || typeof input.anchored !== "boolean") throw new Error("Invalid sheet flags.");
  const pixelRatio = finite(input.pixelRatio, "pixelRatio", 16);
  if (pixelRatio <= 0) throw new Error("Invalid pixelRatio.");
  const width = finite(input.width, "width", 100_000), height = finite(input.height, "height", 100_000);
  if (width < 0 || height < 0) throw new Error("Invalid sheet size.");
  return { draftId: count(input.draftId, "draftId"), width, height, pixelRatio, color: cssColor(input.color, "color"),
    backgroundColor: cssColor(input.backgroundColor, "backgroundColor"), hasBackground: input.hasBackground, anchored: input.anchored, theme: parseTheme(input.theme) };
}
const BACKGROUND_PREFIX = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
export function parsePublish(value: unknown): PublishMessage {
  const input = record(value, "Publish message");
  if (input.kind === "none") { exactKeys(input, ["kind", "window"], "publish message"); return { kind: "none", window: count(input.window, "window") }; }
  if (input.kind !== "sheet") throw new Error("Unknown publish message.");
  exactKeys(input, ["kind", "meta", "revision", "from", "tail", "total", "background", "acks"], "publish message");
  if (!Array.isArray(input.tail) || input.tail.length > MAX_TAIL_STROKES || !Array.isArray(input.acks) || input.acks.length > 1000) throw new Error("Invalid publish message.");
  const message: PublishMessage = { kind: "sheet", meta: parseMeta(input.meta), revision: count(input.revision, "revision"),
    from: count(input.from, "from"), tail: input.tail.map(stroke => parseStroke(stroke, true)), total: count(input.total, "total"),
    acks: input.acks.map(parseId) };
  if (input.background !== undefined) {
    if (typeof input.background !== "string" || (input.background !== "" && !BACKGROUND_PREFIX.test(input.background)))
      throw new Error("Invalid background image.");
    message.background = input.background;
  }
  return message;
}
export function parsePort(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < MIN_TABLET_PORT || (value as number) > MAX_TABLET_PORT)
    throw new Error(`Enter a port from ${MIN_TABLET_PORT} to ${MAX_TABLET_PORT}.`);
  return value as number;
}
export function portError(value: unknown): string | undefined {
  try { parsePort(value); return undefined; } catch (error) { return (error as Error).message; }
}
export function parseRevoke(value: unknown): string {
  const input = record(value, "Tablet to remove");
  exactKeys(input, ["id"], "tablet to remove");
  return parseId(input.id);
}
export function parseTabletChange(value: unknown): { enabled?: boolean; port?: number } {
  const input = record(value, "Tablet setting");
  exactKeys(input, ["enabled", "port"], "tablet setting");
  if (Object.keys(input).length === 0) throw new Error("Expected an enabled or port setting.");
  const change: { enabled?: boolean; port?: number } = {};
  if (input.enabled !== undefined) { if (typeof input.enabled !== "boolean") throw new Error("enabled must be a boolean."); change.enabled = input.enabled; }
  if (input.port !== undefined) change.port = parsePort(input.port);
  return change;
}
