/** The prompt pieces: one markdown file each in this folder, by file name. Run from source (tests), they are read from
 * disk. The build puts the files' text in place of this module (scripts/build.mjs), so the bundle reads no files. */
import fs from "node:fs";

export function pieceFiles(): Record<string, string> {
  const folder = new URL("./", import.meta.url);
  return Object.fromEntries(fs.readdirSync(folder).filter(name => name.endsWith(".md")).sort()
    .map(name => [name, fs.readFileSync(new URL(name, folder), "utf8")]));
}
