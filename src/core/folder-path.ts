/**
 * Pure folder-path normalization and guard helpers for file-access settings.
 */

/** The folder as typed, trimmed and without trailing separators, so
 *  "/tmp/" and "/tmp" are one entry, and with "." / ".." resolved in a
 *  POSIX or ~ path, so "/tmp/../tmp" is "/tmp". A root stays as it is, and
 *  a ".." above ~ stays unresolved (see climbsAboveHome). */
export function normalizeFolder(folder: string): string {
	const trimmed = folder.trim();
	const stripped = trimmed.replace(/[\\/]+$/, "");
	if (!stripped || /^[A-Za-z]:$/.test(stripped)) return trimmed;
	const posix = /^(\/|~\/)/.exec(stripped)?.[0];
	if (!posix) return stripped;
	const parts: string[] = [];
	for (const part of stripped.slice(posix.length).split("/")) {
		if (part === "" || part === ".") continue;
		if (part === "..") {
			if (!parts.length && posix === "~/") return stripped;
			parts.pop();
		} else parts.push(part);
	}
	return parts.length ? posix + parts.join("/") : posix === "/" ? "/" : "~";
}

/** A normalized "~/.." path names a folder above home, which the editor
 *  can't resolve without knowing where home is. */
export function climbsAboveHome(folder: string): boolean {
	return /^~\/(.*\/)?\.\.(\/|$)/.test(folder);
}

/** A whole-disk root: listing it would allow everything. */
export function isRootFolder(folder: string): boolean {
	return /^([\\/]+|[A-Za-z]:[\\/]+)$/.test(folder.trim());
}
