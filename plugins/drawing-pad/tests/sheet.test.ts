import assert from "node:assert/strict";
import { it } from "node:test";
import type { PluginButtonProps, PluginFrontendContext } from "learnharness-plugin-api";
import { exportSheet } from "../src/capture.ts";
import { exportBounds } from "../src/geometry.ts";
import { mountSheet } from "../src/sheet.ts";
import { Sheets } from "../src/state.ts";
import type { Stroke } from "../src/strokes.ts";

interface DrawOp {
  op: "clearRect" | "fillRect" | "drawImage" | "stroke" | "fill" | "moveTo" | "lineTo" | "arc" | "setTransform";
  args: unknown[];
  fillStyle?: string;
}

class FakeContext2D {
  ops: DrawOp[] = [];
  globalCompositeOperation = "source-over";
  strokeStyle = "";
  fillStyle = "";
  lineCap = "butt";
  lineJoin = "miter";
  lineWidth = 1;
  private contextLost = false;
  constructor(readonly canvas: FakeCanvas) {}
  isContextLost() { return this.contextLost; }
  resetTransform() {}
  setTransform(...args: number[]) { this.ops.push({ op: "setTransform", args }); }
  clearRect(x: number, y: number, w: number, h: number) { this.ops.push({ op: "clearRect", args: [x, y, w, h] }); }
  fillRect(x: number, y: number, w: number, h: number) { this.ops.push({ op: "fillRect", args: [x, y, w, h], fillStyle: this.fillStyle }); }
  drawImage(...args: unknown[]) { this.ops.push({ op: "drawImage", args }); }
  beginPath() {}
  arc(x: number, y: number, r: number, s: number, e: number) { this.ops.push({ op: "arc", args: [x, y, r, s, e] }); }
  fill() { this.ops.push({ op: "fill", args: [], fillStyle: this.fillStyle }); }
  moveTo(x: number, y: number) { this.ops.push({ op: "moveTo", args: [x, y] }); }
  lineTo(x: number, y: number) { this.ops.push({ op: "lineTo", args: [x, y] }); }
  stroke() { this.ops.push({ op: "stroke", args: [] }); }
  getImageData(_x: number, _y: number, w: number, h: number) {
    const data = new Uint8ClampedArray(Math.max(4, Math.min(w * h, 16) * 4));
    if (this.ops.some(entry => entry.op === "stroke" || entry.op === "fill")) data[3] = 255;
    return { data };
  }
}

class FakeElement {
  className = "";
  hidden = false;
  tabIndex = 0;
  textContent = "";
  alt = "";
  draggable = false;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  children: FakeElement[] = [];
  parent: FakeElement | undefined;
  attributes = new Map<string, string>();
  listeners = new Map<string, Set<(event: unknown) => void>>();
  clientWidth = 800;
  clientHeight = 600;
  ownerDocument?: { documentElement: FakeElement };
  private _src = "";
  private capturedPointers = new Set<number>();

