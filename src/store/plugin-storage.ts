import fs from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import type { PluginStorage, PluginWriteScope } from "../core/plugins.ts";
import { writeOwnedFileAtomicSync } from "./atomic-write.ts";
import { decodePluginText, encodePluginRows, MAX_JSONL_BYTES, MAX_JSONL_ROWS, MAX_TEXT_BYTES, scanPluginJsonl } from "./plugin-jsonl.ts";
import { credentialPathGuard, locateStorageLeaf, readStorageRoot, sameStorageFile, storageKey, withStorageFile } from "./plugin-storage-paths.ts";

/** Internal authority captured at call time, not an option a plugin can replace.
 * The host supplies the exact hook's ownership and any source admission check. */
export interface PluginStorageAuthority {
	readonly signal: AbortSignal;
	requireActive(): void;
}

interface StorageRuntime {
	tails: Map<string, Promise<void>>;
	callback: AsyncLocalStorage<{ active: boolean }>;
}
interface StorageGlobal { __lhPluginStorage?: StorageRuntime }
function runtime(): StorageRuntime {
	const global = globalThis as StorageGlobal;
	return (global.__lhPluginStorage ??= { tails: new Map(), callback: new AsyncLocalStorage() });
}

export function insidePluginStorageCallback(): boolean {
	return runtime().callback.getStore()?.active === true;
}

async function waitForPredecessor(previous: Promise<void>, signal: AbortSignal): Promise<void> {
	signal.throwIfAborted();
	const { promise, reject } = Promise.withResolvers<never>();
	const abort = () => reject(signal.reason);
	signal.addEventListener("abort", abort, { once: true });
	try { await Promise.race([previous, promise]); }
	finally { signal.removeEventListener("abort", abort); }
	signal.throwIfAborted();
}

interface LedgerState {
	stat: fs.BigIntStats;
	prefixBytes: number;
	rowCount: number;
}

