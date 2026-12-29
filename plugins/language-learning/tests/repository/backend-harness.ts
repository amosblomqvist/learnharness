import path from "node:path";
import { type TestContext } from "node:test";
import type { ChatRecord, PluginBackendContext, PluginInference, PluginStorage, PluginTaskOutcome } from "learnharness-plugin-api";
import { activate } from "../../src/repository/backend.ts";
import { Store } from "../../src/repository/store/store.ts";
import { storageIn, tempDir } from "./helpers.ts";

type Listener = (event: { type: string; chatId: string }) => void;
export const user = (id: string, text: string) => ({ id, role: "user", content: text, timestamp: 1_763_200_000_000 });
export const teacher = (id: string, text: string) => ({ id, role: "assistant", content: [{ type: "text", text }], stopReason: "stop", timestamp: 1_763_200_000_000 });
export const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };

/** A hand-built backend context with fake workers that record extract calls. */
export async function harness(t: TestContext, chats: { id: string; updatedAt: string; messages: unknown[]; kind?: string; createdAt?: string }[], opts: { languages?: string[]; extractNow?: (chatId: string) => unknown;
  catalog?: () => Promise<unknown>; complete?: (request: any) => Promise<unknown>; seed?: (store: Store) => void | Promise<void>; worker?: (definitionId: string) => PluginTaskOutcome["status"];
  inference?(info: { signal: AbortSignal; dataDirectory: string }): Pick<PluginInference, "catalog" | "complete">;
  storage?(original: PluginStorage): PluginStorage;
} = {}) {
  const temp = tempDir();
  t.after(temp.dispose);
  const pre = await Store.open(storageIn(temp.dir));
  if (opts.languages) await pre.saveSettings({ ...pre.settings(), languages: opts.languages });
  await opts.seed?.(pre);
  const records = new Map(chats.map(c => [c.id, { id: c.id, title: c.id, createdAt: c.createdAt ?? "2100-01-01T00:00:00Z", updatedAt: c.updatedAt, messages: c.messages, kind: c.kind } as unknown as ChatRecord]));
  const listeners: Listener[] = [];
  const starts: { definitionId: string; input: any }[] = [];
  const tools = new Map<string, PluginToolFactory>();
  const toolRegistrations = new Set<{ agents: string[]; sessionKinds?: string[]; create: PluginToolFactory }>();
  const instructions = new Set<{ agents: string[]; sessionKinds?: string[]; text: string }>();
  const handlers = new Map<string, (input: unknown) => unknown>();
  const sessionKinds = new Map<string, any>();
  const recordKinds = new Map<string, any>();
  const questionTypes = new Map<string, any>();
  const problemTypes = new Map<string, any>();
  const concludeTypes = new Map<string, unknown>();
  const extractNow: string[] = [];
  const outcomes = new Map<string, PluginTaskOutcome>();
  const controller = new AbortController();
  const announced: string[] = [];
  const storage = storageIn(temp.dir, controller.signal);
  const ctx = {
    manifest: { id: "language-learning" },
    dataDirectory: temp.dir,
    storage: opts.storage?.(storage) ?? storage,
    signal: controller.signal,
    cleanup() {},
    learning: { getSession: (id: string) => records.get(id) ?? null, listSessions: () => [...records.values()] },
    inference: opts.inference?.({ signal: controller.signal, dataDirectory: temp.dir }) ?? {
      catalog: opts.catalog ?? (async () => ({ rolePins: { extractor: { model: { provider: "fake", id: "m" } }, auditor: { model: { provider: "fake", id: "m" } } } })),
      complete: opts.complete ?? (async () => { throw new Error("no model calls in this test"); }),
    },
    workers: {
      register: () => () => {},
      start(definitionId: string, options: { input: unknown }) {
        const id = `task${starts.length}`;
        starts.push({ definitionId, input: options.input });
        // A worker that fails stands for a rejected answer (max_turns), which counts toward the three failures.
        outcomes.set(id, (opts.worker?.(definitionId) ?? "succeeded") === "succeeded" ? { id, status: "succeeded", result: { items: [] } } as PluginTaskOutcome
          : { id, status: "failed", error: { code: "max_turns", message: "rejected" } } as PluginTaskOutcome);
        return { id };
      },
      wait: async (id: string) => outcomes.get(id)!,
    },
    registerInstructions(c: { agents: string[]; sessionKinds?: string[]; text: string }) { instructions.add(c); return () => { instructions.delete(c); }; },
    registerTools(c: { agents: string[]; sessionKinds?: string[]; create: PluginToolFactory }) {
      for (const a of c.agents) tools.set(a, c.create);
      toolRegistrations.add(c);
      return () => { toolRegistrations.delete(c); };
    },
    handle(name: string, handler: (input: unknown) => unknown) { handlers.set(name, handler); return () => {}; },
    registerSessionKind(definition: { id: string }) {
      if (sessionKinds.has(definition.id)) throw new Error(`Duplicate plugin session kind: ${definition.id}`);
      sessionKinds.set(definition.id, definition);
      return () => { if (sessionKinds.get(definition.id) === definition) sessionKinds.delete(definition.id); };
    },
    registerQuestionType(definition: { id: string }) {
      if (questionTypes.has(definition.id)) throw new Error(`Duplicate question type: ${definition.id}`);
      questionTypes.set(definition.id, definition);
      return () => { if (questionTypes.get(definition.id) === definition) questionTypes.delete(definition.id); };
    },
    registerConcludeType(definition: { id: string }) {
      if (concludeTypes.has(definition.id)) throw new Error(`Duplicate conclude type: ${definition.id}`);
      concludeTypes.set(definition.id, definition);
      return () => { if (concludeTypes.get(definition.id) === definition) concludeTypes.delete(definition.id); };
    },
    registerProblemType(definition: { id: string }) {
      if (problemTypes.has(definition.id)) throw new Error(`Duplicate problem type: ${definition.id}`);
      problemTypes.set(definition.id, definition);
      return () => { if (problemTypes.get(definition.id) === definition) problemTypes.delete(definition.id); };
    },
    registerRecordKind(definition: { id: string }) { recordKinds.set(definition.id, definition); return () => { recordKinds.delete(definition.id); }; },
    records: { async extractNow(chatId: string) { extractNow.push(chatId); return opts.extractNow?.(chatId) ?? { status: "nothing" }; } },
    events: { emit(topic: string) { announced.push(topic); }, on(listener: Listener) { listeners.push(listener); return () => {}; } },
  } as unknown as PluginBackendContext;
  let running!: Store;
  const purged: string[] = [];
  const start = () => activate(ctx, { opened: store => { running = store; }, purged: chatId => { purged.push(chatId); } });
  let dispose = await start();
  t.after(() => { dispose(); controller.abort(); });
  return {
    records, starts, purged, announced, tools, instructions, handlers, sessionKinds, recordKinds, questionTypes, problemTypes, extractNow,
    /** What the host would give one turn: the matching notes and tool names (the host applies sessionKinds). */
    turn(sessionKindId: string, agent: string) {
      const applies = (c: { agents: string[]; sessionKinds?: string[] }) => c.agents.includes(agent) && (!c.sessionKinds || c.sessionKinds.includes(sessionKindId));
      return {
        notes: [...instructions].filter(applies).map(c => c.text),
        tools: [...toolRegistrations].filter(applies).flatMap(c => c.create({ chatId: "c1", agent, sessionKindId } as never).map(tool => tool.name)),
      };
    },
    /** The running plugin's repository, for arranging and reading data. */
    db: () => running,
    signal: controller.signal,
    disable: () => { controller.abort(); dispose(); },
    emit: (type: string, chatId: string) => { for (const l of listeners) l({ type, chatId }); },
    /** The app restarts the plugin: its backend's memory starts empty, its files stay. */
    async restart() { dispose(); dispose = await start(); },
  };
}
type PluginToolFactory = (c: { chatId: string; agent: string; sessionKindId?: string }) => { name: string }[];

