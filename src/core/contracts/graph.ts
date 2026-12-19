/**
 * Knowledge-graph contracts — nodes, ledgers, extraction findings
 *
 * The minimal implementation of the graph vision (docs/archive/vision.md §1, the
 * 2026-09-02 redesign): every node is a TRUE proposition; edges are follows
 * (derivable) and supports (grounds without entailing); provenance is
 * message-granular; extraction is free-form and post-hoc, fully decoupled
 * from the session's plan tree. The graph is an extraction of the reasoning
 * chains from all teaching sessions (and imported notes) — NOTHING else:
 * no quiz outcomes, no understanding assessments (2026-09-27 cleanup).
 * Anything not
 * yet decided (the state model, strength derivation, selection strategies) is deliberately NOT here — transitional
 * stubs carry the renderer until those land.
 *
 * Part of the domain-split contracts (src/core/contracts/): each domain file
 * is owned outright by its stream — cross-domain schema changes go through
 * master. Pure types + protocol docs + tiny pure helpers. See docs/archive/vision.md.
 */
// ─── Knowledge graph (vision §1 — global, cross-session) ────────────────────

import type { CallUsage, ExtractionRunUsage } from "./chat.ts";

/** Directed relation derived from stored reasoning chains, not an independent
 * ledger record. Canvas edges connect a single premise directly to its
 * conclusion, or multiple premises through a derived implication node.
 * Logical edges connect proposition premises directly to conclusions. */
export interface GraphEdge {
	from: string;
	to: string;
}

/** Stored argument whose premises jointly entail its conclusion. Independent
 * arguments remain separate chains even when their conclusion is shared.
 * Multi-premise chains produce a derived implication node with the chain's
 * arg_ ID; single-premise chains render as direct arrows. Removing a
 * proposition cascades to chains referencing it. */
export interface GraphChain {
	/** "arg_" + nanoid-like (store-assigned, the node-minting pattern). */
	id: string;
	/** Node ids of the argument's premises — at least one, jointly
	 *  sufficient. Extractor-local at the wire; node ids after resolution. */
	premises: string[];
	/** The node id the premises jointly imply. */
	conclusion: string;
	/** Every (chat, message) point where this argument was asserted —
	 *  unioned across assertion lines at read time. */
	provenance: ProvenancePoint[];
	createdAt: string;
}

/** Counts merged into graph ledgers by one extraction run, also saved with
 * extraction usage. Older usage records may omit chains and carry edge counts
 * instead; current merges write chain counts. */
export interface EmissionStats {
	/** New graph nodes appended. */
	nodes: number;
	/** New reasoning chains appended. */
	chains?: number;
	/** Chains removed by simplification during this merge, separate from new
	 * appends counted in chains. Omitted when none are removed; records without
	 * this field contribute zero removals. */
	droppedChains?: number;
}

/** Source location for a proposition or reasoning-chain assertion. A message
 * ID anchors to a native transcript passage; chat-level and imported-file
 * provenance can omit that anchor by using an empty messageId. */
export interface ProvenancePoint {
	/** The chat this point anchors to — or a notes source id ("src_…"):
	 *  imports carry no message anchors (provenance is the file itself,
	 *  recorded through the mapping line + the source record). */
	chatId: string;
	messageId: string;
}

/** Imported notes source processed by the extractor → auditor → merger pipeline.
 * Provenance identifies the file rather than a chat message, and the source
 * owns its extraction usage log. IDs are src_ plus a deterministic file-path
 * hash, so re-importing the same path uses the same source identity. */
export interface NotesSource {
	id: string;
	filePath: string;
	/** ISO — when this file was imported (the checkpoint's foldedAt). */
	importedAt: string;
	/** Legacy content fingerprint. Accepted when reading old records, but
	 * ignored: every explicit notes import processes the whole file. New
	 * imports do not compute or write this field. No migration is needed. */
	contentFp?: string;
	/** The run's usage log — same append-only discipline as
	 *  ChatRecord.extractions, idempotent per startedAt. */
	extractions?: ExtractionRunUsage[];
}

/** What one cluster-naming refresh did — the namer's ClusterRefreshStats,
 *  contract-shaped so the agent layer needs no contracts import.
 *  Structural twins stay interchangeable. */
