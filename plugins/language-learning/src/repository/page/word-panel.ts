/** The word page's side panel, with collapsible sections whose state follows the page while stepping between words.
 * Each list shows its newest five, with "Show all". Esc closes; left and right arrows step through the tiles. */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { AbilityState } from "../ladder/abilities.ts";
import type { DrillForm } from "../questions/drill.ts";
import type { LadderStep, LadderTrack, LadderView } from "../tools.ts";
import type { PronunciationShown, WordSummary } from "./words-model.ts";
import { el, inLanguage, levelName, plainButton, pronunciationLine, shortDate } from "./words-nodes.ts";
import {
  CLAIMS, CLOSE_PANEL, DECIDED, DELETED_CHAT, HEARD_DONE_LINE, HEARING_NEEDS_SPEECH, MARKS, MISTAKE_LABELS, MOVED_NOTE, NEXT_TEST, NEXT_WORD,
  NOT_ASSESSED, NO_EXAMPLES, NO_MISTAKES, ONE_DAY, OUTCOMES, OWN_SENTENCE_NOTE, PANEL_LABEL, PANEL_LOADING, PREVIOUS_WORD, SCHEDULE,
  SECTIONS, SHOWN_PER_SECTION, SHOW_NEWEST, STATE_NAMES, STEP_NAMES, TAGS, TRACK_NAMES, UNPROMPTED_PLACE, UNTITLED_CHAT, ALSO_WRITTEN, PRONUNCIATION_COLUMNS,
  byStep, dueOn, helpedNote, overdueSince, reliableUntil, sectionName, showAll, stillNeeds, unpromptedLine,
} from "./words-text.ts";

/** One observation of the item-detail handler, newest first. `step` is the ladder step it was given to; `fixed`
 * is whether a mistake is fixed since, by the ladder code's rule. */
export interface WordObservation {
  id: number; modality: string | null; task: string | null; help: string | null; outcome: string | null; claim: string | null;
  used_form: string | null; usage: string | null; quote: string; fix: string | null; chat_id: string; occurred_at: string; question_form?: string | null;
  chatTitle: string | null; chatCreatedAt: string | null;
  step: { track: "written" | "heard"; form: DrillForm } | null; fixed: boolean;
}
export interface WordDetail {
  item: { id: number; language: string; kind: string; form: string; meaning: string };
  aliases: string[];
  schedule: { due: string; last_review: string | null; lapses: number; reps: number; stability: number; difficulty: number; state: number } | null;
  assessments: { id: number; level: string; reason: string; weak_points: string | null; trigger: string; model: string; created_at: string; cited: number[] }[];
  observations: WordObservation[];
  ladder: LadderView; unprompted: number;
  claims: { claim: string; quote: string; occurred_at: string; chat_id: string; chatTitle: string | null; chatCreatedAt: string | null }[];
  pronunciations: PronunciationShown[]; pronunciationsFetchedAt: string | null; pronunciationsStale: boolean;
  said_unknown: boolean; dueNow: boolean; extractorPinned: boolean;
  /** No answer yet, only claims (a hinge tap included): not scheduled for the learner. */
  waits_for_answer?: boolean;
}

/** A state chip's kind, for its style. */
const STATE_MARKS: Record<AbilityState, string> = { reliable: "reliable", passed: "passed", not_passed: "not-passed", not_tested: "untested" };
/** An ability's look by its state: full when reliable, half when passed, else empty. A shape, so the state is never
 * told by colour alone. The panel's ring mark beside an ability's name and the tiles' bar steps both use it. */
export const FILL: Record<AbilityState, "full" | "half" | "empty"> = { reliable: "full", passed: "half", not_passed: "empty", not_tested: "empty" };
const MARK_INNER = { full: '<circle cx="6" cy="6" r="4.6" fill="currentColor"/>', half: '<path d="M6 1.4 A4.6 4.6 0 0 0 6 10.6 Z" fill="currentColor"/>', empty: "" };

const ICONS = {
  left: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 19-7-7 7-7M5 12h14"/></svg>',
  right: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14m-7-7 7 7-7 7"/></svg>',
  close: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
};

