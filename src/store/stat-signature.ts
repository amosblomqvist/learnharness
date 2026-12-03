import type fs from "node:fs";

/** Stable cache signature for a file's stat metadata (detects content and metadata replacements). */
export function fileStatSignature(stat: fs.Stats): string {
	return `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}