export interface NamingRunStats {
	/** Communities the current graph divides into (all sizes). */
	detected: number;
	/** Communities that kept a label via core-survival. */
	claimed: number;
	/** Communities sent to the namer (unnamed, size >= MIN_CLUSTER_SIZE). */
	named: number;
	/** Labeling records actually appended (idempotent dedupe may shrink). */
	appended: number;
}

/** The graph-family format version this build writes and understands
 *  (the format.json sidecar — src/store/graph-format.ts). */
export const CURRENT_GRAPH_FORMAT_VERSION = 1;


export interface GraphNode {
	/** Opaque stable id, store-assigned: "n_" + nanoid-like. */
	id: string;
	/** A very short label for the node — a compact handle like a glossary
	 *  headword ("Will to power", "Divine command theory"): what the graph
	 *  shows at a glance. Presentational only — not unique, not an identity
	 *  key, never precise: the statement carries the precision. Set at
	 *  creation (first line defines); a link-append never changes it. */
	name: string;
	/** The minimal proposition — one true, self-contained statement, at
	 *  full precision. The IDENTITY ANCHOR: the auditor recognizes a
	 *  re-encounter by judgment against this (link-or-create), not by
	 *  string matching. Shown in the detail card; the canvas label is the
	 *  name. */
	statement: string;
	/** Verbatim phrasings sessions used for this proposition (the identity
	 *  audit trail — how the world said what the node says). */
	aliases: string[];
	createdAt: string;
	/** Every (chat, message) point where this proposition came up. */
	provenance: ProvenancePoint[];
}

/** sessions.jsonl line — the emission checkpoint for one chat (which chats
 *  have been folded, and through which updatedAt — never fold twice). */
export interface SessionCheckpoint {
	chatId: string;
	/** The chat record's `updatedAt` at the time of the fold. */
	foldedAt: string;
}

/** coverage.jsonl entry marking one extracted message by its extraction-view
 * fingerprint. Uncovered content is derived by comparing current fingerprints;
 * an answer changing a question's view reopens only that message. Chat
 * extraction records message coverage; notes imports use source checkpoints. */
export interface CoverageEntry {
	chatId: string;
	/** sha256 of the message's view lines — "covered" means exactly this. */
	fp: string;
	/** chars/4 estimate of the message's view — display + budgeting. */
	tokens: number;
	/** ISO — when this message's last extraction run merged. */
	foldedAt: string;
}

/**
 * Store format (src/store/graph.ts): JSONL ledgers at config.LEDGER_FILES
 * (nodes/chains/sessions), all append-only. Edges are NEVER stored — the
 * derived view (implication nodes + untyped arrows) is rebuilt from chains
 * on every read (chains-primary, owner 2026-09-30).
 *
 *   nodes.jsonl    one line per node — the FIRST line for an id defines
 *                  name/statement/createdAt; later lines for the
 *                  same id are link-appends (a session's re-encounter):
 *                  their statements/aliases join `aliases`, their
 *                  provenance unions; the name stays the first line's.
 *                  getGraph merges by id.
 *   chains.jsonl   one line per chain ASSERTION; readers merge by
 *                  (premises, conclusion), unioning provenance — the
 *                  first line's arg_ id is the chain's identity.
 *
 * The derived graph is rebuilt by reading the ledgers — store events,
 * derive state. sessions.jsonl is the extraction checkpoint: which chats
 * the extraction pipeline has processed, and through which updatedAt
 * (never extract the same turns twice).
 *
 * The EXTRACTION PIPELINE is the sole graph writer (extractor → auditor →
 * merger), tree-blind and post-hoc (2026-09-27 cleanup — clear separation
 * of work): the extractor is the ONLY stage that sees the raw source
 * (whole session as readable markdown, or raw notes) and extracts the
 * reasoning chains — propositions (lonely relevant ones included) plus
 * follows/supports edges; the auditor NEVER sees
 * the source — its job is preparing the merge: identity verdicts
 * (link-or-create, merging equivalent forms of the same proposition) via
 * graph-exploration tools (find / list_sessions / list_propositions), and
 * it may draw BRIDGING edges from existing graph nodes to the new
 * propositions; the merger (core/graph.ts, deterministic) applies the
 * verdicts and appends. Quiz events and understanding observations are
 * GONE — the pipeline is the only session→graph bridge, and it carries
 * propositions + edges, nothing else.
 */

// ─── Extraction findings (extractor output → audit → merger input) ───────────

