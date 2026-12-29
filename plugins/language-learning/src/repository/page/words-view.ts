/** The repository's word page ("Words first"): a toolbar with the language, search, sort and the pronunciation
 * switch, the quick filters with their counts, and a grid of word tiles. Built from plain nodes; the host's
 * buttons where the page offers an action. */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { WordSpeech } from "./word-speech.ts";
import type { LadderBar } from "../backend.ts";
import {
  ALL, LEVEL_KEYS, NOT_ASSESSED_KEY, SORT_KEYS, anyFilter, cleared, filterCounts, initialState, isStale, openingLanguage, shownInOrder, wordGroups,
  type FilterKey, type SortKey, type WordGroup, type WordSummary, type WordsState,
} from "./words-model.ts";
import {
  ALL_LANGUAGES, CLEAR, FILTER_LABELS, LANGUAGE_LABEL, LEGEND_BARS, LEGEND_RULE, LEGEND_STALE, STATE_NAMES, STEP_NAMES, stepLabel, LEVEL_ANY, LEVEL_FILTER, LOADING, NOT_ASSESSED, NO_MATCH, NO_WORDS,
  LANGUAGE_COLUMNS, OPEN_MISS_MARK, PROCESSING_DETAILS, STATUS, lastRun, searchHint, SEARCH_LABEL, SHOW_PRONUNCIATION, SORT_LABEL, SORT_LABELS, STALE_MARK, TAGS, TRACK_NAMES, barLabel, outOfDateCount, shownCount, wordCount,
} from "./words-text.ts";
import { el, inLanguage, levelName, plainButton } from "./words-nodes.ts";
import { FILL, createWordPanel } from "./word-panel.ts";
import { createPronunciations } from "./words-pronunciation.ts";
import { mountPlayIcon, mountWordAudio, setUpSpeechLink, type WordSound } from "./word-sound.ts";

interface WordsStatus { running: boolean; waitingForModels: boolean; lastError: string | null; lastRunAt: string | null }
interface WordsLanguage { code: string; name: string; dueToday: number; chats: number; items: number; skipped: number }
/** What the overview handler returns. */
export interface WordsOverview {
  status: WordsStatus; languages: WordsLanguage[]; dueToday: number; items: WordSummary[];
  recentLanguage: string | null; pronunciationsNeeded: number;
}

/** What the page needs from the host. */
export interface WordsDeps {
  call<T>(method: string, input?: unknown): Promise<T>;
  ui: Pick<PluginFrontendContext["ui"], "mountButton">;
  app: Pick<PluginFrontendContext["app"], "openSession" | "openSettings">;
  onNotification(listener: (event: { topic: string; data?: unknown }) => void): () => void;
  onResync(listener: () => void): () => void;
  /** The speech player's slot and the repository's current speech snapshot. */
  sound?: WordSound & { speech: WordSpeech };
}

const SKELETON_TILES = 12;
/** Widgets whose keys are their own: fields, menus, dialogs and lists. */
const OTHER_WIDGETS = 'input, select, textarea, dialog, [contenteditable]:not([contenteditable="false"]), [role="menu"], [role="menubar"], [role="menuitem"], [role="listbox"], [role="option"], [role="combobox"], [role="dialog"], [role="alertdialog"], [role="textbox"], [role="tree"], [role="grid"], [role="slider"], [role="spinbutton"]';
/** The out-of-date mark: a circular arrow, drawn like the host's icons. */
const STALE_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/></svg>';

/** Selects the option of `select` with `value` (one place, so tests and browsers agree). */
function pick(select: HTMLSelectElement, value: string) {
  // Unselect the others first: some DOMs drop the selection when a later option is set to false.
  for (const option of select.options) if (option.value !== value) option.selected = false;
  for (const option of select.options) if (option.value === value) option.selected = true;
}
function option(document: Document, value: string, text: string): HTMLOptionElement {
  const node = el(document, "option", undefined, text);
  node.value = value;
  return node;
}

