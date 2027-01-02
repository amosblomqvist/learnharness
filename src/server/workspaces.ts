/**
 * THE WORKSPACES ORCHESTRATOR (workspaces wave, Phase 2): the server-side
 * registry + lifecycle for named, switchable data workspaces.
 *
 * LAYOUT (Phase 1 vocabulary in src/core/workspaces.ts, path seam in
 * config.ts):
 *   - "default" IS the base data root (LH_DATA_DIR or repo data/) — the
 *     pre-workspaces layout, zero migration.
 *   - Non-default workspaces live at <base>/workspaces/<id>/.
 *   - The registry is <base>/workspaces.json ({version:1, activeId,
 *     workspaces}) — written atomically (tmp + rename). A missing or
 *     corrupt registry SELF-HEALS: the workspaces/ directory is scanned,
 *     every valid workspace subdirectory is recovered, "default" is
 *     guaranteed, and the repaired registry is persisted.
 *   - Archived workspaces move to <base>/workspaces/_archived/<archiveId>/
 *     with a .workspace-meta.json inside; permanent deletion only ever
 *     deletes under _archived/.
 *
 * SWITCHING is a quiescent-point operation: getBusyReasons() aggregates
 * every in-memory singleton that could be mid-write (turns, jobs/wake
 * pipeline, extractions, compactions, side-chats, plugin workers) and a
 * non-empty answer refuses the switch (409). The teardown then drops the
 * workspace-scoped singletons, persists the new activeId, repoints the
 * config runtime (bumping the epoch), re-applies auth from the new
 * workspace's auth file, and reinitializes the plugin runtime against
 * the new workspace's state file and plugin-data roots.
 */

import fs from "node:fs";
import path from "node:path";
import {
	getActiveWorkspaceId,
	getBaseAuthFile,
	getBaseDataDir,
	getSharedPluginsDir,
	getWorkspaceEpoch,
	setActiveWorkspaceRuntime,
} from "../../config.ts";
import { emit } from "../core/events.ts";
import {
	ARCHIVED_DIR_NAME,
	DEFAULT_WORKSPACE_ID,
	DEFAULT_WORKSPACE_NAME,
	WORKSPACES_DIR_NAME,
	WORKSPACES_REGISTRY_FILE,
	sanitizeSettingsForWorkspaceCopy,
	slugifyWorkspaceName,
	validateWorkspaceName,
	type ArchivedWorkspaceRecord,
	type CreateWorkspaceMode,
	type WorkspaceAuthMode,
	type WorkspaceRecord,
	type WorkspaceSummary,
	type WorkspacesRegistry,
} from "../core/workspaces.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { activeJobAbortCount, clearAllJobAborts } from "../agent/subagents/aborts.ts";
import { clearAllExtractionErrors, hasActiveExtractions } from "../agent/subagents/extraction.ts";
import { closeAllLiveAcpSessions } from "../agent/antigravity/acp-agent.ts";
import { activeCompactionCount } from "./compaction.ts";
import { clearAllChatDeletionReservations } from "./chat-deletion-reservation.ts";
import { clearAllParkedDismissals } from "./dismissal-park.ts";
import { hasActiveWakeWork, resetWakePipeline } from "./jobs.ts";
import { reloadAuthEnv } from "./keys.ts";
import { syncCustomProvider } from "./custom-provider.ts";
import { disposePluginsRuntime, reinitializePluginsRuntime } from "./plugins.ts";
import { hasActivePluginWorkers } from "./plugin-worker-activity.ts";
import { initializeModelCatalog, resetRemoteModelCatalog } from "./remote-model-catalog.ts";
import { sideChats } from "./side-chat.ts";
import { activeTurnCount, resetTurnLiveness } from "./turn-liveness.ts";
import { clearAllTurnFailures, runningTurnCount } from "./turn-runs.ts";
import { resetWebSubscriptions } from "./web-subscriptions.ts";

// ─── errors ─────────────────────────────────────────────────────────────────

export class WorkspaceError extends Error {
	constructor(
		public readonly status: number,
		message: string,
	) {
		super(message);
		this.name = "WorkspaceError";
	}
}

/** The busy-guard's refusal (HTTP 409): the caller lists why activity is
 *  still running so the UI can say what to wait for. */