/** One proposed proposition — a node candidate (or a re-encounter of one). */
export interface ExtractedProposition {
	/** Extractor-local id ("p1", …) referenced by edges. */
	id: string;
	/** A very short label — a few words, a compact handle like a glossary
	 *  headword. Not a sentence, needn't be unique or self-contained: the
	 *  statement carries the precision. Becomes the node's name on create;
	 *  on link, the existing node keeps its name. */
	name: string;
	/** The minimal proposition — a true, self-contained, world-facing
	 *  statement, at full precision. No learner / teacher / session
	 *  references: misconceptions are stated as the true correction, and
	 *  wrongness is never recorded in the graph (2026-09-27: the event
	 *  ledger is gone). */
	statement: string;
	/** Verbatim phrasings the session used. */
	aliases: string[];
	/* Submit-schema slim (owner, 2026-09-28): `messages` and `evidence`
	 * are GONE. The verbatim-quote fields were never persisted and weak
	 * models burned their retries on them ("propositions.0: must be
	 * object" — the stringified-payload collapse). The extractor reports
	 * propositions + structure, nothing else. */
	/** OPTIONAL, SESSION PATH ONLY (owner, 2026-10-13): the message id of
	 *  the ONE teacher passage this proposition came from — the extractor
	 *  copies it from the view's "TEACHER [id]" label (core/coverage.ts
	 *  messageViewLines) and the submit seam validates it against the
	 *  CURRENT batch. The merger stamps it into the node's provenance
	 *  point {chatId, messageId} (new nodes AND link-appends); chains
	 *  stay chat-level. Notes imports and legacy/core callers have none:
	 *  undefined → messageId "" (chat-level), so NO persisted shape or
	 *  format version changes (GraphNode / ProvenancePoint untouched). */
	messageId?: string;
}

/** One proposed argument (extractor redesign, 2026-09-30). Endpoints are
 *  extractor-local proposition ids ("p1", …) — the extractor is the ONLY
 *  stage that ever proposes chains; the merger resolves them to node ids. */
export interface ExtractedChain {
	/** Proposition ids that JOINTLY entail the conclusion. */
	premises: string[];
	/** The proposition id the premises jointly imply. */
	conclusion: string;
}

/** The extractor's output shape: the raw reasoning chains. */
export interface SessionFindings {
	propositions: ExtractedProposition[];
	chains: ExtractedChain[];
}

/** One identity verdict: the extractor's local proposition id → the
 *  EXISTING graph node that proposition IS. On link, the session's
 *  phrasings (statement, aliases) join the node's aliases and the
 *  provenance unions. EQUIVALENCE BIAS (2026-09-27): paraphrases,
 *  rewordings, and compressions of the same claim MERGE — do not create
 *  a duplicate because the wording differs. Only genuinely distinct
 *  propositions stay apart. */
export interface IdentityLink {
	id: string;
	linkTo: string;
}

/** The auditor's output — VERDICTS ONLY (owner, 2026-09-28): the auditor
 *  never alters the extractor's findings, so it does not restate them;
 *  the deterministic merger joins findings + verdicts. `links` = the
 *  identity verdicts (local id ⇄ existing node) — the auditor's ENTIRE
 *  deliverable (owner, 2026-09-28 evening: the edges argument is GONE —
 *  the auditor never mints edges; the graph connects across sources
 *  solely through identified equivalences). No drop channel — the
 *  auditor never rejects; the extractor is fully trusted (2026-09-27). */
export interface AuditVerdicts {
	links: IdentityLink[];
}

/** Rendered cluster in a graph snapshot. Members are proposition node IDs;
 * hull geometry is derived from their positions at render time. */
export interface Cluster {
	/** The labeling record id when claimed; unlabeled clusters still
	 * appear (hull, no name) with a member-hash id. */
	id: string;
	/** null until the naming call has minted/claimed a labeling. */
	label: string | null;
	/** Node ids, sorted. Hull + centroid are renderer concerns. */
	members: string[];
}

/** Graph projection containing stored propositions/chains and derived rendering,
 * layout and provenance data. Derived arrows/junctions are not stored arguments. */
