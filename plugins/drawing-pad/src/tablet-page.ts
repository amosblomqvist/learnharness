import { paintSegment, paintStroke, paintStrokes, strokeBounds, visibleStrokes, visibleUnderEraser, type Point, type Stroke } from "./strokes.ts";
import { referenceBounds, viewOrigin, type Offset } from "./geometry.ts";
import { ERASER, PEN, UNDO } from "./icons.ts";
import { TabletModel } from "./tablet-model.ts";
import type { TabletEvent, TabletOp } from "./tablet-protocol.ts";

/** The page a tablet (any browser with pointer events) opens. One touch draws and two
 * pan and zoom, until the tablet first sees a pen: from then on only the pen draws and one finger
 * pans. A rubber-tip pen arrives as touch, so it keeps drawing where no other pen is used.
 * Strokes are applied only by the desktop pad; this page shows what the desktop confirms
 * plus its own not-yet-acknowledged strokes. */
const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const viewport = element("viewport"), paper = element("paper"), background = element<HTMLImageElement>("bg"), canvas = element<HTMLCanvasElement>("ink");
const statusBox = element("status"), dot = element("dot");
const penButton = element<HTMLButtonElement>("pen"), eraserButton = element<HTMLButtonElement>("eraser");
const undoButton = element<HTMLButtonElement>("undo"), clearButton = element<HTMLButtonElement>("clear");
penButton.innerHTML = PEN; eraserButton.innerHTML = ERASER; undoButton.innerHTML = UNDO;

const model = new TabletModel();
let pan: Offset = { x: 0, y: 0 }, zoom = 1, tool: "pen" | "eraser" = "pen", online = false, revoked = false, lastPen = -Infinity;
let active: { id: string; stroke: Stroke; sent: number; pointer: number; touch: boolean; at: number; screen: Offset } | undefined;
/** Touches moving the paper, by pointer id, and where paper and touches were when that set last changed. */
const fingers = new Map<number, Offset>();
let grip: { pan: Offset; zoom: number; center: Offset; spread: number } | undefined;
let beforeFingers = { pan, zoom };
/** Width, height and origin are in drawing units, so zoom never reaches the stroke code. */
let view: { width: number; height: number; origin: Offset; left: number; top: number } | undefined;
const MIN_ZOOM = 0.5, MAX_ZOOM = 2; // The desktop limits: ink written closer in would be too small in the sent image.
// Kept per pairing: the path holds the tablet's key, so pairing again starts over.
// Storage can be unavailable (private browsing); a pen is then noticed again after a reload.
const PEN_KEY = "drawing-pad-pen";
let penOnly = false;
try { penOnly = localStorage.getItem(PEN_KEY) === location.pathname; } catch { /* not remembered */ }
function sawPen(): void {
  if (penOnly) return;
  penOnly = true;
  try { localStorage.setItem(PEN_KEY, location.pathname); } catch { /* not remembered */ }
}
let frameRequest: number | undefined, source: EventSource | undefined;
/** What the canvas shows, so a confirmed stroke needs no repaint of the whole drawing. */
let painted: { key: string; strokes: readonly Stroke[] } | undefined;
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(9)), byte => byte.toString(16).padStart(2, "0")).join("");

// ---- outbox: one request at a time, consecutive live batches merged ----
const outbox: TabletOp[] = [];
let pumping = false;
function enqueue(op: TabletOp): void {
  const last = outbox.at(-1);
  if (op.kind === "live" && last?.kind === "live" && last.id === op.id && last.points.length + op.points.length <= 2000) last.points.push(...op.points);
  else outbox.push(op);
  if (!pumping) void pump();
}
// AbortSignal.timeout is missing before Safari 16 and Chrome 103.
function timeout(ms: number): AbortSignal { const controller = new AbortController(); setTimeout(() => controller.abort(), ms); return controller.signal; }
/** Wi-Fi drops single requests (tablet radio sleep, a kept-alive connection closing). The server ignores
 * an id it has already applied, so repeating a request is safe. */
