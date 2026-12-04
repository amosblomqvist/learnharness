import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_PROJECT_ID, isProjectId } from "./src/core/contracts/projects.ts";

/** Repository root (this file is at <root>/config.ts). */
export const ROOT = path.dirname(fileURLToPath(import.meta.url));

/**
 * THE data-location seam (the Electron contract, 2026-09-17): LH_DATA_DIR
 * relocates every MUTABLE record — chat sessions, graph ledgers, the
 * embedding model cache — when set. The desktop shell points it at
 * userData so nothing is written inside the read-only .app bundle
 * (macOS translocation guarantees the bundle is read-only anyway).
 * Unset (plain web dev / repo work) it resolves to the repo's data/,
 * byte-for-byte as before. Read-only assets (prompts) stay ROOT-anchored
 * on purpose: they ship inside the app bundle by design.
 */
// Mutable runtime paths are not deployment assets. Turbopack analyzes each
// path-producing call independently, so derived paths need their own opt-out.
// Keep ROOT/teacherPrompt traceable: read-only shipped assets still belong.
const DATA_ROOT = process.env.LH_DATA_DIR
	? path.resolve(/* turbopackIgnore: true */ process.env.LH_DATA_DIR)
	: path.join(/* turbopackIgnore: true */ ROOT, "data");

export const PATHS = {
	root: ROOT,
	/** Teacher system prompt — the agent's instructions (src/agent/). */
	teacherPrompt: path.join(ROOT, "src", "agent", "system-prompt.md"),
	data: DATA_ROOT,
	/** Chat sessions (AI SDK UIMessage transcripts, one JSON file per chat). */
	chats: path.join(/* turbopackIgnore: true */ DATA_ROOT, "chats"),
	graph: path.join(/* turbopackIgnore: true */ DATA_ROOT, "graph"),
	/** Debug artifacts (env-gated): data/debug/provider-events/<chatId>.jsonl
	 * raw provider stream recordings (src/agent/provider-events.ts). */
	debug: path.join(/* turbopackIgnore: true */ DATA_ROOT, "debug"),
} as const;

// ─── Models ────────────────────────────────────────────────────────────────
// BYOK ALL THE WAY DOWN (owner, 2026-09-22): there are NO factory default
// models. Every engine resolves from the user's model slots (settings.json
// models section: strong/cheap/vision) over per-role/ChatSettings overrides,
// and a chain that ends empty REFUSES honestly (503 models_not_configured).
// .env stays for secrets (API keys) only. What remains here are ENGINE
// CONSTRUCTION FACTS: the thinking-level scale and the default order.

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/** Every agent role in the app. The conversation pair (prober/teacher)
 *  resolves chat.model → strong slot; background roles resolve their own
 *  override → tier slot (core/settings-resolution.ts ROLE_SLOT). */
export type ModelRole =
	| "prober"
	| "teacher"
	| "researcher"
	| "demoBuilder"
	| "visualMaker"
	| "pdfReader"
	| "extractor"
	| "auditor"
	| "sideQuestion"
	// Personal memory: the one-instruction manager (foreground, strong slot)
	// and the after-session maintenance worker (background, cheap slot).
	| "memoryManager"
	| "memoryWorker"
	// The one-shot that names a session (cheap slot, lowest thinking level).
	| "sessionTitle"
	// The helper that gives a learner a hint on an open question (cheap slot).
	| "questionAssist"
	// The teaching assistant: checks each teacher turn after it settles (cheap slot).
	| "teachingAssistant";

/**
 * The LIVE graph store (src/store/graph.ts) — owned by the app's extraction
 * pipeline. Line shapes: src/core/contracts.ts. CHAINS ARE THE STORED
 * TRUTH (owner, 2026-09-30): edges are a derived view, never stored.
 */
export const LEDGER_FILES = {
	nodes: path.join(/* turbopackIgnore: true */ PATHS.graph, "nodes.jsonl"),
	chains: path.join(/* turbopackIgnore: true */ PATHS.graph, "chains.jsonl"),
	sessions: path.join(/* turbopackIgnore: true */ PATHS.graph, "sessions.jsonl"),
	/** Per-message extraction coverage (contracts/graph.ts CoverageEntry;
	 *  the checkpoint's replacement for chat extractions — notes keep
	 *  sessions.jsonl, whole-file as they are). */
	coverage: path.join(/* turbopackIgnore: true */ PATHS.graph, "coverage.jsonl"),
} as const;

