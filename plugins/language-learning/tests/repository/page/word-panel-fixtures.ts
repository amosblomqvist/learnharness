/** Made-up word details for the panel's tests, shaped like the item-detail handler's answer. */
import type { LadderView } from "../../../src/repository/tools.ts";
import type { WordDetail, WordObservation } from "../../../src/repository/page/word-panel.ts";

let id = 100;
export function obs(partial: Partial<WordObservation>): WordObservation {
  return {
    id: id++, modality: "wrote", task: "cued_recall", help: "none", outcome: "right", claim: null, used_form: "x", usage: null, quote: "x", fix: null,
    chat_id: "c-l", occurred_at: "2026-11-24T10:00:00.000Z", question_form: "write_cued", chatTitle: "Restaurant Chinese", chatCreatedAt: "2026-11-24T09:00:00.000Z",
    step: { track: "written", form: "write_cued" }, fixed: false, ...partial,
  };
}
type Step = LadderView["written"]["steps"][number];
const counted = (answers: number, days: number) => ({ answers, days, types: [] as string[] });
const empty = (form: string) => ({ form, passed: false, passedAt: null, openMiss: null, helpedAt: null, state: "not_tested", missedAt: null, countsFromMiss: false, wasReliable: false, counted: counted(0, 0) }) as Step;

/** The upgrade's time for 买单: its two answers of 24 Nov are older, so they pass and never count toward reliable. */
export const BILL_RELIABLE_SINCE = "2026-11-24T12:00:00.000Z";
/** The two-types rule turned on after every answer of 买单, so its recognise-it keeps the reliable it had. */
export const BILL_TWO_TYPES_SINCE = "2026-11-28T12:00:00.000Z";

/** 买单: all four states in one word. Written: recognise it reliable (right picks on 25 and 26 Nov and a harder
 * right answer on 26 Nov, all after the upgrade); recall it with a cue passed (on 24 Nov) with the open miss of 27 Nov and
 * a helped answer after it; recall it without a cue passed after a partial miss on 25 Nov, now fixed; use it in your own
 * sentence not passed yet (one helped answer). Heard: both passed, neither reliable yet. Also an unnatural answer, two
 * right unprompted uses and an answer from a deleted chat. Observations newest first, as the handler gives them; the
 * ladder is what ladderView gives for them (a guard test in tests/repository/tools.test.ts). Times are spaced so the study days are the
 * same in every time zone. */
