import type { PluginSettingsSchema, PluginSettingsRegistration, PluginWidgetHandle } from "learnharness-plugin-api";
import type { TabletStatus } from "../src/tablet-protocol.ts";

export const TABLET_OFF: TabletStatus = { enabled: false, port: 47831, listening: false, addresses: [], devices: [] };
/** Enough of the host's settings page to mount the plugin's settings without a DOM. */
export function settingsHost() {
  const element = (): HTMLElement => ({ ownerDocument: { createElement: element }, append() {} }) as unknown as HTMLElement;
  let schema: PluginSettingsSchema | undefined, disposed = 0;
  return {
    schema: () => schema, disposed: () => disposed,
    registerSettings(mount: PluginSettingsRegistration) {
      if (typeof mount !== "function") throw new Error("Expected a settings mount.");
      const page = new AbortController();
      void mount(element(), page.signal);
      return () => { page.abort(); disposed++; schema = undefined; };
    },
    ui: {
      mountSettingsRows(_container: HTMLElement, value: PluginSettingsSchema): PluginWidgetHandle<PluginSettingsSchema> {
        schema = value; return { update(next) { schema = { ...schema!, ...next }; }, dispose() {} };
      },
      mountButton: () => ({ update() {}, dispose() {} }),
    },
  };
}
