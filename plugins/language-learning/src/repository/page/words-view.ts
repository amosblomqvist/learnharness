/** The repository's word page ("Words first"): a toolbar with the language, search, sort and the pronunciation
 * switch, the quick filters with their counts, and a grid of word tiles. Built from plain nodes; the host's
 * buttons where the page offers an action. */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { WordSpeech } from "./word-speech.ts";
import type { LadderBar } from "../backend.ts";
import {
  ALL, LEVEL_KEYS, NOT_ASSESSED_KEY, anyFilter, filterCounts, initialState, isStale, openingLanguage, shownInOrder, wordGroups,
  type FilterKey, type WordGroup, type WordSummary, type WordsState,
} from "./words-model.ts";
import {
  CLEAR, FILTER_LABELS, STATE_NAMES, STEP_NAMES, stepLabel, LEVEL_ANY, LEVEL_FILTER, LOADING, NOT_ASSESSED, NO_MATCH, NO_WORDS,
  OPEN_MISS_MARK, STATUS, STALE_MARK, TAGS, TRACK_NAMES, barLabel, outOfDateCount, shownCount, wordCount,
} from "./words-text.ts";
import { el, inLanguage, levelName, plainButton, pronunciationLine } from "./words-nodes.ts";
import type { WordsControls } from "./words-toolbar.ts";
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
  ui: Pick<PluginFrontendContext["ui"], "mountButton" | "mountSelect" | "mountDisclosure" | "mountScrollArea">;
  app: Pick<PluginFrontendContext["app"], "openSession" | "openSettings">;
  onNotification(listener: (event: { topic: string; data?: unknown }) => void): () => void;
  onResync(listener: () => void): () => void;
  /** The speech player's slot and the repository's current speech snapshot. */
  sound?: WordSound & { speech: WordSpeech };
}

const SKELETON_TILES = 12;
/** Widgets whose keys are their own: fields, menus, dialogs and lists. */
const OTHER_WIDGETS = 'input, select, textarea, dialog, [contenteditable]:not([contenteditable="false"]), [aria-haspopup="menu"], [role="menu"], [role="menubar"], [role="menuitem"], [role="listbox"], [role="option"], [role="combobox"], [role="dialog"], [role="alertdialog"], [role="textbox"], [role="tree"], [role="grid"], [role="slider"], [role="spinbutton"]';
/** The out-of-date mark: a circular arrow, drawn like the host's icons. */
const STALE_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/></svg>';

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
const TILE_CONTROLS = { open: ".lr-words-tile__open", play: ".lr-words-tile__play button" } as const;
type TileControl = keyof typeof TILE_CONTROLS;

/** The word, its meaning, the tags and two bars; never the level. The whole tile opens the word; the Play
 * slot sits beside the open button so a Play never opens the panel. */
function wordTile(document: Document, word: WordSummary, options: TileOptions): { tile: HTMLElement; open: HTMLButtonElement; play: HTMLElement } {
  const tile = el(document, "div", "lr-words-tile");
  tile.dataset.id = String(word.id);
  if (options.open) tile.dataset.open = "true";
  const open = el(document, "button", "lr-words-tile__open");
  open.type = "button";
  const tags = tileTags(word);
  const stale = isStale(word);
  const { written, heard } = word.bars;
  open.setAttribute("aria-label", [word.form, word.meaning, ...tags.map(t => t.text), stale ? STALE_MARK : "",
    barLabel(TRACK_NAMES.written, stepLabels(written), written.openMiss), barLabel(TRACK_NAMES.heard, stepLabels(heard), heard.openMiss)].filter(Boolean).join(", "));
  open.setAttribute("aria-expanded", String(options.open));
  open.addEventListener("click", options.onOpen);
  open.append(inLanguage(el(document, "span", "lr-words-tile__form", word.form), word.language));
  if (options.showPronunciation && word.pronunciations.length) open.append(pronunciationLine(document, "lr-words-tile__pron", word.language, word.pronunciations));
  open.append(el(document, "span", "lr-words-tile__meaning", word.meaning));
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
  drawn?(): void;
  pronunciationChanged?(show: boolean): void;
  /** Runs after each load of the overview. */
  loaded?(data: WordsOverview): void;
}

