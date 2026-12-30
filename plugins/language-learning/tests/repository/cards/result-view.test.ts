import assert from "node:assert/strict";
import { it } from "node:test";
import { RESULT_BADGES, RESULT_LINES, comesBackLater, mountResultBadge, watchResults } from "../../../src/repository/cards/result-view.ts";
import { RESULTS } from "../../../src/repository/results/results.ts";
import { newDocument } from "../words-dom.ts";

it("names each result and state as the card's badge, in the app's quiz colours, so light and dark follow the app", () => {
  assert.deepEqual(RESULTS.map(result => RESULT_BADGES[result].text), ["Correct", "Correct with help", "Incorrect", "Said another way", "Didn't know"]);
  assert.deepEqual([RESULT_BADGES.checking.text, RESULT_BADGES.not_checked.text], ["Checking…", "Not checked"]);
  assert.deepEqual(Object.entries(RESULT_BADGES).filter(([, badge]) => badge.color).map(([result, badge]) => [result, badge.color]),
    [["right", "var(--lh-success)"], ["helped", "var(--lh-warning)"], ["miss", "var(--lh-error)"]], "the rest are muted");
  assert.equal(RESULT_LINES.comesBack("逛"), "逛 comes back later.");
  assert.equal(RESULT_LINES.wordLine("逛", "guàng", "to stroll"), "逛 · guàng · to stroll");
  assert.equal(RESULT_LINES.wordLine("逛", undefined, "to stroll"), "逛 · to stroll", "without the middle part when there is no pronunciation");
  assert.equal(RESULT_LINES.wordLine("逛", "  ", "to stroll"), "逛 · to stroll", "a blank pronunciation is none");
});

it("shows one badge at a time, replaces it only when the result changes, and removes it on null and dispose; the comes-back-later line is added below", () => {
  const document = newDocument();
  const container = document.createElement("div");
  let mounts = 0;
  const ui = { mountBadge: (slot: HTMLElement, props: { text: string }) => { mounts++; slot.textContent = props.text; return { update() {}, dispose() {} }; } } as never;
  const badge = mountResultBadge(container, ui, new AbortController().signal);
  assert.equal(container.children.length, 0, "none before the first result");
  badge.show("checking");
  badge.show("checking");
  assert.deepEqual([container.children.length, container.textContent, mounts], [1, "Checking…", 1]);
  badge.show("right");
  assert.deepEqual([container.children.length, container.textContent, mounts], [1, "Correct", 2]);
  badge.show(null);
  assert.equal(container.children.length, 0);
  badge.show("miss");
  badge.dispose();
  assert.equal(container.children.length, 0);
  const later = comesBackLater(container, "参观");
  assert.deepEqual([later.className, later.textContent, later.parentElement === container], ["lh-result-later", "参观 comes back later.", true]);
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
