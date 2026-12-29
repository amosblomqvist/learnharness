/** Batch processing: host batch → select → extract → match → resolve → save → assess. */
import { randomUUID } from "node:crypto";
import type { ModelCatalogResponse, PluginModelSpec, PluginRecordBatch, PluginTaskOutcome, PluginWorkerService } from "learnharness-plugin-api";
import type { ChatUse, Kind, NewItem, NewObservation, ObservationRow, Store, AskedQuestion } from "../store/store.ts";
import type { QuestionType } from "../store/records.ts";
import { candidate, findCandidates, lookAlikes, resolverListed, type Drill } from "./candidates.ts";
import { languageName } from "../sessions/languages.ts";
import { GAP, displayForm, formKey, markFold, romanized, spacedScript, trimEnds } from "../words/normalize.ts";
import { holdsForm, holdsWord, itemOf, namedForm, wordKeys } from "../words/word-match.ts";
import { fitIds } from "../words/word-identity.ts";
import { acceptedTranscript, parseDeclared, renderAll, selectBatch, type Batch } from "./transcript.ts";
import { FORM_TESTS, type DrillForm } from "../questions/drill.ts";
import { DONT_KNOW_MARKER } from "../questions/practice-types.ts";
import { languageKind } from "../sessions/kinds.ts";
import { regionOf } from "../sessions/settings.ts";
import { dueStatus, type ObservationFacts } from "../ladder/weights.ts";
import { clampLevel, correctLevels, levelBounds, stateValues, wordStates } from "../ladder/abilities.ts";
import { EXTRACT_ID, extractPrompt, type ExtractInput, type ExtractResult } from "./workers/extract.ts";
import { RESOLVE_ID, resolvePrompt, type ResolveInput, type ResolveResult } from "./workers/resolve.ts";
import { ASSESS_ID, assessPrompt, type AssessInput, type AssessResult } from "./workers/assess.ts";

const MAX_BATCH_FAILURES = 3;
const MAX_ASSESSMENT_FAILURES = 3;

type TaskErrorCode = Extract<PluginTaskOutcome, { status: "failed" | "cancelled" | "interrupted" }>["error"]["code"];
/** A worker task that did not succeed. */
class WorkerError extends Error {
  constructor(message: string, readonly code: TaskErrorCode) { super(message); }
}
/** The codes that mean the model had its turns and gave no answer the validator accepted. */
const REJECTED = new Set<TaskErrorCode>(["max_turns", "no_result"]);
/** What one failed try at a batch or an assessment counts as. Only the model's rejected answers count
 * toward the three failures. Anything else is retried and never counted: a failed model call (run_error, which is how
 * a provider or network outage arrives), a timeout, a cancelled call, and a local fault such as an unreadable chat or a
 * storage error. */
function strikeOf(error: unknown): "rejected" | null {
  return error instanceof WorkerError && REJECTED.has(error.code) ? "rejected" : null;
}
/** The model slots are unset or the catalog can't be read. Says nothing about the batch, like an outage. */
class NotReady extends Error {}
/** The chat's language is not on the languages list: its batches wait, uncounted, until it is put back. */
class NotListed extends Error {}
const TIMEOUT_MS = 5 * 60_000;

interface PipelineDeps {
  store: Store;
  /** This plugin's id: session kind ids start with it. */
  pluginId: string;
  workers: Pick<PluginWorkerService, "start" | "wait" | "cancel">;
  catalog(): Promise<ModelCatalogResponse>;
  signal: AbortSignal;
  /** Called after anything the view shows has changed. */
  changed(): void;
  /** Optional work after a lesson batch is saved, still inside its host extraction lease. */
  afterLesson?(signal: AbortSignal): Promise<void>;
  now?: () => Date;
  newId?: () => string;
  /** Whether the chat is older than the repository: a development build's chat, never read. */
  madeBefore?(chatId: string): boolean;
}

interface PipelineStatus {
  running: boolean;
  waitingForModels: boolean;
  /** The first error of the latest run, or null when that run had none. Cleared when a run starts. */
  lastError: string | null;
  /** When the last run finished: it went through every chat it was given, with or without errors.
   * Not set by a run that was cancelled or that stopped because the model slots are unset. */
  lastRunAt: string | null;
}

/** The resolver runs on the learner's strong model when one is set, else on the auditor. */
type Models = { extractor: PluginModelSpec; auditor: PluginModelSpec; resolver: PluginModelSpec };

type DeliveredBatch = Pick<PluginRecordBatch, "chatId" | "sessionKindId" | "batchId" | "messages" | "context" | "signal">;

export class Pipeline {
  readonly status: PipelineStatus = { running: false, waitingForModels: false, lastError: null, lastRunAt: null };
  private queue: Promise<void> = Promise.resolve();
  /** Inside run(): batches belong to that run and don't start runs of their own. */
  private grouped = 0;
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(private readonly deps: PipelineDeps) {
    this.now = deps.now ?? (() => new Date());
    this.newId = deps.newId ?? randomUUID;
  }

  /** One run around several batches (the view's "Process now"): the status keeps the run's first error. */
  async run(work: () => Promise<void>): Promise<void> {
    this.begin();
    this.grouped++;
    try { await work(); }
    finally { this.grouped--; this.end(); }
  }

  /** The assessments that are due, on their own (a failed assessment is retried on the next run). */
  assessNow(): Promise<void> {
    return this.serial(async () => {
      const own = this.grouped === 0;
      if (own) this.begin();
      try {
        const models = await this.models().catch(error => { this.fail(errorText(error)); return null; });
        if (models) await this.assessDue(models);
      } finally { if (own) this.end(); }
    });
  }

