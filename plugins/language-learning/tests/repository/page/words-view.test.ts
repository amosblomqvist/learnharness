/** The word grid from fake handler data: tiles with their bars and tags, the pronunciation switch, the filters with
 * counts, the grouping under All, the loading placeholder and the empty states. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { WordsOverview } from "../../../src/repository/page/words-view.ts";
import { NO_MATCH, NO_WORDS, STALE_MARK } from "../../../src/repository/page/words-text.ts";
import { change, choose, fakeDeps, flush, mountWordPage, newDocument, overview, select, selectOptions, trackFocus } from "../words-dom.ts";
import { words } from "./words-fixtures.ts";

async function mounted(data: WordsOverview = overview(), extra: Parameters<typeof fakeDeps>[1] = {}) {
  const document = newDocument();
  const container = document.createElement("div");
  document.body.append(container);
  const controller = new AbortController();
  const deps = fakeDeps(document, { overview: () => data, ...extra });
  mountWordPage(container, controller.signal, deps);
  await flush();
  return { document, container, controller, deps };
}
const tiles = (root: HTMLElement) => [...root.querySelectorAll(".lr-words-tile")] as HTMLElement[];
const tile = (root: HTMLElement, form: string) => tiles(root).find(t => t.querySelector(".lr-words-tile__form")!.textContent === form)!;
const shownForms = (root: HTMLElement) => tiles(root).map(t => t.querySelector(".lr-words-tile__form")!.textContent);
const chip = (root: HTMLElement, key: string) => root.querySelector(`.lr-words-chip[data-filter="${key}"]`) as HTMLButtonElement;
const looks = (t: HTMLElement, track: string) => [...t.querySelectorAll(`.lr-words-bar[data-track="${track}"] .lr-words-bar__step`)].map(s => s.getAttribute("data-fill"));
const steps = (t: HTMLElement, track: string) => t.querySelectorAll(`.lr-words-bar[data-track="${track}"] .lr-words-bar__step`).length;
const tags = (t: HTMLElement) => [...t.querySelectorAll(".lr-words-tag")].map(n => n.textContent);

test("shows a placeholder while the words load, then the tiles", async () => {
  const document = newDocument();
  const container = document.createElement("div");
  let release!: (value: WordsOverview) => void;
  const deps = fakeDeps(document, { overview: () => new Promise<WordsOverview>(resolve => { release = resolve; }) });
  mountWordPage(container, new AbortController().signal, deps);
  await flush();
  assert.ok(container.querySelector(".lr-words-skeleton"), "the placeholder");
  assert.equal(container.querySelector(".lr-words-results")!.getAttribute("aria-busy"), "true");
  release(overview());
  await flush();
  assert.equal(container.querySelector(".lr-words-skeleton"), null);
  assert.ok(tiles(container).length > 0);
});

test("opens on the most recent session's language, last seen first", async () => {
  const { container } = await mounted();
  assert.equal(select(container, "language").value, "zh");
  assert.deepEqual(shownForms(container), ["买单", "服务员", "还", "刷卡", "不要辣", "筷子", "菜单"]);
  assert.equal(container.querySelector(".lr-words-count")!.textContent, "7 words");
});

// Changed: each step of a bar is one ability, full when reliable, half when passed and empty
// with no pass, and the tile's label names each ability's state.
test("a tile shows the word, its meaning, its tags and two bars of three-state steps, with a red mark on an open miss, and no level name", async () => {
  const { container } = await mounted();
  const bill = tile(container, "买单");
  assert.equal(bill.querySelector(".lr-words-tile__meaning")!.textContent, "to pay the bill");
  assert.equal(bill.querySelector(".lr-words-tile__form")!.getAttribute("lang"), "zh");
  assert.deepEqual(tags(bill), ["overdue"]);
  assert.equal(steps(bill, "written"), 4);
  assert.equal(steps(bill, "heard"), 2);
  assert.deepEqual(looks(bill, "written"), ["full", "half", "half", "empty"], "reliable, passed, passed, not passed yet");
  assert.deepEqual(looks(bill, "heard"), ["half", "half"]);
  assert.deepEqual(looks(tile(container, "刷卡"), "heard"), ["empty", "empty"], "an open miss with no pass is an empty step");
  assert.ok(bill.querySelector('.lr-words-bar[data-track="written"] .lr-words-bar__miss'), "the red mark on the written bar");
  assert.equal(bill.querySelector('.lr-words-bar[data-track="heard"] .lr-words-bar__miss'), null);
  assert.deepEqual(tags(tile(container, "不要辣")), ["due", "expression"], "due now, and an expression is a word with a tag");
  assert.deepEqual(tags(tile(container, "服务员")), [], "due later: no tag");
  assert.deepEqual(tags(tile(container, "刷卡")), [], "due later today is not due now");
  const open = bill.querySelector("button.lr-words-tile__open")!;
  assert.equal(open.getAttribute("aria-label"), "买单, to pay the bill, overdue, Written: Recognise it reliable, Recall it with a cue passed, Recall it without a cue passed, Use it in your own sentence not passed yet, open miss, Heard: Recognise it by ear passed, Write down what you heard passed");
  assert.ok(tile(container, "筷子").querySelector("button.lr-words-tile__open")!.getAttribute("aria-label")!.includes("Written: Recognise it not tested, Recall it with a cue not tested"), "not tested");
  // The state is a shape on screen: a step's fill and its title, never its colour alone.
  const first = bill.querySelector('.lr-words-bar[data-track="written"] .lr-words-bar__step')!;
  assert.equal(first.getAttribute("title"), "Recognise it reliable");
  for (const t of tiles(container)) for (const name of ["Produces", "Recognises", "Understands", "Not known", "Not assessed yet"]) assert.ok(!t.textContent!.includes(name), `no level name on a tile: ${name}`);
});

test("a word the learner only said they don't know shows empty bars and its tag", async () => {
  const { container } = await mounted();
  const chopsticks = tile(container, "筷子");
  assert.deepEqual(tags(chopsticks), ["said don't know"]);
  assert.deepEqual([...looks(chopsticks, "written"), ...looks(chopsticks, "heard")], ["empty", "empty", "empty", "empty", "empty", "empty"]);
});

test("removes the visible legend, reliability rule and search hint without losing the tile labels", async () => {
  const { container } = await mounted();
  assert.doesNotMatch(container.textContent!, /full: reliable|Reliable: passed again|Search looks at/);
  const old = tile(container, "还");
  assert.equal(old.querySelector(".lr-words-stale")!.getAttribute("title"), STALE_MARK);
  assert.ok(old.querySelector(".lr-words-tile__open")!.getAttribute("aria-label")!.includes(STALE_MARK));
});

test("only an out-of-date pronunciation marks its tile; a missing one does not", async () => {
  const { container } = await mounted();
  assert.ok(tile(container, "还").querySelector(".lr-words-stale"));
  assert.equal(tile(container, "刷卡").querySelector(".lr-words-stale"), null, "never fetched");
  assert.equal(tile(container, "买单").querySelector(".lr-words-stale"), null, "up to date");
});

test("the Show pronunciation switch is off by default and shows each fetched pronunciation on the tiles", async () => {
  const { container } = await mounted();
  const toggle = container.querySelector('input[data-control="pronunciation"]') as HTMLInputElement;
  assert.equal(toggle.checked, false);
  assert.equal(container.querySelector(".lr-words-tile__pron"), null);
  toggle.checked = true;
  toggle.dispatchEvent(new container.ownerDocument.defaultView!.Event("change"));
  assert.equal(tile(container, "买单").querySelector(".lr-words-tile__pron")!.textContent, "mǎidān");
  assert.equal(tile(container, "刷卡").querySelector(".lr-words-tile__pron"), null, "none fetched, none shown");
});

test("filters show their counts, combine, and one Clear clears them", async () => {
  const { container } = await mounted();
  const count = (key: string) => chip(container, key).querySelector(".lr-words-chip__count")!.textContent;
  assert.equal(chip(container, "due").textContent!.startsWith("Due"), true);
  assert.equal(count("due"), "2", "the Due number of today's page, as a count on the filter");
  assert.equal(count("readsNotHeard"), "3");
  assert.equal(count("missed"), "2");
  assert.equal(count("pronunciation"), "4");
  assert.equal(chip(container, "pronunciation").querySelector(".lr-words-chip__sub")!.textContent, "· 1 out of date");
  assert.equal(container.querySelector(".lr-words-clear"), null, "nothing to clear");
  chip(container, "due").click();
  assert.equal(chip(container, "due").getAttribute("aria-pressed"), "true");
  assert.deepEqual(shownForms(container), ["买单", "不要辣"]);
  assert.equal(count("readsNotHeard"), "1", "counts follow the active filter");
  chip(container, "readsNotHeard").click();
  assert.deepEqual(shownForms(container), ["不要辣"]);
  assert.equal(container.querySelector(".lr-words-count")!.textContent, "1 of 7 words");
  (container.querySelector(".lr-words-clear") as HTMLButtonElement).click();
  assert.equal(shownForms(container).length, 7);
  assert.equal(chip(container, "due").getAttribute("aria-pressed"), "false");
});

test("a filter chip and Clear keep keyboard focus through the redraw, so a chip can be pressed twice from the keyboard", async () => {
  const { container, document } = await mounted();
  const active = trackFocus(document);
  chip(container, "due").focus();
  (active() as HTMLButtonElement).click();
  assert.ok(active() === chip(container, "due"), "focus on the redrawn Due chip"); // identity only: printing DOM nodes hangs
  assert.equal(chip(container, "due").getAttribute("aria-pressed"), "true");
  (active() as HTMLButtonElement).click();
  assert.ok(active() === chip(container, "due"));
  assert.equal(chip(container, "due").getAttribute("aria-pressed"), "false", "pressed twice");
  chip(container, "missed").click();
  (container.querySelector(".lr-words-clear") as HTMLButtonElement).focus();
  (active() as HTMLButtonElement).click();
  assert.equal(container.querySelector(".lr-words-clear"), null, "nothing left to clear");
  assert.ok(active() === chip(container, "due"), "Clear is gone, so focus goes to the first filter");
  for (const [control, value] of [["level", "none"], ["sort", "az"], ["language", "de"]] as const) {
    const trigger = select(container, control);
    trigger.focus();
    choose(trigger, value);
    assert.ok(active() === trigger && trigger === select(container, control), `${control} keeps its focus and anchor`);
  }
});

test("the Level filter lists seven levels with counts, Not assessed yet among them", async () => {
  const { container } = await mounted();
  const level = select(container, "level");
  assert.deepEqual(selectOptions(level), ["Level: any", "Not assessed yet (1)", "Not known (1)", "Says they know it (0)", "Recognises (1)", "Understands (0)", "Produces with help (2)", "Produces (2)"]);
  choose(level, "none");
  assert.deepEqual(shownForms(container), ["刷卡"]);
  assert.equal(select(container, "level").value, "none");
});

test("search and sort run in the page", async () => {
  const { container } = await mounted();
  change(container.querySelector('input[data-control="search"]') as HTMLInputElement, "maidan");
  assert.deepEqual(shownForms(container), ["买单"]);
  change(container.querySelector('input[data-control="search"]') as HTMLInputElement, "");
  choose(select(container, "sort"), "level");
  assert.equal(shownForms(container)[0], "刷卡", "never assessed comes first");
  assert.deepEqual(selectOptions(select(container, "sort")), ["Last seen", "Due date", "Level", "A to Z"]);
});

test("All languages groups the tiles under a heading per language; right-to-left text gets its direction", async () => {
  const { container } = await mounted();
  choose(select(container, "language"), "all");
  assert.deepEqual([...container.querySelectorAll(".lr-words-group__title")].map(n => n.firstChild!.textContent), ["Arabic", "Chinese", "German", "Russian"]);
  const arabic = tile(container, "كتب").querySelector(".lr-words-tile__form")!;
  assert.equal(arabic.getAttribute("lang"), "ar");
  assert.equal(arabic.getAttribute("dir"), "auto");
  assert.equal(container.querySelector(".lr-words-count")!.textContent, "10 words");
  assert.deepEqual(selectOptions(select(container, "language")), ["Arabic", "Chinese", "German", "Russian", "All languages"]);
});

test("the empty states: no words yet, and no words match with a Clear", async () => {
  const empty = await mounted(overview({ items: [], recentLanguage: null }));
  assert.equal(empty.container.querySelector(".lr-words-empty")!.textContent, NO_WORDS);
  const { container } = await mounted();
  change(container.querySelector('input[data-control="search"]') as HTMLInputElement, "nothing like this");
  assert.ok(container.querySelector(".lr-words-empty")!.textContent!.startsWith(NO_MATCH));
  (container.querySelector(".lr-words-empty .lr-words-clear") as HTMLButtonElement).click();
  assert.equal(shownForms(container).length, 7);
});

test("the page says words, never items", async () => {
  const { container } = await mounted();
  assert.ok(!/\bitems?\b/i.test(container.textContent!));
});

test("a change notification reloads the words and keeps the filters", async () => {
  let data = overview();
  const { container, deps } = await mounted(undefined, { overview: () => data });
  chip(container, "due").click();
  data = overview({ items: words().map(w => (w.form === "服务员" ? { ...w, dueNow: true } : w)) });
  deps.notify("changed");
  await flush();
  assert.deepEqual(shownForms(container), ["买单", "服务员", "不要辣"]);
});

test("the three dropdowns use native app widgets; the toolbar is one block and filters stay separate", async () => {
  const { container, controller } = await mounted();
  const toolbar = container.querySelector(".lr-words-toolbar")!;
  assert.equal(container.querySelectorAll("select").length, 0);
  assert.ok(toolbar.contains(select(container, "language")) && toolbar.contains(select(container, "sort")));
  assert.ok(!container.querySelector(".lr-words")!.contains(toolbar), "the Home top bar and body are separate");
  assert.ok(toolbar.querySelector('.lr-words-toolbar__language-icon svg[aria-hidden="true"]'));
  assert.ok(toolbar.querySelector('[data-control="search"]') && toolbar.querySelector('[data-control="pronunciation"]'));
  assert.ok(container.querySelector(".lr-words-chips")!.contains(select(container, "level")));
  controller.abort();
  assert.equal(container.querySelector(".lr-words"), null);
});