export class WorkspaceBusyError extends WorkspaceError {
	public readonly busyReasons: string[];
	constructor(busyReasons: string[]) {
		super(409, `This workspace still has running activity (${busyReasons.join("; ")}). Wait for it to finish, then try again.`);
		this.name = "WorkspaceBusyError";
		this.busyReasons = busyReasons;
	}
}

// ─── paths ──────────────────────────────────────────────────────────────────

// Pure string join so Turbopack's path.join/path.resolve tracer never matches
// runtime "workspaces/" paths against repo-root app/api/workspaces/.
function runtimePath(...parts: string[]): string {
	const sep = path.sep;
	return parts
		.filter((part) => part.length > 0)
		.map((part, idx) => (idx === 0 ? part.replace(/[\\/]+$/, "") : part.replace(/^[\\/]+|[\\/]+$/g, "")))
		.join(sep);
}

function registryFile(): string {
	return runtimePath(getBaseDataDir(), WORKSPACES_REGISTRY_FILE);
}

function workspacesRoot(): string {
	return runtimePath(getBaseDataDir(), WORKSPACES_DIR_NAME);
}

function archivedRoot(): string {
	return runtimePath(workspacesRoot(), ARCHIVED_DIR_NAME);
}

/** Where a workspace's data lives: default IS the base root. */
function workspaceDir(id: string): string {
	return id === DEFAULT_WORKSPACE_ID
		? getBaseDataDir()
		: runtimePath(workspacesRoot(), id);
}

function authFileFor(record: WorkspaceRecord): string {
	return record.authMode === "isolated"
		? runtimePath(workspaceDir(record.id), "auth.json")
		: getBaseAuthFile();
}

// ─── registry load / heal / persist ─────────────────────────────────────────

const WORKSPACE_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function defaultRecord(createdAt = new Date().toISOString()): WorkspaceRecord {
	return { id: DEFAULT_WORKSPACE_ID, name: DEFAULT_WORKSPACE_NAME, createdAt, authMode: "shared" };
}

function prettifyId(id: string): string {
	return id.split("-").map((part) => (part ? part[0]!.toUpperCase() + part.slice(1) : part)).join(" ");
}

/** Validate + normalize a parsed registry file. Returns null when the
 *  shape is not a registry at all or contains invalid/unsafe ids (the
 *  caller then self-heals from disk). */
function normalizeRegistry(parsed: unknown): WorkspacesRegistry | null {
	if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.workspaces)) return null;
	const seen = new Set<string>();
	const workspaces: WorkspaceRecord[] = [];
	for (const entry of parsed.workspaces) {
		if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.name !== "string") return null;
		const validId = entry.id === DEFAULT_WORKSPACE_ID || (WORKSPACE_ID_PATTERN.test(entry.id) && entry.id !== ARCHIVED_DIR_NAME);
		if (!validId) return null;
		if (seen.has(entry.id)) continue;
		seen.add(entry.id);
		workspaces.push({
			id: entry.id,
			name: entry.name,
			createdAt: typeof entry.createdAt === "string" ? entry.createdAt : new Date().toISOString(),
			authMode: entry.authMode === "isolated" ? "isolated" : "shared",
		});
	}
	if (!seen.has(DEFAULT_WORKSPACE_ID)) workspaces.unshift(defaultRecord());
	const ids = new Set(workspaces.map((w) => w.id));
	const activeId = typeof parsed.activeId === "string" && ids.has(parsed.activeId) ? parsed.activeId : DEFAULT_WORKSPACE_ID;
	return { version: 1, activeId, workspaces };
}