  /** The record kind's extract: fold one host batch into the repository. Resolving lets the host mark the
   * batch covered; rejecting leaves it for a later retry. A batchId already saved or skipped resolves at once. A batch
   * rejected by the model three times is skipped; an outage or unset models never count as a try. */
  extractBatch(batch: DeliveredBatch & { recordKindId?: string }): Promise<void> {
    return this.serial(async () => {
      batch.signal.throwIfAborted();
      // Words the turn's questions brought may still be on their way to the files, and a write that stopped part way
      // is finished first, so what is saved already is not asked about again.
      await this.deps.store.recover();
      if (this.deps.store.batchState(batch.chatId, batch.batchId) || this.deps.madeBefore?.(batch.chatId)) return;
      // The learner asked to remove this session's traces: it is not read again.
      if (this.deps.store.removing().has(batch.chatId)) return;
      const own = this.grouped === 0;
      if (own) this.begin();
      try { await this.foldBatch(batch); }
      finally { if (own) this.end(); }
    });
  }

  /** Remove one chat's traces, in turn with the batches and assessments. */
  purge(chatId: string, signal: AbortSignal, otherUses?: () => readonly ChatUse[]): Promise<void> {
    return this.serial(async () => {
      signal.throwIfAborted();
      await this.deps.store.purgeChat(chatId, otherUses);
      this.deps.changed();
    });
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work);
    this.queue = next.then(() => undefined, () => undefined);
    return next;
  }

  private begin(): void {
    this.status.running = true; this.status.lastError = null; this.status.waitingForModels = false; this.deps.changed();
  }

  private end(): void {
    this.status.running = false;
    if (!this.deps.signal.aborted && !this.status.waitingForModels) this.status.lastRunAt = this.now().toISOString();
    if (!this.deps.signal.aborted) this.deps.changed();
  }

  private async foldBatch(batch: DeliveredBatch): Promise<void> {
    const { store } = this.deps;
    const { chatId, batchId } = batch;
    // The messages a skipped batch gives up on.
    let read = batch.messages.map(m => m.id);
    try {
      const kind = languageKind(this.deps.pluginId, batch.sessionKindId);
      if (!kind) throw new Error(`${batch.sessionKindId} is not a language session kind.`);
      if (!store.settings().languages.includes(kind.language)) throw new NotListed(`${kind.language} is not on the languages list.`);
      // The host's captured transcript, which the batch's members and coverage belong to, not the chat as it is now.
      const all = renderAll(acceptedTranscript(batch));
      // A batch can be delivered again cut differently (more was said before it was marked covered): messages a saved
      // batch already read are not read again.
      const done = (id: string) => store.processedMessage(chatId, id) || store.skippedMessage(chatId, id);
      const selected = selectBatch(all, new Set(batch.messages.map(m => m.id).filter(id => !done(id))));
      if (selected) selected.messages = selected.messages.filter(m => !done(m.id));
      // What the batch reads, the open tail carried from the batch before included. A tail left for a later
      // batch is not given up on with this one.
      read = selected?.messages.map(m => m.id) ?? [];
      if (!selected || !selected.messages.some(m => m.evidenceText)) {
        await store.saveBatch(chatId, batchId, [], [], [], [], batch.signal);
        return;
      }
      const full = store.full();
      if (full) throw full;
      const models = await this.models().catch(error => { throw new NotReady(errorText(error)); });
      if (!models) throw new NotReady("Set the extractor and auditor models first.");
      // In a practice session the extractor sees the items due_items handed out so far.
      const end = all.indexOf(selected.messages.at(-1)!);
      const drill = kind.shape === "practice" ? { handedOut: [...new Set(all.slice(0, end + 1).flatMap(m => m.handedOut))] } : null;
      batch.signal.throwIfAborted();
      await this.processBatch(chatId, kind.language, selected, drill, models, batchId, batch.signal);
      this.deps.changed();
      await this.assessDue(models);
      if (kind.shape === "lesson") {
        try { await this.deps.afterLesson?.(batch.signal); }
        catch { /* Optional work must not fail the saved batch. */ }
      }
    } catch (error) {
      if (batch.signal.aborted || this.deps.signal.aborted) throw error;
      // A language taken off the list is paused, not failing: nothing is counted or shown.
      if (error instanceof NotListed) throw error;
      const strike = strikeOf(error);
      const first = batch.messages[0]?.id;
      if (!strike || first === undefined) {
        // Unset models are shown by the status itself, not as an error.
        if (!(error instanceof NotReady && this.status.waitingForModels)) this.fail(`A batch could not be processed and will be retried: ${errorText(error)}`);
        this.deps.changed();
        throw error;
      }
      // A strike that can't be saved (a full file) leaves the batch for later, and says why.
      const outcome = await store.recordBatchFailure(chatId, batchId, first, strike, MAX_BATCH_FAILURES, read).catch(failure => {
        this.fail(`A batch failed and will be retried: ${errorText(failure)}`);
        this.deps.changed();
        throw failure;
      });
      this.fail(`${outcome === "skipped" ? "Skipped a batch after 3 failures" : "A batch failed and will be retried"}: ${errorText(error)}`);
      this.deps.changed();
      if (outcome === "retry") throw error;
    }
  }

  /** A failure outside a run, for the view's status. */
  report(error: unknown): void {
    this.fail(errorText(error));
    this.deps.changed();
  }

  /** Keep the first error of the run; a later success never clears it. */
  private fail(message: string): void { this.status.lastError ??= message; }

  private async models(): Promise<Models | null> {
    const catalog = await this.deps.catalog();
    const pins = catalog.rolePins;
    const extractor = pinnedModel(pins.extractor), auditor = pinnedModel(pins.auditor);
    this.status.waitingForModels = !extractor || !auditor;
    return extractor && auditor ? { extractor, auditor, resolver: pinnedModel(catalog.slots?.strong) ?? auditor } : null;
  }

  private async worker<T>(definitionId: string, requestId: string, input: unknown, prompt: string, model: PluginModelSpec, maxTurns: number, lease?: AbortSignal): Promise<T> {
    const task = this.deps.workers.start(definitionId, {
      requestId: `${requestId}:${this.newId()}`, input, prompt, model, purpose: "background", maxTurns, timeoutMs: TIMEOUT_MS,
    });
    let outcome;
    try { outcome = await this.deps.workers.wait(task.id, lease ? AbortSignal.any([this.deps.signal, lease]) : this.deps.signal); }
    catch (error) {
      if (lease?.aborted) this.deps.workers.cancel(task.id);
      throw error;
    }
    lease?.throwIfAborted();
    if (outcome.status !== "succeeded") throw new WorkerError(`${definitionId} ${outcome.status}: ${outcome.error.message}`, outcome.error.code);
    return outcome.result as T;
  }

  /** One batch: the extractor reads the batch, the code matches each of its entries to a word (asking the resolver about
   * saved words with the same letters and look-alikes), turns the extractor's observations and the code's own into rows,
   * and saves them in one write. */
  private async processBatch(chatId: string, language: string, batch: Batch, drill: Drill | null, models: Models, batchId: string, lease: AbortSignal): Promise<void> {
    const { store } = this.deps;
    const removals = store.removals();
    const candidates = findCandidates(store, language, batch, drill);
    const input = extractInput(store, language, chatId, batch, candidates);
    const extracted = await this.worker<ExtractResult>(EXTRACT_ID, `extract:${chatId}:${batchId}`, input,
      extractPrompt(input, candidates, batch.messages.flatMap(m => m.lines), batch.context.flatMap(m => m.lines)), models.extractor, 4, lease);
    const match = matchEntries(store, language, extracted);
    if (match.toResolve.length) {
      // The resolver is also shown the batch's declared and listed words, so a plural can go on its word.
      const resolveInput: ResolveInput = { language, items: match.toResolve, listed: resolverListed(store, candidates) };
      // The list was read before the extractor was asked.
      store.requireNoRemovalSince(removals);
      const resolved = await this.worker<ResolveResult>(RESOLVE_ID, `resolve:${chatId}:${batchId}`, resolveInput, resolvePrompt(resolveInput), models.resolver, 3, lease);
      // An id links to that word; "new" keeps the new item, or saves nothing for an unprompted use.
      for (const d of resolved.decisions) if (d.match !== "new") match.targets[d.index] = { itemId: d.match };
    }
    const marks = messageMarks(store, language, chatId, batch, input.evidence);
    const read: BatchRead = { store, language, batch, extracted, match, marks, facts: entryFacts(store, language, extracted, match, marks) };
    const rows = batchRows();
    addExtractorRows(rows, read);
    addCodeRows(rows, read);
    // New items take the extractor's meaning; a saved item's meaning only grows.
    const additions = extracted.items.flatMap(item => item.id !== undefined && item.meaning_addition?.trim() ? [{ item_id: item.id, addition: item.meaning_addition }] : []);
    lease.throwIfAborted();
    const { itemIds } = await store.saveBatch(chatId, batchId, [...match.newItems.values()].filter(i => rows.usedRefs.has(i.ref)), rows.observations, additions, batch.messages.map(m => m.id), lease, removals);
    // New answers can put a stored level outside its bounds; correctLevels moves it into range.
    await correctLevels(store, this.now().toISOString(), itemIds);
  }

  /** Recompute what's due from the data each run. An item whose assessment was rejected three times waits for a new observation.
   * A word marked for a fresh assessment is assessed whatever its new evidence, as a contradiction; a saved
   * assessment clears the mark. */
  private async assessDue(models: Models): Promise<void> {
    const { store } = this.deps;
    await store.recover();
    const full = store.full();
    if (full) { this.fail(full.message); return; }
    const settings = store.settings();
    const marked = new Set(store.markedForReview());
    for (const itemId of new Set([...store.itemsWithUnassessedEvidence(), ...marked])) {
      if (this.deps.signal.aborted) return;
      if (store.withheld(itemId)) continue;
      const current = store.currentAssessment(itemId);
      const fresh = store.observationsAfter(itemId, current?.last_observation_id ?? 0);
      const due = marked.has(itemId) ? { due: true as const, trigger: "contradiction" as const } : dueStatus(fresh.map(facts), current?.level ?? null, settings);
      if (!due.due) continue;
      const shown = store.latestObservations(itemId, settings.assessorCap);
      if (shown.length === 0) continue;
      const newest = Math.max(...(fresh.length ? fresh : shown).map(o => o.id));
      if (store.assessmentFailures(itemId, newest) >= MAX_ASSESSMENT_FAILURES) continue;
      const item = store.item(itemId)!;
      // The auditor sees the ability states and the range they allow; the code, not the auditor, has the
      // last word: a level outside the range moves to its nearest end on save.
      const answers = store.datedAttempts(itemId);
      const states = wordStates(answers, store.reliableSince(), store.twoTypesSince());
      const bounds = levelBounds(states, answers, store.allObservations(itemId).map(o => o.claim));
      const input: AssessInput = {
        language: item.language,
        item: { id: item.id, kind: item.kind, form: item.form, meaning: item.meaning },
        current: current ? { level: current.level, reason: current.reason, weak_points: current.weak_points, created_at: current.created_at } : null,
        abilities: stateValues(states), level_range: bounds,
        observations: shown.map(o => compact(o)),
        shownIds: shown.map(o => o.id),
      };
      try {
        const result = await this.worker<AssessResult>(ASSESS_ID, `assess:${itemId}:${shown.at(-1)!.id}`, input, assessPrompt(input), models.auditor, 3);
        await store.saveAssessment({
          item_id: itemId, level: clampLevel(result.level, bounds), reason: result.reason.trim(), weak_points: result.weak_points?.trim() || null,
          trigger: due.trigger, model: `${models.auditor.provider}/${models.auditor.id}`,
          last_observation_id: Math.max(...input.shownIds), created_at: this.now().toISOString(),
        }, result.cited_observation_ids, result.meaning_addition?.trim() || undefined);
        this.deps.changed();
      } catch (error) {
        if (this.deps.signal.aborted) return;
        // A failure that can't be saved (a full file) is not counted; the message below still shows.
        const strikes = strikeOf(error) === null ? 0 : await store.recordAssessmentFailure(itemId, newest).catch(() => 0);
        // A removal asked for meanwhile: the failure says nothing about the word as it will be.
        if (strikes === null || store.withheld(itemId)) continue;
        const waits = strikes >= MAX_ASSESSMENT_FAILURES;
        this.fail(`Assessing "${item.form}" failed ${waits ? "3 times and waits for new evidence" : "and will be retried"}: ${errorText(error)}`);
      }
    }
  }
}