export interface GraphSnapshot {
	/** Canvas nodes: propositions plus derived implication nodes for multi-premise
	 * chains. Each implication node uses its chain's ID. */
	nodes: GraphNode[];
	/** The STORED proposition nodes alone (no derived implication nodes)
	 *  — the stored truth, like `chains`: consumers that read the world
	 *  (the chain table) take this list, never the canvas image. */
	propositions: GraphNode[];
	/** Derived canvas arrows: direct premise → conclusion for single-premise
	 * chains, or premise → implication node → conclusion for multi-premise chains.
	 * Rebuilt from chains, not stored separately. */
	edges: GraphEdge[];
	/** Derived direct premise → conclusion arrows over proposition IDs only.
	 * Depth calculations use these rather than implication-node geometry. */
	logicalEdges: GraphEdge[];
	/** Derived junction linkage for each live multi-premise chain. Layout uses
	 * premise/conclusion rows to position its implication node between them. */
	impLinks: Array<{ id: string; premises: string[]; conclusion: string }>;
	/** The STORED reasoning chains (merged by (premises, conclusion) at
	 *  read): the chain table's and the practice pipeline's input — they
	 * read the truth, never the derived fan-out. */
	chains: GraphChain[];
	/** chatId → title, for every chat that touched the graph. */
	sessions: Record<string, string>;
	/** srcId → file path, for every IMPORTED NOTES file that touched the
	 *  graph (the format-agnostic front door): a static provenance entry —
	 *  the detail card shows the path as plain text, not a link. */
	fileSources: Record<string, string>;
	/** nodeId → chatIds that touched the node (click-through provenance). */
	nodeSessions: Record<string, string[]>;
	/** Birth-session communities (core/session-clusters.ts: each
	 * proposition joins the cluster of the session that birthed it —
	 * session provenance, no Louvain, no embeddings), MIN_CLUSTER_SIZE
	 * ≥ 3 as the hull presentation rule. Propositions only — implication
	 * nodes are never partitioned. Purely provenance-derived — never
	 * depends on layout. */
	clusters: Cluster[];
	/** Resting layout positions per node id, when a positions ledger
	 *  exists (core/layout.ts settle writes it). Absent on a fresh graph —
	 *  the view then falls back to its own one-shot forceAtlas2 pass. */
	positions?: Record<string, Position>;
}

/** A node's resting position in layout space (the positions ledger). */
export interface Position {
	x: number;
	y: number;
}

/** A node's resting position in the 3D view's world space (three.js
 *  Y-up) — the SEPARATE 3D ledger (config.POSITIONS_3D_FILE), written
 *  only by the 3D view (client settle + drag commits). */
export interface Position3D {
	x: number;
	y: number;
	z: number;
}

/** The auto-title's character cap (owner, 2026-10-06): long enough to
 *  stay informative in the sidebar and the top bar, short enough that a
 *  first message never reads as a paragraph. Tunable — one number, one
 *  place. */
export const TITLE_MAX_CHARS = 72;

const titleGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Derive a short chat title from the learner's first message (pure).
 *  Smart truncation (owner, 2026-10-06): the cut snaps to a word boundary
 *  AT OR UNDER the cap — a title never ends mid-word. The one exception
 *  is a single word longer than the cap (rare, but real: identifiers,
 *  URLs): it cuts at the cap, splitting the word. Whitespace collapses to
 *  single spaces first, so boundaries are always single-space boundaries.
 *  Used on chat creation; deterministic so tests can pin it. */
export function titleFromPrompt(prompt: string): string {
	const oneLine = prompt.replace(/\s+/g, " ").trim();
	if (oneLine.length <= TITLE_MAX_CHARS) return oneLine;
	// Last space among the first TITLE_MAX_CHARS characters; the cut sits
	// before it so no trailing space rides into the title.
	let cut = -1;
	for (let i = TITLE_MAX_CHARS; i > 0; i--) {
		if (oneLine[i - 1] === " ") {
			cut = i - 1;
			break;
		}
	}
	// One long word: no boundary exists under the cap — split it (owner's
	// special case). This also lands correctly when the first word exactly
	// fills the cap: cutting at the cap IS the boundary. The split keeps
	// whole characters (an emoji, a letter with its accents), never half a
	// surrogate pair; a first character already over the cap leaves nothing,
	// and "" lets the caller use its default title.
	if (cut < 0) {
		let head = "";
		for (const { segment } of titleGraphemes.segment(oneLine)) {
			if (head.length + segment.length > TITLE_MAX_CHARS) break;
			head += segment;
		}
		return head ? `${head}…` : "";
	}
	return `${oneLine.slice(0, cut)}…`;
}
