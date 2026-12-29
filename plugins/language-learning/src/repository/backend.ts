/** The Language repository's backend. `activate` lists what it registers, in the order it registers it; each step below
 * gets what it shares with the others as the Repository it is given. */
import fs from "node:fs";
import path from "node:path";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { Store, type ChatUse, type PronunciationRow, type AskedQuestion } from "./store/store.ts";
import { languageName } from "./sessions/languages.ts";
import { Pipeline, declaredIds, errorText, pinnedModel } from "./extraction/pipeline.ts";
import { PRONUNCIATION_INSTRUCTIONS, checkAnswer, parseAnswer, pronunciationInput } from "./words/pronunciation.ts";
import { QuietTimers } from "./extraction/quiet.ts";
import { DEFAULT_SETTINGS, applyChange, cloneSettings, regionOf, type Settings } from "./sessions/settings.ts";
import { createTools, dueState, fixedSince, ladderPlace, ladderView, type LadderTrack } from "./tools.ts";
import { DAY_START, type AbilityState } from "./ladder/abilities.ts";
import type { DrillForm } from "./questions/drill.ts";
import { isDue } from "./ladder/scheduler.ts";
import { renderAll, type LhMessage } from "./extraction/transcript.ts";
import { practiceClose, problemSnapshot } from "./questions/practice-records.ts";
import { PRACTICE_NOTE, PROBER_NOTE, TOOL_NOTE } from "./sessions/instructions.ts";
import { lessonTargetProblems } from "./questions/declare.ts";
import { CHUNK_TOKENS, RECORD_KIND, RECORD_LABEL, languageKind, languageKinds, type LanguageKind } from "./sessions/kinds.ts";
import { broughtWords } from "./questions/practice-target.ts";
import { practiceType } from "./questions/practice-types.ts";
import { HINGE_TYPE_ID, broughtTokens } from "./questions/hinge-reading.ts";
import { SUMMARY_TOOL, summaryTool } from "./questions/lesson-summary.ts";
import { extractDefinition } from "./extraction/workers/extract.ts";
import { resolveDefinition } from "./extraction/workers/resolve.ts";
import { assessDefinition } from "./extraction/workers/assess.ts";
import { choiceQuizType, correctionSceneType, practiceMemory, registerCardHandlers, registerPracticeTypes, typedTaskType, type QuestionsContext, type SpeechChecks } from "./questions-backend.ts";

/** What "Process now" says when it could not run everything. */
const EXTRACTION_OFF = "Extraction is switched off.";
const CHAT_BUSY = "A chat is busy. Try again in a moment.";
/** The most extract calls "Process now" makes for one chat: each delivers everything uncovered at that moment. */
const PROCESS_ROUNDS = 10;

interface RepositoryBackendOptions {
  /** Given the repository once it is read: how a test arranges data in the running backend. */
  opened?(store: Store): void;
  /** Called with the listed languages at activation and after each change to them. */
  languagesChanged?(languages: string[]): void;
  /** Receives what the repository offers the plugin's other part. */
  connect?(repository: RepositoryConnection): void;
  /** Called after a removal of a session's traces from the repository, and at start for each one asked for before. */
  purged?(chatId: string): void;
  /** The speech part's checks of a hear drill's audio, and whether hear drills can be posed now. Without them, hear
   * drills are refused and due_items never suggests a heard step. */
  drillAudio?: SpeechChecks["drillAudio"];
  /** See SpeechChecks. */
  heardSlow?: SpeechChecks["heardSlow"];
  /** The speech part's check of a correction scene's speakers against the dialogue voices. Without it, the scene is
   * checked as text only. */
  sceneAudio?: SpeechChecks["sceneAudio"];
}

/** A tile's bar for one track: each ability's state, easiest first; whether any answer was placed on the track;
 * and the red mark of an open miss. */
export interface LadderBar { steps: { form: DrillForm; state: AbilityState }[]; tested: boolean; openMiss: boolean }
const bar = (track: LadderTrack): LadderBar => ({ steps: track.steps.map(s => ({ form: s.form, state: s.state })), tested: track.tested, openMiss: track.openMiss });
/** A pronunciation as the page shows it. */
const shown = (rows: readonly PronunciationRow[] | undefined) => (rows ?? []).map(r => ({ pronunciation: r.pronunciation, notation: r.notation, meaning: r.meaning }));
/** Due right now, by the practice tutor's rule (due_items); a word the learner only said they do not know
 * is never due. */
const dueNow = (s: { due: string | null; due_day: string | null; state: number | null }, waitsForAnswer: boolean, now: number) =>
  !waitsForAnswer && s.due !== null && isDue({ state: (s.state ?? 0) as never, due: Date.parse(s.due), ...(s.due_day ? { dueDay: s.due_day } : {}) }, now, DAY_START);

/** The most words one pronunciation model call takes. */
export const PRONUNCIATION_BATCH = 50;
const PRONUNCIATION_TIMEOUT_MS = 120_000;
const PRONUNCIATION_MAX_TOKENS = 8_192;
const PRONUNCIATION_MAX_STRIKES = 3;
/** Why a get-pronunciations call saved nothing. */
type PronunciationError = "invalid_request" | "no_model" | "call_failed" | "malformed";
type PronunciationResult =
  | { itemId: number; ok: true; pronunciations: { pronunciation: string; notation: string; meaning: string }[]; fetchedAt: string; stale: boolean }
  | { itemId: number; ok: false; reason: string; /** The word is no longer in the repository. */ gone?: true };
