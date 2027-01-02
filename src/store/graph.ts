/**
 * GraphStore — the fs JSONL adapter: the append-only ledgers at
 * config.LEDGER_FILES (contracts.ts "v1 emission").
 *   nodes.jsonl     GraphNode        — one line per node write: the FIRST
 *                                      line for an id defines it; a later
 *                                      line with a REPEATED id is a
 *                                      link-append (session phrasings join
 *                                      aliases, provenance unions); reads
 *                                      merge by id (core/graph.ts getGraph)
 *   chains.jsonl    GraphChain       — one line per chain ASSERTION (a second
 *                                      session asserting the same
 *                                      (premises, conclusion) appends
 *                                      another line; readers merge)
 *   sessions.jsonl  SessionCheckpoint— emission checkpoints (foldedAt)
 *
 * coverage.jsonl (per-message extraction coverage) sits beside these under
 * the same format stamp but is HOST-OWNED bookkeeping, not graph content:
 * its adapter is store/coverage.ts (session/record kinds, stage A —
 * 2026-11-16), one ledger per record kind.
 *
 * CHAINS-PRIMARY (owner, 2026-09-30): there is NO edges ledger — the edge
 * view (implication nodes + untyped arrows) is derived from chains (never
 * persisted; cached behind stat-validated ledger stamps). A stale edges.jsonl left by a pre-chains
 * build is deleted once, here, at adapter load (same doctrine as the
 * events-ledger purge below).
 *
 * Plus config.SOURCES_FILE (sources.json): the imported-notes bookkeeping
 * (NOT a ledger) — one JSON map, src-id → NotesSource, read-modify-write
 * like a chat file. The format-agnostic front door (2026-09-13).
 *
 * Implements core/ports.ts GraphStore. data/graph/* is exclusively this
 * adapter's. Reads are strict against the contracts.ts shapes (the 2026-09-02
 * graph redesign): corrupt lines are skipped, never guessed at — the ledgers
 * are the source of truth and everything else is derived (core/graph.ts,
 * which takes this port as a parameter). Same idioms as src/store/chats.ts:
 * sync fs, no framework.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { LEDGER_FILES, POSITIONS_FILE, SOURCES_FILE } from "../../config.ts";
import { assertGraphFormat, ensureGraphFormat } from "./graph-format.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import { appendJsonlLine, readJsonlLinesCached, writeJsonlAtomic } from "./jsonl.ts";
import { getGlobalMap, stampMatches, statFileSync, type FileStamp } from "./stat-cache.ts";
import type {
	GraphChain,
	GraphNode,
	ExtractionRunUsage,
	NotesSource,
	Position,
	ProvenancePoint,
	SessionCheckpoint,
} from "../core/contracts.ts";
import type { GraphStore } from "../core/ports.ts";

// ─── JSONL primitives (store/jsonl.ts) under the graph-family stamp ─────────

function appendLine<T>(file: string, record: T): void {
	ensureGraphFormat(); // the lazy format stamp (graph-format.ts)
	appendJsonlLine(file, record);
}

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null;
}

const isString = (v: unknown): v is string => typeof v === "string";

const validLedgerCache = new WeakMap<readonly unknown[], readonly unknown[]>();

/** Strict shape guards — anything not matching a W4 ledger shape is skipped. */
function readValidCached<T>(file: string, isValid: (v: unknown) => v is T): readonly T[] {
	assertGraphFormat(); // honest refusal on a newer-stamped data dir
	const raw = readJsonlLinesCached(file);
	let valid = validLedgerCache.get(raw) as readonly T[] | undefined;
	if (!valid) {
		valid = raw.filter(isValid);
		validLedgerCache.set(raw, valid);
	}
	return valid;
}

function cloneProvenance(pts: readonly ProvenancePoint[]): ProvenancePoint[] {
	return pts.map((p) => ({ chatId: p.chatId, messageId: p.messageId }));
}

function cloneGraphNode(node: GraphNode): GraphNode {
	return {
		...node,
		aliases: [...node.aliases],
		provenance: cloneProvenance(node.provenance),
	};
}

function cloneGraphChain(chain: GraphChain): GraphChain {
	return {
		...chain,
		premises: [...chain.premises],
		provenance: cloneProvenance(chain.provenance),
	};
}

