import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { DEFAULT_SETTINGS, parseColorChange, parseImageScaleChange, parseSettings, parseShowQuestionChange, storedSettings,
  type Settings } from "./settings.ts";
import { acceptedPoseKeys } from "./poses.ts";
import { TABLET_HTML, TABLET_MANIFEST } from "./tablet-html.ts";
import { parseTabletChange } from "./tablet-protocol.ts";
import { TabletServer } from "./tablet-server.ts";

/** Replaced at build time by the bundled tablet page; absent when running from source in tests. */
declare const __TABLET_JS__: string | undefined;

/** The backend stores preferences only. Editable drawings never leave window memory. */
export function activate(ctx: PluginBackendContext): () => void {
  const file = path.join(ctx.dataDirectory, "settings.json");
  let settings: Settings;
  try { settings = parseSettings(JSON.parse(fs.readFileSync(file, "utf8"))); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    settings = { ...DEFAULT_SETTINGS };
  }
  let disposed = false;
  const assertActive = () => {
    if (disposed || ctx.signal.aborted) throw new Error("Drawing Pad is disabled.");
  };
  const get = ctx.handle("get-settings", () => { assertActive(); return { ...settings }; });
  const poses = ctx.handle("get-session-poses", input => {
    assertActive();
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 1 ||
      !("sessionId" in input) || typeof input.sessionId !== "string" || !/^[A-Za-z0-9_-]+$/.test(input.sessionId))
      throw new Error("Expected a valid sessionId.");
    const record = ctx.learning.getSession(input.sessionId);
    return { sessionId: input.sessionId, poses: record ? acceptedPoseKeys(record.messages) : [] };
  });
  const persist = (change: Partial<Omit<Settings, "revision">>) => {
    assertActive();
    const next = { ...settings, ...change, revision: settings.revision + 1 };
    if (next.darkInkColor === settings.darkInkColor && next.lightInkColor === settings.lightInkColor &&
      next.imageScale === settings.imageScale && next.showQuestion === settings.showQuestion) return { ...settings };
    if (settings.revision === Number.MAX_SAFE_INTEGER) throw new Error("Settings revision limit reached.");
    fs.mkdirSync(ctx.dataDirectory, { recursive: true });
    const temporary = path.join(ctx.dataDirectory, `.settings-${randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temporary, JSON.stringify(storedSettings(next)) + "\n", { flag: "wx", mode: 0o600 });
      fs.renameSync(temporary, file);
    } finally { fs.rmSync(temporary, { force: true }); }
    settings = next;
    ctx.events.emit("settings-changed", { ...settings });
    return { ...settings };
  };
  // The tablet companion is off until enabled; nothing listens on the network before that.
  const tablet = new TabletServer({ dataDirectory: ctx.dataDirectory, emit: (topic, data) => { if (!disposed && !ctx.signal.aborted) ctx.events.emit(topic, data); },
    assets: { html: TABLET_HTML, manifest: TABLET_MANIFEST, js: typeof __TABLET_JS__ === "string" ? __TABLET_JS__ : "" } });
  const tabletReady = tablet.start();
  const tabletHandlers = [
    ctx.handle("tablet-status", async () => { assertActive(); await tabletReady; return tablet.status(); }),
    ctx.handle("tablet-set", async input => { assertActive(); await tabletReady; return tablet.configure(parseTabletChange(input)); }),
    ctx.handle("tablet-pair", async () => { assertActive(); await tabletReady; return tablet.pair(); }),
    ctx.handle("tablet-revoke", input => {
      assertActive();
      if (!input || typeof input !== "object" || Array.isArray(input) || typeof (input as { id?: unknown }).id !== "string") throw new Error("Expected a device id.");
      return tablet.revoke((input as { id: string }).id);
    }),
    ctx.handle("tablet-publish", input => { assertActive(); return tablet.publish(input); }),
  ];
  const set = ctx.handle("set-ink-color", input => { assertActive(); return persist(parseColorChange(input)); });
  const scale = ctx.handle("set-image-scale", input => { assertActive(); return persist({ imageScale: parseImageScaleChange(input) }); });
  const question = ctx.handle("set-show-question", input => { assertActive(); return persist({ showQuestion: parseShowQuestionChange(input) }); });
  return () => {
    if (disposed) return;
    disposed = true;
    get(); set(); scale(); question(); poses();
    for (const off of tabletHandlers) off();
    tablet.dispose();
  };
}
