/** The saved items shown to the extractor for one batch, each with the reason it was found. */
import type { ItemRow, Store } from "../store/store.ts";
import { GAP, accentFree, formKey, markFold, parts, spacedScript } from "../words/normalize.ts";
import { parseDeclared, type Batch, type RenderedMessage } from "./transcript.ts";
import type { ResolveCandidate } from "./workers/resolve.ts";

export interface Candidate { id: number; form: string; kind: string; meaning: string; why: string }

/** At most this many items found by spelling per batch. */
export const SPELLING_CAP = 50;

/** Lines written by the tutor, searched for known spellings. The app's and plugins' checks are left out. */
const TEACHER_TAGS = new Set(["TEACHER", "SIDE-HELPER", "QUESTION", "PROBLEM", "VERDICT"]);

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === "object") return Object.values(value).flatMap(strings);
  return [];
}

/** The tutor's words in one rendered message: tag and ids removed, JSON reduced to its string values. */
function teacherText(m: RenderedMessage): string {
  const out: string[] = [];
  for (const line of m.lines) {
    const match = /^([A-Z-]+) \[[^\]]*\] ?([\s\S]*)$/.exec(line);
    if (!match || !TEACHER_TAGS.has(match[1]!)) continue;
    let rest = match[2]!;
    if (match[1] === "QUESTION") rest = rest.replace(/^\([^)]*\) /, "");
    if (rest.startsWith("{")) { try { out.push(...strings(JSON.parse(rest))); continue; } catch { /* plain text */ } }
    out.push(rest);
  }
  return out.join("\n");
}

/** Finds keys in one text. Spaced scripts compare word tokens, exactly and accent-free; other scripts search the text. */
class Text {
  private readonly tokens: string[] = [];
  private readonly bare: string[] = [];
  private readonly flat: string;

  constructor(text: string, private readonly language: string, private readonly spaced: boolean, private readonly segmenter: Intl.Segmenter | null) {
    this.flat = spaced ? "" : formKey(text, language);
    if (spaced) for (const s of segmenter!.segment(text)) if (s.isWordLike) {
      const key = formKey(s.segment, language);
      if (key) { this.tokens.push(key); this.bare.push(accentFree(key)); }
    }
  }

  private keyTokens(text: string): string[] {
    return [...this.segmenter!.segment(text)].filter(s => s.isWordLike).map(s => formKey(s.segment, this.language)).filter(Boolean);
  }

  /** Index just after `part` found at or after `from`, or -1. */
  private find(part: string, from: number): number {
    if (!this.spaced) { const at = this.flat.indexOf(part, from); return at < 0 ? -1 : at + part.length; }
    const want = this.keyTokens(part);
    if (want.length === 0) return -1;
    const bareWant = want.map(accentFree);
    for (let i = from; i + want.length <= this.tokens.length; i++) {
      let ok = true;
      for (let j = 0; j < want.length && ok; j++) ok = this.tokens[i + j] === want[j] || this.bare[i + j] === bareWant[j];
      if (ok) return i + want.length;
    }
    return -1;
  }

  /** A paired phrase ("一…就") matches when all its parts occur in order. */
  has(key: string): boolean {
    let from = 0;
    for (const part of key.split(GAP).map(p => p.trim()).filter(Boolean)) {
      from = this.find(part, from);
      if (from < 0) return false;
    }
    return from > 0;
  }
}

/** Saved items whose form or remembered spelling appears in the batch (context lines are not searched).
 * Order: found in learner lines first, then longer spellings, then most recently observed. */
function spellingMatches(store: Store, language: string, batch: Batch, exclude: ReadonlySet<number> = new Set()): Candidate[] {
  const spaced = spacedScript(language);
  const segmenter = spaced ? new Intl.Segmenter(language, { granularity: "word" }) : null;
  const texts = batch.messages.map(m => ({
    learner: new Text(m.evidenceText, language, spaced, segmenter),
    teacher: new Text(teacherText(m), language, spaced, segmenter),
  }));
  const best = new Map<number, { learner: boolean; key: string; spelling: string | null }>();
  for (const { key, item_id, alias } of store.spellings(language)) {
    if (exclude.has(item_id) || !key) continue;
    const learner = texts.some(t => t.learner.has(key));
    if (!learner && !texts.some(t => t.teacher.has(key))) continue;
    const seen = best.get(item_id);
    if (!seen || (learner && !seen.learner) || (learner === seen.learner && key.length > seen.key.length)) best.set(item_id, { learner, key, spelling: alias });
  }
  if (best.size === 0) return [];
  const items = new Map(store.itemsByIds(language, [...best.keys()]).map(i => [i.id, i]));
  const recent = store.lastObserved([...best.keys()]);
  return [...best.entries()]
    .sort(([a, x], [b, y]) => Number(y.learner) - Number(x.learner) || y.key.length - x.key.length
      || (recent.get(b) ?? "").localeCompare(recent.get(a) ?? "") || a - b)
    .slice(0, SPELLING_CAP)
    .map(([id, match]) => {
      const item = items.get(id)!;
      return { id, form: item.form, kind: item.kind, meaning: item.meaning, why: `spelling "${match.spelling ?? item.form}"` };
    });
}

/** A language practice session: the ids due_items handed out so far. */
export interface Drill { handedOut: number[] }

/** The saved items shown to the extractor for one batch, in this order: declared on a posed question or problem in the
 * batch or its context lines; handed out by due_items in a drill; then, outside drills, spelling matches. */
