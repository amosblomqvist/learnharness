/** What stays of today's page: the status line and Process now at the top, the Due number on the Due filter,
 * and the Languages table inside a folded Processing details at the bottom. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mountWordsView } from "../../../src/repository/page/words-view.ts";
import { fakeDeps, flush, newDocument, overview } from "../words-dom.ts";

const text = (node: Element | null) => node?.textContent ?? "";

test("the status line and Process now sit at the top; Process now runs, says it is busy, and shows a notice", async () => {
  const document = newDocument();
  const container = document.createElement("div");
  let release!: (value: unknown) => void;
  let data = overview({ status: { running: false, waitingForModels: false, lastError: "A batch was skipped.", lastRunAt: "2026-11-28T07:14:00Z" } });
  const deps = fakeDeps(document, { overview: () => data, "process-now": () => new Promise(resolve => { release = resolve; }) });
  mountWordsView(container, new AbortController().signal, deps);
  await flush();
  const head = container.querySelector(".lr-words-head")!;
  assert.ok(head.compareDocumentPosition(container.querySelector(".lr-words-toolbar")!) & 4, "above the toolbar");
  assert.equal(text(head.querySelector(".lr-words-status")), `Last run finished ${new Date("2026-11-28T07:14:00Z").toLocaleString()}.`);
  assert.equal(text(head.querySelector(".lr-error")), "A batch was skipped.");
  const process = [...head.querySelectorAll("button")].find(b => text(b) === "Process now") as HTMLButtonElement;
  process.click();
  await flush();
  assert.equal(text(head.querySelector(".lr-words-status")), "Processing…");
  assert.ok([...head.querySelectorAll("button")].some(b => text(b) === "Processing…" && (b as HTMLButtonElement).disabled));
  data = overview({ status: { running: false, waitingForModels: true, lastError: null, lastRunAt: null } });
  release({ notice: "A chat is busy. Try again in a moment." });
  await flush();
  assert.equal(text(head.querySelector(".lr-words-status")), "A chat is busy. Try again in a moment.");
  assert.equal(deps.calls.filter(c => c.method === "process-now").length, 1);
});

test("without a notice the status line says what the models need, or that nothing ran yet", async () => {
  const document = newDocument();
  const container = document.createElement("div");
  mountWordsView(container, new AbortController().signal, fakeDeps(document, { overview: () => overview({ status: { running: false, waitingForModels: true, lastError: null, lastRunAt: null } }) }));
  await flush();
  assert.equal(text(container.querySelector(".lr-words-status")), "Set the extractor and auditor models (the Cheap model) in Settings → Agent.");
});

test("the Languages table moves into a folded Processing details at the bottom, counting words and due now", async () => {
  const document = newDocument();
  const container = document.createElement("div");
  mountWordsView(container, new AbortController().signal, fakeDeps(document, { overview: () => overview() }));
  await flush();
  const details = container.querySelector("details.lr-words-processing")!;
  assert.equal(details.hasAttribute("open"), false);
  assert.equal(text(details.querySelector("summary")), "Processing details");
  assert.equal(container.querySelector(".lr-words__main")!.lastElementChild, details, "at the bottom");
  assert.deepEqual([...details.querySelectorAll("th")].map(th => th.textContent), ["Language", "Chats", "Words", "Due now", "Skipped batches"]);
  const rows = [...details.querySelectorAll("tbody tr")].map(r => [...r.querySelectorAll("td")].map(td => td.textContent));
  assert.deepEqual(rows.find(r => r[0] === "Chinese"), ["Chinese", "4", "7", "2", "1"]);
  assert.deepEqual(rows.find(r => r[0] === "German"), ["German", "1", "1", "1", "0"]);
  assert.deepEqual(rows.map(r => r[0]), ["Arabic", "Chinese", "German", "Russian"], "by language name, like the language menu");
});