async function send(op: TabletOp): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch("op", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(op), signal: timeout(3000) });
      if (response.status < 500 || attempt === 3) return response;
    } catch (error) { if (attempt === 3) throw error; }
    await new Promise(resolve => setTimeout(resolve, 150 * 2 ** attempt));
  }
}
async function pump(): Promise<void> {
  pumping = true;
  try {
    while (outbox.length) {
      const op = outbox.shift()!;
      const response = await send(op);
      if (response.status === 409) { outbox.length = 0; model.dropPending(); reconnect(); }
      else if (!response.ok) throw new Error(String(response.status));
    }
  } catch { outbox.length = 0; if (model.dropPending()) schedule(); reconnect(); }
  finally { pumping = false; }
}
function sendLive(target: typeof active = active): void {
  if (!target || target.stroke.tool !== "pen" || !model.meta) return;
  const points = target.stroke.points;
  if (points.length <= target.sent) return;
  enqueue({ kind: "live", draftId: model.meta.draftId, id: target.id, reset: target.sent === 0, points: points.slice(target.sent) });
  target.sent = points.length;
}

// ---- rendering ----
// Unlike the desktop sheet this canvas is never read back, so let the tablet keep it on the GPU.
const context = () => canvas.getContext("2d")!;
function layout(): void {
  const meta = model.meta;
  if (!meta) { view = undefined; return; }
  const width = viewport.clientWidth, height = viewport.clientHeight;
  if (!width || !height) { view = undefined; return; }
  const screen = viewOrigin(width, height, pan, meta.anchored), origin = { x: screen.x / zoom, y: screen.y / zoom }, bounds = referenceBounds(meta.width, meta.height);
  paper.style.backgroundColor = meta.backgroundColor;
  background.hidden = !meta.hasBackground;
  const source = model.background ? `bg/${model.background}` : "";
  if (source && background.getAttribute("src") !== source) background.setAttribute("src", source);
  background.style.width = `${meta.width * zoom}px`; background.style.height = `${meta.height * zoom}px`;
  background.style.left = `${(origin.x + bounds.x) * zoom}px`; background.style.top = `${(origin.y + bounds.y) * zoom}px`;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const wide = Math.max(1, Math.round(width * ratio)), high = Math.max(1, Math.round(height * ratio));
  if (canvas.width !== wide) canvas.width = wide;
  if (canvas.height !== high) canvas.height = high;
  const rect = canvas.getBoundingClientRect();
  view = { width: width / zoom, height: height / zoom, origin, left: rect.left, top: rect.top };
}
function render(): void {
  frameRequest = undefined;
  const meta = model.meta;
  const message = revoked ? "This tablet was removed. To pair again, open Settings → Drawing Pad → Set up on your computer."
    : !online ? "Connecting to your computer…" : !meta ? "Open Draw in a LearnHarness session on your computer." : "";
  statusBox.hidden = !message; statusBox.textContent = message;
  paper.hidden = !meta || !online;
  dot.dataset.on = String(online);
  for (const [button, enabled] of [[penButton, !!meta], [eraserButton, !!meta], [undoButton, model.canUndo()], [clearButton, model.canClear()]] as const) button.disabled = !enabled;
  penButton.setAttribute("aria-pressed", String(tool === "pen")); eraserButton.setAttribute("aria-pressed", String(tool === "eraser"));
  if (meta) for (const [name, color] of [["--bg", meta.theme.background], ["--fg", meta.theme.foreground], ["--muted", meta.theme.muted], ["--border", meta.theme.border]] as const)
    document.documentElement.style.setProperty(name, color);
  layout();
  if (!meta || !view) return;
  let visible = visibleStrokes(model.history());
  if (active?.stroke.tool === "eraser") visible = visibleUnderEraser(visible, active.stroke);
  const { origin, width, height } = view;
  const strokes = visible.filter(stroke => {
    const box = strokeBounds(stroke);
    return box.right >= -origin.x && box.left <= -origin.x + width && box.bottom >= -origin.y && box.top <= -origin.y + height;
  });
  const key = [canvas.width, canvas.height, width, height, origin.x, origin.y, meta.color].join("|"), before = painted;
  painted = { key, strokes };
  if (before?.key === key && before.strokes.length <= strokes.length && before.strokes.every((stroke, i) => stroke === strokes[i])) {
    for (const stroke of strokes.slice(before.strokes.length)) paintStroke(context(), stroke, meta.color);
    return;
  }
  paintStrokes(context(), width, height, strokes, meta.color, origin);
  if (active?.stroke.tool === "pen") for (let i = 0; i < active.stroke.points.length; i++)
    paintSegment(context(), active.stroke.points[Math.max(0, i - 1)]!, active.stroke.points[i]!, meta.color);
}
function schedule(): void { if (frameRequest === undefined) frameRequest = requestAnimationFrame(render); }