function healRegistry(): WorkspacesRegistry {
	const recovered: WorkspaceRecord[] = [defaultRecord()];
	const root = workspacesRoot();
	let names: string[] = [];
	try {
		names = fs.readdirSync(/* turbopackIgnore: true */ root).sort();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	for (const name of names) {
		if (name === ARCHIVED_DIR_NAME || !WORKSPACE_ID_PATTERN.test(name)) continue;
		const dir = runtimePath(root, name);
		let stat: fs.Stats;
		try {
			stat = fs.lstatSync(/* turbopackIgnore: true */ dir);
		} catch {
			continue;
		}
		if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
		recovered.push({
			id: name,
			name: prettifyId(name),
			createdAt: stat.mtime.toISOString(),
			// An own auth.json marks an isolated workspace; without one the
			// workspace resolves auth through the shared base file.
			authMode: fs.existsSync(/* turbopackIgnore: true */ runtimePath(dir, "auth.json")) ? "isolated" : "shared",
		});
	}
	const registry: WorkspacesRegistry = { version: 1, activeId: DEFAULT_WORKSPACE_ID, workspaces: recovered };
	persistRegistry(registry);
	return registry;
}

function persistRegistry(registry: WorkspacesRegistry): void {
	const file = registryFile();
	fs.mkdirSync(path.dirname(file), { recursive: true });
	writeFileAtomicSync(file, `${JSON.stringify(registry, null, "\t")}\n`);
}

/** The on-disk registry, healed when missing/corrupt and repaired (and
 *  persisted) when valid-but-incomplete. Read fresh on every operation —
 *  the file is tiny, and fresh reads are what let a hand-deleted or
 *  hand-corrupted registry self-heal without a restart. */
function loadRegistry(): WorkspacesRegistry {
	let parsed: unknown;
	try {
		parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ registryFile(), "utf-8"));
	} catch {
		return healRegistry();
	}
	const normalized = normalizeRegistry(parsed);
	if (!normalized) return healRegistry();
	if (JSON.stringify(normalized) !== JSON.stringify(parsed)) persistRegistry(normalized);
	return normalized;
}

// ─── init ───────────────────────────────────────────────────────────────────

let initialized = false;

/**
 * Restore the persisted active workspace into the config runtime.
 * Idempotent (no epoch bump): called at boot BEFORE the model catalog
 * and plugins initialize (instrumentation.ts), and lazily ensured by
 * every workspace API. Returns the registry it applied.
 */
export function initWorkspaces(): WorkspacesRegistry {
	const registry = loadRegistry();
	const record = registry.workspaces.find((w) => w.id === registry.activeId) ?? defaultRecord();
	setActiveWorkspaceRuntime({
		activeId: record.id,
		dataDir: workspaceDir(record.id),
		authFile: authFileFor(record),
	});
	initialized = true;
	return registry;
}

function ensureInitialized(): void {
	if (!initialized) initWorkspaces();
}

// ─── busy-guard ─────────────────────────────────────────────────────────────

const SWITCH_LOCK_KEY = "__lhWorkspaceSwitchInFlight" as const;

function switchLockHost(): { [SWITCH_LOCK_KEY]?: boolean } {
	return globalThis as typeof globalThis & { [SWITCH_LOCK_KEY]?: boolean };
}

function isSwitchInFlight(): boolean {
	return switchLockHost()[SWITCH_LOCK_KEY] === true;
}

/** Reject symlinked `workspaces/` or `workspaces/_archived/` directories. */
function assertRealDirectory(dir: string, label: string, allowMissing = false): void {
	let stat: fs.Stats;
	try {
		stat = fs.lstatSync(/* turbopackIgnore: true */ dir);
	} catch (error) {
		if (allowMissing && (error as NodeJS.ErrnoException).code === "ENOENT") return;
		throw new WorkspaceError(400, `Invalid ${label} directory.`);
	}
	if (!stat.isDirectory() || stat.isSymbolicLink()) {
		throw new WorkspaceError(400, `Invalid ${label} directory.`);
	}
}

/** Why a switch/archive must wait, one human-readable reason per active
 *  singleton family. Empty = quiescent. */
export function getBusyReasons(): string[] {
	const reasons: string[] = [];
	if (isSwitchInFlight()) reasons.push("A workspace switch is already in progress");
	if (activeTurnCount() > 0 || runningTurnCount() > 0) reasons.push("A conversation turn is running");
	if (hasActiveWakeWork() || activeJobAbortCount() > 0) reasons.push("A background job is running");
	if (hasActiveExtractions()) reasons.push("An extraction is running");
	if (activeCompactionCount() > 0) reasons.push("A compaction is running");
	if (sideChats.hasActiveRuns()) reasons.push("A side conversation is running");
	if (hasActivePluginWorkers()) reasons.push("A plugin worker is running");
	return reasons;
}

