import * as fs from "node:fs";

/** What is at a path, without following a link there (a link is "other"), or null when nothing is. A link would take
 * reads, writes and deletes outside the plugin's data. */
export function kindAt(path: string): "file" | "folder" | "other" | null {
  let stat: fs.Stats;
  try { stat = fs.lstatSync(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  return stat.isFile() ? "file" : stat.isDirectory() ? "folder" : "other";
}
