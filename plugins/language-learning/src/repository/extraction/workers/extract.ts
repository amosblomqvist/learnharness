/** The extractor. Reads one batch and returns items with observations. */
import type { PluginWorkerDefinition } from "learnharness-plugin-api";
import { CLAIMS, HELPS, OUTCOMES, TASKS } from "../../sessions/settings.ts";
import { formKey, hasContent, markFold, slotProblem } from "../../words/normalize.ts";
import { candidateBlock, type Candidate } from "../candidates.ts";
import { profileBlock, profileOf } from "../../sessions/language-profiles.ts";
import { WORD_TEST } from "../../words/word-identity.ts";

export const EXTRACT_ID = "extract-v1";
const KINDS = ["word", "expression"] as const;
const BASES = ["tested", "mistake", "self_report", "incidental"] as const;
const MODALITIES = ["heard", "read", "spoke", "wrote"] as const;
/** The longest usage note. */
const USAGE_MAX = 120;

export interface ExtractInput {
  language: string;
  languageName: string;
  /** The learner's region for this language, when one is set; its line ends the notes. */
  region?: string;
  /** Evidence text per batch message id; quotes must come from here. */
  evidence: Record<string, string>;
  /** Ids of the saved items listed in the prompt; an answer by id must use one of them. */
  candidateIds: number[];
  /** The dictogloss rebuilds in this batch, by message id, with their judged words: the saved items they may be
   * and every key they may be written as, compared by markFold (the declared form, the item's key, its known spellings). */
  rebuilds?: Record<string, { ids: number[]; keys: string[] }>;
}

interface ExtractedObservation {
  message_id: string;
  modality?: string; task?: string; help?: string; outcome?: string; claim?: string;
  used_form?: string; usage?: string; quote: string; fix?: string;
  /** True on a right written or spoken answer whose used_form is the same word form written another way. */
  spelling?: boolean;
}
/** One entry: a saved item by `id`, or a new item by `form`, `kind` and `meaning`. */
interface ExtractedItem {
  id?: number;
  kind?: typeof KINDS[number]; form?: string; meaning?: string;
  /** Only with id. A meaning the saved one doesn't cover. */
  meaning_addition?: string;
  basis: typeof BASES[number];
  observations: ExtractedObservation[];
}
/** A judged word of a dictogloss rebuild whose sentence is there, saying the same without the word. */
interface SaidAnotherWay { message_id: string; id?: number; form?: string; quote: string }
export interface ExtractResult { items: ExtractedItem[]; said_another_way?: SaidAnotherWay[] }

