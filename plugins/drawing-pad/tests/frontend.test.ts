import assert from "node:assert/strict";
import { it } from "node:test";
import type { PluginAction, PluginActionContext, PluginFrontendContext, PluginNotification, PluginRegisteredPageWindow, PluginSurfaceProps, PluginSurfaceTarget, PluginWidgetOptions } from "learnharness-plugin-api";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { activate } from "../src/main.ts";
import { activate as activateBackend } from "../src/backend.ts";
import type { SessionSheet, Sheets } from "../src/state.ts";
import type { Stroke } from "../src/strokes.ts";
import { appPalette } from "../src/theme.ts";
import { acceptedPoseKeys } from "../src/poses.ts";
import { wireDraftId, windowOf, type PublishMessage } from "../src/tablet-protocol.ts";
import { settingsHost, TABLET_OFF } from "./settings-host.ts";
function fixture(supportsDocking = false, supportsClose = true) {
  const signal = new AbortController(), notifications = new Set<(event: PluginNotification) => void>(), events = new Set<(event: unknown) => void>(), resyncs = new Set<() => void>();
  const actions = new Map<string, PluginAction>(); const settings = settingsHost(); let surface: PluginSurfaceProps | undefined;
  const openings: { target: unknown; options: PluginWidgetOptions }[] = [];
  let registration: PluginRegisteredPageWindow | undefined, interception: Parameters<PluginFrontendContext["registerSubmissionInterceptor"]>[0] | undefined;
  const registeredOpens: (PluginSurfaceTarget | undefined)[] = [], registeredCloses: (PluginSurfaceTarget | undefined)[] = [];
  let closes = 0;
  let saved = { revision: 0, darkInkColor: "#ffffff", lightInkColor: "#000000", imageScale: 50, showQuestion: false };
  const calls: { name: string; value: unknown }[] = [];
  let read: () => unknown | Promise<unknown> = () => ({ ...saved });
  const ctx = {
    manifest: { id: "drawing-pad" }, signal: signal.signal, cleanup() {},
    registerAction(action: PluginAction) { actions.set(action.id, action); return () => { actions.delete(action.id); }; },
    placeAction() { return () => {}; },
    registerSubmissionInterceptor(value: typeof interception) { interception = value; return () => { interception = undefined; }; },
    refreshActions() {}, refreshSubmissions() {},
    registerSettings: settings.registerSettings,
    async call(name: string, value: unknown) {
      calls.push({ name, value });
      if (name === "get-settings") return await read();
      if (name === "tablet-status") return TABLET_OFF;
      if (name === "set-ink-color" || name === "set-image-scale" || name === "set-show-question") {
        saved = { ...saved, ...(value as Partial<typeof saved>), revision: saved.revision + 1 };
        return { ...saved };
      }
      throw new Error(name);
    },
    onNotification(fn: (event: PluginNotification) => void) { notifications.add(fn); return () => notifications.delete(fn); },
    onAppEvent(fn: (event: unknown) => void) { events.add(fn); return () => events.delete(fn); },
    onResync(fn: () => void) { resyncs.add(fn); return () => resyncs.delete(fn); },
    app: { pathname: () => "/opaque-path" },
    ...(supportsDocking && { registerPageWindow(value: PluginRegisteredPageWindow) {
      assert.equal(registration, undefined);
      registration = value;
      return { open(target?: PluginSurfaceTarget) { registeredOpens.push(target); return { dispose() { assert.fail("Draw closes by exact page, not by opening handle"); } }; },
        ...(supportsClose && { close(target?: PluginSurfaceTarget) { registeredCloses.push(target); } }),
        dispose() { registration = undefined; } };
    } }),
    ui: { ...settings.ui, openSurface(target: unknown, props: PluginSurfaceProps, options: PluginWidgetOptions) {
      openings.push({ target, options }); surface = props;
      return { update() {}, dispose() { closes++; surface = undefined; } };
    } },
  } as unknown as PluginFrontendContext;
  return { ctx, actions, signal, notifications, events, resyncs, calls, openings, registeredOpens, registeredCloses,
    registration: () => registration, interception: () => interception, schema: settings.schema,
    surface: () => surface, closes: () => closes, disposedSettings: settings.disposed,
    setRead(fn: typeof read) { read = fn; },
    notify(value: unknown) { for (const fn of notifications) fn({ pluginId: "drawing-pad", topic: "settings-changed", data: value }); },
  };
}
it("frontend activates without browser globals and registers controlled color and scale settings", async () => {
  const f = fixture(), off = await activate(f.ctx);
  try {
    assert.equal(f.actions.get("draw")!.name, "Draw"); assert.equal(f.schema()!.rows.length, 4);
    assert.deepEqual(f.schema()!.rows.map(row => [row.type, row.label, row.value]), [
      ["text", "Dark mode ink color", "#ffffff"], ["text", "Light mode ink color", "#000000"], ["number", "Image scale", 50], ["toggle", "Show question", false],
    ]);
    for (const [index, key, color] of [[0, "darkInkColor", "#123456"], [1, "lightInkColor", "#abcdef"]] as const) {
      const row = f.schema()!.rows[index]!;
      assert.ok(row.validate?.("invalid" as never)); assert.equal(row.validate?.(color as never), undefined);
      await row.onChange(color as never);
      assert.deepEqual(f.calls.at(-1), { name: "set-ink-color", value: { [key]: color } });
      assert.equal(f.schema()!.rows[index]!.value, color);
    }
    const scale = f.schema()!.rows[2]!;
    assert.ok(scale.validate?.(0 as never)); assert.equal(scale.validate?.(25 as never), undefined);
    await scale.onChange(25 as never); assert.equal(f.schema()!.rows[2]!.value, 25);
    assert.deepEqual(f.schema()!.rows.slice(0, 2).map(row => row.value), ["#123456", "#abcdef"]);
    await f.schema()!.rows[3]!.onChange(true as never);
    assert.deepEqual(f.calls.at(-1), { name: "set-show-question", value: { showQuestion: true } });
    assert.equal(f.schema()!.rows[3]!.value, true);
  } finally { off(); }
});
it("older settings notifications/reads cannot replace a newer accepted value", async () => {
  const f = fixture(), off = await activate(f.ctx);
  try {
    f.notify({ revision: 2, darkInkColor: "#123456", lightInkColor: "#abcdef", imageScale: 25 });
    f.notify({ revision: 1, darkInkColor: "#000000", lightInkColor: "#ffffff", imageScale: 100 });
    assert.deepEqual(f.schema()!.rows.map(row => row.value), ["#123456", "#abcdef", 25, false]);
    f.setRead(() => ({ revision: 0, darkInkColor: "#ffffff", lightInkColor: "#000000", imageScale: 50 }));
    for (const fn of f.resyncs) fn(); await new Promise<void>(resolve => queueMicrotask(resolve));
    assert.deepEqual(f.schema()!.rows.map(row => row.value), ["#123456", "#abcdef", 25, false]);
  } finally { off(); }
});
it("Draw declares the approved session shortcut and keyboard invocation toggles the same surface", async () => {
  const f = fixture(), off = await activate(f.ctx);
  try {
    const draw = f.actions.get("draw")!, undo = f.actions.get("undo")!, toggle = f.actions.get("toggle-pen-eraser")!;
    assert.deepEqual(draw.shortcut, { scope: { sessions: ["teaching", "practice"] }, defaultBinding: "mod+shift+d" });
    assert.deepEqual(undo.shortcut, { scope: { sessions: ["teaching", "practice"] }, defaultBinding: "mod+z" });
    assert.deepEqual(toggle.shortcut, { scope: { sessions: ["teaching", "practice"] }, defaultBinding: "mod+shift+e" });
    for (const [id, name] of [["pen", "Pen"], ["eraser", "Eraser"]]) {
      const action = f.actions.get(id!)!;
      assert.equal(action.name, name);
      assert.deepEqual(action.shortcut, { scope: { views: ["drawing-pad"] } });
    }
    const hand = f.actions.get("hand")!;
    assert.deepEqual(hand.shortcut, { scope: { sessions: ["teaching", "practice"] }, defaultBinding: "mod+shift+h" });
    for (const [id, defaultBinding] of [["zoom-out", "-"], ["zoom-in", "="], ["zoom-reset", "0"]])
      assert.deepEqual(f.actions.get(id!)!.shortcut, { scope: { views: ["drawing-pad"] }, defaultBinding, repeat: id !== "zoom-reset" },
        "one-key shortcuts stay inside the pad; the step keys repeat while held");
    const context = { placement: "keyboard", surface: "session", sessionId: "a", kind: "teaching", surfaceTarget: {},
      view: { messages: [], input: { type: "unavailable" } } } as unknown as PluginActionContext;
    const disabled = undo.disabled as (context: PluginActionContext) => boolean;
    assert.equal((toggle.disabled as (context: PluginActionContext) => boolean)(context), true);
    await toggle.run(context);
    for (const id of ["pen", "eraser"]) {
      const action = f.actions.get(id)!;
      assert.equal((action.disabled as (context: PluginActionContext) => boolean)(context), true);
      await action.run(context);
    }
    assert.equal((hand.disabled as (context: PluginActionContext) => boolean)(context), true); await hand.run(context);
    assert.equal(disabled(context), true); await undo.run(context); assert.equal(f.surface(), undefined);
    await draw.run(context); assert.equal(f.surface()?.title, "Drawing pad");
    assert.equal(disabled(context), true, "an unmounted/not-ready surface cannot claim drawing Undo");
    await draw.run(context); assert.equal(f.surface(), undefined); assert.equal(f.closes(), 1);
    assert.equal(disabled({ placement: "keyboard", surface: "app", pathname: "/" }), true);
    assert.equal((hand.disabled as (context: PluginActionContext) => boolean)({ placement: "keyboard", surface: "app", pathname: "/" }), true);
  } finally { off(); }
});
for (const hasRegisterPageWindow of [false, true]) {
  it(`Draw falls back to the same opaque surface when ${hasRegisterPageWindow ? "registered close" : "window registration"} is unavailable`, async () => {
    const f = fixture(hasRegisterPageWindow, false), off = await activate(f.ctx);
    try {
      const target = {};
      await f.actions.get("draw")!.run({ placement: "top-bar", surface: "session", sessionId: "a", kind: "teaching", surfaceTarget: target,
        view: { messages: [], input: { type: "unavailable" } } } as unknown as PluginActionContext);
      assert.equal(f.registration(), undefined, "no registered opening can restore on this host");
      assert.deepEqual(f.registeredOpens, []);
      assert.equal(f.openings.length, 1);
      const opening = f.openings[0]!;
      assert.equal(opening.target, target);
      assert.equal(f.surface()?.background, "opaque");
      const { signal } = opening.options;
      assert.deepEqual(opening.options, { signal });
      assert.equal(signal.aborted, false);
      await f.surface()?.onClose?.();
      assert.equal(signal.aborted, true);
      assert.equal(f.closes(), 1);
    } finally { off(); }
  });
}
it("disposal removes registrations/listeners exactly once", async () => {
  const f = fixture(), off = await activate(f.ctx); off(); off();
  assert.equal(f.actions.size, 0); assert.equal(f.notifications.size, 0); assert.equal(f.events.size, 0); assert.equal(f.resyncs.size, 0);
  assert.equal(f.disposedSettings(), 1);
});
it("late initial settings after activation cancellation cannot create UI registrations", async () => {
  const f = fixture(); let finish!: (value: unknown) => void;
  f.setRead(() => new Promise(resolve => { finish = resolve; }));
  const activating = activate(f.ctx); await new Promise<void>(resolve => queueMicrotask(resolve));
  f.signal.abort(); finish({ revision: 0, darkInkColor: "#ffffff", lightInkColor: "#000000", imageScale: 50 }); const off = await activating;
  assert.equal(f.actions.size, 0); assert.equal(f.schema(), undefined); off();
});