export const closedChat = [user("u1", "Es casa"), teacher("a1", "¡Bien!")];

export const LESSON = "language-learning:es-lesson", PRACTICE = "language-learning:es-practice";

/** A Spanish hinge reading on three saved words, each word with its meaning. */
export const spanishHinge = (ids: [number, number, number]) => {
  const words = (line: string) => line.split(" ").map(w => (/\p{L}/u.test(w) ? { w, pronunciation: w, meaning: `meaning of ${w}` } : { w }));
  return {
    target: ids.map(id => ({ id })), language: "es",
    text: [words("Ana pidió un café ."), words("Su vecino la ayudó ."), words("La mesa es grande .")],
    questions: [
      { sentence: 1, question: "What did Ana order?", options: [{ label: "A coffee" }, { label: "A tea", stands_for: "té" }], correctAnswer: "A coffee" },
      { sentence: 2, question: "Who helped her?", options: [{ label: "Her neighbour" }, { label: "Her cousin" }], correctAnswer: "Her neighbour" },
      { sentence: 3, question: "What is big?", options: [{ label: "The table" }, { label: "The chair" }], correctAnswer: "The table" },
    ],
  };
};

export const ev = (message_id: string, extra: object = {}) => ({ modality: "wrote", task: "cued_recall", help: "none", outcome: "right", claim: null, used_form: "x", quote: "x", fix: null,
  chat_id: "c1", message_id, occurred_at: "2026-11-18T10:00:00.000Z", question_form: "write_cued", ...extra });
