import assert from "node:assert/strict";
import type { ChatRecord, ModelCatalogResponse, PluginStorage, PluginTaskOutcome } from "learnharness-plugin-api";
import { Pipeline } from "../../../src/repository/extraction/pipeline.ts";
import { validateExtract, type ExtractInput } from "../../../src/repository/extraction/workers/extract.ts";
import { validateResolve, type ResolveInput } from "../../../src/repository/extraction/workers/resolve.ts";
import { validateAssess, type AssessInput } from "../../../src/repository/extraction/workers/assess.ts";
import { levelBounds, wordStates } from "../../../src/repository/ladder/abilities.ts";
import { Store } from "../../../src/repository/store/store.ts";
import { storageIn, tempDir } from "../helpers.ts";
import { formKey } from "../../../src/repository/words/normalize.ts";

export type ErrorCode = Extract<PluginTaskOutcome, { status: "failed" | "cancelled" | "interrupted" }>["error"]["code"];

export const pin = { model: { provider: "fake", id: "cheap" } };
export const catalog = (extractor: unknown = pin, auditor: unknown = pin) => async () => ({ rolePins: { extractor, auditor } }) as unknown as ModelCatalogResponse;

export type Script = (definitionId: string, input: any) => unknown;

export const LESSON = "language-learning:es-lesson";
export const PRACTICE = "language-learning:es-practice";

/** The problems the host would name for these saved messages: each pose, the submissions to it until it ends, and its
 * conclusion or dismissal. The host's own checks on what it accepts are tested in the host. */
export function acceptedProblems(messages: readonly any[]) {
  return messages.flatMap((pose, resultMessageIndex) => {
    const problemId = pose.lhPracticePose?.snapshot.problemId;
    if (problemId === undefined) return [];
    const at = messages.findIndex(m => m.lhPracticeClose?.problemId === problemId
      || (m.customType === "selected-practice-dismissed" && m.details?.problemId === problemId));
    const last = messages[at];
    const attempts = messages.slice(0, at < 0 ? messages.length : at).flatMap((m, messageIndex) =>
      (m.customType === "plugin-problem-submission" && m.details?.problemId === problemId ? [{ messageId: m.id, messageIndex }] : []));
    const end = at < 0 ? undefined : last.lhPracticeClose ? { kind: "concluded", close: { resultMessageId: last.id, resultMessageIndex: at } }
      : { kind: "dismissed", messageId: last.id, messageIndex: at };
    return [{ problem: { problemId, resultMessageIndex }, attempts, ...(end ? { end } : {}) }] as never[];
  });
}

export async function harness(messages: unknown[], script: Script, opts: { catalog?: () => Promise<ModelCatalogResponse>; languages?: string[];
  /** Wraps the host's storage, to make a write fail. */
  storage?: (real: PluginStorage) => PluginStorage } = {}) {
  const dir = tempDir();
  const real = storageIn(dir.dir);
  const temp = { dir: dir.dir, dispose: dir.dispose, store: await Store.open(opts.storage?.(real) ?? real) };
  // A language off the list is not extracted, so the test languages are listed.
  await temp.store.saveSettings({ ...temp.store.settings(), languages: opts.languages ?? ["es", "fr", "zh"] });
  const record = { id: "chat1", title: "Spanish", createdAt: "2026-11-15T00:00:00Z", updatedAt: "", kind: LESSON, messages } as unknown as ChatRecord;
  const calls: { definitionId: string; input: any; requestId: string; prompt: string; model?: unknown }[] = [];
  const outcomes = new Map<string, PluginTaskOutcome>();
  let n = 0;
  const validators: Record<string, (r: unknown, i: any) => void> = {
    "extract-v1": (r, i) => validateExtract(r, i as ExtractInput),
    "resolve-v1": (r, i) => validateResolve(r, i as ResolveInput),
    "assess-v1": (r, i) => validateAssess(r, i as AssessInput),
  };
  const workers = {
    start(definitionId: string, options: { input: unknown; requestId: string; prompt: string; model?: unknown }) {
      const id = `task${++n}`;
      calls.push({ definitionId, input: options.input, requestId: options.requestId, prompt: options.prompt, model: options.model });
      try {
        const result = script(definitionId, options.input);
        validators[definitionId]!(result, options.input);
        outcomes.set(id, { id, status: "succeeded", result });
      } catch (error) {
        // A script error stands for a rejected answer; give the error a `code` to stand for another kind of failure.
        outcomes.set(id, { id, status: "failed", error: { code: (error as { code?: ErrorCode }).code ?? "max_turns", message: (error as Error).message } });
      }
      return { id } as never;
    },
    async wait(id: string) { return outcomes.get(id)!; },
    cancel() {},
  };
  const pipeline = new Pipeline({ store: temp.store, workers, pluginId: "language-learning", catalog: opts.catalog ?? catalog(),
    signal: new AbortController().signal, changed() {}, now: () => new Date("2026-11-15T12:00:00Z") });
  /** Deliver one host batch: the messages with these ids (default: all of them), under a batchId made from the ids. */
  const deliver = (ids?: string[], extra: { batchId?: string; sessionKindId?: string; signal?: AbortSignal; practiceProblems?: never[] } = {}) => {
    const chosen = ids ?? record.messages.map(m => m.id);
    const messages = record.messages.filter(m => chosen.includes(m.id));
    return pipeline.extractBatch({ recordKindId: "language-learning:repository", chatId: "chat1", sessionKindId: (extra.sessionKindId ?? record.kind) as never,
      batchId: extra.batchId ?? chosen.join(","), messages, context: { messages: record.messages, batchMessageIndexes: [], batchMessageFingerprints: [],
        practiceProblems: extra.practiceProblems ?? acceptedProblems(record.messages) },
      signal: extra.signal ?? new AbortController().signal });
  };
  return { ...temp, record, calls, pipeline, deliver };
}