function cloneCheckpoint(cp: SessionCheckpoint): SessionCheckpoint {
	return { chatId: cp.chatId, foldedAt: cp.foldedAt };
}

function readValid<T>(file: string, isValid: (v: unknown) => v is T, clone: (item: T) => T): T[] {
	return readValidCached(file, isValid).map(clone);
}

function stampKey(stamp: FileStamp | null): string {
	return stamp ? `${stamp.dev}:${stamp.ino}:${stamp.size}:${stamp.mtimeNs}:${stamp.ctimeNs}` : "missing";
}

const positionsWriteVersions = getGlobalMap<number>(Symbol.for("lh.positions.writeVersions"));

function bumpPositionsWriteVersion(): void {
	positionsWriteVersions.set(POSITIONS_FILE, (positionsWriteVersions.get(POSITIONS_FILE) ?? 0) + 1);
}

/** Monotonic version covering both in-process position writes and external disk edits. */
export function getPositionsVersion(): string {
	const inProc = positionsWriteVersions.get(POSITIONS_FILE) ?? 0;
	return `${inProc}|${stampKey(statFileSync(POSITIONS_FILE))}`;
}

/** Version covering graph node/chain ledger files for async settle CAS checks. */
export function getGraphLedgerVersion(): string {
	return `${stampKey(statFileSync(LEDGER_FILES.nodes))}|${stampKey(statFileSync(LEDGER_FILES.chains))}`;
}

/** Readonly stat-validated ledger slices (for derived-graph caching). */
export function readGraphLedgerRefs(): { nodes: readonly GraphNode[]; chains: readonly GraphChain[] } {
	return {
		nodes: readValidCached(LEDGER_FILES.nodes, isGraphNode),
		chains: readValidCached(LEDGER_FILES.chains, isGraphChain),
	};
}

/** Provenance points are (chatId, messageId) pairs — message-granular. */
const isProvenancePoint = (v: unknown): v is ProvenancePoint =>
	isRecord(v) && isString(v.chatId) && isString(v.messageId);


const isGraphNode = (v: unknown): v is GraphNode =>
	isRecord(v) &&
	isString(v.id) &&
	isString(v.name) &&
	isString(v.statement) &&
	Array.isArray(v.aliases) &&
	v.aliases.every(isString) &&
	isString(v.createdAt) &&
	Array.isArray(v.provenance) &&
	v.provenance.every(isProvenancePoint);

/** A chain line: premises ≥ 1 (a chain IS an argument — bare propositions
 *  ride the node ledger alone), every member a string, conclusion a string.
 *  Endpoint EXISTENCE is the derivation's concern (it drops dangling
 *  chains); the store only shapes. */
const isGraphChain = (v: unknown): v is GraphChain =>
	isRecord(v) &&
	isString(v.id) &&
	Array.isArray(v.premises) &&
	v.premises.length > 0 &&
	v.premises.every(isString) &&
	isString(v.conclusion) &&
	Array.isArray(v.provenance) &&
	v.provenance.every(isProvenancePoint) &&
	isString(v.createdAt);

const isCheckpoint = (v: unknown): v is SessionCheckpoint =>
	isRecord(v) && isString(v.chatId) && isString(v.foldedAt);

// ─── the port implementation ────────────────────────────────────────────────

