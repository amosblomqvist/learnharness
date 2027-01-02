import assert from "node:assert/strict";
import { it } from "node:test";
import type { PluginFrontendContext, PluginNotification } from "learnharness-plugin-api";
import { Sheets } from "../src/state.ts";
import type { SessionSheet } from "../src/state.ts";
import type { Stroke } from "../src/strokes.ts";
import { TabletLink } from "../src/tablet-link.ts";
import { DEFAULT_TABLET_THEME, windowOf, wireDraftId, type PublishMessage, type TabletStatus } from "../src/tablet-protocol.ts";

const status = (overrides: Partial<TabletStatus> = {}): TabletStatus => ({ enabled: true, port: 47831, listening: true, addresses: [], devices: [], ...overrides });
const stroke = (x: number): Stroke => ({ tool: "pen", points: [{ x, y: 0, pressure: 0.5 }] });
const tick = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0)); };

function fixture(initial: TabletStatus = status()) {
  const calls: { name: string; input: unknown }[] = [];
  const painted: unknown[] = [];
  const errors: unknown[] = [];
  let resync = false, open = true, current = initial;
  const ctx = { manifest: { id: "drawing-pad" }, async call(name: string, input?: unknown) {
    calls.push({ name, input });
    if (name === "tablet-status") return current;
    if (name === "tablet-publish") { const answer = { resync }; resync = false; return answer; }
    throw new Error(`unexpected ${name}`);
  } } as unknown as PluginFrontendContext;
  const sheets = new Sheets(() => {}, () => {});
  const state: SessionSheet = sheets.session("s1", "teaching");
  sheets.setShowQuestion(true);
  sheets.create(state, { background: "data:image/png;base64,AAAA", backgroundColor: "#000", width: 670, height: 300, pixelRatio: 2 });
  const mounted = { paintRemote: (points: unknown, reset: unknown) => painted.push({ points, reset }), cancelRemote: () => painted.push("cancel") };
  const statuses: TabletStatus[] = [];
  const link = new TabletLink(ctx, sheets, () => open ? { session: state, mounted: mounted as never } : undefined, error => errors.push(error));
  link.subscribe(value => statuses.push(value));
  const wire = () => wireDraftId(link.window, state.draft!.id);
  const published = () => calls.filter(call => call.name === "tablet-publish").map(call => call.input as PublishMessage);
  const note = (topic: string, data: unknown): PluginNotification => ({ pluginId: "drawing-pad", topic, data } as PluginNotification);
  return { wire, calls, painted, errors, sheets, state, link, statuses, published, note, setOpen(value: boolean) { open = value; }, setResync() { resync = true; }, setStatus(value: TabletStatus) { current = value; } };
}

