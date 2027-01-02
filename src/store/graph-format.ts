/**
 * The graph-family FORMAT STAMP (schema-versioning wave, owner 2026-10-10):
 * data/graph/format.json — one sidecar versioning the whole graph dir
 * family (the four JSONL ledgers, sources.json, render-settings.json).
 * JSONL ledgers can't carry inline stamps without per-line bloat, and the
 * JSON files share the family's fate, so the stamp lives beside them.
 * positions.json is rebuildable (owner ruling) and needs no protection.
 *
 * The contract:
 *  - LAZY v1: NO sidecar = v1 (the pre-stamp world stays valid forever);
 *    the first graph-family WRITE creates it. Reads never write.
 *  - Honest refusal (owner: refuse-honestly ruling): a sidecar stamped
 *    NEWER than this build (the downgrade scenario — user reverted the
 *    app) makes graph-family reads THROW. Read-modify-write stores must
 *    never rewrite what they don't understand; a ledger store must never
 *    silently skip lines it can't interpret as current-format data.
 *
 * Version constants: contracts/graph.ts CURRENT_GRAPH_FORMAT_VERSION.
 */

import fs from "node:fs";
import path from "node:path";
import { GRAPH_FORMAT_FILE } from "../../config.ts";
import { CURRENT_GRAPH_FORMAT_VERSION } from "../core/contracts/graph.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";
import { getGlobalMap, stampMatches, statFileSync, type FileStamp } from "./stat-cache.ts";

interface CachedFormatVersion {
	stamp: FileStamp;
	version: number | null;
}

const formatCache = getGlobalMap<CachedFormatVersion>(Symbol.for("lh.cache.graphFormat"));

function stampedVersion(): number | null {
	const live = statFileSync(GRAPH_FORMAT_FILE);
	if (!live) {
		formatCache.delete(GRAPH_FORMAT_FILE);
		return null; // no sidecar — the lazy-v1 pre-stamp world
	}
	const cached = formatCache.get(GRAPH_FORMAT_FILE);
	if (cached && stampMatches(cached.stamp, live)) return cached.version;

	let raw: string;
	try {
		raw = fs.readFileSync(GRAPH_FORMAT_FILE, "utf-8");
	} catch {
		formatCache.delete(GRAPH_FORMAT_FILE);
		return null; // no sidecar — the lazy-v1 pre-stamp world
	}
	let version: number | null = null;
	try {
		const parsed = JSON.parse(raw) as { version?: unknown };
		version = typeof parsed.version === "number" && Number.isInteger(parsed.version) ? parsed.version : null;
	} catch {
		version = null; // corrupt sidecar reads as unstamped (v1), not fatal
	}
	formatCache.set(GRAPH_FORMAT_FILE, { stamp: live, version });
	return version;
}

/** READ-SIDE GUARD: throws when the data dir was written by a NEWER build.
 *  Called by every graph-family read — never writes (the golden fixtures
 *  pin reads as byte-identical). */
export function assertGraphFormat(): void {
	const v = stampedVersion();
	if (v !== null && v > CURRENT_GRAPH_FORMAT_VERSION) {
		throw new Error(
			`Graph data is stamped with format version ${v}, but this build understands only ${CURRENT_GRAPH_FORMAT_VERSION}. ` +
				"The app is older than its data — upgrade the app before touching the knowledge map.",
		);
	}
}

/** WRITE-SIDE STAMP: creates the sidecar on the first graph-family write
 *  (lazy); afterwards a no-op existence-wise. Callers keep their own mkdir. */
export function ensureGraphFormat(): void {
	if (stampedVersion() !== null) return;
	fs.mkdirSync(path.dirname(GRAPH_FORMAT_FILE), { recursive: true });
	writeFileAtomicSync(GRAPH_FORMAT_FILE, JSON.stringify({ version: CURRENT_GRAPH_FORMAT_VERSION }, null, "\t") + "\n", { allowInPlaceFallback: true });
}