/** The extractor's note on an unnatural answer: "unnatural: X; natural: Y" (its prompt, repository/extraction/workers/extract.ts). */
function unnaturalWording(usage: string | null): { yours: string; natural: string } | null {
  const match = usage?.match(/^\s*unnatural:\s*(.+?)\s*;\s*natural:\s*(.+?)\s*$/isu);
  return match ? { yours: match[1]!, natural: match[2]! } : null;
}
const isAnswer = (o: WordObservation) => o.claim === null;
const isMistake = (o: WordObservation) => isAnswer(o) && (o.outcome === "wrong" || o.outcome === "partial");
/** Newest first by date, then by id. */
const newestFirst = (list: readonly WordObservation[]) => [...list].sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at) || b.id - a.id);
const localDay = (iso: string) => new Date(iso).toDateString();
/** Every answer of the word is from one day (and there is more than one). */
function allOneDay(observations: readonly WordObservation[]): boolean {
  const days = observations.filter(isAnswer).map(o => localDay(o.occurred_at));
  return days.length > 1 && days.every(d => d === days[0]);
}
const stepName = (form: string) => (STEP_NAMES as Record<string, string>)[form] ?? form;
const placeText = (o: WordObservation) => (o.step ? `${TRACK_NAMES[o.step.track]}: ${stepName(o.step.form)}` : o.task === "unprompted" ? UNPROMPTED_PLACE : "");

/** What the panel needs from the page around it. */
interface PanelHost {
  call<T>(method: string, input?: unknown): Promise<T>;
  app: { openSession(id: string): void };
  ui: Pick<PluginFrontendContext["ui"], "mountButton" | "mountDisclosure" | "mountScrollArea">;
  signal: AbortSignal;
  /** The words on screen in order, for the arrows. */
  shown(): WordSummary[];
  /** The grid's tile buttons, to scroll to the word when stepping. */
  tileButton(id: number): HTMLButtonElement | null;
  /** Return focus to the word's tile or the grid's fallback. */
  focusTile(id: number): void;
  /** The panel opened, closed or changed word: the grid marks its tile. */
  changed(): void;
  /** Whether hearing tests can be posed: speech set up for the language. Assumed while unknown. */
  hearingReady?(language: string): boolean;
  /** Fills the full-width audio slot under the heading. */
  wordPlay?(slot: HTMLElement, word: WordSummary): void;
  /** The language's name, for the line under the meaning. */
  languageName?(code: string): string;
  /** Fills a visible quote's Play slot and returns a disposer for when it is hidden. */
  quotePlay?(slot: HTMLElement, text: string, language: string): (() => void) | undefined;
  /** Fills the pronunciation section; without it the rows are shown as they are. */
  pronunciation?(section: HTMLElement, word: WordSummary, detail: WordDetail, reload: () => void): void;
}

type SectionKey = keyof typeof SECTIONS;
interface Open { word: WordSummary; detail: WordDetail | null; error: string | null; fullLists: Set<string> }
interface QuotePlayer { shown: boolean; start(): (() => void) | undefined; stop?: () => void }

