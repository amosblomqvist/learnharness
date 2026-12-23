import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import type { PluginButtonProps, PluginFrontendContext } from "learnharness-plugin-api";
import { exportSheet } from "../src/capture.ts";
import { exportBounds } from "../src/geometry.ts";
import { mountSheet } from "../src/sheet.ts";
import { Sheets } from "../src/state.ts";
import type { Stroke } from "../src/strokes.ts";

interface DrawOp {
  op: "clearRect" | "fillRect" | "drawImage" | "stroke" | "fill" | "moveTo" | "lineTo" | "arc";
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
  setTransform() {}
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

it("exportSheet skips reference Image decode/draw and crops ink+24px when hideBackground=true, and draws reference when false (D1a/D1b)", async () => {
  await withFakeBrowser(async ({ createdCanvases, imageCalls }) => {
    const sheets = new Sheets(() => {}, () => {});
    const state = sheets.session("p", "practice");
    sheets.create(state, {
      background: "data:image/png;base64,ref", backgroundColor: "#141414",
      width: 600, height: 200, pixelRatio: 1, palette: "dark",
    });
    const stroke: Stroke = { tool: "arrow", points: [{ x: 10, y: 10, pressure: 0.5 }, { x: 60, y: 10, pressure: 0.5 }] };
    sheets.update(state, [stroke]);

    // hideBackground: false -> decodes & draws reference Image with union bounds
    const withRef = await exportSheet(sheets.capture(state)!, new AbortController().signal);
    assert.ok(withRef.data.length > 0);
    assert.equal(imageCalls.length, 1);
    assert.equal(imageCalls[0]!.src, "data:image/png;base64,ref");
    const refCombined = createdCanvases.at(-1)!;
    const refBounds = exportBounds(600, 200, [stroke])!;
    assert.equal(refCombined.width, Math.round(refBounds.width * 0.5));
    assert.equal(refCombined.height, Math.round(refBounds.height * 0.5));
    assert.equal(refCombined.ctx.ops.filter(o => o.op === "drawImage").length, 2, "draws ref image + ink canvas");

    // hideBackground: true -> Image 0x, fillStyle === backgroundColor, ink+24px crop only
    sheets.toggleBlank(state);
    imageCalls.length = 0;
    createdCanvases.length = 0;
    const blankExport = await exportSheet(sheets.capture(state)!, new AbortController().signal);
    assert.ok(blankExport.data.length > 0);
    assert.equal(imageCalls.length, 0, "must not decode reference Image when Blank is active");
    const blankCombined = createdCanvases.at(-1)!;
    const inkOnlyBounds = exportBounds(0, 0, [stroke])!;
    assert.equal(blankCombined.width, Math.round(inkOnlyBounds.width * 0.5));
    assert.equal(blankCombined.height, Math.round(inkOnlyBounds.height * 0.5));
    assert.equal(blankCombined.ctx.ops.find(o => o.op === "fillRect")?.fillStyle, "#141414");
    assert.equal(blankCombined.ctx.ops.filter(o => o.op === "drawImage").length, 1, "draws ink canvas only");

    // D1b: palette switch while Blank active updates backgroundColor in export and still uses 0 Image calls
    sheets.setPalette("#000000", "light", new Map([[state, { id: state.draft!.id, background: "data:image/png;base64,light", backgroundColor: "#ffffff" }]]));
    imageCalls.length = 0;
    createdCanvases.length = 0;
    await exportSheet(sheets.capture(state)!, new AbortController().signal);
    assert.equal(imageCalls.length, 0);
    assert.equal(createdCanvases.at(-1)!.ctx.ops.find(o => o.op === "fillRect")?.fillStyle, "#ffffff");
  });
});

it("mountSheet: Blank button order/visibility/title, 0 camera jump, Shift-line & Arrow preview/commit/cancel, and freehand 0-full-repaint economy", async () => {
  await withFakeBrowser(async ({ flushFrames }) => {
    const sheets = new Sheets(() => {}, () => {});
    const state = sheets.session("p", "practice");
    sheets.create(state, {
      background: "data:image/png;base64,ref", backgroundColor: "#141414",
      width: 400, height: 200, pixelRatio: 1, palette: "dark",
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
      const bg = container.findByClass("drawing-pad-background")!;
      const canvas = container.findByClass("drawing-pad-ink") as FakeCanvas;

      // Button DOM order: Pen, Arrow, Eraser, Hand, Undo, Clear, Blank (Blank after Clear!)
      assert.deepEqual(toolbar.children.map(child => child.dataset.tool), ["Pen", "Arrow", "Eraser", "Hand", "Undo", "Clear", "Blank"]);
      assert.equal(mountedButtons.get("Arrow")!.props.iconOnly, true);
      assert.equal(mountedButtons.get("Arrow")!.props.size, "icon-sm");
      assert.equal(mountedButtons.get("Blank")!.props.size, "sm");
      assert.equal(mountedButtons.get("Blank")!.target.hidden, false);
      assert.equal(mountedButtons.get("Blank")!.props.disabled, false);
      assert.equal(mountedButtons.get("Blank")!.props.title, "Blank sheet");
      assert.equal(bg.hidden, false);

      // Toggle Blank: background hides, title flips, viewOrigin (bg left/top) does NOT jump
      const leftBefore = bg.style.left, topBefore = bg.style.top;
      mountedButtons.get("Blank")!.props.onClick();
      assert.equal(bg.hidden, true);
      assert.equal(bg.style.left, leftBefore);
      assert.equal(bg.style.top, topBefore);
      assert.equal(mountedButtons.get("Blank")!.props.variant, "secondary");
      assert.equal(mountedButtons.get("Blank")!.props.title, "Show reference");
      mountedButtons.get("Blank")!.props.onClick();
      assert.equal(bg.hidden, false);
      assert.equal(mountedButtons.get("Blank")!.props.variant, "outline");
      assert.equal(mountedButtons.get("Blank")!.props.title, "Blank sheet");

      // Select Arrow: toolbar aria-label updates
      mountedButtons.get("Arrow")!.props.onClick();
      assert.equal(toolbar.getAttribute("aria-label"), "Drawing tools. Arrow selected.");

      // D2: Arrow short click (<4px) discards with 0 committed strokes & 0 ghost ink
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

      // D2: Arrow pointercancel discards preview & releases locks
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

      // Valid Arrow drag (>=4px) commits 2-pt arrow stroke
      canvas.dispatch("pointerdown", pointer({ clientX: 200, clientY: 200 }));
      canvas.dispatch("pointermove", pointer({ clientX: 260, clientY: 210 }));
      flushFrames();
      canvas.dispatch("pointerup", pointer({ clientX: 300, clientY: 200, buttons: 0 }));
      assert.equal(state.draft!.strokes.length, 1);
      assert.equal(state.draft!.strokes[0]!.tool, "arrow");
      assert.equal(state.draft!.strokes[0]!.points.length, 2);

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

      canvas.dispatch("pointerdown", pointer({ clientX: 100, clientY: 120, shiftKey: true }));
      canvas.dispatch("pointermove", pointer({ clientX: 150, clientY: 130, shiftKey: true }));
      flushFrames();
      canvas.dispatch("pointerup", pointer({ clientX: 220, clientY: 120, buttons: 0, shiftKey: true }));
      assert.equal(state.draft!.strokes.length, 2);
      assert.equal(state.draft!.strokes[1]!.tool, "pen");
      assert.equal(state.draft!.strokes[1]!.points.length, 2);

      // Freehand Pen preserves 0-full-repaint incremental economy
      const clearsBeforeFreehand = canvas.ctx.ops.filter(o => o.op === "clearRect").length;
      canvas.dispatch("pointerdown", pointer({ clientX: 150, clientY: 300 }));
      canvas.dispatch("pointermove", pointer({ clientX: 170, clientY: 310 }));
      canvas.dispatch("pointermove", pointer({ clientX: 190, clientY: 320 }));
      canvas.dispatch("pointerup", pointer({ clientX: 210, clientY: 330, buttons: 0 }));
      assert.equal(canvas.ctx.ops.filter(o => o.op === "clearRect").length, clearsBeforeFreehand, "freehand Pen causes 0 full repaints");
      assert.equal(state.draft!.strokes.length, 3);
      assert.equal(state.draft!.strokes[2]!.points.length, 4);

      // Blank button hides and disables when sheet has no reference background
      sheets.create(state, { background: "", backgroundColor: "#141414", width: 0, height: 0, pixelRatio: 1, palette: "dark" });
      assert.equal(mountedButtons.get("Blank")!.target.hidden, true);
      assert.equal(mountedButtons.get("Blank")!.props.disabled, true);
    } finally {
      sheet.dispose();
    }
  });
});

it("styles.css replaces overflow-x:auto with wrap, hides span[hidden], and enforces Emil motion rules", () => {
  const cssPath = path.join(fileURLToPath(new URL("../src/styles.css", import.meta.url)));
  const css = fs.readFileSync(cssPath, "utf8");
  assert.doesNotMatch(css, /overflow-x:\s*auto/);
  assert.match(css, /flex-wrap:\s*wrap/);
  assert.match(css, /align-content:\s*flex-start/);
  assert.match(css, /\.drawing-pad-tools\s*>\s*span\[hidden\]\s*\{\s*display:\s*none;/);
  assert.match(css, /transition:\s*none/);
  assert.match(css, /:not\(:disabled\):active[\s\S]*transform:\s*scale\(0\.97\)/);
  assert.match(css, /@media\s*\(hover:\s*hover\)/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
});
