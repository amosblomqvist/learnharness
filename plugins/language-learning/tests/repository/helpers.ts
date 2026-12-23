import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../../src/repository/db/store.ts";

export function tempDir(): { dir: string; dispose(): void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "language-learning-test-"));
  return { dir, dispose: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

export function tempStore(): { store: Store; dir: string; dispose(): void } {
  const temp = tempDir();
  const store = new Store(path.join(temp.dir, "db.sqlite"));
  return { store, dir: temp.dir, dispose() { store.close(); temp.dispose(); } };
}