/** Mounts the filters and grid without needing the top bar to be present. */
function mountWordsGrid(slots: { chips: HTMLElement; count: HTMLElement; results: HTMLElement }, deps: WordsDeps, signal: AbortSignal, controls: WordsControls, hooks: WordsHooks = {}) {
  const document = slots.results.ownerDocument;
  let data: WordsOverview | null = null;
  let local: Pick<WordsState, "filters" | "level"> = initialState(ALL);
  let groups: WordGroup[] = [];
  let error: string | null = null;

  const currentState = (): WordsState => ({ ...local, ...controls.get() });
  const update = (change: (state: typeof local) => typeof local) => { local = change(local); draw(); };
  const names = () => new Map((data?.languages ?? []).map(l => [l.code, l.name]));
  const nameOf = (code: string) => names().get(code) ?? code;

  function clear(): void {
    local = initialState(ALL);
    if (!controls.update({ query: "" })) draw();
  }

  // Mutate counts and pressed states in place. In particular never move the menu's anchor while it owns focus.
  const staleCount = el(document, "span", "lr-words-chip__sub");
  const chip = (key: FilterKey) => {
    const node = el(document, "button", "lr-words-chip");
    node.type = "button";
    node.dataset.filter = key;
    const count = el(document, "span", "lr-words-chip__count");
    node.append(FILTER_LABELS[key], " ", count);
    if (key === "pronunciation") node.append(" ", staleCount);
    node.addEventListener("click", () => update(s => ({ ...s, filters: { ...s.filters, [key]: !s.filters[key] } })), { signal });
    return { key, node, count };
  };
  const chips = [chip("due"), chip("readsNotHeard"), chip("missed"), chip("pronunciation")];
  const levelSlot = el(document, "div", "lr-words-menu");
  levelSlot.dataset.control = "level";
  const clearButton = plainButton(document, "lr-words-clear", CLEAR, clear);
  const anyLevel = { value: "", label: LEVEL_ANY };
  slots.chips.hidden = true;
  slots.chips.append(...chips.map(chip => chip.node), levelSlot, clearButton);
  const level = deps.ui.mountSelect(levelSlot, { label: LEVEL_FILTER, value: "", options: [anyLevel], disabled: true,
    onChange: level => update(s => ({ ...s, level })) }, { signal });

  function tileButton(id: number, control: TileControl = "open"): HTMLButtonElement | null {
    return slots.results.querySelector(`.lr-words-tile[data-id="${id}"] ${TILE_CONTROLS[control]}`);
  }
  function focusTile(id: number, control: TileControl = "open", options?: FocusOptions): void {
    (tileButton(id, control) ?? tileButton(id) ?? slots.results.querySelector<HTMLButtonElement>(TILE_CONTROLS.open) ?? chips[0]!.node).focus(options);
  }

  function drawControls(): void {
    if (!data) return;
    const state = currentState();
    const counts = filterCounts(data.items, state);
    for (const { key, node, count } of chips) {
      node.setAttribute("aria-pressed", String(state.filters[key]));
      count.textContent = String(counts.filters[key]);
    }
    staleCount.textContent = counts.outOfDate ? outOfDateCount(counts.outOfDate) : "";
    levelSlot.toggleAttribute("data-active", !!state.level);
    level.update({ value: state.level, disabled: false, options: [anyLevel, ...LEVEL_KEYS.map(value => ({ value,
      label: `${value === NOT_ASSESSED_KEY ? NOT_ASSESSED : levelName(value)} (${counts.levels[value] ?? 0})`,
    }))] });
    if (anyFilter(state)) { if (!slots.chips.contains(clearButton)) slots.chips.append(clearButton); }
    else clearButton.remove();
    slots.chips.hidden = false;
  }

  function drawResults(): void {
    const results = slots.results;
    // Every path below replaces the tiles: their players stop, and until new ones are drawn no word is on screen.
    hooks.drawing?.();
    groups = [];
    slots.count.textContent = "";
    if (error !== null) { results.removeAttribute("aria-busy"); results.replaceChildren(el(document, "p", "lr-error", error)); return; }
    if (!data) {
      results.setAttribute("aria-busy", "true");
      const grid = el(document, "div", "lr-words-grid");
      for (let i = 0; i < SKELETON_TILES; i++) grid.append(el(document, "div", "lr-words-skeleton"));
      results.replaceChildren(el(document, "span", "lr-words-sr", LOADING), grid);
      return;
    }
    results.removeAttribute("aria-busy");
    const current = currentState();
    const showPronunciation = controls.get().pronunciation;
    groups = wordGroups(data.items, current, names());
    const total = data.items.filter(w => current.language === ALL || w.language === current.language).length;
    slots.count.textContent = shownCount(shownInOrder(groups).length, total);
    if (!data.items.length) { results.replaceChildren(el(document, "div", "lr-words-empty", NO_WORDS)); return; }
    if (!groups.length) {
      const empty = el(document, "div", "lr-words-empty", `${NO_MATCH} `);
      empty.append(plainButton(document, "lr-words-clear", CLEAR, clear));
      results.replaceChildren(empty);
      return;
    }
    const nodes: HTMLElement[] = [];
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
  function draw(): void {
    const active = document.activeElement;
    const focusedClear = active?.classList.contains("lr-words-clear") && (slots.chips.contains(active) || slots.results.contains(active));
    const control = active?.matches(TILE_CONTROLS.play) ? "play" : active?.matches(TILE_CONTROLS.open) ? "open" : null;
    const tileId = control && slots.results.contains(active) ? active?.closest<HTMLElement>(".lr-words-tile")?.dataset.id : undefined;
    drawControls();
    drawResults();
    if (focusedClear && !document.contains(active)) chips[0]!.node.focus();
    else if (tileId !== undefined && control && document.activeElement === document.body) focusTile(Number(tileId), control, { preventScroll: true });
    hooks.drawn?.();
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
      const selected = controls.get();
      const language = selected.languages === null ? openingLanguage(next.recentLanguage) : selected.language;
      const codes = new Set([...next.languages.map(l => l.code), ...next.items.map(i => i.language)]);
      if (language !== ALL) codes.add(language);
      const options = [...codes].map(value => ({ value, label: nameOf(value) })).sort((a, b) => a.label.localeCompare(b.label));
      hooks.loaded?.(next);
      if (!controls.setLanguages(language, options)) draw();
    } catch (failure) {
      if (signal.aborted || mine !== ticket) return;
      error = failure instanceof Error ? failure.message : String(failure);
      draw();
    }
  }
  hooks.pronunciationChanged?.(controls.get().pronunciation);
  controls.subscribe((state, before) => {
    if (state.pronunciation !== before.pronunciation) hooks.pronunciationChanged?.(state.pronunciation);
    draw();
  }, signal);
  draw();
  void load();
  return { ...page, load, tileButton, focusTile };
}

