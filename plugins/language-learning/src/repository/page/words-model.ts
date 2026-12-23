/** The word page's model, as pure code: search, the quick filters with their counts, the sort and the grouping per
 * language. The page holds every word of the overview and filters in the page. */
import type { LadderBar } from "../backend.ts";
import { accentFree } from "../words/normalize.ts";
import { LEVEL_NAMES } from "./words-text.ts";

/** A pronunciation as the page shows it. */
export interface PronunciationShown { pronunciation: string; notation: string; meaning: string }

/** One word of the overview handler, with the fields the page reads. */
export interface WordSummary {
  id: number; language: string; kind: string; form: string; meaning: string;
  level: string | null; last_seen: string | null; due: string | null;
  dueState: "overdue" | "today" | "later" | null;
  said_unknown?: boolean;
  /** No answer yet, only claims that it is unknown or a tap for its meaning: not scheduled for the learner. */
  waits_for_answer?: boolean;
  /** Due right now, by the practice tutor's rule. */
  dueNow: boolean;
  bars: { written: LadderBar; heard: LadderBar };
  spellings: string[];
  pronunciations: PronunciationShown[];
  pronunciationsFetchedAt: string | null;
  pronunciationsStale: boolean;
  assessed_at?: string | null;
}

export type FilterKey = "due" | "readsNotHeard" | "missed" | "pronunciation";
const FILTER_KEYS: readonly FilterKey[] = ["due", "readsNotHeard", "missed", "pronunciation"];
/** The level filter's value for a word never assessed. */
export const NOT_ASSESSED_KEY = "none";
export const LEVEL_KEYS = [NOT_ASSESSED_KEY, ...Object.keys(LEVEL_NAMES)] as const;
export type SortKey = "seen" | "due" | "level" | "az";
export const SORT_KEYS: readonly SortKey[] = ["seen", "due", "level", "az"];
/** "all" shows every language, grouped. */
export const ALL = "all";

export interface WordsState {
  language: string;
  query: string;
  filters: Record<FilterKey, boolean>;
  /** A key of LEVEL_KEYS, or "" for any level. */
  level: string;
  sort: SortKey;
}

export const initialState = (language: string): WordsState =>
  ({ language, query: "", filters: { due: false, readsNotHeard: false, missed: false, pronunciation: false }, level: "", sort: "seen" });

/** The grid opens on the language of the most recent session, else on every language. */
export const openingLanguage = (recentLanguage: string | null | undefined) => recentLanguage || ALL;

/** What search compares. Tone and accent marks, case and spaces are ignored: "maidan" finds mǎidān and
 * "замок" finds за́мок. Case is folded by the word's language, so "IŞIK"
 * finds ışık in Turkish. */
export function searchKey(text: string, language?: string): string {
  return accentFree(text.normalize("NFKC").toLocaleLowerCase(language)).replace(/\s+/gu, "");
}

/** The word, its meaning, its other spellings and each fetched pronunciation. A query matches when it matches under
 * the word's own language's case rules or under the default ones, so "Ice" still finds a Turkish word meaning "ice". */
export function matchesSearch(word: WordSummary, query: string): boolean {
  const fields = [word.form, word.meaning, ...word.spellings, ...word.pronunciations.map(p => p.pronunciation)];
  const language = safeLocale(word.language);
  return [language, undefined].some(rules => {
    const key = searchKey(query, rules);
    return !key || fields.some(text => searchKey(text, rules).includes(key));
  });
}

/** A language code toLocaleLowerCase takes, or undefined (the default case rules) for one it refuses. */
function safeLocale(language: string): string | undefined {
  try { "".toLocaleLowerCase(language); return language; } catch { return undefined; }
}

/** A written ability passed (or reliable) and no heard ability passed, also for a word never tested by ear. */
const anyPassed = (bar: LadderBar) => bar.steps.some(s => s.state === "passed" || s.state === "reliable");
export const readsNotHeard = (word: WordSummary) => anyPassed(word.bars.written) && !anyPassed(word.bars.heard);
/** An open miss on either track. */
const hasOpenMiss = (word: WordSummary) => word.bars.written.openMiss || word.bars.heard.openMiss;
/** No pronunciation fetched yet, or out of date. */
export const needsPronunciation = (word: WordSummary) => word.pronunciationsFetchedAt === null || word.pronunciationsStale;
export const isStale = (word: WordSummary) => word.pronunciationsFetchedAt !== null && word.pronunciationsStale;
const levelKey = (word: WordSummary) => word.level ?? NOT_ASSESSED_KEY;

const FILTERS: Record<FilterKey, (word: WordSummary) => boolean> = {
  // Due now; the overview already leaves out words the learner only said they do not know.
  due: word => word.dueNow,
  readsNotHeard,
  missed: hasOpenMiss,
  pronunciation: needsPronunciation,
};

