import assert from "node:assert/strict";
import { it } from "node:test";
import type { PluginButtonProps, PluginFrontendContext } from "learnharness-plugin-api";
import { mountSheet } from "../src/sheet.ts";
import { Sheets } from "../src/state.ts";

class FakeElement extends EventTarget {
  readonly tagName: string;
  readonly children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  className = "";
  tabIndex = 0;
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  hidden = false;
  textContent = "";
  alt = "";
  draggable = false;
  src = "";
  width = 0;
  height = 0;
  clientWidth = 800;
  clientHeight = 600;
  isContentEditable = false;
  private readonly attrs = new Map<string, string>();
  readonly captures = new Set<number>();
  throwOnCapture?: Error;
  readonly ownerDocument: FakeDocument;

  constructor(tag: string, ownerDocument: FakeDocument) {
    super();
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDocument;
  }
  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.remove();
      node.parentNode = this;
      this.children.push(node);
    }
  }
  remove(): void {
    if (!this.parentNode) return;
    const index = this.parentNode.children.indexOf(this);
    if (index >= 0) this.parentNode.children.splice(index, 1);
    this.parentNode = null;
  }
  contains(node: unknown): boolean {
    let cur = node as FakeElement | null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  closest(_selector: string): null { return null; }
  focus(): void { this.ownerDocument.activeElement = this; }
  setAttribute(name: string, value: string): void { this.attrs.set(name, value); }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null; }
  hasAttribute(name: string): boolean { return this.attrs.has(name); }
  removeAttribute(name: string): void { this.attrs.delete(name); }
  toggleAttribute(name: string, force?: boolean): boolean {
    const next = force ?? !this.attrs.has(name);
    if (next) this.attrs.set(name, "");
    else this.attrs.delete(name);
    return next;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: this.clientWidth, bottom: this.clientHeight, width: this.clientWidth, height: this.clientHeight, x: 0, y: 0, toJSON() {} };
  }
  setPointerCapture(id: number): void {
    if (this.throwOnCapture) throw this.throwOnCapture;
    this.captures.add(id);
  }
  hasPointerCapture(id: number): boolean { return this.captures.has(id); }
  releasePointerCapture(id: number): void { this.captures.delete(id); }
  getContext(_kind: string) {
    const canvas = this;
    return {
      canvas,
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "round",
      lineJoin: "round",
      globalCompositeOperation: "source-over",
      isContextLost: () => false,
      save() {},
      restore() {},
      resetTransform() {},
      setTransform() {},
      clearRect() {},
      fillRect() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      arc() {},
      stroke() {},
      fill() {},
    };
  }
  findByClass(name: string): FakeElement | undefined {
    if (this.className.split(/\s+/).includes(name)) return this;
    for (const child of this.children) {
      const hit = child.findByClass(name);
      if (hit) return hit;
    }
    return undefined;
  }
}

class FakeDocument {
  activeElement: FakeElement | null = null;
  readonly documentElement: FakeElement;
  constructor() { this.documentElement = new FakeElement("html", this); }
  createElement(tag: string): FakeElement { return new FakeElement(tag, this); }
}

function pointerEvent(type: string, init: {
  pointerId: number;
  pointerType?: string;
  button?: number;
  buttons?: number;
  clientX?: number;
  clientY?: number;
  pressure?: number;
}): PointerEvent {
  const event = new Event(type, { bubbles: true, cancelable: true }) as unknown as PointerEvent & {
    pointerId: number;
    pointerType: string;
    button: number;
    buttons: number;
    clientX: number;
    clientY: number;
    pressure: number;
    getCoalescedEvents(): PointerEvent[];
  };
  Object.defineProperties(event, {
    pointerId: { value: init.pointerId },
    pointerType: { value: init.pointerType ?? "mouse" },
    button: { value: init.button ?? 0 },
    buttons: { value: init.buttons ?? 0 },
    clientX: { value: init.clientX ?? 0 },
    clientY: { value: init.clientY ?? 0 },
    pressure: { value: init.pressure ?? 0.5 },
    getCoalescedEvents: { value: () => [] },
  });
  return event;
}

