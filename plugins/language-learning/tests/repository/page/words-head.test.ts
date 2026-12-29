/** Process now stays beside the word count, with only useful notices and no technical report. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mountWordsView } from "../../../src/repository/page/words-view.ts";
import { createWordsControls } from "../../../src/repository/page/words-toolbar.ts";
import { fakeDeps, flush, newDocument, overview } from "../words-dom.ts";

const text = (node: Element | null) => node?.textContent ?? "";

test("Process now sits after the word count, says it is busy and shows the returned notice", async () => {
  const document = newDocument();
  const container = document.createElement("div");
  let release!: (value: unknown) => void;
  let data = overview({ status: { running: false, waitingForModels: false, lastError: "A batch was skipped.", lastRunAt: "2026-11-28T07:14:00Z" } });
  const deps = fakeDeps(document, { overview: () => data, "process-now": () => new Promise(resolve => { release = resolve; }) });
  mountWordsView(container, new AbortController().signal, deps, createWordsControls());
  await flush();
  const line = container.querySelector(".lr-words-count-line")!;
  assert.equal(text(line.firstElementChild), "7 words");
  const status = container.querySelector(".lr-words-status")!;
  assert.equal(text(status), "");
  assert.equal(text(container.querySelector('[role="alert"]')), "A batch was skipped.");
  const process = line.querySelector<HTMLButtonElement>("button")!;
  assert.equal(text(process), "Process now");
  process.click();
  await flush();
  assert.equal(text(status), "Processing…");
  assert.equal(process.disabled, true);
  data = overview({ status: { running: false, waitingForModels: true, lastError: null, lastRunAt: null } });
  release({ notice: "A chat is busy. Try again in a moment." });
  await flush();
  assert.equal(text(status), "A chat is busy. Try again in a moment.");
  assert.equal(deps.calls.filter(c => c.method === "process-now").length, 1);
  assert.equal(process.disabled, false);
});

test("models not set is still actionable, including with no words", async () => {
  const document = newDocument();
  const container = document.createElement("div");
  mountWordsView(container, new AbortController().signal, fakeDeps(document, { overview: () => overview({ items: [], status: { running: false, waitingForModels: true, lastError: null, lastRunAt: null } }) }), createWordsControls());
  await flush();
  assert.equal(text(container.querySelector(".lr-words-status")), "Set the extractor and auditor models (the Cheap model) in Settings → Agent.");
  assert.equal(text(container.querySelector(".lr-words-count")), "0 words");
  assert.equal(text(container.querySelector(".lr-words-count-line button")), "Process now");
});

test("idle status and processing details are not shown, whether or not processing has run", async () => {
  const document = newDocument();
  const container = document.createElement("div");
  let data = overview();
  const deps = fakeDeps(document, { overview: () => data });
  mountWordsView(container, new AbortController().signal, deps, createWordsControls());
  await flush();
  assert.equal(text(container.querySelector(".lr-words-status")), "");
  assert.doesNotMatch(text(container), /Processing details|Skipped batches|Last run finished/);
  data = overview({ status: { ...data.status, lastRunAt: null } });
  deps.notify("changed");
  await flush();
  assert.equal(text(container.querySelector(".lr-words-status")), "");
  assert.doesNotMatch(text(container), /Not run yet/);
});
