import assert from "node:assert/strict";
import { it } from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { PluginAction, PluginFrontendContext, PluginNotification, PluginSettingsSchema } from "learnharness-plugin-api";
import type { Capture, Draft, SessionSheet, Sheets } from "../src/state.ts";

const project = fileURLToPath(new URL("../", import.meta.url));
// Original frontend/state/pose/submission code; only browser mounting, palette
// reads, raster I/O and export I/O are controlled. No production test hooks.
const bundle = await build({ stdin: { contents: `export {activate} from ${JSON.stringify(path.join(project, "src/main.ts"))};`,
  resolveDir: project, loader: "ts" }, bundle: true, write: false, platform: "node", format: "esm",
  plugins: [{ name: "controlled-theme-io", setup(builder) {
    builder.onLoad({ filter: /\/src\/theme\.ts$/ }, () => ({ loader: "js", contents: `
      export const appPalette=()=>globalThis.__drawingThemeRace.palette;
      export const recolorReference=async(draft,ctx,signal)=>draft.reference?globalThis.__drawingThemeRace.render(draft,signal)
        :{background:'',backgroundColor:'#paper'};` }));
    builder.onLoad({ filter: /\/src\/capture\.ts$/ }, () => ({ loader: "js", contents: `
      export const exportSheet=async(captured,signal)=>{signal.throwIfAborted();const probe=globalThis.__drawingThemeRace;
        probe.exports.push(captured);if(probe.exportWait)await probe.exportWait;
        return {type:'image',mimeType:'image/png',data:'controlled-png'};};` }));
    builder.onLoad({ filter: /\/src\/sheet\.ts$/ }, () => ({ loader: "js", contents: `
      export const mountSheet=(_container,_ctx,sheets,state,input)=>{const probe=globalThis.__drawingThemeRace;Object.assign(probe,{sheets,state});
        probe.mounts.push({input,draft:state.draft});
        return {flush(){},dispose(){},canUseEditingShortcuts(){return false},canUndo(){return false},undo(){},togglePenEraser(){},selectHand(){}};};` }));
  } }] });