export function createPluginStorage(deps: {
	resolveRoot(): string | null;
	readonly signal: AbortSignal;
	/** Host credential file; subscription credentials are siblings. A
	 *  resolver is re-evaluated per storage operation (active workspace). */
	readonly authFile?: string | (() => string | undefined);
	requireActive(): void;
	captureAuthority?(): PluginStorageAuthority | undefined;
}): PluginStorage {
	const root = readStorageRoot(deps.resolveRoot());
	const key = storageKey(root.canonical);
	const requireRoot = () => {
		const current = readStorageRoot(deps.resolveRoot());
		if (storageKey(current.canonical) !== key || !sameStorageFile(root.stat, current.stat)) throw new Error("Plugin storage root was replaced");
	};

	async function admit<T>(write: (scope: PluginWriteScope) => T, callerSignal: AbortSignal | undefined, authority: PluginStorageAuthority | undefined): Promise<T> {
		const signal = AbortSignal.any([deps.signal, ...(callerSignal === undefined ? [] : [callerSignal]), ...(authority ? [authority.signal] : [])]);
		function requireAuthority() {
			signal.throwIfAborted();
			deps.requireActive();
			authority?.requireActive();
		}
		function fence() { requireAuthority(); requireRoot(); }
		requireAuthority();
		const { tails, callback } = runtime();
		const previous = tails.get(key) ?? Promise.resolve();
		const slot = Promise.withResolvers<void>();
		const tail = previous.then(() => slot.promise);
		tails.set(key, tail);
		void tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
		try {
			await waitForPredecessor(previous, signal);
			fence();
			const activity = { active: true };
			return callback.run(activity, () => {
				let poison: { error: unknown } | undefined;
				const ledgers = new Map<string, LedgerState>();
				function operation<R>(execute: () => R): R {
					if (!activity.active) throw new Error("Plugin storage scope has closed");
					if (poison) throw poison.error;
					try { fence(); return execute(); }
					catch (error) { poison = { error }; throw error; }
				}
				const locate = (path: string, createParents = false) => locateStorageLeaf(root.canonical, path, createParents, fence, credentialPathGuard(deps.authFile));
				function replace(path: string, prepared: string | Buffer) {
					fence();
					const leaf = locate(path, true);
					fence();
					writeOwnedFileAtomicSync(leaf.file, prepared, () => {
						fence();
						const current = locate(path);
						if (storageKey(current.file) !== storageKey(leaf.file) || (leaf.stat
							? !current.stat || !sameStorageFile(leaf.stat, current.stat)
							: current.stat !== undefined)) throw new Error("Plugin storage destination changed before replacement");
					});
					ledgers.delete(storageKey(leaf.file));
				}
				const scope: PluginWriteScope = Object.freeze<PluginWriteScope>({
					readJsonl(path, options) {
						return operation(() => {
							const confirm = options?.confirmDurable;
							if (confirm !== undefined && typeof confirm !== "boolean") throw new Error("Expected a boolean durability confirmation option");
							if (options) fence();
							const leaf = locate(path);
							if (!leaf.stat) return [];
							return withStorageFile(leaf, confirm ? fs.constants.O_RDWR : fs.constants.O_RDONLY, (fd, stat) => {
								const { rows, prefixBytes, rowCount } = scanPluginJsonl(fd, Number(stat.size), true);
								if (confirm) { fence(); fs.fsyncSync(fd); }
								ledgers.set(storageKey(leaf.file), { stat, prefixBytes, rowCount });
								return rows;
							});
						});
					},
					appendJsonl(path, rows) {
						operation(() => {
							const { buffers, size } = encodePluginRows(rows, MAX_TEXT_BYTES);
							const bytes = Buffer.concat(buffers, size);
							fence();
							// Validate path even for a no-op, without creating parents or repairing a tail.
							const leaf = locate(path, size !== 0);
							if (!size) return;
							const lookup = storageKey(leaf.file);
							withStorageFile(leaf, fs.constants.O_RDWR | (leaf.stat ? 0 : fs.constants.O_CREAT | fs.constants.O_EXCL), (fd, stat) => {
								const cached = ledgers.get(lookup);
								const { rowCount, prefixBytes } = cached && sameStorageFile(cached.stat, stat) &&
									cached.stat.size === stat.size && cached.stat.mtimeNs === stat.mtimeNs && cached.stat.ctimeNs === stat.ctimeNs
									? cached : scanPluginJsonl(fd, Number(stat.size), false);
								const finalSize = prefixBytes + size;
								const finalCount = rowCount + buffers.length;
								if (finalCount > MAX_JSONL_ROWS) throw new Error("Plugin JSONL file would exceed 100,000 rows");
								if (finalSize > MAX_JSONL_BYTES) throw new Error("Plugin JSONL file would exceed 64 MiB");
								fence();
								if (BigInt(prefixBytes) !== stat.size) fs.ftruncateSync(fd, prefixBytes);
								// Under the owner queue, this explicit offset is the end of
								// the validated prefix. O_APPEND would limit truncation/flush
								// access rights on Windows. Outside writers are unsupported.
								for (let offset = 0; offset < size;) {
									signal.throwIfAborted();
									const written = fs.writeSync(fd, bytes, offset, size - offset, prefixBytes + offset);
									if (written === 0) throw new Error("Plugin JSONL append made no progress");
									offset += written;
								}
								fence();
								fs.fsyncSync(fd);
								ledgers.set(lookup, { stat: fs.fstatSync(fd, { bigint: true }), prefixBytes: finalSize, rowCount: finalCount });
							});
						});
					},
					replaceJsonl(path, rows) {
						operation(() => {
							const { buffers, size } = encodePluginRows(rows, MAX_JSONL_BYTES);
							replace(path, Buffer.concat(buffers, size));
						});
					},
					readText(path) {
						return operation(() => {
							const leaf = locate(path);
							if (!leaf.stat) return undefined;
							return withStorageFile(leaf, fs.constants.O_RDONLY, (fd, stat) => {
								if (stat.size > MAX_TEXT_BYTES) throw new Error("Plugin text file exceeds 16 MiB");
								const bytes = Buffer.allocUnsafe(Number(stat.size));
								for (let offset = 0; offset < bytes.length;) {
									const length = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
									if (!length) throw new Error("Plugin text file changed while reading");
									offset += length;
								}
								if (fs.fstatSync(fd, { bigint: true }).size !== stat.size) throw new Error("Plugin text file changed while reading");
								return decodePluginText(bytes);
							});
						});
					},
					replaceText(path, text) {
						operation(() => {
							if (typeof text !== "string") throw new Error("Expected plugin UTF-8 text");
							if (text.length > MAX_TEXT_BYTES || Buffer.byteLength(text) > MAX_TEXT_BYTES) throw new Error("Plugin text file exceeds 16 MiB");
							if (/[\uD800-\uDFFF]/u.test(text)) throw new Error("Expected well-formed plugin UTF-8 text");
							replace(path, text);
						});
					},
				});
				let result: T;
				try { result = write(scope); }
				finally { activity.active = false; }
				if (result !== null && (typeof result === "object" || typeof result === "function") && typeof Reflect.get(result, "then") === "function") {
					void Promise.resolve(result).catch(() => {}); // Never leave an unhandled rejection on misuse.
					throw new Error("Plugin storage callbacks must be synchronous");
				}
				if (poison) throw poison.error;
				fence();
				return result;
			});
		} finally { slot.resolve(); }
	}

	return Object.freeze<PluginStorage>({
		withWriteScope(write, options) {
			if (insidePluginStorageCallback()) throw new Error("Plugin storage scopes cannot be nested");
			if (typeof write !== "function") throw new Error("Expected a synchronous plugin storage callback");
			return admit(write, options?.signal, deps.captureAuthority?.());
		},
	});
}
