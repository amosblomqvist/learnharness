/** The saved playback of questions and problems with audio, one file each: `playback/<questionId>.json` in the
 * plugin's data folder. A file that can't be read is left as it is. */
import fs from "node:fs";
import path from "node:path";
import { PLAYBACK_RATES, type PlaybackRate } from "./engine/limits.ts";
import type { LineReplayRecord, SavedPlayback } from "./playback-state.ts";
import { writeJson } from "./settings-store.ts";

const VERSION = 1;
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

export function createPlaybackFiles(dataDirectory: string) {
  const directory = path.join(dataDirectory, "playback");
  const fileOf = (questionId: string) => path.join(directory, `${questionId}.json`);
  /** The file's contents, or null when there is no file. */
  const stored = (file: string): { version?: unknown; chatId?: unknown } | null => {
    let text: string;
    try { text = fs.readFileSync(file, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    return JSON.parse(text) as { version?: unknown; chatId?: unknown };
  };
  return {
    read(input: unknown): SavedPlayback | null {
      const value = stored(fileOf(identifier((input as { questionId?: unknown } | null)?.questionId)));
      if (!value) return null;
      if (value.version !== VERSION) throw new Error("Unrecognised saved playback.");
      return readSaved(value);
    },
    save(input: unknown): void {
      const { questionId, chatId } = (input ?? {}) as { questionId?: unknown; chatId?: unknown };
      const file = fileOf(identifier(questionId));
      writeJson(directory, file, { version: VERSION, chatId: identifier(chatId), ...readSaved(input) });
    },
    /** A deleted session's traces: the files saved from it. */
    purge(chatId: string): void {
      let names: string[];
      try { names = fs.readdirSync(directory); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
      for (const name of names) {
        if (!name.endsWith(".json")) continue;
        const file = path.join(directory, name);
        let owner: unknown;
        try { owner = stored(file)?.chatId; }
        catch { continue; }
        if (owner === chatId) fs.rmSync(file, { force: true });
      }
    },
  };
}
