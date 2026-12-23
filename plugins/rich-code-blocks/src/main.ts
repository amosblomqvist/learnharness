import type { PluginFrontendContext, PluginSettingsSchema, PluginWidgetHandle } from "learnharness-plugin-api";
import { FAMILIES, LABELS, LANGUAGES, parseSettings, type Family, type Settings } from "./contract.ts";
import { RenderService } from "./render.ts";

export async function activate(ctx: PluginFrontendContext): Promise<() => void> {
  const rendering = new RenderService();
  let current: Settings | undefined;
  let registration: PluginWidgetHandle<PluginSettingsSchema> | undefined;
  const renderers = new Map<Family, () => void>();
  const subscriptions: (() => void)[] = [];
  let disposed = false;
  let resync: Promise<void> = Promise.resolve();
  let issued = 0, acknowledged = 0, notificationSeq = 0;
  const rows = (settings: Settings): PluginSettingsSchema["rows"] => FAMILIES.map(family => ({
    key: family, type: "toggle" as const, label: LABELS[family], value: settings[family],
    async onChange(enabled: boolean) {
      const ticket = ++issued, notifAtStart = notificationSeq;
      const accepted = await ctx.call("set-family", { family, enabled });
      apply(accepted, "authoritative", { ticket, notifAtStart });
    },
  }));
  function apply(
    value: unknown,
    mode: "notification" | "authoritative",
    meta?: { ticket: number; notifAtStart: number },
  ): void {
    if (disposed || ctx.signal.aborted) return;
    const next = parseSettings(value);
    const familiesChanged = !current || FAMILIES.some(family => current![family] !== next[family]);
    if (mode === "notification") {
      if (current && next.revision <= current.revision) return;
      notificationSeq++;
    } else {
      if (!meta || meta.ticket < acknowledged) return;
      if (meta.notifAtStart !== notificationSeq && current && next.revision <= current.revision) return;
      acknowledged = meta.ticket;
      if (current && next.revision === current.revision && !familiesChanged) return;
    }
    current = next;
    for (const family of FAMILIES) {
      const unregister = renderers.get(family);
      if (next[family] && !unregister) renderers.set(family, ctx.registerCodeBlock({
        language: LANGUAGES[family], mount: (container, block) => rendering.mount(container, block),
      }));
      else if (!next[family] && unregister) { unregister(); renderers.delete(family); }
    }
    if (!next.technicalDiagrams) rendering.stopTex();
    if (familiesChanged) rendering.clearCache();
    if (registration) registration.update({ rows: rows(next) });
    else registration = ctx.registerSettings({ rows: rows(next) });
  }
  function refresh(): Promise<void> {
    // A reconnect needs a fresh read after any older in-flight snapshot, not a
    // join to a read captured before notifications were lost. No standing polling.
    const task = resync.catch(() => {}).then(async () => {
      if (disposed || ctx.signal.aborted) return;
      const ticket = ++issued, notifAtStart = notificationSeq;
      const snapshot = await ctx.call("get-settings");
      apply(snapshot, "authoritative", { ticket, notifAtStart });
    });
    resync = task;
    return task;
  }
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    subscriptions.splice(0).forEach(unsubscribe => unsubscribe());
    renderers.forEach(unregister => unregister()); renderers.clear();
    registration?.dispose(); rendering.dispose();
  };
  ctx.cleanup(dispose);
  subscriptions.push(ctx.onNotification(event => {
    if (event.topic === "settings-changed") apply(event.data, "notification");
  }));
  subscriptions.push(ctx.onResync(() => {
    void refresh().catch(error => { if (!disposed) console.error("Rich code blocks settings resync failed; retaining the last accepted settings.", error); });
  }));
  try { await refresh(); }
  catch (error) { dispose(); throw error; }
  return dispose;
}
