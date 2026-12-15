import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorState, Text } from "@codemirror/state";
import { activeNoteMatch, noteFindField, noteMatches, setNoteFind, stepNoteFind } from "../src/find.ts";

test("literal Unicode matches use the original UTF-16 document offsets", () => {
  const lines = ["İ😀 café [a+b]", "CAfÉ 🙂 café [a+b]"];
  const doc = Text.of(lines);
  const text = lines.join("\n");
  assert.deepEqual(noteMatches(doc, "CaFé"), [text.indexOf("café"), text.indexOf("CAfÉ"), text.lastIndexOf("café")].map(from => ({ from, to: from + 4 })));
  assert.deepEqual(noteMatches(doc, "[a+b]"), [text.indexOf("["), text.lastIndexOf("[")].map(from => ({ from, to: from + 5 })));
  assert.deepEqual(noteMatches(doc, "😀"), [{ from: 1, to: 3 }]);
  assert.deepEqual(noteMatches(doc, ""), []);
  assert.deepEqual(noteMatches(doc, ".*"), []);
});

test("starts at the first note hit, wraps in both directions and never changes the selection or text", () => {
  const initial = EditorState.create({ doc: "alpha\nBeta alpha\nALPHA", selection: { anchor: 8, head: 11 }, extensions: noteFindField });
  let state = initial.update({ effects: setNoteFind.of("alpha") }).state;
  assert.equal(state.field(noteFindField).matches.length, 3);
  assert.deepEqual(activeNoteMatch(state), { from: 0, to: 5 });
  state = state.update({ effects: stepNoteFind.of(-1) }).state;
  assert.deepEqual(activeNoteMatch(state), { from: 17, to: 22 });
  state = state.update({ effects: stepNoteFind.of(1) }).state;
  assert.deepEqual(activeNoteMatch(state), { from: 0, to: 5 });
  state = state.update({ effects: setNoteFind.of("not here") }).state;
  assert.equal(activeNoteMatch(state.update({ effects: stepNoteFind.of(1) }).state), undefined);
  assert.ok(state.selection.eq(initial.selection));
  assert.equal(state.doc, initial.doc);
  assert.equal(initial.field(noteFindField).query, "");
});

test("note edits and independent editors do not leave stale or shared results", () => {
  let state = EditorState.create({ doc: "hit hit", extensions: noteFindField });
  state = state.update({ effects: setNoteFind.of("hit") }).state;
  state = state.update({ effects: stepNoteFind.of(1) }).state;
  state = state.update({ changes: { from: 0, insert: "hit\n" } }).state;
  assert.equal(state.field(noteFindField).index, 2, "the current hit follows its source through edits");
  state = state.update({ changes: { from: 7, to: 11, insert: " no" } }).state;
  assert.equal(state.field(noteFindField).index, 1, "a removed hit falls back to the last surviving match");
  state = state.update({ effects: setNoteFind.of("") }).state;
  assert.equal(state.field(noteFindField).matches.length, 0);
  assert.equal(EditorState.create({ doc: "hit", extensions: noteFindField }).field(noteFindField).index, -1);
});
