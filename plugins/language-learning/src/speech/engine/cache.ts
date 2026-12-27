import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import path from "node:path";
import { MAX_DIALOGUE_LINES, SPEECH_CACHE_MAX_BYTES } from "./limits.ts";
import { kindAt } from "./paths.ts";
import type { LineTimings, SpeechAudio } from "./provider.ts";

/** Dialogue clips also carry where each line starts and ends. */
export type CachedAudio = SpeechAudio & { segments?: LineTimings };

export interface SpeechCache {
  get(key: string): Promise<CachedAudio | null>;
  put(key: string, audio: Uint8Array, mimeType: string, segments?: LineTimings): Promise<void>;
}

type Entry = { version: 1; mimeType: string; size: number; checksum: string; created: number; accessed: number; segments?: LineTimings };

/** Saved line timings must be what readLineTimings produces: ordered and finite, with null for a
 * line that has no timing. */
function validSegments(value: unknown): value is LineTimings {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_DIALOGUE_LINES) return false;
  let previous = 0;
  for (const item of value) {
    if (item === null) continue;
    if (typeof item !== "object") return false;
    const { start, end } = item as Record<string, unknown>;
    if (typeof start !== "number" || typeof end !== "number" || !Number.isFinite(start) || !Number.isFinite(end) || start < previous || end <= start) return false;
    previous = start;
  }
  return true;
}
const validKey = (key: string) => /^[a-f0-9]{64}$/.test(key);
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Single-server file cache with LRU eviction. A promise chain serializes commit, touch and eviction. */
export function createSpeechCache({ directory, maxBytes = SPEECH_CACHE_MAX_BYTES, now = Date.now }: {
  directory: string; maxBytes?: number; now?: () => number;
}): SpeechCache {
  if (!Number.isFinite(maxBytes) || maxBytes < 1) throw new Error("Invalid speech cache budget");
  let tail: Promise<unknown> = Promise.resolve();
  let initialized = false;
  let lastClock = 0;
  const entries = new Map<string, Entry>();
  const file = (key: string, extension: string) => path.join(directory, `${key}.${extension}`);
  const tick = () => lastClock = Math.max(now(), lastClock + 1);
  async function remove(key: string) {
    await Promise.all([fs.rm(file(key, "mp3"), { force: true }), fs.rm(file(key, "json"), { force: true })]);
    entries.delete(key);
  }
  /** `flush` syncs the new file before the rename, so a crash can't leave a renamed but empty file.
   * Access-time touches skip it: a lost touch only makes eviction slightly less exact. */
  async function atomic(target: string, data: string | Uint8Array, flush: boolean) {
    const temp = `${target}.${randomUUID()}.tmp`;
    try {
      const handle = await fs.open(temp, "wx", 0o600);
      try { await handle.writeFile(data); if (flush) await handle.sync(); }
      finally { await handle.close(); }
      await fs.rename(temp, target);
    } finally { await fs.rm(temp, { force: true }); }
  }
  /** The cache's folder and the `cache` folder holding it are the plugin's own, never links. */
  function checkFolders() {
    for (const folder of [path.dirname(directory), directory]) {
      const kind = kindAt(folder);
      if (kind && kind !== "folder") throw new Error("The speech cache folder is not a folder.");
    }
  }
  async function load(key: string): Promise<{ entry: Entry; audio: Uint8Array } | null> {
    try {
      // Anything but a plain file here is not an entry: it is removed, never followed.
      if (kindAt(file(key, "json")) !== "file" || kindAt(file(key, "mp3")) !== "file") return null;
      const entry = JSON.parse(await fs.readFile(file(key, "json"), "utf8")) as Entry;
      if (!entry || typeof entry !== "object" || entry.version !== 1 || entry.mimeType !== "audio/mpeg" || !Number.isSafeInteger(entry.size) || entry.size <= 0 || entry.size > maxBytes || !Number.isFinite(entry.created) || !Number.isFinite(entry.accessed)) return null;
      if (entry.segments !== undefined && !validSegments(entry.segments)) return null;
      const stat = await fs.stat(file(key, "mp3"));
      if (stat.size !== entry.size) return null;
      const audio = await fs.readFile(file(key, "mp3"));
      if (digest(audio) !== entry.checksum) return null;
      return { entry, audio: new Uint8Array(audio) };
    } catch (error) {
      if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  const cost = (entry: Entry) => entry.size + Buffer.byteLength(JSON.stringify(entry));
  async function evict() {
    let size = [...entries.values()].reduce((sum, entry) => sum + cost(entry), 0);
    for (const [key, entry] of [...entries].sort((a, b) => a[1].accessed - b[1].accessed)) {
      if (size <= maxBytes) break;
      await remove(key); size -= cost(entry);
    }
  }
  async function initialize() {
    if (initialized) return;
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    entries.clear();
    const names = await fs.readdir(directory);
    for (const name of names) {
      if (/^[a-f0-9]{64}\.(mp3|json)\.[a-f0-9-]+\.tmp$/.test(name)) await fs.rm(path.join(directory, name), { force: true });
    }
    const keys = new Set(names.filter(name => /^[a-f0-9]{64}\.(mp3|json)$/.test(name)).map(name => name.split(".")[0]!));
    for (const key of keys) {
      // An entry that can't be read now (locked, no permission) is skipped and left on disk.
      // Failing here would leave the cache uninitialized, so every later get and put would fail.
      // Limits: eviction doesn't count skipped entries until they can be read again. While one
      // stays unreadable, requesting it shows the service's cache warning and regenerates it.
      try {
        const loaded = await load(key);
        if (!loaded) await remove(key);
        else { entries.set(key, loaded.entry); lastClock = Math.max(lastClock, loaded.entry.accessed); }
      } catch {}
    }
    await evict(); initialized = true;
  }
  function serial<T>(key: string, action: () => Promise<T>): Promise<T> {
    if (!validKey(key)) return Promise.reject(new Error("Invalid speech cache key"));
    const result = tail.then(async () => { checkFolders(); await initialize(); return action(); });
    tail = result.catch(() => {});
    return result;
  }
  return {
    get(key) { return serial(key, async (): Promise<CachedAudio | null> => {
      const loaded = await load(key);
      if (!loaded) { await remove(key); return null; }
      loaded.entry.accessed = tick();
      await atomic(file(key, "json"), JSON.stringify(loaded.entry), false);
      entries.set(key, loaded.entry);
      await evict();
      return { audio: loaded.audio, mimeType: loaded.entry.mimeType, ...(loaded.entry.segments ? { segments: loaded.entry.segments } : {}) };
    }); },
    put(key, audio, mimeType, segments) { return serial(key, async () => {
      if (!audio.byteLength || mimeType !== "audio/mpeg") throw new Error("Invalid speech cache audio");
      if (segments !== undefined && !validSegments(segments)) throw new Error("Invalid speech cache line timings");
      const stamp = tick();
      const entry: Entry = { version: 1, mimeType, size: audio.byteLength, checksum: digest(audio), created: stamp, accessed: stamp, ...(segments ? { segments } : {}) };
      if (cost(entry) > maxBytes) throw new Error("Audio exceeds speech cache budget");
      await atomic(file(key, "mp3"), audio, true);
      await atomic(file(key, "json"), JSON.stringify(entry), true);
      entries.set(key, entry); await evict();
    }); },
  };
}
