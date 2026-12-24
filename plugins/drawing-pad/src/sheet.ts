import type { PluginButtonProps, PluginFrontendContext, PluginSessionViewInput, PluginWidgetHandle } from "learnharness-plugin-api";
import { captureBackground } from "./capture.ts";
import { frame } from "./abort.ts";
import { PEN, ERASER, HAND, UNDO, ZOOM_BOX, MINUS, PLUS } from "./icons.ts";
import { referenceFor, mountReference, questionOccurrence } from "./reference.ts";
import { catchZoom, referenceBounds, viewOrigin, wheelZoom, zoomAt, zoomStep, ZOOM_STEPS, type Offset } from "./geometry.ts";
import { paintSegment, paintStroke, paintStrokes, strokeBounds, visibleStrokes, visibleUnderEraser, type Point, type Stroke } from "./strokes.ts";
import type { PublishReason, SessionSheet, Sheets } from "./state.ts";
import { appPalette } from "./theme.ts";

export interface MountedSheet {
  flush(): void;
  dispose(): void;
  canUseEditingShortcuts(): boolean;
  canUndo(): boolean;
  undo(): void;
  togglePenEraser(): void;
  selectHand(): void;
  zoomOut(): void;
  zoomIn(): void;
  resetZoom(): void;
  toggleBoxZoom(): void;
}
export function mountSheet(container: HTMLElement, ctx: PluginFrontendContext, sheets: Sheets, state: SessionSheet,
  input: PluginSessionViewInput, signal: AbortSignal, toggleQuestion: () => Promise<void>): MountedSheet {
  const root = document.createElement("div"); root.className = "drawing-pad-root";
  const toolbar = document.createElement("div"); toolbar.className = "drawing-pad-tools";
  toolbar.setAttribute("role", "group");
  const viewport = document.createElement("div"); viewport.className = "drawing-pad-viewport";
  viewport.tabIndex = -1; viewport.dataset.pluginInitialFocus = "";
  viewport.setAttribute("role", "group"); viewport.setAttribute("aria-label", "Drawing sheet");
  const paper = document.createElement("div"); paper.className = "drawing-pad-paper";
  const background = document.createElement("img"); background.alt = "Frozen question reference";
  background.className = "drawing-pad-background"; background.draggable = false;
  const canvas = document.createElement("canvas"); canvas.className = "drawing-pad-ink";
  canvas.setAttribute("aria-label", "Draw with a mouse or pen; pan with Hand or a right mouse drag");
  const status = document.createElement("div"); status.className = "drawing-pad-status"; status.setAttribute("role", "status");
  const zoomBox = document.createElement("div"); zoomBox.className = "drawing-pad-box"; zoomBox.hidden = true;
  const zoomControls = document.createElement("div"); zoomControls.className = "drawing-pad-zoom";
  zoomControls.setAttribute("role", "group"); zoomControls.setAttribute("aria-label", "Zoom");
  paper.append(background, canvas, zoomBox); viewport.append(paper, status); root.append(toolbar, viewport, zoomControls); container.append(root);
  const buttons: PluginWidgetHandle<PluginButtonProps>[] = [];
  let disposed = false, active: Stroke | undefined, activeDraftId: number | undefined;
  let pointerId: number | undefined;
  let panDrag: { x: number; y: number; pan: SessionSheet["pan"]; rightButton: boolean } | undefined;
  /** The box being drawn with Box zoom, in client coordinates. */
  let boxDrag: { x0: number; y0: number; x1: number; y1: number } | undefined;
  /** Input still to use up before a zoom caught at 100% moves again. */
  let held = 0;
  let preparation: AbortController | undefined;
  /** Only a mount that found no sheet makes one, from the input it was opened with. */
  let opening = !state.draft;
  /** The sheet and palette whose question could not be rendered, so it is not retried in a loop. */
  let failed: { key: string; message: string } | undefined;
  const renderKey = () => `${state.draft?.id}:${state.draft?.palette}`;
  /** The question is wanted on screen and has no picture yet. It never blocks drawing. */
  const questionMissing = () => sheets.showQuestion && !!state.draft?.reference && !state.draft.background;
  // The first call fixes the context attributes. Keep this canvas CPU-backed:
  // an accelerated canvas made pan and erase frame times worse in device tests.
  let ink: CanvasRenderingContext2D | undefined;
  const inkContext = () => {
    ink ??= canvas.getContext("2d", { willReadFrequently: true }) ?? undefined;
    if (!ink) throw new Error("Could not create the drawing canvas.");
    return ink;
  };
  let view: { width: number; height: number; pixelRatio: number; origin: { x: number; y: number }; zoom: number } | undefined;
  let geometry: { left: number; top: number; originX: number; originY: number; zoom: number } | undefined;
  // What the canvas shows: `visible` (committed strokes, minus any under a live
  // eraser) painted for this draft, color, origin, zoom and bitmap size, plus the
  // live pen stroke `livePainted`, whose segments are drawn as they arrive.
  let painted: { draftId: number; color: string; originX: number; originY: number; zoom: number;
    pixelsWide: number; pixelsHigh: number; visible: readonly Stroke[] } | undefined;
  let livePainted: Stroke | undefined;
  let inkFrame: number | undefined;
  const toolButton = (label: string, onClick: () => void, icon?: string, parent: HTMLElement = toolbar, title = label) => {
    const target = document.createElement("span"); target.dataset.tool = label; parent.append(target);
    const handle = ctx.ui.mountButton(target, { label, title, onClick, variant: "outline", size: icon ? "icon-sm" : "sm",
      ...(icon ? { icon, iconOnly: true } : {}) }, { signal });
    buttons.push(handle); return handle;
  };
  const pen = toolButton("Pen", () => sheets.setTool(state, "pen"), PEN);
  const eraser = toolButton("Eraser", () => sheets.setTool(state, "eraser"), ERASER);
  const hand = toolButton("Hand", () => sheets.setTool(state, "hand"), HAND);
  const boxZoom = toolButton("Box zoom", () => toggleBoxZoom(), ZOOM_BOX);
  const commitHistory = (strokes: Stroke[]) => sheets.update(state, strokes);
  const editable = () => !disposed && !signal.aborted && !!state.draft && pointerId === undefined;
  const canUseEditingShortcuts = () => {
    if (!editable()) return false;
    const focused = document.activeElement;
    return focused instanceof HTMLElement && root.contains(focused) && !focused.isContentEditable &&
      !focused.closest('input,textarea,select,[role="textbox"],[role="combobox"]');
  };
  const canUndo = () => editable() && !!state.draft?.strokes.length;
  const canClear = () => editable() && sheets.canClear(state);
  const undoHistory = () => { if (canUndo()) commitHistory(state.draft!.strokes.slice(0, -1)); };
  const togglePenEraser = () => { if (editable()) sheets.setTool(state, state.tool === "pen" ? "eraser" : "pen"); };
  const selectHand = () => { if (editable()) sheets.setTool(state, "hand"); };
  const toggleBoxZoom = () => { if (editable()) sheets.toggleBoxZoom(state); };
  /** A client position relative to the unpanned origin, which zoomAt works in. */
  const fromOrigin = (clientX: number, clientY: number): Offset => {
    const rect = canvas.getBoundingClientRect(), base = viewOrigin(rect.width, rect.height, { x: 0, y: 0 }, state.draft!.anchored);
    return { x: clientX - rect.left - base.x, y: clientY - rect.top - base.y };
  };
  const zoomTo = (target: number, cursor: Offset) => {
    const next = zoomAt(state.pan, state.zoom, target, cursor);
    if (next.zoom !== state.zoom) sheets.setCamera(state, next.pan, next.zoom);
  };
  /** The buttons zoom around the middle of the view. */
  const zoomFromMiddle = (target: () => number) => () => {
    if (!editable()) return;
    const rect = canvas.getBoundingClientRect();
    held = 0; zoomTo(target(), fromOrigin(rect.left + rect.width / 2, rect.top + rect.height / 2));
  };
  // Undo disables itself once the history is empty and Clear right after a
  // Clear, which drops their focus; move it to the sheet then so its shortcuts still work.
  const refocus = (action: () => void, disabled: () => boolean) => () => { action(); if (disabled()) viewport.focus({ preventScroll: true }); };
  const undo = toolButton("Undo", refocus(undoHistory, () => !canUndo()), UNDO);
  const clear = toolButton("Clear", refocus(() => { if (canClear()) sheets.clear(state); }, () => !canClear()));
  // The label names what pressing it does, so the current state needs no other cue.
  const questionLabel = () => sheets.showQuestion ? "Hide question" : "Show question";
  const question = toolButton(questionLabel(), () => toggleQuestion());
  const zoomLimit = (step: number) => !state.draft || (step < 0 ? state.zoom >= ZOOM_STEPS.at(-1)! : state.zoom <= ZOOM_STEPS[0]);
  const zoomOut = zoomFromMiddle(() => zoomStep(state.zoom, 1)), zoomIn = zoomFromMiddle(() => zoomStep(state.zoom, -1));
  const resetZoom = zoomFromMiddle(() => 1);
  const outButton = toolButton("Zoom out", refocus(zoomOut, () => zoomLimit(1)), MINUS, zoomControls);
  const levelButton = toolButton("100%", resetZoom, undefined, zoomControls, "Reset zoom to 100%");
  const inButton = toolButton("Zoom in", refocus(zoomIn, () => zoomLimit(-1)), PLUS, zoomControls);
  const sent = new Map<PluginWidgetHandle<PluginButtonProps>, Partial<PluginButtonProps>>();
  const setButton = (handle: PluginWidgetHandle<PluginButtonProps>,
    props: Partial<Pick<PluginButtonProps, "variant" | "disabled" | "label" | "title">>) => {
    const last = sent.get(handle);
    if (last && last.variant === props.variant && last.disabled === props.disabled && last.label === props.label) return;
    sent.set(handle, { ...last, ...props }); handle.update(props);
  };
  const renderZoom = () => {
    if (disposed) return;
    zoomControls.hidden = !state.draft;
    setButton(outButton, { disabled: zoomLimit(1) });
    setButton(levelButton, { label: `${Math.round(state.zoom * 100)}%`, disabled: !state.draft });
    setButton(inButton, { disabled: zoomLimit(-1) });
  };
  const renderChrome = () => {
    if (disposed) return;
    const draft = state.draft;
    toolbar.setAttribute("aria-label", `Drawing tools. ${{ pen: "Pen", eraser: "Eraser", hand: "Hand", zoom: "Box zoom" }[state.tool]} selected.`);
    setButton(pen, { variant: state.tool === "pen" ? "secondary" : "outline", disabled: !draft });
    setButton(eraser, { variant: state.tool === "eraser" ? "secondary" : "outline", disabled: !draft });
    setButton(hand, { variant: state.tool === "hand" ? "secondary" : "outline", disabled: !draft });
    setButton(boxZoom, { variant: state.tool === "zoom" ? "secondary" : "outline", disabled: !draft });
    renderZoom();
    setButton(undo, { disabled: !canUndo() });
    setButton(clear, { disabled: !canClear() });
    setButton(question, { label: questionLabel(), title: questionLabel() });
    canvas.style.cursor = panDrag ? "grabbing" : state.tool === "hand" ? "grab" : state.tool === "zoom" ? "zoom-in" : "default";
    const error = (!draft || questionMissing()) && failed?.key === renderKey() ? failed.message : undefined;
    status.hidden = draft ? !questionMissing() : !opening;
    status.setAttribute("role", error ? "alert" : "status");
    status.textContent = error ?? (!draft ? "Preparing drawing sheet…" : questionMissing() ? "Preparing the question…" : "");
    paper.hidden = !draft;
  };
  const layout = (): boolean => {
    const draft = state.draft;
    if (disposed || !draft) return false;
    // Keep the previous raster and its ink readable until the new palette
    // is ready to replace them together.
    paper.style.backgroundColor = draft.backgroundColor;
    const width = viewport.clientWidth, height = viewport.clientHeight;
    if (!width || !height) { view = undefined; return false; }
    const origin = viewOrigin(width, height, state.pan, draft.anchored), bounds = referenceBounds(draft.width, draft.height), zoom = state.zoom;
    background.hidden = !sheets.showQuestion || !draft.background;
    if (draft.background && background.getAttribute("src") !== draft.background) background.src = draft.background;
    background.style.width = `${draft.width * zoom}px`; background.style.height = `${draft.height * zoom}px`;
    background.style.left = `${origin.x + bounds.x * zoom}px`; background.style.top = `${origin.y + bounds.y * zoom}px`;
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    const pixelsWide = Math.max(1, Math.round(width * pixelRatio)), pixelsHigh = Math.max(1, Math.round(height * pixelRatio));
    let changed = !view || view.width !== width || view.height !== height || view.origin.x !== origin.x || view.origin.y !== origin.y || view.zoom !== zoom;
    if (canvas.width !== pixelsWide) { canvas.width = pixelsWide; changed = true; }
    if (canvas.height !== pixelsHigh) { canvas.height = pixelsHigh; changed = true; }
    view = { width, height, pixelRatio, origin, zoom };
    if (changed) geometry = undefined;
    return changed;
  };
  const inView = (stroke: Stroke) => {
    const { origin, zoom, width, height } = view!, box = strokeBounds(stroke), left = -origin.x / zoom, top = -origin.y / zoom;
    return box.right >= left && box.left <= left + width / zoom && box.bottom >= top && box.top <= top + height / zoom;
  };
  /** Bring the canvas to the current draft with the least painting: nothing
   * when it already shows the target, just the appended strokes when the
   * target extends what is shown, otherwise one full repaint. */
  const syncInk = () => {
    const draft = state.draft;
    if (disposed || !draft || !view) return;
    // A density-only monitor change need not resize the CSS content box.
    // Reconcile on ordinary input, but leave unchanged gestures incremental.
    if (view.pixelRatio !== Math.min(window.devicePixelRatio || 1, 2)) { layout(); if (!view) return; }
    const live = active && activeDraftId === draft.id ? active : undefined;
    let target = visibleStrokes(draft.strokes);
    if (live?.tool === "eraser") target = visibleUnderEraser(target, live);
    const context = inkContext();
    // A lost context has no usable bitmap or world transform. Keep collecting
    // input, but never remember failed paint commands as a current display.
    if (context.isContextLost()) { painted = undefined; livePainted = undefined; return; }
    if (painted && painted.draftId === draft.id && painted.color === draft.color && painted.originX === view.origin.x &&
      painted.originY === view.origin.y && painted.zoom === view.zoom && painted.pixelsWide === canvas.width && painted.pixelsHigh === canvas.height) {
      if (target === painted.visible) return;
      const shown = painted.visible;
      let prefix = shown.length <= target.length;
      for (let i = 0; prefix && i < shown.length; i++) prefix = shown[i] === target[i];
      const appended = prefix ? target.slice(shown.length) : [];
      // Appended strokes go on top of everything shown, including the live
      // stroke, so with a live stroke on the canvas the only appendable stroke
      // is that live stroke itself (just committed, already drawn).
      if (prefix && (!livePainted || !appended.length || (appended.length === 1 && appended[0] === livePainted))) {
        for (const stroke of appended) if (stroke !== livePainted) paintStroke(context, stroke, draft.color);
        painted.visible = target;
        return;
      }
    }
    // paintStrokes leaves this transform set for incremental painting; a canvas
    // resize resets it, and always lands here through the size check above.
    paintStrokes(context, view!.width, view!.height, target.filter(inView), draft.color, view!.origin, view!.zoom);
    painted = { draftId: draft.id, color: draft.color, originX: view.origin.x, originY: view.origin.y, zoom: view.zoom,
      pixelsWide: canvas.width, pixelsHigh: canvas.height, visible: target };
    if (live?.tool === "pen") { paintStroke(context, live, draft.color); livePainted = live; }
    else livePainted = undefined;
  };
  const cancelInk = () => { if (inkFrame !== undefined) { cancelAnimationFrame(inkFrame); inkFrame = undefined; } };
  const scheduleInk = () => {
    if (disposed || inkFrame !== undefined) return;
    inkFrame = requestAnimationFrame(() => { inkFrame = undefined; layout(); syncInk(); });
  };
  /** Discrete events apply a pending frame now, so state read right after them is current. */
  const applyScheduledInk = () => { if (inkFrame !== undefined) { cancelInk(); layout(); syncInk(); } };
  const render = () => {
    if (disposed) return;
    cancelInk(); renderChrome(); layout(); syncInk();
  };
  const measure = () => {
    const rect = canvas.getBoundingClientRect(), origin = viewOrigin(rect.width, rect.height, state.pan, state.draft!.anchored);
    return geometry = { left: rect.left, top: rect.top, originX: origin.x, originY: origin.y, zoom: state.zoom };
  };
  const point = (event: PointerEvent): Point => {
    const at = geometry ?? measure();
    return { x: (event.clientX - at.left - at.originX) / at.zoom, y: (event.clientY - at.top - at.originY) / at.zoom,
      pressure: event.pointerType === "pen" && event.pressure > 0 ? event.pressure : 0.5 };
  };
  const flush = () => {
    const stroke = active, id = activeDraftId;
    active = undefined; activeDraftId = undefined; panDrag = undefined; boxDrag = undefined; zoomBox.hidden = true;
    const draft = state.draft;
    if (stroke && draft && draft.id === id) commitHistory([...draft.strokes, stroke]);
    // A discarded live stroke is still on the canvas: the next sync repaints.
    else if (stroke && stroke === livePainted) painted = undefined;
    livePainted = undefined;
  };
  const start = (event: PointerEvent) => {
    if (!state.draft || state.tool === "hand" || state.tool === "zoom") return;
    applyScheduledInk(); syncInk();
    activeDraftId = state.draft.id;
    active = { tool: (event.buttons & 32) !== 0 ? "eraser" : state.tool, points: [point(event)] };
    if (active.tool === "pen" && painted && view) {
      // The dot a full repaint would draw for point 0.
      paintSegment(inkContext(), active.points[0]!, active.points[0]!, state.draft.color); livePainted = active;
    }
    else if (active.tool === "eraser") syncInk();
    renderChrome();
  };
  const drawBox = (event: PointerEvent) => {
    const rect = canvas.getBoundingClientRect(), box = boxDrag!;
    box.x1 = Math.min(rect.right, Math.max(rect.left, event.clientX)); box.y1 = Math.min(rect.bottom, Math.max(rect.top, event.clientY));
    zoomBox.style.left = `${Math.min(box.x0, box.x1) - rect.left}px`; zoomBox.style.top = `${Math.min(box.y0, box.y1) - rect.top}px`;
    zoomBox.style.width = `${Math.abs(box.x1 - box.x0)}px`; zoomBox.style.height = `${Math.abs(box.y1 - box.y0)}px`;
    zoomBox.hidden = false;
  };
  /** Fill the view with the box without stretching it, as far as the zoom limit
   * allows; a tap zooms one step in where it landed. */
  const zoomToBox = ({ x0, y0, x1, y1 }: NonNullable<typeof boxDrag>) => {
    if (!state.draft) return;
    const rect = canvas.getBoundingClientRect(), width = Math.abs(x1 - x0), height = Math.abs(y1 - y0);
    const x = (x0 + x1) / 2, y = (y0 + y1) / 2, cursor = fromOrigin(x, y);
    held = 0;
    if (width < 8 && height < 8) zoomTo(zoomStep(state.zoom, -1), cursor);
    else {
      const next = zoomAt(state.pan, state.zoom, state.zoom * Math.min(rect.width / width, rect.height / height), cursor);
      sheets.setCamera(state, { x: next.pan.x + rect.left + rect.width / 2 - x, y: next.pan.y + rect.top + rect.height / 2 - y }, next.zoom);
    }
    sheets.toggleBoxZoom(state);
  };
  const down = (event: PointerEvent) => {
    const rightButton = event.pointerType === "mouse" && event.button === 2;
    if (!state.draft || pointerId !== undefined || event.pointerType === "touch" ||
      (event.pointerType !== "pen" && event.button !== 0 && !rightButton)) return;
    event.preventDefault(); viewport.focus({ preventScroll: true });
    // Snapshot each button before locking the gesture: after Clear, Undo is
    // available but Clear is not. Pressure gaps may commit ink before release.
    toolbar.toggleAttribute("data-undo-gesture-lock", canUndo());
    toolbar.toggleAttribute("data-clear-gesture-lock", canClear());
    pointerId = event.pointerId; canvas.setPointerCapture(event.pointerId);
    if (rightButton || state.tool === "hand") {
      panDrag = { x: event.clientX, y: event.clientY, pan: state.pan, rightButton }; render();
    }
    else if (state.tool === "zoom") {
      boxDrag = { x0: event.clientX, y0: event.clientY, x1: event.clientX, y1: event.clientY }; renderChrome();
    }
    else if (event.pointerType !== "pen" || event.pressure > 0) { measure(); start(event); }
    else renderChrome();
  };
  const move = (event: PointerEvent) => {
    if (!state.draft || pointerId !== event.pointerId) return;
    if (panDrag) {
      // Releasing Right while another mouse button is held emits pointermove,
      // not pointerup. End this gesture before any unheld movement can pan.
      if (panDrag.rightButton && (event.buttons & 2) === 0) { finish(event); return; }
      if (event.pointerType !== "pen" || event.pressure > 0) sheets.setCamera(state,
        { x: panDrag.pan.x + event.clientX - panDrag.x, y: panDrag.pan.y + event.clientY - panDrag.y });
      return;
    }
    if (boxDrag) { if (event.pointerType !== "pen" || event.pressure > 0) drawBox(event); return; }
    if (state.tool === "hand" || state.tool === "zoom") return;
    const coalesced = event.getCoalescedEvents?.() ?? [];
    for (const sample of coalesced.length ? coalesced : [event]) {
      if (sample.pointerType === "pen" && sample.pressure <= 0) { flush(); continue; }
      const nextTool = (sample.buttons & 32) !== 0 ? "eraser" : state.tool;
      if (active && active.tool !== nextTool) flush();
      if (!active) { start(sample); continue; }
      const next = point(sample);
      if (active.tool === "pen" && active === livePainted) paintSegment(inkContext(), active.points.at(-1)!, next, state.draft.color);
      active.points.push(next);
    }
    const draft = state.draft;
    if (draft && active?.tool === "eraser") scheduleInk();
  };
  const finish = (event: PointerEvent) => {
    if (pointerId !== event.pointerId) return;
    if (panDrag && event.type === "pointerup" && event.pointerType !== "pen") sheets.setCamera(state,
      { x: panDrag.pan.x + event.clientX - panDrag.x, y: panDrag.pan.y + event.clientY - panDrag.y });
    if (active && event.type === "pointerup" && event.pointerType !== "pen") {
      const next = point(event);
      // This final segment is otherwise drawn only by a full repaint.
      if (active.tool === "pen" && active === livePainted && state.draft) paintSegment(inkContext(), active.points.at(-1)!, next, state.draft.color);
      active.points.push(next);
    }
    if (boxDrag && event.type === "pointerup" && event.pointerType !== "pen") drawBox(event);
    // A cancelled box zooms nothing.
    const box = event.type === "pointerup" ? boxDrag : undefined;
    flush(); pointerId = undefined;
    toolbar.removeAttribute("data-undo-gesture-lock");
    toolbar.removeAttribute("data-clear-gesture-lock");
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    if (box) zoomToBox(box);
    applyScheduledInk(); renderChrome(); syncInk();
  };
  // Context restoration resets both pixels and drawing state without changing
  // our draft/viewport keys. Reconstruct committed ink and any active gesture.
  // Do not preventDefault on loss: the browser owns automatic restoration.
  canvas.addEventListener("contextlost", () => { painted = undefined; livePainted = undefined; }, { signal });
  canvas.addEventListener("contextrestored", render, { signal });
  canvas.addEventListener("pointerdown", down, { signal });
  canvas.addEventListener("pointermove", move, { signal });
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"] as const) canvas.addEventListener(name, finish, { signal });
  canvas.addEventListener("contextmenu", event => event.preventDefault(), { signal });
  viewport.addEventListener("wheel", event => {
    event.preventDefault();
    if (!editable()) return;
    const change = wheelZoom(event as WheelEvent & { wheelDeltaY?: number });
    if (!change) return;
    const next = catchZoom(state.zoom, change, held); held = next.held;
    zoomTo(next.zoom, fromOrigin(event.clientX, event.clientY));
  }, { signal, passive: false });
  const changed = (reason: PublishReason) => {
    if (disposed) return;
    if (reason === "tool") { applyScheduledInk(); renderChrome(); syncInk(); }
    // Reference image and ink move together, in the same frame.
    else if (reason === "camera") { geometry = undefined; renderZoom(); scheduleInk(); }
    else if (reason === "ink") { applyScheduledInk(); renderChrome(); syncInk(); }
    else {
      // Turning the question off and on again retries a failed render.
      if (!sheets.showQuestion) failed = undefined;
      render(); prepare();
    }
  };
  const visible = () => viewport.clientWidth > 0 && viewport.clientHeight > 0 && !viewport.closest("[hidden], [inert]");
  // Hiding a panel can retain full-size contents for motion, so a resize
  // alone cannot tell us when to cancel (or resume) preparation.
  const visibility = new MutationObserver(records => {
    if (records.some(({ target }) => target.contains(viewport))) prepare();
  });
  visibility.observe(root.ownerDocument.documentElement, { subtree: true, attributes: true, attributeFilter: ["hidden", "inert"] });
  /** A new sheet opens blank at once; a wanted question is then rendered into it. */
  function prepare() {
    if (state.draft) opening = false;
    // A stale palette is repainted first, which publishes the sheet again.
    const wanted = failed?.key !== renderKey() &&
      (state.draft ? questionMissing() && state.draft.palette === appPalette().key : opening);
    if (disposed || signal.aborted || !wanted || !visible()) { preparation?.abort(); return; }
    if (preparation) return;
    const attempt = preparation = new AbortController();
    const captureSignal = AbortSignal.any([signal, attempt.signal]);
    void (async () => {
      let reference: HTMLElement | undefined, referenceMount: ReturnType<typeof mountReference> | undefined;
      let key: string | undefined;
      try {
        await frame(captureSignal);
        captureSignal.throwIfAborted();
        if (!visible()) return;
        const draft = state.draft;
        if (!draft) {
          const content = referenceFor(input);
          sheets.create(state, { background: "", backgroundColor: getComputedStyle(root).backgroundColor, width: 0, height: 0,
            pixelRatio: Math.min(window.devicePixelRatio || 1, 2), reference: content, question: content && questionOccurrence(input),
            palette: appPalette().key });
          return;
        }
        if (!draft.reference || !draft.palette) return;
        key = renderKey();
        reference = document.createElement("div"); reference.className = "drawing-pad-reference";
        // Match the native question-content width independently of the viewport.
        reference.setAttribute("aria-hidden", "true");
        root.append(reference);
        referenceMount = mountReference(reference, ctx, draft.reference, captureSignal);
        const picture = await captureBackground(reference, referenceMount.slots, viewport.clientWidth, viewport.clientHeight,
          draft.backgroundColor, captureSignal);
        if (!visible() || captureSignal.aborted || draft.palette !== appPalette().key) return;
        sheets.setQuestion(state, draft.id, draft.palette, picture);
      } catch (error) {
        if (!captureSignal.aborted && visible()) {
          failed = { key: key ?? renderKey(), message: `Could not prepare the question. ${error instanceof Error ? error.message : ""} Turn Show question off and on to try again.` };
          renderChrome();
        }
      } finally {
        referenceMount?.dispose(); reference?.remove(); preparation = undefined;
        prepare();
      }
    })();
  }
  const unsubscribe = sheets.onChange(changed);
  const resize = new ResizeObserver(() => { render(); prepare(); }); resize.observe(viewport);
  const dispose = () => {
    if (disposed) return;
    disposed = true; preparation?.abort(); flush(); pointerId = undefined; cancelInk();
    unsubscribe(); resize.disconnect(); visibility.disconnect();
    for (const button of buttons) button.dispose();
    signal.removeEventListener("abort", dispose); root.remove();
  };
  signal.addEventListener("abort", dispose, { once: true });
  render(); prepare();
  return { flush, dispose, canUseEditingShortcuts, canUndo, undo: undoHistory, togglePenEraser, selectHand,
    zoomOut, zoomIn, resetZoom, toggleBoxZoom };
}
