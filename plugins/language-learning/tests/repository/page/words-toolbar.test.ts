import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { activate } from "../../../src/repository/main.ts";
import { change, choose, fakeDeps, flush, newDocument, overview, press, select, trackFocus } from "../words-dom.ts";

async function rig(t: TestContext, watchWidth = false) {
  const document = newDocument();
  const active = trackFocus(document);
  let resize: ((width: number) => void) | undefined;
  if (watchWidth) {
    const view = document.defaultView!;
    const previous = Object.getOwnPropertyDescriptor(view, "ResizeObserver");
    const Observer = class {
      constructor(callback: (entries: { contentRect: { width: number } }[]) => void) {
        resize = width => callback([{ contentRect: { width } }]);
      }
      observe() {}
      disconnect() { resize = undefined; }
    };
    Object.defineProperty(view, "ResizeObserver", { configurable: true, value: Observer });
    t.after(() => { if (previous) Object.defineProperty(view, "ResizeObserver", previous); else Reflect.deleteProperty(view, "ResizeObserver"); });
  }
  const top = document.createElement("div"), body = document.createElement("div");
  document.body.append(top, body);
  const data = overview();
  const deps = fakeDeps(document, { overview: () => data });
  let record!: Parameters<PluginFrontendContext["registerRecordView"]>[0];
  await activate({ ...deps, cleanup() {}, registerRecordView: (view: typeof record) => { record = view; return () => {}; } } as unknown as PluginFrontendContext);
  function mount(part: "top" | "body") {
    const life = new AbortController();
    t.after(() => life.abort());
    if (part === "top") record.mountTopBar!(top, life.signal);
    else record.mount(body, life.signal);
    return () => life.abort();
  }
  return { document, top, body, mount, active, deps, data, resize: (width: number) => resize!(width) };
}
const search = (node: ParentNode) => node.querySelector<HTMLInputElement>('[data-control="search"]')!;
const pronunciation = (node: ParentNode) => node.querySelector<HTMLInputElement>('[data-control="pronunciation"]')!;
const setPronunciation = (input: HTMLInputElement, checked: boolean) => {
  input.checked = checked;
  input.dispatchEvent(new input.ownerDocument.defaultView!.Event("change"));
};
const words = (node: HTMLElement) => [...node.querySelectorAll(".lr-words-tile__form")].map(form => form.textContent);
const clear = (node: ParentNode) => node.querySelector<HTMLButtonElement>(".lr-words-chips .lr-words-clear")!;
const popover = (doc: Document) => doc.querySelector<HTMLElement>('[role="dialog"][aria-label="Word controls"]');
const overflow = (top: ParentNode) => top.querySelector<HTMLButtonElement>('.lr-words-toolbar__overflow:not([hidden]) button[aria-label="Word controls"]');

test("the top bar can mount first and the body reads its search, sort and pronunciation when it arrives", async t => {
  const page = await rig(t);
  const stopTop = page.mount("top");
  change(search(page.top), "maidan");
  choose(select(page.top, "sort"), "az");
  setPronunciation(pronunciation(page.top), true);
  assert.equal(select(page.top, "language").disabled, true, "languages are not loaded until the body reads them");
  page.mount("body");
  await flush();
  assert.equal(select(page.top, "language").value, "zh");
  assert.deepEqual(words(page.body), ["买单"]);
  assert.equal(page.body.querySelector(".lr-words-tile__pron")?.textContent, "mǎidān");
  assert.ok(page.body.querySelector(".lr-words-chips [data-control='level']"));
  assert.ok(!search(page.body), "the body doesn't mirror the top bar");
  stopTop();
  page.deps.notify("changed");
  await flush();
  assert.deepEqual(words(page.body), ["买单"], "the body keeps working if the bar expires");
  clear(page.body).click();
  assert.equal(words(page.body).length, 7);
});

test("the body can mount first, then the separate bar reads its options; a new visit starts fresh", async t => {
  const page = await rig(t);
  const stopBody = page.mount("body");
  await flush();
  assert.equal(words(page.body).length, 7, "no top bar is needed to show the words");
  const stopTop = page.mount("top");
  assert.equal(select(page.top, "language").value, "zh");
  choose(select(page.top, "language"), "de");
  choose(select(page.top, "sort"), "due");
  setPronunciation(pronunciation(page.top), true);
  change(search(page.top), "vorfall");
  assert.deepEqual(words(page.body), ["Vorfall"]);
  stopBody();
  assert.equal(search(page.top).value, "vorfall", "body expiry does not dispose its separate bar");
  assert.equal(page.body.querySelector(".lr-words"), null);
  stopTop();
  assert.equal(page.top.querySelector(".lr-words-toolbar"), null);
  page.mount("top");
  page.mount("body");
  await flush();
  assert.equal(search(page.top).value, "");
  assert.equal(select(page.top, "language").value, "zh");
  assert.equal(select(page.top, "sort").value, "seen");
  assert.equal(pronunciation(page.top).checked, false);
  assert.equal(words(page.body).length, 7);
});

