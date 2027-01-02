import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_WORKSPACE_ID } from "./src/core/workspaces.ts";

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
 *
 * WORKSPACES (Phase 1): the env values are captured ONCE at module load as
 * BASE_DATA_ROOT / BASE_AUTH_FILE — the "default" workspace and the anchor
 * every other workspace hangs off. The ACTIVE workspace is runtime state on
 * globalThis (below): server code resolves paths per operation through the
 * get* functions (or the dynamic PATHS/LEDGER_FILES getters), never through
 * a module-load string, so switching workspaces needs no module reload.
 * The top-level string exports (SETTINGS_FILE, AUTH_FILE, …) keep their
 * frozen BASE values for backward compatibility — new code must call the
 * getters instead.
 */
// Mutable runtime paths are not deployment assets. Turbopack analyzes each
// path-producing call independently, so derived paths need their own opt-out.
// Keep ROOT/teacherPrompt traceable: read-only shipped assets still belong.
const BASE_DATA_ROOT = process.env.LH_DATA_DIR
	? path.resolve(/* turbopackIgnore: true */ process.env.LH_DATA_DIR)
	: path.join(/* turbopackIgnore: true */ ROOT, "data");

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
const BASE_AUTH_FILE = process.env.LH_AUTH_FILE
	? path.resolve(/* turbopackIgnore: true */ process.env.LH_AUTH_FILE)
	: path.join(/* turbopackIgnore: true */ ROOT, "auth.json");

// ─── Active-workspace runtime state ──────────────────────────────────────────
// globalThis-backed (the events-bus idiom): every Next module entry — and
// every separately compiled route bundle — shares ONE active workspace, so
// a switch lands everywhere at once. `epoch` increments on an explicit
// bump (setActiveWorkspaceRuntime with bumpEpoch) so caches keyed to the
// workspace can invalidate instead of guessing.

interface LhWorkspaceRuntime {
	activeId: string;
	dataDir: string;
	authFile: string;
	epoch: number;
}

const workspaceHost = globalThis as typeof globalThis & { __lhWorkspaceRuntime?: LhWorkspaceRuntime };

function workspaceRuntime(): LhWorkspaceRuntime {
	return (workspaceHost.__lhWorkspaceRuntime ??= {
		activeId: DEFAULT_WORKSPACE_ID,
		dataDir: BASE_DATA_ROOT,
		authFile: BASE_AUTH_FILE,
		epoch: 0,
	});
}

/** The base data root the env seam resolved at load (LH_DATA_DIR or repo
 *  data/). The default workspace's data dir; non-default workspaces live
 *  under it (workspaces/<id>/). Always the BASE value, never the active
 *  workspace's. */
export function getBaseDataDir(): string {
	return BASE_DATA_ROOT;
}

/** The base auth file the env seam resolved at load (LH_AUTH_FILE or repo
 *  auth.json). Shared-auth workspaces use it; isolated ones get their own
 *  auth.json inside their data directory. */
export function getBaseAuthFile(): string {
	return BASE_AUTH_FILE;
}

/** Where installed plugin PACKAGES live: always <base>/plugins, shared by
 *  every workspace (plugin code is not per-workspace data). */
export function getSharedPluginsDir(): string {
	return path.join(/* turbopackIgnore: true */ BASE_DATA_ROOT, "plugins");
}

export function getActiveWorkspaceId(): string {
	return workspaceRuntime().activeId;
}

/** The active workspace's data directory — THE path every mutable record
 *  resolves under. For "default" this is BASE_DATA_ROOT (byte-for-byte the
 *  pre-workspaces layout). */
export function getActiveDataDir(): string {
	return workspaceRuntime().dataDir;
}

/** The active workspace's auth file: the base file for shared-auth
 *  workspaces, the workspace-local auth.json for isolated ones. */
export function getActiveAuthFile(): string {
	return workspaceRuntime().authFile;
}

/** The plugin enable/state record for the active workspace
 *  (<activeDataDir>/plugins-state.json). */
export function getActivePluginStateFile(): string {
	return path.join(/* turbopackIgnore: true */ getActiveDataDir(), "plugins-state.json");
}

