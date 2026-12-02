import fs from "node:fs";
import path from "node:path";
import { projectDir } from "../../config.ts";

/**
 * Remove a non-default project's own directory (data/projects/<id>: its
 * graph today) — every file unlinked one by one, then the emptied folders.
 * Not fs.rmSync({ recursive }): on Node 25 for Windows it silently skips
 * paths with non-ASCII characters, and the data dir sits under the user's
 * profile. Leftover temp files from interrupted writes are ordinary entries
 * here, so they go too. Throws when anything is left, so a failed delete
 * can be retried; a directory that never existed is already gone.
 */
export function removeProjectDirectory(projectId: string): void {
	const dir = projectDir(projectId); // throws for the default project or an invalid id
	removeTree(dir);
	if (fs.existsSync(/* turbopackIgnore: true */ dir)) throw new Error(`Could not remove the project's files in ${dir}.`);
}

function removeTree(dir: string): void {
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(/* turbopackIgnore: true */ dir, { withFileTypes: true });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
		throw error;
	}
	for (const entry of entries) {
		const entryPath = path.join(/* turbopackIgnore: true */ dir, entry.name);
		if (entry.isDirectory()) removeTree(entryPath);
		else fs.unlinkSync(entryPath); // a symlink goes itself, never its target
	}
	fs.rmdirSync(/* turbopackIgnore: true */ dir);
}