export interface GetPronunciationsOutput { error: PronunciationError | null; message?: string; results: PronunciationResult[]; saved: number; failed: number }
/** Only unusable model answers are strikes. The panel sees the same result without that accounting. */
interface PronunciationWork { output: GetPronunciationsOutput; rejected?: ReadonlySet<number> }
interface PronunciationSweepCall { signal: AbortSignal; permits(): boolean }

export interface RepositoryConnection {
  /** The problems with a declared `target` in one chat, from validateDeclared. None outside a listed language's kinds. */
  targetProblems(chatId: string, target: unknown): string[];
  /** Whether the learner asked to remove the session's traces, so nothing more is saved from it. */
  removing(chatId: string): boolean;
}

/** What the steps of activate share. */
interface Repository extends QuestionsContext {
  readonly options: RepositoryBackendOptions;
  /** Whether the repository still runs: not disposed, and not aborted by the host. */
  live(): boolean;
  /** Tells the open pages that the repository changed, while it runs. */
  changed(): void;
  /** A kind of a language that is listed now, or null. */
  kindOf(sessionKindId: string | undefined): LanguageKind | null;
  /** Whether the chat is older than the repository: nothing is read or saved from a development build's chats. */
  madeBefore(chatId: string): boolean;
  /** The pronunciation calls under way, by the words each one is fetching. */
  readonly fetching: Map<number, Promise<PronunciationWork>>;
  /** The extraction pipeline holds at most one automatic pronunciation batch at a time. */
  sweeping?: { language: string; cancel: AbortController };
}

export async function activate(ctx: PluginBackendContext, options: RepositoryBackendOptions = {}): Promise<() => void> {
  const bytesOnDisk = (file: string) => completeBytes(path.join(ctx.dataDirectory, file));
  const store = await Store.open(ctx.storage, { signal: ctx.signal, bytesOnDisk });
  options.opened?.(store);
  let disposed = false;
  const offs: (() => void)[] = [];
  const repo = repositoryOf(ctx, options, store, () => disposed);
  options.connect?.(connectionOf(repo));
  const pipeline = pipelineOf(repo);
  const purged = (chatId: string) => { removeLeftoverWrites(ctx.dataDirectory); options.purged?.(chatId); };
  await finishRemovals(repo, pipeline, purged);
  const extraction = quietExtraction(repo);
  offs.push(() => extraction.quiet.dispose());
  offs.push(ctx.workers.register(extractDefinition()), ctx.workers.register(resolveDefinition()), ctx.workers.register(assessDefinition()));
  offs.push(registerRecordKind(repo, pipeline, purged));
  const memory = practiceMemory();
  offs.push(registerPracticeTypes(repo, options, memory));
  offs.push(choiceQuizType(repo), typedTaskType(repo), correctionSceneType(repo, options));
  const kinds = languageKindsSync(repo);
  kinds.sync();
  offs.push(() => kinds.dispose());
  offs.push(...registerPageHandlers(repo, pipeline));
  offs.push(...registerCardHandlers(repo, memory, (chatId, messageId) => store.skippedMessage(chatId, messageId)));
  offs.push(...registerSettingsHandlers(repo, kinds.sync));
  offs.push(watchTurns(repo, extraction, error => pipeline.report(error)));
  offs.push(scheduleStartup(repo, extraction));
  return () => {
    if (disposed) return;
    disposed = true;
    for (const off of offs.reverse()) { try { off(); } catch { /* keep releasing */ } }
  };
}

function repositoryOf(ctx: PluginBackendContext, options: RepositoryBackendOptions, store: Store, disposed: () => boolean): Repository {
  const live = () => !disposed() && !ctx.signal.aborted;
  const kindOf = (sessionKindId: string | undefined) => {
    const kind = languageKind(ctx.manifest.id, sessionKindId);
    return kind && store.settings().languages.includes(kind.language) ? kind : null;
  };
  return {
    ctx, options, store, live, kindOf,
    madeBefore: chatId => {
      const created = ctx.learning.getSession(chatId)?.createdAt;
      return !!created && Date.parse(created) < Date.parse(store.reliableSince());
    },
    changed: () => { if (live()) ctx.events.emit("changed", {}); },
    fetching: new Map(),
    languageChat: chatId => kindOf(ctx.learning.getSession(chatId)?.kind),
  };
}

/** What the repository offers the speech part. */
function connectionOf({ store, languageChat }: Repository): RepositoryConnection {
  return {
    removing: chatId => store.removing().has(chatId),
    targetProblems: (chatId, target) => {
      const kind = languageChat(chatId);
      return kind ? lessonTargetProblems(store, kind.language, target) : [];
    },
  };
}

function pipelineOf(repo: Repository): Pipeline {
  const { ctx, store, changed, madeBefore } = repo;
  return new Pipeline({
    store, pluginId: ctx.manifest.id, workers: ctx.workers, signal: ctx.signal, changed, madeBefore,
    catalog: () => ctx.inference.catalog(), afterLesson: pronunciationSweep(repo),
  });
}

/** Extraction of the rest of a language chat once it has been quiet for a while. `extractNow` asks the host to extract
 * one chat now, below the record's chunkTokens too; the batches go through extractBatch. A quiet run that failed, was
 * aborted or could not run waits for another quiet period. */
