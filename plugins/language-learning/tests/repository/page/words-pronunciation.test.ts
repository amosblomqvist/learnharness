/** Manual pronunciation controls for one word, with no bulk request on the page. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mountWordsView } from "../../../src/repository/page/words-view.ts";
import type { WordDetail } from "../../../src/repository/page/word-panel.ts";
import type { WordSummary } from "../../../src/repository/page/words-model.ts";
import { PANEL_LABEL, PRONUNCIATION, STALE_MARK } from "../../../src/repository/page/words-text.ts";
import { choose, fakeDeps, flush, newDocument, overview, select, type Handler } from "../words-dom.ts";
import { plainDetail } from "./word-panel-fixtures.ts";
import { words } from "./words-fixtures.ts";

const text = (node: Element | null) => node?.textContent ?? "";
const ok = (itemIds: number[]) => ({ error: null, results: itemIds.map(itemId => ({ itemId, ok: true, pronunciations: [{ pronunciation: "x", notation: "pinyin", meaning: "m" }], fetchedAt: "2026-11-28T10:00:00Z", stale: false })), saved: itemIds.length, failed: 0 });

async function mounted(handlers: Record<string, Handler> = {}, details: (word: WordSummary) => Partial<WordDetail> = () => ({})) {
  const items = words();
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
  const pronunciation = () => container.querySelector(".lr-words-pronunciation")!;
  const open = async (form: string) => {
    const tile = [...container.querySelectorAll(".lr-words-tile")].find(t => text(t.querySelector(".lr-words-tile__form")) === form)!;
    tile.querySelector<HTMLButtonElement>(".lr-words-tile__open")!.click();
    await flush();
    return pronunciation();
  };
  const button = (label: string) => [...pronunciation().querySelectorAll("button")].find(b => text(b) === label);
  const close = () => container.querySelector<HTMLButtonElement>(".lr-words-panel__close button")!.click();
  const openId = () => Number(container.querySelector<HTMLElement>(".lr-words-panel")!.dataset.id);
  return { container, deps, open, pronunciation, button, close, openId, unmount: () => mount.abort(), calls: () => deps.calls.filter(c => c.method === "get-pronunciations").map(c => c.input) };
}

test("the pronunciation filter stays, but the grid offers no bulk button and starts no requests", async () => {
  const page = await mounted();
  const chip = page.container.querySelector<HTMLButtonElement>('[data-filter="pronunciation"]')!;
  chip.click();
  assert.ok(page.container.querySelectorAll(".lr-words-tile").length > 0);
  assert.doesNotMatch(text(page.container), /Get pronunciation for these|on screen.*no pronunciation/);
  assert.deepEqual(page.calls(), []);
});

test("Get pronunciation and its loading status are inline; returned rows get a disclosure", async () => {
  let release!: () => void;
  let fetched: ReturnType<typeof ok>["results"][number] | undefined;
  const page = await mounted({ "get-pronunciations": input => new Promise(resolve => { release = () => {
    const output = ok((input as { itemIds: number[] }).itemIds);
    fetched = output.results[0];
    resolve(output);
  }; }) }, w => w.form === "刷卡" && fetched ? { pronunciations: fetched.pronunciations, pronunciationsFetchedAt: fetched.fetchedAt } : {});
  const box = await page.open("刷卡");
  assert.equal(box.closest('[data-section="pronunciation"]'), null);
  assert.doesNotMatch(text(box), /One small model call/);
  page.button(PRONUNCIATION.get)!.click();
  await flush();
  assert.equal(box.closest('[data-section="pronunciation"]'), null);
  assert.equal(text(box.querySelector('[role="status"]')), PRONUNCIATION.loading);
  assert.equal(page.button(PRONUNCIATION.get), undefined, "no second click while it runs");
  assert.deepEqual(page.calls(), [{ itemIds: [page.openId()] }]);
  release();
  await flush();
  const rows = page.container.querySelector('[data-section="pronunciation"]');
  assert.equal(rows?.querySelector(".host-disclosure")?.getAttribute("aria-expanded"), "true");
  assert.equal(rows?.querySelector(".lr-words-pron__value")?.textContent, "x");
});

test("a failed first request keeps its error and Try again inline", async () => {
  const page = await mounted({ "get-pronunciations": () => ({ error: "call_failed", results: [], saved: 0, failed: 1 }) });
  await page.open("刷卡");
  page.button(PRONUNCIATION.get)!.click();
  await flush();
  const inline = page.pronunciation();
  assert.equal(inline.closest('[data-section="pronunciation"]'), null);
  assert.equal(text(inline.querySelector('[role="alert"]')), `${PRONUNCIATION.callFailed} ${PRONUNCIATION.nothingSaved}`);
  page.button(PRONUNCIATION.retry)!.click();
  await flush();
  assert.deepEqual(page.calls(), Array(2).fill({ itemIds: [page.openId()] }));
});

test("an up-to-date word shows its rows and quiet Regenerate pronunciation, with no fetch date", async () => {
  const page = await mounted({ "get-pronunciations": () => ({ error: "call_failed", results: [], saved: 0, failed: 1 }) });
  const box = await page.open("买单");
  assert.ok(text(box).includes("mǎidān"));
  const regenerate = page.button("Regenerate pronunciation")!;
  assert.ok(regenerate.classList.contains("lr-words-regenerate"));
  assert.doesNotMatch(text(box), /Fetched|Wrong\? Get it again/);
  regenerate.click();
  await flush();
  assert.ok(text(page.pronunciation()).includes("mǎidān"), "old rows survive a failure");
  page.button(PRONUNCIATION.retry)!.click();
  await flush();
  const regenerateRequest = { itemIds: [page.openId()], regenerate: true };
  assert.deepEqual(page.calls(), [regenerateRequest, regenerateRequest], "Regenerate bypasses the saved rows and Try again repeats it");
  choose(select(page.container, "language"), "ru");
  const multiple = await page.open("замок");
  assert.ok(!text(multiple).includes(PRONUNCIATION.multiple), "no Play, so no note about what Play says");
  assert.deepEqual([...multiple.querySelectorAll("tbody tr")].map(r => text(r.querySelector("td"))), ["за́мок", "замо́к"]);
});

test("an out-of-date word keeps its old rows, greyed, with Update pronunciation", async () => {
  const page = await mounted();
  const box = await page.open("还");
  assert.ok(text(box).includes(STALE_MARK));
  assert.equal(box.querySelector("table")!.getAttribute("data-old"), "true");
  assert.ok(page.button(PRONUNCIATION.update));
  assert.doesNotMatch(text(box), /One paid call|fetched on/);
});

test("a failed call says so by the button with Try again; nothing is saved and the old rows stay", async () => {
  let answer: unknown = { error: "call_failed", message: "timeout", results: [], saved: 0, failed: 1 };
  const page = await mounted({ "get-pronunciations": () => answer });
  await page.open("还");
  page.button(PRONUNCIATION.update)!.click();
  await flush();
  assert.ok(text(page.pronunciation()).includes(`${PRONUNCIATION.callFailed} ${PRONUNCIATION.nothingSavedKept}`));
  assert.ok(text(page.pronunciation()).includes("hái"), "the old rows stay");
  answer = { error: "malformed", message: "x", results: [], saved: 0, failed: 1 };
  page.button(PRONUNCIATION.retry)!.click();
  await flush();
  assert.ok(text(page.pronunciation()).includes(PRONUNCIATION.malformed));
  answer = { error: null, results: [{ itemId: 0, ok: false, reason: "no rows" }], saved: 0, failed: 1 };
  page.button(PRONUNCIATION.retry)!.click();
  await flush();
  assert.ok(text(page.pronunciation()).includes(PRONUNCIATION.wordFailed));
  assert.deepEqual(page.calls(), Array(3).fill({ itemIds: [page.openId()] }), "Update and its retries never bypass saved rows");
});

test("with no model pinned there is an actionable message without a fetch button, and any stale rows remain marked", async () => {
  const page = await mounted({}, () => ({ extractorPinned: false }));
  const missing = await page.open("刷卡");
  assert.ok(text(missing).includes(PRONUNCIATION.noModel));
  assert.equal(page.button(PRONUNCIATION.get), undefined);
  const stale = await page.open("还");
  assert.ok(text(stale).includes(STALE_MARK));
  assert.ok(text(stale).includes(PRONUNCIATION.noModel));
  assert.equal(stale.querySelector("table")!.getAttribute("data-old"), "true");
  assert.equal(page.button(PRONUNCIATION.update), undefined);
});

test("a pronunciation that arrives after its panel was closed, replaced or unmounted opens nothing", async () => {
  const waiting: (() => void)[] = [];
  const page = await mounted({ "get-pronunciations": input => new Promise(resolve => { waiting.push(() => resolve(ok((input as { itemIds: number[] }).itemIds))); }) });
  const panel = () => page.container.querySelector(".lr-words-panel");
  const get = async () => { await page.open("刷卡"); page.button(PRONUNCIATION.get)!.click(); await flush(); };
  const arrive = async () => { for (const answer of waiting.splice(0)) answer(); await flush(); };
  const details = () => page.deps.calls.filter(c => c.method === "item-detail").length;

  await get();
  page.close();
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
  const page = await mounted({ "get-pronunciations": () => { pinned = false; return { error: "no_model", message: "x", results: [], saved: 0, failed: 1 }; } }, () => ({ extractorPinned: pinned }));
  await page.open("刷卡");
  page.button(PRONUNCIATION.get)!.click();
  await flush();
  assert.ok(text(page.pronunciation()).includes(PRONUNCIATION.noModel));
  pinned = true;
  page.close();
  const box = await page.open("刷卡");
  assert.ok(!text(box).includes(PRONUNCIATION.noModel));
  assert.ok(page.button(PRONUNCIATION.get));
});
