import { defaultKeymap, history, historyKeymap, isolateHistory } from "@codemirror/commands";
import { EditorSelection, EditorState, StateEffect, StateField, type Range } from "@codemirror/state";
import { Decoration, drawSelection, EditorView, keymap, placeholder, WidgetType, type DecorationSet } from "@codemirror/view";
import type { PluginUi } from "learnharness-plugin-api";
import { renderSpans, type RenderSpan } from "./markdown.ts";

type MarkdownUi = Pick<PluginUi, "mountMarkdown">;

// CodeMirror can transfer a DOM node to an equal widget instance.
const widgetReleases = new WeakMap<HTMLElement, () => void>();

class MarkdownWidget extends WidgetType {
  constructor(private readonly ui: MarkdownUi, private readonly signal: AbortSignal,
    private readonly block: boolean, private readonly source: string) { super(); }

  eq(other: MarkdownWidget): boolean { return this.block === other.block && this.source === other.source; }

  toDOM(view: EditorView): HTMLElement {
    const slot = view.dom.ownerDocument.createElement(this.block ? "div" : "span");
    slot.className = this.block ? "lh-notes-block" : "lh-notes-inline";
    const widget = this.ui.mountMarkdown(slot, { text: this.source }, { signal: this.signal });
    const size = this.block ? new ResizeObserver(() => view.requestMeasure()) : null;
    const paint = this.block ? null : new MutationObserver(() => view.requestMeasure());
    size?.observe(slot);
    paint?.observe(slot, { childList: true, subtree: true });
    widgetReleases.set(slot, () => { size?.disconnect(); paint?.disconnect(); widget.dispose(); });
    return slot;
  }

  // Let CodeMirror establish the pointer selection in the source coordinate
  // space. An explicit modifier/middle click can still follow a host link.
  ignoreEvent(event: Event): boolean {
    if (event instanceof MouseEvent && event.target instanceof Element && event.target.closest("a") &&
      (event.metaKey || event.ctrlKey || event.button === 1)) return true;
    return !/^(?:mouse|pointer|touch)|^click$/.test(event.type);
  }

  destroy(dom: HTMLElement): void { widgetReleases.get(dom)?.(); widgetReleases.delete(dom); }
}

const focus = StateEffect.define<boolean>();

const blockPointerSelection = EditorView.mouseSelectionStyle.of((view, start) => {
  if (start.button !== 0 || start.detail !== 1 || !(start.target instanceof Element)) return null;
  const widget = start.target.closest(".lh-notes-block");
  if (!widget) return null;
  const from = view.posAtDOM(widget);
  const block = view.lineBlockAt(from);
  const first = view.state.doc.lineAt(from);
  const last = view.state.doc.lineAt(block.to);
  const code = widget.querySelector('[data-streamdown="code-block-body"] pre');
  const fenced = !!code && /^ {0,3}(?:`{3,}|~{3,})/.test(first.text) && last.number > first.number + 1;
  const rect = (code ?? widget).getBoundingClientRect();
  const viewport = view.scrollDOM.getBoundingClientRect();
  const startLine = fenced ? first.number + 1 : first.number;
  const endLine = fenced ? last.number - 1 : last.number;
  // Fenced code has a rendered row per source row, plus hidden delimiters.
  // For other blocks, map vertically to the corresponding part of the source.
  const fraction = Math.max(0, Math.min(1, (start.clientY - rect.top) / Math.max(1, rect.height)));
  const line = view.state.doc.line(Math.min(endLine, startLine + Math.floor(fraction * (endLine - startLine + 1))));
  let anchor = line.from + Math.min(line.length, Math.max(0, Math.round((start.clientX - rect.left) / view.defaultCharacterWidth)));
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
        block: span.block, inclusive: false,
        widget: new MarkdownWidget(ui, signal, span.block, span.source),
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