function quietExtraction({ ctx, store, languageChat }: Repository) {
  const extractNow = (chatId: string) => ctx.records.extractNow(chatId).catch(() => undefined);
  /** Chats with a dismissal still to read: an extraction already running captured the chat before it. */
  const dismissals = new Map<string, symbol>();
  const runQuiet = async (chatId: string) => {
    const before = dismissals.get(chatId);
    const result = await extractNow(chatId);
    const latest = dismissals.get(chatId);
    // A run that started before the latest dismissal says nothing about it, however it ends.
    if (result === undefined || result.status === "failed" || result.status === "aborted" || (result.status === "busy" && latest) || latest !== before) quiet.retry(chatId);
    else dismissals.delete(chatId);
  };
  const dismissed = (chatId: string) => { dismissals.set(chatId, Symbol()); void runQuiet(chatId); };
  const quiet = new QuietTimers({
    delayMs: () => store.settings().quietMinutes * 60_000,
    fire: chatId => { if (languageChat(chatId)) void runQuiet(chatId); },
    setTimer: (fn, ms) => { const timer = setTimeout(fn, ms); timer.unref?.(); return timer; },
    clearTimer: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
  });
  ctx.signal.addEventListener("abort", () => quiet.dispose(), { once: true });
  return { quiet, extractNow, runQuiet, dismissed };
}
type Extraction = ReturnType<typeof quietExtraction>;

/** The record kind: its batches go to the pipeline. "Also remove their traces" removes the chat's observations and
 * the items left with none; a plain delete keeps everything. */
function registerRecordKind(repo: Repository, pipeline: Pipeline, purged: (chatId: string) => void): () => void {
  return repo.ctx.registerRecordKind({ id: RECORD_KIND, label: RECORD_LABEL, chunkTokens: CHUNK_TOKENS,
    extract: batch => pipeline.extractBatch(batch),
    purge: async (chatId, signal) => {
      // Saved before anything that waits: a batch may still be at a model.
      await repo.store.markRemoving(chatId);
      try { await pipeline.purge(chatId, signal, savedUses(repo, chatId)); }
      finally { purged(chatId); }
    } });
}

/** Finishes the removals that stopped before their records were gone, whether or not the deletion is asked for again. */
async function finishRemovals(repo: Repository, pipeline: Pipeline, purged: (chatId: string) => void): Promise<void> {
  const { ctx, store } = repo;
  for (const chatId of store.removing()) {
    try {
      if (store.holdsTraces(chatId)) await pipeline.purge(chatId, ctx.signal, savedUses(repo, chatId));
      purged(chatId);
    } catch (error) { console.warn(`[${ctx.manifest.id}] could not finish removing session ${chatId}'s records: ${errorText(error)}`); }
  }
}

/** A crash before a turn settled loses which words its questions used. A removal keeps a word another session used,
 * so the saved questions of sessions not being removed are read again. The sessions are read now; their words are looked
 * up when the returned function runs, inside the removal. */
function savedUses({ ctx, store, kindOf, madeBefore }: Repository, removedChat: string): () => ChatUse[] {
  const removing = store.removing();
  const asked = ctx.learning.listSessions().flatMap(chat => {
    // The host runs every removal before it deletes any session, so one already removed can still be read.
    const kind = chat.id === removedChat || removing.has(chat.id) || madeBefore(chat.id) ? null : kindOf(chat.kind);
    if (!kind) return [];
    try {
      const messages = ctx.learning.getSession(chat.id)?.messages ?? [];
      return [{ chatId: chat.id, language: kind.language, questions: kind.shape === "practice" ? practiceQuestions(messages) : lessonQuestions(messages) }];
    } catch (error) {
      // An unreadable session does not stop the removal.
      console.warn(`[${ctx.manifest.id}] could not read which words session ${chat.id} used: ${errorText(error)}`);
      return [];
    }
  });
  return () => asked.flatMap(({ chatId, language, questions }) => questions.flatMap(q =>
    [...declaredIds(store, language, q.declared, chatId, q).ids].map(itemId => ({ itemId, chatId, messageId: q.messageId, question: q.question }))));
}

