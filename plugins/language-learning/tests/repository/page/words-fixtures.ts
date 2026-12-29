/** Made-up words for the word page's tests: mostly Mandarin, with one German, one Arabic and one Russian word. */
import type { LadderBar } from "../../../src/repository/backend.ts";
import type { AbilityState } from "../../../src/repository/ladder/abilities.ts";
import type { WordSummary } from "../../../src/repository/page/words-model.ts";

const FORMS = { 4: ["read_pick", "write_cued", "write_free", "own_sentence"], 2: ["hear_pick", "hear_type"] } as const;
/** A bar of `of` steps (4 written, 2 heard), easiest first, each with its state. */
export const states = (list: readonly AbilityState[], openMiss = false, tested = list.some(s => s !== "not_tested") || openMiss): LadderBar =>
  ({ steps: list.map((state, i) => ({ form: FORMS[list.length as 4 | 2][i]!, state })), tested, openMiss });
/** A bar whose first `passed` steps are passed and the rest not tested. */
export const bar = (passed: number, of: 4 | 2, openMiss = false, tested = passed > 0 || openMiss): LadderBar =>
  states(Array.from({ length: of }, (_, i): AbilityState => (i < passed ? "passed" : "not_tested")), openMiss, tested);

let next = 1;
export function word(form: string, partial: Partial<WordSummary> = {}): WordSummary {
  return {
    id: next++, language: "zh", kind: "word", form, meaning: "", level: null, last_seen: "2026-11-20T10:00:00Z", due: null, dueState: null,
    said_unknown: false, dueNow: false, bars: { written: bar(0, 4), heard: bar(0, 2) }, spellings: [], pronunciations: [],
    pronunciationsFetchedAt: null, pronunciationsStale: false, assessed_at: null, ...partial,
  };
}

const py = (pronunciation: string, meaning: string) => ({ pronunciation, notation: "pinyin", meaning });

export function words(): WordSummary[] {
  return [
    word("买单", { meaning: "to pay the bill", spellings: ["埋单"], level: "produces_with_help", last_seen: "2026-11-27T10:00:00Z", due: "2026-11-27T09:00:00Z", dueState: "overdue", dueNow: true,
      bars: { written: states(["reliable", "passed", "passed", "not_passed"], true), heard: bar(2, 2) }, pronunciations: [py("mǎidān", "to pay the bill")], pronunciationsFetchedAt: "2026-11-26T10:00:00Z" }),
    word("服务员", { meaning: "waiter", level: "produces", last_seen: "2026-11-27T09:00:00Z", due: "2026-12-01T09:00:00Z", dueState: "later",
      bars: { written: bar(3, 4), heard: bar(1, 2) }, pronunciations: [py("fúwùyuán", "waiter")], pronunciationsFetchedAt: "2026-11-25T10:00:00Z" }),
    word("不要辣", { kind: "expression", meaning: "not spicy", level: "produces_with_help", last_seen: "2026-11-26T09:00:00Z", due: "2026-11-28T03:00:00Z", dueState: "today", dueNow: true,
      bars: { written: bar(2, 4), heard: bar(0, 2) }, pronunciations: [py("bú yào là", "not spicy")], pronunciationsFetchedAt: "2026-11-25T10:00:00Z" }),
    word("还", { meaning: "still; also; to give back", level: "recognizes", last_seen: "2026-11-27T08:00:00Z", due: "2026-11-30T09:00:00Z", dueState: "later",
      bars: { written: bar(1, 4), heard: bar(0, 2) }, pronunciations: [py("hái", "still; also")], pronunciationsFetchedAt: "2026-11-25T10:00:00Z", pronunciationsStale: true }),
    word("菜单", { meaning: "menu", level: "produces", last_seen: "2026-11-24T09:00:00Z", due: "2026-12-02T09:00:00Z", dueState: "later",
      bars: { written: bar(3, 4), heard: bar(2, 2) } }),
    word("筷子", { meaning: "chopsticks", level: "unknown", last_seen: "2026-11-26T08:00:00Z", said_unknown: true }),
    word("刷卡", { meaning: "to pay by card", level: null, last_seen: "2026-11-27T07:00:00Z", due: "2026-11-28T09:00:00Z", dueState: "today",
      bars: { written: bar(1, 4), heard: bar(0, 2, true) } }),
    word("Vorfall", { language: "de", meaning: "incident", level: "recognizes", last_seen: "2026-11-20T09:00:00Z", due: "2026-11-21T09:00:00Z", dueState: "overdue", dueNow: true,
      bars: { written: bar(1, 4), heard: bar(0, 2) }, pronunciations: [{ pronunciation: "ˈfoːɐ̯fal", notation: "IPA", meaning: "incident" }], pronunciationsFetchedAt: "2026-11-20T10:00:00Z" }),
    word("كتب", { language: "ar", meaning: "he wrote; books", level: "understands", last_seen: "2026-11-18T09:00:00Z", due: "2026-12-03T09:00:00Z", dueState: "later",
      bars: { written: bar(1, 4), heard: bar(1, 2) },
      pronunciations: [{ pronunciation: "كَتَبَ", notation: "vowel marks", meaning: "he wrote" }, { pronunciation: "كُتُب", notation: "vowel marks", meaning: "books" }], pronunciationsFetchedAt: "2026-11-18T10:00:00Z" }),
    word("замок", { language: "ru", meaning: "castle; lock", level: "recognizes", last_seen: "2026-11-19T09:00:00Z", due: "2026-12-04T09:00:00Z", dueState: "later",
      bars: { written: bar(1, 4), heard: bar(0, 2) },
      pronunciations: [{ pronunciation: "за́мок", notation: "stress mark", meaning: "castle" }, { pronunciation: "замо́к", notation: "stress mark", meaning: "lock" }], pronunciationsFetchedAt: "2026-11-19T10:00:00Z" }),
  ];
}

export const NAMES = new Map([["zh", "Chinese"], ["de", "German"], ["ar", "Arabic"], ["ru", "Russian"]]);