/** Mounts the filters, grid and side panel in the record body. */
export function mountWordsView(container: HTMLElement, signal: AbortSignal, deps: WordsDeps, controls: WordsControls): void {
  const document = container.ownerDocument;
  const root = el(document, "div", "lr-words");
  const layout = el(document, "div", "lr-words__layout");
  const main = el(document, "div", "lr-words__main");
  const side = el(document, "div", "lr-words__side");
  const chips = el(document, "div", "lr-words-chips"), results = el(document, "div", "lr-words-results");
  // A click on the grid's empty space keeps focus in the view, so the panel's keys keep working.
  results.tabIndex = -1;
  const status = el(document, "p", "lr-words-status"), problem = el(document, "p", "lr-error");
  status.setAttribute("role", "status");
  problem.setAttribute("role", "alert");
  const countLine = el(document, "div", "lr-words-count-line");
  const count = el(document, "p", "lr-words-count"), processSlot = el(document, "div", "lr-words-count-line__process");
  countLine.append(count, processSlot);
  main.append(chips, status, problem, countLine, results);
  layout.append(main, side);
  root.append(layout);
  container.append(root);
  const sound = deps.sound;
  const voice = (language: string) => sound ? sound.speech.voice(language) : null;
  let tileAudio = new AbortController();
  let wordAudio: { key: string; stop?: () => void } | undefined;
  const tileSlots = new Map<HTMLElement, { word: WordSummary; stop?: () => void }>();
  const drawTilePlay = (slot: HTMLElement, tile: { word: WordSummary; stop?: () => void }) => {
    tile.stop?.();
    const { language, form } = tile.word;
    const selection = voice(language);
    tile.stop = sound && selection ? mountPlayIcon(slot, sound, form, sound.speech.clip(form, language, selection), tileAudio.signal, true) : undefined;
  };
  const pronunciation = createPronunciations({ call: deps.call, signal, canPlay: language => !!voice(language) });
  const panel = createWordPanel(side, {
    ui: deps.ui,
    signal,
    pronunciation,
    hearingReady: language => voice(language) !== null,
    wordPlay: (slot, word) => {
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
      if (sound && selection) return mountPlayIcon(slot, sound, text, sound.speech.clip(text, language, selection), signal, false);
    },
    call: deps.call, app: deps.app,
    shown: () => grid.shown(),
    tileButton: id => grid.tileButton(id),
    focusTile: id => grid.focusTile(id),
    changed: () => {
      if (panel.openId() === null) {
        wordAudio?.stop?.();
        wordAudio = undefined;
        root.removeAttribute("data-panel");
      } else root.dataset.panel = "open";
      grid.refresh();
    },
  });
  const grid = mountWordsGrid({ chips, count, results }, deps, signal, controls, {
    open: word => { void panel.open(word); },
    openId: () => panel.openId(),
    drawing: () => { tileAudio.abort(); tileSlots.clear(); tileAudio = new AbortController(); },
    tilePlay: (slot, word) => {
      const tile = { word };
      tileSlots.set(slot, tile);
      drawTilePlay(slot, tile);
    },
    drawn: panel.position,
    pronunciationChanged: panel.showPronunciation,
    loaded: data => { panel.refresh(data.items); drawStatus(data); },
  });
  /** What the last "Process now" said when it could not run everything, until the next press. */
  let notice: string | null = null, busy = false, last: WordsOverview | null = null;
  const processProps = (running: boolean) => ({ label: running ? STATUS.processing : STATUS.process, disabled: running, size: "xs" as const, variant: "ghost" as const,
    onClick: async () => {
      busy = true; notice = null;
      if (last) drawStatus(last);
      try { notice = (await deps.call<{ notice?: string | null }>("process-now"))?.notice ?? null; }
      catch (failure) { notice = failure instanceof Error ? failure.message : String(failure); }
      finally { busy = false; void grid.load(); }
    } });
  const processButton = deps.ui.mountButton(processSlot, processProps(false), { signal });
  function drawStatus(data: WordsOverview): void {
    last = data;
    const running = busy || data.status.running;
    status.textContent = running ? STATUS.running : notice ?? (data.status.waitingForModels ? STATUS.waiting : "");
    problem.textContent = data.status.lastError ?? "";
    processButton.update(processProps(running));
  }
  // Esc closes, left and right arrows step, and scroll keys in the fixed panel row go to its scroller.
  // Leave the host's keys and keys belonging to other widgets alone.
  const keys = (event: Event) => {
    if (panel.openId() === null || event.defaultPrevented) return;
    const { key, target, isComposing, altKey, ctrlKey, metaKey, shiftKey } = event as KeyboardEvent;
    if (isComposing || altKey || ctrlKey || metaKey || shiftKey) return;
    if (!(target instanceof Object && "closest" in target) || !root.contains(target as unknown as Node)) return;
    const element = target as Element;
    const widget = element.closest(OTHER_WIDGETS);
    if (widget && root.contains(widget)) return;
    if (key === "Escape") { event.preventDefault(); panel.close(); }
    else if (key === "ArrowRight" || key === "ArrowLeft") {
      if (element.closest(".lr-words-panel__audio")) return;
      event.preventDefault();
      panel.step(key === "ArrowRight" ? 1 : -1);
    } else if (panel.scrollFromHeader(key, element)) event.preventDefault();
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
  signal.addEventListener("abort", () => { offNote(); offSpeech?.(); offSync(); panel.dispose(); document.removeEventListener("keydown", keys); tileAudio.abort(); wordAudio?.stop?.(); root.remove(); }, { once: true });
}
