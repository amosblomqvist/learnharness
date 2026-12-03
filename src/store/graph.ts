/**
 * GraphStore — the fs JSONL adapter: the append-only ledgers at
 * config.ts graphPaths(projectId).ledgers (contracts.ts "v1 emission").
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
 *   coverage.jsonl  CoverageEntry    — per-message extraction coverage
 *
 * CHAINS-PRIMARY (owner, 2026-09-30): there is NO edges ledger — the edge
 * view (implication nodes + untyped arrows) is derived in core/graph.ts on
 * every read and never persisted. A stale edges.jsonl left by a pre-chains
 * build is deleted once, here, at adapter load (same doctrine as the
 * events-ledger purge below).
 *
 * Plus sources.json (graphPaths(projectId).sources): the imported-notes
 * bookkeeping (NOT a ledger) — one JSON map, src-id → NotesSource,
 * read-modify-write like a chat file. The format-agnostic front door
 * (2026-09-13).
 *
 * Implements core/ports.ts GraphStore. One instance per project graph
 * directory (createGraphStore over config.ts graphPaths — data/graph for the
 * default project, data/projects/<id>/graph for the others); every file in
 * those directories is exclusively this adapter's. Reads are strict against
 * the contracts.ts shapes (the 2026-09-02
 * graph redesign): corrupt lines are skipped, never guessed at — the ledgers
 * are the source of truth and everything else is derived (core/graph.ts,
 * which takes this port as a parameter). Same idioms as src/store/chats.ts:
 * sync fs, no framework.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { graphPaths, type GraphPaths } from "../../config.ts";
import { DEFAULT_PROJECT_ID } from "../core/contracts/projects.ts";
import { assertGraphFormat, ensureGraphFormat } from "./graph-format.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import type {
	GraphChain,
	GraphNode,
	ExtractionRunUsage,
	NotesSource,
	Position,
	ProvenancePoint,
	CoverageEntry,
	SessionCheckpoint,
} from "../core/contracts.ts";
import type { GraphStore } from "../core/ports.ts";

// ─── JSONL primitives ────────────────────────────────────────────────────────

function appendLine<T>(file: string, record: T, formatFile: string): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	ensureGraphFormat(formatFile); // the lazy format stamp (graph-format.ts)
	fs.appendFileSync(file, `${JSON.stringify(record)}\n`, "utf-8");
}

function readRawLines(file: string): unknown[] {
	let raw: string;
	try {
		raw = fs.readFileSync(file, "utf-8");
	} catch {
		return []; // no ledger yet — nothing has ever been emitted
	}
	const out: unknown[] = [];
	for (const line of raw.split("\n")) {
		const trimmed = line.trim();
		if (trimmed.length === 0) continue;
		try {
			out.push(JSON.parse(trimmed));
		} catch {
			// Corrupt line: skip rather than fail the whole read — a torn
			// append must never take the home graph down with it.
		}
	}
	return out;
}

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null;
}

const isString = (v: unknown): v is string => typeof v === "string";

/** Strict shape guards — anything not matching a W4 ledger shape is skipped. */
function readValid<T>(file: string, isValid: (v: unknown) => v is T, formatFile: string): T[] {
	assertGraphFormat(formatFile); // honest refusal on a newer-stamped data dir
	return readRawLines(file).filter(isValid);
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

const isCoverageEntry = (v: unknown): v is CoverageEntry =>
	isRecord(v) && isString(v.chatId) && isString(v.fp) && typeof v.tokens === "number" && isString(v.foldedAt);

// ─── the port implementation ────────────────────────────────────────────────

/** The adapter over one project's graph directory. Stateless: every call
 *  reads or writes the files fresh, so two instances over the same paths
 *  behave as one. */
export function createGraphStore(paths: GraphPaths): GraphStore {
	const { ledgers, format } = paths;
	return {
		appendNode(node: GraphNode): void {
			appendLine(ledgers.nodes, node, format);
		},
		/** Raw node lines in append order. A node id may appear on more than
		 *  one line (a later session's LINK-append: phrasings + provenance); the
		 *  derivation (core/graph.ts getGraph) merges lines by id. */
		readNodes(): GraphNode[] {
			return readValid(ledgers.nodes, isGraphNode, format);
		},

		/** Append one chain ASSERTION; readers merge lines by (premises,
		 *  conclusion). */
		appendChain(assertion: GraphChain): void {
			appendLine(ledgers.chains, assertion, format);
		},
		readChains(): GraphChain[] {
			return readValid(ledgers.chains, isGraphChain, format);
		},

		appendCheckpoint(checkpoint: SessionCheckpoint): void {
			appendLine(ledgers.sessions, checkpoint, format);
		},
		readCheckpoints(): SessionCheckpoint[] {
			return readValid(ledgers.sessions, isCheckpoint, format);
		},

		appendCoverage(entry: CoverageEntry): void {
			appendLine(ledgers.coverage, entry, format);
		},
		readCoverage(): CoverageEntry[] {
			return readValid(ledgers.coverage, isCoverageEntry, format);
		},

		// ── imported-notes bookkeeping (sources.json — a JSON map) ──

		/** Upsert: keeps the existing record's usage log when re-importing. */
		upsertSource(source: NotesSource): void {
			const all = readSourceMap(paths);
			const prev = all[source.id];
			all[source.id] = prev ? { ...source, extractions: prev.extractions } : source;
			writeSourceMap(paths, all);
		},
		readSources(): NotesSource[] {
			return Object.values(readSourceMap(paths));
		},
		deleteSources(ids: ReadonlySet<string>): number {
			if (ids.size === 0) return 0;
			const all = readSourceMap(paths);
			let removed = 0;
			for (const id of ids) if (Object.hasOwn(all, id)) { delete all[id]; removed++; }
			if (removed === 0) return 0;
			writeFileAtomicSync(paths.sources, JSON.stringify(all, null, "\t"));
			removeLeftoverTemps(paths.sources); // crash leftovers would still hold the deleted sources
			return removed;
		},
		/** Idempotent per startedAt — same discipline as chats.appendExtractionUsage. */
		appendSourceUsage(id: string, entry: ExtractionRunUsage): void {
			const all = readSourceMap(paths);
			const source = all[id];
			if (!source) return; // no such source — nothing to bill against
			source.extractions = source.extractions?.some((r) => r.startedAt === entry.startedAt)
				? source.extractions
				: [...(source.extractions ?? []), entry];
			writeSourceMap(paths, all);
		},

		// ── the layout ledger (positions.json — a JSON map) ──
		readPositions(): Record<string, Position> {
			return readPositionMap(paths.positions);
		},
		writePositions(positions: Record<string, Position>): void {
			writePositionMap(paths.positions, positions);
		},

		/** THE DESTRUCTIVE SEAM (wave 6 session deletion): atomic full-content
		 *  replacement per provided ledger (atomic-write.ts: crashes mid-write
		 *  leave the original ledger and orphan .tmp-* files, never torn
		 *  ledger). Empty arrays write an empty file — a purged ledger reads
		 *  as "nothing yet", same as never-emitted. */
		rewriteLedgers(next: {
			nodes?: GraphNode[];
			chains?: GraphChain[];
			coverage?: CoverageEntry[];
			checkpoints?: SessionCheckpoint[];
		}): void {
			const files = {
				nodes: ledgers.nodes,
				chains: ledgers.chains,
				coverage: ledgers.coverage,
				checkpoints: ledgers.sessions,
			} as const;
			for (const [key, records] of Object.entries(next) as [keyof typeof files, unknown[]][]) {
				const file = files[key];
				fs.mkdirSync(path.dirname(file), { recursive: true });
				// JSONL: one record per line, trailing newline — the reader
				// must see exactly what appendLine would have written.
				const body = records.map((record) => JSON.stringify(record)).join("\n") + (records.length > 0 ? "\n" : "");
				writeFileAtomicSync(file, body);
				removeLeftoverTemps(file); // crash leftovers would still hold the purged records
			}
		},
	};
}

/** positions.json — { positions, updatedAt }. Read-modify-write, NOT
 *  append-only: the settle is a full-graph computation, so it replaces the
 *  whole map. The updatedAt stamp exists for future live-physics conflict
 *  handling (a browser commit must be able to detect "the graph changed
 *  underneath me"); reads just return the map. */
function readPositionMap(file: string): Record<string, Position> {
	let raw: string;
	try {
		raw = fs.readFileSync(file, "utf-8");
	} catch {
		return {}; // no ledger yet — nothing has ever settled
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!isRecord(parsed) || !isRecord(parsed.positions)) return {};
		const out: Record<string, Position> = {};
		for (const [id, value] of Object.entries(parsed.positions)) {
			if (isPosition(value)) out[id] = { x: value.x, y: value.y };
		}
		return out;
	} catch {
		return {};
	}
}

