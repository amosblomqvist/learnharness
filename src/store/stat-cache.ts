/**
 * Stat-validated in-memory cache primitives shared across Next.js route module
 * splits via globalThis.
 *
 * Freshness guarantee: every lookup checks live file metadata (dev, ino, size,
 * mtimeNs, ctimeNs) and applies a Git-style racy-stat guard (RACY_WINDOW_MS)
 * so rapid same-size external writes within the OS timestamp quantum (e.g.
 * Windows NTFS ~15.6ms timer tick) always re-read from disk.
 *
 * Every cache map is keyed by resolved absolute file path so LH_DATA_DIR and
 * LH_AUTH_FILE relocations never collide across directories.
 */

import fs from "node:fs";

export interface FileStamp {
	readonly dev: bigint;
	readonly ino: bigint;
	readonly size: bigint;
	readonly mtimeNs: bigint;
	readonly ctimeNs: bigint;
	readonly mtimeMs: number;
	readonly capturedAtMs: number;
}

/** Files modified within this window are treated as racy (re-read from disk)
 *  so rapid same-size external fs.writeFileSync calls within one OS timer
 *  quantum cannot serve stale bytes. */
const RACY_WINDOW_MS = 50;

function toStamp(stat: fs.BigIntStats, capturedAtMs: number): FileStamp | null {
	if (!stat.isFile()) return null;
	return {
		dev: stat.dev,
		ino: stat.ino,
		size: stat.size,
		mtimeNs: stat.mtimeNs,
		ctimeNs: stat.ctimeNs,
		mtimeMs: Number(stat.mtimeMs),
		capturedAtMs,
	};
}

export function statFileSync(filePath: string): FileStamp | null {
	const capturedAtMs = Date.now();
	try {
		const stat = fs.statSync(/* turbopackIgnore: true */ filePath, { bigint: true, throwIfNoEntry: false });
		return stat ? toStamp(stat, capturedAtMs) : null;
	} catch {
		return null;
	}
}

export async function statFileAsync(filePath: string): Promise<FileStamp | null> {
	const capturedAtMs = Date.now();
	try {
		const stat = await fs.promises.stat(/* turbopackIgnore: true */ filePath, { bigint: true });
		return toStamp(stat, capturedAtMs);
	} catch {
		return null;
	}
}

export function stampMatches(cached: FileStamp, live: FileStamp, nowMs: number = Date.now()): boolean {
	if (
		cached.dev !== live.dev ||
		cached.ino !== live.ino ||
		cached.size !== live.size ||
		cached.mtimeNs !== live.mtimeNs ||
		cached.ctimeNs !== live.ctimeNs
	) {
		return false;
	}
	// Git racy-clean rule: both the original capture AND the current check must
	// be strictly past the mtime's OS timestamp quantum (and never future-dated).
	return (cached.capturedAtMs - cached.mtimeMs) >= RACY_WINDOW_MS && (nowMs - live.mtimeMs) >= RACY_WINDOW_MS;
}

export function getGlobalMap<V>(key: symbol): Map<string, V> {
	const g = globalThis as Record<symbol, Map<string, V> | undefined>;
	let map = g[key];
	if (!map) {
		map = new Map<string, V>();
		g[key] = map;
	}
	return map;
}
