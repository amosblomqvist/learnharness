import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorState, Text, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { parseHTML } from "linkedom";
import { activeMatch, findField, findMatches, mountFind, setFind, stepFind } from "../components/markdown-editor/find.ts";

test("literal Unicode matches use the original UTF-16 document offsets", () => {
  const lines = ["İ😀 café [a+b]", "CAfÉ 🙂 café [a+b]"];
  const doc = Text.of(lines);
  const text = lines.join("\n");
  assert.deepEqual(findMatches(doc, "CaFé"), [text.indexOf("café"), text.indexOf("CAfÉ"), text.lastIndexOf("café")].map(from => ({ from, to: from + 4 })));
  assert.deepEqual(findMatches(doc, "[a+b]"), [text.indexOf("["), text.lastIndexOf("[")].map(from => ({ from, to: from + 5 })));
  assert.deepEqual(findMatches(doc, "😀"), [{ from: 1, to: 3 }]);
  assert.deepEqual(findMatches(doc, ""), []);
  assert.deepEqual(findMatches(doc, ".*"), []);
});

test("starts at the first hit, wraps in both directions and never changes the selection or text", () => {
  const initial = EditorState.create({ doc: "alpha\nBeta alpha\nALPHA", selection: { anchor: 8, head: 11 }, extensions: findField });
  let state = initial.update({ effects: setFind.of("alpha") }).state;
  assert.equal(state.field(findField).matches.length, 3);
  assert.deepEqual(activeMatch(state), { from: 0, to: 5 });
  state = state.update({ effects: stepFind.of(-1) }).state;
  assert.deepEqual(activeMatch(state), { from: 17, to: 22 });
  state = state.update({ effects: stepFind.of(1) }).state;
  assert.deepEqual(activeMatch(state), { from: 0, to: 5 });
  state = state.update({ effects: setFind.of("not here") }).state;
  assert.equal(activeMatch(state.update({ effects: stepFind.of(1) }).state), undefined);
  assert.ok(state.selection.eq(initial.selection));
  assert.equal(state.doc, initial.doc);
  assert.equal(initial.field(findField).query, "");
});

test("edits and independent editors do not leave stale or shared results", () => {
  let state = EditorState.create({ doc: "hit hit", extensions: findField });
  state = state.update({ effects: setFind.of("hit") }).state;
  state = state.update({ effects: stepFind.of(1) }).state;
  state = state.update({ changes: { from: 0, insert: "hit\n" } }).state;
  assert.equal(state.field(findField).index, 2, "the current hit follows its source through edits");
  state = state.update({ changes: { from: 7, to: 11, insert: " no" } }).state;
  assert.equal(state.field(findField).index, 1, "a removed hit falls back to the last surviving match");
  state = state.update({ effects: setFind.of("") }).state;
  assert.equal(state.field(findField).matches.length, 0);
  assert.equal(EditorState.create({ doc: "hit", extensions: findField }).field(findField).index, -1);
});

test("a disabled editor's Find closes and stays shut until it is enabled again", () => {
  const { document, window } = parseHTML("<html><body><div id='editor'><div id='text'></div></div></body></html>");
  const container = document.getElementById("editor")! as HTMLElement, text = document.getElementById("text")!;
  Object.defineProperty(document, "activeElement", { get: () => text });
  let refocused = 0;
  const view = {
    state: EditorState.create({ doc: "hit hit", extensions: findField }), composing: false,
    dispatch(spec: TransactionSpec) { this.state = this.state.update(spec).state; }, focus() { refocused++; },
  };
  const find = mountFind(container, view as unknown as EditorView, "Find in notes");
  const toggle = container.querySelector<HTMLButtonElement>(".lh-md-editor-find-toggle")!, input = container.querySelector("input")!;
  Object.assign(input, { focus() {}, select() {} });
  const findKey = () => {
    const event = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "f", ctrlKey: true });
    text.dispatchEvent(event);
    return event.defaultPrevented;
  };
  assert.equal(findKey(), true);
  assert.equal(find.isOpen(), true);
  view.dispatch({ effects: setFind.of("hit") });
  find.enable(false);
  assert.equal(find.isOpen(), false);
  assert.equal(toggle.disabled, true);
  assert.equal(view.state.field(findField).query, "", "no highlights stay behind");
  assert.equal(refocused, 0, "a disabled editor does not take focus");
  assert.equal(findKey(), false, "the key is left for the chat's own Find");
  assert.equal(find.isOpen(), false);
  find.enable(true);
  assert.equal(findKey(), true);
  assert.equal(find.isOpen(), true);
});