export const EXTRACT_INSTRUCTIONS = `You record what a language learner showed they know or don't know in one part of a tutoring chat. You never talk to the learner.

You get the target language, a list of saved items found in this batch, a transcript batch and a few earlier context lines. Lines are tagged:
- LEARNER, ANSWER, LEARNER-THINKING, SUBMISSION, SIDE-LEARNER: the learner's own words. Only these are evidence.
- TEACHER, QUESTION, PROBLEM, VERDICT, PROCESSING, RESULT, SIDE-HELPER, LEARNER-NOTES: context only. Use them to judge what the learner was asked and whether they were helped.
- A QUESTION or PROBLEM may carry target: the items the tutor said it tests, by id or by dictionary form. Take that as the item the answer is about. Your job there is to judge the answer.
- VERDICT: how the tutor judged a practice problem when it ended. outcome is solved, solvedWithHints, movedOn, surrendered or dismissed; rung is how much hinting the problem needed (R0 to R5, null = no hint); missClass names the kind of mistake. Use it to set outcome and help for the learner's attempts on that problem.
- PROCESSING: a tool's automatic check of a learner's submission or answer. Use it like a VERDICT. Never quote it.
- RESULT: the app's check of the ANSWER with the same id. correct says whether the picked option was right; confidence is how sure the learner said they were, from 0 to 100. Use it to set outcome. Never quote it.
- A word that appears only in an option the learner did not pick is not evidence. Record nothing for it.
- An ANSWER that reads (pressed "I don't know") means the learner pressed the "I don't know" button and wrote nothing. Record it as a dont_know claim for the item the question tested, and quote it as written.
- A correction scene is a QUESTION with moment, the learner's line and the scene's lines. The learner's line in it is a quote of an earlier ANSWER, or a line the tutor wrote for the learner. It is never new evidence: record nothing from it. The ANSWER to the scene is the learner's reply in the scene: record it like a typed answer.
- A story relay turn is a PROBLEM whose payload has story and line. Its SUBMISSION is the learner's one sentence, which must carry the word in target. Judge that word with the tutor's VERDICT. A right word in a sentence that does not follow the story is right: put "does not follow the story" in usage.
- A hinge reading is a PROBLEM whose payload has text and questions. Each SUBMISSION answers one question: its PROCESSING line names the question's word and says whether the pick was correct. Record that word only, from that SUBMISSION.
- A dictogloss is a PROBLEM whose payload has passage. Its SUBMISSION is the learner's rebuild of the passage from memory, and LEARNER-NOTES are notes they took while listening: never judge or quote the notes. Record each word in target from the rebuild only. right: the learner wrote it where it belongs, in this or another correct form ("esse" where the passage had "essen"). wrong or partial: its sentence is there with a wrong or misspelt word in its place. A word typed in pinyin or another romanization is right when it is the word heard, and its modality is heard. When its sentence is there but says the same thing without the word, record nothing for the word: put it in said_another_way with the message_id and a quote of that sentence. When its sentence is missing, record nothing, even when the word stands elsewhere in the rebuild: the app records the miss.
- An unnatural answer is right: the tutor says the sentence is right or understood and gives a more natural wording, or follows it with a correction scene with moment unnatural. Its outcome is right, never partial, and it has no fix. Put the learner's wording and the natural one in usage, such as "unnatural: hatte eine Verzögerung; natural: es kommt zu einer Verzögerung".
- Context lines (marked "context, no evidence") are only for understanding. Never cite them.

What an item is:
- A word in its dictionary form (e.g. "ir", "把"), or a fixed phrase in its standard form (e.g. "tener ganas de"). A fixed phrase is its own item, apart from the words in it: 多少钱 and 多少 are two items.
- A phrase with a gap is its fixed words joined by "…" (e.g. "一…就", "not only…but also"). Never write what goes in the gap: no "+", no letters such as V or O, no "something", no brackets.
- A grammar pattern is not an item. Record it on the fixed word it depends on, and describe the pattern in usage. If a pattern has no fixed word (word order, a verb ending), record nothing for it.
- Number words: only the basic ones can be items (zero to ten, hundred, thousand and the like), and only when the question's target names them. A number built from them (四十六) is never an item. Record nothing for a number the learner only heard, read or wrote in passing.
- Record items of the target language only.
- An article, particle, counter or copula on its own is an item only when a question targeted it or the learner brought it. Otherwise a slip with one goes on the content word it belongs to, with the piece named in fix.

${WORD_TEST}

Naming the item:
- If the learner's word is in the saved items list, answer with its id and nothing else about the item. Several items can share a dictionary form or a spelling: ذهب "went" and ذهب "gold"; "fue" is a form of "ir" and of "ser". Pick the one whose meaning is what the learner meant.
- When the list has the learner's dictionary form only with an unrelated meaning, the learner's word is another word: give form, kind and meaning. The app checks it against the saved one.
- If it is not in the list, give form (the dictionary form), kind (word or expression) and meaning (a short gloss in the language the tutor explains in). A noun on its own is the saved noun with its article: when the list has it with its article, use that id. Write a new noun the way the learner's saved nouns in the list are written, with or without the article.
- With an id, add meaning_addition only when this batch shows a shade of the saved meaning that it doesn't cover. An unrelated meaning is another word: give it as a new item with form, kind and meaning.
- When the learner says they do not know a word and does not write it in the language being learned ("I don't know the word for the bill"), record nothing for it. Do not choose a word for them.

Which item an observation goes on:
- The word the learner was trying to produce. used_form keeps exactly what they wrote. Record nothing on the word they wrote by mistake.
- Another form of a word is that word, never a new item: "esse", "ging" and "kauft … ein" go on essen, gehen and einkaufen; "Haus" and "einem Haus" go on "das Haus". It is right when it is a correct form; put the form in usage ("past: ging").
- A word form that looks like another word belongs to its own word. كتب meaning "books" is a form of كتاب, never of كتب "he wrote". "fue" meaning "went" goes on ir. 가요 meaning "goes" goes on 가다. When its own word is not in the list, give that word's dictionary form as a new item, with used_form as the learner wrote it.
- Right: a substitute the language accepts for a letter the learner cannot type, the same word in another script of the language, a mark the language's normal writing leaves out.
- The right word written wrongly: outcome partial. That is a missing or wrong mark the language requires, a wrong capital, a spacing slip, a doubled or single consonant, a long or short vowel sign, or a slip of one letter or character. It stays partial on the word they needed when the slip makes another real word.
- Latin letters for a language written in another script: partial, except in a question by ear, where it is right and its modality is heard.
- A different word or expression that also fits the task, a word of another standard included: record nothing on the task's word.
- The notes on the language in the input name its own cases.
- A different real word ("want" for "went"): outcome wrong, on the word they needed.
- If you can't tell which word they meant and the tutor didn't correct it, record nothing.
- Record a phrase as the phrase. Don't also record the words inside it, unless the question targeted one of them. The app drops such rows.
- A negative is a form of the plain verb. A different verb used for respect is its own word. A fixed polite phrase taught as a phrase is its own expression, and its verb is a separate word.

usage: a few words on the pattern the learner used the item in or was tested on, when there is one (e.g. "把 + object + verb + result", "por for cause"). Leave it out for plain vocabulary.

basis says why the item is recorded:
- tested: the learner was asked about it (quiz, question, exercise).
- mistake: the learner got it wrong.
- self_report: the learner said they don't know it, asked what it means, or said they know it.
- incidental: the learner used it on their own, without being asked. A correct use of this kind is recorded with task unprompted. Skip trivial words. Using it in a sentence of the language being learned counts. Naming, quoting, listing or asking about it does not ("Please include 碗 too.").

Each observation is either evidence or a claim, never both:
- Evidence: modality (heard, read, spoke, wrote; typed or dictated text is "wrote"), task (options = picked from choices, cued_recall = produced it from a prompt or hint, free_recall = produced it from a plain prompt, unprompted = used it on their own), help (none, hinted, after_correction, primed = the item had just been shown), outcome (right, partial, wrong), used_form (exactly as the learner wrote it), and fix (the minimal correction, only when wrong or partial).
- spelling: true only on a right answer whose used_form is the same word form written another way: a substitute the language accepts, the word in another script of the language, or a mark the language leaves out ("schoen" for schön, ねこ for 猫). Never on another form of the word, another word, a word of another standard, an answer in Latin letters for a language written in another script, or a partial answer.
- For a recall task, modality is wrote when the learner typed the language being learned, and read when they typed what something means.
- For a hear_type drill, and for a typed answer to a listening or dialogue question, modality is wrote when the learner typed the language being learned, and heard when they typed what something means.
- Claim: claim (dont_know, asked_meaning, knows). used_form is optional.
- quote: the shortest exact excerpt of that message's evidence text that shows the observation. Copy it character for character.
- message_id: the id in brackets of a batch line the learner wrote. For ANSWER lines use the ANSWER id.

Record one observation for each learner message in which the item is tested or used. If the learner tries again in a later message, that is a second observation, with \`help\` set to what happened in between. Never record two observations for the same item from the same message.

help is never "none" for an answer the learner gave right after the tutor showed or corrected that word in the message before. Use "primed" when it was just shown and "after_correction" when it was just corrected. In a practice problem, the app saves every answer after the first one to the same question as helped, whatever help you give it; in a hinge reading each question has its own first answer. The app also saves the reply in a correction scene as helped.

Record nothing you can't support with a quote. If the batch has no evidence, submit an empty items list.`;

