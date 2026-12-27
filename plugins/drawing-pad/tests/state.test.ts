import assert from "node:assert/strict";
import { it } from "node:test";
import { Sheets, type PublishReason } from "../src/state.ts";
import type { Stroke } from "../src/strokes.ts";
const stroke = (x = 10): Stroke => ({ tool: "pen", points: [{ x, y: 10, pressure: .5 }] });
const blank = { background: "data:image/png;base64,fixture", backgroundColor: "#141414", width: 500, height: 400, pixelRatio: 2 };
function fixture(kind: "teaching" | "practice" = "teaching") {
  let changes = 0, resets = 0;
  const sheets = new Sheets(() => changes++, () => resets++), state = sheets.session("a", kind);
  sheets.create(state, blank);
  return { sheets, state, changes: () => changes, resets: () => resets };
}
it("teaching clears only after acceptance, never on capture", () => {
  const { sheets, state } = fixture(); sheets.update(state, [stroke()]);
  const captured = sheets.capture(state)!;
  assert.equal(captured.sendImage, true); assert.equal(state.draft!.strokes.length, 1);
  sheets.accepted(captured); assert.equal(state.draft!.strokes.length, 0); assert.equal(sheets.pending(state), false);
});
it("failed/unacknowledged captures retain the drawing", () => {
  const { sheets, state } = fixture(); sheets.update(state, [stroke()]);
  sheets.capture(state); assert.equal(state.draft!.strokes.length, 1); assert.equal(sheets.pending(state), true);
});
it("teaching late acceptance cannot erase newer strokes or recoloring", () => {
  const { sheets, state } = fixture(); sheets.update(state, [stroke()]); const captured = sheets.capture(state)!;
  sheets.update(state, [...state.draft!.strokes, stroke(50)]); sheets.accepted(captured);
  assert.equal(state.draft!.strokes.length, 2);
  const recolor = sheets.capture(state)!; sheets.setColor("#ff0000"); sheets.accepted(recolor);
  assert.equal(state.draft!.strokes.length, 2);
});
it("practice keeps strokes and undo after acceptance and suppresses unchanged resends", () => {
  const { sheets, state } = fixture("practice"); sheets.update(state, [stroke()]);
  const captured = sheets.capture(state)!; sheets.accepted(captured);
  assert.equal(state.draft!.strokes.length, 1); assert.equal(sheets.pending(state), false);
  assert.equal(sheets.capture(state)!.sendImage, false);
});
it("practice sends changed sheets and Undo back to the last sent image suppresses duplicates", () => {
  const { sheets, state } = fixture("practice"); sheets.update(state, [stroke()]); sheets.accepted(sheets.capture(state)!);
  sheets.update(state, [...state.draft!.strokes, stroke(50)]); assert.equal(sheets.pending(state), true);
  sheets.undo(state); assert.equal(sheets.pending(state), false);
});
it("practice late acknowledgment marks only its captured image sent, retaining newer work", () => {
  const { sheets, state } = fixture("practice"); sheets.update(state, [stroke()]); const captured = sheets.capture(state)!;
  sheets.update(state, [...state.draft!.strokes, stroke(50)]); sheets.accepted(captured);
  assert.equal(sheets.pending(state), true); assert.equal(state.draft!.strokes.length, 2);
});
it("fully erased history sends nothing but survives acceptance in practice", () => {
  const { sheets, state } = fixture("practice"); sheets.update(state, [stroke()]); sheets.accepted(sheets.capture(state)!);
  sheets.update(state, [...state.draft!.strokes, { tool: "eraser", points: [{ x: 10, y: 10, pressure: .5 }] }]);
  assert.equal(sheets.pending(state), false); assert.equal(sheets.capture(state)!.sendImage, false);
  sheets.accepted(sheets.capture(state)!); assert.equal(state.draft!.strokes.length, 2);
  sheets.undo(state); assert.equal(sheets.pending(state), false, "the restored image was already sent");
});
it("off-screen ink remains eligible regardless of the current viewport", () => {
  const { sheets, state } = fixture(); sheets.update(state, [stroke(-1000000)]);
  assert.equal(sheets.pending(state), true); assert.equal(sheets.capture(state)!.sendImage, true);
});
it("panning never changes content, revision, resend detection, or acceptance ownership", () => {
  const { sheets, state } = fixture("practice"); sheets.update(state, [stroke()]); const captured = sheets.capture(state)!;
  const draft = state.draft; sheets.setTool(state, "hand"); sheets.setCamera(state, { x: -10000, y: 5000 });
  assert.equal(state.draft, draft); assert.equal(sheets.signature(state), captured.signature);
  sheets.accepted(captured); assert.equal(sheets.pending(state), false);
  sheets.setCamera(state, { x: 3, y: -40 }); assert.equal(sheets.capture(state)!.sendImage, false);
});
it("export scale is frozen per attempt and does not edit ink or force unchanged practice resends", () => {
  const { sheets, state } = fixture("practice"); sheets.update(state, [stroke()]); const captured = sheets.capture(state)!;
  assert.equal(captured.imageScale, 50); const draft = state.draft;
  sheets.setImageScale(25); assert.equal(captured.imageScale, 50); assert.equal(sheets.capture(state)!.imageScale, 25);
  assert.equal(state.draft, draft); sheets.accepted(captured); assert.equal(sheets.pending(state), false);
  sheets.update(state, [...state.draft!.strokes, stroke(80)]); assert.equal(sheets.capture(state)!.imageScale, 25);
});
it("teaching acceptance still clears after a camera-only change", () => {
  const { sheets, state } = fixture(); sheets.update(state, [stroke()]); const captured = sheets.capture(state)!;
  sheets.setCamera(state, { x: 100, y: -500 }); sheets.accepted(captured);
  assert.equal(state.draft!.strokes.length, 0); assert.deepEqual(state.pan, { x: 100, y: -500 });
});
it("camera position belongs to each session and resets only with a new sheet/problem", () => {
  const { sheets, state } = fixture("practice"); sheets.observePoses(state, ["p1"], true); sheets.update(state, [stroke()]);
  sheets.setCamera(state, { x: -800, y: 1200 }, 2);
  assert.deepEqual(sheets.session("b", "practice").pan, { x: 0, y: 0 }); assert.equal(sheets.session("b", "practice").zoom, 1);
  sheets.setCamera(state, { x: -800, y: 1200 }); assert.equal(state.zoom, 2);
  assert.deepEqual(sheets.session("a", "practice").pan, { x: -800, y: 1200 });
  sheets.setTool(state, "hand"); sheets.observePoses(state, ["p1", "p2"]);
  assert.deepEqual(state.pan, { x: 0, y: 0 }); assert.equal(state.zoom, 1); assert.equal(state.tool, "pen");
  sheets.setCamera(state, { x: 1, y: 1 }, .5); sheets.create(state, blank); assert.equal(state.zoom, 1);
});
it("color changes recolor all held sheets and count as practice changes", () => {
  const { sheets, state } = fixture("practice"); sheets.update(state, [stroke()]); sheets.accepted(sheets.capture(state)!);
  const other = sheets.session("b", "teaching"); sheets.create(other, blank); sheets.update(other, [stroke(50)]);
  const before = other.draft!.revision; sheets.setColor("#ff0000");
  assert.equal(sheets.pending(state), true); assert.equal(other.draft!.revision, before + 1);
  assert.equal(sheets.capture(other)!.color, "#ff0000");
});
it("navigation reuse returns the same per-session sheet, never another session's ink", () => {
  const { sheets, state } = fixture(); sheets.update(state, [stroke()]);
  assert.equal(sheets.session("a", "teaching"), state);
  assert.equal(sheets.pending(sheets.session("b", "teaching")), false);
});
it("only a new accepted pose resets practice, not repeated/empty observations", () => {
  const { sheets, state, resets } = fixture("practice"); sheets.observePoses(state, ["pose1"], true); sheets.update(state, [stroke()]);
  sheets.observePoses(state, []); sheets.observePoses(state, ["pose1"]);
  assert.equal(state.draft!.strokes.length, 1); assert.equal(resets(), 0);
  sheets.observePoses(state, ["pose1", "pose2"]); assert.equal(state.draft, undefined); assert.equal(resets(), 1);
  sheets.observePoses(state, ["pose1", "pose2"]); assert.equal(resets(), 1);
});
it("a historical backfill before the known latest pose does not reset the board", () => {
  const { sheets, state, resets } = fixture("practice"); sheets.observePoses(state, ["pose2"], true); sheets.update(state, [stroke()]);
  sheets.observePoses(state, ["pose1", "pose2"]); assert.equal(resets(), 0); assert.equal(state.draft!.strokes.length, 1);
});
it("new-problem reset fences old acceptance and preserves new sheet ownership", () => {
  const { sheets, state } = fixture("practice"); sheets.observePoses(state, ["pose1"], true); sheets.update(state, [stroke()]);
  const captured = sheets.capture(state)!; sheets.observePoses(state, ["pose1", "pose2"]);
  sheets.create(state, blank); sheets.update(state, [stroke(80)]); sheets.accepted(captured);
  assert.equal(state.sentSignature, ""); assert.equal(sheets.pending(state), true);
});
it("explicit Clear is undoable while open and retains the displayed reference", () => {
  const { sheets, state } = fixture(); const a = stroke(), b = stroke(80); sheets.update(state, [a, b]);
  const background = state.draft!.background, sent = sheets.signature(state);
  sheets.clear(state); assert.equal(state.draft!.background, background);
  assert.equal(state.draft!.hasInk, false); assert.equal(sheets.pending(state), false); assert.equal(sheets.canClear(state), false);
  sheets.undo(state); assert.deepEqual(state.draft!.strokes, [a, b]); assert.equal(state.draft!.hasInk, true);
  assert.equal(sheets.signature(state), sent, "Undo of Clear restores the same drawing");
});
it("Clear sends no image and Undo recovers the correct practice resend state", () => {
  const { sheets, state } = fixture("practice"); const a = stroke(), b = stroke(80);
  sheets.update(state, [a]); sheets.accepted(sheets.capture(state)!);
  sheets.clear(state); assert.equal(sheets.capture(state)!.sendImage, false);
  sheets.undo(state); assert.equal(sheets.pending(state), false); assert.equal(sheets.capture(state)!.sendImage, false);
  sheets.update(state, [a, b]); const changed = sheets.signature(state);
  sheets.clear(state); assert.equal(sheets.pending(state), false);
  sheets.undo(state); assert.equal(sheets.signature(state), changed); assert.equal(sheets.capture(state)!.sendImage, true);
});
it("Clear does nothing on an empty history or right after a Clear", () => {
  const { sheets, state } = fixture(); let ink = 0; sheets.onChange(reason => { if (reason === "ink") ink++; });
  assert.equal(sheets.canClear(state), false); sheets.clear(state); assert.equal(ink, 0);
  sheets.update(state, [stroke()]); sheets.clear(state); const cleared = state.draft!.strokes; ink = 0;
  sheets.clear(state); assert.equal(state.draft!.strokes, cleared); assert.equal(ink, 0);
  sheets.update(state, [...cleared, stroke(80)]); assert.equal(sheets.canClear(state), true, "drawing after Clear can be cleared again");
});
it("closing a cleared sheet drops it so reopening captures a fresh reference", () => {
  const { sheets, state } = fixture(); sheets.update(state, [stroke()]); sheets.clear(state);
  sheets.dropUntouched(state); assert.equal(state.draft, undefined);
});
it("closing a sheet drawn on after Clear keeps it and its history", () => {
  const { sheets, state } = fixture(); sheets.update(state, [stroke()]); sheets.clear(state);
  sheets.update(state, [...state.draft!.strokes, stroke(80)]); sheets.dropUntouched(state);
  assert.equal(state.draft!.strokes.length, 3); sheets.undo(state); sheets.undo(state); assert.equal(state.draft!.hasInk, true);
});
it("closing a fully erased sheet preserves its undo history", () => {
  const { sheets, state } = fixture(); sheets.update(state, [stroke(), { tool: "eraser", points: [{ x: 10, y: 10, pressure: .5 }] }]);
  sheets.dropUntouched(state); assert.equal(state.draft!.strokes.length, 2); sheets.undo(state); assert.equal(sheets.pending(state), true);
});
it("palette replacement merges into the newest strokes and preserves reference geometry, camera and attempt snapshots", () => {
  const { sheets, state } = fixture(); sheets.update(state, [stroke()]);
  const before = sheets.capture(state)!, old = state.draft!;
  sheets.setCamera(state, { x: 42, y: -17 }); sheets.update(state, [...old.strokes, stroke(80)]);
  sheets.setPalette("#000000", "light", new Map([[state, { id: old.id, background: "light-reference", backgroundColor: "#ffffff" }]]));
  const next = sheets.capture(state)!;
  assert.equal(next.draft.background, "light-reference"); assert.equal(next.color, "#000000");
  assert.equal(next.draft.strokes.length, 2); assert.deepEqual(state.pan, { x: 42, y: -17 });
  assert.deepEqual([next.draft.id, next.draft.width, next.draft.height, next.draft.pixelRatio], [old.id, old.width, old.height, old.pixelRatio]);
  assert.equal(before.draft.background, old.background); assert.equal(before.color, "#ffffff");
  sheets.accepted(before); assert.equal(state.draft!.strokes.length, 2);
});
it("background palette edits count as changed practice images even with identical configured ink", () => {
  const { sheets, state } = fixture("practice"); sheets.update(state, [stroke()]); sheets.accepted(sheets.capture(state)!);
  const draft = state.draft!;
  sheets.setPalette(sheets.color, "different-palette", new Map([[state, { id: draft.id, background: "new-reference", backgroundColor: "#202020" }]]));
  assert.equal(sheets.pending(state), true); const next = state.draft;
  sheets.setPalette(sheets.color, "different-palette", new Map()); assert.equal(state.draft, next);
});
it("a late reference repaint cannot replace a new problem's sheet", () => {
  const { sheets, state } = fixture("practice"), old = state.draft!;
  sheets.create(state, { ...blank, background: "new-problem" });
  sheets.setPalette(sheets.color, "light", new Map([[state, { id: old.id, background: "old-problem-repaint", backgroundColor: "#ffffff" }]]));
  assert.equal(state.draft!.background, "new-problem");
});
it("accepted ink recolors only current-palette drafts, preserving older raster pairs and immutable attempts", () => {
  let ink = "#ffffff", changes = 0;
  const sheets = new Sheets(() => changes++, () => {}, () => ink);
  const old = sheets.session("old", "teaching"); sheets.create(old, { ...blank, palette: "dark" }); sheets.update(old, [stroke()]);
  const oldDraft = old.draft;
  ink = "#000000";
  const current = sheets.session("current", "practice"); sheets.create(current, { ...blank, palette: "light", backgroundColor: "#ffffff" });
  sheets.update(current, [stroke()]); const captured = sheets.capture(current)!;
  sheets.setInkForPalette("#7654ab", "light");
  assert.equal(sheets.capture(current)!.color, "#7654ab"); assert.equal(current.draft!.revision, captured.draft.revision + 1);
  assert.equal(old.draft, oldDraft); assert.equal(sheets.capture(old)!.color, "#ffffff");
  assert.equal(captured.color, "#000000"); assert.equal(captured.draft.color, "#000000");
  const acceptedDraft = current.draft, beforeNoop = changes;
  sheets.setInkForPalette("#7654ab", "light"); assert.equal(current.draft, acceptedDraft); assert.equal(changes, beforeNoop);
  sheets.accepted(captured); assert.equal(sheets.pending(current), true);
});
it("practice treats an identical redraw as new ink, but Undo back to the acknowledged stroke suppresses resending", () => {
  const { sheets, state } = fixture("practice"), original = stroke(10);
  sheets.update(state, [original]); sheets.accepted(sheets.capture(state)!);
  const acknowledged = sheets.signature(state);
  const eraser: Stroke = { tool: "eraser", points: [{ x: 10, y: 10, pressure: .5 }] };
  sheets.update(state, [original, eraser]); assert.equal(sheets.pending(state), false);
  const redrawn = structuredClone(original);
  assert.deepEqual(redrawn, original); assert.notEqual(redrawn, original);
  sheets.update(state, [original, eraser, redrawn]);
  assert.equal(sheets.pending(state), true); assert.notEqual(sheets.signature(state), acknowledged);
  sheets.undo(state); assert.equal(sheets.pending(state), false, "fully erased ink sends nothing");
  sheets.undo(state); assert.equal(sheets.signature(state), acknowledged); assert.equal(sheets.pending(state), false);
});
it("sheet change listeners unsubscribe and disposal loses window-owned drafts", () => {
  const { sheets, state } = fixture(); let calls = 0; const off = sheets.onChange(() => calls++);
  sheets.update(state, [stroke()]); off(); sheets.clear(state); assert.equal(calls, 1);
  sheets.dispose(); assert.equal(sheets.sessions.size, 0);
});
it("publishes the reason for every change: ink for strokes, camera for pan, tool for tool", () => {
  const reasons: PublishReason[] = [], local: PublishReason[] = [];
  const sheets = new Sheets(reason => reasons.push(reason), () => {}), state = sheets.session("a", "teaching");
  sheets.onChange(reason => local.push(reason));
  sheets.create(state, blank); assert.deepEqual(reasons, ["sheet"]); reasons.length = 0;
  for (let i = 0; i < 5; i++) sheets.update(state, [...state.draft!.strokes, stroke(i * 20)]);
  assert.deepEqual(reasons, ["ink", "ink", "ink", "ink", "ink"]); reasons.length = 0;
  sheets.setCamera(state, { x: 5, y: 6 }); assert.deepEqual(reasons, ["camera"]); reasons.length = 0;
  sheets.setTool(state, "eraser"); assert.deepEqual(reasons, ["tool"]); reasons.length = 0;
  sheets.undo(state); sheets.clear(state); assert.deepEqual(reasons, ["ink", "ink"]); reasons.length = 0;
  sheets.setColor("#ff0000"); sheets.dropUntouched(state); assert.deepEqual(reasons, ["sheet", "sheet"]);
  assert.deepEqual(local, ["sheet", "ink", "ink", "ink", "ink", "ink", "camera", "tool", "ink", "ink", "sheet", "sheet"]);
  const practice = sheets.session("p", "practice"); sheets.create(practice, blank); sheets.update(practice, [stroke()]); reasons.length = 0;
  sheets.accepted(sheets.capture(practice)!); assert.deepEqual(reasons, ["ink"]); reasons.length = 0;
  sheets.observePoses(practice, ["pose1"]); assert.deepEqual(reasons, ["sheet"]);
});
it("pending and signatures keep their meaning: undo to the sent drawing, missed erasers, and color changes", () => {
  const { sheets, state } = fixture("practice"), first = stroke(10);
  sheets.update(state, [first]); sheets.accepted(sheets.capture(state)!); assert.equal(sheets.pending(state), false);
  sheets.update(state, [first, stroke(50)]); assert.equal(sheets.pending(state), true);
  sheets.undo(state); assert.equal(sheets.pending(state), false, "undo back to the sent drawing is not pending");
  const signature = sheets.signature(state);
  sheets.update(state, [...state.draft!.strokes, { tool: "eraser", points: [{ x: 400, y: 400, pressure: .5 }] }]);
  assert.equal(sheets.signature(state), signature, "an eraser that misses everything changes nothing"); assert.equal(sheets.pending(state), false);
  sheets.setColor("#ff0000"); assert.notEqual(sheets.signature(state), signature); assert.equal(sheets.pending(state), true);
});
const reference = { label: "Question", question: "Q", options: [], multiple: false };
const asked = (id: string) => ({ messageId: `m-${id}`, contentIndex: 0, toolCallId: id, toolName: "quiz" });
const q1 = asked("Q1"), q2 = asked("Q2");
function questionFixture(kind: "teaching" | "practice" = "teaching") {
  const sheets = new Sheets(() => {}, () => {}), state = sheets.session("q", kind);
  sheets.setShowQuestion(true);
  sheets.create(state, { ...blank, reference, question: q1, palette: "dark" });
  return { sheets, state };
}
it("an accepted teaching submission removes the sent question but keeps its placement and the camera", () => {
  const { sheets, state } = questionFixture(); sheets.update(state, [stroke()]); sheets.setCamera(state, { x: 3, y: -900 });
  sheets.accepted(sheets.capture(state)!);
  assert.deepEqual([state.draft!.background, state.draft!.reference, state.draft!.width, state.draft!.height], ["", undefined, 500, 400]);
  assert.deepEqual(state.pan, { x: 3, y: -900 });
});
it("answering without ink removes the question; a chat message without ink and a practice acceptance keep it", () => {
  const answered = questionFixture();
  answered.sheets.accepted(answered.sheets.capture(answered.state, q1)!, q1);
  assert.equal(answered.state.draft!.background, "");
  const chatted = questionFixture();
  chatted.sheets.accepted(chatted.sheets.capture(chatted.state)!);
  assert.equal(chatted.state.draft!.background, blank.background);
  const practice = questionFixture("practice"); practice.sheets.update(practice.state, [stroke()]);
  practice.sheets.accepted(practice.sheets.capture(practice.state, q1)!, q1);
  assert.equal(practice.state.draft!.background, blank.background);
});
it("only the question being answered is included; a plain message carries it in practice, never in teaching", () => {
  for (const [kind, plain] of [["teaching", false], ["practice", true]] as const) {
    const { sheets, state } = questionFixture(kind); sheets.update(state, [stroke()]);
    assert.equal(sheets.capture(state)!.includeQuestion, plain);
    assert.equal(sheets.capture(state, q1)!.includeQuestion, true);
    assert.equal(sheets.capture(state, q2)!.includeQuestion, false);
  }
});
it("a question picture arriving late is not an edit: the sent ink still clears and the anchor is unchanged", () => {
  const sheets = new Sheets(() => {}, () => {}), state = sheets.session("late", "teaching");
  sheets.setShowQuestion(true);
  const { id } = sheets.create(state, { ...blank, background: "", width: 0, height: 0, reference, question: q1, palette: "dark" });
  sheets.update(state, [stroke()]); const captured = sheets.capture(state, q1)!;
  for (const [draft, palette] of [[id + 1, "dark"], [id, "light"]] as const)
    sheets.setQuestion(state, draft, palette, { background: "stale", width: 500, height: 400 });
  assert.equal(state.draft!.background, "");
  sheets.setQuestion(state, id, "dark", { background: "question", width: 500, height: 400 });
  assert.equal(state.draft!.background, "question"); assert.equal(state.draft!.anchored, true);
  sheets.accepted(captured, q1);
  assert.equal(state.draft!.strokes.length, 0); assert.equal(state.draft!.anchored, true);
  sheets.setQuestion(state, id, "dark", { background: "question", width: 500, height: 400 });
  assert.equal(state.draft!.background, "", "an answered question stays gone");
});
it("a repaint that started before the question was removed cannot bring it back", () => {
  const { sheets, state } = questionFixture(); const id = state.draft!.id;
  sheets.accepted(sheets.capture(state, q1)!, q1);
  sheets.setPalette("#000000", "light", new Map([[state, { id, background: "light-question", backgroundColor: "#ffffff" }]]));
  assert.equal(state.draft!.background, ""); assert.equal(state.draft!.backgroundColor, "#ffffff");
});
it("a hidden question is left out of submissions while the sheet keeps it and the ink stays put", () => {
  const { sheets, state } = questionFixture(); sheets.update(state, [stroke()]); const draft = state.draft, pan = state.pan;
  sheets.setShowQuestion(false);
  assert.equal(sheets.capture(state, q1)!.includeQuestion, false);
  assert.equal(state.draft, draft); assert.equal(state.pan, pan);
  sheets.setShowQuestion(true); assert.equal(sheets.capture(state, q1)!.includeQuestion, true);
});
it("mixed pen/line/arrow strokes preserve Clear/Undo pending, ink state, and new-pose tool reset", () => {
  const { sheets, state } = fixture("practice");
  sheets.observePoses(state, ["pose1"], true);
  const freehand = stroke(10);
  const line: Stroke = { tool: "pen", points: [{ x: 0, y: 50, pressure: .5 }, { x: 100, y: 50, pressure: .5 }] };
  const arr: Stroke = { tool: "arrow", points: [{ x: 0, y: 100, pressure: .5 }, { x: 100, y: 100, pressure: .5 }] };
  sheets.setTool(state, "arrow");
  assert.equal(state.tool, "arrow");
  sheets.update(state, [freehand, line, arr]);
  assert.equal(state.draft!.hasInk, true);
  assert.equal(sheets.pending(state), true);
  sheets.clear(state);
  assert.equal(state.draft!.hasInk, false);
  assert.equal(sheets.pending(state), false);
  sheets.undo(state);
  assert.equal(state.draft!.hasInk, true);
  assert.equal(sheets.pending(state), true);
  sheets.observePoses(state, ["pose1", "pose2"]);
  assert.equal(state.draft, undefined);
  assert.equal(state.tool, "pen");
});
