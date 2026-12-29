/** The word page as a side panel on the right, with the grid still visible. Its eight sections come in the
 * order: the word, its pronunciations, the level, the two ladders, Mistakes and fixes, Where you met it, Review
 * schedule, and How the level was decided (folded). Each list shows its newest five, with "Show all". It closes
 * with its button and Esc; up and down arrows step through the tiles on screen. */
import type { AbilityState } from "../ladder/abilities.ts";
import type { DrillForm } from "../questions/drill.ts";
import type { LadderStep, LadderTrack, LadderView } from "../tools.ts";
import type { PronunciationShown, WordSummary } from "./words-model.ts";
import { el, inLanguage, levelName, plainButton, shortDate } from "./words-nodes.ts";
import {
  CLAIMS, CLOSE_PANEL, DECIDED, DELETED_CHAT, HEARD_DONE_LINE, HEARING_NEEDS_SPEECH, LADDERS_NOTE, LEVEL_NOTE, MARKS, MOVED_LEVEL_NOTE, MISTAKE_LABELS, NEXT_TEST, NEXT_WORD,
  NOT_ASSESSED_NOTE, NO_MISTAKES, ONE_DAY, OUTCOMES, OWN_SENTENCE_NOTE, PANEL_KEYS, PANEL_LABEL, PANEL_LOADING, PREVIOUS_WORD, SCHEDULE, SCHEDULER_FIELDS,
  SCHEDULER_STATES, SECTIONS, SHOWN_PER_SECTION, SHOW_NEWEST, STATE_NAMES, STAYS_HERE, STEP_NAMES, TAGS, TRACK_NAMES, UNPROMPTED_PLACE, UNTITLED_CHAT, ALSO_WRITTEN, PRONUNCIATION_COLUMNS, assessedNote,
  byStep, countingAgain, dueOn, helpedNote, missedKept, missedOn, movedNote, overdueSince, panelPosition, rawTitle, reliableUntil, showAll, stabilityDays, stillNeeds, unpromptedLine,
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
  up: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg>',
  down: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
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
const placeText = (o: WordObservation) => (o.step ? `${TRACK_NAMES[o.step.track]} · ${stepName(o.step.form)}` : o.task === "unprompted" ? UNPROMPTED_PLACE : "");

/** What the panel needs from the page around it. */
interface PanelHost {
  call<T>(method: string, input?: unknown): Promise<T>;
  app: { openSession(id: string): void };
  /** The words on screen in order, for the arrows. */
  shown(): WordSummary[];
  /** The grid's tile buttons, to give focus back. */
  tileButton(id: number): HTMLButtonElement | null;
  /** The panel opened, closed or changed word: the grid marks its tile. */
  changed(): void;
  /** Whether hearing tests can be posed: speech set up for the language. Assumed while unknown. */
  hearingReady?(language: string): boolean;
  /** Fills the full-width audio slot under the heading. */
  wordPlay?(slot: HTMLElement, word: WordSummary): void;
  /** The language's name, for the line under the meaning. */
  languageName?(code: string): string;
  /** Fills the Play slot of a quote from a right answer. */
  quotePlay?(slot: HTMLElement, text: string, language: string): void;
  /** Fills the pronunciation section; without it the rows are shown as they are. */
  pronunciation?(section: HTMLElement, word: WordSummary, detail: WordDetail, reload: () => void): void;
}

interface Open { word: WordSummary; detail: WordDetail | null; error: string | null; expanded: Set<string> }

export function createWordPanel(slot: HTMLElement, host: PanelHost) {
  const document = slot.ownerDocument;
  let current: Open | null = null;
  let ticket = 0;

  const section = (key: keyof typeof SECTIONS, note?: string, labelled = true) => {
    const node = el(document, "section", "lr-words-section");
    node.dataset.section = key;
    if (!labelled) return node;
    const label = el(document, "h3", "lr-words-section__label", SECTIONS[key]);
    if (note) label.append(" ", el(document, "span", "lr-words-section__note", note));
    node.append(label);
    return node;
  };
  /** After "Show all" or "Show newest five": the list it was pressed in, and the node that takes focus once drawn. */
  let focusAfter: { key: string; node: HTMLElement | null } | null = null;
  /** The newest five, then "Show all N" / "Show newest five". Focus follows the press: to the first entry it
   * added, or back to "Show all". */
  const limited = (parent: HTMLElement, key: string, items: HTMLElement[]) => {
    const expanded = current!.expanded.has(key);
    parent.append(...(expanded ? items : items.slice(0, SHOWN_PER_SECTION)));
    if (items.length <= SHOWN_PER_SECTION) return;
    const more = plainButton(document, "lr-words-more", expanded ? SHOW_NEWEST : showAll(items.length), () => {
      if (expanded) current!.expanded.delete(key); else current!.expanded.add(key);
      focusAfter = { key, node: null };
      render();
    });
    parent.append(more);
    if (focusAfter?.key === key) {
      focusAfter.node = expanded ? items[SHOWN_PER_SECTION]! : more;
      if (expanded) focusAfter.node.tabIndex = -1;
    }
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
  const sessionLink = (o: { chat_id: string; chatTitle: string | null; chatCreatedAt: string | null }) => {
    if (o.chatTitle === null) return el(document, "span", "lr-words-session lr-words-session--gone", DELETED_CHAT);
    const title = o.chatTitle || UNTITLED_CHAT;
    return plainButton(document, "lr-words-session", o.chatCreatedAt ? `${title} · ${shortDate(o.chatCreatedAt)}` : title, () => host.app.openSession(o.chat_id));
  };

  function headText(word: WordSummary, detail: WordDetail | null): HTMLElement[] {
    const line = el(document, "div", "lr-words-panel__word");
    line.append(inLanguage(el(document, "span", "lr-words-panel__form", word.form), word.language));
    const nodes = [line, el(document, "p", "lr-words-panel__meaning", detail?.item.meaning ?? word.meaning)];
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
    const node = section("pronunciation");
    // A fetch can outlast the panel: it reads the word again only while that word is still the open one.
    if (host.pronunciation) host.pronunciation(node, word, detail, () => { if (current?.word.id === word.id) void load(current.word, true); });
    else if (detail.pronunciations.length) node.append(pronunciationTable(document, word.language, detail.pronunciations, false));
    return node;
  }

  function levelSection(word: WordSummary, detail: WordDetail): HTMLElement {
    const latest = detail.assessments[0];
    const moved = latest?.model === "code";
    const node = section("level", moved ? MOVED_LEVEL_NOTE : LEVEL_NOTE);
    const box = el(document, "div", "lr-words-level");
    const level = latest?.level ?? word.level;
    box.append(el(document, "span", "lr-words-level__name", levelName(level ?? null)));
    box.append(el(document, "span", "lr-words-small", level ? (latest ? (moved ? movedNote : assessedNote)(shortDate(latest.created_at)) : "") : NOT_ASSESSED_NOTE));
    node.append(box);
    if (allOneDay(detail.observations)) node.append(el(document, "p", "lr-words-oneday", ONE_DAY));
    return node;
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
        notes.push(["miss", step.wasReliable ? reliableUntil(missed) : passed ? missedKept(missed) : missedOn(missed)]);
      } else if (passed) {
        date.textContent = step.passedAt ? shortDate(step.passedAt) : hardest > index + 1 ? byStep(hardest) : "";
      }
      // A passed ability says what it still needs to become reliable, and from when it counts.
      if (step.state === "passed") {
        notes.push(["need", stillNeeds({ ...step.counted, types: step.counted.types.length })]);
        // A miss from before the reliable_since time is not where counting starts; that time is.
        if (step.missedAt && step.countsFromMiss) notes.push(["since", countingAgain(shortDate(step.missedAt))]);
      }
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
      if (value.steps.find(s => s.form === next.form)?.openMiss) nextLine.append(STAYS_HERE);
    } else nextLine.textContent = HEARD_DONE_LINE;
    box.append(nextLine);
    // The heard next test still shows without speech, with a note.
    if (track === "heard" && next && host.hearingReady && !host.hearingReady(language)) box.append(el(document, "p", "lr-words-small", HEARING_NEEDS_SPEECH));
    return box;
  }

  function laddersSection(word: WordSummary, detail: WordDetail): HTMLElement {
    const node = section("ladders", LADDERS_NOTE);
    const both = el(document, "div", "lr-words-ladders");
    both.append(ladder("written", detail.ladder.written, detail.ladder.next_test, word.language), ladder("heard", detail.ladder.heard, detail.ladder.next_heard, word.language));
    node.append(both);
    if (detail.unprompted > 0) node.append(el(document, "p", "lr-words-unprompted", unpromptedLine(detail.unprompted)));
    return node;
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
    line.append(sessionLink(o));
    return line;
  };

  function mistakesSection(word: WordSummary, detail: WordDetail): HTMLElement {
    // Every wrong or partial answer, helped or not, and each unnatural one, newest first.
    const list = newestFirst(detail.observations.filter(o => isMistake(o) || (isAnswer(o) && o.outcome === "right" && unnaturalWording(o.usage))));
    const node = section("mistakes", list.length ? String(list.length) : undefined);
    if (!list.length) { node.append(el(document, "p", "lr-words-small", NO_MISTAKES)); return node; }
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
    return node;
  }

  function metSection(word: WordSummary, detail: WordDetail): HTMLElement {
    const list = newestFirst(detail.observations);
    const node = section("met", list.length ? String(list.length) : undefined);
    limited(node, "met", list.map(o => {
      const item = el(document, "div", "lr-words-entry");
      if (o.claim !== null) {
        // Claims as plain dated lines.
        item.append(el(document, "p", "lr-words-claim", (CLAIMS as Record<string, string>)[o.claim] ?? o.claim));
        const line = el(document, "div", "lr-words-entry__meta");
        line.append(el(document, "span", undefined, shortDate(o.occurred_at)), sessionLink(o));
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
        host.quotePlay(play, o.quote, word.language);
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
    }));
    return node;
  }

  function scheduleSection(word: WordSummary, detail: WordDetail): HTMLElement {
    const node = section("schedule");
    const s = detail.schedule;
    let next: string;
    if (detail.said_unknown) next = SCHEDULE.saidUnknown;
    // A word whose only claims are a tap for its meaning waits for an answer. A word with other claims only gets a
    // schedule from the store like any other, and is due when it says so.
    else if (!s || detail.waits_for_answer) next = SCHEDULE.notYet;
    else if (detail.dueNow) next = word.dueState === "overdue" ? overdueSince(shortDate(s.due)) : SCHEDULE.dueNow;
    else if (word.dueState === "today") next = SCHEDULE.laterToday;
    else next = dueOn(shortDate(s.due), Math.max(1, Math.ceil((Date.parse(s.due) - Date.now()) / 86_400_000)));
    const grid = el(document, "div", "lr-words-schedule");
    // A word that is not scheduled has no last review to show.
    const rows = [[SCHEDULE.next, next], ...(detail.said_unknown || detail.waits_for_answer ? [] : [[SCHEDULE.last, s?.last_review ? `${shortDate(s.last_review)}.` : SCHEDULE.none]]), [SCHEDULE.lapses, String(s?.lapses ?? 0)]];
    for (const [key, value] of rows) {
      grid.append(el(document, "span", "lr-words-schedule__key", key!), el(document, "span", "lr-words-schedule__value", value!));
    }
    node.append(grid);
    return node;
  }

  function decidedSection(_word: WordSummary, detail: WordDetail): HTMLElement {
    const node = section("decided", undefined, false);
    const details = el(document, "details", "lr-words-decided");
    details.append(el(document, "summary", undefined, SECTIONS.decided));
    const card = () => el(document, "div", "lr-words-card");
    if (!detail.assessments.length) { const c = card(); c.textContent = DECIDED.noAssessment; details.append(c); }
    const assessments = detail.assessments.map(a => {
      const c = card();
      c.append(el(document, "b", undefined, `${levelName(a.level)} · ${shortDate(a.created_at)}`), el(document, "br"));
      c.append(el(document, "b", undefined, DECIDED.reason), ` ${a.reason}`, el(document, "br"), el(document, "b", undefined, DECIDED.weak), ` ${a.weak_points || DECIDED.noWeak}`);
      return c;
    });
    if (assessments.length) limited(details, "assessments", assessments);
    const observations = newestFirst(detail.observations);
    if (observations.length) {
      const raw = card();
      raw.append(el(document, "b", undefined, rawTitle(observations.length)));
      const rows = observations.map(o => el(document, "div", "lr-words-raw", o.claim !== null
        ? `· ${shortDate(o.occurred_at)} · claim ${o.claim}`
        : `· ${shortDate(o.occurred_at)} · modality ${o.modality} · task ${o.task}${o.question_form ? ` · form ${o.question_form}` : ""} · outcome ${o.outcome} · help ${o.help}${o.used_form ? ` · used ${o.used_form}` : ""}${o.usage ? ` · usage ${o.usage}` : ""}`));
      limited(raw, "raw", rows);
      details.append(raw);
    }
    if (detail.schedule) {
      const s = detail.schedule;
      const numbers = card();
      numbers.append(el(document, "b", undefined, DECIDED.scheduler));
      const kv = el(document, "div", "lr-words-kv");
      for (const [key, value] of [[SCHEDULER_FIELDS.state, SCHEDULER_STATES[s.state] ?? String(s.state)], [SCHEDULER_FIELDS.stability, stabilityDays(s.stability)],
        [SCHEDULER_FIELDS.difficulty, s.difficulty.toFixed(2)], [SCHEDULER_FIELDS.reps, String(s.reps)], [SCHEDULER_FIELDS.lapses, String(s.lapses)], [SCHEDULER_FIELDS.due, s.due.slice(0, 10)]]) {
        kv.append(el(document, "span", undefined, key!), el(document, "span", undefined, value!));
      }
      numbers.append(kv);
      details.append(numbers);
    }
    node.append(details);
    return node;
  }

  /** Keep the top bar and audio attached while changing the word's details, so playback and focus survive. */
  let frame: { panel: HTMLElement; body: HTMLElement; head: HTMLElement; audio: HTMLElement } | null = null;
  function render(): void {
    if (!current) { frame = null; slot.replaceChildren(); return; }
    const { word, detail, error } = current;
    if (!frame) {
      const panel = el(document, "aside", "lr-words-panel");
      // A click on its text keeps focus in the panel, so its keys keep working.
      panel.tabIndex = -1;
      const top = el(document, "div", "lr-words-panel__top");
      const nav = el(document, "div", "lr-words-panel__nav");
      nav.append(iconButton("lr-words-panel__previous", PREVIOUS_WORD, ICONS.up, () => step(-1)), iconButton("lr-words-panel__next", NEXT_WORD, ICONS.down, () => step(1)),
        el(document, "span", "lr-words-panel__position"));
      top.append(nav, iconButton("lr-words-panel__close", CLOSE_PANEL, ICONS.close, close));
      const body = el(document, "div", "lr-words-panel__body");
      const head = el(document, "div", "lr-words-panel__head");
      const audio = el(document, "div", "lr-words-panel__audio");
      head.append(audio);
      body.append(head);
      panel.append(top, body);
      slot.replaceChildren(panel);
      frame = { panel, body, head, audio };
    }
    const { panel, body, head, audio } = frame;
    const same = panel.dataset.id === String(word.id);
    const scroll = same ? panel.scrollTop : 0;
    const openFolds = same ? [...body.querySelectorAll("details")].map(d => d.hasAttribute("open")) : [];
    panel.dataset.id = String(word.id);
    panel.setAttribute("aria-label", PANEL_LABEL(word.form));
    for (const child of [...head.children]) if (child !== audio) child.remove();
    audio.before(...headText(word, detail));
    host.wordPlay?.(audio, word);
    const nodes: HTMLElement[] = [];
    if (error !== null) nodes.push(el(document, "p", "lr-error", error));
    else if (!detail) nodes.push(el(document, "p", "lr-words-small", PANEL_LOADING));
    else nodes.push(pronunciationSection(word, detail), levelSection(word, detail), laddersSection(word, detail), mistakesSection(word, detail),
      metSection(word, detail), scheduleSection(word, detail), decidedSection(word, detail));
    for (const child of [...body.children]) if (child !== head) child.remove();
    body.append(...nodes);
    position();
    panel.scrollTop = scroll;
    body.querySelectorAll("details").forEach((d, i) => { if (openFolds[i]) d.setAttribute("open", ""); });
    const focus = focusAfter?.node;
    focusAfter = null;
    focus?.focus();
  }

  const iconButton = (className: string, label: string, icon: string, onClick: () => void) => {
    const button = plainButton(document, `lr-words-icon ${className}`, "", onClick);
    button.innerHTML = icon;
    button.setAttribute("aria-label", label);
    return button;
  };
  /** Where the open word sits among the words on screen: the line and the two step buttons. */
  function position(): void {
    const panel = slot.querySelector(".lr-words-panel");
    if (!panel || !current) return;
    const shown = host.shown();
    const index = shown.findIndex(w => w.id === current!.word.id);
    (panel.querySelector(".lr-words-panel__previous") as HTMLButtonElement).disabled = index <= 0;
    (panel.querySelector(".lr-words-panel__next") as HTMLButtonElement).disabled = index < 0 || index >= shown.length - 1;
    panel.querySelector(".lr-words-panel__position")!.textContent = `${panelPosition(index, shown.length)} · ${PANEL_KEYS}`;
  }

  async function load(word: WordSummary, keep = false): Promise<void> {
    const mine = ++ticket;
    if (!keep || !current || current.word.id !== word.id) current = { word, detail: null, error: null, expanded: new Set() };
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

  function focusClose(): void { (slot.querySelector(".lr-words-panel__close") as HTMLElement | null)?.focus(); }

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

  function close(): void {
    if (!current) return;
    const id = current.word.id;
    current = null;
    ticket++;
    render();
    host.changed();
    host.tileButton(id)?.focus();
  }

  return {
    open,
    close,
    step,
    /** The page is gone: nothing still on its way draws into it. */
    dispose(): void { current = null; ticket++; },
    openId: () => current?.word.id ?? null,
    openLanguage: () => current?.word.language,
    /** The overview reloaded: take the word's new summary and reload its detail, keeping the panel as it is. */
    refresh(words: readonly WordSummary[]): void {
      if (!current) return;
      const word = words.find(w => w.id === current!.word.id);
      if (word) void load(word, true); else close();
    },
    /** The words on screen changed: the position line follows. */
    position,
    /** Draws the open word again (speech readiness changed). */
    redraw: () => { if (current) render(); },
  };
}

/** The pronunciation rows: the pronunciation, its notation and the meaning it goes with. */
export function pronunciationTable(document: Document, language: string, rows: readonly PronunciationShown[], old: boolean): HTMLElement {
  const table = el(document, "table", "lr-words-pron");
  if (old) table.dataset.old = "true";
  const head = el(document, "tr");
  for (const title of PRONUNCIATION_COLUMNS) head.append(el(document, "th", undefined, title));
  const thead = el(document, "thead");
  thead.append(head);
  const body = el(document, "tbody");
  for (const row of rows) {
    const tr = el(document, "tr");
    tr.append(inLanguage(el(document, "td", "lr-words-pron__value", row.pronunciation), language), el(document, "td", undefined, row.notation), el(document, "td", "lr-words-pron__meaning", row.meaning));
    body.append(tr);
  }
  table.append(thead, body);
  return table;
}
