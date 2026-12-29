import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginAction, PluginActionPlacement, PluginFrontendContext, PluginRegisteredSidePanel, PluginSurfaceTarget, PluginTopBarItem, PluginUi, PluginView } from "learnharness-plugin-api";
import { activate, REQUIRED_UI_METHODS } from "../src/main.ts";
import { createFixture } from "./fixture.ts";

function registrationContext(ui: PluginUi) {
  const controller = new AbortController();
  const views: PluginView[] = [], actions: PluginAction[] = [], placements: PluginActionPlacement[] = [], panels: PluginRegisteredSidePanel[] = [];
  const disposed: string[] = [], opened: string[] = [], topBarItems: PluginTopBarItem[] = [];
  const panelOpens: { id: string; args: [target?: PluginSurfaceTarget] }[] = [];
  const context = {
    ui, signal: controller.signal,
    registerView(value: PluginView) { views.push(value); return () => { disposed.push(`view:${value.id}`); }; },
    registerSidePanel(panel: PluginRegisteredSidePanel) {
      panels.push(panel);
      return {
        open(...args: [target?: PluginSurfaceTarget]) { panelOpens.push({ id: panel.id, args }); return { dispose() {} }; },
        dispose() { disposed.push(`panel:${panel.id}`); },
      };
    },
    registerTopBarItem(item: PluginTopBarItem) { topBarItems.push(item); return () => { disposed.push(`top-bar:${item.id}`); }; },
    registerAction(value: PluginAction) { actions.push(value); return () => { disposed.push(`action:${value.id}`); }; },
    placeAction(value: PluginActionPlacement) { placements.push(value); return () => { disposed.push(`placement:${value.id}`); }; },
    app: { openView(id: string) { opened.push(id); } },
  } as PluginFrontendContext;
  return { context, controller, views, actions, placements, panels, panelOpens, disposed, opened, topBarItems };
}

test("activation explicitly registers gallery sidebar and teaching/practice-only native surface action", async () => {
  const fixture = createFixture();
  try {
    const f = registrationContext(fixture.ui), dispose = activate(f.context);
    assert.deepEqual(f.views.map(view => view.id), ["gallery"]);
    assert.deepEqual(f.topBarItems.map(({ id, sessions, views, width }) => ({ id, sessions, views, width })),
      [{ id: "calculator", sessions: ["teaching", "practice"], views: ["gallery"], width: 96 }]);
    assert.deepEqual(f.actions.map(action => action.id), ["open-gallery", "open-surface", "open-panel"]);
    assert.deepEqual(f.placements, [
      { id: "gallery-sidebar", actionId: "open-gallery", location: "sidebar" },
      { id: "surface-topbar", actionId: "open-surface", location: "top-bar", sessions: ["teaching", "practice"] },
      { id: "panel-topbar", actionId: "open-panel", location: "top-bar", sessions: ["teaching", "practice"], views: ["gallery"] },
      { id: "panel-graph", actionId: "open-panel", location: "graph" },
    ]);
    await f.actions[0]!.run({ placement: "sidebar", surface: "sidebar" });
    assert.deepEqual(f.opened, ["gallery"]);
    const surface = f.actions[1]!;
    for (const context of [{ placement: "sidebar", surface: "sidebar" }, { placement: "graph", surface: "graph" }, { placement: "top-bar", surface: "plugin-view", pluginId: "ui-showcase", viewId: "gallery" }] as const) assert.throws(() => surface.run(context), /native session top-bar context/);
    assert.equal(fixture.records.length, 0, "Rejected contexts must not call openSurface");
    for (const kind of ["teaching", "practice"] as const) {
      const target = Object.freeze({}) as Extract<Parameters<PluginAction["run"]>[0], { surface: "session" }>["surfaceTarget"];
      const sessionKindId = kind === "practice" ? "practice" : "teach";
      const view = Object.freeze({
        sessionId: "synthetic", kind, sessionKindId, title: "Synthetic session", messages: [], transcript: [],
        status: "ready" as const, reconciliation: "ready" as const, busy: false, compacting: false,
        phase: kind === "practice" ? "practice" as const : "teach" as const,
        contextTokens: null, queuedSteers: [], composer: { text: "" },
        input: { type: "unavailable" as const, expanded: false, revealed: false },
      });
      await surface.run({ placement: "top-bar", surface: "session", sessionId: "synthetic", kind, sessionKindId, surfaceTarget: target, view });
      assert.equal(fixture.records.findLast(record => record.method === "openSurface")!.target, target);
    }
    assert.equal(fixture.records.filter(record => record.method === "openSurface").length, 2);
    assert.deepEqual(f.panels.map(({ id, title }) => [id, title]), [["reader", "Showcase reader"], ["notes", "Showcase notes"]]);
    assert.equal(f.panelOpens.length, 0, "Registration does not open any panels");
    const panel = f.actions[2]!;
    const native = sessionContext();
    await panel.run(native);
    assert.equal(f.panelOpens[0]!.args[0], native.surfaceTarget);
    await panel.run({ placement: "graph", surface: "graph" });
    await panel.run({ placement: "top-bar", surface: "plugin-view", pluginId: "ui-showcase", viewId: "gallery" });
    assert.deepEqual(f.panelOpens, [{ id: "reader", args: [native.surfaceTarget] }, { id: "reader", args: [] }, { id: "reader", args: [] }]);
    assert.equal(fixture.records.filter(record => record.method === "openSidePanel").length, 0);
    f.controller.abort(); dispose(); dispose();
    await panel.run(native);
    assert.equal(f.panelOpens.length, 3, "A retired action must not open another panel");
    assert.equal(f.disposed.length, 9); assert.equal(new Set(f.disposed).size, 9);
    assert.ok(fixture.records.every(record => record.disposed === 1));
  } finally { fixture.restore(); }
});