/** What the extractor is given: each message's quotable text, the candidate words, the rebuilds with their judged words
 * (so its said_another_way can be checked), and the region when one is set (so the check is told what the tutor is). */
function extractInput(store: Store, language: string, chatId: string, batch: Batch, candidates: readonly { id: number }[]): ExtractInput {
  const evidence: Record<string, string> = {};
  for (const m of batch.messages) if (m.evidenceText) evidence[m.id] = m.evidenceText;
  const rebuilds: NonNullable<ExtractInput["rebuilds"]> = {};
  for (const m of batch.messages) {
    if (!m.rebuild || !m.test || evidence[m.id] === undefined) continue;
    const { ids, keys } = declaredIds(store, language, m.test.target, chatId, m.question);
    const items = [...ids].flatMap(id => { const item = store.item(id); return item ? [item] : []; });
    // The judged words' named forms too, after their keys.
    const named = (Array.isArray(m.test.target) ? m.test.target : []).flatMap(entry => { const form = namedForm(entry); return form === null ? [] : [formKey(form, language)]; });
    const all = [...items.map(item => item.form_key), ...keys, ...items.flatMap(item => store.aliases(item.id).map(alias => formKey(alias, language))), ...named];
    rebuilds[m.id] = { ids: [...ids], keys: [...new Set(all.filter(Boolean).map(markFold))] };
  }
  const region = regionOf(store.settings(), language);
  return { language, languageName: languageName(language), ...(region === undefined ? {} : { region }), evidence, candidateIds: candidates.map(c => c.id), ...(Object.keys(rebuilds).length ? { rebuilds } : {}) };
}

