import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory } from "@codemirror/commands";
import { Compartment, EditorSelection, EditorState, StateEffect, StateField, Text, Transaction, type Range } from "@codemirror/state";
import { Decoration, EditorView, keymap, placeholder as placeholderText, runScopeHandlers, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import type { PluginUi } from "../../src/core/plugin-ui.ts";
import { parentThroughShadow, placeFocus } from "../focus-origin.ts";
import { claimHeldKey } from "../held-keys.ts";
import { composingQuestionKey } from "../plugin-question-keys.ts";
import { activeMatch, mountFind, findExtensions, findField, setFind } from "./find.ts";
import { codeHighlighting, type CodeSource } from "./highlighting.ts";
import { projectMarkdown, type CaretText, type RenderSpan } from "./markdown.ts";

type MarkdownUi = Pick<PluginUi, "mountMarkdown">;
type EditorUi = MarkdownUi & Pick<PluginUi, "highlightCode">;

// CodeMirror can transfer a DOM node to an equal widget instance.
const widgets = new WeakMap<HTMLElement, { span: RenderSpan; release: () => void }>();

class MarkdownWidget extends WidgetType {
  constructor(private readonly ui: MarkdownUi, private readonly signal: AbortSignal,
    private readonly span: RenderSpan) { super(); }

  eq(other: MarkdownWidget): boolean { return this.span.block === other.span.block && this.span.source === other.span.source; }

  toDOM(view: EditorView): HTMLElement {
    const { block, source } = this.span;
    const slot = view.dom.ownerDocument.createElement(block ? "div" : "span");
    slot.className = block ? "lh-md-editor-block" : "lh-md-editor-inline";
    const widget = this.ui.mountMarkdown(slot, { text: source }, { signal: this.signal });
    const size = block ? new ResizeObserver(() => view.requestMeasure()) : null;
    const paint = block ? null : new MutationObserver(() => view.requestMeasure());
    size?.observe(slot);
    paint?.observe(slot, { childList: true, subtree: true });
    widgets.set(slot, { span: this.span, release() { size?.disconnect(); paint?.disconnect(); widget.dispose(); } });
    return slot;
  }

  // Let CodeMirror establish the pointer selection in the source coordinate
  // space. An explicit modifier/middle click can still follow a host link.
  ignoreEvent(event: Event): boolean {
    if (event instanceof MouseEvent && event.target instanceof Element && event.target.closest("a") &&
      (event.metaKey || event.ctrlKey || event.button === 1)) return true;
    return !/^(?:mouse|pointer|touch)|^click$/.test(event.type);
  }

  destroy(dom: HTMLElement): void { widgets.get(dom)?.release(); widgets.delete(dom); }
}

const focus = StateEffect.define<boolean>();
const pointer = StateEffect.define<boolean>();
const pointerScroll = new WeakMap<EditorView, { head: number; yMargin: number }>();

type GestureSurface = EventTarget & { readonly ownerDocument: EventTarget & { readonly defaultView: EventTarget | null } };

export function watchPointerRelease(editor: GestureSurface, pointerId: number | undefined, finish: (allowScroll: boolean) => void) {
  const doc = editor.ownerDocument;
  const release = new AbortController();
  const options = { capture: true, signal: release.signal };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const end = (allowScroll: boolean) => {
    if (release.signal.aborted) return;
    release.abort();
    timer = setTimeout(() => finish(allowScroll), 0);
  };
  const normalRelease = () => end(true);
  doc.addEventListener("mouseup", normalRelease, options);
  doc.defaultView?.addEventListener("blur", normalRelease, { signal: release.signal });
  // Native selection drags can swallow mouseup. A drag from another surface
  // or cancellation of a different pointer must not release this hold.
  editor.addEventListener("dragend", () => end(false), options);
  if (pointerId !== undefined) doc.addEventListener("pointercancel", event => {
    if ("pointerId" in event && event.pointerId === pointerId) end(false);
  }, options);
  return () => { release.abort(); clearTimeout(timer); };
}

// CodeMirror places a caret on mousedown even if the user goes on to drag.
// Keep current widget geometry until CodeMirror has handled the gesture.
const pointerGesture = ViewPlugin.fromClass(class {
  private press?: PointerEvent;
  private stopRelease?: () => void;

  constructor(private readonly view: EditorView) {}

  pointerDown(event: PointerEvent) {
    if (event.isPrimary && event.button === 0) this.press = event;
  }

  pointerFinished(event: PointerEvent) {
    if (this.press?.pointerId === event.pointerId) this.press = undefined;
  }

  begin(event: MouseEvent) {
    if (event.button !== 0) return;
    const press = this.press;
    this.destroy();
    // The compatibility mousedown has no pointer ID. Only use the ID from
    // the corresponding press on this editor.
    const pointerId = press && press.target === event.target && press.isTrusted === event.isTrusted &&
      press.clientX === event.clientX && press.clientY === event.clientY ? press.pointerId : undefined;
    this.stopRelease = watchPointerRelease(this.view.contentDOM, pointerId, allowScroll => {
      const scroll = allowScroll ? pointerScroll.get(this.view) : undefined;
      pointerScroll.delete(this.view);
      const range = this.view.state.selection.main;
      this.view.dispatch({ effects: [pointer.of(false), ...(scroll && range.empty && range.head === scroll.head
        ? [EditorView.scrollIntoView(scroll.head, { y: "start", yMargin: scroll.yMargin })] : [])] });
    });
    this.view.dispatch({ effects: pointer.of(true) });
  }

  destroy() {
    this.press = undefined;
    this.stopRelease?.();
    pointerScroll.delete(this.view);
  }
}, { eventObservers: {
  pointerdown(event) { this.pointerDown(event); },
  pointerup(event) { this.pointerFinished(event); },
  pointercancel(event) { this.pointerFinished(event); },
  mousedown(event) { this.begin(event); },
} });

type DomCaret = { node: Node; offset: number };
function caretAt(doc: Document, { clientX: x, clientY: y }: MouseEvent): DomCaret | null {
  const caret = doc.caretPositionFromPoint?.(x, y);
  if (caret) return { node: caret.offsetNode, offset: caret.offset };
  const range = doc.caretRangeFromPoint?.(x, y);
  return range ? { node: range.startContainer, offset: range.startOffset } : null;
}

function domOffset(container: Element, caret: DomCaret): number {
  const range = container.ownerDocument.createRange();
  range.selectNodeContents(container);
  range.setEnd(caret.node, caret.offset);
  return range.toString().length;
}

function sourceOffset(container: Element, text: CaretText | undefined, caret: DomCaret, local = false): number | undefined {
  if (!text || !container.contains(caret.node)) return;
  const offset = domOffset(container, caret);
  if (local || container.textContent === text.value) return text.offsets[Math.min(offset, text.value.length)];
  // Math or other opaque inline children may add text the parser does not
  // spell out. Use an unambiguous visible text run when the whole box differs.
  const chunk = caret.node.nodeType === Node.TEXT_NODE ? caret.node.textContent : null;
  if (chunk) {
    const index = text.value.indexOf(chunk);
    if (index >= 0 && text.value.lastIndexOf(chunk) === index) return text.offsets[index + caret.offset];
  }
}

function caretInBlock(widget: Element, span: RenderSpan, event: MouseEvent): number | undefined {
  if (!span.caret || !(event.target instanceof Element)) return;
  const caret = caretAt(widget.ownerDocument, event);
  if (!caret || !widget.contains(caret.node)) return;
  const { kind, text } = span.caret;
  let offset: number | undefined;
  if (kind === "heading") {
    const heading = widget.querySelector("h1,h2,h3,h4,h5,h6");
    if (heading) offset = sourceOffset(heading, text[0], caret);
  } else if (kind === "table") {
    const cell = event.target.closest("th,td");
    if (cell) offset = sourceOffset(cell, text[Array.from(widget.querySelectorAll("th,td")).indexOf(cell as HTMLTableCellElement)], caret);
  } else if (kind === "container") {
    offset = sourceOffset(widget, text[0], caret);
  } else {
    const code = widget.querySelector("pre code");
    if (!code || !code.contains(caret.node)) return;
    let row = caret.node;
    while (row.parentNode && row.parentNode !== code) row = row.parentNode;
    const index = row instanceof Element ? Array.from(code.children).indexOf(row) : -1;
    // Streamdown's highlighted <code> emits one direct span per source row
    // without newline text between spans. Verify the row before using it.
    if (index >= 0 && code.children.length === text.length && row instanceof Element &&
      (row.textContent === text[index]?.value || row.textContent === "\n" && text[index]?.value === "")) {
      offset = sourceOffset(row, text[index], caret, true);
    } else if (code.textContent?.startsWith(text.map(row => row.value).join("\n"))) {
      const lines = code.textContent.slice(0, domOffset(code, caret)).split("\n");
      offset = text[lines.length - 1]?.offsets[lines.at(-1)?.length ?? 0];
    }
  }
  return offset === undefined ? undefined : offset - span.from;
}

const blockPointerSelection = EditorView.mouseSelectionStyle.of((view, start) => {
  if (start.button !== 0 || start.detail !== 1 || !(start.target instanceof Element)) return null;
  const widget = start.target.closest(".lh-md-editor-block");
  if (!widget) return null;
  const span = widget instanceof HTMLElement ? widgets.get(widget)?.span : undefined;
  if (!span) return null;
  const from = view.posAtDOM(widget);
  const rect = widget.getBoundingClientRect();
  const viewport = view.scrollDOM.getBoundingClientRect();
  const semantic = caretInBlock(widget, span, start);
  // Diagrams, rules, and rendered formulas need not expose source glyphs.
  // Where no reliable DOM caret exists, reveal a nearby source row instead.
  const first = view.state.doc.lineAt(from).number;
  const last = view.state.doc.lineAt(from + span.source.length).number;
  const fraction = Math.max(0, Math.min(1, (start.clientY - rect.top) / Math.max(1, rect.height)));
  const line = view.state.doc.line(Math.min(last, first + Math.floor(fraction * (last - first + 1))));
  let anchor = semantic === undefined ? line.from : from + semantic;
  let selection = view.state.selection;
  return {
    update(update) {
      if (update.docChanged) { anchor = update.changes.mapPos(anchor); selection = selection.map(update.changes); }
    },
    get(event, extend) {
      const head = event === start ? anchor : view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
      if (event === start && !extend && rect.height > viewport.height / 2) {
        const yMargin = Math.max(0, Math.min(viewport.height - 1, start.clientY - viewport.top));
        // Reveal and scroll together once the gesture becomes a caret.
        pointerScroll.set(view, { head, yMargin });
      }
      return extend ? selection.replaceRange(selection.main.extend(head)) : EditorSelection.single(anchor, head);
    },
  };
});

function liveMarkdown(ui: EditorUi, signal: AbortSignal) {
  const delimiter = Decoration.mark({ class: "lh-md-editor-delimiter" });
  const hidden = Decoration.replace({});
  const textMark: Record<string, Decoration> = {
    strong: Decoration.mark({ tagName: "strong" }),
    emphasis: Decoration.mark({ tagName: "em" }),
    delete: Decoration.mark({ tagName: "del" }),
    inlineCode: Decoration.mark({ tagName: "code", attributes: { "data-streamdown": "inline-code" } }),
  };
  type Projection = ReturnType<typeof projectMarkdown>;
  function decorate(state: EditorState, { lines, spans }: Projection, focused: boolean) {
    const ranges: Range<Decoration>[] = [], atoms: Range<Decoration>[] = [];
    const caret = state.selection.main;
    const hit = activeMatch(state);
    const finds = (from: number, to: number) => hit !== undefined && hit.from < to && from < hit.to;
    const at = (from: number, to: number) => focused && caret.empty && from <= caret.head && caret.head <= to;
    let revealedDiagram: number | undefined;
    for (const line of lines) {
      const attrs: Record<string, string> = {};
      if (line.heading) attrs["data-lh-md-heading"] = String(line.heading);
      const code = line.code;
      if (code && (!code.reveal || (at(code.reveal.from, code.reveal.to) || finds(code.reveal.from, code.reveal.to)))) {
        attrs["data-lh-md-code"] = code.part;
        if (code.marker && !at(line.from, line.from + line.text.length) && !finds(line.from, line.from + line.text.length)) {
          attrs["data-lh-md-code-fence"] = "";
          ranges.push(hidden.range(line.from, line.from + line.text.length));
        }
      }
      if (line.quote) attrs["data-lh-md-quote"] = "";
      if (line.list) attrs["data-lh-md-list"] = "";
      if (line.gap) attrs["data-lh-md-gap"] = line.gap;
      if (line.list || line.quote) attrs.style = `--lh-md-list-depth:${line.list};--lh-md-quote-depth:${line.quote};--lh-md-item-start:${line.top};--lh-md-item-end:${line.bottom}`;
      const reveal = at(line.from, line.from + line.prefix) || finds(line.from, line.from + line.prefix) || !!line.heading && at(line.from, line.from + line.text.length);
      if (line.marker && !reveal) attrs["data-lh-md-marker"] = line.marker;
      if (Object.keys(attrs).length) ranges.push(Decoration.line({ attributes: attrs }).range(line.from));
      if (line.prefix) ranges.push((reveal ? delimiter : hidden).range(line.from, line.from + line.prefix));
    }
    function visit(span: RenderSpan) {
      const { from, to, kind, delimiters } = span;
      if (kind === "heading" || kind === "list" || kind === "blockquote" || kind === "code") {
        const closing = delimiters?.[1];
        if (kind === "heading" && closing && /^ {0,3}#/.test(span.source)) {
          ranges.push((at(from, to) || finds(closing.from, closing.to) ? delimiter : hidden).range(closing.from, closing.to));
        } else if (kind === "code") {
          for (const { from, to } of delimiters ?? []) ranges.push(delimiter.range(from, to));
        }
        span.children.forEach(visit);
        return;
      }
      const mark = kind && textMark[kind];
      const [left, right] = delimiters ?? [];
      if (mark && left && right && !span.source.includes("\n")) {
        for (const marker of [left, right]) {
          ranges.push((at(from, to) || finds(marker.from, marker.to) ? delimiter : hidden).range(marker.from, marker.to));
        }
        if (left.to < right.from) ranges.push(mark.range(left.to, right.from));
        span.children.forEach(visit);
        return;
      }
      // A rendered replacement can hide a document match. Temporarily
      // expose just the hit's source, without moving the editor selection.
      if (at(from, to) || finds(from, to)) {
        if (kind === "diagram") revealedDiagram = from;
        for (const { from, to } of delimiters ?? []) ranges.push(delimiter.range(from, to));
        span.children.forEach(visit);
        return;
      }
      const range = Decoration.replace({
        block: span.block, inclusive: span.block,
        widget: new MarkdownWidget(ui, signal, span),
      }).range(span.from, span.to);
      ranges.push(range);
      if (!span.block) atoms.push(range);
    }
    spans.forEach(visit);
    return { decorations: Decoration.set(ranges, true), atoms: Decoration.set(atoms, true), revealedDiagram };
  }
  const field = StateField.define<{ projection: Projection; decorations: DecorationSet; atoms: DecorationSet;
    focused: boolean; holding: boolean; revealedDiagram: number | undefined }>({
    create(state) {
      const projection = projectMarkdown(state.doc.toString());
      return { projection, focused: false, holding: false, ...decorate(state, projection, false) };
    },
    update(previous, transaction) {
      const focusChange = transaction.effects.find(effect => effect.is(focus));
      const focused = focusChange?.value ?? previous.focused;
      const holding = transaction.effects.find(effect => effect.is(pointer))?.value ?? previous.holding;
      if (!transaction.docChanged) {
        if (holding) return { ...previous, focused, holding };
        const before = activeMatch(transaction.startState);
        const after = activeMatch(transaction.state);
        if (!transaction.selection && focused === previous.focused && holding === previous.holding && before === after) return previous;
      }
      const projection = transaction.docChanged ? projectMarkdown(transaction.newDoc.toString()) : previous.projection;
      return { projection, focused, holding, ...decorate(transaction.state, projection, focused) };
    },
    // Height-changing block replacements must be direct state decorations.
    provide: field => [EditorView.decorations.from(field, value => value.decorations),
      EditorView.atomicRanges.of(view => view.state.field(field).atoms)],
  });
  return [field, pointerGesture, blockPointerSelection, EditorView.focusChangeEffect.of((_, focused) => focus.of(focused)),
    syntaxMarks(ui.highlightCode, signal, state => state.field(field))];
}

const syntaxReady = StateEffect.define<null>();
function syntaxMarks(highlight: PluginUi["highlightCode"], signal: AbortSignal,
  live: (state: EditorState) => { projection: ReturnType<typeof projectMarkdown>; revealedDiagram: number | undefined }) {
  return ViewPlugin.fromClass(class {
    decorations = Decoration.none;
    private blocks: { from: number; source: CodeSource }[] = [];
    private readonly coloring;

    constructor(view: EditorView) {
      this.coloring = codeHighlighting(highlight, signal, () => view.dispatch({ effects: syntaxReady.of(null) }));
      this.refresh(view, false);
    }

    private refresh(view: EditorView, editing: boolean) {
      const { projection, revealedDiagram } = live(view.state);
      const { from, to } = view.viewport;
      this.blocks = projection.fences.flatMap(fence => {
        if (fence.bodyTo <= from || fence.bodyFrom >= to || fence.bodyTo <= fence.bodyFrom ||
          fence.bodyTo - fence.bodyFrom > 24_000 ||
          (fence.reveal && revealedDiagram !== fence.from)) return [];
        return [{ from: fence.bodyFrom, source: { language: fence.language, text: view.state.sliceDoc(fence.bodyFrom, fence.bodyTo) } }];
      });
      this.coloring.update(this.blocks.map(block => block.source), editing);
      this.paint();
    }

    private paint() {
      const marks = this.blocks.flatMap(({ from, source }) => this.coloring.get(source).map(token => {
        const style = [token.light && `--lh-md-editor-token-light:${token.light}`, token.dark && `--lh-md-editor-token-dark:${token.dark}`].filter(Boolean).join(";");
        return Decoration.mark({ class: "lh-md-editor-token", attributes: { style } }).range(from + token.from, from + token.to);
      }));
      this.decorations = Decoration.set(marks, true);
    }

    update(update: ViewUpdate) {
      const before = live(update.startState), after = live(update.state);
      if (update.docChanged || update.viewportChanged || before.revealedDiagram !== after.revealedDiagram) this.refresh(update.view, update.docChanged);
      else if (update.transactions.some(transaction => transaction.effects.some(effect => effect.is(syntaxReady)))) this.paint();
    }

    destroy() { this.coloring.dispose(); }
  }, { decorations: plugin => plugin.decorations });
}

export interface EditorSettings { label: string; placeholder?: string; disabled?: boolean; readOnly?: boolean; find?: string }
export interface EditorOptions {
  text: string;
  settings: EditorSettings;
  signal: AbortSignal;
  /** Only edits by the learner, never setText(). */
  onEdit(text: string): void;
  registerTab(editor: HTMLElement, handle: (event: KeyboardEvent) => boolean): { dispose(): void } | undefined;
}

/** Leave the text, but stay in its panel, dialog or window so the next Escape
 * closes that. Plain blur would hand the next Escape to the chat's turn. */
export function leaveEditor(editor: HTMLElement, container: HTMLElement): void {
  // From outside the container: CodeMirror's own scroller is focusable too.
  for (let node = parentThroughShadow(container); node; node = parentThroughShadow(node)) {
    if (node.getAttribute("tabindex") === "-1") { placeFocus(node as HTMLElement); return; }
  }
  editor.blur();
}

export function mountEditor(container: HTMLElement, ui: EditorUi, { text, settings: initial, signal, onEdit, registerTab }: EditorOptions) {
  let settings = initial;
  let external = false;
  let blurredSelection: EditorSelection | undefined;
  let find: ReturnType<typeof mountFind> | undefined;
  let tab: { dispose(): void } | undefined;
  const lifetime = new AbortController();
  const configurable = new Compartment();
  const configuration = ({ label, placeholder, disabled, readOnly }: EditorSettings) => [
    EditorView.contentAttributes.of({ class: "lh-prose", "aria-label": label, spellcheck: "true",
      ...(disabled && { "aria-disabled": "true" }), ...(readOnly && { "aria-readonly": "true" }) }),
    EditorView.editable.of(!disabled), EditorState.readOnly.of(!!(disabled || readOnly)),
    ...(placeholder ? [placeholderText(placeholder)] : []),
  ];
  // A handler ends when its node is moved, so claim Tab again on each focus.
  const claimTab = (view: EditorView) => {
    tab?.dispose();
    tab = view.hasFocus && !settings.disabled && !settings.readOnly
      ? registerTab(view.contentDOM, event => runScopeHandlers(view, event, "editor")) : undefined;
  };
  const doc = Text.of(text.split(/\r\n?|\n/));
  const view = new EditorView({ parent: container, state: EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [
    history(), keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]), EditorView.lineWrapping,
    configurable.of(configuration(settings)),
    EditorView.domEventObservers({ focus(_event, view) { blurredSelection = undefined; claimTab(view); }, blur(event, view) {
      // CodeMirror's legacy clipboard fallback can focus a temporary input
      // inside the editor's slot without moving the user to another surface.
      if (event.relatedTarget instanceof Node && container.contains(event.relatedTarget)) return;
      queueMicrotask(() => {
        if (signal.aborted || !view.dom.isConnected || view.hasFocus) return;
        const native = view.contentDOM.ownerDocument.getSelection();
        // Clear only our DOM range. Recreating a DOM caret inside the editor
        // after blur can focus it again; keep the caret in editor state instead.
        if (native && !native.isCollapsed && view.contentDOM.contains(native.anchorNode) && view.contentDOM.contains(native.focusNode)) {
          native.removeAllRanges();
        }
        const { main } = view.state.selection;
        if (!main.empty) {
          // Ordinary blur still leaves a caret. focus() can resume the
          // selection that was just in use before focus left.
          blurredSelection = view.state.selection;
          view.dispatch({ selection: EditorSelection.cursor(main.head), annotations: Transaction.addToHistory.of(false) });
        }
      });
    } }),
    findExtensions, liveMarkdown(ui, signal),
    EditorView.updateListener.of(update => {
      if (update.startState.field(findField) !== update.state.field(findField)) find?.refresh();
      if (!update.docChanged) return;
      blurredSelection = undefined;
      if (!external && !signal.aborted) onEdit(update.state.doc.toString());
    }),
  ] }) });
  if (settings.find) find = mountFind(container, view, settings.find);
  find?.enable(!settings.disabled);
  // Before CodeMirror, whose own Escape only collapses a selection.
  container.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented ||
      composingQuestionKey(event) || view.composing) return;
    const finding = find?.isOpen();
    if (!finding && event.target !== view.contentDOM) return;
    event.preventDefault();
    event.stopPropagation();
    // Holding the key must not go on to close what contains the editor.
    claimHeldKey(event);
    if (finding) find?.close();
    else leaveEditor(view.contentDOM, container);
  }, { capture: true, signal: lifetime.signal });
  const endScrollKey = {};
  return {
    scrollToEnd(takeIntent: () => boolean) {
      view.requestMeasure({
        key: endScrollKey,
        read: () => undefined,
        // CodeMirror can redraw the virtualized content before this phase.
        // Clamp to the current extent without moving the caret or ancestors.
        write() { if (takeIntent()) view.scrollDOM.scrollTop = Number.MAX_SAFE_INTEGER; },
      });
    },
    focus() {
      const selection = blurredSelection ?? view.state.selection;
      view.dispatch({ selection, annotations: Transaction.addToHistory.of(false) });
      view.focus();
    },
    setText(next: string) {
      const before = view.state.doc.toString();
      const after = view.state.toText(next).toString();
      if (before === after) return;
      external = true;
      try {
        view.dispatch({
          changes: after.startsWith(before)
            ? { from: before.length, insert: after.slice(before.length) }
            : { from: 0, to: before.length, insert: after },
          annotations: isolateHistory.of("full"),
        });
      } finally { external = false; }
    },
    configure(next: EditorSettings) {
      const previous = settings;
      settings = next;
      if (previous.label !== next.label || previous.placeholder !== next.placeholder ||
        !!previous.disabled !== !!next.disabled || !!previous.readOnly !== !!next.readOnly) {
        view.dispatch({ effects: configurable.reconfigure(configuration(next)) });
        claimTab(view);
      }
      if (previous.find !== next.find) {
        find?.dispose();
        view.dispatch({ effects: setFind.of("") });
        find = next.find ? mountFind(container, view, next.find) : undefined;
      }
      find?.enable(!next.disabled);
    },
    dispose() { lifetime.abort(); find?.dispose(); tab?.dispose(); view.destroy(); },
  };
}
