import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { PATHS } from "../../../config.ts";
import type { PdfInfo, PdfPageInfo } from "./pdf-ops.ts";

/**
 * Persistent disk cache for PDF triage signals (`PdfInfo`) and per-page
 * Markdown (`pdf-markdown.ts` output).
 *
 * Self-contained under `src/agent/subagents/` (never imports `src/store/**`).
 * Safety guarantees:
 * - Cache keys bind resolved path + size + mtimeNs + ctimeNs + ino + version.
 * - Flat filenames only (`/^[0-9a-f]{32}\.json$/`).
 * - `lstat` symlink checks on BOTH `cacheDir` and cache entry files — symlinks
 *   are never followed, overwritten, or deleted.
 * - Crash-safe async `wx` temp + fsync + Windows sharing-violation retry-rename
 *   with NO in-place fallback.
 * - Per-key in-process async lock with `.finally()` map cleanup so concurrent
 *   sessions merge incrementally without lost writes or unbounded map growth.
 * - UTF-8 byte cap (`Buffer.byteLength`) and `mtimeMs`-based LRU eviction that
 *   leaves `.tmp-*` and all non-cache files untouched.
 * - All disk I/O errors are non-fatal (`console.warn` + live pdfjs fallback).
 */

export const PDF_CACHE_VERSION = 1;
export const DEFAULT_PDF_CACHE_MAX_ENTRIES = 64;
export const DEFAULT_PDF_CACHE_MAX_TOTAL_BYTES = 100 * 1024 * 1024;
export const DEFAULT_PDF_CACHE_MAX_ENTRY_BYTES = 20 * 1024 * 1024;

const CACHE_KEY_RE = /^[0-9a-f]{32}$/;
const CACHE_FILE_RE = /^[0-9a-f]{32}\.json$/;
const PAGE_KEY_RE = /^[1-9]\d*$/;
const TEMP_MARKER = ".tmp-";
const DEFAULT_RENAME_RETRY_MS = 100;

export interface PdfCacheLimits {
	maxEntries?: number;
	maxTotalBytes?: number;
	maxEntryBytes?: number;
}

export interface CachedPdfEntry {
	version: typeof PDF_CACHE_VERSION;
	info?: PdfInfo;
	pages: Record<string, string>;
}

export interface PdfCachePatch {
	info?: PdfInfo;
	pages?: Record<string, string>;
}

const keyLocks = new Map<string, Promise<void>>();

/** Active per-key lock count (for tests asserting cleanup after settlement). */
export function getActivePdfCacheLockCount(): number {
	return keyLocks.size;
}

/** Default disk cache directory: `LH_PDF_CACHE_DIR` > `LH_DATA_DIR/cache/pdf` > `PATHS.pdfCache`. */
export function defaultPdfCacheDir(): string {
	const explicit = process.env.LH_PDF_CACHE_DIR?.trim();
	if (explicit) return path.resolve(/* turbopackIgnore: true */ explicit);
	const dataDir = process.env.LH_DATA_DIR?.trim();
	if (dataDir) {
		return path.join(/* turbopackIgnore: true */ path.resolve(/* turbopackIgnore: true */ dataDir), "cache", "pdf");
	}
	return PATHS.pdfCache;
}