type ExtractedObservation = ExtractResult["items"][number]["observations"][number];

/** A word an observation goes on: a saved item, or a new item of this batch by its ref. */
type Target = { itemId: number } | { ref: string };
const targetKey = (target: Target) => ("ref" in target ? `ref:${target.ref}` : `id:${target.itemId}`);

/** The code's match of the extractor's entries to words: one target per entry (null saves nothing), the key of the
 * form each new entry proposed (kept after the resolver links it), the batch's new items, and the entries the resolver
 * is asked about. Same identity twice in one batch becomes one item. */
function matchEntries(store: Store, language: string, extracted: ExtractResult) {
  const targets: (Target | null)[] = [];
  const proposedKeys: (string | null)[] = [];
  const newItems = new Map<string, NewItem>();
  // Two new forms with the same letters, optional marks and punctuation at the ends aside, are one new item in
  // a batch, under the first one's key, with its form and meaning; the same fold as the identity lookup (sameLetters).
  const newRefs = new Map<string, string>();
  const newRefOf = (key: string) => newRefs.get(markFold(trimEnds(key)));
  const addNewItem = (item: NewItem) => { newItems.set(item.ref, item); newRefs.set(markFold(trimEnds(item.form_key)), item.ref); };
  const toResolve: ResolveInput["items"] = [];
  extracted.items.forEach((item, index) => {
    if (item.id !== undefined) { targets[index] = { itemId: item.id }; return; } // a saved item from the list
    const kind = item.kind as Kind;
    const form = item.form!, meaning = item.meaning!;
    const key = formKey(form, language);
    proposedKeys[index] = key;
    // Code never links a new form by its letters. The saved words with the same dictionary form
    // go to the resolver first, then the look-alikes; with neither, a new word is saved with no model call.
    const same = store.sameLetters(language, key);
    const incidental = item.basis === "incidental";
    if (incidental && same.length === 0) { targets[index] = null; return; }
    if (incidental) targets[index] = null; // An unprompted use is saved only on the saved word the resolver names
    else {
      const ref = newRefOf(key) ?? key; // the same letters twice in one batch are one new item
      if (!newItems.has(ref)) addNewItem({ ref, language, kind, form: displayForm(form), form_key: key, meaning: meaning.trim() });
      targets[index] = { ref };
    }
    const candidates = [...same.map(saved => candidate(store, saved, "same letters")), ...lookAlikes(store, language, key).filter(c => !same.some(s => s.id === c.id)).map(c => candidate(store, c, c.why))];
    if (candidates.length) toResolve.push({ index, kind, form, meaning, quote: item.observations[0]!.quote, candidates });
  });
  return { targets, proposedKeys, newItems, newRefOf, addNewItem, toResolve };
}
type Match = ReturnType<typeof matchEntries>;

/** Whether a target is one of the declared words: a declared item by id, saved key, accent variant or known spelling,
 * or a declared form the question had recorded no word for, whatever item it was linked to. */
function isDeclared(declared: Declared, target: Target, proposedKey: string | null): boolean {
  const open = (key: string) => declared.keys.has(key) && !declared.bound.has(key);
  return (proposedKey !== null && open(proposedKey)) || ("itemId" in target ? declared.ids.has(target.itemId) : open(target.ref));
}