  constructor(readonly tagName: string, ownerDocument?: { documentElement: FakeElement }) {
    this.ownerDocument = ownerDocument;
  }
  get src() { return this._src; }
  set src(value: string) { this._src = value; this.attributes.set("src", value); }
  append(...nodes: FakeElement[]) {
    for (const node of nodes) { node.parent = this; this.children.push(node); }
  }
  remove() {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter(child => child !== this);
    this.parent = undefined;
  }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  removeAttribute(name: string) { this.attributes.delete(name); }
  toggleAttribute(name: string, force?: boolean) {
    const next = force ?? !this.attributes.has(name);
    if (next) this.attributes.set(name, ""); else this.attributes.delete(name);
    return next;
  }
  addEventListener(type: string, fn: (event: unknown) => void) {
    let set = this.listeners.get(type);
    if (!set) { set = new Set(); this.listeners.set(type, set); }
    set.add(fn);
  }
  removeEventListener(type: string, fn: (event: unknown) => void) { this.listeners.get(type)?.delete(fn); }
  dispatch(type: string, event: Record<string, unknown>) {
    const payload = { type, preventDefault() {}, ...event };
    for (const fn of this.listeners.get(type) ?? []) fn(payload);
  }
  focus() {}
  getBoundingClientRect() { return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight }; }
  setPointerCapture(id: number) { this.capturedPointers.add(id); }
  hasPointerCapture(id: number) { return this.capturedPointers.has(id); }
  releasePointerCapture(id: number) { this.capturedPointers.delete(id); }
  contains(node: FakeElement | null): boolean {
    for (let cur: FakeElement | undefined = node ?? undefined; cur; cur = cur.parent) {
      if (cur === this) return true;
    }
    return false;
  }
  closest(selector: string): FakeElement | null {
    const attrs = [...selector.matchAll(/\[([^\]=]+)\]/g)].map(m => m[1]!);
    for (let cur: FakeElement | undefined = this; cur; cur = cur.parent) {
      for (const attr of attrs) {
        if ((attr === "hidden" && cur.hidden) || cur.attributes.has(attr)) return cur;
      }
    }
    return null;
  }
  findByClass(name: string): FakeElement | undefined {
    if (this.className === name) return this;
    for (const child of this.children) {
      const hit = child.findByClass(name);
      if (hit) return hit;
    }
    return undefined;
  }
}

class FakeCanvas extends FakeElement {
  width = 0;
  height = 0;
  ctx: FakeContext2D;
  constructor() {
    super("canvas");
    this.ctx = new FakeContext2D(this);
  }
  getContext(type: string) { return type === "2d" ? this.ctx : null; }
  toDataURL() { return `data:image/png;base64,${Buffer.from(`${this.width}x${this.height}`).toString("base64")}`; }
}

function withFakeBrowser<T>(fn: (env: {
  createdCanvases: FakeCanvas[];
  imageCalls: { src: string }[];
  flushFrames: () => void;
}) => T | Promise<T>): Promise<T> {
  const createdCanvases: FakeCanvas[] = [];
  const imageCalls: { src: string }[] = [];
  let frameId = 0;
  const frames = new Map<number, () => void>();
  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    Image: globalThis.Image,
    ResizeObserver: globalThis.ResizeObserver,
    MutationObserver: globalThis.MutationObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    HTMLElement: globalThis.HTMLElement,
    getComputedStyle: globalThis.getComputedStyle,
  };
  const docEl = new FakeElement("html");
  const fakeDoc = {
    documentElement: docEl,
    createElement(tag: string) {
      if (tag === "canvas") { const c = new FakeCanvas(); c.ownerDocument = fakeDoc; createdCanvases.push(c); return c; }
      return new FakeElement(tag, fakeDoc);
    },
    activeElement: null,
  };
  docEl.ownerDocument = fakeDoc;
  class FakeImage {
    src = "";
    constructor() { imageCalls.push(this); }
    decode() { return Promise.resolve(); }
  }
  class FakeResizeObserver {
    observe() {}
    disconnect() {}
  }
  class FakeMutationObserver {
    observe() {}
    disconnect() {}
  }
  Object.assign(globalThis, {
    document: fakeDoc,
    window: { devicePixelRatio: 1 },
    Image: FakeImage,
    ResizeObserver: FakeResizeObserver,
    MutationObserver: FakeMutationObserver,
    HTMLElement: FakeElement,
    getComputedStyle: () => ({ fontSize: "16px", backgroundColor: "#141414" }),
    requestAnimationFrame(cb: () => void) { const id = ++frameId; frames.set(id, cb); return id; },
    cancelAnimationFrame(id: number) { frames.delete(id); },
  });
  const flushFrames = () => {
    while (frames.size) {
      const pending = [...frames.entries()];
      frames.clear();
      for (const [, cb] of pending) cb();
    }
  };
  return Promise.resolve().then(() => fn({ createdCanvases, imageCalls, flushFrames })).finally(() => {
    Object.assign(globalThis, saved);
  });
}

