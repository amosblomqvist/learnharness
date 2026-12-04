const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

// Only literal, direct paths. Desktop Exec has both string escaping and
// command quoting rules; do not try to interpret escaped paths or field codes.
function supportedPath(value) {
	return typeof value === "string" && path.posix.isAbsolute(value) && !/[\x00-\x1f\x7f\\%"`$]/.test(value) && !value.endsWith(" ");
}
const needsQuotes = /[ '<>~|&;*?#()]/;

function rewriteExec(value, oldPath, newPath) {
	const quoted = value.startsWith('"');
	const match = quoted ? /^"([^"]+)"(?=$|[ \t])/.exec(value) : /^([^ \t]+)(?=$|[ \t])/.exec(value);
	if (!match || match[1] !== oldPath || (!quoted && (needsQuotes.test(oldPath) || needsQuotes.test(newPath)))) return value;
	return (quoted ? `"${newPath}"` : newPath) + value.slice(match[0].length);
}

function rewriteEntry(text, oldPath, newPath) {
	let group = "";
	return text
		.split("\n")
		.map((raw) => {
			const cr = raw.endsWith("\r") ? "\r" : "";
			const line = cr ? raw.slice(0, -1) : raw;
			if (line.trimStart().startsWith("[")) {
				group = line === "[Desktop Entry]" ? "entry" : /^\[Desktop Action [^\[\]]+\]$/.test(line) ? "action" : "";
				return raw;
			}
			const match = /^(Exec|TryExec)([ \t]*=[ \t]*)(.*)$/.exec(line);
			if (!match) return raw;
			const [, key, separator, value] = match;
			if (key === "Exec" && (group === "entry" || group === "action")) {
				return key + separator + rewriteExec(value, oldPath, newPath) + cr;
			}
			// TryExec is a single string path, not a command with args or quotes.
			if (key === "TryExec" && group === "entry" && value === oldPath) return key + separator + newPath + cr;
			return raw;
		})
		.join("\n");
}

function sameEntry(a, b) {
	return (
		b.isFile() &&
		a.dev === b.dev &&
		a.ino === b.ino &&
		a.mode === b.mode &&
		a.uid === b.uid &&
		a.gid === b.gid &&
		a.nlink === b.nlink &&
		a.size === b.size &&
		a.mtimeMs === b.mtimeMs &&
		a.ctimeMs === b.ctimeMs
	);
}

function readEntry(file, before) {
	// Don't follow a symlink introduced between lstat and open, or block if
	// the path has become a FIFO. Verify the opened identity before reading.
	const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
	try {
		if (!sameEntry(before, fs.fstatSync(fd))) throw new Error("desktop entry changed during rewrite");
		const bytes = fs.readFileSync(fd);
		if (!sameEntry(before, fs.fstatSync(fd))) throw new Error("desktop entry changed during read");
		return bytes;
	} finally {
		fs.closeSync(fd);
	}
}

/** electron-updater installs a versioned AppImage under the new version's
 * filename (issue #892), so menu entries pinned to the old path stop
 * launching and KDE hides them once TryExec fails. Synchronous on purpose:
 * the updater emits the rename mid-install and launches the new file right
 * after. Symlinked entries are skipped; an atomic rename would replace the
 * link. One unreadable entry must not stop the rest from being repointed. */
function repointDesktopEntries({ dir, oldPath, newPath }) {
	const result = { rewritten: [], failed: [] };
	if (!supportedPath(oldPath) || !supportedPath(newPath) || oldPath === newPath) return result;
	let names;
	try {
		if (!fs.lstatSync(dir).isDirectory()) return result;
		names = fs.readdirSync(dir);
	} catch (err) {
		if (err?.code === "ENOENT") return result;
		throw err;
	}
	for (const name of names) {
		if (!name.endsWith(".desktop")) continue;
		const file = path.join(dir, name);
		const temp = path.join(dir, `.learnharness-${randomUUID()}.tmp`);
		let fd,
			created = false;
		try {
			const stat = fs.lstatSync(file);
			if (!stat.isFile()) continue;
			const bytes = readEntry(file, stat);
			const text = bytes.toString("utf8");
			if (!Buffer.from(text, "utf8").equals(bytes)) continue;
			const next = rewriteEntry(text, oldPath, newPath);
			if (next === text) continue;
			fs.accessSync(file, fs.constants.W_OK);
			// Exclusively create a private temporary in the same directory. The
			// explicit chmod restores mode bits regardless of the process umask.
			fd = fs.openSync(temp, "wx", 0o600);
			created = true;
			const temporary = fs.fstatSync(fd);
			if (temporary.uid !== stat.uid || temporary.gid !== stat.gid) throw new Error("desktop entry ownership would change");
			fs.writeFileSync(fd, next, "utf8");
			fs.fchmodSync(fd, stat.mode & 0o7777);
			if (fs.fstatSync(fd).mode !== stat.mode) throw new Error("desktop entry permissions would change");
			fs.closeSync(fd);
			fd = undefined;
			// Best-effort concurrency check immediately before atomic replacement.
			// Do not replace an entry that was edited, removed or swapped meanwhile.
			if (!sameEntry(stat, fs.lstatSync(file)) || !readEntry(file, stat).equals(bytes) || !sameEntry(stat, fs.lstatSync(file))) {
				throw new Error("desktop entry changed during rewrite");
			}
			fs.renameSync(temp, file);
			created = false;
			result.rewritten.push(file);
		} catch (err) {
			result.failed.push(`${file} (${err?.code ?? err?.message ?? err})`);
		} finally {
			if (fd !== undefined) {
				try {
					fs.closeSync(fd);
				} catch {
					/* Best-effort cleanup. */
				}
			}
			if (created) {
				try {
					fs.unlinkSync(temp);
				} catch {
					/* Never remove a temp we didn't create. */
				}
			}
		}
	}
	return result;
}

module.exports = { repointDesktopEntries };