export function createWordPanel(slot: HTMLElement, host: PanelHost) {
  const document = slot.ownerDocument;
  let current: Open | null = null;
  let ticket = 0;

  let pronunciationShown = false;
  const expanded = new Map<SectionKey, boolean>();
  const sectionOpen = (key: SectionKey) => expanded.get(key) ?? key !== "decided";
  const quotePlayers = new Map<HTMLElement, QuotePlayer>();
  const drawQuote = (player: QuotePlayer) => {
    if (player.shown && sectionOpen("met")) player.stop ??= player.start();
    else { player.stop?.(); player.stop = undefined; }
  };
  const showQuote = (entry: HTMLElement, shown: boolean) => {
    const player = quotePlayers.get(entry);
    if (player) { player.shown = shown; drawQuote(player); }
  };
  const sections = new Map<SectionKey, { node: HTMLElement; stat: HTMLElement; handle: ReturnType<PanelHost["ui"]["mountDisclosure"]> }>();
  /** One full-width row that folds its content, with its count at the right end. */
  const section = (key: SectionKey, content: HTMLElement, count = 0) => {
    content.classList.add("lr-words-section__body");
    const describe = (node: HTMLElement, stat: HTMLElement) => {
      node.setAttribute("aria-label", sectionName(SECTIONS[key], count));
      node.toggleAttribute("data-counted", count > 0);
      stat.textContent = count ? String(count) : "";
    };
    const existing = sections.get(key);
    if (existing) { describe(existing.node, existing.stat); existing.handle.update({ content }); return existing.node; }
    const node = el(document, "div", "lr-words-section");
    node.dataset.section = key;
    // Entering the group says its count; the drawn number would be read before the label it belongs to.
    node.setAttribute("role", "group");
    const stat = el(document, "span", "lr-words-section__stat"), fold = el(document, "div", "lr-words-section__fold");
    stat.setAttribute("aria-hidden", "true");
    describe(node, stat);
    node.append(stat, fold);
    const handle = host.ui.mountDisclosure(fold, { label: SECTIONS[key], content, expanded: sectionOpen(key), onChange: open => {
      expanded.set(key, open);
      if (key === "met") quotePlayers.forEach(drawQuote);
      handle.update({ expanded: open });
    } }, { signal: host.signal });
    sections.set(key, { node, stat, handle });
    return node;
  };
  /** The one look for an empty section and for notes under its content. */
  const small = (text: string) => el(document, "p", "lr-words-small", text);
  /** A date, always at the right end of its line. */
  const dateAt = (iso: string) => el(document, "span", "lr-words-date", shortDate(iso));
  const levelBadge = (level: string) => {
    const node = el(document, "span", "lr-words-level__name", levelName(level));
    node.dataset.level = level;
    return node;
  };
  /** The newest five, then "Show all N" / "Show newest five". Focus follows the press inside that list only. */
  const limited = (parent: HTMLElement, key: string, items: HTMLElement[], visibility?: (item: HTMLElement, shown: boolean) => void) => {
    const fullLists = current!.fullLists;
    const first = items.slice(0, SHOWN_PER_SECTION);
    const rest = items.slice(SHOWN_PER_SECTION);
    parent.append(...first);
    first.forEach(item => visibility?.(item, true));
    if (!rest.length) return;
    if (fullLists.has(key)) {
      parent.append(...rest);
      rest.forEach(item => visibility?.(item, true));
    }
    const more = plainButton(document, "lr-words-more", fullLists.has(key) ? SHOW_NEWEST : showAll(items.length), () => {
      if (fullLists.delete(key)) {
        rest.forEach(item => { visibility?.(item, false); item.remove(); });
        more.textContent = showAll(items.length);
        more.focus();
      } else {
        fullLists.add(key);
        more.before(...rest);
        rest.forEach(item => visibility?.(item, true));
        more.textContent = SHOW_NEWEST;
        rest[0]!.tabIndex = -1;
        rest[0]!.focus();
      }
    });
    parent.append(more);
  };
  const mark = (kind: string, text: string) => {
    const node = el(document, "span", "lr-words-mark", text);
    node.dataset.mark = kind;
    return node;
  };
  const stateMark = (state: AbilityState) => {
    const node = el(document, "span", "lr-words-step__mark");
    node.dataset.fill = FILL[state];
    node.setAttribute("aria-hidden", "true");
    node.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4.6" fill="none" stroke="currentColor" stroke-width="1.4"/>${MARK_INNER[FILL[state]]}</svg>`;
    return node;
  };
  const sessionLink = (o: { chat_id: string; chatTitle: string | null }) => {
    if (o.chatTitle === null) return el(document, "span", "lr-words-session lr-words-session--gone", DELETED_CHAT);
    return plainButton(document, "lr-words-session", o.chatTitle || UNTITLED_CHAT, () => host.app.openSession(o.chat_id));
  };

  function headText(word: WordSummary, detail: WordDetail | null): HTMLElement[] {
    const line = el(document, "div", "lr-words-panel__word");
    line.append(inLanguage(el(document, "span", "lr-words-panel__form", word.form), word.language));
    const nodes: HTMLElement[] = [line];
    const rows = detail?.pronunciations ?? word.pronunciations;
    if (pronunciationShown && rows.length) nodes.push(pronunciationLine(document, "lr-words-panel__pron", word.language, rows));
    nodes.push(el(document, "p", "lr-words-panel__meaning", detail?.item.meaning ?? word.meaning));
    const sub = el(document, "div", "lr-words-panel__sub");
    if (word.kind === "expression") { const tag = el(document, "span", "lr-words-tag", TAGS.expression); tag.dataset.tag = "expression"; sub.append(tag); }
    if (host.languageName) sub.append(el(document, "span", "lr-words-panel__language", host.languageName(word.language)));
    const spellings = detail?.aliases ?? word.spellings;
    if (spellings.length) {
      const also = el(document, "span", "lr-words-panel__also", `${ALSO_WRITTEN} `);
      spellings.forEach((s, i) => { if (i) also.append(", "); also.append(inLanguage(el(document, "span", "lr-words-panel__spelling", s), word.language)); });
      sub.append(also);
    }
    if (sub.childNodes.length) nodes.push(sub);
    return nodes;
  }

  function pronunciationSection(word: WordSummary, detail: WordDetail): HTMLElement {
    const node = el(document, "div", "lr-words-pronunciation");
    // A fetch can outlast the panel: it reads the word again only while that word is still the open one.
    if (host.pronunciation) host.pronunciation(node, word, detail, () => { if (current?.word.id === word.id) void load(current.word, true); });
    else if (detail.pronunciations.length) node.append(pronunciationTable(document, word.language, detail.pronunciations, false));
    // No empty section: the request, in-flight status or error can sit on its own under the word.
    return detail.pronunciations.length ? section("pronunciation", node) : node;
  }

  function levelSection(word: WordSummary, detail: WordDetail): HTMLElement {
    const latest = detail.assessments[0];
    const moved = latest?.model === "code";
    const node = el(document, "div");
    const level = latest?.level ?? word.level;
    if (level) {
      const line = el(document, "div", "lr-words-level");
      line.append(levelBadge(level));
      if (latest) line.append(dateAt(latest.created_at));
      node.append(line);
    } else node.append(small(`${NOT_ASSESSED}.`));
    if (moved) node.append(small(MOVED_NOTE));
    if (allOneDay(detail.observations)) node.append(small(ONE_DAY));
    return section("level", node);
  }

  function ladder(track: "written" | "heard", value: LadderTrack, next: { form: string; note?: string } | null, language: string): HTMLElement {
    const box = el(document, "div", "lr-words-ladder");
    box.dataset.track = track;
    box.append(el(document, "div", "lr-words-ladder__title", TRACK_NAMES[track]));
    const list = el(document, "ol", "lr-words-steps");
    const number = (form: string) => value.steps.findIndex(s => s.form === form) + 1;
    const hardest = value.hardest ? number(value.hardest) : 0;
    value.steps.forEach((step: LadderStep, index) => {
      const item = el(document, "li", "lr-words-step");
      item.dataset.state = step.state;
      // The right side is always the status chips and one date cell, so both line up across the rows.
      const status = el(document, "span", "lr-words-step__status");
      const date = el(document, "span", "lr-words-step__date");
      const notes: [string, string][] = [];
      // The state chip; beside it a missed chip while the miss is open, with the miss's date in the date cell.
      status.append(mark(STATE_MARKS[step.state], STATE_NAMES[step.state]));
      const passed = step.state === "passed" || step.state === "reliable";
      if (step.openMiss) {
        status.append(mark("missed", MARKS.missed));
        const missed = shortDate(step.openMiss.at);
        date.textContent = missed;
        if (step.wasReliable) notes.push(["miss", reliableUntil(missed)]);
      } else if (passed) {
        date.textContent = step.passedAt ? shortDate(step.passedAt) : hardest > index + 1 ? byStep(hardest) : "";
      }
      if (step.state === "passed") notes.push(["need", stillNeeds({ ...step.counted, types: step.counted.types.length })]);
      // A helped answer fills nothing; it is a small dated note.
      if (step.helpedAt) notes.push(["helped", helpedNote(shortDate(step.helpedAt))]);
      const name = el(document, "span", "lr-words-step__name");
      name.append(stateMark(step.state), el(document, "span", "lr-words-step__ability", stepName(step.form)));
      if (next?.form === step.form) name.append(" ", mark("next", MARKS.next));
      item.append(el(document, "span", "lr-words-step__number", String(index + 1)), name, status, date);
      if (notes.length) {
        const box = el(document, "span", "lr-words-step__note");
        for (const [kind, line] of notes) { const node = el(document, "span", undefined, line); node.dataset.kind = kind; box.append(node); }
        item.append(box);
      }
      list.append(item);
    });
    box.append(list);
    // The next test exactly as the code gives it; on an open miss it stays there.
    const nextLine = el(document, "p", "lr-words-ladder__next");
    if (next) {
      nextLine.append(NEXT_TEST, el(document, "b", undefined, stepName(next.form) + (next.note ? OWN_SENTENCE_NOTE : "")));
    } else nextLine.textContent = HEARD_DONE_LINE;
    box.append(nextLine);
    // The heard next test still shows without speech, with a note.
    if (track === "heard" && next && host.hearingReady && !host.hearingReady(language)) box.append(small(HEARING_NEEDS_SPEECH));
    return box;
  }

  function laddersSection(word: WordSummary, detail: WordDetail): HTMLElement {
    const node = el(document, "div");
    const both = el(document, "div", "lr-words-ladders");
    both.append(ladder("written", detail.ladder.written, detail.ladder.next_test, word.language), ladder("heard", detail.ladder.heard, detail.ladder.next_heard, word.language));
    node.append(both);
    if (detail.unprompted > 0) node.append(el(document, "p", "lr-words-small lr-words-unprompted", unpromptedLine(detail.unprompted)));
    return section("ladders", node);
  }

  const pair = (rows: [string, string, string?][], language: string) => {
    const grid = el(document, "div", "lr-words-pair");
    for (const [key, value, kind] of rows) {
      const text = inLanguage(el(document, "span", "lr-words-pair__value", value), language);
      if (kind) text.dataset.kind = kind;
      grid.append(el(document, "span", "lr-words-pair__key", key), text);
    }
    return grid;
  };
  const meta = (o: WordObservation, ...marks: HTMLElement[]) => {
    const line = el(document, "div", "lr-words-entry__meta");
    line.append(...marks);
    const place = placeText(o);
    if (place) line.append(el(document, "span", undefined, place));
    line.append(sessionLink(o), dateAt(o.occurred_at));
    return line;
  };

  function mistakesSection(word: WordSummary, detail: WordDetail): HTMLElement {
    // Every wrong or partial answer, helped or not, and each unnatural one, newest first.
    const list = newestFirst(detail.observations.filter(o => isMistake(o) || (isAnswer(o) && o.outcome === "right" && unnaturalWording(o.usage))));
    const node = el(document, "div");
    if (!list.length) { node.append(small(NO_MISTAKES)); return section("mistakes", node); }
    limited(node, "mistakes", list.map(o => {
      const item = el(document, "div", "lr-words-entry");
      const unnatural = o.outcome === "right" ? unnaturalWording(o.usage) : null;
      const fixed = !unnatural && o.fixed;
      if (fixed) item.dataset.fixed = "true";
      const marks = [unnatural ? mark("unnatural", OUTCOMES.unnatural) : mark(o.outcome!, o.outcome === "partial" ? OUTCOMES.partial : OUTCOMES.wrong)];
      if (o.help !== "none") marks.push(mark("helped", MARKS.helped));
      if (fixed) marks.push(mark("fixed", OUTCOMES.fixed));
      item.append(unnatural
        ? pair([[MISTAKE_LABELS.yours, unnatural.yours], [MISTAKE_LABELS.natural, unnatural.natural]], word.language)
        : pair([[MISTAKE_LABELS.wrote, o.quote, "wrong"], ...(o.fix ? [[MISTAKE_LABELS.correct, o.fix] as [string, string]] : [])], word.language));
      item.append(meta(o, ...marks));
      return item;
    }));
    return section("mistakes", node, list.length);
  }

  function metSection(word: WordSummary, detail: WordDetail): HTMLElement {
    const list = newestFirst(detail.observations);
    const node = el(document, "div");
    if (!list.length) { node.append(small(NO_EXAMPLES)); return section("met", node); }
    limited(node, "met", list.map(o => {
      const item = el(document, "div", "lr-words-entry");
      if (o.claim !== null) {
        // Claims as plain dated lines.
        item.append(el(document, "p", "lr-words-claim", (CLAIMS as Record<string, string>)[o.claim] ?? o.claim));
        const line = el(document, "div", "lr-words-entry__meta");
        line.append(sessionLink(o), dateAt(o.occurred_at));
        item.append(line);
        return item;
      }
      const unnatural = o.outcome === "right" ? unnaturalWording(o.usage) : null;
      // An unnatural answer is the pair of wordings alone, so the learner's sentence shows once.
      if (unnatural) {
        item.append(pair([[MISTAKE_LABELS.yours, unnatural.yours], [MISTAKE_LABELS.natural, unnatural.natural]], word.language));
        item.append(meta(o, mark("unnatural", OUTCOMES.rightUnnatural), ...(o.help !== "none" ? [mark("helped", MARKS.helped)] : [])));
        return item;
      }
      const quoteLine = el(document, "div", "lr-words-entry__quote");
      const quote = inLanguage(el(document, "span", "lr-words-quote", o.quote), word.language);
      if (o.outcome !== "right") quote.dataset.kind = "wrong";
      quoteLine.append(quote);
      // Play only on quotes from answers saved as right, and not on unnatural ones.
      if (o.outcome === "right" && host.quotePlay) {
        const play = el(document, "span", "lr-words-entry__play");
        quoteLine.append(play);
        quotePlayers.set(item, { shown: false, start: () => host.quotePlay?.(play, o.quote, word.language) });
      }
      item.append(quoteLine);
      if (o.outcome !== "right" && o.fix) {
        const fix = el(document, "p", "lr-words-entry__fix", MISTAKE_LABELS.fix);
        fix.append(inLanguage(el(document, "span", "lr-words-pair__value", o.fix), word.language));
        item.append(fix);
      }
      const marks = [mark(o.outcome ?? "", o.outcome === "partial" ? OUTCOMES.partial : o.outcome === "wrong" ? OUTCOMES.wrong : OUTCOMES.right)];
      if (o.help !== "none") marks.push(mark("helped", MARKS.helped));
      item.append(meta(o, ...marks));
      return item;
    }), showQuote);
    return section("met", node, list.length);
  }

  function scheduleSection(word: WordSummary, detail: WordDetail): HTMLElement {
    const s = detail.schedule;
    // A word whose only claims are a tap for its meaning waits for an answer. A word with other claims only gets a
    // schedule from the store like any other, and is due when it says so. Unscheduled, there is nothing to list.
    if (detail.said_unknown || !s || detail.waits_for_answer) {
      const node = el(document, "div");
      node.append(small(detail.said_unknown ? SCHEDULE.saidUnknown : SCHEDULE.notYet));
      return section("schedule", node);
    }
    let next: string;
    if (detail.dueNow) next = word.dueState === "overdue" ? overdueSince(shortDate(s.due)) : SCHEDULE.dueNow;
    else if (word.dueState === "today") next = SCHEDULE.laterToday;
    else next = dueOn(shortDate(s.due), Math.max(1, Math.ceil((Date.parse(s.due) - Date.now()) / 86_400_000)));
    const grid = el(document, "div", "lr-words-schedule");
    const rows = [[SCHEDULE.next, next], [SCHEDULE.last, s.last_review ? shortDate(s.last_review) : SCHEDULE.none], [SCHEDULE.lapses, String(s.lapses)]];
    for (const [key, value] of rows) {
      grid.append(el(document, "span", "lr-words-schedule__key", key!), el(document, "span", "lr-words-schedule__value", value!));
    }
    return section("schedule", grid);
  }

  function decidedSection(detail: WordDetail): HTMLElement {
    const details = el(document, "div");
    const assessments = detail.assessments.map(a => {
      const item = el(document, "div", "lr-words-entry"), line = el(document, "div", "lr-words-level");
      line.append(levelBadge(a.level), dateAt(a.created_at));
      item.append(line, small(a.reason));
      if (a.weak_points) item.append(small(`${DECIDED.weak} ${a.weak_points}`));
      return item;
    });
    if (!assessments.length) details.append(small(DECIDED.noAssessment));
    else limited(details, "assessments", assessments);
    return section("decided", details);
  }

  const iconButton = (parent: HTMLElement, className: string, label: string, icon: string, onClick: () => void) => {
    const node = el(document, "div", className);
    parent.append(node);
    const handle = host.ui.mountButton(node, { label, title: label, icon, iconOnly: true, variant: "ghost", size: "icon-sm", onClick }, { signal: host.signal });
    let disabled = false;
    return { node, dispose: handle.dispose, disable(next: boolean) { if (disabled !== next) { disabled = next; handle.update({ disabled }); } } };
  };
  /** Keep the navigation and audio mounted while stepping and reloading. */
  function makeFrame() {
    const panel = el(document, "aside", "lr-words-panel");
    // A click on its text keeps focus in the panel, so its keys keep working.
    panel.tabIndex = -1;
    const top = el(document, "div", "lr-words-panel__top");
    const nav = el(document, "div", "lr-words-panel__nav");
    const body = el(document, "div", "lr-words-panel__body");
    const head = el(document, "div", "lr-words-panel__head");
    const audio = el(document, "div", "lr-words-panel__audio");
    head.append(audio);
    body.append(head);
    top.append(nav);
    panel.append(top);
    slot.replaceChildren(panel);
    const area = host.ui.mountScrollArea(panel, { content: body }, { signal: host.signal });
    const previous = iconButton(nav, "lr-words-panel__previous", PREVIOUS_WORD, ICONS.left, () => step(-1));
    const next = iconButton(nav, "lr-words-panel__next", NEXT_WORD, ICONS.right, () => step(1));
    const closeButton = iconButton(top, "lr-words-panel__close", CLOSE_PANEL, ICONS.close, close);
    return { panel, top, area, body, head, audio, previous, next, closeButton };
  }
  let frame: ReturnType<typeof makeFrame> | null = null;
  let closeFocus: MutationObserver | undefined;
  function renderHead(): void {
    if (!frame || !current) return;
    const { head, audio } = frame;
    for (const child of [...head.children]) if (child !== audio) child.remove();
    audio.before(...headText(current.word, current.detail));
  }
  function render(): void {
    for (const player of quotePlayers.values()) player.stop?.();
    quotePlayers.clear();
    if (!current) {
      closeFocus?.disconnect();
      closeFocus = undefined;
      frame?.previous.dispose();
      frame?.next.dispose();
      frame?.closeButton.dispose();
      for (const { handle } of sections.values()) handle.dispose();
      sections.clear();
      frame?.area.dispose();
      frame = null;
      slot.replaceChildren();
      return;
    }
    const { word, detail, error } = current;
    const { panel, area, body, head, audio } = frame ??= makeFrame();
    const scroll = panel.dataset.id === String(word.id) ? area.scrollTop : 0;
    panel.dataset.id = String(word.id);
    panel.setAttribute("aria-label", PANEL_LABEL(word.form));
    renderHead();
    host.wordPlay?.(audio, word);
    const nodes: HTMLElement[] = [head];
    if (error !== null) nodes.push(el(document, "p", "lr-error", error));
    else if (!detail) nodes.push(small(PANEL_LOADING));
    else nodes.push(pronunciationSection(word, detail), levelSection(word, detail), laddersSection(word, detail), mistakesSection(word, detail),
      metSection(word, detail), scheduleSection(word, detail), decidedSection(detail));
    for (const [key, { node, handle }] of sections) if (!nodes.includes(node)) { handle.dispose(); sections.delete(key); }
    for (const child of [...body.children]) if (!nodes.includes(child as HTMLElement)) child.remove();
    nodes.forEach((node, i) => { if (body.children[i] !== node) body.insertBefore(node, body.children[i] ?? null); });
    position();
    area.scrollTop = scroll;
  }

  /** Update the arrows as the visible result set changes. */
  function position(): void {
    if (!frame || !current) return;
    const shown = host.shown();
    const index = shown.findIndex(w => w.id === current!.word.id);
    frame.previous.disable(index <= 0);
    frame.next.disable(index < 0 || index >= shown.length - 1);
  }

  async function load(word: WordSummary, keep = false): Promise<void> {
    const mine = ++ticket;
    if (!keep || !current || current.word.id !== word.id) current = { word, detail: null, error: null, fullLists: new Set() };
    else current = { ...current, word };
    render();
    try {
      const detail = await host.call<WordDetail>("item-detail", { itemId: word.id });
      if (mine !== ticket || current?.word.id !== word.id) return;
      current = { ...current, detail, error: null };
    } catch (failure) {
      if (mine !== ticket || current?.word.id !== word.id) return;
      current = { ...current, error: failure instanceof Error ? failure.message : String(failure) };
    }
    render();
  }

  function focusClose(): void {
    if (!frame) return;
    const { panel, closeButton } = frame;
    const closeSlot = closeButton.node;
    const button = closeSlot.querySelector("button");
    if (button) { button.focus(); return; }
    // The host may render the button after the plugin's synchronous redraw.
    panel.focus();
    if (closeFocus) return;
    const Observer = document.defaultView?.MutationObserver;
    if (!Observer) return;
    closeFocus = new Observer(() => {
      const button = closeSlot.querySelector("button");
      if (!button) return;
      closeFocus?.disconnect();
      closeFocus = undefined;
      if (document.activeElement === panel) button.focus();
    });
    closeFocus.observe(closeSlot, { childList: true, subtree: true });
  }

  async function open(word: WordSummary): Promise<void> {
    const loading = load(word, current?.word.id === word.id);
    host.changed();
    focusClose();
    await loading;
  }

  function step(direction: 1 | -1): void {
    if (!current) return;
    const shown = host.shown();
    if (!shown.length) return;
    const index = shown.findIndex(w => w.id === current!.word.id);
    const next = shown[index < 0 ? 0 : Math.min(shown.length - 1, Math.max(0, index + direction))]!;
    if (next.id === current.word.id) return;
    void open(next);
    host.tileButton(next.id)?.scrollIntoView?.({ block: "nearest" });
  }

  /** The fixed navigation row is outside the scroller, so its scroll keys need to be forwarded. */
  function scrollFromHeader(key: string, origin: Element): boolean {
    if (!frame || (origin !== frame.panel && !frame.top.contains(origin))) return false;
    const { panel, top, area, body } = frame;
    const line = 40;
    const page = () => Math.max(line, panel.clientHeight - top.offsetHeight - line);
    switch (key) {
      case "ArrowUp": area.scrollTop -= line; break;
      case "ArrowDown": area.scrollTop += line; break;
      case "PageUp": area.scrollTop -= page(); break;
      case "PageDown": area.scrollTop += page(); break;
      case "Home": area.scrollTop = 0; break;
      case "End": area.scrollTop = body.scrollHeight; break; // The app scroller clamps to its last visible page.
      default: return false;
    }
    return true;
  }

  function close(restoreFocus = true): void {
    if (!current) return;
    const id = current.word.id;
    current = null;
    ticket++;
    render();
    host.changed();
    if (restoreFocus) host.focusTile(id);
  }

  return {
    open,
    close,
    step,
    scrollFromHeader,
    /** The page is gone: nothing still on its way draws into it. */
    dispose(): void { current = null; ticket++; render(); },
    openId: () => current?.word.id ?? null,
    openLanguage: () => current?.word.language,
    /** The overview reloaded: take the word's new summary and reload its detail, keeping the panel as it is. */
    refresh(words: readonly WordSummary[]): void {
      if (!current) return;
      const word = words.find(w => w.id === current!.word.id);
      if (word) void load(word, true);
      else close(frame?.panel.contains(document.activeElement) ?? false);
    },
    /** The words on screen changed: the arrows follow. */
    position,
    showPronunciation(show: boolean): void { pronunciationShown = show; renderHead(); },
    /** Draws the open word again (speech readiness changed). */
    redraw: () => { if (current) render(); },
  };
}

