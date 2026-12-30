/** Canonical path checks for build scripts across Windows case aliases and symlinks/junctions. */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const normalize = value => process.platform === "win32" ? value.toLowerCase() : value;

/** Resolve symlinks/junctions and 8.3 names for the nearest existing ancestor, keeping missing tails. */
export function canonicalPath(value) {
	let current = path.resolve(value);
	const tail = [];
	for (;;) {
		try {
			const real = fs.realpathSync.native(current);
			return normalize(path.resolve(tail.length ? path.join(real, ...tail) : real));
		} catch (error) {
			if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
			const parent = path.dirname(current);
			if (parent === current) return normalize(path.resolve(value));
			tail.unshift(path.basename(current));
			current = parent;
		}
	}
}

/** True when `candidate` resolves to `target` itself or one of its ancestors. */
export function isSameOrAncestor(candidate, target) {
	const from = canonicalPath(candidate), to = canonicalPath(target);
	if (from === to) return true;
	const prefix = from.endsWith(path.sep) ? from : from + path.sep;
	return to.startsWith(prefix);
}

/** True when the script at `moduleUrl` was invoked directly, including through an alias path. */
export function isMainModule(moduleUrl, argv1 = process.argv[1]) {
	return Boolean(argv1) && canonicalPath(fileURLToPath(moduleUrl)) === canonicalPath(argv1);
}