/** The resolver's answer when every item's saved word with the same letters is the learner's word:

 * that candidate's id, else "new". */
export const resolveSame = (input: ResolveInput) => ({ decisions: input.items.map(i => ({ index: i.index, match: i.candidates.find(c => c.why === "same letters")?.id ?? ("new" as const) })) });

export const user = (id: string, text: string, ts = 1_763_200_000_000) => ({ id, role: "user", content: text, timestamp: ts });
export const teacher = (id: string, text: string) => ({ id, role: "assistant", content: [{ type: "text", text }], stopReason: "stop", timestamp: 1 });
export const freeRecall = (message_id: string, used_form: string, quote = used_form, outcome = "right") =>
  ({ message_id, modality: "wrote", task: "free_recall", help: "none", outcome, used_form, quote });

/** The level's bounds of a saved word, as the pipeline works them out on save. */
export const bounds = (store: Store, itemId: number) => {
  const answers = store.datedAttempts(itemId);
  return levelBounds(wordStates(answers, store.reliableSince()), answers, store.allObservations(itemId).map(o => o.claim));
};

export const dontKnow = (ids: string[]) => ({ items: [{ kind: "word", form: "把", meaning: "disposal marker", basis: "self_report",
  observations: ids.map(id => ({ message_id: id, claim: "dont_know", quote: "不知道" })) }] });

/** A typed task posed on `target`, answered with `text` (message r1), in a chat of `language`. */
export async function phraseChat(language: string, target: unknown, text: string, rows: object[],
  resolve: (input: ResolveInput) => unknown = resolveSame) {
  const h = await harness([], (def, given) => (def === "extract-v1" ? { items: rows } : def === "resolve-v1" ? resolve(given) : { level: "understands", reason: "ok", cited_observation_ids: given.shownIds }),
    { languages: ["ko", "zh", "es"] });
  h.record.kind = `language-learning:${language}-lesson` as never;
  h.record.messages = [
    { id: "a-c1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "typed_question", arguments: {} }], stopReason: "toolUse", timestamp: 1,
      lhQuestions: { "0": { questionId: "q-c1", pluginId: "language-learning", typeId: "typed", label: "Typed task", variant: "teach", input: { question: "?", type: "check", nodeId: "n1", payload: { kind: "construction", target, correctAnswer: text, explanation: "." } } } } },
    { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "typed_question", content: [], isError: false, timestamp: 1_763_200_000_000,
      details: { kind: "plugin-question", questionId: "q-c1", pluginId: "language-learning", typeId: "typed", contractVersion: 1, answer: { text } } },
    teacher("t1", "Right."),
  ] as unknown as ChatRecord["messages"];
  return h;
}

export const phraseRow = (kind: string, form: string, meaning: string, used_form: string, quote: string, outcome = "right") =>
  ({ kind, form, meaning, basis: "tested", observations: [{ message_id: "r1", modality: "wrote", task: "free_recall", help: "none", outcome, used_form, quote, ...(outcome === "right" ? {} : { fix: form }) }] });

/** ar: ذهب "went" [1] and, unless `one`, ذهب "gold" [2], each with an answer from another chat. */
export async function dhahab(store: Store, one = false): Promise<number[]> {
  const word = (ref: string, meaning: string) => ({ ref, language: "ar", kind: "word" as const, form: "ذهب", form_key: "ذهب", meaning });
  const old = (ref: string, id: string) => ({ ...freeRecall(id, "ذهب"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: ref }) as never;
  return (await store.saveBatch("old", "x1", one ? [word("went", "went")] : [word("went", "went"), word("gold", "gold")], one ? [old("went", "x1")] : [old("went", "x1"), old("gold", "x2")])).itemIds;
}

/** A lesson chat whose one user message u1 the extractor reads as `items`; the resolver answers with `resolve`, or by
 * resolveSame. `saved` is saved first, as `[form, meaning]` words of `language`. */
export async function backgroundCheck(t: { after(fn: () => void): void }, language: string, saved: [string, string][], items: object[], resolve?: (input: ResolveInput) => unknown) {
  const text = (items as { observations: { quote: string }[] }[]).flatMap(item => item.observations.map(o => o.quote)).join(" ");
  const h = await harness([user("u1", text), teacher("a1", "Bien.")], (def, given) => {
    if (def === "extract-v1") return { items };
    if (def === "resolve-v1") return resolve ? resolve(given) : resolveSame(given);
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  }, { languages: [language] });
  t.after(h.dispose);
  h.record.kind = `language-learning:${language}-lesson` as never;
  saved.forEach(([form, meaning], i) => h.store.saveBatch("old", `x${i}`, [{ ref: "w", language, kind: "word", form, form_key: formKey(form, language), meaning }],
    [{ ...freeRecall(`x${i}`, form), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "w" } as never]));
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const resolveCalls = h.calls.filter(c => c.definitionId === "resolve-v1");
  return { h, resolveCalls, words: () => h.store.itemsIn(language).map(i => [i.id, i.form, i.meaning, h.store.allObservations(i.id).filter(o => o.chat_id === "chat1").length]) };
}

export const tested = (form: string, meaning: string, used = form, basis = "tested") => ({ kind: "word", form, meaning, basis, observations: [freeRecall("u1", used)] });

export const answerNew = (input: ResolveInput) => ({ decisions: input.items.map(i => ({ index: i.index, match: "new" as const })) });
