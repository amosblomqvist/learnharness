import assert from "node:assert/strict";
import { it } from "node:test";
import { PENDING_MAX_AGE_MS, TabletModel } from "../src/tablet-model.ts";
import { visibleStrokes } from "../src/strokes.ts";
import type { Stroke } from "../src/strokes.ts";
import { DEFAULT_TABLET_THEME, type SheetMeta } from "../src/tablet-protocol.ts";

const meta = (draftId: number): SheetMeta => ({ draftId, width: 670, height: 300, pixelRatio: 2, color: "#fff", backgroundColor: "#000", hasBackground: true, anchored: false, theme: DEFAULT_TABLET_THEME });
const stroke = (x: number): Stroke => ({ tool: "pen", points: [{ x, y: 0, pressure: 0.5 }] });
const clear: Stroke = { tool: "clear", points: [] };

it("starts empty and follows a snapshot, flagging a new draft", () => {
  const model = new TabletModel();
  assert.equal(model.canUndo(), false);
  assert.deepEqual(model.apply({ type: "sheet", meta: meta(1), revision: 0, strokes: [stroke(1)], background: "abc" }), { ok: true, newDraft: true });
  assert.equal(model.confirmed.length, 1); assert.equal(model.background, "abc"); assert.equal(model.canUndo(), true);
  assert.deepEqual(model.apply({ type: "sheet", meta: meta(1), revision: 1, strokes: [stroke(1)] }), { ok: true, newDraft: false });
  assert.deepEqual(model.apply({ type: "sheet", meta: meta(2), revision: 0, strokes: [] }), { ok: true, newDraft: true });
  assert.deepEqual(model.apply({ type: "none" }), { ok: true, newDraft: true });
  assert.equal(model.meta, undefined);
  assert.deepEqual(model.apply({ type: "none" }), { ok: true, newDraft: false });
});
it("splices deltas, acknowledges pending strokes and refuses drift", () => {
  const model = new TabletModel();
  model.apply({ type: "sheet", meta: meta(1), revision: 0, strokes: [stroke(1), stroke(2)] });
  model.addPending("p1", stroke(3), 0); model.addPending("p2", stroke(4), 0);
  assert.equal(model.history().length, 4);
  assert.deepEqual(model.apply({ type: "strokes", draftId: 1, revision: 1, from: 2, tail: [stroke(3)], total: 3, acks: ["p1"] }), { ok: true, newDraft: false });
  assert.deepEqual(model.pending.map(item => item.id), ["p2"]);
  assert.equal(model.history().length, 4);
  // undo of the last stroke
  model.apply({ type: "strokes", draftId: 1, revision: 2, from: 2, tail: [], total: 2, acks: [] });
  assert.equal(model.confirmed.length, 2);
  // gaps and wrong totals ask for a fresh snapshot
  assert.equal(model.apply({ type: "strokes", draftId: 1, revision: 3, from: 5, tail: [stroke(9)], total: 6, acks: [] }).ok, false);
  assert.equal(model.apply({ type: "strokes", draftId: 1, revision: 3, from: 2, tail: [stroke(9)], total: 7, acks: [] }).ok, false);
  // events for another draft are ignored
  const before = model.confirmed.length;
  assert.equal(model.apply({ type: "strokes", draftId: 9, revision: 3, from: 0, tail: [stroke(9)], total: 1, acks: [] }).ok, true);
  assert.equal(model.confirmed.length, before);
});
it("a snapshot already holds what the desktop accepted, so pending strokes are dropped", () => {
  const model = new TabletModel();
  model.apply({ type: "sheet", meta: meta(1), revision: 0, strokes: [] });
  model.addPending("p1", stroke(1), 0);
  model.apply({ type: "sheet", meta: meta(1), revision: 1, strokes: [stroke(1)] });
  assert.equal(model.pending.length, 0); assert.equal(model.history().length, 1);
});
it("prunes unacknowledged strokes after the maximum age", () => {
  const model = new TabletModel();
  model.apply({ type: "sheet", meta: meta(1), revision: 0, strokes: [] });
  model.addPending("old", stroke(1), 1000); model.addPending("new", stroke(2), 1000 + PENDING_MAX_AGE_MS - 1);
  assert.equal(model.prune(1000 + PENDING_MAX_AGE_MS - 2), false);
  assert.equal(model.prune(1000 + PENDING_MAX_AGE_MS), true);
  assert.deepEqual(model.pending.map(item => item.id), ["new"]);
  assert.equal(model.dropPending(), true); assert.equal(model.dropPending(), false);
});
it("Clear is only available while there is ink to hide, and not right after a Clear", () => {
  const model = new TabletModel();
  model.apply({ type: "sheet", meta: meta(1), revision: 0, strokes: [] });
  assert.equal(model.canClear(), false); assert.equal(model.canUndo(), false);
  model.apply({ type: "strokes", draftId: 1, revision: 1, from: 0, tail: [stroke(1)], total: 1, acks: [] });
  assert.equal(model.canClear(), true);
  model.apply({ type: "strokes", draftId: 1, revision: 2, from: 1, tail: [clear], total: 2, acks: [] });
  assert.equal(model.canClear(), false); assert.equal(model.canUndo(), true);
});
it("never mutates a history array in place, because the stroke helpers memoise by identity", () => {
  const model = new TabletModel();
  model.apply({ type: "sheet", meta: meta(1), revision: 0, strokes: [] });
  const seen = model.confirmed;
  assert.equal(visibleStrokes(model.history()).length, 0);
  model.apply({ type: "strokes", draftId: 1, revision: 1, from: 0, tail: [stroke(1)], total: 1, acks: [] });
  assert.notEqual(model.confirmed, seen); assert.equal(seen.length, 0);
  assert.equal(visibleStrokes(model.history()).length, 1, "the new history is resolved afresh");
  model.apply({ type: "strokes", draftId: 1, revision: 2, from: 0, tail: [], total: 0, acks: [] });
  assert.equal(visibleStrokes(model.history()).length, 0);
});
it("keeps the drawn stroke object once the desktop confirms it, so nothing is repainted", () => {
  const model = new TabletModel();
  model.apply({ type: "sheet", meta: meta(1), revision: 0, strokes: [stroke(1)] });
  const mine = stroke(2);
  model.addPending("p1", mine, 0);
  const before = visibleStrokes(model.history());
  model.apply({ type: "strokes", draftId: 1, revision: 1, from: 1, tail: [stroke(2)], total: 2, acks: ["p1"] });
  assert.equal(model.confirmed[1], mine);
  const after = visibleStrokes(model.history());
  assert.equal(after.length, before.length); assert.ok(after.every((item, i) => item === before[i]));
});
