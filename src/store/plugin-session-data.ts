import * as fs from "node:fs";
import * as path from "node:path";
import { COMMUNITY_STAGE_PREFIX, PLUGIN_ID_PATTERN, type PluginBackendContext } from "../core/plugins.ts";
import { clonePluginQuestionJson, type JsonValue } from "../core/plugin-questions.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";
import { safePluginDataDirectory, type CorePluginDataLocation } from "./plugin-data-paths.ts";

// Bound synchronous work and actual persisted size, including JSON escaping.
const MAX_RECORD_BYTES = 12 * 1024 * 1024;
const MAX_JSON_DEPTH = 64;

function requireSessionId(sessionId: string): void {
	if (typeof sessionId !== "string" || !/^[A-Za-z0-9_-]+$/.test(sessionId)) throw new Error("Invalid session id");
}

function safeDirectory(directory: string): boolean {
	const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
	if (!stat) return false;
	if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsafe plugin session data directory");
	return true;
}

function safeFile(file: string): fs.Stats | undefined {
	const stat = fs.lstatSync(file, { throwIfNoEntry: false });
	if (!stat) return undefined;
	if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new Error("Unsafe plugin session data file");
	return stat;
}

function readRecord(file: string, pluginId: string, sessionId: string): { value: JsonValue } | undefined {
	const expected = safeFile(file);
	if (!expected) return undefined;
	const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
	let record: { version?: unknown; pluginId?: unknown; sessionId?: unknown; value?: unknown } | null;
	try {
		const actual = fs.fstatSync(fd);
		if (!actual.isFile() || actual.nlink !== 1 || actual.dev !== expected.dev || actual.ino !== expected.ino) throw new Error("Plugin session data file changed while opening");
		if (actual.size > MAX_RECORD_BYTES) throw new Error("Plugin session data exceeds 12 MiB");
		// Read one bounded record even if another process extends the file
		// after fstat. Refuse an inconsistent read instead of using it.
		const bytes = Buffer.alloc(actual.size);
		let offset = 0;
		while (offset < bytes.length) {
			const n = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
			if (!n) throw new Error("Plugin session data changed while reading");
			offset += n;
		}
		if (fs.fstatSync(fd).size !== bytes.length) throw new Error("Plugin session data changed while reading");
		record = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
	} finally {
		fs.closeSync(fd);
	}
	if (!record || record.version !== 1 || record.pluginId !== pluginId || record.sessionId !== sessionId || !Object.hasOwn(record, "value")) {
		throw new Error("Invalid plugin session data record");
	}
	return { value: clonePluginQuestionJson(record.value, MAX_JSON_DEPTH) };
}

function sessionFile(communityDirectory: string, pluginId: string, sessionId: string, core?: CorePluginDataLocation, create = false): string | undefined {
	const dataDirectory = safePluginDataDirectory(communityDirectory, pluginId, core);
	if (!dataDirectory) return undefined;
	const directory = path.join(/* turbopackIgnore: true */ dataDirectory, "session-data");
	if (!safeDirectory(directory)) {
		if (!create) return undefined;
		fs.mkdirSync(directory, { recursive: true });
		safeDirectory(directory);
	}
	return path.join(/* turbopackIgnore: true */ directory, "session-" + sessionId + ".json");
}

function deleteRecord(file: string, pluginId: string, sessionId: string): void {
	if (readRecord(file, pluginId, sessionId)) fs.unlinkSync(file);
	// A process interruption can leave an atomic-write temp with session data.
	// Match only the exact filenames produced for this host-owned record.
	const directory = path.dirname(file);
	const prefix = path.basename(file) + ".tmp-";
	for (const name of fs.readdirSync(/* turbopackIgnore: true */ directory)) {
		if (!name.startsWith(prefix) || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(name.slice(prefix.length))) continue;
		const temp = path.join(/* turbopackIgnore: true */ directory, name);
		if (safeFile(temp)) fs.unlinkSync(temp);
	}
}

export function createPluginSessionData(
	communityDirectory: string, pluginId: string, core: CorePluginDataLocation | undefined,
	requireActive: () => void, sessionExists: (id: string) => boolean,
): PluginBackendContext["sessionData"] {
	function fileFor(sessionId: string, create = false): string | undefined {
		requireActive();
		requireSessionId(sessionId);
		if (!sessionExists(sessionId)) throw new Error("Unknown session");
		return sessionFile(communityDirectory, pluginId, sessionId, core, create);
	}
	return {
		read(sessionId) {
			const file = fileFor(sessionId);
			return file ? readRecord(file, pluginId, sessionId)?.value : undefined;
		},
		write(sessionId, value) {
			requireActive();
			requireSessionId(sessionId);
			const json = clonePluginQuestionJson(value, MAX_JSON_DEPTH);
			const text = JSON.stringify({ version: 1, pluginId, sessionId, value: json });
			if (Buffer.byteLength(text) > MAX_RECORD_BYTES) throw new Error("Plugin session data exceeds 12 MiB");
			// Check liveness after converting caller-owned data and immediately
			// before touching disk. No async gap between admission and replace.
			const file = fileFor(sessionId, true);
			if (!file) throw new Error("Plugin data directory is missing");
			readRecord(file, pluginId, sessionId);
			writeFileAtomicSync(file, text, { mode: 0o600 });
		},
		delete(sessionId) {
			const file = fileFor(sessionId);
			if (file) deleteRecord(file, pluginId, sessionId);
		},
	};
}

/** Sweep disk-owned namespaces, even when a plugin is disabled or its build removed. */
export function deletePluginSessionData(communityDirectory: string, sessionId: string, core?: CorePluginDataLocation): void {
	requireSessionId(sessionId);
	const failures: Error[] = [];
	const ids = new Set(core?.ids ?? []);
	try {
		if (safeDirectory(communityDirectory)) {
			for (const entry of fs.readdirSync(/* turbopackIgnore: true */ communityDirectory, { withFileTypes: true })) {
				if (!entry.name.startsWith(COMMUNITY_STAGE_PREFIX) && PLUGIN_ID_PATTERN.test(entry.name) && (entry.isDirectory() || entry.isSymbolicLink())) ids.add(entry.name);
			}
		}
	} catch (error) {
		failures.push(new Error("Could not inspect community plugin session data", { cause: error }));
	}
	for (const pluginId of ids) {
		try {
			const file = sessionFile(communityDirectory, pluginId, sessionId, core);
			if (file) deleteRecord(file, pluginId, sessionId);
		} catch (error) {
			failures.push(new Error("Could not delete session data for plugin " + pluginId, { cause: error }));
		}
	}
	if (failures.length) throw new AggregateError(failures, failures.map(error => error.message).join("; "));
}