const evidenceObservation = {
  type: "object", additionalProperties: false,
  required: ["message_id", "quote"],
  properties: {
    message_id: { type: "string" },
    modality: { enum: [...MODALITIES] }, task: { enum: [...TASKS] }, help: { enum: [...HELPS] }, outcome: { enum: [...OUTCOMES] },
    claim: { enum: [...CLAIMS] },
    used_form: { type: "string" }, usage: { type: "string" }, quote: { type: "string" }, fix: { type: "string" },
    spelling: { type: "boolean" },
  },
};

export const EXTRACT_SCHEMA = {
  type: "object", additionalProperties: false, required: ["items"],
  properties: {
    items: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["basis", "observations"],
        properties: {
          id: { type: "integer" }, kind: { enum: [...KINDS] }, form: { type: "string" },
          meaning: { type: "string" }, meaning_addition: { type: "string" }, basis: { enum: [...BASES] },
          observations: { type: "array", minItems: 1, items: evidenceObservation },
        },
      },
    },
    said_another_way: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["message_id", "quote"],
        properties: { message_id: { type: "string" }, id: { type: "integer" }, form: { type: "string" }, quote: { type: "string" } },
      },
    },
  },
} as unknown as PluginWorkerDefinition["resultSchema"];

const blank = (v: unknown) => !hasContent(v);

