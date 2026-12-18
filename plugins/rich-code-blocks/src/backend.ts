import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { DEFAULT_SETTINGS, FAMILIES, INSTRUCTIONS, parseChange, parseSettings, type Settings } from "./contract.ts";

export function activate(ctx: PluginBackendContext): () => void {
  const file = path.join(ctx.dataDirectory, "settings.json");
  let settings: Settings = { ...DEFAULT_SETTINGS };
  let lastRaw: string | null = null;
  const instructionDisposers: (() => void)[] = [];
  const updateInstructions = () => {
    instructionDisposers.splice(0).forEach(dispose => dispose());
    for (const family of FAMILIES) if (settings[family]) {
      instructionDisposers.push(ctx.registerInstructions({ agents: ["prober", "teacher", "practice"], text: INSTRUCTIONS[family] }));
    }
  };
  const adoptDiskSettings = (next: Settings, raw: string | null, mode: "initial" | "sync") => {
    const familiesChanged = mode === "sync" && FAMILIES.some(family => next[family] !== settings[family]);
    settings = next;
    lastRaw = raw;
    if (familiesChanged) updateInstructions();
  };
  const readFromDisk = (mode: "initial" | "sync") => {
    let raw: string;
    try { raw = fs.readFileSync(file, "utf8"); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        if (mode === "initial" || lastRaw !== null) adoptDiskSettings({ ...DEFAULT_SETTINGS }, null, mode);
        return;
      }
      if (mode === "sync" && (code === "EISDIR" || code === "ENOTDIR")) return;
      throw error;
    }
    if (mode === "sync" && raw === lastRaw) return;
    adoptDiskSettings(parseSettings(JSON.parse(raw)), raw, mode);
  };
  readFromDisk("initial");
  const assertActive = () => { if (ctx.signal.aborted) throw new Error("Rich code blocks is disabled."); };
  updateInstructions();
  const unregisterGet = ctx.handle("get-settings", () => { assertActive(); readFromDisk("sync"); return { ...settings }; });
  const nextRevision = () => {
    if (settings.revision === Number.MAX_SAFE_INTEGER) throw new Error("Settings revision limit reached.");
    return settings.revision + 1;
  };
  const commit = (next: Settings, instructionsChanged = false) => {
    const serialized = JSON.stringify(next) + "\n";
    fs.mkdirSync(ctx.dataDirectory, { recursive: true });
    const temporary = path.join(ctx.dataDirectory, `.settings-${randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temporary, serialized, { flag: "wx", mode: 0o600 });
      fs.renameSync(temporary, file);
    } finally { fs.rmSync(temporary, { force: true }); }
    settings = next;
    lastRaw = serialized;
    if (instructionsChanged) updateInstructions();
    ctx.events.emit("settings-changed", { ...settings });
    return { ...settings };
  };
  const unregisterSave = ctx.handle("set-family", input => {
    assertActive();
    const { family, enabled } = parseChange(input);
    readFromDisk("sync");
    if (settings[family] === enabled) return { ...settings };
    return commit({ ...settings, revision: nextRevision(), [family]: enabled }, true);
  });
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    unregisterGet(); unregisterSave();
    instructionDisposers.splice(0).forEach(dispose => dispose());
  };
}