/** The language and the search: what every count works within. */
const inScope = (word: WordSummary, state: WordsState) => (state.language === ALL || word.language === state.language) && matchesSearch(word, state.query);

/** Every active filter but `skip` (filters combine with AND). */
function passesOthers(word: WordSummary, state: WordsState, skip?: FilterKey | "level"): boolean {
  for (const key of FILTER_KEYS) if (key !== skip && state.filters[key] && !FILTERS[key](word)) return false;
  return skip === "level" || !state.level || levelKey(word) === state.level;
}

/** The words on screen, unsorted. */
export const visibleWords = (words: readonly WordSummary[], state: WordsState) => words.filter(w => inScope(w, state) && passesOthers(w, state));

interface FilterCounts {
  filters: Record<FilterKey, number>;
  levels: Record<string, number>;
  /** Of the pronunciation filter's words, the ones out of date. */
  outOfDate: number;
}

/** Each filter's count follows the other active filters, within the language and the search. */
export function filterCounts(words: readonly WordSummary[], state: WordsState): FilterCounts {
  const scoped = words.filter(w => inScope(w, state));
  const filters = Object.fromEntries(FILTER_KEYS.map(key => [key, scoped.filter(w => passesOthers(w, state, key) && FILTERS[key](w)).length])) as Record<FilterKey, number>;
  const levels = Object.fromEntries(LEVEL_KEYS.map(key => [key, scoped.filter(w => passesOthers(w, state, "level") && levelKey(w) === key).length]));
  const outOfDate = scoped.filter(w => passesOthers(w, state, "pronunciation") && isStale(w)).length;
  return { filters, levels, outOfDate };
}

/** Whether Clear has something to clear: a filter, a level or a search. */
export const anyFilter = (state: WordsState) => FILTER_KEYS.some(k => state.filters[k]) || !!state.level || !!state.query.trim();
export const cleared = (state: WordsState): WordsState => ({ ...initialState(state.language), sort: state.sort });

const time = (iso: string | null) => (iso === null ? null : Date.parse(iso));
/** A word the learner only said they don't know, or that waits for an answer, is not scheduled for them:
 * it has no due date to sort on. */
const dueTime = (word: WordSummary) => (word.said_unknown || word.waits_for_answer ? null : time(word.due));
const LEVEL_RANK = new Map<string, number>(LEVEL_KEYS.map((key, index) => [key, index]));

/** Last seen first; due date soonest first; level weakest first (never assessed before "Not known"); A to Z by the
 * language's own order. Words with no date, and words not scheduled, go last; ties go A to Z. */
export function sortWords(words: readonly WordSummary[], sort: SortKey): WordSummary[] {
  const collators = new Map<string, Intl.Collator>();
  const collator = (language: string) => {
    let c = collators.get(language);
    if (!c) { try { c = new Intl.Collator(language); } catch { c = new Intl.Collator(); } collators.set(language, c); }
    return c;
  };
  const az = (a: WordSummary, b: WordSummary) => collator(a.language).compare(a.form, b.form) || a.id - b.id;
  const nullsLast = (x: number | null, y: number | null, desc: boolean) => (x === null ? (y === null ? 0 : 1) : y === null ? -1 : desc ? y - x : x - y);
  const by: Record<SortKey, (a: WordSummary, b: WordSummary) => number> = {
    seen: (a, b) => nullsLast(time(a.last_seen), time(b.last_seen), true) || az(a, b),
    due: (a, b) => nullsLast(dueTime(a), dueTime(b), false) || az(a, b),
    level: (a, b) => (LEVEL_RANK.get(levelKey(a)) ?? 0) - (LEVEL_RANK.get(levelKey(b)) ?? 0) || az(a, b),
    az,
  };
  return [...words].sort(by[sort]);
}

export interface WordGroup { language: string; words: WordSummary[] }

/** The words on screen in their order. Under "All", one group per language, the groups by language name; else
 * one group. */
export function wordGroups(words: readonly WordSummary[], state: WordsState, names: ReadonlyMap<string, string> = new Map()): WordGroup[] {
  const shown = sortWords(visibleWords(words, state), state.sort);
  if (state.language !== ALL) return shown.length ? [{ language: state.language, words: shown }] : [];
  const languages = [...new Set(shown.map(w => w.language))].sort((a, b) => (names.get(a) ?? a).localeCompare(names.get(b) ?? b) || a.localeCompare(b));
  return languages.map(language => ({ language, words: shown.filter(w => w.language === language) }));
}

/** The words on screen in display order, for the arrow keys and the many-words button. */
export const shownInOrder = (groups: readonly WordGroup[]) => groups.flatMap(g => g.words);
