import assert from "node:assert/strict";
import { it } from "node:test";
import { parseOp, parsePort, parsePublish, parseRevoke, parseStroke, parseTabletChange } from "../src/tablet-protocol.ts";

const point = { x: 1, y: 2, pressure: 0.5 };
const meta = { draftId: 1, width: 670, height: 300, pixelRatio: 2, color: "#ffffff", backgroundColor: "rgb(24, 24, 27)", hasBackground: true, anchored: false, theme: { background: "#141414", foreground: "#e6e6e6", muted: "#8d8d8d", border: "#434343" } };

it("accepts pen and eraser strokes from tablets but never a clear entry", () => {
  assert.deepEqual(parseStroke({ tool: "pen", points: [point] }), { tool: "pen", points: [point] });
  assert.deepEqual(parseStroke({ tool: "eraser", points: [point, point] }).tool, "eraser");
  assert.throws(() => parseStroke({ tool: "clear", points: [] }));
  assert.deepEqual(parseStroke({ tool: "clear", points: [] }, true), { tool: "clear", points: [] });
  assert.throws(() => parseStroke({ tool: "clear", points: [point] }, true));
});
it("rejects malformed strokes and points", () => {
  for (const bad of [null, [], {}, { tool: "pen" }, { tool: "pen", points: [] }, { tool: "pen", points: [point], extra: 1 }, { tool: "brush", points: [point] },
    { tool: "pen", points: [{ x: NaN, y: 0, pressure: 0.5 }] }, { tool: "pen", points: [{ x: 1e9, y: 0, pressure: 0.5 }] },
    { tool: "pen", points: [{ x: 0, y: 0, pressure: 2 }] }, { tool: "pen", points: [{ x: 0, y: 0, pressure: -1 }] },
    { tool: "pen", points: [{ x: "1", y: 0, pressure: 0.5 }] }, { tool: "pen", points: [{ x: 0, y: 0, pressure: 0.5, z: 1 }] }])
    assert.throws(() => parseStroke(bad), Error, JSON.stringify(bad));
});
it("parses every operation kind exactly", () => {
  const stroke = { tool: "pen", points: [point] };
  assert.equal(parseOp({ kind: "stroke", draftId: 3, id: "abc_12-Z", stroke }).kind, "stroke");
  assert.deepEqual(parseOp({ kind: "undo", draftId: 3, id: "a" }), { kind: "undo", draftId: 3, id: "a" });
  assert.deepEqual(parseOp({ kind: "clear", draftId: 3, id: "a" }), { kind: "clear", draftId: 3, id: "a" });
  assert.deepEqual(parseOp({ kind: "live", draftId: 3, id: "a", reset: true, points: [point] }).kind, "live");
  assert.deepEqual(parseOp({ kind: "live-cancel", draftId: 3, id: "a" }).kind, "live-cancel");
  for (const bad of [{ kind: "undo", draftId: -1, id: "a" }, { kind: "undo", draftId: 1.5, id: "a" }, { kind: "undo", draftId: 1, id: "has space" },
    { kind: "undo", draftId: 1, id: "" }, { kind: "undo", draftId: 1, id: "a", extra: true }, { kind: "delete", draftId: 1, id: "a" },
    { kind: "live", draftId: 1, id: "a", reset: "yes", points: [] }, { kind: "stroke", draftId: 1, id: "a" }, { kind: "stroke", draftId: 1, id: "a", stroke: { tool: "clear", points: [] } }, "undo", null])
    assert.throws(() => parseOp(bad), Error, JSON.stringify(bad));
});
it("validates publish messages, including background images and colours", () => {
  const sheet = { kind: "sheet", meta, revision: 4, from: 0, tail: [{ tool: "clear", points: [] }], total: 1, acks: ["x"], background: "data:image/png;base64,AAAA" };
  assert.equal(parsePublish(sheet).kind, "sheet");
  assert.deepEqual(parsePublish({ kind: "none", window: 0 }), { kind: "none", window: 0 });
  assert.equal(parsePublish({ ...sheet, background: "" }).kind, "sheet");
  assert.equal("background" in parsePublish({ ...sheet, background: undefined }), false);
  for (const bad of [{ ...sheet, background: "data:text/html;base64,AAAA" }, { ...sheet, background: "javascript:alert(1)" }, { ...sheet, background: "data:image/png;base64,AA AA" },
    { ...sheet, meta: { ...meta, backgroundColor: "red;} body{display:none" } }, { ...sheet, meta: { ...meta, color: "url(x)\"" } }, { ...sheet, meta: { ...meta, pixelRatio: 0 } },
    { ...sheet, meta: { ...meta, width: -1 } }, { ...sheet, meta: { ...meta, extra: 1 } }, { ...sheet, from: -1 }, { ...sheet, acks: ["bad id"] }, { ...sheet, extra: 1 }, { kind: "other" }, { kind: "none", extra: 1 }])
    assert.throws(() => parsePublish(bad), Error, JSON.stringify(bad));
});
it("bounds the port and rejects an empty tablet change", () => {
  assert.equal(parsePort(47831), 47831);
  for (const bad of [80, 1023, 65536, 1.5, "47831", NaN, null]) assert.throws(() => parsePort(bad));
  assert.deepEqual(parseTabletChange({ enabled: true }), { enabled: true });
  assert.deepEqual(parseTabletChange({ port: 50000, enabled: false }), { port: 50000, enabled: false });
  for (const bad of [{}, { enabled: "yes" }, { port: 80 }, { other: 1 }, null, []]) assert.throws(() => parseTabletChange(bad));
});
it("accepts only an id when removing a tablet", () => {
  assert.equal(parseRevoke({ id: "a93bccbce266bc85" }), "a93bccbce266bc85");
  for (const bad of [null, [], {}, { id: 1 }, { id: "../x" }, { id: "a", other: 1 }]) assert.throws(() => parseRevoke(bad));
});