/**
 * Notes-import bookkeeping (NOT a ledger): one JSON map, src-id → NotesSource
 * record (contracts/graph.ts) — the file path + import time + the run's usage
 * log. Read-modify-write like a chat file, not append-only like the ledgers.
 */
export const SOURCES_FILE = path.join(/* turbopackIgnore: true */ PATHS.graph, "sources.json");
/** Presentation-only source names/folder placement; never extraction identity. */
export const SOURCE_ORGANIZATION_FILE = path.join(/* turbopackIgnore: true */ PATHS.graph, "source-organization.json");
/** The layout ledger (read-modify-write like sources.json): nodeId →
 *  {x,y} resting positions from the incremental settle (core/layout.ts).
 *  Carries an updatedAt stamp for future live-physics conflict handling. */
export const POSITIONS_FILE = path.join(/* turbopackIgnore: true */ PATHS.graph, "positions.json");

/**
 * Graph render settings (the settings-panel controls): one small JSON blob,
 * read-modify-write. Shared shape/sanitizer: src/core/render-settings.ts.
 */
export const RENDER_SETTINGS_FILE = path.join(/* turbopackIgnore: true */ PATHS.graph, "render-settings.json");

/** The graph-family FORMAT STAMP sidecar (schema-versioning wave,
 *  2026-10-10): one version for the whole family — the four JSONL ledgers,
 *  sources.json, render-settings.json. LAZY v1: absent = v1; the first
 *  graph-family write creates it. positions.json is REBUILDABLE and rides
 *  along unversioned by design (owner ruling). */
export const GRAPH_FORMAT_FILE = path.join(/* turbopackIgnore: true */ PATHS.graph, "format.json");

/**
 * Projects (src/core/contracts/projects.ts): the registry file, and the
 * directory holding every non-default project's own data
 * (data/projects/<id>/graph). The default project keeps data/graph, so the
 * constants above are the default project's graph files.
 */
export const PROJECTS_FILE = path.join(/* turbopackIgnore: true */ DATA_ROOT, "projects.json");
export const PROJECTS_DIR = path.join(/* turbopackIgnore: true */ DATA_ROOT, "projects");

/** One project's graph files — the same family as the constants above. */
export interface GraphPaths {
	dir: string;
	ledgers: { nodes: string; chains: string; sessions: string; coverage: string };
	sources: string;
	sourceOrganization: string;
	positions: string;
	format: string;
}

/** A project's own directory (data/projects/<id>); the default project has
 *  none — its data predates projects and stays where it was. */
export function projectDir(projectId: string): string {
	if (!isProjectId(projectId) || projectId === DEFAULT_PROJECT_ID) throw new Error(`No project directory for: ${projectId}`);
	return path.join(/* turbopackIgnore: true */ PROJECTS_DIR, projectId);
}

/** Where a project's graph lives: data/graph for the default project,
 *  data/projects/<id>/graph for the others. The id names a directory, so
 *  anything that is not a valid project id throws before a path is built. */
export function graphPaths(projectId: string): GraphPaths {
	if (!isProjectId(projectId)) throw new Error(`Invalid project id: ${projectId}`);
	const dir = projectId === DEFAULT_PROJECT_ID
		? PATHS.graph
		: path.join(/* turbopackIgnore: true */ projectDir(projectId), "graph");
	return {
		dir,
		ledgers: {
			nodes: path.join(/* turbopackIgnore: true */ dir, "nodes.jsonl"),
			chains: path.join(/* turbopackIgnore: true */ dir, "chains.jsonl"),
			sessions: path.join(/* turbopackIgnore: true */ dir, "sessions.jsonl"),
			coverage: path.join(/* turbopackIgnore: true */ dir, "coverage.jsonl"),
		},
		sources: path.join(/* turbopackIgnore: true */ dir, "sources.json"),
		sourceOrganization: path.join(/* turbopackIgnore: true */ dir, "source-organization.json"),
		positions: path.join(/* turbopackIgnore: true */ dir, "positions.json"),
		format: path.join(/* turbopackIgnore: true */ dir, "format.json"),
	};
}

