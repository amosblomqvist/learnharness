import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { mountEditor } from "../src/editor.ts";

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 10));

function editorFixture(text: string) {
  const dom = parseHTML("<!doctype html><html><body><div id=\"root\"></div></body></html>") as unknown as {
    window: Window & typeof globalThis;
    document: Document & { hasFocus?: () => boolean };
    Node: typeof Node;
    Element: typeof Element;
    HTMLElement: typeof HTMLElement;
    Document: typeof Document;
    Event: typeof Event;
    MouseEvent: typeof MouseEvent;
    CustomEvent: typeof CustomEvent;
    MutationObserver?: typeof MutationObserver;
    ResizeObserver?: typeof ResizeObserver;
  };
  const sel = {
    anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0, isCollapsed: true, rangeCount: 0,
    removeAllRanges() {}, addRange() {}, collapse() {}, extend() {}, getRangeAt() { return null; },
  };
  let activeElement: Element | null = dom.document.body;
  Object.defineProperty(dom.document, "activeElement", { configurable: true, get: () => activeElement });
  dom.HTMLElement.prototype.focus = function (this: Element) { activeElement = this; };
  (dom.document as unknown as Record<string, unknown>).getSelection = () => sel;
  (dom.document as unknown as Record<string, unknown>).hasFocus = () => true;
  (dom.window as unknown as Record<string, unknown>).getSelection = () => sel;
  (dom.window as unknown as Record<string, unknown>).getComputedStyle = () => ({
    getPropertyValue: () => "", fontSize: "16px", lineHeight: "24px", direction: "ltr", writingMode: "horizontal-tb",
  });
  (dom.HTMLElement.prototype as unknown as Record<string, unknown>).getBoundingClientRect = () => ({
    left: 0, top: 0, right: 400, bottom: 200, width: 400, height: 200, x: 0, y: 0, toJSON() {},
  });
  (dom.HTMLElement.prototype as unknown as Record<string, unknown>).getClientRects = () => [
    { left: 0, top: 0, right: 400, bottom: 20, width: 400, height: 20 },
  ];
  (dom.Document.prototype as unknown as Record<string, unknown>).createRange = () => ({
    setStart() {}, setEnd() {}, selectNodeContents() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 10, bottom: 20, width: 10, height: 20 }),
    getClientRects: () => [{ left: 0, top: 0, right: 10, bottom: 20, width: 10, height: 20 }],
    toString: () => "",
  });
  const globals = [
    "window", "Window", "document", "Node", "Element", "HTMLElement", "MouseEvent", "Event", "CustomEvent",
    "getComputedStyle", "MutationObserver", "ResizeObserver", "requestAnimationFrame", "cancelAnimationFrame",
  ] as const;
  const originals = globals.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const key of ["window", "document", "Node", "Element", "HTMLElement", "MouseEvent", "Event", "CustomEvent"] as const) {
    if (dom[key]) Object.defineProperty(globalThis, key, { configurable: true, value: dom[key] });
  }
  Object.defineProperties(globalThis, {
    Window: { configurable: true, value: dom.window.constructor },
    getComputedStyle: { configurable: true, value: dom.window.getComputedStyle },
    requestAnimationFrame: { configurable: true, value: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) },
    cancelAnimationFrame: { configurable: true, value: clearTimeout },
    ResizeObserver: { configurable: true, value: class { observe() {} disconnect() {} } },
    MutationObserver: { configurable: true, value: class { observe() {} disconnect() {} takeRecords() { return []; } } },
  });

  const root = dom.document.getElementById("root")!;
  const scope = new AbortController();
  const editor = mountEditor(root, {
    mountMarkdown(slot, { text: md }) {
      slot.textContent = md;
      return { update() {}, dispose() {} };
    },
  }, text, scope.signal, () => {});
  const cmEditor = root.querySelector(".cm-editor") as HTMLElement;
  const content = root.querySelector(".cm-content") as HTMLElement;
  const view = EditorView.findFromDOM(cmEditor)!;
  assert.ok(view, "CodeMirror EditorView must be mounted");

  // Track active capture listeners on document to verify zero listener leaks after drag/cancel.
  const activeDocListeners = new Set<string>();
  const origAdd = dom.document.addEventListener.bind(dom.document);
  dom.document.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
    const capture = typeof options === "boolean" ? options : !!options?.capture;
    const signal = typeof options === "object" ? options?.signal : undefined;
    const key = `${type}:${capture}`;
    if (capture) {
      activeDocListeners.add(key);
      signal?.addEventListener("abort", () => activeDocListeners.delete(key), { once: true });
    }
    return origAdd(type, listener, options);
  }) as typeof dom.document.addEventListener;

  return {
    dom, view, content, editor, activeDocListeners,
    hasRevealedDelimiters() { return content.querySelectorAll(".lh-notes-delimiter").length > 0; },
    async focus() {
      editor.focus();
      content.dispatchEvent(new dom.Event("focus"));
      await tick();
    },
    dispose() {
      scope.abort();
      editor.dispose();
      for (const [name, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    },
  };
}

for (const terminationEvent of ["dragstart", "dragend", "pointercancel"] as const) {
  test(`SN-1: ${terminationEvent} releases pointerGesture holding state so keyboard Markdown reveal/collapse keeps working`, async () => {
    const f = editorFixture("Hello **bold** world");
    try {
      // Focus the editor (triggers focusChangeEffect -> focused = true).
      await f.focus();
      assert.equal(f.view.hasFocus, true, "editor must be focused");
      // Verify caret inside **bold** reveals normally BEFORE pointerGesture begins.
      f.view.dispatch({ selection: EditorSelection.cursor(9) });
      assert.equal(f.hasRevealedDelimiters(), true, "focused caret inside **bold** reveals delimiters");
      // Move caret outside **bold** so delimiters collapse again.
      f.view.dispatch({ selection: EditorSelection.cursor(0) });
      assert.equal(f.hasRevealedDelimiters(), false, "caret outside **bold** collapses delimiters");

      // Start a primary mouse press inside the editor -> pointerGesture sets holding = true.
      const down = new f.dom.Event("mousedown", { bubbles: true, cancelable: true }) as MouseEvent;
      Object.defineProperty(down, "button", { value: 0 });
      f.content.dispatchEvent(down);
      assert.ok(f.activeDocListeners.size >= 4, "pointerGesture registered document capture listeners");

      // While holding = true (before release), moving caret into **bold** does not reveal delimiters.
      f.view.dispatch({ selection: EditorSelection.cursor(9) });
      assert.equal(f.hasRevealedDelimiters(), false, "delimiters stay collapsed while pointer gesture is held");

      // Native drag-and-drop / pointer cancellation supersedes mouseup: NO mouseup fires!
      f.dom.document.dispatchEvent(new f.dom.Event(terminationEvent, { bubbles: true, cancelable: true }));
      assert.equal(f.activeDocListeners.size, 0, `${terminationEvent} immediately aborts and removes all capture listeners`);

      // Wait for pointerGesture's queued dispatch of pointer.of(false).
      await tick();

      // Holding is cleared: caret inside **bold** now reveals delimiters!
      assert.equal(f.view.state.selection.main.head, 9);
      assert.equal(f.hasRevealedDelimiters(), true, `${terminationEvent} must clear holding so **bold** reveals`);

      // Moving caret away via keyboard selection collapses **bold** again (not frozen!).
      f.view.dispatch({ selection: EditorSelection.cursor(0) });
      assert.equal(f.hasRevealedDelimiters(), false, "moving caret out of **bold** collapses delimiters normally");

      // Moving caret back into **bold** reveals again.
      f.view.dispatch({ selection: EditorSelection.cursor(10) });
      assert.equal(f.hasRevealedDelimiters(), true, "subsequent keyboard navigation reveals **bold** normally");
    } finally { f.dispose(); }
  });
}
