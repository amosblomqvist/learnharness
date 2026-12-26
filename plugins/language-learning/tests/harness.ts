import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { Store } from "../src/repository/store/store.ts";
import type { SpeechCache } from "../src/speech/engine/cache.ts";
import { createElevenLabsProvider } from "../src/speech/engine/elevenlabs.ts";
import type { TtsProvider } from "../src/speech/engine/provider.ts";
import { storageIn } from "./repository/helpers.ts";

export const ID = "language-learning";
/** A well-formed ElevenLabs key for the fake provider. */
export const KEY = "sk_" + "a".repeat(40);

export function memoryCache(): SpeechCache {
  const map = new Map<string, { audio: Uint8Array; mimeType: string }>();
  return { get: async k => map.get(k) ?? null, put: async (k, audio, mimeType) => { map.set(k, { audio, mimeType }); } };
}

/** A fake host context that refuses duplicates like the real host and counts what is still registered. */
export async function harness(t: TestContext, dataDirectory?: string, options: { languages?: string[]; sessions?: Record<string, string | { kind: string; messages: unknown[] }>;
  /** Arranges saved data before the plugin reads it. */
  seed?: (store: Store) => Promise<unknown> } = {}) {
  const directory = dataDirectory ?? fs.mkdtempSync(path.join(os.tmpdir(), "lh-language-learning-backend-"));
  if (!dataDirectory) t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  if (options.languages || options.seed) {
    const store = await Store.open(storageIn(directory));
    if (options.languages) await store.saveSettings({ ...store.settings(), languages: options.languages });
    await options.seed?.(store);
  }
  const live = new Map<string, Set<unknown>>();
  const counts = new Map<string, number>();
  const add = (kind: string, key: unknown) => {
    const set = live.get(kind) ?? new Set();
    live.set(kind, set);
    if (typeof key === "string" && set.has(key)) throw new Error(`Duplicate ${kind}: ${key}`);
    set.add(key);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    return () => { set.delete(key); };
  };
  const handlers = new Map<string, (input: unknown) => unknown>();
  const questionTypes = new Map<string, Filtered & { probe?: { toolName: string }; teach?: { toolName: string }; validateQuestion?: unknown }>();
  const problemTypes = new Map<string, Filtered & { tool: { toolName: string }; validateProblem?: unknown }>();
  const sessionKinds = new Map<string, Kind>();
  const provider: TtsProvider = {
    ...createElevenLabsProvider({ fetch: async () => { throw new Error("no network in tests"); } }),
    listModels: async () => [{ id: "eleven_flash_v2_5", label: "Flash v2.5", maxTextLength: 50, languages: ["es"] }, { id: "eleven_v3", label: "Eleven v3", maxTextLength: 3000, languages: ["es"] }],
    listVoices: async () => [{ voiceId: "voice-a", name: "A" }, { voiceId: "voice-b", name: "B" }, { voiceId: "voice-c", name: "C" }],
  };
  const controller = new AbortController();
  const ctx = {
    manifest: { id: ID },
    dataDirectory: directory,
    storage: storageIn(directory, controller.signal),
    signal: controller.signal,
    cleanup() {},
    learning: { getSession: (id: string) => {
      const session = options.sessions?.[id];
      if (!session) return null;
      return typeof session === "string" ? { id, kind: session, messages: [] } : { id, ...session };
    }, listSessions: () => [] },
    inference: { catalog: async () => ({}), complete: async () => { throw new Error("no model calls in this test"); } },
    workers: { register: (definition: { id: string }) => add("worker", definition.id), start() { throw new Error("no workers in this test"); }, wait: async () => { throw new Error("no workers"); } },
    records: { extractNow: async () => ({ status: "nothing" }) },
    handle(name: string, handler: (input: unknown) => unknown) {
      const off = add("handler", name);
      handlers.set(name, handler);
      return () => { off(); handlers.delete(name); };
    },
    registerQuestionType(definition: { id: string } & Filtered) {
      const off = add("question", definition.id);
      questionTypes.set(definition.id, definition);
      return () => { off(); if (questionTypes.get(definition.id) === definition) questionTypes.delete(definition.id); };
    },
    registerProblemType(definition: { id: string; tool: { toolName: string } } & Filtered) {
      const off = add("problem", definition.id);
      problemTypes.set(definition.id, definition);
      return () => { off(); if (problemTypes.get(definition.id) === definition) problemTypes.delete(definition.id); };
    },
    registerConcludeType(definition: { id: string }) { return add("conclude", definition.id); },
    registerInstructions: (value: object) => add("instructions", value),
    registerTools: (value: object) => add("tools", value),
    registerSessionKind(definition: Kind) {
      const off = add("session kind", definition.id);
      sessionKinds.set(`${ID}:${definition.id}`, definition);
      return () => { off(); sessionKinds.delete(`${ID}:${definition.id}`); };
    },
    registerRecordKind: (definition: { id: string }) => add("record kind", definition.id),
    events: { emit() {}, on: (listener: unknown) => add("listener", listener) },
  } as unknown as PluginBackendContext;
  const cleanup = await activate(ctx, { providers: [provider], cache: memoryCache() });
  t.after(() => { cleanup(); controller.abort(); });
  const call = async <T>(name: string, input?: unknown) => {
    const handler = handlers.get(name);
    if (!handler) throw new Error(`No handler ${name}`);
    return await handler(input) as T;
  };
  const names = (kind: string) => [...(live.get(kind) ?? [])].filter(key => typeof key === "string").sort();
  const size = (kind: string) => live.get(kind)?.size ?? 0;
  /** What the host offers one turn: the question or problem tools and instruction texts whose filters match. A
   * "selected" question or problem type is offered only by a session kind that lists it. */
  const turn = (sessionKindId: string, agent: "prober" | "teacher" | "practice") => {
    const applies = (value: Filtered) => !value.sessionKinds || value.sessionKinds.includes(sessionKindId);
    return {
      questionTools: agent === "practice" ? [] : [...questionTypes].filter(([id, type]) => type.availability === "selected" ? !!sessionKinds.get(sessionKindId)?.quizTypes?.includes(id) : applies(type)).map(([, type]) => type).map(type => (agent === "prober" ? type.probe : type.teach)?.toolName).filter(Boolean).sort(),
      problemTools: agent === "practice" ? [...problemTypes].filter(([id]) => sessionKinds.get(sessionKindId)?.practiceLifecycle?.problems.some(pair => pair.problemTypeId === id)).map(([, type]) => type.tool.toolName).sort() : [],
      notes: [...(live.get("instructions") ?? [])].map(value => value as Filtered & { agents: string[]; text: string }).filter(value => value.agents.includes(agent) && applies(value)).map(value => value.text),
    };
  };
  return { cleanup, call, names, size, live, counts, turn, questionTypes, problemTypes, directory };
}
type Filtered = { sessionKinds?: string[]; availability?: "selected" };
type Kind = { id: string; quizTypes?: readonly string[]; practiceLifecycle?: { problems: readonly { problemTypeId: string }[] } };

/** Text-to-speech set up: a key, the model list and the main voice, so speech counts as ready. */
export async function speechReady(h: Awaited<ReturnType<typeof harness>>): Promise<void> {
  await h.call("save-key", { apiKey: KEY });
  await h.call("list-models");
  await h.call("save-speech-settings", { voiceId: "voice-1" });
}