// Host refresh economy. Only browser mounting and PNG export are replaced (as in
// theme-races.test.ts) so the real Sheets instance can be driven directly.
const project = fileURLToPath(new URL("../", import.meta.url));
const refreshBundle = await build({ stdin: { contents: `export {activate} from ${JSON.stringify(path.join(project, "src/main.ts"))};`,
  resolveDir: project, loader: "ts" }, bundle: true, write: false, platform: "node", format: "esm",
  plugins: [{ name: "controlled-mount-and-export", setup(builder) {
    builder.onLoad({ filter: /\/src\/capture\.ts$/ }, () => ({ loader: "js", contents: `
      export const exportSheet=async captured=>{globalThis.__drawingRefreshProbe.captured=captured;return {type:'image',mimeType:'image/png',data:'controlled-png'};};
      export const captureBackground=async()=>{throw new Error('not used');};` }));
    builder.onLoad({ filter: /\/src\/sheet\.ts$/ }, () => ({ loader: "js", contents: `
      export const mountSheet=(_container,_ctx,sheets,state,input,signal,onUse)=>{Object.assign(globalThis.__drawingRefreshProbe,{sheets,state,input,signal,onUse});
        return {flush(){globalThis.__drawingRefreshProbe.flushed = state;},dispose(){},canUseEditingShortcuts(){return false},canUndo(){return false},undo(){},togglePenEraser(){},selectHand(){}};};` }));
  } }] });