function writePositionMap(file: string, positions: Record<string, Position>): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	writeFileAtomicSync(file, JSON.stringify({ positions, updatedAt: new Date().toISOString() }, null, "\t"));
}

const isPosition = (v: unknown): v is Position =>
	isRecord(v) && typeof v.x === "number" && Number.isFinite(v.x) && typeof v.y === "number" && Number.isFinite(v.y);

/** sources.json — { id: NotesSource }. Read-modify-write, NOT append-only:
 *  the usage log lives inside the record (like a chat's JSON file). */
function readSourceMap(paths: GraphPaths): Record<string, NotesSource> {
	assertGraphFormat(paths.format); // honest refusal on a newer-stamped data dir
	let raw: string;
	try {
		raw = fs.readFileSync(paths.sources, "utf-8");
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

function writeSourceMap(paths: GraphPaths, map: Record<string, NotesSource>): void {
	fs.mkdirSync(path.dirname(paths.sources), { recursive: true });
	ensureGraphFormat(paths.format); // the lazy format stamp (graph-format.ts)
	writeFileAtomicSync(paths.sources, JSON.stringify(map, null, "\t"), { allowInPlaceFallback: true });
}

// ─── one-way purges at adapter load: dead ledgers are exactly the confusion
// the cleanup removes (owner doctrine — nothing reads them, nothing writes
// them, a stale file lying around is a lie). Only the default project's
// directory can hold them: every other project's graph postdates them. ──────
{
	const graphDir = graphPaths(DEFAULT_PROJECT_ID).dir;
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