/** The width of `text` in the font of `select`, from a hidden probe beside it. */
function probeWidth(select: HTMLSelectElement, text: string): number {
  const document = select.ownerDocument;
  const probe = document.createElement("span");
  const style = document.defaultView?.getComputedStyle?.(select);
  probe.style.cssText = "position:absolute;visibility:hidden;white-space:pre;pointer-events:none";
  if (style) Object.assign(probe.style, { fontFamily: style.fontFamily, fontSize: style.fontSize, fontWeight: style.fontWeight, letterSpacing: style.letterSpacing });
  probe.textContent = text;
  (select.parentNode ?? document.body).appendChild(probe);
  const width = probe.getBoundingClientRect?.().width ?? 0;
  probe.remove();
  return width;
}
const cssSupports = (property: string, value: string) => typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports(property, value);
/** A menu as wide as the option chosen, like the chips beside it. `field-sizing: content` does it in the stylesheet;
 * where the browser lacks it, the chosen label is measured and set as the width. */
export function fitToSelected(select: HTMLSelectElement, seams: { supports?: typeof cssSupports; textWidth?: typeof probeWidth } = {}): void {
  if ((seams.supports ?? cssSupports)("field-sizing", "content")) return;
  const label = [...select.options].find(o => o.selected)?.textContent ?? select.options[0]?.textContent ?? "";
  const width = (seams.textWidth ?? probeWidth)(select, label);
  if (!width) return;
  // border-box: the width holds the padding (and room for the chevron) and the border.
  const style = select.ownerDocument.defaultView?.getComputedStyle?.(select);
  const px = (value: string | undefined) => Number.parseFloat(value ?? "") || 0;
  const extra = style ? px(style.paddingLeft) + px(style.paddingRight) + px(style.borderLeftWidth) + px(style.borderRightWidth) : 0;
  select.style.width = `${Math.ceil(width + extra)}px`;
}

/** Chrome rings a menu opened with the mouse as if by keyboard; this marks a mouse press so the stylesheet can drop the
 * ring, and a key press (or leaving the menu) brings it back, as for the chips. */
function quietMouseFocus(select: HTMLSelectElement): void {
  select.addEventListener("pointerdown", () => { select.dataset.pointer = "true"; });
  const reset = () => { delete select.dataset.pointer; };
  select.addEventListener("keydown", reset);
  select.addEventListener("blur", reset);
}

/** Each step of a tile's bar with its ability's name and state, easiest first. */
const stepLabels = (value: LadderBar) => value.steps.map(s => stepLabel(STEP_NAMES[s.form], STATE_NAMES[s.state]));

/** One track's bar: one step per ability, full when reliable, half when passed, empty with no pass; and a red mark on an
 * open miss. Each step's title names its ability and state. */
function ladderBar(document: Document, track: "written" | "heard", value: LadderBar): HTMLElement {
  const node = el(document, "span", "lr-words-bar");
  node.dataset.track = track;
  const labels = stepLabels(value);
  value.steps.forEach((s, i) => {
    const step = el(document, "i", "lr-words-bar__step");
    step.dataset.fill = FILL[s.state];
    step.title = labels[i]!;
    node.append(step);
  });
  if (value.openMiss) {
    const mark = el(document, "b", "lr-words-bar__miss");
    mark.title = OPEN_MISS_MARK;
    node.append(mark);
  }
  return node;
}

/** The tags a tile carries. */
export function tileTags(word: WordSummary): { key: string; text: string }[] {
  const tags: { key: string; text: string }[] = [];
  if (word.dueNow) tags.push(word.dueState === "overdue" ? { key: "overdue", text: TAGS.overdue } : { key: "due", text: TAGS.due });
  if (word.kind === "expression") tags.push({ key: "expression", text: TAGS.expression });
  if (word.said_unknown) tags.push({ key: "said-unknown", text: TAGS.saidUnknown });
  return tags;
}

function staleMark(document: Document): HTMLElement {
  const mark = el(document, "span", "lr-words-stale");
  mark.innerHTML = STALE_ICON;
  mark.title = STALE_MARK;
  mark.append(el(document, "span", "lr-words-sr", STALE_MARK));
  return mark;
}

interface TileOptions { showPronunciation: boolean; open: boolean; onOpen(): void }

/** The word, its meaning, the tags and two bars; never the level. The whole tile opens the word; the Play
 * slot sits beside the open button so a Play never opens the panel. */
