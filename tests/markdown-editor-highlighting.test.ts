import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { PluginHighlightCodeResult, PluginUi } from "../src/core/plugin-ui.ts";
import { codeHighlighting, type CodeSource } from "../components/markdown-editor/highlighting.ts";

function deferredHost() {
  const calls: { source: CodeSource; signal: AbortSignal; finish: (result: PluginHighlightCodeResult) => void }[] = [];
  const highlight: PluginUi["highlightCode"] = (source, { signal }) => new Promise(resolve => {
    calls.push({ source, signal, finish: resolve });
  });
  const waitForCall = async (count: number) => {
    for (let i = 0; i < 100 && calls.length < count; i++) await delay(5);
    assert.equal(calls.length, count);
    return calls[count - 1]!;
  };
  return { highlight, calls, waitForCall };
}

const colors = (light: string) => [{ from: 6, to: 7, light, dark: "#ffffff" }];
const original = { text: "const x = '🌘';", language: "ts" };
const edited = { text: "const y = '🌘';", language: "ts" };

test("same-length edits abort outdated work and only paint the exact current snapshot", async () => {
  const host = deferredHost(), mount = new AbortController();
  let paints = 0;
  const highlighting = codeHighlighting(host.highlight, mount.signal, () => { paints++; }, 0);
  try {
    highlighting.update([original], false);
    const stale = await host.waitForCall(1);
    highlighting.update([edited], true);
    const current = await host.waitForCall(2);
    assert.equal(stale.signal.aborted, true);
    assert.deepEqual(current.source, edited);
    current.finish({ status: "highlighted", ranges: colors("#222222") });
    await delay(0);
    assert.deepEqual(highlighting.get(edited), colors("#222222"));
    stale.finish({ status: "highlighted", ranges: colors("#333333") });
    await delay(0);
    assert.deepEqual(highlighting.get(original), []);
    assert.deepEqual(highlighting.get(edited), colors("#222222"));
    highlighting.update([{ ...edited }], true);
    assert.deepEqual(highlighting.get(edited), colors("#222222"), "an unchanged fence keeps its marks after surrounding edits");
    const otherLanguage = { ...edited, language: "js" };
    highlighting.update([otherLanguage], true);
    assert.deepEqual(highlighting.get(otherLanguage), [], "same text in a different language does not inherit the marks");
    const retired = await host.waitForCall(3);
    mount.abort();
    assert.equal(retired.signal.aborted, true);
    retired.finish({ status: "highlighted", ranges: colors("#444444") });
    await delay(0);
    assert.equal(paints, 1);
  } finally { highlighting.dispose(); }
});

test("edits debounce, requests serialize, and plain results do not spin or paint", async () => {
  const host = deferredHost(), mount = new AbortController();
  const highlighting = codeHighlighting(host.highlight, mount.signal, () => assert.fail("plain source should not repaint"), 50);
  try {
    highlighting.update([original], true);
    highlighting.update([edited, original], true);
    assert.equal(host.calls.length, 0, "typing submits no synchronous host work");
    const first = await host.waitForCall(1);
    assert.deepEqual(first.source, edited);
    await delay(15);
    assert.equal(host.calls.length, 1);
    first.finish({ status: "plain", reason: "unsupported-language" });
    const second = await host.waitForCall(2);
    assert.deepEqual(second.source, original);
    second.finish({ status: "plain", reason: "too-large" });
    await delay(15);
    highlighting.update([edited, original], false);
    await delay(15);
    assert.equal(host.calls.length, 2);
    assert.deepEqual(highlighting.get(edited), []);
  } finally { highlighting.dispose(); }
});