function assertNotBusy(): void {
	const reasons = getBusyReasons();
	if (reasons.length > 0) throw new WorkspaceBusyError(reasons);
}

// ─── summaries / archived listing ───────────────────────────────────────────

function countSessions(dataDir: string): number {
	try {
		return fs.readdirSync(/* turbopackIgnore: true */ runtimePath(dataDir, "chats"))
			.filter((name) => name.endsWith(".json")).length;
	} catch {
		return 0;
	}
}

const nodeCountCache = new Map<string, { mtimeMs: number; size: number; count: number }>();

function countNodes(dataDir: string): number {
	const file = runtimePath(dataDir, "graph", "nodes.jsonl");
	try {
		const stat = fs.statSync(/* turbopackIgnore: true */ file);
		const cached = nodeCountCache.get(file);
		if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.count;
		const fd = fs.openSync(/* turbopackIgnore: true */ file, "r");
		let count = 0;
		let lineHasContent = false;
		const buf = Buffer.allocUnsafe(64 * 1024);
		try {
			for (;;) {
				const bytesRead = fs.readSync(fd, buf, 0, buf.length, null);
				if (bytesRead === 0) break;
				for (let i = 0; i < bytesRead; i++) {
					const b = buf[i]!;
					if (b === 10) {
						if (lineHasContent) { count++; lineHasContent = false; }
					} else if (b !== 13 && b !== 32 && b !== 9) {
						lineHasContent = true;
					}
				}
			}
			if (lineHasContent) count++;
		} finally {
			fs.closeSync(fd);
		}
		nodeCountCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, count });
		return count;
	} catch {
		nodeCountCache.delete(file);
		return 0;
	}
}

function summarize(record: WorkspaceRecord, activeId: string): WorkspaceSummary {
	const dataDir = workspaceDir(record.id);
	return {
		...record,
		active: record.id === activeId,
		sessionCount: countSessions(dataDir),
		nodeCount: countNodes(dataDir),
	};
}

const ARCHIVE_META_FILE = ".workspace-meta.json";

function deriveIdFromArchiveId(archiveId: string): string {
	return archiveId.replace(/-\d{4}-\d{2}-\d{2}T[\d.-]+$/, "").replace(/-\d+$/, "") || archiveId;
}

function listArchived(): ArchivedWorkspaceRecord[] {
	const root = archivedRoot();
	let names: string[];
	try {
		names = fs.readdirSync(/* turbopackIgnore: true */ root).sort();
	} catch {
		return [];
	}
	const archived: ArchivedWorkspaceRecord[] = [];
	for (const name of names) {
		const dir = runtimePath(root, name);
		let stat: fs.Stats;
		try {
			stat = fs.lstatSync(/* turbopackIgnore: true */ dir);
		} catch {
			continue;
		}
		if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
		let meta: Record<string, unknown> = {};
		try {
			const parsed: unknown = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ runtimePath(dir, ARCHIVE_META_FILE), "utf-8"));
			if (isRecord(parsed)) meta = parsed;
		} catch { /* fall back to the directory name below */ }
		const id = typeof meta.id === "string" ? meta.id : deriveIdFromArchiveId(name);
		archived.push({
			archiveId: typeof meta.archiveId === "string" ? meta.archiveId : name,
			id,
			name: typeof meta.name === "string" ? meta.name : prettifyId(id),
			archivedAt: typeof meta.archivedAt === "string" ? meta.archivedAt : stat.mtime.toISOString(),
			...(typeof meta.createdAt === "string" ? { createdAt: meta.createdAt } : {}),
			...(meta.authMode === "isolated" || meta.authMode === "shared" ? { authMode: meta.authMode } : {}),
		});
	}
	return archived.sort((a, b) => b.archivedAt.localeCompare(a.archivedAt));
}

export function listWorkspaces(): {
	activeId: string;
	epoch: number;
	workspaces: WorkspaceSummary[];
	archived: ArchivedWorkspaceRecord[];
} {
	ensureInitialized();
	const registry = loadRegistry();
	return {
		activeId: registry.activeId,
		epoch: getWorkspaceEpoch(),
		workspaces: registry.workspaces.map((record) => summarize(record, registry.activeId)),
		archived: listArchived(),
	};
}

