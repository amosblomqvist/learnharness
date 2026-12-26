/** The saved playback of questions and problems with audio, one file each: `playback/<questionId>.json` in the
 * plugin's data folder. A file belongs to the session that first saved it. A save only adds to what was heard, a file
 * that can't be read is left as it is, and a deleted session's files are not written again. */
import fs from "node:fs";
import path from "node:path";
import { PLAYBACK_RATES, type PlaybackRate } from "./engine/limits.ts";
import type { LineReplayRecord, SavedPlayback } from "./playback-state.ts";
import { writeJson } from "./settings-store.ts";

const VERSION = 1;
const SLOW: PlaybackRate = 0.75;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_LINES = 64;

const isRate = (value: unknown): value is PlaybackRate => (PLAYBACK_RATES as readonly unknown[]).includes(value);
const readRates = (value: unknown): PlaybackRate[] | undefined =>
  Array.isArray(value) && value.every(isRate) && new Set(value).size === value.length ? [...value] : undefined;
const count = (value: unknown, max: number): value is number => Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= max;

function readSaved(value: unknown): SavedPlayback {
  const { speed, rates, lineReplays } = (value ?? {}) as { speed?: unknown; rates?: unknown; lineReplays?: unknown };
  const lines: LineReplayRecord[] = [];
  for (const item of Array.isArray(lineReplays) && lineReplays.length <= MAX_LINES ? lineReplays : []) {
    const { line, count: times, rates: used } = (item ?? {}) as { line?: unknown; count?: unknown; rates?: unknown };
    const heard = readRates(used);
    if (count(line, MAX_LINES) && count(times, Number.MAX_SAFE_INTEGER) && heard) lines.push({ line, count: times, rates: heard });
  }
  const whole = readRates(rates);
  if (!isRate(speed) || !whole || !Array.isArray(lineReplays) || lines.length !== lineReplays.length) throw new Error("Unrecognised saved playback.");
  return { speed, rates: whole, lineReplays: lines };
}

function identifier(value: unknown): string {
  if (typeof value !== "string" || !ID.test(value)) throw new Error("Expected an ID.");
  return value;
}

/** Sessions purged while the plugin has been running: a save still on its way must not bring their files back. */
const purgedSessions = new Set<string>();

/** What two saves of one question add up to: the newer one's speed, and every speed and line replay either of them heard. */
function joined(before: SavedPlayback, next: SavedPlayback): SavedPlayback {
  const union = (a: readonly PlaybackRate[], b: readonly PlaybackRate[]) => [...new Set([...a, ...b])];
  const lines = new Map(before.lineReplays.map(replay => [replay.line, replay]));
  for (const replay of next.lineReplays) {
    const kept = lines.get(replay.line);
    lines.set(replay.line, kept ? { line: replay.line, count: Math.max(kept.count, replay.count), rates: union(kept.rates, replay.rates) } : replay);
  }
  return { speed: next.speed, rates: union(before.rates, next.rates), lineReplays: [...lines.values()] };
}

/** `exists` says whether a session is still saved. */
export function createPlaybackFiles(dataDirectory: string, exists: (chatId: string) => boolean = () => true) {
  const directory = path.join(dataDirectory, "playback");
  const purgedKey = (chatId: string) => JSON.stringify([directory, chatId]);
  /** A linked folder would take reads, writes and deletes outside the plugin's data. */
  const checkDirectory = () => {
    let stat: fs.Stats;
    try { stat = fs.lstatSync(directory); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    if (!stat.isDirectory()) throw new Error("The saved playback folder is not a folder.");
  };
  const fileOf = (questionId: string) => path.join(directory, `${questionId}.json`);
  /** The file's contents, or null when there is no file. */
  const stored = (file: string): { version?: unknown; chatId?: unknown } | null => {
    let text: string;
    try {
      if (!fs.lstatSync(file).isFile()) throw new Error("The saved playback is not a file.");
      text = fs.readFileSync(file, "utf8");
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    return JSON.parse(text) as { version?: unknown; chatId?: unknown };
  };
  return {
    /** Whether any listen saved for this session's question was slow. False when nothing readable is saved. */
    heardSlow(chatId: string, questionId: string): boolean {
      try {
        checkDirectory();
        const value = stored(fileOf(identifier(questionId)));
        if (!value || value.chatId !== chatId || value.version !== VERSION) return false;
        const { rates, lineReplays } = readSaved(value);
        return rates.includes(SLOW) || lineReplays.some(replay => replay.rates.includes(SLOW));
      } catch { return false; }
    },
    read(input: unknown): SavedPlayback | null {
      const { questionId, chatId } = (input ?? {}) as { questionId?: unknown; chatId?: unknown };
      checkDirectory();
      const value = stored(fileOf(identifier(questionId)));
      if (!value || value.chatId !== identifier(chatId)) return null;
      if (value.version !== VERSION) throw new Error("Unrecognised saved playback.");
      return readSaved(value);
    },
    save(input: unknown): void {
      const { questionId, chatId } = (input ?? {}) as { questionId?: unknown; chatId?: unknown };
      const file = fileOf(identifier(questionId));
      const session = identifier(chatId);
      // A save without a speed keeps the one already chosen.
      const given = (input as { speed?: unknown }).speed;
      let saved = readSaved({ ...(input as object), speed: given ?? 1 });
      if (purgedSessions.has(purgedKey(session)) || !exists(session)) throw new Error("That session was deleted.");
      checkDirectory();
      const before = stored(file);
      if (before) {
        if (before.version !== VERSION || before.chatId !== session) throw new Error("Unrecognised saved playback.");
        const kept = readSaved(before);
        saved = joined(kept, { ...saved, speed: given === undefined ? kept.speed : saved.speed });
      }
      writeJson(directory, file, { version: VERSION, chatId: session, ...saved });
    },
    /** A deleted session's traces: the files saved from it. */
    purge(chatId: string): void {
      purgedSessions.add(purgedKey(chatId));
      checkDirectory();
      let names: string[];
      try { names = fs.readdirSync(directory); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
      for (const name of names) {
        const file = path.join(directory, name);
        // A crash in the middle of a save can leave its temporary file; it holds only speeds.
        if (/^\..*\.tmp$/.test(name)) { fs.rmSync(file, { force: true }); continue; }
        if (!name.endsWith(".json")) continue;
        let owner: unknown;
        try { owner = stored(file)?.chatId; }
        catch {
          // A file that can't be read is left, unless it names this session.
          if (fs.lstatSync(file).isFile() && fs.readFileSync(file, "utf8").includes(JSON.stringify(chatId))) fs.rmSync(file, { force: true });
          continue;
        }
        if (owner === chatId) fs.rmSync(file, { force: true });
      }
    },
  };
}