// ---- input ----
function point(event: PointerEvent): Point {
  if (!view) layout();
  const { left, top, origin } = view!;
  return { x: (event.clientX - left) / zoom - origin.x, y: (event.clientY - top) / zoom - origin.y, pressure: event.pointerType === "pen" && event.pressure > 0 ? event.pressure : 0.5 };
}
function finishStroke(event: PointerEvent | undefined, cancelled: boolean): void {
  const current = active, meta = model.meta;
  if (!current) return;
  active = undefined;
  if (cancelled || !meta) {
    if (current.stroke.tool === "pen" && current.sent > 0 && meta) enqueue({ kind: "live-cancel", draftId: meta.draftId, id: current.id });
    painted = undefined; schedule(); return;
  }
  if (event && event.type === "pointerup" && event.pointerType !== "pen") current.stroke.points.push(point(event));
  sendLive(current);
  enqueue({ kind: "stroke", draftId: meta.draftId, id: current.id, stroke: current.stroke });
  model.addPending(current.id, current.stroke, Date.now());
  // The pen's ink is already on the canvas; a mouse adds its release point, so repaint that.
  if (current.stroke.tool === "pen") painted = event?.pointerType === "pen" && painted ? { ...painted, strokes: [...painted.strokes, current.stroke] } : undefined;
  schedule();
}
// Pointer events do all the work, but iPadOS still runs Scribble, the text loupe and page gestures
// from touch events, and Scribble swallows the start of quick Pencil strokes unless these are cancelled.
for (const name of ["touchstart", "touchmove", "touchend"] as const) canvas.addEventListener(name, event => event.preventDefault(), { passive: false });
document.addEventListener("gesturestart", event => event.preventDefault());
const on = (event: PointerEvent): Offset => ({ x: event.clientX - (view?.left ?? 0), y: event.clientY - (view?.top ?? 0) });
function pose(): { center: Offset; spread: number } {
  const [a, b = a] = [...fingers.values()] as [Offset, Offset?];
  return { center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, spread: Math.hypot(a.x - b.x, a.y - b.y) };
}
/** Restart the movement from here, so adding or lifting a finger never makes the paper jump. */
function regrip(): void { grip = fingers.size ? { pan, zoom, ...pose() } : undefined; }
function addFinger(id: number, at: Offset): void {
  if (!fingers.size) beforeFingers = { pan, zoom };
  fingers.set(id, at); regrip();
}
function moveFingers(): void {
  const meta = model.meta;
  if (!grip || !meta) return;
  const now = pose(), rest = viewOrigin(viewport.clientWidth, viewport.clientHeight, { x: 0, y: 0 }, meta.anchored);
  let next = grip.zoom;
  if (fingers.size > 1 && grip.spread > 0) next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, grip.zoom * now.spread / grip.spread));
  if (Math.abs(next - 1) < 0.04) next = 1; // Easy to get back to the real size.
  // The point of the drawing that was between the fingers stays between them.
  const along = (axis: "x" | "y") => now.center[axis] - (grip!.center[axis] - rest[axis] - grip!.pan[axis]) / grip!.zoom * next - rest[axis];
  pan = { x: along("x"), y: along("y") }; zoom = next;
  schedule();
}
canvas.addEventListener("pointerdown", event => {
  const meta = model.meta, touch = event.pointerType === "touch";
  if (!meta || event.pointerType === "mouse" && event.button !== 0) return;
  event.preventDefault();
  if (event.pointerType === "pen") {
    lastPen = performance.now(); sawPen();
    // Whatever touched first was the writing hand: undo what it did and draw.
    if (fingers.size) { ({ pan, zoom } = beforeFingers); fingers.clear(); regrip(); render(); }
    if (active?.touch) finishStroke(undefined, true);
  }
  // Palm rejection: a palm lands around the pen's strokes.
  if (touch && performance.now() - lastPen < 400) return;
  if (active) {
    // A second finger right after the first means move or zoom, not draw.
    if (!touch || !active.touch || performance.now() - active.at > 300) return;
    const first = active;
    finishStroke(undefined, true); addFinger(first.pointer, first.screen);
  }
  if (touch && (fingers.size || penOnly)) {
    if (fingers.size > 1) return;
    canvas.setPointerCapture(event.pointerId); addFinger(event.pointerId, on(event)); return;
  }
  if (fingers.size) return;
  canvas.setPointerCapture(event.pointerId);
  layout();
  const drawing = tool === "eraser" || (event.buttons & 32) !== 0 ? "eraser" : "pen";
  active = { id: newId(), stroke: { tool: drawing, points: [point(event)] }, sent: 0, pointer: event.pointerId, touch, at: performance.now(), screen: on(event) };
  if (drawing === "pen" && view) paintSegment(context(), active.stroke.points[0]!, active.stroke.points[0]!, meta.color);
  sendLive();
});
canvas.addEventListener("pointermove", event => {
  if (event.pointerType === "pen") lastPen = performance.now(); // Also while it only hovers.
  if (fingers.has(event.pointerId)) { fingers.set(event.pointerId, on(event)); moveFingers(); return; }
  if (!active || active.pointer !== event.pointerId || !model.meta) return;
  active.screen = on(event);
  const samples = event.getCoalescedEvents?.() ?? [];
  for (const sample of samples.length ? samples : [event]) {
    if (sample.pointerType === "pen" && sample.pressure <= 0) continue;
    const next = point(sample), points = active.stroke.points;
    if (active.stroke.tool === "pen" && view) paintSegment(context(), points.at(-1)!, next, model.meta.color);
    points.push(next);
  }
  if (active.stroke.tool === "eraser") schedule(); else requestAnimationFrame(() => sendLive());
});
for (const name of ["pointerup", "pointercancel"] as const) canvas.addEventListener(name, event => {
  if (event.pointerType === "pen") lastPen = performance.now();
  if (fingers.delete(event.pointerId)) { regrip(); return; }
  if (active?.pointer === event.pointerId) finishStroke(event, name === "pointercancel");
});
canvas.addEventListener("lostpointercapture", event => { if (active?.pointer === event.pointerId) finishStroke(event, true); });
canvas.addEventListener("contextmenu", event => event.preventDefault());
const operation = (kind: "undo" | "clear") => { const meta = model.meta; if (meta) enqueue({ kind, draftId: meta.draftId, id: newId() }); };
penButton.addEventListener("click", () => { tool = "pen"; schedule(); });
eraserButton.addEventListener("click", () => { tool = "eraser"; schedule(); });
undoButton.addEventListener("click", () => operation("undo"));
clearButton.addEventListener("click", () => operation("clear"));
new ResizeObserver(schedule).observe(viewport);