const { activate: activateControlled } = await import(`data:text/javascript;base64,${Buffer.from(refreshBundle.outputFiles[0]!.text).toString("base64")}`) as {
  activate: typeof import("../src/main.ts").activate;
};
it("registered Draw opens one exact session; navigation remounts fresh context without dropping the session's work", async () => {
  const probe = { sheets: undefined as Sheets | undefined, state: undefined as SessionSheet | undefined, flushed: undefined as SessionSheet | undefined,
    input: undefined as unknown, signal: undefined as AbortSignal | undefined };
  Object.defineProperty(globalThis, "__drawingRefreshProbe", { configurable: true, value: probe });
  const f = fixture(true), off = await activateControlled(f.ctx);
  try {
    const registration = f.registration();
    assert.ok(registration, "Drawing Pad registers a restorable window on this host");
    assert.equal(registration.presentation, "surface");
    assert.equal(registration.background, "opaque");
    assert.equal(registration.dockable, true);
    const page = (sessionId: string, input: unknown): Extract<PluginActionContext, { surface: "session" }> => ({
      placement: "top-bar", surface: "session", sessionId, kind: "teaching", surfaceTarget: {} as PluginSurfaceTarget, view: { messages: [], input },
    } as unknown as Extract<PluginActionContext, { surface: "session" }>);
    const first = page("a", { type: "text" }), firstScope = new AbortController();
    const draw = f.actions.get("draw")!;
    await draw.run(first);
    assert.deepEqual(f.registeredOpens, [first.surfaceTarget]);
    assert.equal(f.surface(), undefined, "registered Draw must not also open an ad hoc cover");
    const cleanup = await registration.mount({} as HTMLElement, { ...first, signal: firstScope.signal });
    const original = probe.state!;
    probe.sheets!.create(original, { background: "", backgroundColor: "#141414", width: 0, height: 0, pixelRatio: 1, palette: appPalette().key });
    probe.sheets!.update(original, [{ tool: "pen", points: [{ x: 2, y: 3, pressure: .5 }] }]);
    firstScope.abort(); cleanup?.();
    assert.deepEqual(f.registeredCloses, [], "page abort must not forget a pin");

    const other = page("b", { type: "text" }), otherScope = new AbortController();
    const leaveOther = await registration.mount({} as HTMLElement, { ...other, signal: otherScope.signal });
    assert.notEqual(probe.state, original);
    assert.equal(probe.state?.draft, undefined);
    otherScope.abort(); leaveOther?.();

    const restored = page("a", { type: "unavailable" }), restoredScope = new AbortController();
    const leaveRestored = await registration.mount({} as HTMLElement, { ...restored, signal: restoredScope.signal });
    assert.equal(probe.state, original);
    assert.equal(original.draft?.strokes.length, 1);
    assert.equal(probe.input, restored.view.input);
    assert.equal(probe.signal, restoredScope.signal);
    assert.equal(draw.name, "Draw (unsent)");
    assert.deepEqual(f.registeredOpens, [first.surfaceTarget], "passive restoration must not select or reveal the pin");
    cleanup?.(); // Late cleanup from the departed page cannot retire the restored mount.
    await draw.run(restored);
    assert.deepEqual(f.registeredCloses, [restored.surfaceTarget], "Draw closes the passive exact opening without selecting it");
    assert.deepEqual(f.registeredOpens, [first.surfaceTarget]);
    restoredScope.abort(); leaveRestored?.();
    assert.deepEqual(f.registeredCloses, [restored.surfaceTarget], "mount cleanup does not issue another close");
  } finally { off(); }
});
it("submission from a restored pad flushes the same sheet and appends its working", async () => {
  const probe = { sheets: undefined as Sheets | undefined, state: undefined as SessionSheet | undefined, flushed: undefined as SessionSheet | undefined };
  Object.defineProperty(globalThis, "__drawingRefreshProbe", { configurable: true, value: probe });
  const f = fixture(true), off = await activateControlled(f.ctx);
  const scope = new AbortController();
  try {
    const context = { surface: "session", sessionId: "a", kind: "teaching", surfaceTarget: {}, signal: scope.signal,
      view: { messages: [], input: { type: "text" } } } as unknown as Parameters<PluginRegisteredPageWindow["mount"]>[1];
    await f.registration()!.mount({} as HTMLElement, context);
    const state = probe.state!;
    probe.sheets!.create(state, { background: "", backgroundColor: "#141414", width: 0, height: 0, pixelRatio: 1, palette: appPalette().key });
    probe.sheets!.update(state, [{ tool: "pen", points: [{ x: 2, y: 3, pressure: .5 }] }]);
    const image = { type: "image", mimeType: "image/png", data: "controlled-png" };
    const accepted: (() => void)[] = [];
    const result = await f.interception()!.intercept({ type: "text", content: { text: "answer", images: [] } } as never,
      { sessionId: "a", surfaceTarget: context.surfaceTarget, signal: scope.signal, messages: [], onAccepted(fn: () => void) { accepted.push(fn); } } as never);
    assert.equal(probe.flushed, state);
    assert.deepEqual(result, { type: "text", content: { text: "answer", images: [image] } });
    assert.equal(probe.sheets!.pending(state), true);
    for (const fn of accepted) fn();
    assert.equal(probe.sheets!.pending(state), false);
  } finally { scope.abort(); off(); }
});
it("a paired tablet follows the pad opened or touched last, and lets go when all are closed", async () => {
  const probe = { sheets: undefined as Sheets | undefined, state: undefined as SessionSheet | undefined, onUse: undefined as (() => void) | undefined };
  Object.defineProperty(globalThis, "__drawingRefreshProbe", { configurable: true, value: probe });
  const f = fixture(true), published: unknown[] = [], call = f.ctx.call;
  f.ctx.call = (async (name: string, value?: unknown) => {
    if (name === "tablet-status") return { ...TABLET_OFF, enabled: true, listening: true };
    if (name !== "tablet-publish") return call(name, value);
    const message = value as PublishMessage; published.push(message.kind === "none" ? "none" : message.meta.draftId - wireDraftId(windowOf(message.meta.draftId), 0)); return { resync: false };
  }) as PluginFrontendContext["call"];
  const settle = () => new Promise(resolve => setTimeout(resolve, 5));
  const off = await activateControlled(f.ctx);
  try {
    const open = async (sessionId: string) => {
      const scope = new AbortController();
      await f.registration()!.mount({} as HTMLElement, { surface: "session", sessionId, kind: "teaching", surfaceTarget: {}, signal: scope.signal,
        view: { messages: [], input: { type: "text" } } } as unknown as Parameters<PluginRegisteredPageWindow["mount"]>[1]);
      probe.sheets!.create(probe.state!, { background: "", backgroundColor: "#141414", width: 0, height: 0, pixelRatio: 1, palette: appPalette().key });
      await settle(); return { scope, id: probe.state!.draft!.id, touch: probe.onUse! };
    };
    const a = await open("a"); assert.equal(published.at(-1), a.id);
    const b = await open("b"); assert.equal(published.at(-1), b.id);
    a.touch(); await settle(); assert.equal(published.at(-1), a.id);
    a.scope.abort(); await settle(); assert.equal(published.at(-1), b.id);
    b.scope.abort(); await settle(); assert.equal(published.at(-1), "none");
  } finally { off(); }
});
it("the question on the sheet goes with its own answer: across the live-to-saved message id, never across a reused call id", async () => {
  const probe = { sheets: undefined as Sheets | undefined, state: undefined as SessionSheet | undefined, captured: undefined as { includeQuestion: boolean } | undefined };
  Object.defineProperty(globalThis, "__drawingRefreshProbe", { configurable: true, value: probe });
  const f = fixture(true), off = await activateControlled(f.ctx);
  const scope = new AbortController();
  try {
    await f.registration()!.mount({} as HTMLElement, { surface: "session", sessionId: "a", kind: "teaching", surfaceTarget: {}, signal: scope.signal,
      view: { messages: [], input: { type: "text" } } } as never);
    const sheets = probe.sheets!, state = probe.state!;
    sheets.setShowQuestion(true);
    const asked = (messageId: string, toolName: string, toolCallId = "call") => ({ messageId, contentIndex: 0, toolCallId, toolName });
    const saved = (id: string, toolName: string) => ({ role: "assistant", id, content: [{ type: "toolCall", id: "call", name: toolName }] });
    for (const [type, toolName] of [["answer", "quiz"], ["plugin-question-answer", "code_question"]] as const) {
      const sends = async (shown: ReturnType<typeof asked>, answered: ReturnType<typeof asked>, messages: unknown[]) => {
        sheets.create(state, { background: "question", backgroundColor: "#141414", width: 1, height: 1, pixelRatio: 1, palette: appPalette().key,
          reference: { label: "Question", question: "Q", options: [], multiple: false }, question: shown });
        sheets.update(state, [{ tool: "pen", points: [{ x: 2, y: 3, pressure: .5 }] }]);
        await f.interception()!.intercept({ type, answer: { images: [] }, answerImages: [] } as never,
          { type, question: { occurrence: answered }, sessionId: "a", surfaceTarget: {}, signal: scope.signal, messages, onAccepted() {} } as never);
        return probe.captured!.includeQuestion;
      };
      assert.equal(await sends(asked("c_live", toolName), asked("msg_saved", toolName), [saved("msg_saved", toolName)]), true, `${type}: renamed message`);
      assert.equal(await sends(asked("m1", toolName), asked("m2", toolName), [saved("m1", toolName), saved("m2", toolName)]), false, `${type}: reused call id`);
      assert.equal(await sends(asked("m2", toolName), asked("m2", toolName), [saved("m1", toolName), saved("m2", toolName)]), true, `${type}: the reusing question itself`);
      assert.equal(await sends(asked("m1", toolName), asked("m3", toolName, "other"), []), false, `${type}: another question`);
    }
  } finally { scope.abort(); off(); }
});
async function refreshFixture(kind: "teaching" | "practice", messages: unknown[] = [], readPoses?: () => unknown) {
  const probe = { sheets: undefined as Sheets | undefined, state: undefined as SessionSheet | undefined };
  Object.defineProperty(globalThis, "__drawingRefreshProbe", { configurable: true, value: probe });
  const actions = new Map<string, PluginAction>(), appEvents = new Set<(event: unknown) => void>(), owner = new AbortController();
  let interceptor!: Parameters<PluginFrontendContext["registerSubmissionInterceptor"]>[0], poses: string[] = [];
  const refreshes = { actions: 0, submissions: 0 };
  const ctx = {
    manifest: { id: "drawing-pad" }, signal: owner.signal, cleanup() {},
    refreshActions() { refreshes.actions++; }, refreshSubmissions() { refreshes.submissions++; },
    app: { pathname: () => "/controlled-session" }, onNotification() { return () => {}; },
    onAppEvent(fn: (event: unknown) => void) { appEvents.add(fn); return () => appEvents.delete(fn); }, onResync() { return () => {}; },
    registerSettings: () => () => {},
    registerAction(value: PluginAction) { actions.set(value.id, value); return () => actions.delete(value.id); }, placeAction() { return () => {}; },
    registerSubmissionInterceptor(value: typeof interceptor) { interceptor = value; return () => {}; },
    ui: { openSurface(_target: unknown, props: { content: (container: HTMLElement, signal: AbortSignal) => unknown }) {
      props.content({} as HTMLElement, owner.signal); return { update() {}, dispose() {} }; } },
    async call(name: string) {
      if (name === "tablet-status") return TABLET_OFF;
      if (name === "get-settings") return { revision: 0, darkInkColor: "#ffffff", lightInkColor: "#000000", imageScale: 50 };
      if (name === "get-session-poses") return readPoses ? readPoses() : { sessionId: "s", poses };
      throw new Error(name);
    },
  } as unknown as PluginFrontendContext;
  const off = await activateControlled(ctx);
  await actions.get("draw")!.run({ surface: "session", surfaceTarget: {}, sessionId: "s", kind, view: { messages, input: { type: "text" } } } as never);
  const sheets = probe.sheets!, state = probe.state!;
  const create = () => sheets.create(state, { background: "", backgroundColor: "#141414", width: 0, height: 0, pixelRatio: 1, palette: appPalette().key });
  create();
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  return { sheets, state, actions, off, create, interception: () => interceptor,
    pairs() { assert.equal(refreshes.actions, refreshes.submissions, "refreshActions and refreshSubmissions stay paired"); return refreshes.actions; },
    reset() { refreshes.actions = 0; refreshes.submissions = 0; },
    draw(x: number): Stroke { const stroke: Stroke = { tool: "pen", points: [{ x, y: 10, pressure: .5 }, { x: x + 5, y: 12, pressure: .5 }] };
      sheets.update(state, [...state.draft!.strokes, stroke]); return stroke; },
    setPoses(next: string[]) { poses = next; },
    async event(type: string) { for (const fn of appEvents) fn({ type, chatId: "s" }); await settle(); },
    async send() {
      const accepted: (() => void)[] = [];
      await interceptor.intercept({ type: "text", content: { text: "controlled", images: [] } } as never,
        { sessionId: "s", signal: owner.signal, messages: [], onAccepted(fn: () => void) { accepted.push(fn); } } as never);
      for (const fn of accepted) fn();
    },
  };
}
it("teaching: only the first stroke, and Undo back to empty, refresh the host; later strokes, pans and tool switches do not", async () => {
  const f = await refreshFixture("teaching");
  try {
    f.reset(); f.draw(0); assert.equal(f.pairs(), 1, "first stroke on an empty sheet"); assert.equal(f.actions.get("draw")!.name, "Draw (unsent)");
    f.reset(); for (let i = 2; i <= 20; i++) f.draw(i * 10); assert.equal(f.pairs(), 0, "strokes 2-20");
    for (let i = 0; i < 50; i++) f.sheets.setCamera(f.state, { x: i, y: -i });
    for (const tool of ["eraser", "hand", "pen"] as const) f.sheets.setTool(f.state, tool);
    assert.equal(f.pairs(), 0, "pan x50 and tool switches");
    for (let i = 0; i < 19; i++) f.sheets.undo(f.state); assert.equal(f.pairs(), 0);
    f.sheets.undo(f.state); assert.equal(f.pairs(), 1, "undo back to empty"); assert.equal(f.actions.get("draw")!.name, "Draw");
  } finally { f.off(); }
});
it("practice: sending, the next stroke, and Undo back to the sent drawing each refresh the host once", async () => {
  const f = await refreshFixture("practice");
  try {
    f.draw(0); f.reset();
    await f.send(); assert.equal(f.sheets.pending(f.state), false); assert.equal(f.pairs(), 1, "send accepted");
    f.reset(); f.draw(40); assert.equal(f.sheets.pending(f.state), true); assert.equal(f.pairs(), 1, "next stroke");
    f.reset(); f.sheets.undo(f.state); assert.equal(f.sheets.pending(f.state), false); assert.equal(f.pairs(), 1, "undo back to the sent drawing");
  } finally { f.off(); }
});
it("practice: saving a live problem's message keeps the board and its drawing; a new problem still resets it", async () => {
  const history = (messageId: string, id: string) => [{ role: "assistant", id: messageId, content: [{ type: "toolCall", id, name: "problem" }] },
    { role: "toolResult", toolCallId: id, toolName: "problem" }];
  const saved = history("msg_saved", "p1");
  const f = await refreshFixture("practice", history("c_live", "p1"));
  try {
    f.draw(0);
    f.setPoses(acceptedPoseKeys(saved)); await f.event("turn-settled");
    assert.equal(f.state.draft?.strokes.length, 1, "the same problem under its saved message id");
    const target = { type: "thinking", sessionId: "s", problem: { occurrence: { messageId: "msg_saved", contentIndex: 0, toolCallId: "p1", toolName: "problem" } } };
    assert.equal(f.interception().hasPendingInput!(target as never), true);
    const result = await f.interception().intercept({ type: "thinking", content: { text: "four", images: [] } } as never,
      { ...target, messages: saved, signal: new AbortController().signal, onAccepted() {} } as never);
    assert.equal((result as unknown as { content: { images: unknown[] } }).content.images.length, 1);
    f.setPoses(acceptedPoseKeys([...saved, ...history("msg_next", "p2")])); await f.event("turn-settled");
    assert.equal(f.state.draft, undefined, "an accepted new problem resets the board");
  } finally { f.off(); }
});
it("practice: a silently backfilled pose reaches the host with the next stroke", async () => {
  const f = await refreshFixture("practice");
  try {
    f.setPoses(["pose2"]); await f.event("turn-settled"); assert.equal(f.state.draft, undefined, "an accepted new problem resets the sheet");
    f.create(); f.draw(0);
    f.reset(); f.draw(20); assert.equal(f.pairs(), 0);
    f.setPoses(["pose1", "pose2"]); await f.event("turn-settled"); assert.equal(f.state.seenPoses.size, 2); assert.equal(f.pairs(), 0, "backfill alone publishes nothing");
    f.draw(40); assert.equal(f.pairs(), 1, "the next stroke carries the new pose to the host");
  } finally { f.off(); }
});