/** The refusals of said_another_way. */
export const notRebuildRefusal = (i: number, id: string) => `said_another_way[${i}]: message ${id} is not a dictogloss rebuild in this batch.`;
export const idOrFormRefusal = (i: number) => `said_another_way[${i}]: give either id or form.`;
export const notJudgedRefusal = (i: number, word: string) => `said_another_way[${i}]: ${word} is not a judged word of that dictogloss.`;
/** The spelling mark on anything but a right written or spoken answer. */
export const spellingOnlyRightRefusal = (oat: string) => `${oat}: spelling goes only on a right answer the learner wrote or spoke, with used_form.`;
export const saidQuoteRefusal = (i: number, id: string) => `said_another_way[${i}]: quote must be copied exactly from message ${id}.`;
export const saidAndObservedRefusal = (at: string, word: string, id: string) => `${at}: ${word} is in said_another_way for message ${id}, so record no observation for it from that message.`;

/** A word as the said_another_way refusals name it: its form, or its id. */
const wordOf = (entry: { id?: number; form?: string }) => entry.form ?? `id ${entry.id}`;

/** "...", "…", "……" or "⋯" between the parts of a split form, with or without spaces around it. */
const USED_GAP = /\s*(?:\.{3,}|[…⋯]+)\s*/u;

/** Whether a used form stands in its quote: as written, or a form split with "…",
 * such as "kaufe … ein", when each of its parts stands in the quote, in that order. */