// ─── create ─────────────────────────────────────────────────────────────────

function copyDirectoryIfPresent(source: string, target: string): void {
	if (!fs.existsSync(/* turbopackIgnore: true */ source)) return;
	fs.mkdirSync(path.dirname(target), { recursive: true });
	fs.cpSync(/* turbopackIgnore: true */ source, target, { recursive: true });
}

/** The sanitized settings copy a new workspace may start from: source
 *  settings.json through sanitizeSettingsForWorkspaceCopy (no folder
 *  grants, no credential bindings). A missing/corrupt source settings
 *  file simply means the new workspace starts from factory defaults. */
function copySanitizedSettings(sourceDir: string, targetDir: string): void {
	const source = runtimePath(sourceDir, "settings.json");
	let parsed: unknown;
	try {
		parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ source, "utf-8"));
	} catch {
		return;
	}
	if (!isRecord(parsed)) return;
	const sanitized = sanitizeSettingsForWorkspaceCopy(parsed);
	fs.mkdirSync(targetDir, { recursive: true });
	writeFileAtomicSync(runtimePath(targetDir, "settings.json"), `${JSON.stringify(sanitized, null, "\t")}\n`);
}

/** Community plugin DATA of the source workspace, copied into the new
 *  workspace's plugin-data root (contents of `<id>/data` land in
 *  `plugin-data/<id>/data`). Installed plugin PACKAGES are never copied —
 *  they stay shared under the base plugins dir. */
function copyCommunityPluginData(sourceId: string, sourceDir: string, targetDir: string): void {
	const sourceRoot = sourceId === DEFAULT_WORKSPACE_ID
		? getSharedPluginsDir()
		: runtimePath(sourceDir, "plugin-data");
	let names: string[];
	try {
		names = fs.readdirSync(/* turbopackIgnore: true */ sourceRoot);
	} catch {
		return;
	}
	for (const name of names) {
		copyDirectoryIfPresent(
			runtimePath(sourceRoot, name, "data"),
			runtimePath(targetDir, "plugin-data", name, "data"),
		);
	}
}

export interface CreateWorkspaceInput {
	name: string;
	mode: CreateWorkspaceMode;
	sourceId?: string;
	authMode?: WorkspaceAuthMode;
}

export function createWorkspace(input: CreateWorkspaceInput): WorkspaceSummary {
	ensureInitialized();
	if (!input || typeof input !== "object") throw new WorkspaceError(400, "Workspace details are required.");
	const validated = validateWorkspaceName(input.name);
	if (!validated.ok) throw new WorkspaceError(400, validated.error);
	const mode: CreateWorkspaceMode = input.mode;
	if (mode !== "fresh" && mode !== "copy-settings" && mode !== "clone") {
		throw new WorkspaceError(400, 'Workspace mode must be "fresh", "copy-settings" or "clone".');
	}
	const authMode: WorkspaceAuthMode = input.authMode ?? "shared";
	if (authMode !== "shared" && authMode !== "isolated") {
		throw new WorkspaceError(400, 'Auth mode must be "shared" or "isolated".');
	}
	const registry = loadRegistry();
	if (registry.workspaces.some((w) => w.name.toLowerCase() === validated.name.toLowerCase())) {
		throw new WorkspaceError(409, `A workspace named "${validated.name}" already exists.`);
	}
	const sourceId = input.sourceId ?? registry.activeId;
	const source = registry.workspaces.find((w) => w.id === sourceId);
	if (mode !== "fresh" && !source) throw new WorkspaceError(404, `Unknown source workspace: ${sourceId}`);

	const takenIds = new Set(registry.workspaces.map((w) => w.id));
	let id = slugifyWorkspaceName(validated.name, takenIds);
	// An orphaned directory (registry healed past it, or a failed earlier
	// create) must never be silently reused — pick the next free slug that
	// is neither registered nor present on disk.
	while (fs.existsSync(/* turbopackIgnore: true */ workspaceDir(id)) || takenIds.has(id)) {
		takenIds.add(id);
		id = slugifyWorkspaceName(validated.name, takenIds);
	}

	const record: WorkspaceRecord = { id, name: validated.name, createdAt: new Date().toISOString(), authMode };
	const targetDir = workspaceDir(id);
	const sourceDir = source ? workspaceDir(source.id) : targetDir;
	try {
		fs.mkdirSync(targetDir, { recursive: true });
		if (mode === "copy-settings" || mode === "clone") {
			copySanitizedSettings(sourceDir, targetDir);
			copyDirectoryIfPresent(runtimePath(sourceDir, "themes"), runtimePath(targetDir, "themes"));
		}
		if (mode === "clone") {
			for (const dir of ["chats", "graph", "prompts"]) {
				copyDirectoryIfPresent(runtimePath(sourceDir, dir), runtimePath(targetDir, dir));
			}
			const stateSource = runtimePath(sourceDir, "plugins-state.json");
			if (fs.existsSync(/* turbopackIgnore: true */ stateSource)) {
				fs.copyFileSync(/* turbopackIgnore: true */ stateSource, runtimePath(targetDir, "plugins-state.json"));
			}
			copyDirectoryIfPresent(
				runtimePath(sourceDir, "core-plugin-data"),
				runtimePath(targetDir, "core-plugin-data"),
			);
			copyCommunityPluginData(source!.id, sourceDir, targetDir);
			// NEVER copied, by construction: auth.json and any subscription
			// credential files. Only the allow-listed trees above travel.
		}
	} catch (error) {
		fs.rmSync(targetDir, { recursive: true, force: true });
		throw error;
	}
	const next: WorkspacesRegistry = { ...registry, workspaces: [...registry.workspaces, record] };
	persistRegistry(next);
	return summarize(record, registry.activeId);
}