it("publishes nothing while the companion is off", async () => {
  const f = fixture(status({ enabled: false, listening: false }));
  await f.link.refresh(); f.sheets.update(f.state, [stroke(1)]); await tick();
  assert.deepEqual(f.published(), []); assert.equal(f.link.active, false);
});
it("sends the whole sheet once the listener is on, then only what changed", async () => {
  const f = fixture();
  await f.link.refresh(); await tick();
  const [first] = f.published();
  assert.equal(first?.kind, "sheet");
  if (first?.kind !== "sheet") return;
  assert.equal(first.from, 0); assert.equal(first.total, 0); assert.equal(first.background, "data:image/png;base64,AAAA");
  assert.deepEqual(first.meta, { draftId: f.wire(), width: 670, height: 300, pixelRatio: 2, color: f.state.draft!.color, backgroundColor: "#000", hasBackground: true, anchored: false, theme: DEFAULT_TABLET_THEME });
  const a = stroke(1), b = stroke(2);
  f.sheets.update(f.state, [a]); await tick();
  f.sheets.update(f.state, [a, b]); await tick();
  f.sheets.update(f.state, [a]); await tick(); // undo
  f.sheets.update(f.state, [a, { tool: "clear", points: [] }]); await tick();
  const sent = f.published().slice(1).map(message => message.kind === "sheet" ? { from: message.from, tail: message.tail, total: message.total, background: message.background } : message);
  assert.deepEqual(sent, [
    { from: 0, tail: [a], total: 1, background: undefined },
    { from: 1, tail: [b], total: 2, background: undefined },
    { from: 1, tail: [], total: 1, background: undefined },
    { from: 1, tail: [{ tool: "clear", points: [] }], total: 2, background: undefined },
  ]);
});
it("coalesces rapid edits into one delta and never overlaps calls", async () => {
  const f = fixture();
  await f.link.refresh(); await tick();
  const before = f.published().length;
  f.sheets.update(f.state, [stroke(1)]); f.sheets.update(f.state, [stroke(1), stroke(2)]); f.sheets.update(f.state, [stroke(1), stroke(2), stroke(3)]);
  await tick();
  const after = f.published().slice(before);
  assert.ok(after.length <= 2);
  const last = after.at(-1);
  assert.equal(last?.kind === "sheet" && last.total, 3);
});
it("applies tablet strokes, undo and clear through the sheet and acknowledges them", async () => {
  const f = fixture();
  await f.link.refresh(); await tick();
  const id = f.wire();
  assert.equal(f.link.handleNotification(f.note("tablet-op", { kind: "stroke", draftId: id, id: "op1", stroke: stroke(5) })), true);
  await tick();
  assert.equal(f.state.draft!.strokes.length, 1);
  const message = f.published().at(-1);
  assert.equal(message?.kind === "sheet" && message.acks.join(), "op1");
  f.link.handleNotification(f.note("tablet-op", { kind: "undo", draftId: id, id: "op2" })); await tick();
  assert.equal(f.state.draft!.strokes.length, 0);
  f.link.handleNotification(f.note("tablet-op", { kind: "undo", draftId: id, id: "op3" })); await tick(); // nothing to undo, still acknowledged
  const noOp = f.published().at(-1);
  assert.equal(noOp?.kind === "sheet" && noOp.acks.join(), "op3");
  f.link.handleNotification(f.note("tablet-op", { kind: "stroke", draftId: id, id: "op4", stroke: stroke(6) }));
  f.link.handleNotification(f.note("tablet-op", { kind: "clear", draftId: id, id: "op5" })); await tick();
  assert.deepEqual(f.state.draft!.strokes.map(entry => entry.tool), ["pen", "clear"]);
});
it("ignores operations for a replaced drawing or a closed pad, and invalid payloads", async () => {
  const f = fixture();
  await f.link.refresh(); await tick();
  const id = f.wire();
  f.link.handleNotification(f.note("tablet-op", { kind: "stroke", draftId: id + 1, id: "x", stroke: stroke(1) }));
  f.setOpen(false);
  f.link.handleNotification(f.note("tablet-op", { kind: "stroke", draftId: id, id: "y", stroke: stroke(1) }));
  assert.equal(f.state.draft!.strokes.length, 0);
  f.setOpen(true);
  assert.equal(f.link.handleNotification(f.note("tablet-op", { kind: "stroke", draftId: id, id: "bad id", stroke: stroke(1) })), true);
  assert.equal(f.errors.length, 1); assert.equal(f.state.draft!.strokes.length, 0);
  assert.equal(f.link.handleNotification({ pluginId: "other", topic: "tablet-op", data: {} } as PluginNotification), false);
  assert.equal(f.link.handleNotification(f.note("settings-changed", {})), false);
});
it("paints a tablet's live stroke on the open pad without touching history", async () => {
  const f = fixture();
  await f.link.refresh(); await tick();
  const id = f.wire(), points = [{ x: 1, y: 1, pressure: 0.5 }];
  f.link.handleNotification(f.note("tablet-op", { kind: "live", draftId: id, id: "l1", reset: true, points }));
  f.link.handleNotification(f.note("tablet-op", { kind: "live-cancel", draftId: id, id: "l1" }));
  assert.deepEqual(f.painted, [{ points, reset: true }, "cancel"]);
  assert.equal(f.state.draft!.strokes.length, 0);
});
it("sends a full sheet again when the backend asks to resync", async () => {
  const f = fixture();
  await f.link.refresh(); await tick();
  f.setResync(); f.sheets.update(f.state, [stroke(1)]); await tick();
  const messages = f.published();
  const last = messages.at(-1);
  assert.equal(last?.kind === "sheet" && last.from, 0); assert.equal(last?.kind === "sheet" && last.background, "data:image/png;base64,AAAA");
  assert.equal(last?.kind === "sheet" && last.tail.length, 1);
});
it("tells the backend when no pad is open, once, and again when one opens", async () => {
  const f = fixture();
  f.setOpen(false);
  await f.link.refresh(); await tick();
  assert.deepEqual(f.published(), [{ kind: "none", window: f.link.window }]);
  f.link.publish(); await tick();
  assert.equal(f.published().length, 1, "no repeat");
  f.setOpen(true); f.link.publish(); await tick();
  assert.equal(f.published().at(-1)?.kind, "sheet");
  f.setOpen(false); f.link.publish(); await tick();
  assert.deepEqual(f.published().at(-1), { kind: "none", window: f.link.window });
});
it("resends everything when the listener restarts and reports status changes", async () => {
  const f = fixture(status({ enabled: false, listening: false }));
  await f.link.refresh();
  f.link.handleNotification(f.note("tablet-state", status())); await tick();
  assert.equal(f.published().at(-1)?.kind, "sheet");
  const count = f.published().length;
  f.link.handleNotification(f.note("tablet-state", status({ listening: false }))); await tick();
  f.link.handleNotification(f.note("tablet-state", status())); await tick();
  assert.equal(f.published().length, count + 1);
  const full = f.published().at(-1);
  assert.equal(full?.kind === "sheet" && full.background, "data:image/png;base64,AAAA");
  assert.ok(f.statuses.length >= 4);
});
it("a resync sends the whole sheet again, because a restarted backend knows nothing", async () => {
  const f = fixture(); await f.link.refresh(); f.sheets.update(f.state, [stroke(1)]); await tick();
  const before = f.published().length;
  await f.link.refresh(); await tick(); assert.equal(f.published().length, before, "a plain refresh sends nothing");
  await f.link.resync(); await tick();
  const last = f.published().at(-1); assert.equal(f.published().length, before + 1);
  assert.ok(last?.kind === "sheet" && last.from === 0 && last.total === 1 && last.background !== undefined);
});
it("two windows whose drawings share a number never take each other's ink", async () => {
  const a = fixture(), b = fixture();
  await a.link.refresh(); await b.link.refresh(); await tick();
  assert.equal(a.state.draft!.id, b.state.draft!.id); assert.notEqual(a.link.window, b.link.window);
  assert.ok(Number.isSafeInteger(a.wire())); assert.equal(windowOf(a.wire()), a.link.window);
  // The app sends plugin notifications to every window.
  for (const f of [a, b]) f.link.handleNotification(f.note("tablet-op", { kind: "stroke", draftId: a.wire(), id: "op1", stroke: stroke(1) }));
  assert.equal(a.state.draft!.strokes.length, 1); assert.equal(b.state.draft!.strokes.length, 0);
});
it("touching the pad publishes once even though nothing changed, and a check republishes only an open pad", async () => {
  const f = fixture(); await f.link.refresh(); await tick();
  const before = f.published().length;
  f.link.touch(); await tick(); assert.equal(f.published().length, before + 1);
  f.link.publish(); await tick(); assert.equal(f.published().length, before + 1);
  assert.equal(f.link.handleNotification(f.note("tablet-check", {})), true); await tick();
  const full = f.published().at(-1); assert.equal(f.published().length, before + 2);
  assert.ok(full?.kind === "sheet" && full.background !== undefined);
  f.setOpen(false); f.link.publish(); await tick();
  const closed = f.published().length;
  f.link.handleNotification(f.note("tablet-check", {})); await tick(); assert.equal(f.published().length, closed);
});
it("follows Show question: a hidden question is never sent to the tablet", async () => {
  const f = fixture(); f.sheets.setShowQuestion(false);
  await f.link.refresh(); await tick();
  const hidden = f.published().at(-1); assert.ok(hidden?.kind === "sheet");
  assert.equal(hidden.background, ""); assert.equal(hidden.meta.hasBackground, false); assert.equal(hidden.meta.width, 0);
  f.sheets.setShowQuestion(true); await tick();
  const shown = f.published().at(-1); assert.ok(shown?.kind === "sheet");
  assert.equal(shown.background, "data:image/png;base64,AAAA"); assert.equal(shown.meta.width, 670); assert.equal(shown.meta.draftId, hidden.meta.draftId);
  f.sheets.setShowQuestion(false); await tick();
  const again = f.published().at(-1); assert.ok(again?.kind === "sheet"); assert.equal(again.background, "");
});