/** The real pose read, over a saved session of a practice-shaped plugin kind. */
function pluginKindPoses(saved: () => unknown[]) {
  let handler!: (input: unknown) => unknown;
  activateBackend({ dataDirectory: path.join(os.tmpdir(), "drawing-pad-never-written"), signal: new AbortController().signal,
    events: { emit() {} }, learning: { getSession: () => ({ kind: "fixture:drill", messages: saved() }) },
    handle(name: string, value: typeof handler) { if (name === "get-session-poses") handler = value; return () => {}; },
  } as unknown as Parameters<typeof activateBackend>[0]);
  return () => handler({ sessionId: "s" });
}
function pluginProblem(protocolVersion: 1 | 2, id: string, rejected = false) {
  const occurrence = { messageId: `m-${id}`, contentIndex: 0, toolCallId: id, toolName: "code_problem" };
  const snapshot = { protocolVersion, problemId: id, pluginId: "fixture", typeId: "code" };
  const marker = protocolVersion === 1 ? { details: { pluginProblem: snapshot } } : { details: {}, lhPracticePose: { occurrence, snapshot } };
  return { occurrence, messages: [
    { role: "assistant", id: occurrence.messageId, content: [{ type: "toolCall", id, name: "code_problem" }], ...(protocolVersion === 2 ? { lhPracticePoseAttempts: [0] } : {}) },
    { role: "toolResult", toolCallId: id, toolName: "code_problem", ...(rejected ? { isError: true, details: {} } : marker) },
  ] };
}
for (const [label, version] of [["additive", 1], ["selected", 2]] as const) {
  it(`practice-shaped plugin kind: a second ${label} problem resets the open pad and its new ink is sent`, async () => {
    const first = pluginProblem(version, "p1"), second = pluginProblem(version, "p2");
    let saved: unknown[] = first.messages;
    const f = await refreshFixture("practice", saved, pluginKindPoses(() => saved));
    try {
      f.draw(0);
      saved = [...saved, ...second.messages]; await f.event("record-changed");
      assert.equal(Boolean(f.state.draft), false, "the accepted second problem resets the open pad");
      f.create(); f.draw(40);
      const target = { type: "thinking", sessionId: "s", problem: { occurrence: second.occurrence } };
      assert.equal(f.interception().hasPendingInput!(target as never), true, "ink alone enables Send");
      const result = await f.interception().intercept({ type: "thinking", content: { text: "", images: [] } } as never,
        { ...target, messages: saved, signal: new AbortController().signal, onAccepted() {} } as never);
      assert.equal((result as unknown as { content: { images: unknown[] } }).content.images.length, 1);
      assert.equal(f.state.draft?.strokes.length, 1, "sending keeps the new problem's ink");
    } finally { f.off(); }
  });
}
it("practice-shaped plugin kind: a rejected selected attempt does not reset the open pad", async () => {
  const first = pluginProblem(2, "p1");
  let saved: unknown[] = first.messages;
  const f = await refreshFixture("practice", saved, pluginKindPoses(() => saved));
  try {
    f.draw(0);
    saved = [...saved, ...pluginProblem(2, "rejected", true).messages]; await f.event("record-changed");
    assert.equal(f.state.draft?.strokes.length, 1);
  } finally { f.off(); }
});
