/** The pronunciation button's states in the panel, and the many-words button: confirm with the count, batches of
 * up to 50 of one language run one after another, progress, Stop that skips the batches not started, and partial
 * failures with a retry. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mountWordsView } from "../../../src/repository/page/words-view.ts";
import { planBatches } from "../../../src/repository/page/words-pronunciation.ts";
import type { WordDetail } from "../../../src/repository/page/word-panel.ts";
import type { WordSummary } from "../../../src/repository/page/words-model.ts";
import { PANEL_LABEL, PRONUNCIATION } from "../../../src/repository/page/words-text.ts";
import { change, fakeDeps, flush, newDocument, overview, type Handler } from "../words-dom.ts";
import { plainDetail } from "./word-panel-fixtures.ts";
import { word, words } from "./words-fixtures.ts";

const text = (node: Element | null) => node?.textContent ?? "";
const ok = (itemIds: number[]) => ({ error: null, results: itemIds.map(itemId => ({ itemId, ok: true, pronunciations: [{ pronunciation: "x", notation: "pinyin", meaning: "m" }], fetchedAt: "2026-11-28T10:00:00Z", stale: false })), saved: itemIds.length, failed: 0 });

async function mounted(items: WordSummary[], handlers: Record<string, Handler>, details: (word: WordSummary) => Partial<WordDetail> = () => ({})) {
  const document = newDocument();
  const container = document.createElement("div");
  document.body.append(container);
  const byId = new Map(items.map(w => [w.id, w]));
  const deps = fakeDeps(document, {
    overview: () => overview({ items }),
    "item-detail": input => { const w = byId.get((input as { itemId: number }).itemId)!; return plainDetail(w.id, w.form, { pronunciations: w.pronunciations, pronunciationsFetchedAt: w.pronunciationsFetchedAt, pronunciationsStale: w.pronunciationsStale, ...details(w) }); },
    ...handlers,
  });
  const mount = new AbortController();
  mountWordsView(container, mount.signal, deps);
  await flush();
  const open = async (form: string) => {
    ([...container.querySelectorAll(".lr-words-tile")].find(t => text(t.querySelector(".lr-words-tile__form")) === form)!.querySelector(".lr-words-tile__open") as HTMLButtonElement).click();
    await flush();
    return container.querySelector('[data-section="pronunciation"]') as HTMLElement;
  };
  const button = (root: Element, label: string) => [...root.querySelectorAll("button")].find(b => text(b) === label) as HTMLButtonElement | undefined;
  return { container, deps, open, button, unmount: () => mount.abort(), calls: () => deps.calls.filter(c => c.method === "get-pronunciations").map(c => (c.input as { itemIds: number[] }).itemIds) };
}

test("a word with none: Get pronunciation, a loading state, then the rows", async () => {
  let release!: () => void;
  const items = words();
  const page = await mounted(items, { "get-pronunciations": input => new Promise(resolve => { release = () => resolve(ok((input as { itemIds: number[] }).itemIds)); }) });
  let box = await page.open("刷卡");
  assert.ok(text(box).includes(PRONUNCIATION.getNote));
  page.button(box, PRONUNCIATION.get)!.click();
  await flush();
  box = page.container.querySelector('[data-section="pronunciation"]')!;
  assert.ok(text(box).includes(PRONUNCIATION.loading));
  assert.equal(page.button(box, PRONUNCIATION.get), undefined, "no second click while it runs");
  assert.deepEqual(page.calls(), [[items.find(w => w.form === "刷卡")!.id]]);
  release();
  await flush();
  box = page.container.querySelector('[data-section="pronunciation"]')!;
  assert.ok(!text(box).includes(PRONUNCIATION.loading));
  assert.ok(page.deps.calls.filter(c => c.method === "item-detail").length >= 2, "the word is read again");
});

test("an up-to-date word shows its rows, the date and a quiet way to fetch again; without speech, several rows get no note on Play", async () => {
  const items = words();
  const page = await mounted(items, {});
  let box = await page.open("买单");
  assert.ok(text(box).includes("mǎidān"));
  assert.ok(page.button(box, PRONUNCIATION.again), "Wrong? Get it again");
  assert.ok(!text(box).includes(PRONUNCIATION.multiple));
  change(page.container.querySelector('select[data-control="language"]') as HTMLSelectElement, "ru");
  box = await page.open("замок");
  assert.ok(!text(box).includes(PRONUNCIATION.multiple), "no Play, so no note about what Play says");
  const cells = [...box.querySelectorAll("tbody tr")].map(r => text(r.querySelector("td")));
  assert.deepEqual(cells, ["за́мок", "замо́к"]);
});

test("an out-of-date word keeps its old rows, greyed, with Update pronunciation", async () => {
  const page = await mounted(words(), {});
  const box = await page.open("还");
  assert.ok(text(box).includes("Out of date: the word's meaning grew after these were fetched on"));
  assert.equal(box.querySelector("table")!.getAttribute("data-old"), "true");
  assert.ok(page.button(box, PRONUNCIATION.update));
  assert.ok(text(box).includes(PRONUNCIATION.updateNote));
});

test("a failed call says so by the button with Try again; nothing is saved and the old rows stay", async () => {
  let answer: unknown = { error: "call_failed", message: "timeout", results: [], saved: 0, failed: 1 };
  const page = await mounted(words(), { "get-pronunciations": () => answer });
  let box = await page.open("还");
  page.button(box, PRONUNCIATION.update)!.click();
  await flush();
  box = page.container.querySelector('[data-section="pronunciation"]')!;
  assert.ok(text(box).includes(`${PRONUNCIATION.callFailed} ${PRONUNCIATION.nothingSavedKept}`));
  assert.ok(text(box).includes("hái"), "the old rows stay");
  answer = { error: "malformed", message: "x", results: [], saved: 0, failed: 1 };
  page.button(box, PRONUNCIATION.retry)!.click();
  await flush();
  box = page.container.querySelector('[data-section="pronunciation"]')!;
  assert.ok(text(box).includes(PRONUNCIATION.malformed));
  answer = { error: null, results: [{ itemId: 0, ok: false, reason: "no rows" }], saved: 0, failed: 1 };
  page.button(box, PRONUNCIATION.retry)!.click();
  await flush();
  assert.ok(text(page.container.querySelector('[data-section="pronunciation"]')).includes(PRONUNCIATION.wordFailed));
});

test("with no model pinned the button says a model must be set up", async () => {
  const page = await mounted(words(), {}, () => ({ extractorPinned: false }));
  const box = await page.open("刷卡");
  assert.ok(text(box).includes(PRONUNCIATION.noModel));
  assert.equal(page.button(box, PRONUNCIATION.get), undefined);
});

test("an out-of-date word with no model pinned still says it is out of date; the no-model message takes the button's place", async () => {
  const page = await mounted(words(), {}, () => ({ extractorPinned: false }));
  const box = await page.open("还");
  assert.ok(text(box).includes("Out of date: the word's meaning grew after these were fetched on"));
  assert.equal(box.querySelector("table")!.getAttribute("data-old"), "true");
  assert.ok(text(box).includes(PRONUNCIATION.noModel));
  assert.equal(page.button(box, PRONUNCIATION.update), undefined);
});

test("planBatches: one language per call, at most 50 words each, in order", () => {
  const zh = Array.from({ length: 120 }, (_, i) => word(`字${i}`));
  const de = [word("Haus", { language: "de" })];
  const batches = planBatches([...zh.slice(0, 60), ...de, ...zh.slice(60)], 50);
  assert.deepEqual(batches.map(b => [b.language, b.words.length]), [["zh", 50], ["zh", 50], ["zh", 20], ["de", 1]]);
});

test("the many-words button acts on the words on screen that need one: confirm with the count, batches one after another, progress, done", async () => {
  const items = [...words(), ...Array.from({ length: 60 }, (_, i) => word(`字${i}`))];
  const page = await mounted(items, { "get-pronunciations": input => ok((input as { itemIds: number[] }).itemIds) });
  const bar = page.container.querySelector(".lr-words-many")!;
  assert.equal(text(bar.querySelector(".lr-words-many__text")), "64 words on screen have no pronunciation or an out-of-date one.");
  (page.container.querySelector('.lr-words-chip[data-filter="missed"]') as HTMLButtonElement).click();
  assert.equal(text(page.container.querySelector(".lr-words-many__text")), "1 word on screen has no pronunciation or an out-of-date one.", "follows the filters");
  (page.container.querySelector(".lr-words-clear") as HTMLButtonElement).click();
  page.button(page.container.querySelector(".lr-words-many")!, "Get pronunciation for these 64 words")!.click();
  assert.ok(text(page.container.querySelector(".lr-words-many")).startsWith("Get pronunciation for 64 words? They go in batches of up to 50, one language per batch, one model call each (2 calls)."));
  assert.equal(page.calls().length, 0, "nothing runs before the yes");
  page.button(page.container.querySelector(".lr-words-many")!, "Get them")!.click();
  await flush();
  assert.deepEqual(page.calls().map(ids => ids.length), [50, 14]);
  assert.ok(text(page.container.querySelector(".lr-words-many")).startsWith("Done. 64 of 64 saved."));
});

test("Stop skips the batches not yet started; what is done stays saved", async () => {
  const items = Array.from({ length: 120 }, (_, i) => word(`字${i}`));
  const waiting: (() => void)[] = [];
  const page = await mounted(items, { "get-pronunciations": input => new Promise(resolve => waiting.push(() => resolve(ok((input as { itemIds: number[] }).itemIds)))) });
  page.button(page.container.querySelector(".lr-words-many")!, "Get pronunciation for these 120 words")!.click();
  page.button(page.container.querySelector(".lr-words-many")!, "Get them")!.click();
  await flush();
  let bar = page.container.querySelector(".lr-words-many")!;
  assert.ok(text(bar).includes("Getting pronunciations: 0 of 120 done."));
  assert.ok(text(bar).includes("Chinese: batch 1 of 3."));
  page.button(bar, "Stop")!.click();
  bar = page.container.querySelector(".lr-words-many")!;
  assert.ok(text(bar).includes("Stopping after this batch."));
  waiting.shift()!();
  await flush();
  bar = page.container.querySelector(".lr-words-many")!;
  assert.equal(page.calls().length, 1, "the next batches never start");
  assert.ok(text(bar).startsWith("Stopped. 50 of 120 saved. The batches not started were skipped"));
});

test("unmounting the page during a run starts no further batch; the call in flight still finishes", async () => {
  const items = Array.from({ length: 120 }, (_, i) => word(`字${i}`));
  const waiting: (() => void)[] = [];
  const page = await mounted(items, { "get-pronunciations": input => new Promise(resolve => waiting.push(() => resolve(ok((input as { itemIds: number[] }).itemIds)))) });
  page.button(page.container.querySelector(".lr-words-many")!, "Get pronunciation for these 120 words")!.click();
  page.button(page.container.querySelector(".lr-words-many")!, "Get them")!.click();
  await flush();
  assert.equal(page.calls().length, 1);
  page.unmount();
  const loads = page.deps.calls.filter(c => c.method === "overview").length;
  waiting.shift()!();
  await flush();
  assert.equal(page.calls().length, 1, "exactly the batch in flight was called");
  assert.equal(page.deps.calls.filter(c => c.method === "overview").length, loads, "no reload after the page went away");
});

test("a re-render, a language switch or a filter change during a run keeps its progress and offers no second run", async () => {
  const items = [...Array.from({ length: 120 }, (_, i) => word(`字${i}`)), word("Haus", { language: "de" })];
  const waiting: (() => void)[] = [];
  const page = await mounted(items, { "get-pronunciations": input => new Promise(resolve => waiting.push(() => resolve(ok((input as { itemIds: number[] }).itemIds)))) });
  page.button(page.container.querySelector(".lr-words-many")!, "Get pronunciation for these 120 words")!.click();
  page.button(page.container.querySelector(".lr-words-many")!, "Get them")!.click();
  await flush();
  const running = () => {
    const bar = page.container.querySelector(".lr-words-many")!;
    assert.ok(text(bar).includes("Getting pronunciations: 0 of 120 done."), text(bar));
    assert.ok(page.button(bar, "Stop"));
    assert.equal([...bar.querySelectorAll("button")].filter(b => text(b).startsWith("Get pronunciation")).length, 0);
  };
  running();
  change(page.container.querySelector('select[data-control="language"]') as HTMLSelectElement, "de");
  running();
  (page.container.querySelector('.lr-words-chip[data-filter="due"]') as HTMLButtonElement).click();
  running();
  page.deps.notify("changed");
  await flush();
  running();
  assert.equal(page.calls().length, 1);
});

test("a batch where some words fail saves the good ones, says how many failed and offers a retry for them", async () => {
  const items = Array.from({ length: 3 }, (_, i) => word(`字${i}`));
  let first = true;
  const page = await mounted(items, { "get-pronunciations": input => {
    const ids = (input as { itemIds: number[] }).itemIds;
    if (!first) return ok(ids);
    first = false;
    return { error: null, results: ids.map((itemId, i) => (i === 0 ? ok([itemId]).results[0] : { itemId, ok: false, reason: "bad" })), saved: 1, failed: 2 };
  } });
  page.button(page.container.querySelector(".lr-words-many")!, "Get pronunciation for these 3 words")!.click();
  page.button(page.container.querySelector(".lr-words-many")!, "Get them")!.click();
  await flush();
  const bar = page.container.querySelector(".lr-words-many")!;
  assert.ok(text(bar).startsWith("Done. 1 of 3 saved. 2 words failed and have no new pronunciation."));
  page.button(bar, "Try again for 2 words")!.click();
  assert.ok(text(page.container.querySelector(".lr-words-many")).startsWith("Get pronunciation for 2 words?"));
  page.button(page.container.querySelector(".lr-words-many")!, "Get them")!.click();
  await flush();
  assert.deepEqual(page.calls()[1], [items[1]!.id, items[2]!.id]);
});

test("a word removed meanwhile is counted as failed but left out of the retry", async () => {
  const items = Array.from({ length: 3 }, (_, i) => word(`字${i}`));
  const page = await mounted(items, { "get-pronunciations": input => {
    const ids = (input as { itemIds: number[] }).itemIds;
    return { error: null, results: ids.map((itemId, i) => (i === 0 ? ok([itemId]).results[0] : i === 1 ? { itemId, ok: false, reason: "bad" } : { itemId, ok: false, reason: "gone", gone: true })), saved: 1, failed: 2 };
  } });
  page.button(page.container.querySelector(".lr-words-many")!, "Get pronunciation for these 3 words")!.click();
  page.button(page.container.querySelector(".lr-words-many")!, "Get them")!.click();
  await flush();
  const bar = page.container.querySelector(".lr-words-many")!;
  assert.ok(text(bar).startsWith("Done. 1 of 3 saved. 2 words failed"), text(bar));
  page.button(bar, "Try again for 1 word")!.click();
  page.button(page.container.querySelector(".lr-words-many")!, "Get them")!.click();
  await flush();
  assert.deepEqual(page.calls()[1], [items[1]!.id], "the removed word is not sent again");
});

test("under All languages, each language gets its own calls; no model stops the run with the message", async () => {
  const items = [word("字", { language: "zh" }), word("Haus", { language: "de" })];
  const page = await mounted(items, { "get-pronunciations": () => ({ error: "no_model", message: "x", results: [], saved: 0, failed: 2 }) });
  change(page.container.querySelector('select[data-control="language"]') as HTMLSelectElement, "all");
  page.button(page.container.querySelector(".lr-words-many")!, "Get pronunciation for these 2 words")!.click();
  assert.ok(text(page.container.querySelector(".lr-words-many")).includes("(2 calls: Chinese, German)"));
  page.button(page.container.querySelector(".lr-words-many")!, "Get them")!.click();
  await flush();
  assert.equal(page.calls().length, 1);
  assert.ok(text(page.container.querySelector(".lr-words-many")).includes(PRONUNCIATION.noModel));
});

test("the page's batch size is the handler's limit", async () => {
  const { PRONUNCIATION_BATCH } = await import("../../../src/repository/backend.ts");
  const page = await import("../../../src/repository/page/words-pronunciation.ts");
  assert.equal(page.PRONUNCIATION_BATCH, PRONUNCIATION_BATCH);
});

test("a pronunciation that arrives after its panel was closed, replaced or unmounted opens nothing", async () => {
  const waiting: (() => void)[] = [];
  const items = words();
  const page = await mounted(items, { "get-pronunciations": input => new Promise(resolve => { waiting.push(() => resolve(ok((input as { itemIds: number[] }).itemIds))); }) });
  const panel = () => page.container.querySelector(".lr-words-panel");
  const get = async () => { const box = await page.open("刷卡"); page.button(box, PRONUNCIATION.get)?.click(); await flush(); };
  const arrive = async () => { for (const answer of waiting.splice(0)) answer(); await flush(); };
  const details = () => page.deps.calls.filter(c => c.method === "item-detail").length;

  await get();
  (page.container.querySelector(".lr-words-panel__close") as HTMLButtonElement).click();
  await arrive();
  assert.equal(panel(), null, "it stays closed");

  await get();
  await page.open("还");
  await arrive();
  assert.equal(panel()!.getAttribute("aria-label"), PANEL_LABEL("还"), "the other word stays open");

  await get();
  page.unmount();
  const before = details();
  await arrive();
  assert.equal(details(), before, "nothing is read for a page that is gone");
});

test("a no-model answer is not remembered: once a model is set up, the word can be fetched", async () => {
  let pinned = true;
  const page = await mounted(words(), { "get-pronunciations": () => { pinned = false; return { error: "no_model", message: "x", results: [], saved: 0, failed: 1 }; } }, () => ({ extractorPinned: pinned }));
  let box = await page.open("刷卡");
  page.button(box, PRONUNCIATION.get)!.click();
  await flush();
  box = page.container.querySelector('[data-section="pronunciation"]')!;
  assert.ok(text(box).includes(PRONUNCIATION.noModel));
  pinned = true;
  (page.container.querySelector(".lr-words-panel__close") as HTMLButtonElement).click();
  box = await page.open("刷卡");
  assert.ok(!text(box).includes(PRONUNCIATION.noModel));
  assert.ok(page.button(box, PRONUNCIATION.get));
});