/** The pronunciation rows: the pronunciation, its notation and the meaning it goes with. A narrow panel stacks each row,
 * and a table drawn that way can lose its rows and headings to a screen reader, so every part names its role. */
export function pronunciationTable(document: Document, language: string, rows: readonly PronunciationShown[], old: boolean): HTMLElement {
  const as = <T extends HTMLElement>(node: T, role: string): T => { node.setAttribute("role", role); return node; };
  const table = as(el(document, "table", "lr-words-pron"), "table");
  if (old) table.dataset.old = "true";
  const head = as(el(document, "tr"), "row");
  for (const title of PRONUNCIATION_COLUMNS) { const th = as(el(document, "th", undefined, title), "columnheader"); th.setAttribute("scope", "col"); head.append(th); }
  const thead = as(el(document, "thead"), "rowgroup");
  thead.append(head);
  const body = as(el(document, "tbody"), "rowgroup");
  for (const row of rows) {
    const tr = as(el(document, "tr"), "row");
    tr.append(inLanguage(el(document, "td", "lr-words-pron__value", row.pronunciation), language), el(document, "td", undefined, row.notation), el(document, "td", "lr-words-pron__meaning", row.meaning));
    for (const cell of tr.children) cell.setAttribute("role", "cell");
    body.append(tr);
  }
  table.append(thead, body);
  return table;
}