function wordTile(document: Document, word: WordSummary, options: TileOptions): { tile: HTMLElement; open: HTMLButtonElement; play: HTMLElement } {
  const tile = el(document, "div", "lr-words-tile");
  tile.dataset.id = String(word.id);
  if (options.open) tile.dataset.open = "true";
  const open = el(document, "button", "lr-words-tile__open");
  open.type = "button";
  const tags = tileTags(word);
  const { written, heard } = word.bars;
  open.setAttribute("aria-label", [word.form, word.meaning, ...tags.map(t => t.text),
    barLabel(TRACK_NAMES.written, stepLabels(written), written.openMiss), barLabel(TRACK_NAMES.heard, stepLabels(heard), heard.openMiss)].filter(Boolean).join(", "));
  open.setAttribute("aria-expanded", String(options.open));
  open.addEventListener("click", options.onOpen);
  open.append(inLanguage(el(document, "span", "lr-words-tile__form", word.form), word.language));
  if (options.showPronunciation && word.pronunciations.length) {
    const line = el(document, "span", "lr-words-tile__pron");
    word.pronunciations.forEach((p, i) => {
      if (i) line.append(" / ");
      line.append(inLanguage(el(document, "bdi", undefined, p.pronunciation), word.language));
    });
    open.append(line);
  }
  open.append(el(document, "span", "lr-words-tile__meaning", word.meaning));
  const stale = isStale(word);
  if (tags.length || stale) {
    const row = el(document, "span", "lr-words-tile__tags");
    for (const tag of tags) {
      const node = el(document, "span", "lr-words-tag", tag.text);
      node.dataset.tag = tag.key;
      row.append(node);
    }
    if (stale) row.append(staleMark(document));
    open.append(row);
  }
  const tracks = el(document, "span", "lr-words-tracks");
  tracks.append(el(document, "span", "lr-words-tracks__name", TRACK_NAMES.written), ladderBar(document, "written", written),
    el(document, "span", "lr-words-tracks__name", TRACK_NAMES.heard), ladderBar(document, "heard", heard));
  open.append(tracks);
  const play = el(document, "span", "lr-words-tile__play");
  tile.append(open, play);
  return { tile, open, play };
}

/** The page: what the panel, pronunciation, Play and the status line add hooks into. */
interface WordsPage {
  /** The words on screen, in display order. */
  shown(): WordSummary[];
  /** The last overview, or null while loading. */
  data(): WordsOverview | null;
  /** Draws the filters and the grid again from the current state. */
  refresh(): void;
}

interface WordsHooks {
  /** A tile was clicked. */
  open?(word: WordSummary, tile: HTMLButtonElement): void;
  /** The id of the open word, for its tile's mark. */
  openId?(): number | null;
  /** Runs before the tiles are drawn again (the old tiles' players stop). */
  drawing?(): void;
  /** Fills a tile's Play slot. */
  tilePlay?(slot: HTMLElement, word: WordSummary): void;
  /** Runs after each draw of the grid. */
  drawn?(page: WordsPage): void;
  /** Runs after each load of the overview. */
  loaded?(data: WordsOverview): void;
}

