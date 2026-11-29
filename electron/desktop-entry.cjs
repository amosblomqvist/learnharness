const fs = require("node:fs");
const path = require("node:path");

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** electron-updater installs a versioned AppImage under the new version's
 * filename (issue #892), so menu entries pinned to the old path stop
 * launching and KDE hides them once TryExec fails. Synchronous on purpose:
 * the updater emits the rename mid-install and launches the new file right
 * after. Symlinked entries are skipped; an atomic rename would replace the
 * link. One unreadable entry must not stop the rest from being repointed. */
function repointDesktopEntries({ dir, oldPath, newPath }) {
	const result = { rewritten: [], failed: [] };
	if (!oldPath || !newPath || oldPath === newPath) return result;
	let names;
	try {
		names = fs.readdirSync(dir);
	} catch (err) {
		if (err?.code === "ENOENT") return result;
		throw err;
	}
	const target = new RegExp(`${escapeRegExp(oldPath)}(?=["'\\s]|$)`, "g");
	for (const name of names) {
		if (!name.endsWith(".desktop")) continue;
		const file = path.join(dir, name);
		const temp = `${file}.${process.pid}.tmp`;
		try {
			const stat = fs.lstatSync(file);
			if (!stat.isFile()) continue;
			const text = fs.readFileSync(file, "utf8");
			const next = text.replace(/^(?:Try)?Exec[ \t]*=.*$/gm, (line) => line.replace(target, () => newPath));
			if (next === text) continue;
			try {
				fs.writeFileSync(temp, next, { mode: stat.mode & 0o777 });
				fs.renameSync(temp, file);
			} catch (err) {
				fs.rmSync(temp, { force: true });
				throw err;
			}
			result.rewritten.push(file);
		} catch (err) {
			result.failed.push(`${file} (${err?.code ?? err?.message ?? err})`);
		}
	}
	return result;
}

module.exports = { repointDesktopEntries };
