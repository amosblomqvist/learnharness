const fs = require("node:fs");
const path = require("node:path");

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** electron-updater installs a versioned AppImage under the new version's
 * filename (issue #892), so menu entries pinned to the old path stop
 * launching and KDE hides them once TryExec fails. Synchronous on purpose:
 * the updater emits the rename mid-install and launches the new file right
 * after. Symlinked entries are skipped; an atomic rename would replace the
 * link. */
function repointDesktopEntries({ dir, oldPath, newPath }) {
	if (!oldPath || !newPath || oldPath === newPath) return [];
	let entries;
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch (err) {
		if (err?.code === "ENOENT") return [];
		throw err;
	}
	const target = new RegExp(`${escapeRegExp(oldPath)}(?=["'\\s]|$)`, "g");
	const rewritten = [];
	for (const entry of entries) {
		if (!entry.isFile() || !entry.name.endsWith(".desktop")) continue;
		const file = path.join(dir, entry.name);
		const text = fs.readFileSync(file, "utf8");
		const next = text.replace(/^(?:Try)?Exec=.*$/gm, (line) => line.replace(target, () => newPath));
		if (next === text) continue;
		const temp = `${file}.${process.pid}.tmp`;
		fs.writeFileSync(temp, next, { mode: fs.statSync(file).mode & 0o777 });
		fs.renameSync(temp, file);
		rewritten.push(file);
	}
	return rewritten;
}

module.exports = { repointDesktopEntries };