export const graphStore: GraphStore = {
	appendNode(node: GraphNode): void {
		appendLine(LEDGER_FILES.nodes, node);
	},
	/** Raw node lines in append order. A node id may appear on more than
	 *  one line (a later session's LINK-append: phrasings + provenance); the
	 *  derivation (core/graph.ts getGraph) merges lines by id. */
	readNodes(): GraphNode[] {
		return readValid(LEDGER_FILES.nodes, isGraphNode, cloneGraphNode);
	},

	/** Append one chain ASSERTION; readers merge lines by (premises,
	 *  conclusion). */
	appendChain(assertion: GraphChain): void {
		appendLine(LEDGER_FILES.chains, assertion);
	},
	readChains(): GraphChain[] {
		return readValid(LEDGER_FILES.chains, isGraphChain, cloneGraphChain);
	},

	appendCheckpoint(checkpoint: SessionCheckpoint): void {
		appendLine(LEDGER_FILES.sessions, checkpoint);
	},
	readCheckpoints(): SessionCheckpoint[] {
		return readValid(LEDGER_FILES.sessions, isCheckpoint, cloneCheckpoint);
	},

	// ── imported-notes bookkeeping (config.SOURCES_FILE — a JSON map) ──

	/** Upsert: keeps the existing record's usage log when re-importing. */
	upsertSource(source: NotesSource): void {
		const all = readSourceMapUncached();
		const prev = all[source.id];
		all[source.id] = prev ? { ...source, extractions: prev.extractions } : source;
		writeSourceMap(all);
	},
	readSources(): NotesSource[] {
		return Object.values(readSourceMapCached()).map((s) => structuredClone(s));
	},
	deleteSources(ids: ReadonlySet<string>): number {
		if (ids.size === 0) return 0;
		const all = readSourceMapUncached();
		let removed = 0;
		for (const id of ids) if (Object.hasOwn(all, id)) { delete all[id]; removed++; }
		if (removed === 0) return 0;
		writeFileAtomicSync(SOURCES_FILE, JSON.stringify(all, null, "\t"));
		sourcesCache.delete(SOURCES_FILE);
		removeLeftoverTemps(SOURCES_FILE); // crash leftovers would still hold the deleted sources
		return removed;
	},
	/** Idempotent per startedAt — same discipline as chats.appendExtractionUsage. */
	appendSourceUsage(id: string, entry: ExtractionRunUsage): void {
		const all = readSourceMapUncached();
		const source = all[id];
		if (!source) return; // no such source — nothing to bill against
		source.extractions = source.extractions?.some((r) => r.startedAt === entry.startedAt)
			? source.extractions
			: [...(source.extractions ?? []), entry];
		writeSourceMap(all);
	},

	// ── the layout ledger (config.POSITIONS_FILE — a JSON map) ──
	readPositions(): Record<string, Position> {
		return readPositionMap();
	},
	writePositions(positions: Record<string, Position>): void {
		writePositionMap(positions);
	},
	getPositionsVersion(): string {
		return getPositionsVersion();
	},
	getGraphLedgerVersion(): string {
		return getGraphLedgerVersion();
	},

	/** THE DESTRUCTIVE SEAM (wave 6 session deletion): atomic full-content
	 *  replacement per provided ledger (atomic-write.ts: crashes mid-write
	 *  leave the original ledger and orphan .tmp-* files, never torn
	 *  ledger). Empty arrays write an empty file — a purged ledger reads
	 *  as "nothing yet", same as never-emitted. */
	rewriteLedgers(next: {
		nodes?: GraphNode[];
		chains?: GraphChain[];
		checkpoints?: SessionCheckpoint[];
	}): void {
		const files = {
			nodes: LEDGER_FILES.nodes,
			chains: LEDGER_FILES.chains,
			checkpoints: LEDGER_FILES.sessions,
		} as const;
		for (const [key, records] of Object.entries(next) as [keyof typeof files, unknown[]][]) {
			writeJsonlAtomic(files[key], records);
		}
	},
};

interface CachedPositions {
	stamp: FileStamp;
	positions: Record<string, Position>;
}
const positionsCache = getGlobalMap<CachedPositions>(Symbol.for("lh.cache.positions"));

function clonePositions(positions: Record<string, Position>): Record<string, Position> {
	const out: Record<string, Position> = {};
	for (const [id, p] of Object.entries(positions)) out[id] = { x: p.x, y: p.y };
	return out;
}

/** positions.json — { positions, updatedAt }. Read-modify-write, NOT
 *  append-only: the settle is a full-graph computation, so it replaces the
 *  whole map. The updatedAt stamp exists for future live-physics conflict
 *  handling (a browser commit must be able to detect "the graph changed
 *  underneath me"); reads just return the map. */
const EMPTY_POSITIONS: Readonly<Record<string, Position>> = Object.freeze({});
const EMPTY_SOURCES: Readonly<Record<string, NotesSource>> = Object.freeze({});

