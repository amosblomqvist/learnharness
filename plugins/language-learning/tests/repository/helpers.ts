import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PluginStorage } from "learnharness-plugin-api";
import type { Records } from "../../src/repository/store/files.ts";
import { Store } from "../../src/repository/store/store.ts";

export function tempDir(): { dir: string; dispose(): void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "language-learning-test-"));
  return { dir, dispose: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// The host's own storage, loaded by a computed path so its sources stay out of this package's type check.
const { createPluginStorage } = await import(new URL("../../../../src/store/plugin-storage.ts", import.meta.url).href) as {
  createPluginStorage(deps: { resolveRoot(): string; signal: AbortSignal; requireActive(): void }): PluginStorage;
};
/** The host's storage on a scratch folder. */
export const storageIn = (dir: string, signal: AbortSignal = new AbortController().signal): PluginStorage =>
  createPluginStorage({ resolveRoot: () => dir, signal, requireActive() {} });

export async function tempStore(now?: () => number): Promise<{ store: Store; dir: string; dispose(): void }> {
  const temp = tempDir();
  const store = await Store.open(storageIn(temp.dir), now ? { now } : {});
  return { store, dir: temp.dir, dispose: temp.dispose };
}

/** A saved word with no observation, as a question brings one. Returns its id. */
export async function addWord(store: Store, language: string, form: string, meaning: string): Promise<number> {
  const [id] = await store.saveBroughtWords(language, [{ form, meaning, new: true }], "seed");
  return id!;
}

/** Shows one word, or every word, as due at `due`: schedules are worked out from the records, so there is no row to set. */
export function setDue(store: Store, due: string, itemId?: number): void {
  const schedule = store.schedule.bind(store);
  store.schedule = id => {
    const row = schedule(id);
    return row && (itemId === undefined || id === itemId) ? { ...row, due } : row;
  };
}

/** Adds to a saved word's meaning, as a background check does. */
export async function addMeaning(store: Store, itemId: number, addition: string): Promise<void> {
  await store.saveBatch("seed", randomUUID(), [], [], [{ item_id: itemId, addition }]);
}

/** Answers count toward reliable from `reliableSince`, as in a repository created then, and the two-types rule is on
 * from `twoTypesSince`. */
export function datedFrom(store: Store, reliableSince: string, twoTypesSince = reliableSince): void {
  store.reliableSince = () => reliableSince;
  twoTypesFrom(store, twoTypesSince);
}
export function twoTypesFrom(store: Store, since: string): void { store.twoTypesSince = () => since; }

/** Marks words for a fresh assessment, as a level the code moved does, without adding an assessment. */
export function markForReview(store: Store, itemIds: number[]): void {
  const { records } = store as unknown as { records: Records };
  records.retry = { ...records.retry, review: [...new Set([...records.retry.review, ...itemIds])] };
}