/** Mounts the grid part of the page in `slots`: the toolbar, filters, legend and results. Returns the page. */
function mountWordsGrid(slots: { toolbar: HTMLElement; chips: HTMLElement; results: HTMLElement }, deps: WordsDeps, signal: AbortSignal, hooks: WordsHooks = {}) {
  const document = slots.toolbar.ownerDocument;
  let data: WordsOverview | null = null;
  let state: WordsState | null = null;
  let showPronunciation = false;
  let groups: WordGroup[] = [];
  let error: string | null = null;

  // ─── the toolbar, built once (the search box keeps its focus while the grid redraws) ───
  const language = el(document, "select", "lr-words-select");
  language.dataset.control = "language";
  language.setAttribute("aria-label", LANGUAGE_LABEL);
  quietMouseFocus(language);
  const searchBox = el(document, "label", "lr-words-search");
  const search = el(document, "input", "lr-words-search__input");
  search.type = "search";
  search.dataset.control = "search";
  search.placeholder = SEARCH_LABEL;
  search.setAttribute("aria-label", SEARCH_LABEL);
  search.autocomplete = "off";
  searchBox.append(search);
  const sort = el(document, "select", "lr-words-select");
  sort.dataset.control = "sort";
  sort.setAttribute("aria-label", SORT_LABEL);
  quietMouseFocus(sort);
  for (const key of SORT_KEYS) sort.append(option(document, key, SORT_LABELS[key]));
  const switchLabel = el(document, "label", "lr-words-switch");
  const toggle = el(document, "input");
  toggle.type = "checkbox";
  toggle.dataset.control = "pronunciation";
  toggle.checked = false;
  switchLabel.append(toggle, SHOW_PRONUNCIATION);
  const bar = el(document, "div", "lr-words-toolbar");
  bar.append(language, searchBox, sort, switchLabel);
  // The hint follows the language filter.
  const hint = el(document, "p", "lr-words-hint", searchHint(""));
  slots.toolbar.append(bar, hint);

  const update = (change: (s: WordsState) => WordsState) => { if (state) { state = change(state); draw(); } };
  language.addEventListener("change", () => { fitToSelected(language); update(s => ({ ...s, language: language.value })); });
  search.addEventListener("input", () => update(s => ({ ...s, query: search.value })));
  sort.addEventListener("change", () => { fitToSelected(sort); update(s => ({ ...s, sort: sort.value as SortKey })); });
  toggle.addEventListener("change", () => { showPronunciation = toggle.checked; draw(); });

  const names = () => new Map((data?.languages ?? []).map(l => [l.code, l.name]));
  const nameOf = (code: string) => names().get(code) ?? code;

  function drawLanguages(): void {
    if (!data || !state) return;
    const codes = [...new Set([...data.languages.map(l => l.code), ...data.items.map(i => i.language)])].sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
    language.replaceChildren(...codes.map(code => option(document, code, nameOf(code))), option(document, ALL, ALL_LANGUAGES));
    pick(language, state.language);
    fitToSelected(language);
    fitToSelected(sort);
  }

  function clear(): void {
    update(cleared);
    search.value = "";
  }

  function drawChips(): void {
    if (!data || !state) { slots.chips.replaceChildren(); return; }
    const counts = filterCounts(data.items, state);
    const nodes: HTMLElement[] = [];
    const chip = (key: FilterKey) => {
      const node = el(document, "button", "lr-words-chip");
      node.type = "button";
      node.dataset.filter = key;
      node.setAttribute("aria-pressed", String(state!.filters[key]));
      node.append(FILTER_LABELS[key], " ", el(document, "span", "lr-words-chip__count", String(counts.filters[key])));
      if (key === "pronunciation" && counts.outOfDate) node.append(" ", el(document, "span", "lr-words-chip__sub", outOfDateCount(counts.outOfDate)));
      node.addEventListener("click", () => update(s => ({ ...s, filters: { ...s.filters, [key]: !s.filters[key] } })));
      return node;
    };
    nodes.push(chip("due"), chip("readsNotHeard"), chip("missed"));
    const level = el(document, "select", "lr-words-chip lr-words-chip--select");
    level.dataset.control = "level";
    level.setAttribute("aria-label", LEVEL_FILTER);
    quietMouseFocus(level);
    level.dataset.on = String(!!state.level);
    level.append(option(document, "", LEVEL_ANY));
    for (const key of LEVEL_KEYS) level.append(option(document, key, `${key === NOT_ASSESSED_KEY ? NOT_ASSESSED : levelName(key)} (${counts.levels[key] ?? 0})`));
    pick(level, state.level);
    level.addEventListener("change", () => update(s => ({ ...s, level: level.value })));
    nodes.push(level, chip("pronunciation"));
    if (anyFilter(state)) nodes.push(plainButton(document, "lr-words-clear", CLEAR, clear));
    slots.chips.replaceChildren(...nodes);
    fitToSelected(level);
  }

  function drawResults(): void {
    const results = slots.results;
    // Every path below replaces the tiles: their players stop, and until new ones are drawn no word is on screen.
    hooks.drawing?.();
    groups = [];
    if (error !== null) { results.removeAttribute("aria-busy"); results.replaceChildren(el(document, "p", "lr-error", error)); return; }
    if (!data || !state) {
      results.setAttribute("aria-busy", "true");
      const grid = el(document, "div", "lr-words-grid");
      for (let i = 0; i < SKELETON_TILES; i++) grid.append(el(document, "div", "lr-words-skeleton"));
      results.replaceChildren(el(document, "span", "lr-words-sr", LOADING), grid);
      return;
    }
    results.removeAttribute("aria-busy");
    if (!data.items.length) { results.replaceChildren(el(document, "div", "lr-words-empty", NO_WORDS)); return; }
    const current = state;
    groups = wordGroups(data.items, current, names());
    if (!groups.length) {
      const empty = el(document, "div", "lr-words-empty", `${NO_MATCH} `);
      empty.append(plainButton(document, "lr-words-clear", CLEAR, clear));
      results.replaceChildren(empty);
      return;
    }
    const total = data.items.filter(w => current.language === ALL || w.language === current.language).length;
    const nodes: HTMLElement[] = [el(document, "p", "lr-words-count", shownCount(shownInOrder(groups).length, total))];
    const openId = hooks.openId?.() ?? null;
    const grid = (list: WordSummary[]) => {
      const node = el(document, "div", "lr-words-grid");
      for (const word of list) {
        const { tile, open, play } = wordTile(document, word, { showPronunciation, open: word.id === openId, onOpen: () => hooks.open?.(word, open) });
        hooks.tilePlay?.(play, word);
        node.append(tile);
      }
      return node;
    };
    if (current.language !== ALL) nodes.push(grid(groups[0]!.words));
    else for (const group of groups) {
      const section = el(document, "section", "lr-words-group");
      const title = el(document, "h3", "lr-words-group__title", nameOf(group.language));
      title.append(" ", el(document, "span", "lr-words-group__count", wordCount(group.words.length)));
      section.append(title, grid(group.words));
      nodes.push(section);
    }
    results.replaceChildren(...nodes);
  }

  const page: WordsPage = { shown: () => shownInOrder(groups), data: () => data, refresh: () => draw() };
  /** The filters are built again on each change: keyboard focus on one of them, or on a Clear, goes to the same filter
   * after the redraw, or to the first filter when that control is gone. */
  function focusedFilter(): string | null {
    const active = document.activeElement as HTMLElement | null;
    if (!active || active === document.body) return null;
    if (slots.chips.contains(active)) {
      if (active.dataset.filter) return `[data-filter="${active.dataset.filter}"]`;
      if (active.dataset.control) return `[data-control="${active.dataset.control}"]`;
      return ".lr-words-chip";
    }
    return slots.results.contains(active) && active.classList.contains("lr-words-clear") ? ".lr-words-chip" : null;
  }
  function draw(): void {
    hint.textContent = searchHint(state?.language ?? "");
    const focus = focusedFilter();
    // A menu chosen with the mouse stays without a ring once it is drawn again.
    const pointer = (document.activeElement as HTMLElement | null)?.dataset?.pointer;
    drawChips();
    drawResults();
    if (focus) {
      const next = (slots.chips.querySelector(focus) ?? slots.chips.querySelector(".lr-words-chip")) as HTMLElement | null;
      if (next && pointer) next.dataset.pointer = pointer;
      next?.focus();
    }
    hooks.drawn?.(page);
  }

  let ticket = 0;
  async function load(): Promise<void> {
    const mine = ++ticket;
    try {
      const next = await deps.call<WordsOverview>("overview", { language: null });
      if (signal.aborted || mine !== ticket) return;
      data = next;
      error = null;
      // The first load opens on the most recent session's language; later loads keep the learner's choice.
      state ??= initialState(openingLanguage(next.recentLanguage));
      drawLanguages();
      hooks.loaded?.(next);
      draw();
    } catch (failure) {
      if (signal.aborted || mine !== ticket) return;
      error = failure instanceof Error ? failure.message : String(failure);
      draw();
    }
  }
  draw();
  void load();
  return { ...page, load };
}