/** Core-plugin DATA for the active workspace (<activeDataDir>/core-plugin-data). */
export function getActiveCorePluginDataDir(): string {
	return path.join(/* turbopackIgnore: true */ getActiveDataDir(), "core-plugin-data");
}

/** Where COMMUNITY plugin data directories live for the active workspace.
 *  For "default" this is <base>/plugins — the historic plugins/<id>/data
 *  layout, 100% backward-compatible. Non-default workspaces get
 *  <activeDataDir>/plugin-data/<id>/data, so plugin data never leaks
 *  across workspaces while installed plugin code stays shared. */
export function getActiveCommunityPluginDataRoot(): string {
	return getActiveWorkspaceId() === DEFAULT_WORKSPACE_ID
		? path.join(/* turbopackIgnore: true */ BASE_DATA_ROOT, "plugins")
		: path.join(/* turbopackIgnore: true */ getActiveDataDir(), "plugin-data");
}

export function getWorkspaceEpoch(): number {
	return workspaceRuntime().epoch;
}

/** Point the process at another workspace (Phase 2's switch): replaces the
 *  active id/data dir/auth file and, when `bumpEpoch` is set, increments the
 *  epoch. Returns the resulting epoch. Callers switch at a quiescent point
 *  (no turn/job mid-write) — this only repoints future path resolution. */
export function setActiveWorkspaceRuntime(next: {
	activeId: string;
	dataDir: string;
	authFile: string;
	bumpEpoch?: boolean;
}): number {
	const runtime = workspaceRuntime();
	runtime.activeId = next.activeId;
	runtime.dataDir = path.resolve(/* turbopackIgnore: true */ next.dataDir);
	runtime.authFile = path.resolve(/* turbopackIgnore: true */ next.authFile);
	if (next.bumpEpoch) runtime.epoch += 1;
	return runtime.epoch;
}

