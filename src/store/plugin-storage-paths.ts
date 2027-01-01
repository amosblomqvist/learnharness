import fs from "node:fs";
import path from "node:path";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const TEMP = new RegExp(`^(.*)\\.tmp-${UUID}$`, "i");
const LEGACY_CREDENTIAL_TEMP = new RegExp(`^\\.credentials\\.json-${UUID}\\.tmp$`, "i");
// Actual owners: web-subscriptions.ts, Electron main/chatgpt/subscription-store.cjs.
const SUBSCRIPTION_FILES = ["chatgpt-credentials.json", "github-copilot-credentials.json", "xai-credentials.json"];
const SUBSCRIPTION_TEMP = new RegExp(`^(?:${SUBSCRIPTION_FILES.map(name => name.replace(".", "\\.")).join("|")})\\.${UUID}\\.tmp$`, "i");
const DEVICE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
const NO_FOLLOW = process.platform === "win32" ? 0 : (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
const MODE = 0o600;

export function storageKey(canonicalPath: string): string {
	return process.platform === "win32" ? canonicalPath.toLowerCase() : canonicalPath;
}

function entriesAllowed(parts: readonly string[], target = true) {
	const [top, , third] = parts.map(part => part.toLowerCase());
	if (top === "agents" || top === "tasks" || top === "usage.jsonl" || top === "credentials.json" || LEGACY_CREDENTIAL_TEMP.test(top!) ||
		(top === "records" && (third === "coverage.jsonl" || (target && parts.length < 3))) || parts.some(part => TEMP.test(part))) {
		throw new Error("Plugin storage path is reserved");
	}
}

function storageParts(relative: string): string[] {
	if (typeof relative !== "string") throw new Error("Expected a relative plugin storage path");
	const parts = relative.split("/");
	if (parts.some(part => !/^[a-z0-9._-]+$/i.test(part) || part.endsWith(".") || DEVICE.test(part))) {
		throw new Error("Expected a portable relative plugin storage path");
	}
	entriesAllowed(parts);
	return parts;
}

export function readStorageRoot(root: string | null): { canonical: string; stat: fs.BigIntStats } {
	if (!root) throw new Error("Plugin storage root no longer exists");
	const stat = fs.lstatSync(root, { bigint: true });
	if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsafe plugin storage root");
	return { canonical: fs.realpathSync.native(root), stat };
}

export function sameStorageFile(a: fs.BigIntStats, b: fs.BigIntStats): boolean {
	return a.dev === b.dev && a.ino === b.ino;
}

/** Resolve only metadata, even if a configured file is absent. A dangling
 * credential symlink still reserves its future target. Bound link traversal. */
function credentialLocation(file: string, links = 40): string {
	let current = file;
	const tail: string[] = [];
	for (;;) {
		try { return path.join(/* turbopackIgnore: true */ fs.realpathSync.native(current), ...tail); }
		catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
		const stat = fs.lstatSync(current, { throwIfNoEntry: false });
		if (stat?.isSymbolicLink()) {
			if (!links) throw new Error("Cannot resolve reserved credential path");
			const link = fs.readlinkSync(current);
			// On POSIX, the filesystem follows symlinks before evaluating `..`.
			// Pass the original components intact to native lookup. On Windows,
			// reject ambiguous unresolved drive-relative or dot paths instead of
			// relying on a Win32/Node lexical normalization of link text.
			if (process.platform === "win32") {
				const root = path.parse(link).root;
				if (root === "\\" || root === "/" || (root && !path.isAbsolute(link)) || link.split(/[\\/]/).some(part => part === "." || part === "..")) {
					throw new Error("Cannot resolve reserved credential path");
				}
			}
			const parent = path.dirname(current);
			const target = path.isAbsolute(link) ? link : `${parent}${parent.endsWith(path.sep) ? "" : path.sep}${link}`;
			return credentialLocation([target, ...tail].join(path.sep), links - 1);
		}
		const parent = path.dirname(current);
		const component = path.basename(current);
		// A path through a missing component cannot safely be projected across
		// `..`. Only ordinary missing suffix components can follow a real parent.
		if (stat || parent === current || component === ".." || component === ".") throw new Error("Cannot resolve reserved credential path");
		tail.unshift(component);
		current = parent;
	}
}

/** Auth configuration may itself be inside a plugin's root, or alias it.
 * Reserve the actual configured files and writer-temp names, not every
 * ordinary sibling in the subscription directory. A resolver function is
 * evaluated when the guard is built (per storage operation at the call
 * sites), so the guard follows the active workspace's auth file. */
export function credentialPathGuard(authFile: string | (() => string | undefined) | undefined): (candidate: string) => void {
	const resolvedAuthFile = typeof authFile === "function" ? authFile() : authFile;
	if (resolvedAuthFile === undefined) return () => {};
	const configured = path.resolve(/* turbopackIgnore: true */ resolvedAuthFile);
	const directory = path.dirname(configured);
	const actualDirectory = credentialLocation(directory);
	const named = [configured, ...SUBSCRIPTION_FILES.map(name => path.join(/* turbopackIgnore: true */ directory, name))];
	const protectedFiles = named.flatMap(file => [file, credentialLocation(file), path.join(/* turbopackIgnore: true */ actualDirectory, path.basename(file))]);
	// A configured credential (or its referent) might have a temp-shaped
	// filename. Reserve that stem so a replacement never uses its namespace.
	const protectedTargets = protectedFiles.flatMap(file => {
		const stem = TEMP.exec(path.basename(file))?.[1];
		return stem ? [file, path.join(/* turbopackIgnore: true */ path.dirname(file), stem)] : [file];
	}).map(file => file.toLowerCase());
	const credentialDirectories = new Set([directory.toLowerCase(), actualDirectory.toLowerCase()]);
	return candidate => {
		const lower = candidate.toLowerCase();
		const name = path.basename(lower);
		const reserved = protectedTargets.some(file => file === lower || lower.startsWith(`${file}${path.sep}`) || file.startsWith(`${lower}${path.sep}`));
		if (reserved || (credentialDirectories.has(path.dirname(lower)) && (SUBSCRIPTION_TEMP.test(name) || /^\.auth\.json\.tmp-\d+$/.test(name)))) {
			throw new Error("Plugin storage path is reserved");
		}
	};
}

export interface StorageLeaf { file: string; stat: fs.BigIntStats | undefined }

/** Guard the logical path AND each existing canonical component. This catches
 * traversal/aliasing mistakes, not races with external filesystem writers. */
export function locateStorageLeaf(root: string, relative: string, createParents: boolean, fence: () => void, checkReserved: (file: string) => void): StorageLeaf {
	const parts = storageParts(relative);
	checkReserved(path.join(/* turbopackIgnore: true */ root, ...parts));
	let dir = root;
	for (let index = 0; index < parts.length; index++) {
		const file = path.join(/* turbopackIgnore: true */ dir, parts[index]!);
		const leaf = index === parts.length - 1;
		let stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
		if (stat === undefined) {
			const target = path.join(/* turbopackIgnore: true */ dir, ...parts.slice(index));
			checkReserved(target);
			if (leaf || !createParents) return { file: target, stat: undefined };
			fence();
			fs.mkdirSync(file, { mode: 0o700 });
			stat = fs.lstatSync(file, { bigint: true });
		}
		if (stat.isSymbolicLink() || (leaf ? !stat.isFile() || stat.nlink !== 1n : !stat.isDirectory())) {
			throw new Error("Unsafe plugin storage path");
		}
		const canonical = fs.realpathSync.native(file);
		const below = path.relative(root, canonical);
		const actual = below.split(path.sep);
		if (!below || path.isAbsolute(below) || actual[0] === ".." || actual.length !== index + 1) throw new Error("Plugin storage path escapes root");
		entriesAllowed(actual, leaf);
		if (leaf) {
			checkReserved(canonical);
			return { file: canonical, stat };
		}
		dir = canonical;
	}
	throw new Error("Expected a plugin storage file path");
}

function withClose<T>(use: () => T, close: () => void): T {
	let failure: { error: unknown } | undefined;
	try { return use(); }
	catch (error) {
		failure = { error };
		throw error;
	} finally {
		try { close(); }
		catch (error) {
			if (!failure) throw error;
			throw new AggregateError([failure.error, error], "Could not close plugin storage handle after failure", { cause: failure.error });
		}
	}
}

/** Open and verify the same regular leaf. Use a write-capable descriptor for
 * confirmed reads/append (Windows FlushFileBuffers), no truncation on open. */
export function withStorageFile<T>(leaf: StorageLeaf, flags: number, use: (fd: number, stat: fs.BigIntStats) => T): T {
	const fd = fs.openSync(leaf.file, flags | NO_FOLLOW, MODE);
	return withClose(() => {
		const stat = fs.fstatSync(fd, { bigint: true });
		if (!stat.isFile() || stat.nlink !== 1n || (leaf.stat && !sameStorageFile(leaf.stat, stat))) throw new Error("Plugin storage file changed before opening");
		return use(fd, stat);
	}, () => fs.closeSync(fd));
}