/** Mounts the word page in `container`: the toolbar, the filters, the grid and the side panel. */
export function mountWordsView(container: HTMLElement, signal: AbortSignal, deps: WordsDeps): void {
  const document = container.ownerDocument;
  const root = el(document, "div", "lr-words");
  const main = el(document, "div", "lr-words__main");
  const side = el(document, "div", "lr-words__side");
  const toolbar = el(document, "div"), chips = el(document, "div", "lr-words-chips"), legend = el(document, "div", "lr-words-legend"), results = el(document, "div", "lr-words-results");
  // A click on the grid's empty space keeps focus in the view, so the panel's keys keep working.
  results.tabIndex = -1;
  const many = el(document, "div", "lr-words-many-slot");
  // The status line and Process now at the top, small; the Languages table folded at the bottom.
  const head = el(document, "div", "lr-words-head");
  const status = el(document, "p", "lr-words-status"), problem = el(document, "p", "lr-error"), processSlot = el(document, "span", "lr-words-head__process");
  head.append(status, processSlot, problem);
  const processing = el(document, "details", "lr-words-processing");
  processing.append(el(document, "summary", undefined, PROCESSING_DETAILS));
  const processingBody = el(document, "div", "lr-words-processing__body");
  processing.append(processingBody);
  const sample = el(document, "span", "lr-words-legend__item");
  // A sample: reliable, passed, then two with no pass, and the red mark.
  const example = ladderBar(document, "written", { steps: [{ form: "read_pick", state: "reliable" }, { form: "write_cued", state: "passed" },
    { form: "write_free", state: "not_tested" }, { form: "own_sentence", state: "not_tested" }], tested: true, openMiss: true });
  example.setAttribute("aria-hidden", "true");
  sample.append(example, ` ${LEGEND_BARS}`);
  const stale = el(document, "span", "lr-words-legend__item");
  stale.append(staleMark(document), ` ${LEGEND_STALE}`);
  legend.append(sample, stale);
  const rule = el(document, "p", "lr-words-rule", LEGEND_RULE);
  main.append(head, toolbar, chips, legend, rule, many, results, processing);
  root.append(main, side);
  container.append(root);
  const tileButton = (id: number) => results.querySelector(`.lr-words-tile[data-id="${id}"] .lr-words-tile__open`) as HTMLButtonElement | null;
  const sound = deps.sound;
  const voice = (language: string) => sound ? sound.speech.voice(language) : null;
  let tileAudio = new AbortController(), quoteAudio = new AbortController();
  let wordAudio: { key: string; stop?: () => void } | undefined;
  const tileSlots = new Map<HTMLElement, { word: WordSummary; stop?: () => void }>();
  const drawTilePlay = (slot: HTMLElement, tile: { word: WordSummary; stop?: () => void }) => {
    tile.stop?.();
    const { language, form } = tile.word;
    const selection = voice(language);
    tile.stop = sound && selection ? mountPlayIcon(slot, sound, form, sound.speech.clip(form, language, selection), tileAudio.signal, true) : undefined;
  };
  const pronunciations = createPronunciations({ call: deps.call, changed: () => void grid.load(), signal,
    canPlay: language => !!voice(language) });
  const panel = createWordPanel(side, {
    pronunciation: pronunciations.section,
    hearingReady: language => voice(language) !== null,
    wordPlay: (slot, word) => {
      quoteAudio.abort(); // Those buttons live in the details that are being redrawn.
      quoteAudio = new AbortController();
      const selection = voice(word.language);
      const clip = sound && selection ? sound.speech.clip(word.form, word.language, selection) : undefined;
      // Requests are shared by speech identity; the panel itself belongs to one record as well.
      const key = JSON.stringify([word.id, clip?.key ?? (selection === null ? "not ready" : "waiting")]);
      if (wordAudio?.key === key) return;
      wordAudio?.stop?.();
      slot.replaceChildren();
      wordAudio = { key };
      if (sound && clip) wordAudio.stop = mountWordAudio(slot, sound, clip, word.form, signal);
      else if (selection === null) setUpSpeechLink(slot, () => deps.app.openSettings());
    },
    languageName: code => grid.data()?.languages.find(l => l.code === code)?.name ?? code,
    quotePlay: (slot, text, language) => {
      const selection = voice(language);
      if (sound && selection) mountPlayIcon(slot, sound, text, sound.speech.clip(text, language, selection), quoteAudio.signal, false);
    },
    call: deps.call, app: deps.app,
    shown: () => grid.shown(),
    tileButton,
    changed: () => {
      if (panel.openId() === null) {
        wordAudio?.stop?.();
        wordAudio = undefined;
        quoteAudio.abort();
        root.removeAttribute("data-panel");
      } else root.dataset.panel = "open";
      grid.refresh();
    },
  });
  const grid = mountWordsGrid({ toolbar, chips, results }, deps, signal, {
    open: word => { void panel.open(word); },
    openId: () => panel.openId(),
    drawing: () => { tileAudio.abort(); tileSlots.clear(); tileAudio = new AbortController(); },
    tilePlay: (slot, word) => {
      const tile = { word };
      tileSlots.set(slot, tile);
      drawTilePlay(slot, tile);
    },
    drawn: page => {
      panel.position();
      const names = new Map((page.data()?.languages ?? []).map(l => [l.code, l.name]));
      pronunciations.bar(many, page.data() ? page.shown() : [], code => names.get(code) ?? code);
    },
    loaded: data => { panel.refresh(data.items); drawHead(data); },
  });
  /** What the last "Process now" said when it could not run everything, until the next press. */
  let notice: string | null = null, busy = false, last: WordsOverview | null = null;
  const processProps = (running: boolean) => ({ label: running ? STATUS.processing : STATUS.process, disabled: running, size: "sm" as const, variant: "outline" as const,
    onClick: async () => {
      busy = true; notice = null;
      if (last) drawHead(last);
      try { notice = (await deps.call<{ notice?: string | null }>("process-now"))?.notice ?? null; }
      catch (failure) { notice = failure instanceof Error ? failure.message : String(failure); }
      finally { busy = false; void grid.load(); }
    } });
  const processButton = deps.ui.mountButton(processSlot, processProps(false), { signal });
  function drawHead(data: WordsOverview): void {
    last = data;
    const running = busy || data.status.running;
    status.textContent = running ? STATUS.running : notice ?? (data.status.waitingForModels ? STATUS.waiting :
      data.status.lastRunAt ? lastRun(new Date(data.status.lastRunAt).toLocaleString()) : STATUS.notRun);
    problem.textContent = data.status.lastError ?? "";
    problem.hidden = !data.status.lastError;
    processButton.update(processProps(running));
    const table = el(document, "table", "lr-table");
    const headRow = el(document, "tr");
    for (const title of LANGUAGE_COLUMNS) headRow.append(el(document, "th", undefined, title));
    const thead = el(document, "thead"), tbody = el(document, "tbody");
    thead.append(headRow);
    // In the language menu's order: by name.
    for (const l of [...data.languages].sort((a, b) => a.name.localeCompare(b.name))) {
      const row = el(document, "tr");
      const words = data.items.filter(i => i.language === l.code);
      for (const cell of [l.name, String(l.chats), String(words.length), String(words.filter(w => w.dueNow).length), String(l.skipped)]) row.append(el(document, "td", undefined, cell));
      tbody.append(row);
    }
    table.append(thead, tbody);
    const wrap = el(document, "div", "lr-table-wrap");
    wrap.append(table);
    processingBody.replaceChildren(wrap);
  }
  // Esc closes the panel; up and down arrows step through the tiles. Only for keys pressed in this view (the grid
  // or the panel), not in another widget inside it, and not once someone else handled them: the host's keys stay its own.
  const keys = (event: Event) => {
    if (panel.openId() === null || event.defaultPrevented) return;
    const { key, target } = event as KeyboardEvent;
    if (!(target instanceof Object && "closest" in target) || !root.contains(target as unknown as Node)) return;
    const widget = (target as Element).closest(OTHER_WIDGETS);
    if (widget && root.contains(widget)) return;
    if (key === "Escape") { event.preventDefault(); panel.close(); }
    else if (key === "ArrowDown" || key === "ArrowUp") { event.preventDefault(); panel.step(key === "ArrowDown" ? 1 : -1); }
  };
  document.addEventListener("keydown", keys);
  const offNote = deps.onNotification(event => {
    if (event.topic === "changed") void grid.load();
  });
  const offSpeech = sound?.speech.subscribe(changed => {
    // A settings update only replaces controls whose audio actually changed. Data and filter redraws still rebuild the grid.
    for (const [slot, tile] of tileSlots) if (changed(tile.word.language)) drawTilePlay(slot, tile);
    const language = panel.openLanguage();
    if (language && changed(language)) panel.redraw();
  });
  const offSync = deps.onResync(() => void grid.load());
  signal.addEventListener("abort", () => { offNote(); offSpeech?.(); offSync(); panel.dispose(); document.removeEventListener("keydown", keys); tileAudio.abort(); quoteAudio.abort(); wordAudio?.stop?.(); root.remove(); }, { once: true });
}
