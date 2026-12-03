import type { ExtractionRunUsage } from "./chat.ts";

/** Derived from stored chains, never stored itself. */
export interface GraphEdge {
	from: string;
	to: string;
}

/** Independent arguments stay separate chains even when they share a conclusion. Removing a proposition removes its chains. */
export interface GraphChain {
	/** "arg_" + nanoid-like, store-assigned. */
	id: string;
	/** At least one, jointly sufficient. Extractor-local ids on the wire, node ids after resolution. */
	premises: string[];
	conclusion: string;
	/** Unioned across assertion lines at read time. */
	provenance: ProvenancePoint[];
	createdAt: string;
}

/** Older usage records may omit chains and carry edge counts instead. */
export interface EmissionStats {
	nodes: number;
	chains?: number;
	/** Chains removed by simplification in this merge; omitted when none. */
	droppedChains?: number;
}

export interface ProvenancePoint {
	/** A chat id, or a notes source id ("src_…") for imports. */
	chatId: string;
	/** Empty for chat-level and imported-file provenance. */
	messageId: string;
}

export interface NotesSource {
	/** "src_" + a hash of the file path, so re-importing a path keeps its identity. */
	id: string;
	filePath: string;
	/** ISO. */
	importedAt: string;
	/** Append-only, idempotent per startedAt. */
	extractions?: ExtractionRunUsage[];
}

export const CURRENT_GRAPH_FORMAT_VERSION = 1;

export interface GraphNode {
	/** "n_" + nanoid-like, store-assigned. */
	id: string;
	/** Short presentational label: not unique, not an identity key. Fixed at creation. */
	name: string;
	/** One true, self-contained proposition at full precision; the node's identity. */
	statement: string;
	aliases: string[];
	createdAt: string;
	provenance: ProvenancePoint[];
}

// A chat is never folded twice through the same updatedAt.
export interface SessionCheckpoint {
	chatId: string;
	/** The chat's updatedAt at fold time. */
	foldedAt: string;
}

/** A message is uncovered when its current view fingerprint has no entry. */
export interface CoverageEntry {
	chatId: string;
	/** sha256 of the message's view lines. */
	fp: string;
	/** chars/4 estimate. */
	tokens: number;
	/** ISO. */
	foldedAt: string;
}

// Ledgers are append-only and edges are never stored: the derived view is rebuilt from chains on every read.
// The first nodes.jsonl line for an id defines name/statement/createdAt; later lines only add aliases and provenance.

export interface ExtractedProposition {
	/** Extractor-local ("p1", …). */
	id: string;
	/** Becomes the node's name on create; on link the existing name is kept. */
	name: string;
	/** No learner/teacher/session references: misconceptions are stated as the true correction. */
	statement: string;
	aliases: string[];
	/** Sessions only: the source teacher message, validated against the current batch. Absent means chat-level provenance. */
	messageId?: string;
	/** Number of the deepest entry in the field list the extractor was shown. Never persisted in the graph. */
	field?: string;
}

/** Endpoints are extractor-local proposition ids; the merger resolves them to node ids. */
export interface ExtractedChain {
	/** Jointly entail the conclusion. */
	premises: string[];
	conclusion: string;
}

export interface SessionFindings {
	propositions: ExtractedProposition[];
	chains: ExtractedChain[];
}

export interface IdentityLink {
	/** Extractor-local proposition id. */
	id: string;
	/** The existing node it is. */
	linkTo: string;
}

/** The auditor never alters, rejects or adds to findings; it only links identities. */
export interface AuditVerdicts {
	links: IdentityLink[];
}

export interface Cluster {
	/** The labeling record id when claimed, else a hash of the members. */
	id: string;
	/** Null until named. */
	label: string | null;
	/** Sorted. */
	members: string[];
}

export interface GraphSnapshot {
	/** Propositions plus one derived implication node per multi-premise chain (with the chain's id). */
	nodes: GraphNode[];
	/** Stored nodes only, without implication nodes. */
	propositions: GraphNode[];
	/** Canvas arrows, routed through implication nodes for multi-premise chains. */
	edges: GraphEdge[];
	/** Premise → conclusion over proposition ids only; used for depth. */
	logicalEdges: GraphEdge[];
	/** One per multi-premise chain. */
	impLinks: Array<{ id: string; premises: string[]; conclusion: string }>;
	/** Stored chains, merged by (premises, conclusion). */
	chains: GraphChain[];
	/** chatId → title. */
	sessions: Record<string, string>;
	/** Notes source id → file path. */
	fileSources: Record<string, string>;
	/** nodeId → chatIds. */
	nodeSessions: Record<string, string[]>;
	/** Propositions grouped by the session that created them; independent of layout. */
	clusters: Cluster[];
	/** Absent until a layout has been saved; the view then lays out on its own. */
	positions?: Record<string, Position>;
}

export interface Position {
	x: number;
	y: number;
}

export const TITLE_MAX_CHARS = 72;

/** Cuts at the last word boundary within the cap; a single word longer than the cap is split. */
export function titleFromPrompt(prompt: string): string {
	const oneLine = prompt.replace(/\s+/g, " ").trim();
	if (oneLine.length <= TITLE_MAX_CHARS) return oneLine;
	let cut = -1;
	for (let i = TITLE_MAX_CHARS; i > 0; i--) {
		if (oneLine[i - 1] === " ") {
			cut = i - 1;
			break;
		}
	}
	if (cut < 0) cut = TITLE_MAX_CHARS;
	return `${oneLine.slice(0, cut)}…`;
}

export interface SessionCoverage {
	totalMessages: number;
	coveredCount: number;
	uncoveredCount: number;
	coveredTokens: number;
	uncoveredTokens: number;
	/** True while a chat extraction run is registered for this session. */
	running: boolean;
	/** ISO; null before any fold. */
	lastFoldedAt: string | null;
	/** Plan order. inGraph means the step's check passed and its extraction completed. */
	steps: { slug: string; title: string; inGraph: boolean }[];
}
