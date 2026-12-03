import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.dirname(fileURLToPath(import.meta.url));

// LH_DATA_DIR holds all mutable data; the desktop app points it at userData
// because the .app bundle is read-only. Turbopack traces each path call on its
// own, so every derived data path needs its own opt-out. ROOT-based paths stay
// traced because those assets ship in the bundle.
const DATA_ROOT = process.env.LH_DATA_DIR
	? path.resolve(/* turbopackIgnore: true */ process.env.LH_DATA_DIR)
	: path.join(/* turbopackIgnore: true */ ROOT, "data");

export const PATHS = {
	root: ROOT,
	teacherPrompt: path.join(ROOT, "src", "agent", "system-prompt.md"),
	data: DATA_ROOT,
	chats: path.join(/* turbopackIgnore: true */ DATA_ROOT, "chats"),
	graph: path.join(/* turbopackIgnore: true */ DATA_ROOT, "graph"),
	debug: path.join(/* turbopackIgnore: true */ DATA_ROOT, "debug"),
} as const;

export const PRACTICE_DIR = path.join(/* turbopackIgnore: true */ DATA_ROOT, "practice");

export const VIDEOS_DIR = path.join(/* turbopackIgnore: true */ DATA_ROOT, "videos");

export const ONBOARDING_FILE = path.join(/* turbopackIgnore: true */ DATA_ROOT, "onboarding.json");

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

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

// Edges are derived from chains and never stored.
export const LEDGER_FILES = {
	nodes: path.join(/* turbopackIgnore: true */ PATHS.graph, "nodes.jsonl"),
	chains: path.join(/* turbopackIgnore: true */ PATHS.graph, "chains.jsonl"),
	sessions: path.join(/* turbopackIgnore: true */ PATHS.graph, "sessions.jsonl"),
	coverage: path.join(/* turbopackIgnore: true */ PATHS.graph, "coverage.jsonl"),
} as const;

// Read-modify-write, not append-only like the ledgers.
export const SOURCES_FILE = path.join(/* turbopackIgnore: true */ PATHS.graph, "sources.json");
// Display names and folders only; never part of extraction identity.
export const SOURCE_ORGANIZATION_FILE = path.join(/* turbopackIgnore: true */ PATHS.graph, "source-organization.json");
export const POSITIONS_FILE = path.join(/* turbopackIgnore: true */ PATHS.graph, "positions.json");

export const RENDER_SETTINGS_FILE = path.join(/* turbopackIgnore: true */ PATHS.graph, "render-settings.json");

// A sidecar so the graph format and its version stay untouched.
export const FIELD_TAGS_FILE = path.join(/* turbopackIgnore: true */ PATHS.graph, "field-tags.json");

// One version for all graph files; absent means v1. positions.json is
// rebuildable and stays unversioned.
export const GRAPH_FORMAT_FILE = path.join(/* turbopackIgnore: true */ PATHS.graph, "format.json");

// Stores only explicit user choices; absent keys fall back to FACTORY_SETTINGS,
// so new settings need no migration. Never holds secrets.
export const SETTINGS_FILE = path.join(/* turbopackIgnore: true */ DATA_ROOT, "settings.json");

// Absent means the bundled Wikipedia snapshot.
export const FIELD_LIST_FILE = path.join(/* turbopackIgnore: true */ DATA_ROOT, "fields-list.json");

// Mirrors src/agent/prompts/. A file on disk is not active by itself:
// settings.json's agent.prompts switch turns it on.
export const PROMPTS_OVERRIDE_DIR = path.join(/* turbopackIgnore: true */ DATA_ROOT, "prompts");

// Provider keys as a flat {VAR: value} map, re-read on every access so changes
// need no restart. Real environment variables win over this file.
export const AUTH_FILE = process.env.LH_AUTH_FILE
	? path.resolve(/* turbopackIgnore: true */ process.env.LH_AUTH_FILE)
	: path.join(/* turbopackIgnore: true */ ROOT, "auth.json");