test("Clear empties the pills, the level and the search, and keeps the language and the sort", async t => {
  const page = await rig(t);
  page.mount("body");
  page.mount("top");
  await flush();
  const all = words(page.body).length;
  choose(select(page.top, "sort"), "az");
  page.body.querySelector<HTMLButtonElement>(".lr-words-chip")!.click();
  choose(select(page.body, "level"), "produces");
  change(search(page.top), "mai");
  clear(page.body).click();
  assert.ok([...page.body.querySelectorAll(".lr-words-chip")].every(chip => chip.getAttribute("aria-pressed") !== "true"));
  assert.equal(select(page.body, "level").value, "");
  assert.equal(search(page.top).value, "");
  assert.equal(select(page.top, "language").value, "zh");
  assert.equal(select(page.top, "sort").value, "az");
  assert.equal(words(page.body).length, all);
});

test("a body reload updates language options without rewriting, moving or unfocusing the top-bar search", async t => {
  const page = await rig(t);
  page.mount("body");
  page.mount("top");
  await flush();
  const input = search(page.top);
  input.focus();
  change(input, "maidan");
  let writes = 0;
  Object.defineProperty(input, "value", { get: () => "maidan", set: () => { writes++; } });
  page.data.languages.push({ code: "fr", name: "French", dueToday: 0, chats: 0, items: 0, skipped: 0 });
  page.deps.notify("changed");
  await flush();
  assert.ok(input === search(page.top) && page.active() === input);
  assert.equal(writes, 0, "search's caret is left alone");
  choose(select(page.top, "language"), "fr");
  assert.equal(words(page.body).length, 0);
});

test("narrow overflow moves focus, keeps all choices, and search-only results still have Clear after closing", async t => {
  const page = await rig(t, true);
  page.mount("body");
  page.mount("top");
  await flush();
  page.resize(168);
  const input = search(page.top);
  assert.ok(input && !overflow(page.top));
  change(input, "maidan");
  input.focus();
  page.resize(167);
  const button = overflow(page.top)!;
  assert.ok(button && page.active() === button, "shrinking hands focus to the app button");
  assert.equal(search(page.top), null, "there are no hidden copies of the four fields");
  button.click();
  let popup = popover(page.document)!;
  assert.equal(search(popup).value, "maidan");
  assert.ok(page.active() === search(popup));
  change(search(popup), "waiter");
  assert.deepEqual(words(page.body), ["服务员"]);
  press(search(popup), "Escape");
  assert.equal(popover(page.document), null);
  assert.ok(page.active() === button);
  assert.ok(clear(page.body), "the learner can see and clear a search with no pills toggled");
  assert.ok([...page.body.querySelectorAll(".lr-words-chip")].every(chip => chip.getAttribute("aria-pressed") === "false"));
  clear(page.body).click();
  assert.equal(words(page.body).length, 7);
  button.click();
  popup = popover(page.document)!;
  assert.equal(search(popup).value, "", "Clear works while its search box is unmounted");
  choose(select(popup, "language"), "all");
  choose(select(popup, "sort"), "az");
  setPronunciation(pronunciation(popup), true);
  change(search(popup), "maidan");
  select(popup, "sort").focus();
  page.resize(168);
  assert.equal(popover(page.document), null);
  assert.equal(overflow(page.top), null);
  assert.ok(page.active() === select(page.top, "sort"), "widening returns focus to the same control");
  assert.equal(select(page.top, "language").value, "all");
  assert.equal(select(page.top, "sort").value, "az");
  assert.equal(pronunciation(page.top).checked, true);
  assert.equal(search(page.top).value, "maidan");
  assert.deepEqual(words(page.body), ["买单"]);
});

test("widening uses the select's menu anchor to restore focus even when focus is in a portalled menu", async t => {
  const page = await rig(t, true);
  page.mount("body");
  page.mount("top");
  await flush();
  page.resize(100);
  overflow(page.top)!.click();
  const popup = popover(page.document)!;
  const menu = page.document.createElement("div");
  menu.id = "language-options";
  menu.setAttribute("role", "menu");
  page.document.body.append(menu);
  select(popup, "language").setAttribute("aria-controls", menu.id);
  menu.focus();
  page.resize(300);
  assert.ok(page.active() === select(page.top, "language"));
  assert.equal(popover(page.document), null);
});