function pointer(overrides: Partial<{
  pointerId: number; pointerType: string; button: number; buttons: number;
  clientX: number; clientY: number; pressure: number; shiftKey: boolean;
}> = {}) {
  return {
    pointerId: 1, pointerType: "mouse", button: 0, buttons: 1,
    clientX: 0, clientY: 0, pressure: 0.5, shiftKey: false,
    ...overrides,
  };
}

it("exportSheet crops around arrow shaft and wings, respecting showQuestion", async () => {
  await withFakeBrowser(async ({ createdCanvases, imageCalls }) => {
    const sheets = new Sheets(() => {}, () => {});
    const state = sheets.session("p", "practice");
    sheets.create(state, {
      background: "data:image/png;base64,ref", backgroundColor: "#141414",
      width: 600, height: 200, pixelRatio: 1, palette: "dark",
    });
    const stroke: Stroke = { tool: "arrow", points: [{ x: 10, y: 10, pressure: 0.5 }, { x: 60, y: 10, pressure: 0.5 }] };
    sheets.update(state, [stroke]);

    // Default showQuestion=false -> skips reference Image decode and crops around arrow+wings+24px
    const blankExport = await exportSheet(sheets.capture(state)!, new AbortController().signal);
    assert.ok(blankExport.data.length > 0);
    assert.equal(imageCalls.length, 0, "must not decode reference Image when showQuestion is false");
    const blankCombined = createdCanvases.at(-1)!;
    const inkOnlyBounds = exportBounds(0, 0, [stroke])!;
    assert.equal(blankCombined.width, Math.round(inkOnlyBounds.width * 0.5));
    assert.equal(blankCombined.height, Math.round(inkOnlyBounds.height * 0.5));
    assert.equal(blankCombined.ctx.ops.filter(o => o.op === "drawImage").length, 1, "draws ink canvas only");

    // showQuestion=true -> decodes & draws reference Image with union bounds including wings
    sheets.setShowQuestion(true);
    imageCalls.length = 0;
    createdCanvases.length = 0;
    const withRef = await exportSheet(sheets.capture(state)!, new AbortController().signal);
    assert.ok(withRef.data.length > 0);
    assert.equal(imageCalls.length, 1);
    assert.equal(imageCalls[0]!.src, "data:image/png;base64,ref");
    const refCombined = createdCanvases.at(-1)!;
    const refBounds = exportBounds(600, 200, [stroke])!;
    assert.equal(refCombined.width, Math.round(refBounds.width * 0.5));
    assert.equal(refCombined.height, Math.round(refBounds.height * 0.5));
    assert.equal(refCombined.ctx.ops.filter(o => o.op === "drawImage").length, 2, "draws ref image + ink canvas");
  });
});