const { activate } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0]!.text).toString("base64")}`) as {
  activate: typeof import("../src/main.ts").activate;
};
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
type Raster = Pick<Draft, "background" | "backgroundColor">;
type Render = ReturnType<typeof deferred<Raster>> & { draft: Draft; signal: AbortSignal };
async function fixture(kind: "teaching" | "practice" = "practice") {
  const observers = new Set<() => void>(), actions = new Map<string, PluginAction>();
  const notifications = new Set<(event: PluginNotification) => void>();
  const appEvents = new Set<(event: unknown) => void>();
  const resyncs = new Set<() => void>();
  let schema!: PluginSettingsSchema;
  const owner = new AbortController(), errors: unknown[][] = [];
  const probe = { palette: { key: "dark", mode: "dark" }, renders: [] as Render[], exports: [] as Capture[],
    mounts: [] as { input: unknown; draft: Draft | undefined }[],
    sheets: undefined as Sheets | undefined, state: undefined as SessionSheet | undefined, exportWait: undefined as Promise<void> | undefined,
    render(draft: Draft, signal: AbortSignal) {
      const pending = { ...deferred<Raster>(), draft, signal }; this.renders.push(pending);
      const abort = () => pending.reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      return pending.promise.finally(() => signal.removeEventListener("abort", abort));
    },
  };
  const originals = ["document", "MutationObserver", "__drawingThemeRace"].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  Object.defineProperties(globalThis, {
    document: { configurable: true, value: { documentElement: {} } },
    MutationObserver: { configurable: true, value: class {
      constructor(private callback: () => void) {} observe() { observers.add(this.callback); } disconnect() { observers.delete(this.callback); }
    } },
    __drawingThemeRace: { configurable: true, value: probe },
  });
  const previousError = console.error; console.error = (...values: unknown[]) => { errors.push(values); };
  let interceptor!: Parameters<PluginFrontendContext["registerSubmissionInterceptor"]>[0];
  let poseRead = () => Promise.resolve({ sessionId: "s", poses: [] as string[] });
  const ctx = {
    manifest: { id: "drawing-pad" }, signal: owner.signal, cleanup() {}, refreshActions() {}, refreshSubmissions() {},
    app: { pathname: () => "/controlled-session" }, onNotification(fn: (event: PluginNotification) => void) { notifications.add(fn); return () => notifications.delete(fn); },
    onAppEvent(fn: (event: unknown) => void) { appEvents.add(fn); return () => appEvents.delete(fn); },
    onResync(fn: () => void) { resyncs.add(fn); return () => resyncs.delete(fn); }, registerSettings(value: PluginSettingsSchema) {
      schema = value; return { update(value: PluginSettingsSchema) { schema = value; }, dispose() {} };
    },
    registerAction(value: PluginAction) { actions.set(value.id, value); return () => actions.delete(value.id); }, placeAction() { return () => {}; },
    registerSubmissionInterceptor(value: typeof interceptor) { interceptor = value; return () => {}; },
    ui: { openSurface(_target: unknown, props: { content: (container: HTMLElement, signal: AbortSignal) => unknown }) {
      props.content({} as HTMLElement, owner.signal); return { update() {}, dispose() {} };
    } },
    async call(name: string) {
      if (name === "get-settings") return { revision: 0, darkInkColor: "#ffffff", lightInkColor: "#000000", imageScale: 50, showQuestion: true };
      if (name === "get-session-poses") return poseRead();
      throw new Error(name);
    },
  } as unknown as PluginFrontendContext;
  const off = await activate(ctx);
  await actions.get("draw")!.run({ surface: "session", surfaceTarget: {} as never, sessionId: "s", kind,
    view: { messages: [], input: { type: "text" } } } as never);
  const sheets = probe.sheets!, state = probe.state!;
  const create = (palette = "dark", backgroundColor = "#141414", question = "ORIGINAL") => {
    sheets.create(state, { background: "reference-" + palette, backgroundColor, width: 600, height: 100, pixelRatio: 1, palette,
      reference: { label: "Question", question, options: [], multiple: false } });
    sheets.update(state, [{ tool: "pen", points: [{ x: 20, y: 20, pressure: .5 }, { x: 100, y: 100, pressure: .5 }] }]);
  };
  create();
  return { probe, sheets, state, create, errors, schema: () => schema,
    notify(value: unknown) { for (const fn of notifications) fn({ pluginId: "drawing-pad", topic: "settings-changed", data: value }); },
    emitAppEvent(event: unknown) { for (const fn of appEvents) fn(event); },
    emitResync() { for (const fn of resyncs) fn(); },
    setPoseRead(read: typeof poseRead) { poseRead = read; },
    async theme(key: string, mode: string) { probe.palette = { key, mode }; for (const fn of observers) fn(); await settle(); },
    async toggle(input: unknown = { type: "text" }) { await actions.get("draw")!.run({ surface: "session", surfaceTarget: {} as never, sessionId: "s", kind,
      view: { messages: [], input } } as never); },
    async submit(accept = false, signal = owner.signal) {
      const accepted: (() => void)[] = [];
      const result = await interceptor.intercept({ type: "text", content: { text: "controlled", images: [] } }, {
        sessionId: "s", signal, messages: [], onAccepted(fn: () => void) { accepted.push(fn); },
      } as never);
      if (accept) for (const fn of accepted) fn();
      return result;
    },
    async dispose() {
      off(); await settle(); assert.equal(observers.size, 0); console.error = previousError;
      for (const [name, descriptor] of originals) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name); }
    },
  };
}
it("the first open after a closed teaching drawing is accepted discards its empty raster before mounting the new input", async () => {
  const f = await fixture("teaching");
  try {
    const original = f.state.draft!;
    await f.toggle(); // Close with unfinished ink; closing must retain it.
    assert.equal(f.state.draft, original);
    await f.submit(true);
    assert.equal(f.state.draft!.id, original.id); assert.equal(f.state.draft!.strokes.length, 0);
    const next = { type: "answer", question: { id: "Q2", question: "NEXT QUESTION", occurrence: { messageId: "m-Q2", contentIndex: 0, toolCallId: "Q2", toolName: "quiz" } } };
    await f.toggle(next);
    assert.equal(f.probe.mounts.at(-1)!.draft, undefined, "the first mount must prepare Q2, not reuse Q1's accepted empty raster");
    assert.equal(f.probe.mounts.at(-1)!.input, next);
    assert.equal(original.strokes.length, 1, "already captured attempts remain immutable");
  } finally { await f.dispose(); }
});
it("a genuine reopen preserves unfinished original work and newer edits protected from an older acceptance", async () => {
  const f = await fixture("teaching");
  try {
    const captured = f.sheets.capture(f.state)!;
    f.sheets.update(f.state, [...captured.draft.strokes, ...captured.draft.strokes]);
    f.sheets.setCamera(f.state, { x: 17, y: -23 });
    const newer = f.state.draft!;
    await f.toggle(); f.sheets.accepted(captured);
    const latest = f.state.draft!;
    await f.toggle({ type: "text" });
    assert.equal(f.probe.mounts.at(-1)!.draft, latest); assert.equal(f.state.draft, latest);
    assert.equal(latest.reference, undefined, "the sent question is gone"); assert.equal(latest.background, "");
    assert.deepEqual([latest.width, latest.height], [newer.width, newer.height], "its placement keeps the newer ink still");
    assert.equal(latest.strokes, newer.strokes); assert.equal(latest.strokes.length, 2); assert.deepEqual(f.state.pan, { x: 17, y: -23 });
    assert.equal(f.sheets.pending(f.state), true);
  } finally { await f.dispose(); }
});
it("DP-IR-1: a mode change during practice pose synchronization waits for the current raster at capture, then freezes that attempt", async () => {
  const f = await fixture(), pose = deferred<{ sessionId: string; poses: string[] }>(), exporting = deferred<void>();
  try {
    f.setPoseRead(() => pose.promise); f.probe.exportWait = exporting.promise;
    const sending = f.submit(); await settle(); assert.equal(f.probe.exports.length, 0);
    await f.theme("light", "light"); assert.equal(f.probe.renders.length, 1);
    pose.resolve({ sessionId: "s", poses: [] }); await settle();
    assert.equal(f.probe.exports.length, 0, "export must not capture the old dark palette while the light raster is pending");
    f.probe.renders[0]!.resolve({ background: "light-original", backgroundColor: "#ffffff" }); await settle();
    const captured = f.probe.exports[0]!; assert.ok(captured);
    assert.equal(captured.draft.palette, "light"); assert.equal(captured.draft.background, "light-original"); assert.equal(captured.color, "#000000");
    await f.theme("new-dark", "dark"); f.probe.renders[1]!.resolve({ background: "new-dark-original", backgroundColor: "#202020" }); await settle();
    assert.equal(captured.draft.background, "light-original"); assert.equal(captured.color, "#000000", "later palette edits cannot mutate the attempt snapshot");
    exporting.resolve(); await sending;
  } finally { pose.resolve({ sessionId: "s", poses: [] }); exporting.resolve(); await f.dispose(); }
});
it("DP-IR-2: a fresh new-problem sheet pairs its current background and ink despite an obsolete repaint pending and failing", async () => {
  const f = await fixture();
  try {
    await f.theme("light", "light"); assert.equal(f.probe.renders.length, 1); const oldId = f.state.draft!.id;
    f.sheets.observePoses(f.state, ["new-problem"]); f.create("light", "#ffffff", "NEW PROBLEM");
    f.sheets.setCamera(f.state, { x: 17, y: -23 });
    const fresh = f.sheets.capture(f.state)!; assert.notEqual(fresh.draft.id, oldId);
    assert.equal(fresh.draft.backgroundColor, "#ffffff"); assert.equal(fresh.color, "#000000", "new light paper must never be published with old dark-mode white ink");
    f.probe.renders[0]!.reject(new Error("Obsolete old-reference render failed")); await settle();
    f.sheets.setCamera(f.state, { x: 18, y: -24 }); await settle();
    const retained = f.sheets.capture(f.state)!;
    assert.equal(retained.draft.id, fresh.draft.id); assert.equal(retained.draft.background, "reference-light"); assert.equal(retained.color, "#000000");
    assert.equal(retained.draft.reference!.question, "NEW PROBLEM"); assert.equal(retained.draft.strokes.length, 1);
    assert.deepEqual(f.state.pan, { x: 18, y: -24 });
    assert.deepEqual([retained.draft.width, retained.draft.height, retained.draft.pixelRatio], [600, 100, 1]);
  } finally { await f.dispose(); }
});
it("DP-IR-3: accepted active-mode ink immediately recolors a current draft despite obsolete rendering and its failure", async () => {
  const f = await fixture();
  try {
    await f.theme("light", "light"); assert.equal(f.probe.renders.length, 1);
    f.sheets.observePoses(f.state, ["new-problem"]); f.create("light", "#ffffff", "NEW PROBLEM");
    f.sheets.setCamera(f.state, { x: 17, y: -23 });
    const before = f.sheets.capture(f.state)!;
    assert.equal(before.color, "#000000");
    f.notify({ revision: 1, darkInkColor: "#ffffff", lightInkColor: "#7654ab", imageScale: 50 });
    assert.equal(f.schema().rows[1]!.value, "#7654ab");
    const accepted = f.sheets.capture(f.state)!;
    assert.equal(accepted.color, "#7654ab", "accepted current-mode ink cannot wait on an obsolete reference render");
    assert.equal(accepted.draft.color, "#7654ab"); assert.equal(accepted.draft.revision, before.draft.revision + 1);
    assert.equal(before.color, "#000000"); assert.equal(before.draft.color, "#000000", "existing attempts remain immutable");
    f.probe.renders[0]!.reject(new Error("Obsolete old-reference render failed")); await settle();
    f.sheets.setCamera(f.state, { x: 18, y: -24 }); await settle();
    const retained = f.sheets.capture(f.state)!;
    assert.equal(retained.color, "#7654ab"); assert.equal(retained.draft.backgroundColor, "#ffffff");
    assert.equal(retained.draft.id, before.draft.id); assert.equal(retained.draft.reference!.question, "NEW PROBLEM");
    assert.equal(retained.draft.strokes.length, 1); assert.deepEqual(f.state.pan, { x: 18, y: -24 });
    f.sheets.accepted(before); assert.equal(f.sheets.pending(f.state), true, "accepting older black ink cannot mark newly recolored work sent");
    const revision = retained.draft.revision;
    f.notify({ revision: 2, darkInkColor: "#123456", lightInkColor: "#7654ab", imageScale: 50 }); await settle();
    assert.equal(f.sheets.capture(f.state)!.color, "#7654ab"); assert.equal(f.state.draft!.revision, revision, "inactive-mode preferences do not edit the current draft");
  } finally { await f.dispose(); }
});
it("a failed repaint of the question drops only its picture and never holds up sending ink", async () => {
  const f = await fixture();
  try {
    await f.theme("light", "light"); assert.equal(f.probe.renders.length, 1);
    const sending = f.submit(); await settle(); assert.equal(f.probe.exports.length, 0);
    f.probe.renders[0]!.reject(new Error("The question cannot be rendered"));
    await sending;
    const captured = f.probe.exports[0]!;
    assert.equal(captured.draft.background, ""); assert.equal(captured.draft.backgroundColor, "#paper");
    assert.equal(captured.color, "#000000"); assert.equal(captured.draft.strokes.length, 1);
    assert.equal(f.state.draft!.reference!.question, "ORIGINAL", "it can still be rendered later");
  } finally { await f.dispose(); }
});
it("a hidden question is not repainted at all on a theme change", async () => {
  const f = await fixture();
  try {
    f.sheets.setShowQuestion(false);
    await f.theme("light", "light"); await f.submit();
    assert.equal(f.probe.renders.length, 0); assert.equal(f.probe.exports[0]!.color, "#000000");
    assert.equal(f.state.draft!.background, ""); assert.equal(f.state.draft!.reference!.question, "ORIGINAL");
  } finally { await f.dispose(); }
});
it("DP-1: concurrent SSE record-changed during intercept cannot bypass the pre-submission pose barrier", async () => {
  const f = await fixture("practice");
  const reads: ReturnType<typeof deferred<{ sessionId: string; poses: string[] }>>[] = [];
  try {
    f.sheets.observePoses(f.state, ["pose1"], true);
    assert.ok(f.state.draft, "drawing for Problem 1 is present before submit");
    f.setPoseRead(() => { const d = deferred<{ sessionId: string; poses: string[] }>(); reads.push(d); return d.promise; });

    let settled = false;
    const sending = f.submit().then(res => { settled = true; return res; });
    await settle();
    assert.equal(reads.length, 1, "intercept started authoritative get-session-poses #1");

    // Concurrent SSE record-changed fires and starts get-session-poses #2, bumping readTicket.
    f.emitAppEvent({ type: "record-changed", chatId: "s" });
    await settle();
    assert.equal(reads.length, 2, "SSE started concurrent get-session-poses #2");

    // Superseded read #1 resolves first — intercept MUST wait for read #2 instead of attaching Problem 1's drawing!
    reads[0]!.resolve({ sessionId: "s", poses: ["pose1", "pose2"] });
    await settle();
    assert.equal(settled, false, "intercept must wait until the superseding pose read validates and applies");
    assert.equal(f.probe.exports.length, 0, "stale Problem 1 drawing must not be exported while pose read #2 is pending");

    // Superseding read #2 resolves with pose2 -> sheet resets and submission attaches no stale image.
    reads[1]!.resolve({ sessionId: "s", poses: ["pose1", "pose2"] });
    const result = await sending;
    assert.equal(result, undefined, "resetting for pose2 prevents attaching Problem 1's stale drawing");
    assert.equal(f.state.draft, undefined);
    assert.equal(f.probe.exports.length, 0);
  } finally {
    for (const d of reads) d.resolve({ sessionId: "s", poses: [] });
    await f.dispose();
  }
});
it("DP-1: superseding onResync failure or slow superseded read still enforces the authoritative pose barrier", async () => {
  const f = await fixture("practice");
  const reads: ReturnType<typeof deferred<{ sessionId: string; poses: string[] }>>[] = [];
  try {
    f.sheets.observePoses(f.state, ["pose1"], true);
    f.setPoseRead(() => { const d = deferred<{ sessionId: string; poses: string[] }>(); reads.push(d); return d.promise; });

    // Case A: intercept starts #1, onResync starts #2, #2 resolves fast with pose2 while #1 is still hanging.
    const sendingA = f.submit();
    await settle();
    f.emitResync();
    await settle();
    assert.equal(reads.length, 2);
    reads[1]!.resolve({ sessionId: "s", poses: ["pose1", "pose2"] });
    assert.equal(await sendingA, undefined, "intercept completes once newer pose read applies without hanging on superseded #1");
    assert.equal(f.state.draft, undefined);
    reads[0]!.resolve({ sessionId: "s", poses: ["pose1"] });
    await settle();

    // Case B: recreate draft for pose2; intercept starts #3, SSE starts #4, #4 fails -> intercept must reject safely (not bypass!).
    f.create();
    const sendingB = f.submit();
    await settle();
    f.emitAppEvent({ type: "turn-settled", chatId: "s" });
    await settle();
    assert.equal(reads.length, 4);
    reads[3]!.reject(new Error("Temporary pose backend error"));
    await assert.rejects(sendingB, /Temporary pose backend error/);
    assert.ok(f.state.draft, "drawing is retained when authoritative pose check fails");
    assert.equal(f.probe.exports.length, 0);
    reads[2]!.resolve({ sessionId: "s", poses: ["pose1", "pose2"] });
  } finally {
    for (const d of reads) d.resolve({ sessionId: "s", poses: [] });
    await f.dispose();
  }
});
it("DP-4: refreshPalette re-loops to repaint a draft created under the old theme during an active paletteTask", async () => {
  const f = await fixture("practice");
  try {
    // Variant A: second session already exists before "s" in insertion order? Here we test both:
    // (1) a second session created during active recolorReference, and
    // (2) session "s" itself receiving a new draft with the old palette while renders[0] is in flight.
    const other = f.sheets.session("other", "practice");
    await f.theme("light", "light");
    assert.equal(f.probe.renders.length, 1, "initial repaint started for s's dark draft");

    // While renders[0] is awaiting, a draft under the old "dark" palette is created on both sessions:
    // - `other` was not in `backgrounds`
    // - `s` gets a new draft id whose id no longer matches `backgrounds.get(s).id`
    f.sheets.create(other, { background: "reference-dark", backgroundColor: "#141414", width: 600, height: 100, pixelRatio: 1, palette: "dark",
      reference: { label: "Question", question: "OTHER", options: [], multiple: false } });
    f.create("dark", "#141414", "REPLACED-DARK");

    // Resolve the first pass's render (for the superseded draft id on "s").
    f.probe.renders[0]!.resolve({ background: "light-old-draft", backgroundColor: "#ffffff" });
    await settle();

    // refreshPalette MUST NOT exit while any session draft still has palette !== "light"!
    assert.equal(f.probe.renders.length, 2, "refreshPalette loops to repaint the first remaining stale draft");
    f.probe.renders[1]!.resolve({ background: "light-pass-2a", backgroundColor: "#ffffff" });
    await settle();

    assert.equal(f.probe.renders.length, 3, "refreshPalette repaints the second remaining stale draft too");
    f.probe.renders[2]!.resolve({ background: "light-pass-2b", backgroundColor: "#ffffff" });
    await settle();

    assert.equal(f.state.draft!.palette, "light");
    assert.equal(f.state.draft!.color, "#000000");
    assert.equal(other.draft!.palette, "light");
    assert.equal(other.draft!.color, "#000000");
    assert.equal(f.errors.length, 0);
  } finally { await f.dispose(); }
});