function normalizeLimits(limits?: PdfCacheLimits): Required<PdfCacheLimits> {
	const positiveOrDefault = (value: number | undefined, fallback: number): number =>
		typeof value === "number" && Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
	return {
		maxEntries: positiveOrDefault(limits?.maxEntries, DEFAULT_PDF_CACHE_MAX_ENTRIES),
		maxTotalBytes: positiveOrDefault(limits?.maxTotalBytes, DEFAULT_PDF_CACHE_MAX_TOTAL_BYTES),
		maxEntryBytes: positiveOrDefault(limits?.maxEntryBytes, DEFAULT_PDF_CACHE_MAX_ENTRY_BYTES),
	};
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errnoCode(error: unknown): string | undefined {
	return (error as NodeJS.ErrnoException | null)?.code;
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withKeyLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T> {
	const prev = keyLocks.get(lockKey) ?? Promise.resolve();
	let result!: T;
	let caught: unknown;
	let hasError = false;
	const next = prev.then(async () => {
		try {
			result = await fn();
		} catch (error) {
			caught = error;
			hasError = true;
		}
	});
	const cleanup = next.finally(() => {
		if (keyLocks.get(lockKey) === cleanup) {
			keyLocks.delete(lockKey);
		}
	});
	keyLocks.set(lockKey, cleanup);
	await cleanup;
	if (hasError) throw caught;
	return result;
}

/** Compute deterministic 32-hex-char cache key from file metadata + `PDF_CACHE_VERSION`. */
export async function computePdfCacheKey(filePath: string): Promise<string | null> {
	const resolvedPath = path.resolve(/* turbopackIgnore: true */ filePath);
	try {
		const st = await fs.stat(/* turbopackIgnore: true */ resolvedPath, { bigint: true });
		if (!st.isFile()) return null;
		const payload = [
			resolvedPath,
			st.size.toString(),
			st.mtimeNs.toString(),
			st.ctimeNs.toString(),
			st.ino.toString(),
			String(PDF_CACHE_VERSION),
		].join("\0");
		return createHash("sha256").update(payload).digest("hex").slice(0, 32);
	} catch {
		return null;
	}
}

function validatePageInfo(raw: unknown, expectedPage: number): PdfPageInfo | null {
	if (!isPlainObject(raw)) return null;
	if (raw.page !== expectedPage) return null;
	if (typeof raw.text_length !== "number" || !Number.isInteger(raw.text_length) || raw.text_length < 0) return null;
	if (typeof raw.image_count !== "number" || !Number.isInteger(raw.image_count) || raw.image_count < 0) return null;
	if (typeof raw.math_density !== "number" || !Number.isFinite(raw.math_density) || raw.math_density < 0 || raw.math_density > 1) {
		return null;
	}
	return {
		page: expectedPage,
		text_length: raw.text_length,
		image_count: raw.image_count,
		math_density: raw.math_density,
	};
}

function validatePdfInfo(raw: unknown): PdfInfo | null {
	if (!isPlainObject(raw)) return null;
	if (typeof raw.path !== "string") return null;
	if (typeof raw.page_count !== "number" || !Number.isInteger(raw.page_count) || raw.page_count < 1) return null;
	if (typeof raw.mean_text_length !== "number" || !Number.isFinite(raw.mean_text_length) || raw.mean_text_length < 0) {
		return null;
	}
	if (!Array.isArray(raw.pages) || raw.pages.length !== raw.page_count) return null;
	const pages: PdfPageInfo[] = [];
	for (let i = 0; i < raw.pages.length; i++) {
		const validPage = validatePageInfo(raw.pages[i], i + 1);
		if (!validPage) return null;
		pages.push(validPage);
	}
	return {
		path: raw.path,
		page_count: raw.page_count,
		mean_text_length: raw.mean_text_length,
		pages,
	};
}

/** Strict validator for on-disk cache JSON. Returns a freshly reconstructed
 *  `CachedPdfEntry` or `null` if any field or version is invalid. */
export function parseCachedPdfEntry(raw: unknown): CachedPdfEntry | null {
	if (!isPlainObject(raw)) return null;
	if (raw.version !== PDF_CACHE_VERSION) return null;

	let info: PdfInfo | undefined;
	if (raw.info !== undefined) {
		const validated = validatePdfInfo(raw.info);
		if (!validated) return null;
		info = validated;
	}

	if (!isPlainObject(raw.pages)) return null;
	const pages: Record<string, string> = {};
	for (const [k, v] of Object.entries(raw.pages)) {
		if (!PAGE_KEY_RE.test(k)) return null;
		const pageNum = Number(k);
		if (!Number.isSafeInteger(pageNum) || pageNum < 1) return null;
		if (info !== undefined && pageNum > info.page_count) return null;
		if (typeof v !== "string") return null;
		pages[k] = v;
	}

	return {
		version: PDF_CACHE_VERSION,
		...(info !== undefined ? { info } : {}),
		pages,
	};
}

async function ensureSafeCacheDir(cacheDir: string, createIfMissing: boolean): Promise<boolean> {
	// Normalize with path.resolve so POSIX lstat never follows a trailing-slash symlink.
	const resolvedDir = path.resolve(/* turbopackIgnore: true */ cacheDir);
	try {
		const st = await fs.lstat(/* turbopackIgnore: true */ resolvedDir);
		if (st.isSymbolicLink()) {
			console.warn(`[pdf-cache] Refusing symlink cache directory: ${resolvedDir}`);
			return false;
		}
		if (!st.isDirectory()) {
			console.warn(`[pdf-cache] Cache path is not a directory: ${resolvedDir}`);
			return false;
		}
		return true;
	} catch (error) {
		if (errnoCode(error) !== "ENOENT") {
			console.warn(`[pdf-cache] Failed to inspect cache directory ${resolvedDir}:`, error);
			return false;
		}
		if (!createIfMissing) return false;
		try {
			await fs.mkdir(/* turbopackIgnore: true */ resolvedDir, { recursive: true });
			const created = await fs.lstat(/* turbopackIgnore: true */ resolvedDir);
			if (created.isSymbolicLink() || !created.isDirectory()) {
				console.warn(`[pdf-cache] Refusing unsafe cache directory after mkdir: ${resolvedDir}`);
				return false;
			}
			return true;
		} catch (mkdirErr) {
			console.warn(`[pdf-cache] Failed to create cache directory ${resolvedDir}:`, mkdirErr);
			return false;
		}
	}
}

type CacheFileStat =
	| { kind: "missing" }
	| { kind: "file"; size: number; mtimeMs: number }
	| { kind: "unsafe"; reason: string };

async function inspectCacheFile(filePath: string): Promise<CacheFileStat> {
	try {
		const st = await fs.lstat(/* turbopackIgnore: true */ filePath);
		if (st.isSymbolicLink()) return { kind: "unsafe", reason: "symlink" };
		if (!st.isFile()) return { kind: "unsafe", reason: "non-file" };
		return { kind: "file", size: st.size, mtimeMs: st.mtimeMs };
	} catch (error) {
		if (errnoCode(error) === "ENOENT") return { kind: "missing" };
		return { kind: "unsafe", reason: errnoCode(error) ?? "lstat-error" };
	}
}

async function readRegularFileUtf8(filePath: string): Promise<string> {
	const noFollow = (fsConstants as Record<string, number | undefined>).O_NOFOLLOW ?? 0;
	const handle = await fs.open(/* turbopackIgnore: true */ filePath, fsConstants.O_RDONLY | noFollow);
	try {
		return await handle.readFile("utf8");
	} finally {
		await handle.close();
	}
}

async function safeUnlinkRegularFile(filePath: string): Promise<void> {
	try {
		const st = await fs.lstat(/* turbopackIgnore: true */ filePath);
		if (st.isSymbolicLink() || !st.isFile()) return;
		await fs.unlink(/* turbopackIgnore: true */ filePath);
	} catch (error) {
		if (errnoCode(error) !== "ENOENT") {
			console.warn(`[pdf-cache] Failed to unlink cache file ${filePath}:`, error);
		}
	}
}

async function assertNotSymlinkTarget(filePath: string): Promise<void> {
	try {
		const st = await fs.lstat(/* turbopackIgnore: true */ filePath);
		if (st.isSymbolicLink()) {
			throw new Error(`Refusing to write cache entry through symlink: ${filePath}`);
		}
		if (!st.isFile()) {
			throw new Error(`Refusing to overwrite non-file cache target: ${filePath}`);
		}
	} catch (error) {
		if (errnoCode(error) === "ENOENT") return;
		throw error;
	}
}

async function isSharingViolation(error: unknown, filePath: string): Promise<boolean> {
	const code = errnoCode(error);
	if (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY") return false;
	try {
		const st = await fs.lstat(/* turbopackIgnore: true */ filePath);
		if (st.isSymbolicLink() || !st.isFile()) return false;
		return (st.mode & 0o200) !== 0;
	} catch (statErr) {
		// Target does not exist yet: another process (e.g. Windows AV/indexer)
		// may briefly hold the fresh temp file handle.
		return errnoCode(statErr) === "ENOENT";
	}
}

/** Crash-safe async write: `wx` temp + fsync + retry-rename on sharing
 *  violations (`EPERM`/`EBUSY`/`EACCES`), with NO in-place fallback and strict
 *  `lstat` symlink refusal. */
export async function writeCacheFileAtomic(
	filePath: string,
	json: string,
	opts?: { rename?: (oldPath: string, newPath: string) => Promise<void>; retryTimeoutMs?: number },
): Promise<void> {
	await assertNotSymlinkTarget(filePath);

	const tmpPath = `${filePath}${TEMP_MARKER}${randomUUID()}`;
	const renameFn = opts?.rename ?? ((oldPath: string, newPath: string) => fs.rename(/* turbopackIgnore: true */ oldPath, /* turbopackIgnore: true */ newPath));
	const retryTimeoutMs = opts?.retryTimeoutMs ?? DEFAULT_RENAME_RETRY_MS;
	let createdTemp = false;

	try {
		const handle = await fs.open(/* turbopackIgnore: true */ tmpPath, "wx", 0o600);
		createdTemp = true;
		try {
			await handle.writeFile(json, "utf8");
			await handle.sync();
		} finally {
			await handle.close();
		}

		await assertNotSymlinkTarget(filePath);

		const deadline = Date.now() + retryTimeoutMs;
		for (let delay = 5; ; delay = Math.min(delay * 2, 40)) {
			try {
				await renameFn(tmpPath, filePath);
				return;
			} catch (error) {
				if (!(await isSharingViolation(error, filePath)) || Date.now() >= deadline) {
					throw error;
				}
				await sleep(delay);
			}
		}
	} catch (error) {
		if (createdTemp) {
			await fs.unlink(/* turbopackIgnore: true */ tmpPath).catch(() => {});
		}
		throw error;
	}
}

/** Read and validate a cached PDF entry. Corrupt/truncated/wrong-version regular
 *  files are unlinked non-fatally; symlinks are never followed or deleted. */
export async function readPdfCacheEntry(
	cacheDir: string,
	key: string,
	limits?: PdfCacheLimits,
): Promise<CachedPdfEntry | null> {
	if (!CACHE_KEY_RE.test(key)) return null;
	const normalizedDir = path.resolve(/* turbopackIgnore: true */ cacheDir);
	if (!(await ensureSafeCacheDir(normalizedDir, false))) return null;

	const filePath = path.join(/* turbopackIgnore: true */ normalizedDir, `${key}.json`);
	const inspected = await inspectCacheFile(filePath);
	if (inspected.kind === "missing") return null;
	if (inspected.kind === "unsafe") {
		console.warn(`[pdf-cache] Skipping unsafe cache entry (${inspected.reason}): ${filePath}`);
		return null;
	}

	const normalized = normalizeLimits(limits);
	const readCeiling = Math.max(normalized.maxEntryBytes, DEFAULT_PDF_CACHE_MAX_ENTRY_BYTES);
	if (inspected.size > readCeiling) {
		console.warn(`[pdf-cache] Removing oversized corrupt cache entry (${inspected.size} bytes): ${filePath}`);
		await safeUnlinkRegularFile(filePath);
		return null;
	}

	let rawText: string;
	try {
		rawText = await readRegularFileUtf8(filePath);
	} catch (error) {
		if (errnoCode(error) !== "ENOENT") {
			console.warn(`[pdf-cache] Failed to read cache entry ${filePath}:`, error);
		}
		return null;
	}

	let parsedJson: unknown;
	try {
		parsedJson = JSON.parse(rawText);
	} catch (error) {
		console.warn(`[pdf-cache] Removing corrupt JSON cache entry ${filePath}:`, error);
		await safeUnlinkRegularFile(filePath);
		return null;
	}

	const entry = parseCachedPdfEntry(parsedJson);
	if (!entry) {
		console.warn(`[pdf-cache] Removing invalid/outdated cache entry ${filePath}`);
		await safeUnlinkRegularFile(filePath);
		return null;
	}

	// Update mtimeMs on cache hit for Windows-friendly LRU ordering (non-fatal).
	const now = new Date();
	await fs.utimes(/* turbopackIgnore: true */ filePath, now, now).catch(() => {});
	return entry;
}

async function prunePdfCacheDir(
	cacheDir: string,
	limits: Required<PdfCacheLimits>,
	protectedKey: string,
): Promise<void> {
	const normalizedDir = path.resolve(/* turbopackIgnore: true */ cacheDir);
	if (!(await ensureSafeCacheDir(normalizedDir, false))) return;

	let names: string[];
	try {
		names = await fs.readdir(/* turbopackIgnore: true */ normalizedDir);
	} catch (error) {
		console.warn(`[pdf-cache] Failed to list cache directory for LRU prune ${normalizedDir}:`, error);
		return;
	}

	const candidates: { name: string; key: string; fullPath: string; size: number; mtimeMs: number }[] = [];
	let totalBytes = 0;

	for (const name of names) {
		if (!CACHE_FILE_RE.test(name)) continue;
		const fullPath = path.join(/* turbopackIgnore: true */ normalizedDir, name);
		const inspected = await inspectCacheFile(fullPath);
		if (inspected.kind !== "file") continue;
		const key = name.slice(0, 32);
		candidates.push({ name, key, fullPath, size: inspected.size, mtimeMs: inspected.mtimeMs });
		totalBytes += inspected.size;
	}

	if (candidates.length <= limits.maxEntries && totalBytes <= limits.maxTotalBytes) return;

	// Evict oldest mtimeMs first; keep the just-written entry last so fast
	// same-tick writes on Windows never evict the newly persisted file.
	candidates.sort((a, b) => {
		if (a.key === protectedKey && b.key !== protectedKey) return 1;
		if (b.key === protectedKey && a.key !== protectedKey) return -1;
		if (a.mtimeMs !== b.mtimeMs) return a.mtimeMs - b.mtimeMs;
		return a.name.localeCompare(b.name);
	});

	let remainingCount = candidates.length;
	let remainingBytes = totalBytes;
	for (const candidate of candidates) {
		if (remainingCount <= limits.maxEntries && remainingBytes <= limits.maxTotalBytes) break;
		if (candidate.key === protectedKey) continue;
		await safeUnlinkRegularFile(candidate.fullPath);
		remainingCount--;
		remainingBytes -= candidate.size;
	}
}

/** Atomically merge a batch patch (`info` and/or `pages`) into disk cache under
 *  a per-key in-process lock, enforcing UTF-8 entry byte cap and LRU pruning. */
export async function mergePdfCacheEntry(
	cacheDir: string,
	key: string,
	patch: PdfCachePatch,
	limits?: PdfCacheLimits,
): Promise<boolean> {
	if (!CACHE_KEY_RE.test(key)) return false;
	const hasPages = patch.pages !== undefined && Object.keys(patch.pages).length > 0;
	if (patch.info === undefined && !hasPages) return false;

	const normalizedDir = path.resolve(/* turbopackIgnore: true */ cacheDir);
	const lockKey = `${normalizedDir}\0${key}`;
	const normalizedLimits = normalizeLimits(limits);

	return withKeyLock(lockKey, async () => {
		try {
			if (!(await ensureSafeCacheDir(normalizedDir, true))) return false;

			const filePath = path.join(/* turbopackIgnore: true */ normalizedDir, `${key}.json`);
			const inspected = await inspectCacheFile(filePath);
			if (inspected.kind === "unsafe") {
				console.warn(`[pdf-cache] Refusing to write unsafe cache target (${inspected.reason}): ${filePath}`);
				return false;
			}

			let existing: CachedPdfEntry | null = null;
			if (inspected.kind === "file") {
				const readCeiling = Math.max(normalizedLimits.maxEntryBytes, DEFAULT_PDF_CACHE_MAX_ENTRY_BYTES);
				if (inspected.size > readCeiling) {
					console.warn(
						`[pdf-cache] Ignoring oversized corrupt cache entry during merge (${inspected.size} bytes): ${filePath}`,
					);
				} else {
					try {
						const rawText = await readRegularFileUtf8(filePath);
						existing = parseCachedPdfEntry(JSON.parse(rawText));
					} catch {
						existing = null;
					}
				}
			}

			const mergedInfo = patch.info ?? existing?.info;
			const mergedPages: Record<string, string> = {};
			if (existing) {
				for (const [k, v] of Object.entries(existing.pages)) {
					if (mergedInfo === undefined || Number(k) <= mergedInfo.page_count) {
						mergedPages[k] = v;
					}
				}
			}
			if (patch.pages) {
				for (const [k, v] of Object.entries(patch.pages)) {
					if (!PAGE_KEY_RE.test(k) || typeof v !== "string") continue;
					const pageNum = Number(k);
					if (!Number.isSafeInteger(pageNum) || pageNum < 1) continue;
					if (mergedInfo !== undefined && pageNum > mergedInfo.page_count) continue;
					mergedPages[k] = v;
				}
			}

			const candidate: CachedPdfEntry = {
				version: PDF_CACHE_VERSION,
				...(mergedInfo !== undefined ? { info: mergedInfo } : {}),
				pages: mergedPages,
			};
			const validated = parseCachedPdfEntry(candidate);
			if (!validated) {
				console.warn(`[pdf-cache] Refusing to persist invalid cache entry for key ${key}`);
				return false;
			}

			const json = JSON.stringify(validated);
			const byteLength = Buffer.byteLength(json, "utf8");
			if (byteLength > normalizedLimits.maxEntryBytes) {
				console.warn(
					`[pdf-cache] Skipping oversized cache entry (${byteLength} UTF-8 bytes > ${normalizedLimits.maxEntryBytes}): ${filePath}`,
				);
				return false;
			}

			await writeCacheFileAtomic(filePath, json);
			await prunePdfCacheDir(normalizedDir, normalizedLimits, key);
			return true;
		} catch (error) {
			console.warn(`[pdf-cache] Non-fatal cache write error in ${normalizedDir}:`, error);
			return false;
		}
	});
}
