import { createHash, randomUUID } from "node:crypto";
import { constants, renameSync } from "node:fs";
import { lstat, open, rm } from "node:fs/promises";
import path from "node:path";
import type { PluginBackendContext } from "learnharness-plugin-api";
import type { NoteSnapshot, SaveResult } from "./storage.ts";

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const revisionOf = (content: Uint8Array) => createHash("sha256").update(content).digest("hex");

function args(input: unknown, keys: readonly string[]): Record<string, unknown> & { sessionId: string } {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
    Object.keys(input).length !== keys.length || keys.some(key => !Object.hasOwn(input, key)) ||
    !("sessionId" in input) || typeof input.sessionId !== "string" ||
    !/^[A-Za-z0-9_-]{1,250}$/.test(input.sessionId) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(input.sessionId)) {
    throw new Error("Expected a valid saved session ID.");
  }
  return input as Record<string, unknown> & { sessionId: string };
}

async function readFile(file: string): Promise<NoteSnapshot> {
  const unsafe = () => new Error("The note is not a regular file.");
  try {
    if (!(await lstat(file)).isFile()) throw unsafe();
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!(await handle.stat()).isFile()) throw unsafe();
      const bytes = await handle.readFile();
      // Refuse broken UTF-8 rather than letting an edit replace unreadable bytes.
      return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes), revision: revisionOf(bytes) };
    } finally { await handle.close(); }
  } catch (error) {
    if (!missing(error)) throw error;
    return { text: "", revision: null };
  }
}

type Context = Pick<PluginBackendContext, "dataDirectory" | "signal" | "handle"> & {
  learning: Pick<PluginBackendContext["learning"], "getSession">;
};

export function activate(ctx: Context): () => Promise<void> {
  let disposed = false;
  const pending = new Map<string, Promise<unknown>>();
  function requireActive() {
    if (disposed || ctx.signal.aborted) throw new Error("Session Notes is disabled.");
  }
  function requireSession(id: string) {
    requireActive();
    const saved = ctx.learning.getSession(id);
    if (!saved || saved.id !== id || (saved.kind !== undefined && saved.kind !== "teach" && saved.kind !== "practice")) {
      throw new Error("Notes are only available for saved teaching and practice sessions.");
    }
  }
  function ordered<T>(sessionId: string, operation: (file: string) => Promise<T>): Promise<T> {
    requireActive();
    const key = sessionId.toLowerCase(); // Serialize aliases even on case-insensitive file systems.
    const job = (pending.get(key) ?? Promise.resolve()).catch(() => {}).then(() => {
      requireSession(sessionId);
      return operation(path.join(ctx.dataDirectory, `${sessionId}.md`));
    });
    pending.set(key, job);
    const forget = () => { if (pending.get(key) === job) pending.delete(key); };
    void job.then(forget, forget);
    return job;
  }
  const read = ctx.handle("read-note", input => {
    const { sessionId } = args(input, ["sessionId"]);
    return ordered(sessionId, readFile);
  });
  const save = ctx.handle("save-note", input => {
    const { sessionId, text, expected } = args(input, ["sessionId", "text", "expected"]);
    if (typeof text !== "string" || /[\uD800-\uDFFF]/u.test(text) ||
      (expected !== null && (typeof expected !== "string" || !/^[a-f0-9]{64}$/.test(expected)))) {
      throw new Error("Expected note text and a valid note revision.");
    }
    return ordered(sessionId, async (file): Promise<SaveResult> => {
      const content = Buffer.from(text, "utf8");
      const revision = revisionOf(content);
      const prior = await readFile(file);
      // An identical retry (such as a lost reply) needs no second write.
      if (prior.revision === revision) return { status: "saved", revision };
      if (prior.revision !== expected) return { status: "conflict" };
      if (prior.revision === null && text === "") return { status: "saved", revision: null };
      requireActive();
      const temporary = path.join(ctx.dataDirectory, `.note-${randomUUID()}.tmp`);
      const stage = await open(temporary, "wx", 0o600);
      try {
        try { await stage.writeFile(content); } finally { await stage.close(); }
        if ((await readFile(file)).revision !== expected) return { status: "conflict" };
        // The host removes a session and its note synchronously. The final
        // liveness check and publish cannot yield and recreate a deleted note.
        requireSession(sessionId);
        renameSync(temporary, file);
        return { status: "saved", revision };
      } finally { await rm(temporary, { force: true }); }
    });
  });
  return async () => {
    if (disposed) return;
    disposed = true;
    read(); save();
    await Promise.allSettled(pending.values());
  };
}
