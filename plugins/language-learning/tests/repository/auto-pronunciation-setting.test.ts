import assert from "node:assert/strict";
import { it } from "node:test";
import type { PluginSettingsSchema } from "learnharness-plugin-api";
import { mountSettings } from "../../src/repository/main.ts";
import { flush, newDocument } from "./words-dom.ts";

it("the app's automatic pronunciation switch defaults off, saves and reflects a remote change", async () => {
  const document = newDocument();
  (globalThis as { document?: Document }).document = document;
  const container = document.createElement("div");
  const scope = new AbortController();
  let enabled: boolean | undefined;
  let schema: PluginSettingsSchema | undefined;
  let resync!: () => void;
  const saved: unknown[] = [];
  const ctx = {
    call: async (method: string, input?: unknown) => {
      if (method === "get-status") return { ready: false };
      if (method === "save-repository-settings") {
        saved.push(input);
        enabled = (input as { autoPronunciations: boolean }).autoPronunciations;
      } else assert.equal(method, "get-settings");
      return { settings: { languages: [], autoPronunciations: enabled } };
    },
    ui: { mountSettingsRows: (_slot: HTMLElement, first: PluginSettingsSchema) => {
      schema = first;
      return { update: (next: PluginSettingsSchema) => { schema = next; } };
    } },
    onNotification: () => () => {},
    onResync: (listener: () => void) => { resync = listener; return () => {}; },
  };
  mountSettings(ctx as never, container, scope.signal);
  await flush();
  const row = () => {
    const first = schema?.rows.find(r => r.key === "autoPronunciations");
    assert.ok(first?.type === "toggle");
    return first;
  };
  assert.deepEqual([row().label, row().description, row().value], [
    "Generate pronunciations automatically", "Uses your Cheap model after each lesson is processed.", false,
  ]);
  assert.deepEqual(saved, [], "opening the settings does not write or generate anything");
  await row().onChange(true);
  assert.equal(row().value, true);
  await row().onChange(false);
  assert.equal(row().value, false);
  assert.deepEqual(saved, [{ autoPronunciations: true }, { autoPronunciations: false }]);
  enabled = true;
  resync();
  await flush();
  assert.equal(row().value, true);
  scope.abort();
});