// ─── switch ─────────────────────────────────────────────────────────────────

export async function switchWorkspace(id: string): Promise<{
	activeId: string;
	epoch: number;
	workspaces: WorkspaceSummary[];
	archived: ArchivedWorkspaceRecord[];
}> {
	ensureInitialized();
	if (isSwitchInFlight()) throw new WorkspaceBusyError(["A workspace switch is already in progress"]);
	const registry = loadRegistry();
	const record = registry.workspaces.find((w) => w.id === id);
	if (!record) throw new WorkspaceError(404, `Unknown workspace: ${id}`);
	if (id === getActiveWorkspaceId()) return listWorkspaces();
	assertNotBusy();

	const lock = switchLockHost();
	lock[SWITCH_LOCK_KEY] = true;
	try {
		// Teardown of the old workspace's singletons, in dependency order:
		// plugins first (their services may hold turns/jobs of their own),
		// then the process-wide registries that name old-workspace chats.
		await disposePluginsRuntime();
		await closeAllLiveAcpSessions();
		resetWebSubscriptions();
		resetRemoteModelCatalog();
		resetWakePipeline();
		clearAllJobAborts();
		clearAllTurnFailures();
		resetTurnLiveness();
		clearAllExtractionErrors();
		clearAllParkedDismissals();
		clearAllChatDeletionReservations();

		persistRegistry({ ...registry, activeId: id });
		const epoch = setActiveWorkspaceRuntime({
			activeId: record.id,
			dataDir: workspaceDir(record.id),
			authFile: authFileFor(record),
			bumpEpoch: true,
		});
		reloadAuthEnv();
		syncCustomProvider();
		initializeModelCatalog();
		try {
			await reinitializePluginsRuntime();
		} catch (error) {
			// Non-fatal, the instrumentation precedent: the workspace switch
			// itself succeeded; plugin management will report the failure.
			console.error("[workspaces] plugin re-initialization failed after workspace switch:", error);
		}
		emit("workspace-changed", { workspaceId: record.id, workspaceName: record.name, epoch });
		return listWorkspaces();
	} finally {
		delete lock[SWITCH_LOCK_KEY];
	}
}

// ─── update ─────────────────────────────────────────────────────────────────

export interface UpdateWorkspaceInput {
	name?: string;
	authMode?: WorkspaceAuthMode;
}

