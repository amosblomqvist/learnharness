import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { enDefault } from "./i18n-defaults.ts";
import { DEFAULT_SETTINGS, parseColorChange, parseImageScaleChange, parseSettings, parseShowQuestionChange, storedSettings, type Settings } from "./settings.ts";
import { acceptedPoseKeys } from "./poses.ts";

/** The backend stores preferences only. Editable drawings never leave window memory. */
export function activate(ctx: PluginBackendContext): () => void {
  // i18n seam: scope host-provided translations under this plugin's namespace prefix.
  const hostT = typeof ctx?.t === 'function' ? ctx.t : undefined;
  const tr = hostT ? (key: string, values?: Record<string, unknown>) => hostT('pluginDrawingPad.' + key, values) : enDefault;
  const file = path.join(ctx.dataDirectory, "settings.json");
  let settings: Settings;
  try { settings = parseSettings(JSON.parse(fs.readFileSync(file, "utf8")), tr); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    settings = { ...DEFAULT_SETTINGS };
  }
  let disposed = false;
  const assertActive = () => {
    if (disposed || ctx.signal.aborted) throw new Error(tr("errors.disabled"));
  };
  const get = ctx.handle("get-settings", () => { assertActive(); return { ...settings }; });
  const poses = ctx.handle("get-session-poses", input => {
    assertActive();
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 1 ||
      !("sessionId" in input) || typeof input.sessionId !== "string" || !/^[A-Za-z0-9_-]+$/.test(input.sessionId))
      throw new Error(tr("errors.validSessionId"));
    const record = ctx.learning.getSession(input.sessionId);
    return { sessionId: input.sessionId, poses: record ? acceptedPoseKeys(record.messages) : [] };
  });
  const persist = (change: Partial<Omit<Settings, "revision">>) => {
    assertActive();
    const next = { ...settings, ...change, revision: settings.revision + 1 };
    if (next.darkInkColor === settings.darkInkColor && next.lightInkColor === settings.lightInkColor &&
      next.imageScale === settings.imageScale && next.showQuestion === settings.showQuestion) return { ...settings };
    if (settings.revision === Number.MAX_SAFE_INTEGER) throw new Error(tr("errors.revisionLimit"));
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
  const set = ctx.handle("set-ink-color", input => { assertActive(); return persist(parseColorChange(input, tr)); });
  const scale = ctx.handle("set-image-scale", input => { assertActive(); return persist({ imageScale: parseImageScaleChange(input, tr) }); });
  const question = ctx.handle("set-show-question", input => { assertActive(); return persist({ showQuestion: parseShowQuestionChange(input, tr) }); });
  return () => {
    if (disposed) return;
    disposed = true;
    get(); set(); scale(); question(); poses();
  };
}
