import { defaultKeymap, history, historyKeymap, isolateHistory } from "@codemirror/commands";
import { EditorSelection, EditorState, StateEffect, StateField, type Range } from "@codemirror/state";
import { Decoration, drawSelection, EditorView, keymap, placeholder, WidgetType, type DecorationSet } from "@codemirror/view";
import type { PluginUi } from "learnharness-plugin-api";
import { renderSpans, type CaretText, type RenderSpan } from "./markdown.ts";

type MarkdownUi = Pick<PluginUi, "mountMarkdown">;

// CodeMirror can transfer a DOM node to an equal widget instance.
const widgets = new WeakMap<HTMLElement, { span: RenderSpan; release: () => void }>();

class MarkdownWidget extends WidgetType {
  constructor(private readonly ui: MarkdownUi, private readonly signal: AbortSignal,
    private readonly span: RenderSpan) { super(); }

  eq(other: MarkdownWidget): boolean { return this.span.block === other.span.block && this.span.source === other.span.source; }

  toDOM(view: EditorView): HTMLElement {
    const { block, source } = this.span;
    const slot = view.dom.ownerDocument.createElement(block ? "div" : "span");
    slot.className = block ? "lh-notes-block" : "lh-notes-inline";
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
  const widget = start.target.closest(".lh-notes-block");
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
        // Replacing a tall chart/code block with source changes its height map.
        // Anchor the new source caret at the click, not at an old block edge.
        queueMicrotask(() => {
          const range = view.state.selection.main;
          if (view.dom.isConnected && range.empty && range.head === head) {
            view.dispatch({ effects: EditorView.scrollIntoView(head, { y: "start", yMargin }) });
          }
        });
      }
      return extend ? selection.replaceRange(selection.main.extend(head)) : EditorSelection.single(anchor, head);
    },
  };
});

function liveMarkdown(ui: MarkdownUi, signal: AbortSignal) {
  function decorate(state: EditorState, spans: readonly RenderSpan[], focused: boolean) {
    const ranges: Range<Decoration>[] = [], atoms: Range<Decoration>[] = [];
    function visit(span: RenderSpan) {
      const editing = focused && state.selection.ranges.some(range => range.empty
        ? span.from <= range.from && range.from <= span.to
        : span.from < range.to && range.from < span.to);
      if (editing) { span.children.forEach(visit); return; }
      const range = Decoration.replace({
        block: span.block, inclusive: span.block,
        widget: new MarkdownWidget(ui, signal, span),
      }).range(span.from, span.to);
      ranges.push(range);
      if (!span.block) atoms.push(range);
    }
    spans.forEach(visit);
    return { decorations: Decoration.set(ranges, true), atoms: Decoration.set(atoms, true) };
  }
  const field = StateField.define<{ spans: readonly RenderSpan[]; decorations: DecorationSet; atoms: DecorationSet; focused: boolean }>({
    create(state) {
      const spans = renderSpans(state.doc.toString());
      return { spans, focused: false, ...decorate(state, spans, false) };
    },
    update(previous, transaction) {
      const focusChange = transaction.effects.find(effect => effect.is(focus));
      const focused = focusChange?.value ?? previous.focused;
      if (!transaction.docChanged && !transaction.selection && focused === previous.focused) return previous;
      const spans = transaction.docChanged ? renderSpans(transaction.newDoc.toString()) : previous.spans;
      return { spans, focused, ...decorate(transaction.state, spans, focused) };
    },
    // Height-changing block replacements must be direct state decorations.
    provide: field => [EditorView.decorations.from(field, value => value.decorations),
      EditorView.atomicRanges.of(view => view.state.field(field).atoms)],
  });
  return [field, blockPointerSelection, EditorView.focusChangeEffect.of((_, focused) => focus.of(focused))];
}

export function mountEditor(container: HTMLElement, ui: MarkdownUi, text: string, signal: AbortSignal, onEdit: (text: string) => void) {
  let external = false;
  const view = new EditorView({ parent: container, state: EditorState.create({ doc: text, extensions: [
    history(), drawSelection(), keymap.of([...defaultKeymap, ...historyKeymap]), EditorView.lineWrapping,
    EditorView.contentAttributes.of({ "aria-label": "Session notes", spellcheck: "true" }),
    placeholder("Write notes…"), liveMarkdown(ui, signal),
    EditorView.updateListener.of(update => { if (!external && update.docChanged && !signal.aborted) onEdit(update.state.doc.toString()); }),
  ] }) });
  return {
    update(next: string) {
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
    dispose: () => view.destroy(),
  };
}