// ---- connection ----
function handle(event: TabletEvent): void {
  const applied = model.apply(event);
  if (!applied.ok) { reconnect(); return; }
  if (applied.newDraft) { pan = { x: 0, y: 0 }; zoom = 1; fingers.clear(); regrip(); active = undefined; painted = undefined; }
  schedule();
}
function reconnect(): void {
  source?.close();
  if (revoked) return;
  connect();
}
async function probe(): Promise<void> {
  try {
    const response = await fetch("state", { cache: "no-store" });
    // 429 means a wrong key too: a valid one is never limited.
    if (response.status === 404 || response.status === 429) { revoked = true; source?.close(); schedule(); }
  } catch { /* offline; EventSource keeps retrying */ }
}
function connect(): void {
  const current = source = new EventSource("events");
  // A computer that is asleep or out of reach neither opens nor fails for a long time.
  const slow = setTimeout(() => { if (source === current && current.readyState !== EventSource.OPEN) { online = false; schedule(); } }, 1500);
  current.onopen = () => { clearTimeout(slow); online = true; schedule(); };
  current.onmessage = message => { try { handle(JSON.parse(message.data) as TabletEvent); } catch { reconnect(); } };
  current.onerror = () => {
    online = false; schedule(); void probe();
    // The browser retries by itself, except after an HTTP error.
    if (current.readyState === EventSource.CLOSED) setTimeout(() => { if (source === current) reconnect(); }, 2000);
  };
}
// iPadOS and Android can leave a stream dead without an error after the screen locks or the app is switched.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  fingers.clear(); regrip(); // Their release may have happened while the page was away.
  reconnect();
});
setInterval(() => { if (model.prune(Date.now())) schedule(); }, 2000);
connect();
schedule();
