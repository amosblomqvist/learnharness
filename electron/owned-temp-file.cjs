"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

// Only this attempt owns this file, and only after exclusive open succeeds.
// A crash can leave a temp behind; never sweep the directory for it.
function replaceWithOwnedTemp(file, write, beforeRename, { io = fs, uuid = randomUUID } = {}) {
	const temp = path.join(path.dirname(file), `.learnharness-${uuid()}.tmp`);
	let fd, created = false;
	try {
		fd = io.openSync(temp, "wx", 0o600);
		created = true;
		write(fd);
		io.closeSync(fd);
		fd = undefined;
		beforeRename?.();
		io.renameSync(temp, file);
		created = false;
	} finally {
		if (fd !== undefined) { try { io.closeSync(fd); } catch { /* Best effort. */ } }
		if (created) { try { io.unlinkSync(temp); } catch { /* Never unlink an unowned temp. */ } }
	}
}

module.exports = { replaceWithOwnedTemp };