export function findCandidates(store: Store, language: string, batch: Batch, drill: Drill | null): Candidate[] {
  const calls = new Map<number, string[]>();
  for (const m of [...batch.context, ...batch.messages]) for (const { callId, entries } of m.declared) {
    const { ids, forms } = parseDeclared(entries);
    // A declared form that now has saved items is listed by their ids: every word with its letters.
    const formIds = forms.flatMap(f => store.sameLetters(language, formKey(f, language)).map(item => item.id));
    for (const id of [...ids, ...formIds]) { const list = calls.get(id) ?? []; if (!list.includes(callId)) list.push(callId); calls.set(id, list); }
  }
  const out: Candidate[] = [];
  const seen = new Set<number>();
  const add = (ids: number[], why: (id: number) => string) => {
    for (const item of store.itemsByIds(language, ids.filter(id => !seen.has(id)))) {
      seen.add(item.id);
      out.push({ id: item.id, form: item.form, kind: item.kind, meaning: item.meaning, why: why(item.id) });
    }
  };
  add([...calls.keys()], id => `declared in ${calls.get(id)!.map(c => `[${c}]`).join(", ")}`);
  if (drill) add(drill.handedOut, () => "handed out for this practice session");
  else out.push(...spellingMatches(store, language, batch, seen));
  return out;
}

/** Two phrases share their fixed words when both have two or more and one set holds the other. */
function sharesWords(a: string[], b: string[]): boolean {
  if (a.length < 2 || b.length < 2) return false;
  const x = new Set(a), y = new Set(b);
  return [...x].every(w => y.has(w)) || [...y].every(w => x.has(w));
}

/** The most saved words tokenSiblings gives for one form. */
const SIBLING_CAP = 5;

/** The whole words of a key for tokenSiblings, compared by markFold: split at spaces and, for this search only, at
 * apostrophes; never at hyphens. */
const tokens = (key: string) => markFold(key).split(/[\s']+/u).filter(Boolean);

/** The saved words that hold a form as whole words, as "la casa" holds "casa" and "l'eau"
 * holds "eau": every word of the form is a word of the saved one, which has more. At most SIBLING_CAP, first by id.
 * None in a script written without spaces, which has no whole words to share. */
export function tokenSiblings(store: Store, language: string, key: string): ItemRow[] {
  if (!spacedScript(language) || key.includes(GAP)) return [];
  const asked = new Set(tokens(key));
  if (asked.size === 0) return [];
  const out: ItemRow[] = [];
  for (const item of store.itemsIn(language)) {
    if (item.form_key === key) continue;
    const own = new Set(tokens(item.form_key));
    if (own.size > asked.size && [...asked].every(word => own.has(word))) out.push(item);
    if (out.length === SIBLING_CAP) break;
  }
  return out;
}

/** A saved item as the resolver sees it, with why it was found and its fetched pronunciations, when
 * it has any. */
export function candidate(store: Store, item: { id: number; form: string; kind: string; meaning: string }, why: ResolveCandidate["why"]): ResolveCandidate {
  const pronunciations = store.pronunciations(item.id).map(p => ({ pronunciation: p.pronunciation, meaning: p.meaning }));
  return { id: item.id, form: item.form, kind: item.kind, meaning: item.meaning, why, ...(pronunciations.length ? { pronunciations } : {}) };
}

/** At most this many listed words that no question declared are shown to the resolver per call. */
export const LISTED_CAP = 50;

/** The batch's candidates as the resolver's listed words, in their order: every word a
 * question declared ("declared"), never cut, then the others ("listed": handed out or found by spelling), cut after
 * LISTED_CAP. Each carries its pronunciations, as an item's candidates do. */
export function resolverListed(store: Store, candidates: readonly Candidate[]): ResolveCandidate[] {
  const declared = candidates.filter(c => c.why.startsWith("declared"));
  const others = candidates.filter(c => !c.why.startsWith("declared")).slice(0, LISTED_CAP);
  return [...declared.map(c => candidate(store, c, "declared")), ...others.map(c => candidate(store, c, "listed"))];
}

/** Saved items a new form may be, for the resolver. A non-empty list sends the new item to the resolver, so it is never created silently.
 * Without pronunciations: the pipeline adds them (candidate) to what it sends the resolver. */
export function lookAlikes(store: Store, language: string, key: string): ResolveCandidate[] {
  const out = new Map<number, ResolveCandidate>();
  const add = (item: { id: number; form: string; kind: string; meaning: string }, why: ResolveCandidate["why"]) => {
    if (!out.has(item.id)) out.set(item.id, { id: item.id, form: item.form, kind: item.kind, meaning: item.meaning, why });
  };
  for (const item of store.nearCandidates(language, key)) add(item, "accent");
  const words = parts(key, language);
  for (const item of store.itemsIn(language)) if (item.form_key !== key && sharesWords(words, parts(item.form_key, language))) add(item, "shared words");
  // A saved word that holds the new form as a whole word ("el café" for "café").
  for (const item of tokenSiblings(store, language, key)) add(item, "shared word");
  for (const item of store.itemsByAliasKeys(language, [key])) add(item, "known spelling");
  return [...out.values()];
}

/** The candidate block of the extract prompt. */
export function candidateBlock(candidates: Candidate[]): string[] {
  if (candidates.length === 0) return ["Saved items found in this batch: none."];
  return [
    "Saved items found in this batch (answer with the id when the learner's word is one of these):",
    ...candidates.map(c => `[${c.id}] ${c.form} (${c.kind}): ${c.meaning}. Found as: ${c.why}`),
  ];
}