export const PATHS = {
	root: ROOT,
	/** Teacher system prompt — the agent's instructions (src/agent/). */
	teacherPrompt: path.join(ROOT, "src", "agent", "system-prompt.md"),
	/** The ACTIVE workspace's data directory (see getActiveDataDir). */
	get data(): string {
		return getActiveDataDir();
	},
	/** Chat sessions (AI SDK UIMessage transcripts, one JSON file per chat). */
	get chats(): string {
		return path.join(/* turbopackIgnore: true */ getActiveDataDir(), "chats");
	},
	get graph(): string {
		return path.join(/* turbopackIgnore: true */ getActiveDataDir(), "graph");
	},
	/** Debug artifacts (env-gated): data/debug/provider-events/<chatId>.jsonl
	 * raw provider stream recordings (src/agent/provider-events.ts). */
	get debug(): string {
		return path.join(/* turbopackIgnore: true */ getActiveDataDir(), "debug");
	},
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
	| "sideQuestion";

/**
 * The LIVE graph store (src/store/graph.ts) — owned by the app's extraction
 * pipeline. Line shapes: src/core/contracts.ts. CHAINS ARE THE STORED
 * TRUTH (owner, 2026-09-30): edges are a derived view, never stored.
 * Dynamic getters: every read reflects the ACTIVE workspace's graph dir.
 */
export const LEDGER_FILES = {
	get nodes(): string {
		return path.join(/* turbopackIgnore: true */ getActiveDataDir(), "graph", "nodes.jsonl");
	},
	get chains(): string {
		return path.join(/* turbopackIgnore: true */ getActiveDataDir(), "graph", "chains.jsonl");
	},
	get sessions(): string {
		return path.join(/* turbopackIgnore: true */ getActiveDataDir(), "graph", "sessions.jsonl");
	},
	/** Per-message extraction coverage (contracts/graph.ts CoverageEntry;
	 *  the checkpoint's replacement for chat extractions — notes keep
	 *  sessions.jsonl, whole-file as they are). */
	get coverage(): string {
		return path.join(/* turbopackIgnore: true */ getActiveDataDir(), "graph", "coverage.jsonl");
	},
} as const;

/**
 * Notes-import bookkeeping (NOT a ledger): one JSON map, src-id → NotesSource
 * record (contracts/graph.ts) — the file path + import time + the run's usage
 * log. Read-modify-write like a chat file, not append-only like the ledgers.
 * The get* form resolves the ACTIVE workspace; the frozen const keeps the
 * base value for backward compatibility.
 */
export const SOURCES_FILE = path.join(/* turbopackIgnore: true */ BASE_DATA_ROOT, "graph", "sources.json");
export function getSourcesFile(): string {
	return path.join(/* turbopackIgnore: true */ getActiveDataDir(), "graph", "sources.json");
}
/** Presentation-only source names/folder placement; never extraction identity. */
export const SOURCE_ORGANIZATION_FILE = path.join(/* turbopackIgnore: true */ BASE_DATA_ROOT, "graph", "source-organization.json");
export function getSourceOrganizationFile(): string {
	return path.join(/* turbopackIgnore: true */ getActiveDataDir(), "graph", "source-organization.json");
}
/** The layout ledger (read-modify-write like sources.json): nodeId →
 *  {x,y} resting positions from the incremental settle (core/layout.ts).
 *  Carries an updatedAt stamp for future live-physics conflict handling. */
export const POSITIONS_FILE = path.join(/* turbopackIgnore: true */ BASE_DATA_ROOT, "graph", "positions.json");
export function getPositionsFile(): string {
	return path.join(/* turbopackIgnore: true */ getActiveDataDir(), "graph", "positions.json");
}

/**
 * Graph render settings (the settings-panel controls): one small JSON blob,
 * read-modify-write. Shared shape/sanitizer: src/core/render-settings.ts.
 */
export const RENDER_SETTINGS_FILE = path.join(/* turbopackIgnore: true */ BASE_DATA_ROOT, "graph", "render-settings.json");
export function getRenderSettingsFile(): string {
	return path.join(/* turbopackIgnore: true */ getActiveDataDir(), "graph", "render-settings.json");
}

/** The graph-family FORMAT STAMP sidecar (schema-versioning wave,
 *  2026-10-10): one version for the whole family — the four JSONL ledgers,
 *  sources.json, render-settings.json. LAZY v1: absent = v1; the first
 *  graph-family write creates it. positions.json is REBUILDABLE and rides
 *  along unversioned by design (owner ruling). */
export const GRAPH_FORMAT_FILE = path.join(/* turbopackIgnore: true */ BASE_DATA_ROOT, "graph", "format.json");
export function getGraphFormatFile(): string {
	return path.join(/* turbopackIgnore: true */ getActiveDataDir(), "graph", "format.json");
}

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
export const SETTINGS_FILE = path.join(/* turbopackIgnore: true */ BASE_DATA_ROOT, "settings.json");
export function getSettingsFile(): string {
	return path.join(/* turbopackIgnore: true */ getActiveDataDir(), "settings.json");
}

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
export const PROMPTS_OVERRIDE_DIR = path.join(/* turbopackIgnore: true */ BASE_DATA_ROOT, "prompts");
export function getPromptsOverrideDir(): string {
	return path.join(/* turbopackIgnore: true */ getActiveDataDir(), "prompts");
}

/**
 * Imported custom themes (theme wave, 2026-11-04): one `<id>.json` per
 * theme (core/themes.ts ThemeFile shape), written by POST /api/themes and
 * listed beside the built-in presets. The settings record names the
 * active one by id (appearance.theme).
 */
export const THEMES_DIR = path.join(/* turbopackIgnore: true */ BASE_DATA_ROOT, "themes");
export function getThemesDir(): string {
	return path.join(/* turbopackIgnore: true */ getActiveDataDir(), "themes");
}

/** Explicitly downloaded speech models; never packaged with the app. */
export const DICTATION_MODELS_DIR = path.join(/* turbopackIgnore: true */ BASE_DATA_ROOT, "dictation", "models");
export function getDictationModelsDir(): string {
	return path.join(/* turbopackIgnore: true */ getActiveDataDir(), "dictation", "models");
}

/** The BASE auth file (see BASE_AUTH_FILE above) — frozen at load for
 *  backward compatibility. Per-operation code that must follow the active
 *  workspace calls getActiveAuthFile() instead. */
export const AUTH_FILE = BASE_AUTH_FILE;