function sheetFixture() {
  const doc = new FakeDocument();
  const container = doc.createElement("div");
  doc.documentElement.append(container);
  const originals = ["document", "window", "HTMLElement", "ResizeObserver", "MutationObserver", "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle"]
    .map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  let nextFrame = 0;
  const frames = new Map<number, FrameRequestCallback>();
  Object.defineProperties(globalThis, {
    document: { configurable: true, value: doc },
    window: { configurable: true, value: { devicePixelRatio: 1 } },
    HTMLElement: { configurable: true, value: FakeElement },
    ResizeObserver: { configurable: true, value: class { observe() {} disconnect() {} } },
    MutationObserver: { configurable: true, value: class { observe() {} disconnect() {} } },
    requestAnimationFrame: { configurable: true, value: (cb: FrameRequestCallback) => { const id = ++nextFrame; frames.set(id, cb); return id; } },
    cancelAnimationFrame: { configurable: true, value: (id: number) => { frames.delete(id); } },
    getComputedStyle: { configurable: true, value: () => ({ fontSize: "16px" }) },
  });
  const buttonProps = new Map<string, PluginButtonProps>();
  const ctx = {
    ui: {
      mountButton(_target: HTMLElement, props: PluginButtonProps) {
        buttonProps.set(props.label, { ...props });
        return {
          update(patch: Partial<PluginButtonProps>) { buttonProps.set(props.label, { ...buttonProps.get(props.label)!, ...patch }); },
          dispose() {},
        };
      },
    },
  } as unknown as PluginFrontendContext;
  const sheets = new Sheets(() => {}, () => {});
  const state = sheets.session("s", "teaching");
  sheets.create(state, { background: "", backgroundColor: "#141414", width: 0, height: 0, pixelRatio: 1, palette: "dark" });
  const scope = new AbortController();
  const mounted = mountSheet(container as unknown as HTMLElement, ctx, sheets, state, { type: "unavailable", expanded: false, revealed: false }, scope.signal);
  const toolbar = container.findByClass("drawing-pad-tools")!;
  const viewport = container.findByClass("drawing-pad-viewport")!;
  const canvas = container.findByClass("drawing-pad-ink")!;
  return {
    doc, sheets, state, mounted, toolbar, viewport, canvas, buttonProps,
    flushFrames() {
      for (const [id, cb] of [...frames]) { frames.delete(id); cb(0); }
    },
    dispose() {
      scope.abort();
      mounted.dispose();
      sheets.dispose();
      for (const [name, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    },
  };
}

it("DP-2: throwing setPointerCapture never wedges pointerId or toolbar gesture-lock attributes", () => {
  const f = sheetFixture();
  try {
    // Seed one stroke so Undo and Clear are both available before the failing pointerdown.
    f.sheets.update(f.state, [{ tool: "pen", points: [{ x: 10, y: 10, pressure: 0.5 }, { x: 40, y: 40, pressure: 0.5 }] }]);
    assert.equal(f.mounted.canUndo(), true);

    f.canvas.throwOnCapture = new DOMException("Active pointer not found", "NotFoundError");
    f.canvas.dispatchEvent(pointerEvent("pointerdown", { pointerId: 7, button: 0, buttons: 1, clientX: 50, clientY: 50 }));

    assert.equal(f.toolbar.hasAttribute("data-undo-gesture-lock"), false, "undo gesture lock must not stick on capture failure");
    assert.equal(f.toolbar.hasAttribute("data-clear-gesture-lock"), false, "clear gesture lock must not stick on capture failure");
    assert.equal(f.mounted.canUndo(), true, "sheet must remain editable after capture failure");
    assert.equal(f.mounted.canUseEditingShortcuts(), true, "editing shortcuts must remain unlocked");
    assert.equal(f.state.draft!.strokes.length, 1);

    // Subsequent valid gesture must work normally without requiring a sheet reopen.
    f.canvas.throwOnCapture = undefined;
    f.canvas.dispatchEvent(pointerEvent("pointerdown", { pointerId: 8, button: 0, buttons: 1, clientX: 100, clientY: 100 }));
    assert.equal(f.toolbar.hasAttribute("data-undo-gesture-lock"), true);
    assert.equal(f.mounted.canUndo(), false, "active gesture locks undo until release");
    f.canvas.dispatchEvent(pointerEvent("pointermove", { pointerId: 8, buttons: 1, clientX: 140, clientY: 120 }));
    f.canvas.dispatchEvent(pointerEvent("pointerup", { pointerId: 8, button: 0, buttons: 0, clientX: 150, clientY: 130 }));

    assert.equal(f.toolbar.hasAttribute("data-undo-gesture-lock"), false);
    assert.equal(f.mounted.canUndo(), true);
    assert.equal(f.state.draft!.strokes.length, 2, "subsequent drawing commits cleanly");
  } finally { f.dispose(); }
});

it("DP-3: flush() during a right-click pan preserves panDrag and cannot convert the pan into a live stroke", () => {
  const f = sheetFixture();
  try {
    assert.equal(f.state.tool, "pen");
    assert.equal(f.state.draft!.strokes.length, 0);
    assert.deepEqual(f.state.pan, { x: 0, y: 0 });

    // Start a right-click pan while Pen tool is active.
    f.canvas.dispatchEvent(pointerEvent("pointerdown", { pointerId: 3, pointerType: "mouse", button: 2, buttons: 2, clientX: 100, clientY: 100 }));
    assert.equal(f.canvas.style.cursor, "grabbing");
    f.canvas.dispatchEvent(pointerEvent("pointermove", { pointerId: 3, pointerType: "mouse", buttons: 2, clientX: 130, clientY: 120 }));
    assert.deepEqual(f.state.pan, { x: 30, y: 20 });
    assert.equal(f.state.draft!.strokes.length, 0);

    // Simulate submitting (Ctrl+Enter -> intercept() -> mounted.flush()) mid-pan.
    f.mounted.flush();

    // Continuing to move the right-held pointer MUST keep panning and MUST NOT draw ink!
    f.canvas.dispatchEvent(pointerEvent("pointermove", { pointerId: 3, pointerType: "mouse", buttons: 2, clientX: 165, clientY: 145 }));
    assert.deepEqual(f.state.pan, { x: 65, y: 45 });
    assert.equal(f.state.draft!.strokes.length, 0, "right-click pan must not turn into a live pen stroke after flush()");
    assert.equal(f.canvas.style.cursor, "grabbing");

    // Releasing right-click ends the pan cleanly in finish().
    f.canvas.dispatchEvent(pointerEvent("pointerup", { pointerId: 3, pointerType: "mouse", button: 2, buttons: 0, clientX: 170, clientY: 150 }));
    assert.deepEqual(f.state.pan, { x: 70, y: 50 });
    assert.equal(f.state.draft!.strokes.length, 0);
    assert.equal(f.canvas.style.cursor, "default");

    // Subsequent left-click drawing works normally.
    f.canvas.dispatchEvent(pointerEvent("pointerdown", { pointerId: 4, pointerType: "mouse", button: 0, buttons: 1, clientX: 20, clientY: 20 }));
    f.canvas.dispatchEvent(pointerEvent("pointermove", { pointerId: 4, pointerType: "mouse", buttons: 1, clientX: 50, clientY: 60 }));
    f.canvas.dispatchEvent(pointerEvent("pointerup", { pointerId: 4, pointerType: "mouse", button: 0, buttons: 0, clientX: 60, clientY: 70 }));
    assert.equal(f.state.draft!.strokes.length, 1);
  } finally { f.dispose(); }
});