/** What the batch's rendered messages tell the code about the answers in them, read once per batch. */
function messageMarks(store: Store, language: string, chatId: string, batch: Batch, evidence: Readonly<Record<string, string>>) {
  const questions = new Map(batch.messages.flatMap(m => (m.question === undefined ? [] : [[m.id, m.question] as const])));
  /** A target as the question behind this message declared it. */
  const declaredOf = (target: unknown, messageId: string): Declared => declaredIds(store, language, target, chatId, questions.get(messageId));
  const timestamps = new Map(batch.messages.map(m => [m.id, m.timestamp]));
  // Inside an open drill only the first answer counts; the code saves every later one as helped.
  const later = new Set(batch.messages.filter(m => m.afterFirstAnswer).map(m => m.id));
  // An answer given after slow playback is helped too, whatever the extractor says.
  const slow = new Set(batch.messages.filter(m => m.slowPlayback).map(m => m.id));
  // The reply in a correction scene is helped by its moment, whatever the extractor says.
  const scene = new Map(batch.messages.flatMap(m => (m.sceneHelp ? [[m.id, m.sceneHelp] as const] : [])));
  // On a drill submission or a typed task's answer, the items it declared take the modality and task of
  // its form or kind, and the form is saved with them. So is the question type, and a Listening or
  // dialogue answer the code labelled is handled the same way.
  const tests = new Map<string, { modality: string | null; task: string; form: string; type: QuestionType } & Declared>();
  for (const m of batch.messages) {
    if (!m.test) continue;
    tests.set(m.id, { modality: m.test.modality, task: m.test.task, form: m.test.form, type: m.test.type, ...declaredOf(m.test.target, m.id) });
  }
  const rawTests = new Map(batch.messages.flatMap(m => (m.test ? [[m.id, m.test.target] as const] : [])));
  // A chat message before the open drill's first submission is no answer: never an unaided pass on its items,
  // which are decided as declared words are.
  const beforeFirst = new Map<string, Declared>();
  for (const m of batch.messages) if (m.beforeFirstSubmission) beforeFirst.set(m.id, declaredOf(m.beforeFirstSubmission.target, m.id));
  // A chat message after the first answer of some keys of an open practice problem is helped on those keys' words.
  const afterFirst = new Map<string, Declared>();
  for (const m of batch.messages) if (m.afterFirstFor) afterFirst.set(m.id, declaredOf(m.afterFirstFor.target, m.id));
  const rebuild = new Set(batch.messages.filter(m => m.rebuild).map(m => m.id));
  // The answer the code decided on a submission's judged word (a hinge answer).
  const codeAnswers = new Map(batch.messages.flatMap(m => (m.codeAnswer ? [[m.id, m.codeAnswer] as const] : [])));
  const unchecked = new Set(batch.messages.filter(m => m.unchecked).map(m => m.id));
  const abstained = new Map(batch.messages.flatMap(m => (m.abstained ? [[m.id, m.abstained.target] as const] : [])));
  const picks = new Map(batch.messages.flatMap(m => (m.pick ? [[m.id, m.pick] as const] : [])));
  const presses = new Map(batch.messages.flatMap(m => (m.pressed ? [[m.id, m.pressed.target] as const] : [])));
  // Each rebuild's judged words with the form the passage named for them (appears_as), from the question.
  const namedForms = new Map<string, { entry: unknown; form: string }[]>();
  for (const m of batch.messages) {
    if (!m.rebuild || !m.test || !Array.isArray(m.test.target)) continue;
    namedForms.set(m.id, m.test.target.flatMap(entry => { const form = namedForm(entry); return form === null ? [] : [{ entry, form }]; }));
  }
  return {
    chatId, evidence, declaredOf, questions, rebuild, codeAnswers, unchecked, namedForms,
    /** Whether the message's question lists the words it tests, none at all included, and this is not one of them. */
    namesOthers: (messageId: string, target: Target, proposedKey: string | null) => {
      const code = codeAnswers.get(messageId), lesson = presses.get(messageId);
      if (!code && !Array.isArray(lesson) && !Array.isArray(rawTests.get(messageId))) return false;
      return ![tests.get(messageId), code && declaredOf([code.entry], messageId), Array.isArray(lesson) ? declaredOf(lesson, messageId) : undefined]
        .some(declared => !!declared && isDeclared(declared, target, proposedKey));
    },
    /** Whether a word is one of those the message's lesson question tested, answered "I don't know". */
    abstainedOn: (messageId: string, target: Target, proposedKey: string | null) =>
      abstained.has(messageId) && isDeclared(declaredOf(abstained.get(messageId), messageId), target, proposedKey),
    /** Whether a word is the one the message is judged on: declared by its test, or the word of the code's answer. */
    judged: (messageId: string, target: Target, proposedKey: string | null) => {
      const test = tests.get(messageId), code = codeAnswers.get(messageId);
      return (!!test && isDeclared(test, target, proposedKey)) || (!!code && isDeclared(declaredOf([code.entry], messageId), target, proposedKey));
    },
    /** Whether a score would give a word the question did not test credit for an option the learner picked: the quote
     * is from no text they wrote themselves, and the word is not in the question's target. */
    pickedForAnother: (messageId: string, quote: string, target: Target, proposedKey: string | null) => {
      const pick = picks.get(messageId);
      return !!pick && !pick.own.some(text => text.includes(quote)) && !isDeclared(declaredOf(pick.target, messageId), target, proposedKey);
    },
    occurredAt: (messageId: string) => new Date(timestamps.get(messageId) ?? Date.now()).toISOString(),
    /** `laterWord`: the word's key in an open practice problem already had its first answer before this message. */
    helpOf: (messageId: string, help: string | undefined, laterWord: boolean) =>
      scene.get(messageId) ?? ((later.has(messageId) || slow.has(messageId) || laterWord) && help === "none" ? "hinted" : help ?? null),
    /** Whether the message carries a test at all (a code-labelled answer). */
    tested: (messageId: string) => tests.has(messageId),
    /** The test of a message on a word it declared, or null. */
    testOf: (messageId: string, target: Target, proposedKey: string | null) => {
      const test = tests.get(messageId);
      return test && isDeclared(test, target, proposedKey) ? test : null;
    },
    drillItemBeforeFirst: (messageId: string, target: Target, proposedKey: string | null) => {
      const open = beforeFirst.get(messageId);
      return !!open && isDeclared(open, target, proposedKey);
    },
    answeredWord: (messageId: string, target: Target, proposedKey: string | null) => {
      const answered = afterFirst.get(messageId);
      return !!answered && isDeclared(answered, target, proposedKey);
    },
  };
}
type MessageMarks = ReturnType<typeof messageMarks>;

/** Whether an observation quotes nothing but the press of "I don't know". */
const pressOnly = (marks: MessageMarks, o: ExtractedObservation) => !(marks.evidence[o.message_id] ?? "").replaceAll(DONT_KNOW_MARKER, "\n").includes(o.quote);