function sessionContext() {
  const surfaceTarget = Object.freeze({}) as Extract<Parameters<PluginAction["run"]>[0], { surface: "session" }>["surfaceTarget"];
  return {
    placement: "top-bar", surface: "session", sessionId: "synthetic", kind: "teaching", sessionKindId: "teach", surfaceTarget,
    view: { sessionId: "synthetic", kind: "teaching", sessionKindId: "teach", title: "Synthetic session", messages: [], transcript: [],
      status: "ready", reconciliation: "ready", busy: false, compacting: false, phase: "teach",
      contextTokens: null, queuedSteers: [], composer: { text: "" }, input: { type: "unavailable", expanded: false, revealed: false } },
  } satisfies Parameters<PluginAction["run"]>[0];
}

test("calculator registers a bounded mount with an anchored content lifetime", async () => {
  const fixture = createFixture();
  try {
    const f = registrationContext(fixture.ui), dispose = activate(f.context);
    const life = new AbortController(), context = sessionContext();
    const cleanup = await f.topBarItems[0]!.mount(fixture.root, { signal: life.signal, surfaceTarget: context.surfaceTarget, readContext: () => context });
    const trigger = fixture.root.querySelector<HTMLButtonElement>("button")!;
    assert.equal(trigger.textContent, "Calculator");
    trigger.click();
    const open = fixture.records[0]!;
    assert.equal(open.method, "openPopover");
    assert.equal(open.props.title, "Showcase calculator");
    assert.equal(trigger.getAttribute("aria-expanded"), "true");
    const input = open.container.querySelector("input")!, output = open.container.querySelector("output")!;
    for (const [expression, expected] of [["12 * 8", "96"], ["-3.5 − -2", "-1.5"], ["12 / 0", "Cannot divide by zero."]]) {
      input.value = expression!;
      input.oninput?.(new Event("input"));
      assert.equal(output.value, expected);
    }
    life.abort(); cleanup?.(); dispose();
    assert.equal(open.disposed, 1);
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    trigger.click();
    assert.equal(fixture.records.length, 1);
  } finally { fixture.restore(); }
});

test("real panel demo mounts controlled reader widgets and resets/disposes their scoped state", async () => {
  const fixture = createFixture();
  try {
    const f = registrationContext(fixture.ui), dispose = activate(f.context);
    const [reader] = f.panels;
    const { surface, sessionId, kind, sessionKindId, surfaceTarget, view } = sessionContext();
    const first = new AbortController();
    const cleanup = await reader!.mount(fixture.root, { surface, sessionId, kind, sessionKindId, surfaceTarget, view, signal: first.signal });
    const draft = fixture.find("panel-draft-retained-field");
    draft.props.rows[0].onChange("Reader draft for this mount only");
    const toggle = fixture.find("panel-toggle"), options = fixture.find("panel-options"), confidence = fixture.find("panel-confidence");
    toggle.props.onChange(true); options.props.onChange(["b"]); confidence.props.onChange(70);
    assert.deepEqual(fixture.state("panel-controls"), { checked: true, selected: ["b"], confidence: 70 });
    assert.equal(toggle.props.checked, true); assert.deepEqual(options.props.selected, ["b"]); assert.equal(confidence.props.value, 70);
    fixture.find("panel-focus").props.onClick(); assert.equal(options.focuses, 1);
    fixture.find("reset-panel-controls").props.onClick();
    assert.deepEqual(fixture.state("panel-controls"), { checked: false, selected: ["a"], confidence: 50 });
    assert.ok([toggle, options, confidence].every(record => record.signal.aborted && record.disposed === 1));
    first.abort(); cleanup?.();
    assert.equal(fixture.root.childElementCount, 0);
    assert.equal(draft.disposed, 1);
    const next = new AbortController();
    const remount = await reader!.mount(fixture.root, { surface, sessionId, kind, sessionKindId, surfaceTarget: sessionContext().surfaceTarget, view, signal: next.signal });
    const fresh = fixture.find("panel-draft-retained-field");
    assert.notEqual(fresh, draft);
    assert.equal(fresh.props.rows[0].value, "Retained local text");
    next.abort(); remount?.(); dispose();
    assert.ok(fixture.records.every(record => record.disposed === 1));
  } finally { fixture.restore(); }
});