export function billDetail(itemId: number): WordDetail {
  const paying = { chat_id: "c-y", chatTitle: "Paying the bill", chatCreatedAt: "2026-11-27T09:00:00.000Z" };
  const practice = { chat_id: "c-p", chatTitle: "Restaurant practice", chatCreatedAt: "2026-11-26T09:00:00.000Z" };
  const pick = { modality: "read", task: "options", question_form: "read_pick", step: { track: "written" as const, form: "read_pick" as const } };
  const free = { task: "free_recall", question_form: "write_free", step: { track: "written" as const, form: "write_free" as const } };
  const observations = [
    obs({ occurred_at: "2026-11-27T12:00:00.000Z", modality: "heard", task: "cued_recall", question_form: "hear_type", step: { track: "heard", form: "hear_type" }, quote: "我来买单。", ...paying }),
    obs({ occurred_at: "2026-11-27T11:00:00.000Z", help: "after_correction", quote: "服务员，买单。", ...paying }),
    obs({ occurred_at: "2026-11-27T10:00:00.000Z", outcome: "wrong", quote: "服务员，我要卖单。", fix: "服务员，我要买单。", ...paying }),
    obs({ occurred_at: "2026-11-26T11:15:00.000Z", ...pick, quote: "买单", ...practice }),
    obs({ occurred_at: "2026-11-26T11:00:00.000Z", ...free, quote: "今天我买单。", usage: "unnatural: 我买单今天; natural: 今天我买单", ...practice }),
    obs({ occurred_at: "2026-11-26T10:00:00.000Z", modality: "heard", task: "options", question_form: "hear_pick", step: { track: "heard", form: "hear_pick" }, quote: "服务员，买单！", ...practice }),
    obs({ occurred_at: "2026-11-25T12:00:00.000Z", task: "free_recall", question_form: "own_sentence", step: { track: "written", form: "own_sentence" }, help: "hinted", quote: "今天我请客，我来买单。", chat_id: "c-q", chatTitle: "Restaurant lesson", chatCreatedAt: "2026-11-25T09:00:00.000Z" }),
    obs({ occurred_at: "2026-11-25T10:00:00.000Z", ...free, outcome: "partial", fixed: true, quote: "今天我买单了吗", fix: "今天我买单。", chat_id: "gone", chatTitle: null, chatCreatedAt: null }),
    obs({ occurred_at: "2026-11-25T09:00:00.000Z", ...pick, quote: "买单" }),
    obs({ occurred_at: "2026-11-24T11:00:00.000Z", quote: "我要买单。" }),
    obs({ occurred_at: "2026-11-24T10:00:00.000Z", ...pick, quote: "服务员，买单。" }),
    obs({ occurred_at: "2026-11-23T11:00:00.000Z", task: "unprompted", question_form: null, step: null, quote: "我们买单吧。" }),
    obs({ occurred_at: "2026-11-23T10:00:00.000Z", task: "unprompted", question_form: null, step: null, quote: "我买单。" }),
  ];
  const ladder: LadderView = {
    written: { hardest: "write_free", filled: 3, tested: true, openMiss: true, steps: [
      { form: "read_pick", passed: true, passedAt: "2026-11-26T11:15:00.000Z", openMiss: null, helpedAt: null, state: "reliable", missedAt: null, countsFromMiss: false, wasReliable: false, counted: counted(3, 2) },
      { form: "write_cued", passed: true, passedAt: "2026-11-24T11:00:00.000Z", openMiss: { at: "2026-11-27T10:00:00.000Z" }, helpedAt: "2026-11-27T11:00:00.000Z",
        state: "passed", missedAt: "2026-11-27T10:00:00.000Z", countsFromMiss: true, wasReliable: false, counted: counted(0, 0) },
      { form: "write_free", passed: true, passedAt: "2026-11-26T11:00:00.000Z", openMiss: null, helpedAt: null, state: "passed", missedAt: "2026-11-25T10:00:00.000Z", countsFromMiss: true, wasReliable: false, counted: counted(1, 1) },
      { ...empty("own_sentence"), helpedAt: "2026-11-25T12:00:00.000Z", state: "not_passed" },
    ] },
    heard: { hardest: "hear_type", filled: 2, tested: true, openMiss: false, steps: [
      { form: "hear_pick", passed: true, passedAt: "2026-11-26T10:00:00.000Z", openMiss: null, helpedAt: null, state: "passed", missedAt: null, countsFromMiss: false, wasReliable: false, counted: counted(2, 2) },
      { form: "hear_type", passed: true, passedAt: "2026-11-27T12:00:00.000Z", openMiss: null, helpedAt: null, state: "passed", missedAt: null, countsFromMiss: false, wasReliable: false, counted: counted(1, 1) },
    ] },
    next_test: { modality: "wrote", task: "cued_recall", form: "write_cued" }, next_heard: { modality: "heard", task: "cued_recall", form: "hear_type" }, unprompted: 2,
  };
  return {
    item: { id: itemId, language: "zh", kind: "word", form: "买单", meaning: "to pay the bill" },
    aliases: ["埋单"],
    schedule: { due: "2026-11-27T09:00:00.000Z", last_review: "2026-11-27T12:00:00.000Z", lapses: 1, reps: 6, stability: 2.4, difficulty: 6.1, state: 3 },
    assessments: [{ id: 1, level: "produces_with_help", reason: "Asked for the bill unaided, then wrote 卖单.", weak_points: "Mixes up 买 and 卖.", trigger: "threshold", model: "fake", created_at: "2026-11-27T13:00:00.000Z", cited: [] }],
    observations, ladder, unprompted: 2, claims: [],
    pronunciations: [{ pronunciation: "mǎidān", notation: "pinyin", meaning: "to pay the bill" }], pronunciationsFetchedAt: "2026-11-26T10:00:00.000Z", pronunciationsStale: false,
    said_unknown: false, dueNow: true, extractorPinned: true,
  };
}

const blankLadder = (): LadderView => ({
  written: { hardest: null, filled: 0, tested: false, openMiss: false, steps: ["read_pick", "write_cued", "write_free", "own_sentence"].map(empty) },
  heard: { hardest: null, filled: 0, tested: false, openMiss: false, steps: ["hear_pick", "hear_type"].map(empty) },
  next_test: { modality: "wrote", task: "cued_recall", form: "write_cued" }, next_heard: { modality: "heard", task: "cued_recall", form: "hear_type" }, unprompted: 0,
});

/** A plain detail: no answers, never assessed, nothing fetched. */
export function plainDetail(itemId: number, form: string, partial: Partial<WordDetail> = {}): WordDetail {
  return {
    item: { id: itemId, language: "zh", kind: "word", form, meaning: "" }, aliases: [], schedule: null, assessments: [], observations: [],
    ladder: blankLadder(), unprompted: 0, claims: [], pronunciations: [], pronunciationsFetchedAt: null, pronunciationsStale: false,
    said_unknown: false, dueNow: false, extractorPinned: true, ...partial,
  };
}
