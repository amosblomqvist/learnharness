import React, { act } from "react";
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { DEFAULT_THEME, resolveSettings, sanitizeUserSettings, type AppearanceSettings } from "../src/core/index.ts";
import { parseAppearanceSettingsBody } from "../src/server/settings-body.ts";
import { AppearanceProvider, useAppearance } from "../components/settings/appearance.tsx";
import { AppearanceSection } from "../components/settings/appearance-section.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";

(globalThis as Record<string, unknown>).React = React;

it("invalid writes are rejected; invalid historical disk values are dropped, never coerced ON", () => {
  for (const value of [null, "true", "false", 0, 1, [], {}]) {
    const parsed = parseAppearanceSettingsBody({ codeLigatures: value });
    assert.equal(parsed.ok, false, JSON.stringify(value));
    if (!parsed.ok) assert.equal(parsed.error, "codeLigatures must be a boolean");
    const record = sanitizeUserSettings({ version: 1, appearance: { codeLigatures: value, proseFontSize: 20 } });
    assert.deepEqual(record?.appearance, { proseFontSize: 20 });
    assert.equal(resolveSettings(record).appearance.codeLigatures, false);
  }
});

it("the Appearance switch preserves siblings, applies immediately through the provider, and toggles back OFF", async () => {
  const dom = parseHTML("<html><body><div id='root'></div></body></html>");
  const globals = globalThis as Record<string, unknown>;
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
    fetch: async (url: string) => {
      assert.equal(url, "/api/themes");
      return Response.json({ themes: [DEFAULT_THEME] });
    },
  })) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.getElementById("root")!);
  const writes: AppearanceSettings[] = [];
  function Panel() {
    const { appearance, onAppearanceChange } = useAppearance();
    return <AppearanceSection appearance={appearance} onSectionChange={next => { writes.push(next); onAppearanceChange(next); return true; }} />;
  }
  const toggle = () => document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Code ligatures"]')!;
  const token = () => document.documentElement.style.getPropertyValue("--lh-code-ligatures");
  try {
    await act(async () => root.render(<InteractionLayersProvider><AppearanceProvider initialAppearance={{ proseFontSize: 20, fontFamily: "Georgia" }} initialTheme={DEFAULT_THEME}><Panel /></AppearanceProvider></InteractionLayersProvider>));
    assert.equal(toggle().getAttribute("aria-checked"), "false");
    assert.equal(token(), "none");
    assert.equal(document.querySelectorAll('[data-testid="row-code-ligatures"]').length, 1);
    const proseFont = document.documentElement.style.getPropertyValue("--font-prose");
    for (const value of [true, false, true]) {
      await act(async () => toggle().click());
      assert.equal(toggle().getAttribute("aria-checked"), String(value));
      assert.equal(token(), value ? "normal" : "none");
      assert.equal(writes.at(-1)?.codeLigatures, value);
      assert.equal(writes.at(-1)?.proseFontSize, 20);
      assert.equal(writes.at(-1)?.fontFamily, "Georgia");
      assert.equal(document.documentElement.style.getPropertyValue("--font-prose"), proseFont);
      assert.equal(document.documentElement.style.getPropertyValue("font-variant-ligatures"), "", "no global prose shaping override");
    }
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globals[key];
    }
  }
});