test("top-bar surface toggles without stacking and closes its explicit nested examples", async () => {
  const fixture = createFixture();
  try {
    const f = registrationContext(fixture.ui), dispose = activate(f.context);
    const action = f.actions.find(action => action.id === "open-surface")!, context = sessionContext();
    for (let attempt = 0; attempt < 3; attempt++) {
      await action.run(context);
      assert.equal(fixture.records.filter(record => record.method === "openSurface" && !record.disposed).length, 1);
      fixture.find("surface-nested").props.onClick();
      assert.equal(fixture.records.filter(record => record.method === "openSurface" && !record.disposed).length, 2, "Explicit nesting remains supported");
      await action.run(context);
      assert.equal(fixture.records.filter(record => record.method === "openSurface" && !record.disposed).length, 0);
    }
    assert.equal(fixture.records.filter(record => record.method === "openSurface").length, 6);
    dispose();
    await action.run(context);
    assert.equal(fixture.records.filter(record => record.method === "openSurface").length, 6, "Retired actions stay inert");
    assert.ok(fixture.records.every(record => record.disposed === 1));
  } finally { fixture.restore(); }
});

test("native close clears the toggle; retired targets and stale callbacks cannot clear a fresh surface", async () => {
  const fixture = createFixture();
  try {
    const f = registrationContext(fixture.ui), dispose = activate(f.context);
    const action = f.actions.find(action => action.id === "open-surface")!, context = sessionContext();
    await action.run(context);
    const original = fixture.records.findLast(record => record.method === "openSurface")!;
    original.props.onClose(); original.handle.dispose();
    await action.run(context);
    const reopened = fixture.records.findLast(record => record.method === "openSurface")!;
    assert.notEqual(reopened, original);
    original.props.onClose();
    await action.run(context);
    assert.equal(reopened.disposed, 1, "A stale close must not make the next click open another surface");
    await action.run(context);
    const beforeNavigation = fixture.records.findLast(record => record.method === "openSurface")!;
    beforeNavigation.handle.dispose(); // Host retires the page without firing user onClose.
    const returnedContext = sessionContext();
    await action.run(returnedContext);
    const returned = fixture.records.findLast(record => record.method === "openSurface")!;
    assert.notEqual(returned, beforeNavigation);
    assert.equal(returned.target, returnedContext.surfaceTarget);
    await action.run(returnedContext);
    assert.equal(returned.disposed, 1);
    await action.run(returnedContext);
    f.controller.abort(); dispose();
    assert.ok(fixture.records.every(record => record.disposed === 1));
  } finally { fixture.restore(); }
});

test("every required capability fails closed with no partial registrations or fallback UI", () => {
  for (const missing of REQUIRED_UI_METHODS) {
    const ui = Object.fromEntries(REQUIRED_UI_METHODS.filter(method => method !== missing).map(method => [method, () => { throw new Error("No UI may mount during activation"); }])) as unknown as PluginUi;
    const f = registrationContext(ui);
    assert.throws(() => activate(f.context), new RegExp(`Missing capabilities: ui\\.${missing}`));
    assert.deepEqual(f.views, []); assert.deepEqual(f.actions, []); assert.deepEqual(f.placements, []); assert.deepEqual(f.panels, []);
  }
});

test("a host without registered side panels fails before partial activation", () => {
  const fixture = createFixture();
  try {
    const f = registrationContext(fixture.ui);
    Reflect.deleteProperty(f.context, "registerSidePanel");
    assert.throws(() => activate(f.context), /Missing capabilities: registerSidePanel/);
    assert.deepEqual(f.views, []); assert.deepEqual(f.actions, []); assert.deepEqual(f.placements, []);
    assert.deepEqual(fixture.records, []);
  } finally { fixture.restore(); }
});

test("Tree and Badge are required current-feature capabilities, never optional fallbacks", () => {
  assert.equal(REQUIRED_UI_METHODS.length, 29);
  assert.ok(REQUIRED_UI_METHODS.includes("mountBadge"));
  assert.ok(REQUIRED_UI_METHODS.includes("mountTree"));
  const ui = Object.fromEntries(REQUIRED_UI_METHODS.filter(method => method !== "mountTree").map(method => [method, () => {}])) as unknown as PluginUi;
  const f = registrationContext(ui);
  assert.throws(() => activate(f.context), /Missing capabilities: ui\.mountTree.*No fallback UI/);
  assert.deepEqual(f.views, []); assert.deepEqual(f.actions, []); assert.deepEqual(f.placements, []);
});

test("already-aborted activation is inert", () => {
  const ui = Object.fromEntries(REQUIRED_UI_METHODS.map(method => [method, () => {}])) as unknown as PluginUi;
  const f = registrationContext(ui); f.controller.abort(); activate(f.context)();
  assert.deepEqual(f.views, []); assert.deepEqual(f.actions, []); assert.deepEqual(f.placements, []);
});