/** Whether what an observation quotes may stand for this word; one that may not is as if the extractor never gave it. */
function quoteCounts(marks: MessageMarks, o: ExtractedObservation, target: Target, proposedKey: string | null): boolean {
  const id = o.message_id, judged = marks.judged(id, target, proposedKey);
  // "I don't know" is no answer. What quotes nothing but the press is a dont_know claim, never a score, and neither
  // stands on a word outside those the question lists.
  if (pressOnly(marks, o)) {
    if (!judged && (marks.namesOthers(id, target, proposedKey) || (!o.claim && (marks.tested(id) || marks.codeAnswers.has(id))))) return false;
  } else if (!o.claim && o.outcome === "right" && !marks.codeAnswers.has(id) && marks.abstainedOn(id, target, proposedKey)) {
    // An "I don't know" on several words: nothing beside the press passes one of them.
    return false;
  }
  if (o.claim) return true;
  if (marks.unchecked.has(id) && marks.testOf(id, target, proposedKey)) return false;
  // A picked option is the tutor's text: a score that quotes only it counts for the words the question tests alone.
  return !marks.pickedForAnother(id, o.quote, target, proposedKey);
}

/** What the extractor's own entries tell about each other: the forms it marks as spellings, the judged words it says a
 * rebuild says another way, and the phrases each message has a row on. */
function entryFacts(store: Store, language: string, extracted: ExtractResult, { targets, proposedKeys, newItems }: Match, marks: MessageMarks) {
  const { declaredOf } = marks;
  // The forms the extractor marks as spellings in this batch, by the item they are on, so a
  // rebuild that writes the word another script's way is right before the spelling is saved.
  const marked = new Map<string, string[]>();
  extracted.items.forEach((item, index) => {
    const target = targets[index];
    if (!target) return;
    const at = targetKey(target);
    for (const o of item.observations) if (o.spelling === true && o.outcome === "right" && o.used_form) marked.set(at, [...(marked.get(at) ?? []), formKey(o.used_form, language)]);
  });
  // The judged words the extractor says a rebuild says another way; the code writes no miss on them.
  const saidAnotherWay = (extracted.said_another_way ?? []).map(entry => ({ messageId: entry.message_id, declared: declaredOf([entry.id !== undefined ? { id: entry.id } : { form: entry.form }], entry.message_id) }));
  // A phrase is recorded as the phrase. Per message, the keys of the expressions (an item
  // of kind expression, or a key with a space or "…") with a row from that message; a row from the same message on
  // another word whose key stands inside one of them (whole words, or anywhere in a script written without spaces) is
  // dropped, unless the question targeted that word. The rows the code writes are not touched.
  const identity = (target: Target, index: number): { key: string; kind: string } | null => {
    if ("itemId" in target) { const saved = store.item(target.itemId); return saved ? { key: saved.form_key, kind: saved.kind } : null; }
    const fresh = newItems.get(target.ref);
    return fresh ? { key: fresh.form_key, kind: fresh.kind } : { key: target.ref, kind: String(extracted.items[index]?.kind ?? "word") };
  };
  const phrases = new Map<string, { key: string; at: string }[]>();
  extracted.items.forEach((item, index) => {
    const target = targets[index];
    const own = target ? identity(target, index) : null;
    if (!target || !own || !(own.kind === "expression" || /\s/u.test(own.key) || own.key.includes(GAP))) return;
    const at = targetKey(target);
    // A phrase row that is not saved drops nothing: the words inside it keep what the learner showed of them.
    for (const o of item.observations) {
      if (quoteCounts(marks, o, target, proposedKeys[index] ?? null)) phrases.set(o.message_id, [...(phrases.get(o.message_id) ?? []), { key: own.key, at }]);
    }
  });
  return {
    saidAnotherWay,
    markedSpellings: (target: Target) => marked.get(targetKey(target)) ?? [],
    /** Every key a matched word may be written as: the saved item's key and its known spellings, or the new form's key,
     * and the form the extractor proposed. */
    writtenKeys: (target: Target, proposedKey: string | null) =>
      [...("itemId" in target ? wordKeys(store, language, {}, target.itemId) : [target.ref]), ...(proposedKey ? [proposedKey] : [])],
    insidePhrase: (messageId: string, target: Target, index: number) => {
      const own = identity(target, index);
      const at = targetKey(target);
      return !!own && (phrases.get(messageId) ?? []).some(phrase => phrase.at !== at && phrase.key !== own.key
        && phrase.key.split(GAP).some(part => holdsWord(part, [own.key], language)));
    },
  };
}

/** The rows a batch saves: at most one per word and message (two entries can land on one item; the first observation
 * per message is kept), and the new items they use. */
function batchRows() {
  const observations: NewObservation[] = [];
  const attempts = new Set<string>();
  const usedRefs = new Set<string>();
  /** The extractor's rows that are saved. */
  const extractorRows: { messageId: string; target: Target; proposedKey: string | null }[] = [];
  return {
    observations, usedRefs, extractorRows,
    /** Whether this word has no row from this message yet; it has one from now on. */
    first: (target: Target, messageId: string) => {
      const attempt = `${targetKey(target)}\u0000${messageId}`;
      if (attempts.has(attempt)) return false;
      attempts.add(attempt);
      return true;
    },
    use: (target: Target) => { if ("ref" in target) usedRefs.add(target.ref); },
    add: (target: Target, base: Omit<NewObservation, "item_id" | "item_ref">) => {
      observations.push("ref" in target ? { ...base, item_ref: target.ref } : { ...base, item_id: target.itemId });
    },
  };
}
type BatchRows = ReturnType<typeof batchRows>;

/** One batch as the row steps read it. */
interface BatchRead { store: Store; language: string; batch: Batch; extracted: ExtractResult; match: Match; marks: MessageMarks; facts: ReturnType<typeof entryFacts> }

/** The rows of the extractor's observations, with what the code sets on them: the test's form, modality and task on a
 * declared word, unprompted use on any other word of a code-labelled answer, the help the messages' marks give, the
 * rebuild rule and the code's answer on a judged word. A row on a word inside a phrase of the same message is dropped,
 * unless the question targeted that word. */
