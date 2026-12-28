import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { PluginSettingsSchema } from "learnharness-plugin-api";
import { mountReviewSetting } from "../../src/repository/main.ts";
import { flush, newDocument } from "./words-dom.ts";

function page() {
  const document = newDocument();
  (globalThis as { document?: Document }).document = document;
  const container = document.createElement("div");
  const scope = new AbortController();
  const saved: unknown[] = [];
  let retention = 0.9;
  let schema: PluginSettingsSchema | undefined;
  const ctx = {
    call: async (method: string, input?: unknown) => {
      if (method === "get-settings") return { settings: { retention } };
      saved.push([method, input]);
      retention = (input as { retention: number }).retention;
      return {};
    },
    ui: { mountSettingsRows: (_slot: HTMLElement, first: PluginSettingsSchema) => { schema = first; return { update: (next: PluginSettingsSchema) => { schema = next; } }; } },
    onNotification: () => () => {},
  };
  mountReviewSetting(ctx as never, container, scope.signal);
  const row = () => schema!.rows[0] as unknown as { label: string; type: string; value: number; onChange(value: number): void };
  return { saved, row, close: () => scope.abort() };
}

test("the review share is a slider in percent, saved once the drag rests", async t => {
  const p = page();
  await flush();
  assert.deepEqual([p.row().label, p.row().type, p.row().value], ["Share of reviews you aim to remember", "slider", 90]);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  p.row().onChange(86);
  p.row().onChange(85);
  assert.equal(p.row().value, 85);
  assert.deepEqual(p.saved, []);
  t.mock.timers.tick(400);
  assert.deepEqual(p.saved, [["save-repository-settings", { retention: 0.85 }]]);
  mock.timers.reset();
});

test("closing the page inside the wait still saves", async () => {
  const p = page();
  await flush();
  p.row().onChange(80);
  p.close();
  assert.deepEqual(p.saved, [["save-repository-settings", { retention: 0.8 }]]);
});