function inQuote(quote: string | undefined, used: string): boolean {
  if (typeof quote !== "string") return false;
  if (quote.includes(used)) return true;
  const parts = used.split(USED_GAP).map(part => part.trim()).filter(Boolean);
  if (parts.length < 2) return false;
  let from = 0;
  for (const part of parts) {
    const at = quote.indexOf(part, from);
    if (at < 0) return false;
    from = at + part.length;
  }
  return true;
}
/** Throws one message listing every problem so the model can fix them in one turn. */
export function validateExtract(result: unknown, input: ExtractInput): asserts result is ExtractResult {
  const problems: string[] = [];
  const items = (result as { items?: unknown })?.items;
  if (!Array.isArray(items)) throw new Error("result.items must be an array.");
  items.forEach((item: ExtractedItem, i) => {
    const at = typeof item?.form === "string" ? `items[${i}] (${item.form})` : `items[${i}]`;
    if (item.id !== undefined && item.form !== undefined) problems.push(`${at}: give either id or form, not both.`);
    else if (item.id !== undefined) {
      if (!input.candidateIds.includes(item.id)) problems.push(`${at}: id ${item.id} is not in the saved items list. Use an id from the list, or give form, kind and meaning.`);
    } else if (item.form === undefined) problems.push(`${at}: needs id or form.`);
    else {
      if (!KINDS.includes(item.kind!)) problems.push(`${at}: kind must be word or expression.`);
      if (blank(item.form)) problems.push(`${at}: form is empty.`);
      else {
        const slot = slotProblem(item.form, input.language);
        if (slot) problems.push(`${at}: form has a slot ("${slot}"). Write only the fixed words, and join the fixed words of a paired phrase with "…".`);
      }
      if (blank(item.meaning)) problems.push(`${at}: meaning is empty.`);
    }
    if (item.meaning_addition !== undefined) {
      if (item.id === undefined) problems.push(`${at}: meaning_addition only goes with an id; a new item has meaning.`);
      else if (blank(item.meaning_addition)) problems.push(`${at}: meaning_addition is empty; leave it out instead.`);
    }
    if (!BASES.includes(item.basis)) problems.push(`${at}: basis is invalid.`);
    if (!Array.isArray(item.observations) || item.observations.length === 0) { problems.push(`${at}: needs at least one observation.`); return; }
    const seen = new Set<string>();
    for (const o of item.observations) {
      if (seen.has(o?.message_id)) problems.push(`${at}: two observations from message ${o.message_id}. Keep one observation per item per message.`);
      seen.add(o?.message_id);
    }
    item.observations.forEach((o, j) => {
      const oat = `${at}.observations[${j}]`;
      const text = input.evidence[o.message_id];
      if (text === undefined) { problems.push(`${oat}: message_id ${o.message_id} is not a learner line in this batch.`); return; }
      if (blank(o.quote) || !text.includes(o.quote)) problems.push(`${oat}: quote must be copied exactly from message ${o.message_id}.`);
      if (o.usage !== undefined) {
        if (blank(o.usage)) problems.push(`${oat}: usage is empty; leave it out instead.`);
        else if (o.usage.trim().length > USAGE_MAX) problems.push(`${oat}: usage is longer than ${USAGE_MAX} characters.`);
      }
      const evidenceFields = [o.modality, o.task, o.help, o.outcome];
      if (o.claim !== undefined) {
        if (evidenceFields.some(f => f !== undefined)) problems.push(`${oat}: a claim has no modality, task, help or outcome.`);
        if (o.fix !== undefined) problems.push(`${oat}: a claim has no fix.`);
      } else {
        if (evidenceFields.some(f => f === undefined)) problems.push(`${oat}: evidence needs modality, task, help and outcome (or use claim).`);
        if (blank(o.used_form)) problems.push(`${oat}: evidence needs used_form.`);
        else if (!inQuote(o.quote, o.used_form!)) problems.push(`${oat}: used_form must appear inside the quote.`);
        if (o.fix !== undefined && o.outcome === "right") problems.push(`${oat}: fix is only for wrong or partial answers.`);
      }
      if (o.used_form !== undefined && o.claim !== undefined && !inQuote(o.quote, o.used_form)) problems.push(`${oat}: used_form must appear inside the quote.`);
      if (o.spelling === true && (o.claim !== undefined || o.outcome !== "right" || (o.modality !== "wrote" && o.modality !== "spoke") || o.task === "options" || blank(o.used_form)))
        problems.push(spellingOnlyRightRefusal(oat));
    });
  });
  // A judged word of a rebuild whose sentence says the same without it, listed instead of observed.
  const said = (result as { said_another_way?: unknown }).said_another_way;
  const listed: SaidAnotherWay[] = [];
  if (said !== undefined && !Array.isArray(said)) problems.push("said_another_way must be an array.");
  else (said ?? []).forEach((entry: SaidAnotherWay, i: number) => {
    const rebuild = input.rebuilds?.[entry?.message_id];
    if (!rebuild) { problems.push(notRebuildRefusal(i, String(entry?.message_id))); return; }
    if ((entry.id === undefined) === (entry.form === undefined)) { problems.push(idOrFormRefusal(i)); return; }
    const judged = entry.id !== undefined ? rebuild.ids.includes(entry.id) : rebuild.keys.includes(markFold(formKey(entry.form!, input.language)));
    if (!judged) problems.push(notJudgedRefusal(i, wordOf(entry)));
    else if (blank(entry.quote) || !input.evidence[entry.message_id]?.includes(entry.quote)) problems.push(saidQuoteRefusal(i, entry.message_id));
    else listed.push(entry);
  });
  items.forEach((item: ExtractedItem, i) => {
    const at = typeof item?.form === "string" ? `items[${i}] (${item.form})` : `items[${i}]`;
    for (const entry of listed) {
      const same = (item?.id !== undefined && item.id === entry.id)
        || (typeof item?.form === "string" && entry.form !== undefined && markFold(formKey(item.form, input.language)) === markFold(formKey(entry.form, input.language)));
      if (same && Array.isArray(item.observations) && item.observations.some(o => o?.message_id === entry.message_id))
        problems.push(saidAndObservedRefusal(at, item.form ?? wordOf(entry), entry.message_id));
    }
  });
  if (problems.length) throw new Error(`Fix these problems and submit again:\n- ${problems.join("\n- ")}`);
}

export function extractDefinition(): PluginWorkerDefinition {
  return {
    id: EXTRACT_ID, instructions: EXTRACT_INSTRUCTIONS, resultSchema: EXTRACT_SCHEMA,
    validateResult: (result, context) => validateExtract(result, context.input as ExtractInput),
  };
}

export function extractPrompt(input: ExtractInput, candidates: Candidate[], lines: string[], context: string[]): string {
  // The language's own block, for a supported language; with the region line, as the tutor gets it.
  const profile = profileOf(input.language);
  return [
    `Target language: ${input.languageName} (${input.language}). Record only items of this language.`,
    "",
    ...(profile ? [`Notes on ${input.languageName}:`, ...profileBlock(profile, input.region).replaceAll("{language}", input.languageName).trimEnd().split("\n"), ""] : []),
    context.length ? "Earlier lines (context, no evidence):" : "",
    ...context,
    "",
    ...candidateBlock(candidates),
    "Batch:",
    ...lines,
    "",
    "Call submit_result with the items.",
  ].filter((line, i, all) => line !== "" || all[i - 1] !== "").join("\n");
}