function addExtractorRows(rows: BatchRows, { language, extracted, match: { targets, proposedKeys }, marks, facts }: BatchRead): void {
  const { chatId, evidence, declaredOf, rebuild, codeAnswers, namedForms } = marks;
  extracted.items.forEach((item, index) => {
    const target = targets[index];
    if (!target) return;
    const proposedKey = proposedKeys[index] ?? null;
    const kept = item.observations.filter(o => !(facts.insidePhrase(o.message_id, target, index) && !marks.judged(o.message_id, target, proposedKey))
      && quoteCounts(marks, o, target, proposedKey));
    if (!kept.length) return;
    rows.use(target);
    for (const o of kept) {
      if (!rows.first(target, o.message_id)) continue;
      const test = marks.testOf(o.message_id, target, proposedKey);
      const base = {
        modality: o.modality ?? null, task: o.task ?? null, question_form: test?.form ?? null,
        // A claim answers no question, so it carries no question type (it keeps the form).
        question_type: o.claim ? null : test?.type ?? null,
        // On a typed recall task the extractor's modality stands: read for a meaning, wrote for anything else typed.
        // On a hear_type drill, wrote when the extractor says the learner wrote the language, else heard.
        ...(o.claim || !test ? {} : { modality: test.modality ?? (test.form === "hear_type" ? (o.modality === "wrote" ? "wrote" : "heard") : o.modality === "read" ? "read" : "wrote"), task: test.task }),
        // A word in a code-labelled answer that the question did not declare is unprompted use, never a
        // pass. A claim stays a claim; a message with no test (a quiz answer, a chat line) is as the extractor says.
        ...(o.claim || test || !marks.tested(o.message_id) ? {} : { task: "unprompted", question_form: null, question_type: null }),
        help: o.claim ? null : o.outcome === "right" && o.help === "none" && marks.drillItemBeforeFirst(o.message_id, target, proposedKey) ? "hinted" : marks.helpOf(o.message_id, o.help, marks.answeredWord(o.message_id, target, proposedKey)), outcome: o.outcome ?? null, claim: o.claim ?? null,
        used_form: o.used_form ?? null, usage: o.usage?.trim() || null, quote: o.quote, fix: o.fix ?? null,
        // Only a spelling the extractor marks can be saved; the store refuses the cases of a script that mixes scripts.
        spelling: o.spelling === true,
        chat_id: chatId, message_id: o.message_id, occurred_at: marks.occurredAt(o.message_id),
      };
      // A judged word of a rebuild is right only when the rebuild
      // holds it, whatever modality the extractor gives: by its key or a known spelling (one the extractor marks in this
      // batch included), by the form the passage named for it in appears_as, or, in a script written with spaces, by the
      // form the extractor quoted from the rebuild. Otherwise it is saved wrong. A word typed in a romanization
      // comes first: the form is in Latin letters, the language is not, and the rebuild holds it. It is right
      // for hearing (heard) and teaches no spelling.
      if (test && rebuild.has(o.message_id) && base.outcome === "right" && base.claim === null) {
        const rebuilt = evidence[o.message_id] ?? "";
        const typed = base.used_form ?? "";
        const keys = [...facts.writtenKeys(target, proposedKey), ...facts.markedSpellings(target)];
        const named = namedForms.get(o.message_id)?.filter(form => isDeclared(declaredOf([form.entry], o.message_id), target, proposedKey)).map(form => form.form) ?? [];
        if (romanized(typed, language) && holdsWord(rebuilt, [formKey(typed, language)], language)) base.modality = "heard";
        else if (!holdsWord(rebuilt, keys, language) && !named.some(form => holdsForm(rebuilt, form, language))
          && !(spacedScript(language) && typed !== "" && holdsWord(rebuilt, [formKey(typed, language)], language))) base.outcome = "wrong";
      }
      // The judged word's row takes the code's answer, whatever the extractor says: right or wrong
      // with the help the code saw, or the dont_know claim. The question's form and type stay as the test set them.
      const decided = (marks.judged(o.message_id, target, proposedKey) ? codeAnswers.get(o.message_id) : undefined) ?? (pressOnly(marks, o) ? { claim: "dont_know" as const } : undefined);
      if (decided) {
        if ("claim" in decided) Object.assign(base, { claim: decided.claim, modality: null, task: null, help: null, outcome: null, question_type: null, used_form: null, fix: null, spelling: false });
        else if (test) Object.assign(base, { claim: null, outcome: decided.outcome, help: decided.help, modality: test.modality ?? "read", task: test.task, question_form: test.form,
          question_type: test.type, used_form: base.used_form ?? decided.quote, fix: decided.outcome === "right" ? null : base.fix });
      }
      rows.add(target, base);
      rows.extractorRows.push({ messageId: o.message_id, target, proposedKey });
    }
  });
}

/** The observations a practice type's code writes, each only where no row of the extractor's is saved on that word from
 * that message (matched by the declared-word rule; a row dropped above records nothing). A form that is not saved is saved with its meaning, or skipped when
 * it has none. */
