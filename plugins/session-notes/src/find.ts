import { EditorSelection, StateEffect, StateField, type EditorState, type Range, type Text } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";

type Match = { from: number; to: number };
type NoteFindState = { query: string; matches: readonly Match[]; index: number };
const closed: NoteFindState = { query: "", matches: [], index: -1 };

export function noteMatches(doc: Text, query: string): Match[] {
  if (!query) return [];
  // Find is literal. With a Unicode regexp, every offset still addresses the
  // original document, even for text whose case conversion changes length.
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(literal, "giu");
  const matches: Match[] = [];
  let from = 0;
  for (const line of doc.iterLines()) {
    for (const hit of line.matchAll(pattern)) matches.push({ from: from + hit.index, to: from + hit.index + hit[0].length });
    from += line.length + 1;
  }
  return matches;
}

function firstFrom(matches: readonly Match[], from: number): number {
  let lo = 0, hi = matches.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (matches[mid]!.from < from) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export const setNoteFind = StateEffect.define<string>();
export const stepNoteFind = StateEffect.define<1 | -1>();
export const noteFindField = StateField.define<NoteFindState>({
  create: () => closed,
  update(previous, transaction) {
    const query = transaction.effects.find(effect => effect.is(setNoteFind))?.value ?? previous.query;
    if (!query) return closed;
    const changedQuery = query !== previous.query;
    const matches = changedQuery || transaction.docChanged ? noteMatches(transaction.newDoc, query) : previous.matches;
    const length = matches.length;
    const anchor = previous.matches[previous.index]?.from;
    let index = !length ? -1 : changedQuery || anchor === undefined ? 0 : previous.index;
    if (length && transaction.docChanged && !changedQuery && anchor !== undefined) {
      index = Math.min(length - 1, firstFrom(matches, transaction.changes.mapPos(anchor, 1)));
    }
    const step = transaction.effects.find(effect => effect.is(stepNoteFind))?.value;
    if (length && step) index = (index + step + length) % length;
    return query === previous.query && matches === previous.matches && index === previous.index ? previous : { query, matches, index };
  },
});

export function activeNoteMatch(state: EditorState): Match | undefined {
  const find = state.field(noteFindField);
  return find.matches[find.index];
}

const matchMark = Decoration.mark({ class: "lh-notes-find-match" });
const currentMark = Decoration.mark({ class: "lh-notes-find-current" });
const noteFindHighlights = ViewPlugin.fromClass(class {
  decorations = Decoration.none;
  constructor(view: EditorView) { this.paint(view); }
  update(update: ViewUpdate) {
    if (update.viewportChanged || update.startState.field(noteFindField) !== update.state.field(noteFindField)) this.paint(update.view);
  }
  private paint(view: EditorView) {
    const { matches, index } = view.state.field(noteFindField);
    const marks: Range<Decoration>[] = [];
    // Count the whole note, but never allocate DOM decorations for matches
    // inside off-screen, virtualized or replaced Markdown ranges.
    for (const range of view.visibleRanges) {
      if (range.from === range.to) continue;
      let i = firstFrom(matches, range.from);
      if (i > 0 && matches[i - 1]!.to > range.from) i--;
      for (; i < matches.length && matches[i]!.from < range.to; i++) {
        const match = matches[i]!;
        marks.push((i === index ? currentMark : matchMark).range(Math.max(range.from, match.from), Math.min(range.to, match.to)));
      }
    }
    this.decorations = Decoration.set(marks, true);
  }
}, { decorations: plugin => plugin.decorations });

export const noteFindExtensions = [noteFindField, noteFindHighlights, EditorView.scrollMargins.of(view => {
  const panel = view.dom.parentElement?.querySelector<HTMLElement>(":scope > .lh-notes-find[data-open=true]");
  if (!panel) return null;
  // The document's top inset clears the pill on the first row. Keep later
  // matches clear of it when CodeMirror scrolls them through the viewport.
  const top = panel.getBoundingClientRect().bottom - view.scrollDOM.getBoundingClientRect().top;
  return { top: Math.max(0, top) };
})];

// Small, static geometric icons; no external resources or user-provided HTML.
const magnifier = "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6";
const up = "M 7 14 L 12 9 L 17 14";
const down = "M 7 10 L 12 15 L 17 10";
let nextFindId = 0;

export function mountNoteFind(container: HTMLElement, view: EditorView) {
  const doc = container.ownerDocument;
  const lifetime = new AbortController();
  const options = { signal: lifetime.signal };
  const button = (label: string, icon: string, title = label) => {
    const el = doc.createElement("button");
    el.type = "button";
    el.className = "lh-notes-find-button";
    el.setAttribute("aria-label", label);
    el.title = title;
    const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = doc.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", icon);
    svg.append(path);
    el.append(svg);
    return el;
  };
  const shell = doc.createElement("div");
  shell.className = "lh-notes-find";
  const toggle = button("Find in notes", magnifier);
  toggle.classList.add("lh-notes-find-toggle");
  const panel = doc.createElement("div");
  panel.id = "lh-notes-find-" + String(++nextFindId);
  panel.className = "lh-notes-find-field";
  toggle.setAttribute("aria-controls", panel.id);
  panel.setAttribute("role", "search");
  panel.setAttribute("aria-label", "Notes Find");
  panel.hidden = true;
  const input = doc.createElement("input");
  input.type = "text";
  input.className = "lh-input";
  input.placeholder = "Find in notes…";
  input.setAttribute("aria-label", "Find in notes");
  input.setAttribute("aria-description", "Searches this note’s Markdown, including code and formulas.");
  input.spellcheck = false;
  input.maxLength = 1024;
  const count = doc.createElement("span");
  count.className = "lh-notes-find-count";
  count.setAttribute("aria-hidden", "true");
  const status = doc.createElement("output");
  status.className = "sr-only";
  status.setAttribute("aria-live", "polite");
  const previous = button("Previous note match", up, "Previous match (Shift+Enter)");
  const next = button("Next note match", down, "Next match (Enter)");
  panel.append(input, count, status, previous, next);
  shell.append(panel, toggle);
  container.prepend(shell);
  const show = (open: boolean) => {
    panel.hidden = !open;
    shell.dataset.open = String(open);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", open ? "Close note Find" : "Find in notes");
    toggle.setAttribute("aria-keyshortcuts", open ? "Escape" : "Control+F Meta+F");
    toggle.title = open ? "Close Find (Esc)" : "Find in notes (Ctrl/⌘+F)";
  };
  show(false);

  const refresh = () => {
    const { query, matches, index } = view.state.field(noteFindField);
    const length = matches.length;
    count.textContent = query ? (length ? String(index + 1) + "/" + String(length) : "0/0") : "";
    status.textContent = query ? (length ? "Match " + String(index + 1) + " of " + String(length) : "No matches") : "";
    previous.disabled = next.disabled = !length;
  };
  const reveal = () => {
    const active = activeNoteMatch(view.state);
    if (active) view.dispatch({ effects: EditorView.scrollIntoView(EditorSelection.range(active.from, active.to), { y: "nearest", yMargin: 12 }) });
  };
  const query = () => {
    view.dispatch({ effects: setNoteFind.of(input.value) });
    reveal();
  };
  const step = (direction: 1 | -1) => {
    view.dispatch({ effects: stepNoteFind.of(direction) });
    reveal();
  };
  const open = () => {
    if (panel.hidden) {
      show(true);
      // Reopening retains the query, but doesn't yank the reading position.
      view.dispatch({ effects: setNoteFind.of(input.value) });
    }
    input.focus({ preventScroll: true });
    input.select();
  };
  const close = () => {
    show(false);
    view.dispatch({ effects: setNoteFind.of("") });
    view.focus();
  };
  const claim = (event: KeyboardEvent) => { event.preventDefault(); event.stopPropagation(); };
  let escapeHeld = false;
  const keydown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || view.composing ||
      event.target !== doc.activeElement || container.closest("[hidden], [inert], [aria-hidden=true]")) return;
    const modified = event.metaKey || event.ctrlKey;
    if (modified && !event.altKey && !event.shiftKey &&
      (event.key.toLowerCase() === "f" || (event.key.length === 1 && event.key > "\x7f" && event.code === "KeyF"))) {
      claim(event);
      open();
    } else if (event.key === "Escape" && !modified && !event.altKey && (!panel.hidden || event.repeat && escapeHeld)) {
      claim(event);
      if (!panel.hidden) { escapeHeld = true; close(); }
    } else if (event.target === input && event.key === "Enter" && !modified && !event.altKey) {
      claim(event);
      step(event.shiftKey ? -1 : 1);
    } else if (event.target instanceof Node && shell.contains(event.target) && event.target !== input &&
      !modified && !event.altKey && (event.key === "Enter" || event.key === " ")) {
      // Keep native button activation without letting the note control's
      // keyboard event fall through to the lesson.
      event.stopPropagation();
    }
  };
  input.addEventListener("input", query, options);
  toggle.addEventListener("click", () => { if (panel.hidden) open(); else close(); }, options);
  previous.addEventListener("click", () => step(-1), options);
  next.addEventListener("click", () => step(1), options);
  for (const control of [previous, next]) {
    control.addEventListener("mousedown", event => event.preventDefault(), options); // Keep the search caret.
  }
  container.addEventListener("keydown", keydown, options);
  container.addEventListener("keyup", event => { if (event.key === "Escape") escapeHeld = false; }, options);
  refresh();
  return { refresh, dispose() { lifetime.abort(); shell.remove(); } };
}