export function updateWorkspace(id: string, input: UpdateWorkspaceInput): WorkspaceSummary {
	ensureInitialized();
	const registry = loadRegistry();
	const index = registry.workspaces.findIndex((w) => w.id === id);
	const current = registry.workspaces[index];
	if (!current) throw new WorkspaceError(404, `Unknown workspace: ${id}`);
	if (!input || typeof input !== "object") throw new WorkspaceError(400, "Nothing to update.");

	let name = current.name;
	if (input.name !== undefined) {
		const validated = validateWorkspaceName(input.name);
		if (!validated.ok) throw new WorkspaceError(400, validated.error);
		if (registry.workspaces.some((w) => w.id !== id && w.name.toLowerCase() === validated.name.toLowerCase())) {
			throw new WorkspaceError(409, `A workspace named "${validated.name}" already exists.`);
		}
		name = validated.name;
	}
	let authMode = current.authMode;
	if (input.authMode !== undefined) {
		if (input.authMode !== "shared" && input.authMode !== "isolated") {
			throw new WorkspaceError(400, 'Auth mode must be "shared" or "isolated".');
		}
		authMode = input.authMode;
	}

	const updated: WorkspaceRecord = { ...current, name, authMode };
	const authModeChanged = authMode !== current.authMode;
	const isActive = id === getActiveWorkspaceId();
	if (authModeChanged && isActive) assertNotBusy();

	const next: WorkspacesRegistry = {
		...registry,
		workspaces: registry.workspaces.map((w) => (w.id === id ? updated : w)),
	};
	persistRegistry(next);

	if (authModeChanged && isActive) {
		setActiveWorkspaceRuntime({
			activeId: id,
			dataDir: workspaceDir(id),
			authFile: authFileFor(updated),
		});
		reloadAuthEnv();
		resetWebSubscriptions();
		resetRemoteModelCatalog();
		syncCustomProvider();
		initializeModelCatalog();
		emit("subscriptions-changed", {});
	}
	return summarize(updated, isActive ? id : registry.activeId);
}

// ─── archive / restore / permanent delete ───────────────────────────────────

/** Strict single-segment resolution under _archived/: the archive id is
 *  one directory name — no separators, no "..", nothing that resolves
 *  outside the archive root. */
function archivedDirFor(archiveId: string): string {
	if (
		typeof archiveId !== "string" || !archiveId || archiveId === "." || archiveId === ".." ||
		path.basename(archiveId) !== archiveId || /[/\\\u0000]/.test(archiveId)
	) {
		throw new WorkspaceError(400, "Invalid archived workspace id.");
	}
	const root = archivedRoot();
	const candidate = runtimePath(root, archiveId);
	if (path.dirname(candidate) !== root) throw new WorkspaceError(400, "Invalid archived workspace id.");
	return candidate;
}

function archiveTimestamp(): string {
	return new Date().toISOString().replace(/[:.]/g, "-");
}

export function archiveWorkspace(id: string): ArchivedWorkspaceRecord {
	ensureInitialized();
	const registry = loadRegistry();
	const record = registry.workspaces.find((w) => w.id === id);
	if (!record) throw new WorkspaceError(404, `Unknown workspace: ${id}`);
	if (id === DEFAULT_WORKSPACE_ID) throw new WorkspaceError(400, "The default workspace cannot be archived.");
	if (id === getActiveWorkspaceId() || id === registry.activeId) {
		throw new WorkspaceError(409, "The active workspace cannot be archived. Switch to another workspace first.");
	}
	assertNotBusy();

	assertRealDirectory(workspacesRoot(), "workspaces", true);
	assertRealDirectory(archivedRoot(), "archived workspaces", true);
	const archivedAt = new Date().toISOString();
	const ts = archiveTimestamp();
	let archiveId = `${id}-${ts}`;
	for (let n = 2; fs.existsSync(/* turbopackIgnore: true */ archivedDirFor(archiveId)); n++) archiveId = `${id}-${ts}-${n}`;
	const archived: ArchivedWorkspaceRecord = {
		archiveId,
		id: record.id,
		name: record.name,
		archivedAt,
		createdAt: record.createdAt,
		authMode: record.authMode,
	};

	// The registry is persisted BEFORE the folder moves: a crash in
	// between leaves an unlisted (healable) directory behind, never a
	// registry row pointing at a vanished folder.
	persistRegistry({
		...registry,
		activeId: registry.activeId === id ? DEFAULT_WORKSPACE_ID : registry.activeId,
		workspaces: registry.workspaces.filter((w) => w.id !== id),
	});

	const sourceDir = workspaceDir(id);
	const targetDir = archivedDirFor(archiveId);
	fs.mkdirSync(archivedRoot(), { recursive: true });
	if (fs.existsSync(/* turbopackIgnore: true */ sourceDir)) {
		fs.writeFileSync(/* turbopackIgnore: true */ runtimePath(sourceDir, ARCHIVE_META_FILE), `${JSON.stringify(archived, null, "\t")}\n`, "utf-8");
		fs.renameSync(/* turbopackIgnore: true */ sourceDir, targetDir);
	} else {
		// Registry-only ghost (its folder is already gone): the archive
		// record is still materialized so restore/delete stay uniform.
		fs.mkdirSync(targetDir, { recursive: true });
		fs.writeFileSync(/* turbopackIgnore: true */ runtimePath(targetDir, ARCHIVE_META_FILE), `${JSON.stringify(archived, null, "\t")}\n`, "utf-8");
	}
	return archived;
}