/** Readonly stat-validated positions map ref (for snapshot response caching). */
export function readPositionsRef(): Readonly<Record<string, Position>> {
	const live = statFileSync(POSITIONS_FILE);
	if (!live) {
		positionsCache.delete(POSITIONS_FILE);
		return EMPTY_POSITIONS;
	}
	const cached = positionsCache.get(POSITIONS_FILE);
	if (cached && stampMatches(cached.stamp, live)) return cached.positions;

	let raw: string;
	try {
		raw = fs.readFileSync(POSITIONS_FILE, "utf-8");
	} catch {
		positionsCache.delete(POSITIONS_FILE);
		return EMPTY_POSITIONS;
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!isRecord(parsed) || !isRecord(parsed.positions)) return EMPTY_POSITIONS;
		const out: Record<string, Position> = {};
		for (const [id, value] of Object.entries(parsed.positions)) {
			if (isPosition(value)) out[id] = { x: value.x, y: value.y };
		}
		positionsCache.set(POSITIONS_FILE, { stamp: live, positions: out });
		return out;
	} catch {
		positionsCache.delete(POSITIONS_FILE);
		return EMPTY_POSITIONS;
	}
}

function readPositionMap(): Record<string, Position> {
	return clonePositions(readPositionsRef() as Record<string, Position>);
}

function writePositionMap(positions: Record<string, Position>): void {
	fs.mkdirSync(path.dirname(POSITIONS_FILE), { recursive: true });
	writeFileAtomicSync(POSITIONS_FILE, JSON.stringify({ positions, updatedAt: new Date().toISOString() }, null, "\t"));
	positionsCache.delete(POSITIONS_FILE);
	bumpPositionsWriteVersion();
}

const isPosition = (v: unknown): v is Position =>
	isRecord(v) && typeof v.x === "number" && Number.isFinite(v.x) && typeof v.y === "number" && Number.isFinite(v.y);

interface CachedSources {
	stamp: FileStamp;
	sources: Record<string, NotesSource>;
}
const sourcesCache = getGlobalMap<CachedSources>(Symbol.for("lh.cache.sources"));

/** sources.json — { id: NotesSource }. Read-modify-write, NOT append-only:
 *  the usage log lives inside the record (like a chat's JSON file). */
function readSourceMapUncached(): Record<string, NotesSource> {
	assertGraphFormat(); // honest refusal on a newer-stamped data dir
	let raw: string;
	try {
		raw = fs.readFileSync(SOURCES_FILE, "utf-8");
	} catch {
		return {};
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!isRecord(parsed)) return {};
		const out: Record<string, NotesSource> = {};
		for (const [id, value] of Object.entries(parsed)) {
			if (isNotesSource(value)) out[id] = value;
		}
		return out;
	} catch {
		return {};
	}
}

export function readSourceMapRef(): Readonly<Record<string, NotesSource>> {
	assertGraphFormat();
	const live = statFileSync(SOURCES_FILE);
	if (!live) {
		sourcesCache.delete(SOURCES_FILE);
		return EMPTY_SOURCES;
	}
	const cached = sourcesCache.get(SOURCES_FILE);
	if (cached && stampMatches(cached.stamp, live)) return cached.sources;
	const parsed = readSourceMapUncached();
	sourcesCache.set(SOURCES_FILE, { stamp: live, sources: parsed });
	return parsed;
}

function readSourceMapCached(): Record<string, NotesSource> {
	return readSourceMapRef() as Record<string, NotesSource>;
}

function writeSourceMap(map: Record<string, NotesSource>): void {
	fs.mkdirSync(path.dirname(SOURCES_FILE), { recursive: true });
	ensureGraphFormat(); // the lazy format stamp (graph-format.ts)
	writeFileAtomicSync(SOURCES_FILE, JSON.stringify(map, null, "\t"), { allowInPlaceFallback: true });
	sourcesCache.delete(SOURCES_FILE);
}

// ─── one-way purges at adapter load: dead ledgers are exactly the confusion
// the cleanup removes (owner doctrine — nothing reads them, nothing writes
// them, a stale file lying around is a lie). ────────────────────────────────
{
	const graphDir = path.dirname(LEDGER_FILES.nodes);
	for (const legacy of ["edges.jsonl", "events.jsonl"]) {
		// Runtime user records are not assets for instrumentation's build trace.
		const file = path.join(/* turbopackIgnore: true */ graphDir, legacy);
		try {
			if (fs.existsSync(/* turbopackIgnore: true */ file)) {
				fs.rmSync(file);
				console.info(`[graph-store] purged legacy ledger: ${file}`);
			}
		} catch (err) {
			console.warn(`[graph-store] could not purge legacy ledger ${file}:`, err);
		}
	}
}

const isNotesSource = (v: unknown): v is NotesSource =>
	isRecord(v) && isString(v.id) && isString(v.filePath) && isString(v.importedAt);
