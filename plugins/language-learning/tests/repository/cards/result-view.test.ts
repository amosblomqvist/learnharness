import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { RESULT_LINES, RESULT_TEXT, comesBackLater, mountResult, watchResults } from "../../../src/repository/cards/result-view.ts";
import { RESULTS } from "../../../src/repository/results/results.ts";
import { newDocument } from "../words-dom.ts";

it("names the five results and the two states in their expected wording", () => {
  assert.deepEqual(RESULTS.map(result => RESULT_TEXT[result]), ["Right", "Right, with help", "Miss", "Said another way", "Didn't know"]);
  assert.equal(RESULT_LINES.checking, "Checking…");
  assert.equal(RESULT_LINES.notChecked, "Not checked.");
  assert.equal(RESULT_LINES.comesBack("逛"), "逛 comes back later.");
  assert.equal(RESULT_LINES.wordLine("逛", "guàng", "to stroll"), "逛 · guàng · to stroll");
  assert.equal(RESULT_LINES.wordLine("逛", undefined, "to stroll"), "逛 · to stroll", "without the middle part when there is no pronunciation");
  assert.equal(RESULT_LINES.wordLine("逛", "  ", "to stroll"), "逛 · to stroll", "a blank pronunciation is none");
});

it("mounts a result with its data-result and its word, a state as plain text, and the comes-back-later line", () => {
  const document = newDocument();
  const container = document.createElement("div");
  for (const result of RESULTS) {
    const node = mountResult(container, result);
    assert.deepEqual([node.className, node.getAttribute("data-result"), node.textContent], ["lh-result", result, RESULT_TEXT[result]]);
  }
  assert.equal(mountResult(container, "checking").textContent, "Checking…");
  assert.equal(mountResult(container, "not_checked").getAttribute("data-result"), "not_checked");
  assert.equal(mountResult(container, "not_checked").textContent, "Not checked.");
  assert.equal(container.children.length, RESULTS.length + 3, "each one is added to the container");
  const later = comesBackLater(container, "参观");
  assert.deepEqual([later.className, later.textContent, later.parentElement === container], ["lh-result-later", "参观 comes back later.", true]);
});

it("styles each result with the host's colour tokens, so light and dark follow the app", () => {
  const css = readFileSync(new URL("../../../src/repository/styles.css", import.meta.url), "utf8");
  const rule = (selector: string) => css.split("\n").find(line => line.startsWith(selector)) ?? "";
  assert.match(rule('.lh-result[data-result="right"]'), /var\(--lh-success/);
  assert.match(rule('.lh-result[data-result="helped"]'), /var\(--lh-warning/);
  assert.match(rule('.lh-result[data-result="miss"]'), /var\(--lh-error/);
  assert.match(rule('.lh-result[data-result="saidAnotherWay"], .lh-result[data-result="didntKnow"]'), /dashed[\s\S]*var\(--muted-foreground/);
  assert.match(rule('.lh-result[data-result="checking"], .lh-result[data-result="not_checked"]'), /var\(--muted-foreground/);
});

/** A fake host for one card: its notification, app event and resync listeners. */
function host() {
  const notes = new Set<(event: { topic: string; data?: unknown }) => void>();
  const events = new Set<(event: { type: string; chatId?: string }) => void>();
  const resyncs = new Set<() => void>();
  const add = <T>(set: Set<T>) => (listener: T) => { set.add(listener); return () => { set.delete(listener); }; };
  return {
    deps: { onNotification: add(notes), onAppEvent: add(events), onResync: add(resyncs) },
    note: (topic: string) => { for (const l of [...notes]) l({ topic }); },
    event: (type: string, chatId?: string) => { for (const l of [...events]) l({ type, ...(chatId ? { chatId } : {}) }); },
    resync: () => { for (const l of [...resyncs]) l(); },
    listening: () => notes.size + events.size + resyncs.size,
  };
}

it("looks again on the plugin's changed notice, on a settled turn of its own chat only, and after a reconnect, never after its signal aborts, with no timer", () => {
  const h = host();
  const signal = new AbortController();
  let looks = 0;
  watchResults({ chatId: "c1", signal: signal.signal, ...h.deps }, () => { looks++; });
  assert.equal(looks, 0, "the card looks once when it mounts, by itself");
  h.note("changed");
  assert.equal(looks, 1, "the changed notice");
  h.note("status-changed");
  assert.equal(looks, 1, "another notice");
  h.event("turn-settled", "c1");
  assert.equal(looks, 2, "a settled turn of its chat");
  h.event("turn-settled", "c2");
  h.event("turn-started", "c1");
  assert.equal(looks, 2, "another chat's turn, or a turn that starts");
  h.resync();
  assert.equal(looks, 3, "after a reconnect");
  signal.abort();
  h.note("changed"); h.event("turn-settled", "c1"); h.resync();
  assert.equal(looks, 3, "nothing after the signal aborts");
  assert.equal(h.listening(), 0, "every listener released");
});

it("watches nothing when its signal has already aborted, and works with a host that offers only some of the events", () => {
  const h = host();
  const signal = new AbortController();
  signal.abort();
  let looks = 0;
  watchResults({ chatId: "c1", signal: signal.signal, ...h.deps }, () => { looks++; });
  assert.equal(h.listening(), 0);
  const live = new AbortController();
  watchResults({ chatId: "c1", signal: live.signal, onNotification: h.deps.onNotification }, () => { looks++; });
  h.note("changed");
  assert.equal(looks, 1);
  live.abort();
});