function addCodeRows(rows: BatchRows, { store, language, batch, extracted, match: { targets, proposedKeys, newRefOf, addNewItem }, marks, facts }: BatchRead): void {
  const { chatId, declaredOf, questions } = marks;
  for (const m of batch.messages) for (const code of m.codeObservations ?? []) {
    const declared = declaredOf([code.entry], m.id);
    if (rows.extractorRows.some(row => row.messageId === m.id && isDeclared(declared, row.target, row.proposedKey))) continue;
    let target: Target | null = null;
    if ("id" in code.entry) target = store.item(code.entry.id)?.language === language ? { itemId: code.entry.id } : null;
    else {
      // A form that fits one saved word goes on it; a form marked "new" on the newest of two or
      // more fits. Only a form that fits nothing and is not marked "new" creates a word here: a "new" entry's word is
      // saved when its posing turn settles, and a form that fits several words without "new" writes nothing.
      // Among several fits, the ones this chat's questions used or brought count (as itemOf).
      const key = formKey(code.entry.form, language);
      const fits = store.markVariants(language, key);
      const isNew = code.entry.new === true;
      const saved = store.item(itemOf(store, language, code.entry, chatId, questions.get(m.id)) ?? 0);
      if (saved) target = { itemId: saved.id };
      else if (isNew || fits.length > 0) target = null;
      else if (newRefOf(key) !== undefined) {
        // The batch's new item with these letters stands only while one of the extractor's entries with them kept
        // it (the resolver answered "new", or nothing was asked). When the resolver linked every such entry to one saved
        // word, the row goes on that word; to several, it writes nothing, since code never picks one of them.
        const letters = markFold(trimEnds(key));
        const linked = extracted.items.flatMap((_, index) => {
          const proposed = proposedKeys[index], target = targets[index];
          return proposed != null && target && markFold(trimEnds(proposed)) === letters ? [target] : [];
        });
        const ids = new Set(linked.flatMap(t => ("itemId" in t ? [t.itemId] : [])));
        if (linked.length === 0 || linked.some(t => "ref" in t)) target = { ref: newRefOf(key)! };
        else target = ids.size === 1 ? { itemId: [...ids][0]! } : null;
      }
      else if (code.entry.meaning?.trim()) {
        // A form with a space or "…" is an expression, any other a word.
        addNewItem({ ref: key, language, kind: /\s|…/.test(code.entry.form.trim()) ? "expression" : "word", form: displayForm(code.entry.form), form_key: key, meaning: code.entry.meaning.trim() });
        target = { ref: key };
      }
    }
    if (!target) continue;
    const proposedKey = "form" in code.entry ? formKey(code.entry.form, language) : null;
    if (code.unless !== undefined && isDeclared(declaredOf(code.unless, m.id), target, proposedKey)) continue;
    if (facts.saidAnotherWay.some(said => said.messageId === m.id && isDeclared(said.declared, target!, proposedKey))) continue;
    if (!rows.first(target, m.id)) continue;
    rows.use(target);
    const claim = code.claim ?? null;
    rows.add(target, {
      // An answer row the code writes is always on a drill form.
      modality: claim ? null : code.modality ?? FORM_TESTS[code.form as DrillForm].modality, task: claim ? null : code.task ?? FORM_TESTS[code.form as DrillForm].task,
      // A claim keeps the form only on a word the message tests, as the extractor's claims do (a tapped supporting word has none).
      question_form: claim && !marks.testOf(m.id, target, proposedKey) ? null : code.form, question_type: claim ? null : code.type, help: claim ? null : code.help ?? "none", outcome: claim ? null : code.outcome ?? null, claim,
      used_form: claim ? null : code.usedForm ?? code.quote, usage: null, quote: code.quote, fix: null, chat_id: chatId, message_id: m.id, occurred_at: marks.occurredAt(m.id),
      // The code marks no spelling.
      spelling: false,
    });
  }
}

/** The fits a form stands for in a question already asked: those the question used or brought. Else none when the
 * question has `lost` a spelling, and otherwise those the chat used, else all of them. */
function among<T extends { id: number }>(store: Store, fits: T[], chatId: string | undefined, question: AskedQuestion | undefined, lost: boolean): T[] {
  if (chatId === undefined) return fits;
  const asked = question === undefined ? [] : fits.filter(fit => store.askedBy(chatId, question, fit.id));
  if (asked.length) return asked;
  if (lost) return [];
  const used = fits.filter(fit => store.usedBy(chatId, fit.id));
  return used.length ? used : fits;
}

/** A declared target as the declared-word rule reads it: the saved items it names, the keys of its forms, and those
 * keys that can only stand for the words the question recorded. */
export type Declared = { ids: Set<number>; keys: Set<string>; bound: Set<string> };

/** The declared-word rule: a target's ids, and for each declared form the saved items it fits. A declared form
 * also declares the saved item it may be written for, a mark variant or a known spelling, so an answer the extractor
 * or the resolver linked to that item is the question's answer, not unprompted use. A form declares
 * every word it fits, and a form marked "new" only the word it stands for (itemOf), with no key. The batch save and the practice
 * cards' results read declared words by this one rule. */
export function declaredIds(store: Store, language: string, target: unknown, chatId?: string, question?: AskedQuestion): Declared {
  const { ids, forms, newForms } = parseDeclared(target);
  // Per entry: `newForms` holds one form for each entry marked "new", in order, so each is matched once and a bare
  // entry with the same form stays bare. A form marked "new" declares no key, so a word another entry of the batch was
  // linked to by those letters is not its word.
  const pending = [...newForms];
  const keys = new Set<string>(), bound = new Set<string>();
  // A question that recorded a word none of its entries explains now has lost the spelling that led to it. Which
  // entry that was can't be told, so none of them may stand for any word the question did not record.
  const asked = chatId === undefined || question === undefined ? new Set<number>() : store.askedIds(chatId, question);
  const explained = new Set([...ids, ...forms.flatMap(form => fitIds(store, language, form))]);
  const lost = [...asked].some(id => !explained.has(id));
  for (const form of forms) {
    const at = pending.indexOf(form);
    if (at >= 0) {
      pending.splice(at, 1);
      const saved = itemOf(store, language, { form, new: true }, chatId, question);
      if (saved !== null) ids.push(saved);
    } else {
      const key = formKey(form, language);
      keys.add(key);
      const fits = store.markVariants(language, key);
      if (lost || fits.some(fit => asked.has(fit.id))) bound.add(key);
      for (const fit of among(store, fits, chatId, question, lost)) ids.push(fit.id);
    }
  }
  return { ids: new Set(ids), keys, bound };
}

/** The model of a role pin with its thinking level, or null when the role is unset. */
export function pinnedModel(pin: { model: { provider: string; id: string }; thinkingLevel?: NonNullable<ModelCatalogResponse["rolePins"]["extractor"]>["thinkingLevel"] } | null | undefined): PluginModelSpec | null {
  return pin ? { ...pin.model, ...(pin.thinkingLevel ? { thinkingLevel: pin.thinkingLevel } : {}) } : null;
}

export function facts(o: Pick<ObservationRow, "task" | "help" | "outcome" | "claim">): ObservationFacts {
  return { task: o.task, help: o.help, outcome: o.outcome, claim: o.claim } as ObservationFacts;
}

/** Observation fields shown to models and tools, without empty columns. The question type is not shown yet. */
export function compact(o: ObservationRow): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(o)) if (value !== null && key !== "item_id" && key !== "chat_id" && key !== "question_type") out[key] = value;
  return out;
}

export function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error); }