/** The size of a .jsonl file up to its last complete row. The host drops what follows before it appends. */
function completeBytes(file: string): number | undefined {
  let fd: number;
  try { fd = fs.openSync(file, "r"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const chunk = Buffer.alloc(64 * 1024);
    for (let end = fs.fstatSync(fd).size; end > 0;) {
      const start = Math.max(0, end - chunk.length);
      const last = chunk.subarray(0, fs.readSync(fd, chunk, 0, end - start, start)).lastIndexOf(10);
      if (last >= 0) return start + last + 1;
      end = start;
    }
    return 0;
  } finally { fs.closeSync(fd); }
}

/** A crash in the middle of a write can leave a copy of what was being written beside the file. Removing a session's
 * traces removes those too. */
function removeLeftoverWrites(dataDirectory: string): void {
  const directory = path.join(dataDirectory, "repository");
  if (!fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const name of fs.readdirSync(directory)) if (/\.tmp-[0-9a-f-]{36}$/i.test(name)) fs.rmSync(path.join(directory, name), { force: true });
}

const AGENTS = ["prober", "teacher", "practice"] as const;

/** Per listed language, one lesson kind and one practice kind, kept in step with the settings. Each new list is
 * announced to languagesChanged. */
function languageKindsSync(repo: Repository) {
  const { store, options } = repo;
  const kinds = new Map<string, { key: string; offs: (() => void)[] }>();
  let announced: string | undefined;
  return {
    sync: () => {
      const settings = store.settings();
      const { languages: wanted } = settings;
      // A change of a language's region registers that language's kinds again (its prompts change).
      const keyOf = (code: string) => JSON.stringify([regionOf(settings, code) ?? null]);
      const drop = (code: string) => { for (const f of kinds.get(code)!.offs.reverse()) f(); kinds.delete(code); };
      for (const [code, entry] of kinds) if (!wanted.includes(code) || entry.key !== keyOf(code)) drop(code);
      // The host lists kinds in the order they were registered, so the languages after the first
      // one that must be registered again are registered again too, in the list's order, and the sidebar keeps its order.
      const kept = [...kinds.keys()];
      const inOrder = kept.findIndex((code, i) => code !== wanted[i]);
      if (inOrder !== -1) for (const code of kept.slice(inOrder)) drop(code);
      for (const code of wanted) if (!kinds.has(code)) kinds.set(code, { key: keyOf(code), offs: registerLanguage(repo, code, regionOf(settings, code)) });
      const announce = JSON.stringify(wanted);
      if (announce !== announced) { announced = announce; options.languagesChanged?.([...wanted]); }
    },
    dispose: () => { for (const entry of kinds.values()) for (const f of entry.offs) f(); kinds.clear(); },
  };
}

/** One language's two kinds, with their notes and tools. The notes and tools are limited to the language's kinds, so
 * native sessions and other kinds keep the host's prompts and tools. */
function registerLanguage({ ctx, store, options, kindOf }: Repository, code: string, region: string | undefined): (() => void)[] {
  const definitions = languageKinds(ctx.manifest.id, code, region);
  const full = (kind: { id: string }) => `${ctx.manifest.id}:${kind.id}` as const;
  const all = definitions.map(full);
  const lessons = definitions.filter(kind => kind.shape !== "practice").map(full), practice = definitions.filter(kind => kind.shape === "practice").map(full);
  const offs: (() => void)[] = [];
  try {
    for (const definition of definitions) offs.push(ctx.registerSessionKind(definition));
    offs.push(
      ctx.registerInstructions({ agents: [...AGENTS], sessionKinds: all, text: TOOL_NOTE }),
      ctx.registerInstructions({ agents: ["practice"], sessionKinds: practice, text: PRACTICE_NOTE }),
      ctx.registerInstructions({ agents: ["prober"], sessionKinds: lessons, text: PROBER_NOTE }),
      ctx.registerTools({ agents: [...AGENTS], sessionKinds: all, create: ({ chatId, sessionKindId, agent }) =>
        agent === "free" ? [] : createTools(store, kindOf(sessionKindId), agent, () => ({ chatId, messages: ctx.learning.getSession(chatId)?.messages ?? [] }), language => options.drillAudio?.ready(language) ?? false) }),
      // The lesson summary card, for the teacher of the lesson kinds only.
      ctx.registerTools({ agents: ["teacher"], sessionKinds: lessons, create: ({ chatId, sessionKindId }) => {
        const kind = kindOf(sessionKindId);
        return kind?.shape === "lesson" ? [summaryTool(kind.language, () => ctx.learning.getSession(chatId)) as never] : [];
      } }),
    );
  } catch (error) { for (const off of offs.reverse()) off(); throw error; }
  return offs;
}

/** The handlers of the Words page on Home. */
function registerPageHandlers(repo: Repository, pipeline: Pipeline): (() => void)[] {
  const { ctx } = repo;
  return [
    ctx.handle("overview", input => overview(repo, pipeline, input)),
    ctx.handle("item-detail", input => itemDetail(repo, input)),
    ctx.handle("get-pronunciations", async input => (await getPronunciations(repo, input)).output),
    ctx.handle("process-now", () => processNow(repo, pipeline)),
  ];
}

/** The Words page: every word with its state, and per language its counts. */
function overview({ ctx, store }: Repository, pipeline: Pipeline, input: unknown) {
  const language = (input as { language?: unknown } | null)?.language;
  const filter = typeof language === "string" && language ? language : null;
  const now = Date.now();
  // One query each for the answers, spellings and pronunciations of every word.
  const reliableSince = store.reliableSince(), twoTypesSince = store.twoTypesSince();
  const attempts = store.attemptsByItem(null), spellings = store.aliasesByItem(null), pronunciations = store.pronunciationsByItem(null);
  const items = store.itemSummaries(null).map(({ pronunciations_fetched_at, pronunciations_stale, ...item }) => {
    const ladder = ladderView(attempts.get(item.id) ?? [], reliableSince, twoTypesSince);
    return {
      ...item, dueState: item.due ? dueState({ due: item.due, due_day: item.due_day, state: item.state ?? 0 }, now) : null,
      dueNow: dueNow(item, item.waits_for_answer, now), bars: { written: bar(ladder.written), heard: bar(ladder.heard) },
      spellings: spellings.get(item.id) ?? [], pronunciations: shown(pronunciations.get(item.id)),
      pronunciationsFetchedAt: pronunciations_fetched_at, pronunciationsStale: pronunciations_stale === 1,
    };
  });
  // The words whose pronunciation is missing or out of date.
  const needed = (language: string | null) => items.filter(i => (language === null || i.language === language) && (i.pronunciationsFetchedAt === null || i.pronunciationsStale)).length;
  // The language of the most recent language session, where the grid opens.
  const recent = ctx.learning.listSessions().flatMap(chat => { const kind = languageKind(ctx.manifest.id, chat.kind); return kind ? [{ language: kind.language, at: chat.updatedAt }] : []; })
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  // A word that waits for an answer is not due, as in due_items.
  const dueToday = (language: string | null) => items.filter(i => (language === null || i.language === language) && !i.waits_for_answer && (i.dueState === "today" || i.dueState === "overdue")).length;
  // The language sessions, per language.
  const chats = new Map<string, string[]>();
  for (const chat of ctx.learning.listSessions()) {
    const kind = languageKind(ctx.manifest.id, chat.kind);
    if (kind) chats.set(kind.language, [...(chats.get(kind.language) ?? []), chat.id]);
  }
  const skipped = store.skippedBatches();
  const codes = [...new Set([...store.settings().languages, ...store.languages()])].sort();
  return {
    status: { ...pipeline.status, lastError: store.full()?.message ?? pipeline.status.lastError },
    languages: codes.map(code => ({
      code, name: languageName(code), dueToday: dueToday(code), chats: chats.get(code)?.length ?? 0,
      items: items.filter(i => i.language === code).length, skipped: (chats.get(code) ?? []).reduce((sum, id) => sum + (skipped.get(id) ?? 0), 0),
    })),
    dueToday: dueToday(filter),
    items: filter ? items.filter(i => i.language === filter) : items,
    recentLanguage: recent?.language ?? null,
    pronunciationsNeeded: needed(filter),
  };
}

/** One word's page: its spellings, schedule, assessments, answers and claims, ladder and pronunciations. */
async function itemDetail({ ctx, store }: Repository, input: unknown) {
  const id = (input as { itemId?: unknown } | null)?.itemId;
  if (typeof id !== "number") throw new Error("Expected itemId.");
  const item = store.item(id);
  if (!item) throw new Error("Unknown item.");
  const sessions = new Map(ctx.learning.listSessions().map(s => [s.id, s]));
  // Each quote links to its session by title and date.
  const session = (chatId: string) => ({ chatTitle: sessions.get(chatId)?.title ?? null, chatCreatedAt: sessions.get(chatId)?.createdAt ?? null });
  const observations = store.allObservations(id);
  const ladder = ladderView(store.datedAttempts(id), store.reliableSince(), store.twoTypesSince());
  const schedule = store.schedule(id) ?? null;
  const saidUnknown = store.claimedUnknown(id), waitsForAnswer = store.waitsForAnswer(id);
  // The pronunciation button needs the model pinned as extractor.
  const extractorPinned = await ctx.inference.catalog().then(catalog => !!catalog.rolePins?.extractor, () => false);
  return {
    item,
    aliases: store.aliases(id),
    schedule,
    assessments: store.assessments(id).map(a => ({ ...a, cited: store.citations(a.id) })),
    // Each answer's ladder step, and whether a mistake is fixed since, so the page never repeats the
    // ladder's rule.
    observations: observations.map(o => ({ ...o, ...session(o.chat_id), step: o.claim === null ? ladderPlace(o) : null, fixed: o.claim === null && fixedSince(o, observations) })),
    ladder, unprompted: ladder.unprompted,
    // Claims as plain dated lines, newest first.
    claims: observations.filter(o => o.claim !== null).map(o => ({ claim: o.claim!, quote: o.quote, occurred_at: o.occurred_at, chat_id: o.chat_id, ...session(o.chat_id) })),
    pronunciations: shown(store.pronunciations(id)),
    pronunciationsFetchedAt: item.pronunciations_fetched_at, pronunciationsStale: item.pronunciations_stale === 1,
    said_unknown: saidUnknown, waits_for_answer: waitsForAnswer, dueNow: schedule ? dueNow(schedule, waitsForAnswer, Date.now()) : false,
    extractorPinned,
  };
}

/** While the host's lesson extraction lease still holds, fill existing gaps, a language and at most 50 words at a
 * time. A failed batch ends this sweep. The next lesson retries it, except for words rejected three times this activation. */
function pronunciationSweep(repo: Repository): (lease: AbortSignal) => Promise<void> {
  const { ctx, store, fetching } = repo;
  const strikes = new Map<number, number>();
  return async lease => {
    const signal = AbortSignal.any([ctx.signal, lease]);
    if (signal.aborted || !repo.live()) return;
    const initial = store.settings();
    if (initial.autoPronunciations !== true) return;
    for (const language of initial.languages) {
      const permits = () => {
        if (signal.aborted || !repo.live()) return false;
        const settings = store.settings();
        return settings.autoPronunciations === true && settings.languages.includes(language);
      };
      if (!permits()) continue;
      const words = store.itemsIn(language);
      let cursor = 0;
      while (cursor < words.length && permits()) {
        const itemIds: number[] = [];
        while (cursor < words.length && itemIds.length < PRONUNCIATION_BATCH) {
          const { id } = words[cursor++]!;
          // A panel call that started first already owns this word. Don't pay again or hold the hook waiting for it.
          if ((strikes.get(id) ?? 0) < PRONUNCIATION_MAX_STRIKES && !fetching.has(id) && store.item(id) && !store.pronunciations(id).length) itemIds.push(id);
        }
        if (!itemIds.length) break;
        const cancel = new AbortController();
        const callSignal = AbortSignal.any([signal, cancel.signal]);
        repo.sweeping = { language, cancel };
        try {
          const { output, rejected } = await getPronunciations(repo, { itemIds }, { signal: callSignal, permits });
          if (callSignal.aborted || !repo.live()) return;
          for (const id of rejected ?? []) strikes.set(id, (strikes.get(id) ?? 0) + 1);
          if (output.error !== null || output.failed) return;
        } finally { repo.sweeping = undefined; }
      }
    }
  };
}

/** Each call is paid: a panel click joins an in-flight call for that word instead of paying again. Both entry points
 * use the same validation, transport and save path. Good words are saved; failed ones stay as they were. */
async function getPronunciations(repo: Repository, input: unknown, sweep?: PronunciationSweepCall): Promise<PronunciationWork> {
  const { store, fetching } = repo;
  const request = input as { itemIds?: unknown; regenerate?: unknown } | null;
  const raw = request?.itemIds;
  const refuse = (message: string): PronunciationWork => ({ output: { error: "invalid_request", message, results: [], saved: 0, failed: 0 } });
  if (!Array.isArray(raw) || !raw.every(id => Number.isSafeInteger(id))) return refuse("Expected a list of word ids.");
  if (request && Object.hasOwn(request, "regenerate") && typeof request.regenerate !== "boolean") return refuse("Expected regenerate to be true or false.");
  const ids = [...new Set(raw as number[])];
  if (ids.length === 0) return refuse("No words were given.");
  if (ids.length > PRONUNCIATION_BATCH) return refuse(`At most ${PRONUNCIATION_BATCH} words at a time.`);
  if (new Set(ids.flatMap(id => store.item(id)?.language ?? [])).size > 1) return refuse("The words are not all in one language.");
  const calls = new Map<number, PronunciationWork | Promise<PronunciationWork>>();
  const rest: number[] = [];
  // The intent, active call and saved result are checked together. A delayed Get/Update can't pay again once an
  // earlier call has saved fresh rows and left the in-flight map. Even Regenerate joins a call that's still running.
  for (const id of ids) {
    const active = fetching.get(id);
    if (active) { calls.set(id, active); continue; }
    const item = store.item(id);
    if (request?.regenerate !== true && item?.pronunciations_fetched_at && item.pronunciations_stale !== 1) {
      const pronunciations = shown(store.pronunciations(id));
      if (pronunciations.length) {
        calls.set(id, { output: { error: null, saved: 1, failed: 0, results: [{ itemId: id, ok: true, pronunciations, fetchedAt: item.pronunciations_fetched_at, stale: false }] } });
        continue;
      }
    }
    rest.push(id);
  }
  if (rest.length) {
    const call = fetchPronunciations(repo, rest, sweep);
    for (const id of rest) { calls.set(id, call); fetching.set(id, call); }
    const clear = () => { for (const id of rest) fetching.delete(id); };
    void call.then(clear, clear);
  }
  const works = await Promise.all(ids.map(async id => ({ id, ...await calls.get(id)! })));
  const results = works.map(({ id, output }) => output.results.find(r => r.itemId === id)!);
  const saved = results.filter(r => r.ok).length;
  // A call's error is this one's only when none of the words asked for was saved.
  const error = saved ? undefined : works.find(({ output }) => output.error !== null)?.output;
  return {
    output: { error: error?.error ?? null, ...(error?.message ? { message: error.message } : {}), results, saved, failed: ids.length - saved },
    ...(sweep ? { rejected: new Set(works.filter(({ id, rejected }) => rejected?.has(id)).map(({ id }) => id)) } : {}),
  };
}

/** One model call for these words, with the model pinned as extractor. */
async function fetchPronunciations({ ctx, store, changed }: Repository, ids: number[], sweep?: PronunciationSweepCall): Promise<PronunciationWork> {
  // A word removed meanwhile fails on its own; the rest of the batch goes on.
  const items = ids.flatMap(id => { const item = store.item(id); return item ? [item] : []; });
  const present = new Set(items.map(item => item.id));
  const goneResult = (itemId: number): PronunciationResult => ({ itemId, ok: false, reason: "The word is no longer in the repository.", gone: true });
  const language = items[0]?.language;
  const fail = (error: PronunciationError, message: string): PronunciationWork => ({
    output: { error, message, results: ids.map(itemId => (present.has(itemId) ? { itemId, ok: false, reason: message } : goneResult(itemId))), saved: 0, failed: ids.length },
    ...(sweep && error === "malformed" ? { rejected: present } : {}),
  });
  if (language === undefined) return { output: { error: null, results: ids.map(goneResult), saved: 0, failed: ids.length } };
  const removals = store.removals();
  const signal = sweep?.signal ?? ctx.signal;
  try {
    const model = pinnedModel((await ctx.inference.catalog()).rolePins?.extractor);
    signal.throwIfAborted();
    if (sweep && !sweep.permits()) return fail("call_failed", "Automatic pronunciation generation stopped. Try again.");
    if (!model) return fail("no_model", "Set the extractor model (the Cheap model) in Settings → Agent first.");
    // The words were read before the catalog answered.
    if (store.removals() !== removals) return fail("call_failed", "Records were removed while this was being fetched. Fetch it again.");
    const sent = pronunciationInput({ language, languageName: languageName(language), notationInUse: store.notationInUse(language, [...present]),
      words: items.map(item => ({ ...item, quotes: store.rightQuotes(item.id), spellings: store.aliases(item.id) })) });
    let message: Awaited<ReturnType<typeof ctx.inference.complete>>;
    try {
      message = await ctx.inference.complete({
        model, purpose: sweep ? "background" : "user", signal,
        context: { systemPrompt: PRONUNCIATION_INSTRUCTIONS, messages: [{ role: "user", content: JSON.stringify(sent), timestamp: Date.now() }] },
        options: { timeoutMs: PRONUNCIATION_TIMEOUT_MS, maxTokens: PRONUNCIATION_MAX_TOKENS },
      });
    } catch (error) { return fail("call_failed", errorText(error)); }
    signal.throwIfAborted();
    if (sweep && store.removals() !== removals) return fail("call_failed", "Records were removed while this was being fetched. Fetch it again.");
    if (message.stopReason === "error" || message.stopReason === "aborted") return fail("call_failed", message.errorMessage || `The call ended: ${message.stopReason}.`);
    const parsed = parseAnswer(message.content.flatMap(block => (block.type === "text" ? [block.text] : [])).join(""));
    if (!parsed.ok) return fail("malformed", parsed.reason);
    const checked = checkAnswer(parsed.value, [...present]);
    if ("malformed" in checked) return fail("malformed", checked.malformed);
    const fetchedAt = new Date().toISOString();
    const meanings = new Map(sent.words.map(w => [w.id, w.meaning]));
    const reasons = new Map(checked.failed.map(f => [f.id, f.reason]));
    for (const [id, rows] of checked.words) {
      // Saved for the meaning that was sent; a meaning that grew meanwhile leaves the word out of date.
      signal.throwIfAborted();
      try { await store.replacePronunciations(id, rows, fetchedAt, meanings.get(id), removals, sweep?.signal); }
      catch (error) { reasons.set(id, errorText(error)); }
    }
    if (sweep) signal.throwIfAborted();
    const results = ids.map((itemId): PronunciationResult => {
      if (!present.has(itemId)) return goneResult(itemId);
      const reason = reasons.get(itemId);
      if (reason !== undefined) return { itemId, ok: false, reason };
      const item = store.item(itemId)!;
      return { itemId, ok: true, pronunciations: shown(store.pronunciations(itemId)), fetchedAt, stale: item.pronunciations_stale === 1 };
    });
    const saved = results.filter(r => r.ok).length;
    if (saved) changed();
    return { output: { error: null, results, saved, failed: ids.length - saved }, ...(sweep ? { rejected: new Set(checked.failed.map(f => f.id)) } : {}) };
  } catch (error) { return fail("call_failed", errorText(error)); }
}

/** "Process now" asks the host to extract every chat of a listed language, each until nothing is left, then runs the
 * due assessments. It says when extraction is switched off or a chat is busy. */
async function processNow({ ctx, kindOf }: Repository, pipeline: Pipeline) {
  let notice: string | null = null;
  await pipeline.run(async () => {
    for (const chat of ctx.learning.listSessions()) {
      if (!kindOf(chat.kind)) continue;
      for (let round = 0; round < PROCESS_ROUNDS; round++) {
        const result = await ctx.records.extractNow(chat.id).catch(() => null);
        if (result?.status === "refused" && result.reason === "extraction-off") { notice = EXTRACTION_OFF; return; }
        if (result?.status === "busy") notice ??= CHAT_BUSY;
        if (result?.status !== "done") break;
      }
    }
    await pipeline.assessNow();
  });
  return { ...pipeline.status, notice };
}

/** The settings handlers. A saved or reset setting syncs the language kinds. */
function registerSettingsHandlers(repo: Repository, syncKinds: () => void): (() => void)[] {
  const { ctx, store, changed } = repo;
  const cancelUnpermitted = (next: Settings) => {
    const batch = repo.sweeping;
    if (batch && (next.autoPronunciations !== true || !next.languages.includes(batch.language))) {
      batch.cancel.abort(new DOMException("Automatic pronunciation generation stopped. Try again.", "AbortError"));
    }
  };
  return [
    ctx.handle("get-settings", () => ({ settings: store.settings(), defaults: DEFAULT_SETTINGS })),
    ctx.handle("save-repository-settings", async input => {
      const next = await store.updateSettings(current => applyChange(current, input), cancelUnpermitted);
      syncKinds();
      changed();
      return { settings: next, defaults: DEFAULT_SETTINGS };
    }),
    ctx.handle("reset-settings", async () => {
      // The languages list is not a weight: resetting keeps it, so no language's sessions close. The regions are kept
      // with it.
      await store.updateSettings(({ languages, regions }) => ({ ...cloneSettings(DEFAULT_SETTINGS), languages, ...(regions ? { regions } : {}) }), cancelUnpermitted);
      syncKinds();
      changed();
      return { settings: store.settings(), defaults: DEFAULT_SETTINGS };
    }),
  ];
}

/** Where each running turn of a language chat started: the chat's last message id then (null for an empty chat). A
 * turn's messages are the ones saved after it. */
function turnTracker(ctx: PluginBackendContext) {
  const starts = new Map<string, string | null>();
  return {
    started: (chatId: string) => { starts.set(chatId, ctx.learning.getSession(chatId)?.messages.at(-1)?.id ?? null); },
    /** The messages saved by the turn that just settled, or null when its start is unknown or gone (edited history: the
     * quiet timer covers it). */
    messages: (chatId: string): LhMessage[] | null => {
      if (!starts.has(chatId)) return null;
      const messages = ctx.learning.getSession(chatId)?.messages ?? [];
      const start = starts.get(chatId);
      const index = start === null ? -1 : messages.findIndex(m => m.id === start);
      if (start !== null && index < 0) return null;
      return messages.slice(index + 1);
    },
    settled: (chatId: string) => { starts.delete(chatId); },
  };
}

/** What follows each turn of a language chat. A practice turn saves the words its questions brought, and one that
 * concluded a problem is extracted right away. A lesson turn saves its "new" words, and once the summary card's turn has
 * ended the rest of the lesson is extracted right away. Every settled turn restarts the chat's quiet wait. */
function watchTurns(repo: Repository, { quiet, extractNow, dismissed }: Extraction, report: (error: unknown) => void): () => void {
  const { ctx, languageChat } = repo;
  const turns = turnTracker(ctx);
  return ctx.events.on(event => {
    if (event.type === "turn-started") {
      quiet.started(event.chatId);
      if (languageChat(event.chatId)) turns.started(event.chatId);
    } else if (event.type === "turn-settled") {
      const { chatId } = event;
      const kind = languageChat(chatId);
      const turn = turns.messages(chatId);
      const saved = kind ? saveQuestionWords(repo, kind, chatId, turn).catch(report) : Promise.resolve();
      // The questions' words are saved before the chat is read.
      if ((kind?.shape === "practice" && concluded(turn)) || (kind?.shape === "lesson" && showedSummary(turn))) void saved.then(() => extractNow(chatId));
      turns.settled(chatId);
      if (kind) quiet.settled(event.chatId);
    } else if (event.type === "record-changed") {
      // The learner dismissing a practice question ends it with no turn, so it is extracted as a conclusion is.
      const last = ctx.learning.getSession(event.chatId)?.messages.at(-1);
      if (languageChat(event.chatId)?.shape !== "practice" || !last || !practiceClose(last)) return;
      dismissed(event.chatId);
    }
  });
}

/** Saves what a turn's questions bring: the new words with their meanings, and which saved words each question used.
 * A practice question brings every declared word a saved item doesn't match by key, known spelling or mark variant; a
 * lesson question brings only the entries marked "new" (the background check creates its other words). A word marked
 * "new" is saved beside the saved word with its letters, and this is the only place a "new" word is created. A pose the
 * host refused brings nothing. */
async function saveQuestionWords({ store, changed, madeBefore }: Repository, kind: LanguageKind, chatId: string, turn: readonly LhMessage[] | null): Promise<void> {
  if (madeBefore(chatId)) return;
  const questions = kind.shape === "practice" ? practiceQuestions(turn ?? []) : lessonQuestions(turn ?? []);
  const words = questions.flatMap(q => q.brought.map(word => ({ ...word, messageId: q.messageId, question: q.question })));
  if (!questions.length) return;
  // One write, so no word is left without the question that used it.
  const added = await store.saveQuestions(kind.language, words, chatId,
    () => questions.flatMap(q => [...declaredIds(store, kind.language, q.declared).ids].map(itemId => ({ itemId, messageId: q.messageId, question: q.question }))));
  if (added.length) changed();
}

interface PosedQuestion extends AskedQuestion { declared: unknown[]; brought: { form: string; meaning: string; new?: boolean }[] }

function practiceQuestions(turn: readonly LhMessage[]): PosedQuestion[] {
  return turn.flatMap(m => {
    if (m.role !== "toolResult" || m.isError) return [];
    const snapshot = problemSnapshot(m);
    const type = practiceType(snapshot?.typeId);
    if (!type) return [];
    const payload = snapshot?.input?.payload;
    const declared = type.declared(payload);
    return [{ messageId: m.id, question: m.toolCallId, declared: Array.isArray(declared) ? declared : [],
      brought: [...broughtWords(declared), ...(type.typeId === HINGE_TYPE_ID ? broughtTokens(payload) : [])] }];
  });
}

function lessonQuestions(turn: readonly LhMessage[]): PosedQuestion[] {
  return renderAll(turn).flatMap(m => m.declared.map(d => ({ messageId: m.id, question: d.callId, declared: Array.isArray(d.entries) ? d.entries : [],
    brought: broughtWords(d.entries).filter(w => w.new) })));
}

/** Whether a practice problem was concluded in these messages. */
function concluded(turn: readonly LhMessage[] | null): boolean {
  return !!turn && renderAll(turn).some(m => m.verdict);
}

/** Whether these messages showed the lesson summary card. */
function showedSummary(turn: readonly LhMessage[] | null): boolean {
  return !!turn?.some(m => m.role === "toolResult" && m.toolName === SUMMARY_TOOL && !m.isError);
}

/** Startup: chats already quiet are extracted now, through the quiet run's retry; the rest wait. Run after activation,
 * once the kinds are live. */
function scheduleStartup({ ctx, kindOf, live }: Repository, { quiet, runQuiet }: Extraction): () => void {
  const startup = setTimeout(() => {
    if (!live()) return;
    const chats = ctx.learning.listSessions().filter(chat => kindOf(chat.kind)).map(chat => ({ chatId: chat.id, updatedAt: chat.updatedAt }));
    const quietNow = quiet.startup(chats, Date.now());
    void (async () => { for (const chatId of quietNow) { if (!live()) return; await runQuiet(chatId); } })();
  }, 0);
  startup.unref?.();
  return () => clearTimeout(startup);
}