it("mountSheet: minimal toolbar with Arrow, Shift-line & Arrow preview/commit/cancel at 100% and 200% zoom, and freehand 0-full-repaint economy", async () => {
  await withFakeBrowser(async ({ flushFrames }) => {
    const sheets = new Sheets(() => {}, () => {});
    const state = sheets.session("p", "practice");
    sheets.create(state, {
      background: "", backgroundColor: "#141414",
      width: 0, height: 0, pixelRatio: 1, palette: "dark",
    });

    const mountedButtons = new Map<string, { target: FakeElement; props: PluginButtonProps; updates: Partial<PluginButtonProps>[] }>();
    const ctx = {
      ui: {
        mountButton(target: FakeElement, props: PluginButtonProps) {
          const entry = { target, props: { ...props }, updates: [] as Partial<PluginButtonProps>[] };
          mountedButtons.set(props.label, entry);
          return {
            update(next: Partial<PluginButtonProps>) { entry.updates.push(next); Object.assign(entry.props, next); },
            dispose() {},
          };
        },
      },
    } as unknown as PluginFrontendContext;

    const container = new FakeElement("div");
    const controller = new AbortController();
    const sheet = mountSheet(container as unknown as HTMLElement, ctx, sheets, state, { type: "thinking" } as never, controller.signal);

    try {
      const toolbar = container.findByClass("drawing-pad-tools")!;
      const zoomControls = container.findByClass("drawing-pad-zoom")!;
      const canvas = container.findByClass("drawing-pad-ink") as FakeCanvas;

      // Button DOM order: Pen, Arrow, Eraser, Hand, Undo, Clear (no Blank button)
      assert.deepEqual(toolbar.children.map(child => child.dataset.tool), ["Pen", "Arrow", "Eraser", "Hand", "Undo", "Clear"]);
      assert.deepEqual(zoomControls.children.map(child => child.dataset.tool), ["Zoom out", "100%", "Zoom in"]);
      assert.equal(mountedButtons.get("Arrow")!.props.iconOnly, true);
      assert.equal(mountedButtons.get("Arrow")!.props.size, "icon-sm");

      // Select Arrow: toolbar aria-label updates
      mountedButtons.get("Arrow")!.props.onClick();
      assert.equal(toolbar.getAttribute("aria-label"), "Drawing tools. Arrow selected.");

      // Arrow short click (<4 world units) discards with 0 committed strokes & 0 ghost ink
      canvas.ctx.ops.length = 0;
      canvas.dispatch("pointerdown", pointer({ clientX: 200, clientY: 200 }));
      assert.equal(canvas.ctx.ops.filter(o => o.op === "fill" || o.op === "stroke").length, 0, "no premature dot on Arrow pointerdown");
      canvas.dispatch("pointermove", pointer({ clientX: 202, clientY: 201 }));
      flushFrames();
      canvas.dispatch("pointerup", pointer({ clientX: 202, clientY: 201, buttons: 0 }));
      assert.equal(state.draft!.strokes.length, 0);
      assert.equal(state.draft!.hasInk, false);
      assert.equal(sheets.pending(state), false);
      const lastClearAfterShort = canvas.ctx.ops.findLastIndex(o => o.op === "clearRect");
      assert.equal(canvas.ctx.ops.slice(lastClearAfterShort + 1).filter(o => o.op === "stroke" || o.op === "fill").length, 0, "0 ghost ink after short arrow discard");

      // Arrow pointercancel discards preview & releases locks
      canvas.ctx.ops.length = 0;
      canvas.dispatch("pointerdown", pointer({ clientX: 200, clientY: 200 }));
      canvas.dispatch("pointermove", pointer({ clientX: 320, clientY: 200 }));
      flushFrames();
      assert.ok(canvas.ctx.ops.some(o => o.op === "stroke"), "live preview painted on rAF");
      canvas.dispatch("pointercancel", pointer({ clientX: 320, clientY: 200, buttons: 0 }));
      assert.equal(state.draft!.strokes.length, 0);
      assert.equal(toolbar.getAttribute("data-undo-gesture-lock"), null);
      const lastClearAfterCancel = canvas.ctx.ops.findLastIndex(o => o.op === "clearRect");
      assert.equal(canvas.ctx.ops.slice(lastClearAfterCancel + 1).filter(o => o.op === "stroke" || o.op === "fill").length, 0, "0 ghost ink after Arrow cancel");

      // Valid Arrow drag (>=4 world units) commits 2-pt arrow stroke
      canvas.dispatch("pointerdown", pointer({ clientX: 400, clientY: 300 }));
      canvas.dispatch("pointermove", pointer({ clientX: 460, clientY: 310 }));
      flushFrames();
      canvas.dispatch("pointerup", pointer({ clientX: 500, clientY: 300, buttons: 0 }));
      assert.equal(state.draft!.strokes.length, 1);
      assert.equal(state.draft!.strokes[0]!.tool, "arrow");
      assert.deepEqual(state.draft!.strokes[0]!.points.map(({ x, y }) => [x, y]), [[0, 0], [100, 0]]);

      // Shift+Pen: no dot on pointerdown, preview on move, pointercancel discards, pointerup commits 2-pt pen line
      mountedButtons.get("Pen")!.props.onClick();
      assert.equal(toolbar.getAttribute("aria-label"), "Drawing tools. Pen selected.");
      canvas.ctx.ops.length = 0;
      canvas.dispatch("pointerdown", pointer({ clientX: 100, clientY: 100, shiftKey: true }));
      assert.equal(canvas.ctx.ops.filter(o => o.op === "fill" || o.op === "stroke").length, 0, "no premature dot on Shift+Pen pointerdown");
      canvas.dispatch("pointermove", pointer({ clientX: 250, clientY: 100, shiftKey: true }));
      flushFrames();
      canvas.dispatch("pointercancel", pointer({ clientX: 250, clientY: 100, buttons: 0, shiftKey: true }));
      assert.equal(state.draft!.strokes.length, 1, "Shift+Pen cancel discards stroke");

      canvas.dispatch("pointerdown", pointer({ clientX: 400, clientY: 320, shiftKey: true }));
      canvas.dispatch("pointermove", pointer({ clientX: 450, clientY: 330, shiftKey: true }));
      flushFrames();
      canvas.dispatch("pointerup", pointer({ clientX: 520, clientY: 320, buttons: 0, shiftKey: true }));
      assert.equal(state.draft!.strokes.length, 2);
      assert.equal(state.draft!.strokes[1]!.tool, "pen");
      assert.deepEqual(state.draft!.strokes[1]!.points.map(({ x, y }) => [x, y]), [[0, 20], [120, 20]]);

      // Zoom to 200%: Arrow preview and commit convert screen coords through zoom and paint with zoom transform
      sheets.setCamera(state, { x: 0, y: 0 }, 2);
      flushFrames();
      mountedButtons.get("Arrow")!.props.onClick();
      canvas.ctx.ops.length = 0;
      canvas.dispatch("pointerdown", pointer({ clientX: 400, clientY: 300 }));
      canvas.dispatch("pointermove", pointer({ clientX: 520, clientY: 300 }));
      flushFrames();
      const previewTransform = canvas.ctx.ops.findLast(o => o.op === "setTransform");
      assert.deepEqual(previewTransform?.args.slice(0, 4), [2, 0, 0, 2], "arrow preview paints with 2x zoom transform");
      canvas.dispatch("pointerup", pointer({ clientX: 600, clientY: 340, buttons: 0 }));
      assert.equal(state.draft!.strokes.length, 3);
      assert.equal(state.draft!.strokes[2]!.tool, "arrow");
      assert.deepEqual(state.draft!.strokes[2]!.points.map(({ x, y }) => [x, y]), [[0, 0], [100, 20]]);

      // Zoomed Shift+Pen commits world coords scaled by zoom
      mountedButtons.get("Pen")!.props.onClick();
      canvas.dispatch("pointerdown", pointer({ clientX: 400, clientY: 300, shiftKey: true }));
      canvas.dispatch("pointermove", pointer({ clientX: 480, clientY: 300, shiftKey: true }));
      flushFrames();
      canvas.dispatch("pointerup", pointer({ clientX: 480, clientY: 380, buttons: 0, shiftKey: true }));
      assert.equal(state.draft!.strokes.length, 4);
      assert.equal(state.draft!.strokes[3]!.tool, "pen");
      assert.deepEqual(state.draft!.strokes[3]!.points.map(({ x, y }) => [x, y]), [[0, 0], [40, 40]]);

      // Freehand Pen preserves 0-full-repaint incremental economy even while zoomed
      const clearsBeforeFreehand = canvas.ctx.ops.filter(o => o.op === "clearRect").length;
      canvas.dispatch("pointerdown", pointer({ clientX: 420, clientY: 320 }));
      canvas.dispatch("pointermove", pointer({ clientX: 440, clientY: 340 }));
      canvas.dispatch("pointermove", pointer({ clientX: 460, clientY: 360 }));
      canvas.dispatch("pointerup", pointer({ clientX: 480, clientY: 380, buttons: 0 }));
      assert.equal(canvas.ctx.ops.filter(o => o.op === "clearRect").length, clearsBeforeFreehand, "freehand Pen causes 0 full repaints");
      assert.equal(state.draft!.strokes.length, 5);
      assert.equal(state.draft!.strokes[4]!.points.length, 4);
    } finally {
      sheet.dispose();
    }
  });
});
