import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

/** Read JSON, or undefined when the file does not exist. Other errors propagate. */
export function readJson(file: string): unknown {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** `.<name>-<uuid>.tmp` beside the file: the temp name the host's credential guard expects. */
export const temporaryFile = (file: string) => path.join(path.dirname(file), `.${path.basename(file)}-${randomUUID()}.tmp`);

/** Replace a file atomically with owner-only permissions (POSIX; Windows ignores mode). */
export function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = temporaryFile(file);
  try {
    fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally { fs.rmSync(temporary, { force: true }); }
}