export function restoreWorkspace(archiveId: string): WorkspaceSummary {
	ensureInitialized();
	assertRealDirectory(workspacesRoot(), "workspaces", true);
	assertRealDirectory(archivedRoot(), "archived workspaces", true);
	const sourceDir = archivedDirFor(archiveId);
	let stat: fs.Stats;
	try {
		stat = fs.lstatSync(/* turbopackIgnore: true */ sourceDir);
	} catch {
		throw new WorkspaceError(404, `Unknown archived workspace: ${archiveId}`);
	}
	if (!stat.isDirectory() || stat.isSymbolicLink()) throw new WorkspaceError(404, `Unknown archived workspace: ${archiveId}`);

	let meta: Record<string, unknown> = {};
	try {
		const parsed: unknown = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ runtimePath(sourceDir, ARCHIVE_META_FILE), "utf-8"));
		if (isRecord(parsed)) meta = parsed;
	} catch { /* derive from the archive id below */ }
	const id = typeof meta.id === "string" ? meta.id : deriveIdFromArchiveId(path.basename(sourceDir));
	if (id === DEFAULT_WORKSPACE_ID || !WORKSPACE_ID_PATTERN.test(id)) {
		throw new WorkspaceError(400, "This archived workspace cannot be restored under its original id.");
	}
	const registry = loadRegistry();
	if (registry.workspaces.some((w) => w.id === id)) {
		throw new WorkspaceError(409, `A workspace with id "${id}" already exists.`);
	}
	const targetDir = workspaceDir(id);
	if (fs.existsSync(/* turbopackIgnore: true */ targetDir)) throw new WorkspaceError(409, `The workspace folder for "${id}" already exists.`);

	fs.mkdirSync(workspacesRoot(), { recursive: true });
	fs.renameSync(/* turbopackIgnore: true */ sourceDir, targetDir);

	const record: WorkspaceRecord = {
		id,
		name: typeof meta.name === "string" ? meta.name : prettifyId(id),
		createdAt: typeof meta.createdAt === "string" ? meta.createdAt
			: typeof meta.archivedAt === "string" ? meta.archivedAt : new Date().toISOString(),
		authMode: meta.authMode === "isolated" || meta.authMode === "shared" ? meta.authMode
			: fs.existsSync(/* turbopackIgnore: true */ runtimePath(targetDir, "auth.json")) ? "isolated" : "shared",
	};
	persistRegistry({ ...registry, workspaces: [...registry.workspaces, record] });
	return summarize(record, registry.activeId);
}

export function permanentlyDeleteArchivedWorkspace(archiveId: string): { archiveId: string } {
	ensureInitialized();
	assertRealDirectory(workspacesRoot(), "workspaces", true);
	assertRealDirectory(archivedRoot(), "archived workspaces", true);
	const dir = archivedDirFor(archiveId);
	let stat: fs.Stats;
	try {
		stat = fs.lstatSync(/* turbopackIgnore: true */ dir);
	} catch {
		throw new WorkspaceError(404, `Unknown archived workspace: ${archiveId}`);
	}
	if (!stat.isDirectory() || stat.isSymbolicLink()) throw new WorkspaceError(400, "Invalid archived workspace id.");
	fs.rmSync(dir, { recursive: true, force: true });
	return { archiveId };
}