/**
 * Personal memory (src/core/memory.ts): the learner's Profile and topics in
 * one JSON file, read-modify-write, plus an append-only usage log for the
 * memory agents that run outside any session transcript.
 */
export const MEMORY_DIR = path.join(/* turbopackIgnore: true */ DATA_ROOT, "memory");
export const MEMORY_FILE = path.join(/* turbopackIgnore: true */ MEMORY_DIR, "memory.json");
export const MEMORY_USAGE_FILE = path.join(/* turbopackIgnore: true */ MEMORY_DIR, "usage.jsonl");

/**
 * THE USER SETTINGS RECORD (settings-storage wave, 2026-09-19): one
 * versioned, DELTA-shaped JSON blob at the data-dir seam holding every
 * non-secret product preference — general, agent (background
 * model/thinking overrides + tool toggles + prompt-override switches),
 * appearance, graph. Explicit user choices only: ABSENT keys resolve to the
 * factory defaults compiled into src/core/settings.ts (FACTORY_SETTINGS), so
 * a software update that adds a knob (new tool, new role, new appearance
 * field) needs no migration — old records simply lack the new keys. The
 * version field is a PRIVATE schema counter for breaking shape changes
 * only (field renamed/meaning changed), unrelated to the app release
 * version. Secrets (API keys, login tokens) NEVER live here — auth.json /
 * .env.local keep that role. (The `chat` default-settings section died
 * with per-session models, owner 2026-09-28 — sessions own their model
 * from birth, stamped from the strong slot.)
 */
export const SETTINGS_FILE = path.join(/* turbopackIgnore: true */ DATA_ROOT, "settings.json");

/**
 * User prompt-override files (settings-storage wave, 2026-09-19): the
 * per-segment system-prompt overrides mirroring the SOURCE layout
 * (src/agent/prompts/) — the shared base as prompts/system-prompt.md,
 * fragments as prompts/teacher/<file> / prompts/prober/<file>. File
 * PRESENCE alone is not the override: settings.json's agent.prompts map
 * (segmentPath → boolean) is the explicit switch, so a user can keep a
 * customized file on disk but run the source default to compare. The
 * segment list itself is ALWAYS derived from source at runtime (the
 * loader in src/store/prompt-overrides.ts) — code updates that add,
 * remove, or reorder fragments adapt automatically; an override keyed to
 * a vanished segment stops composing but stays on disk.
 */
export const PROMPTS_OVERRIDE_DIR = path.join(/* turbopackIgnore: true */ DATA_ROOT, "prompts");

/**
 * Imported custom themes (theme wave, 2026-11-04): one `<id>.json` per
 * theme (core/themes.ts ThemeFile shape), written by POST /api/themes and
 * listed beside the built-in presets. The settings record names the
 * active one by id (appearance.theme).
 */
export const THEMES_DIR = path.join(/* turbopackIgnore: true */ DATA_ROOT, "themes");

/**
 * THE AUTH/KEY STORE (auth-keys wave, 2026-09-19): BYOK provider keys in a
 * flat {VAR: value} JSON map — the SAME file the Electron app has always
 * hand-edited (owner decision: option A, zero migration). Desktop main.cjs
 * passes LH_AUTH_FILE pointing at userData/auth.json (mode 0600); in dev
 * (no Electron) the default is the repo-root auth.json (gitignored, same
 * pattern as .env.local — a worktree may symlink it to the master copy).
 * The SERVER reads/writes this file directly at call time (no restart to
 * change a key); it reflects the values into process.env at boot with
 * FILL-GAP precedence — real environment variables (incl. .env.local in
 * dev) always win (src/server/keys.ts). Hand-edits still work: the file is
 * re-read from disk on every API access. Secrets NEVER go in settings.json
 * — this file keeps that role, alongside .env.local.
 */
export const AUTH_FILE = process.env.LH_AUTH_FILE
	? path.resolve(/* turbopackIgnore: true */ process.env.LH_AUTH_FILE)
	: path.join(/* turbopackIgnore: true */ ROOT, "auth.json");
