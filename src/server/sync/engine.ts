/**
 * SyncEngine: local DATA_ROOT scanning (with symlink & secret exclusion),
 * chokidar debounced auto-sync, initial-link & conflict resolution,
 * two-phase crash-recoverable restore, community plugin trust gating,
 * and post-restore runtime refresh.
 */

import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import chokidar, { type FSWatcher } from "chokidar";
import { z } from "zod";
import { AUTH_FILE, PATHS } from "../../../config.ts";
import corePluginIds from "../../../core-plugins.json";
import packageJson from "../../../package.json";
import { refreshWorkerRequestAdmission } from "../../agent/worker-request-admission.ts";
import type {
	LocalSyncFileMeta,
	RemoteSyncManifest,
	SyncProviderId,
	SyncResolutionChoice,
	SyncStatusSnapshot,
} from "../../core/contracts/sync.ts";
import { emit } from "../../core/events.ts";
import {
	isRestoreBlocked,
	setRestoreBlocked,
	setRestoreSwapping,
} from "../../core/restore-gate.ts";
import { resolveSettings } from "../../core/settings-resolution.ts";
import type { UserSettings } from "../../core/settings.ts";
import {
	SYNCED_DATA_DIRS,
	computeSyncDiff,
	isSyncedDataRelPath,
	isSyncedWatchPath,
} from "../../core/sync.ts";
import { moveFileRetryingSync, writeFileAtomicSync } from "../../store/atomic-write.ts";
import { readSettings } from "../../store/settings.ts";
import { resetWakePipelineOnRestore } from "../jobs.ts";
import {
	computeCommunityPluginRevision,
	recordTrustedCommunityPlugin,
	trustedPluginsPathFor,
} from "../plugin-host.ts";
import { reloadPluginsAfterRestore } from "../plugins.ts";
import { hasActiveWork } from "./active-work.ts";
import { getSyncProvider, type SyncRemoteProvider } from "./provider.ts";

const WATCH_DEBOUNCE_MS = 3_000;
const MAX_BACKUPS_TO_KEEP = 1;
const CREDENTIAL_BASENAME_RE = /-credentials\.json/i;
const CORE_PLUGIN_ID_SET = new Set<string>(corePluginIds);

const LocalSyncFileEntrySchema = z.object({
	md5: z.string(),
	size: z.number().nonnegative(),
	mtimeMs: z.number().nonnegative(),
	remoteId: z.string(),
});

const PendingPluginApprovalSchema = z.object({
	id: z.string().min(1),
	revision: z.string(),
});

const LocalSyncStateSchema = z.object({
	version: z.literal(1),
	deviceId: z.string().min(1),
	remoteRootId: z.string().optional(),
	manifestFileId: z.string().optional(),
	lastKnownRemoteRevision: z.number().int().nonnegative().optional(),
	lastSyncedAt: z.string().optional(),
	pendingPluginApprovals: z.array(PendingPluginApprovalSchema).optional(),
	files: z.record(z.string(), LocalSyncFileEntrySchema),
});

export type LocalSyncState = z.infer<typeof LocalSyncStateSchema>;

const TrustedPluginsSchema = z.object({
	version: z.literal(1),
	approved: z.record(
		z.string(),
		z.object({
			revision: z.string(),
			approvedAt: z.string(),
		}),
	),
});

const RestoreJournalSchema = z.object({
	version: z.literal(1),
	stage: z.enum(["backing_up", "applying", "rolling_back_restore", "committed"]),
	backupDir: z.string().min(1),
	stagingDir: z.string().min(1),
	originalFiles: z.array(z.string()),
	stagedFiles: z.array(z.string()),
	nextState: LocalSyncStateSchema,
});

export type RestoreJournal = z.infer<typeof RestoreJournalSchema>;

export interface SyncActionResult {
	ok: boolean;
	status: number;
	error?: string;
	snapshot?: SyncStatusSnapshot;
}

export interface SyncEngineDeps {
	dataDir?: string;
	authFile?: string;
	appVersion?: string;
	getProvider?: (id: SyncProviderId) => SyncRemoteProvider;
	readSettings?: () => UserSettings | null;
	hasActiveWork?: () => boolean;
	refreshAdmission?: () => void;
	resetWakePipeline?: () => void;
	reloadPlugins?: () => Promise<{ restartRequired: boolean }>;
}

function isSymlinkPath(targetPath: string): boolean {
	try {
		return fs.lstatSync(/* turbopackIgnore: true */ targetPath).isSymbolicLink();
	} catch {
		return false;
	}
}

function isPathInside(parentReal: string, childReal: string): boolean {
	if (childReal === parentReal) return true;
	const prefix = parentReal.endsWith(path.sep) ? parentReal : `${parentReal}${path.sep}`;
	return childReal.startsWith(prefix);
}

function isCredentialFile(absPath: string, authFile: string): boolean {
	if (path.resolve(/* turbopackIgnore: true */ absPath) === path.resolve(/* turbopackIgnore: true */ authFile)) return true;
	return CREDENTIAL_BASENAME_RE.test(path.basename(absPath));
}

function md5FileSync(filePath: string): { md5: string; size: number; mtimeMs: number } {
	const stat = fs.statSync(/* turbopackIgnore: true */ filePath);
	const buf = fs.readFileSync(/* turbopackIgnore: true */ filePath);
	const md5 = createHash("md5").update(buf).digest("hex");
	return { md5, size: stat.size, mtimeMs: stat.mtimeMs };
}

async function md5FileAsync(filePath: string): Promise<string> {
	const buf = await fs.promises.readFile(/* turbopackIgnore: true */ filePath);
	return createHash("md5").update(buf).digest("hex");
}

/**
 * Fail-closed reader for `PATHS.data/sync/trusted-plugins.json`.
 * Returns `{}` on missing, symlinked, unreadable, malformed, or invalid schema.
 */
function readTrustedPluginsFailClosed(trustFile: string): Record<string, { revision: string; approvedAt: string }> {
	try {
		const lst = fs.lstatSync(/* turbopackIgnore: true */ trustFile);
		if (lst.isSymbolicLink() || !lst.isFile()) return {};
		const raw = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ trustFile, "utf8"));
		const parsed = TrustedPluginsSchema.safeParse(raw);
		if (!parsed.success) return {};
		return parsed.data.approved;
	} catch {
		return {};
	}
}

function cleanTmpMoveFilesInDir(dir: string): void {
	if (!fs.existsSync(/* turbopackIgnore: true */ dir)) return;
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(/* turbopackIgnore: true */ dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		const full = path.join(/* turbopackIgnore: true */ dir, entry.name);
		if (entry.isSymbolicLink()) continue;
		if (entry.isDirectory()) {
			cleanTmpMoveFilesInDir(full);
		} else if (entry.isFile() && entry.name.startsWith(".tmp-move-")) {
			try {
				fs.unlinkSync(/* turbopackIgnore: true */ full);
			} catch {
				// Best-effort cleanup
			}
		}
	}
}

function pruneEmptySubdirs(dir: string, isRoot = true): boolean {
	if (!fs.existsSync(/* turbopackIgnore: true */ dir)) return true;
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(/* turbopackIgnore: true */ dir, { withFileTypes: true });
	} catch {
		return false;
	}
	for (const entry of entries) {
		if (entry.isSymbolicLink()) continue;
		if (entry.isDirectory()) {
			const sub = path.join(/* turbopackIgnore: true */ dir, entry.name);
			pruneEmptySubdirs(sub, false);
		}
	}
	if (isRoot) return false;
	try {
		const remaining = fs.readdirSync(/* turbopackIgnore: true */ dir);
		if (remaining.length === 0) {
			fs.rmdirSync(/* turbopackIgnore: true */ dir);
			return true;
		}
	} catch {
		// Ignore
	}
	return false;
}

function pruneAllowedDataDirs(dataDir: string): void {
	for (const top of SYNCED_DATA_DIRS) {
		const topDir = path.join(/* turbopackIgnore: true */ dataDir, top);
		cleanTmpMoveFilesInDir(topDir);
		pruneEmptySubdirs(topDir, false);
	}
}

function cleanupOldBackups(syncDir: string): void {
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(/* turbopackIgnore: true */ syncDir, { withFileTypes: true });
	} catch {
		return;
	}
	const backups = entries
		.filter((e) => e.isDirectory() && e.name.startsWith("backup-"))
		.map((e) => e.name)
		.sort()
		.reverse();
	for (const old of backups.slice(MAX_BACKUPS_TO_KEEP)) {
		try {
			fs.rmSync(path.join(/* turbopackIgnore: true */ syncDir, old), { recursive: true, force: true });
		} catch {
			// Best-effort
		}
	}
}

function safeUnlink(filePath: string): void {
	try {
		fs.unlinkSync(/* turbopackIgnore: true */ filePath);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
	}
}

function removeDirSafe(dirPath: string): void {
	try {
		fs.rmSync(/* turbopackIgnore: true */ dirPath, { recursive: true, force: true });
	} catch {
		// Best-effort
	}
}

function validateSafeRelPath(relPath: string, baseDir: string): string {
	if (!isSyncedDataRelPath(relPath)) {
		throw new Error(`Invalid sync relative path: ${relPath}`);
	}
	const resolvedBase = path.resolve(/* turbopackIgnore: true */ baseDir);
	const resolvedTarget = path.resolve(/* turbopackIgnore: true */ resolvedBase, relPath);
	const prefix = resolvedBase.endsWith(path.sep) ? resolvedBase : `${resolvedBase}${path.sep}`;
	if (!resolvedTarget.startsWith(prefix)) {
		throw new Error(`Path escapes staging/data boundary: ${relPath}`);
	}
	return resolvedTarget;
}

/**
 * Crash-idempotent recovery of an incomplete `PATHS.data/sync/restore-journal.json`.
 * Must complete BEFORE `initializePlugins()` during startup (`instrumentation.ts`).
 */
export async function recoverPendingSyncRestore(dataDir = PATHS.data): Promise<boolean> {
	const syncDir = path.join(/* turbopackIgnore: true */ dataDir, "sync");
	const journalPath = path.join(/* turbopackIgnore: true */ syncDir, "restore-journal.json");
	const statePath = path.join(/* turbopackIgnore: true */ syncDir, "state.json");

	if (!fs.existsSync(/* turbopackIgnore: true */ journalPath)) return false;

	setRestoreBlocked(true);
	setRestoreSwapping(true);
	let recoverySucceeded = false;
	try {
		let journal: RestoreJournal;
		try {
			const raw = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ journalPath, "utf8"));
			journal = RestoreJournalSchema.parse(raw);
		} catch (err) {
			if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
				recoverySucceeded = true;
				return false;
			}
			const message = err instanceof Error ? err.message : String(err);
			console.error("[sync] Invalid or unreadable restore-journal.json:", err);
			throw new Error(`Invalid or unreadable restore-journal.json: ${message}`, { cause: err });
		}

		const restoreFromBackupIfAbsent = (relPath: string) => {
			const dst = validateSafeRelPath(relPath, dataDir);
			cleanTmpMoveFilesInDir(path.dirname(dst));
			if (fs.existsSync(/* turbopackIgnore: true */ dst)) return;
			const src = validateSafeRelPath(relPath, journal.backupDir);
			if (fs.existsSync(/* turbopackIgnore: true */ src)) {
				moveFileRetryingSync(src, dst);
			}
		};

		if (journal.stage === "committed") {
			fs.mkdirSync(syncDir, { recursive: true });
			writeFileAtomicSync(statePath, `${JSON.stringify(journal.nextState, null, 2)}\n`);
			safeUnlink(journalPath);
			removeDirSafe(journal.stagingDir);
			cleanupOldBackups(syncDir);
			recoverySucceeded = true;
			return true;
		}

		if (journal.stage === "backing_up") {
			// Zero staged files were applied; never unlink stagedFiles in dataDir.
			const rollingBack: RestoreJournal = { ...journal, stage: "rolling_back_restore" };
			writeFileAtomicSync(journalPath, `${JSON.stringify(rollingBack, null, 2)}\n`);
			for (const relPath of journal.originalFiles) {
				restoreFromBackupIfAbsent(relPath);
			}
			pruneAllowedDataDirs(dataDir);
			cleanTmpMoveFilesInDir(journal.backupDir);
			safeUnlink(journalPath);
			removeDirSafe(journal.stagingDir);
			recoverySucceeded = true;
			return true;
		}

		if (journal.stage === "applying") {
			// Step 5 completed; remove all applied stagedFiles before restoring backupDir.
			for (const relPath of journal.stagedFiles) {
				const dst = validateSafeRelPath(relPath, dataDir);
				safeUnlink(dst);
			}
			const rollingBack: RestoreJournal = { ...journal, stage: "rolling_back_restore" };
			writeFileAtomicSync(journalPath, `${JSON.stringify(rollingBack, null, 2)}\n`);
			for (const relPath of journal.originalFiles) {
				restoreFromBackupIfAbsent(relPath);
			}
			pruneAllowedDataDirs(dataDir);
			cleanTmpMoveFilesInDir(journal.backupDir);
			safeUnlink(journalPath);
			removeDirSafe(journal.stagingDir);
			recoverySucceeded = true;
			return true;
		}

		if (journal.stage === "rolling_back_restore") {
			// Do NOT delete stagedFiles; resume restoring missing originalFiles from backupDir.
			for (const relPath of journal.originalFiles) {
				restoreFromBackupIfAbsent(relPath);
			}
			pruneAllowedDataDirs(dataDir);
			cleanTmpMoveFilesInDir(journal.backupDir);
			safeUnlink(journalPath);
			removeDirSafe(journal.stagingDir);
			recoverySucceeded = true;
			return true;
		}

		recoverySucceeded = true;
		return false;
	} finally {
		if (recoverySucceeded) {
			setRestoreSwapping(false);
			setRestoreBlocked(false);
		}
	}
}

export class SyncEngine {
	private readonly dataDir: string;
	private readonly authFile: string;
	private readonly appVersion: string;
	private readonly getProviderFn: (id: SyncProviderId) => SyncRemoteProvider;
	private readonly readSettingsFn: () => UserSettings | null;
	private readonly hasActiveWorkFn: () => boolean;
	private readonly refreshAdmissionFn: () => void;
	private readonly resetWakePipelineFn: () => void;
	private readonly reloadPluginsFn: () => Promise<{ restartRequired: boolean }>;

	private watcher: FSWatcher | null = null;
	private debounceTimer: ReturnType<typeof setTimeout> | null = null;
	private suppressWatch = false;
	private activeSync: Promise<SyncActionResult> | null = null;
	private phase: SyncStatusSnapshot["phase"] = "idle";
	private lastError: string | undefined;
	private remoteRevisionCache: number | undefined;
	private restartRequired = false;
	private fallbackDeviceId: string | undefined;

	constructor(deps: SyncEngineDeps = {}) {
		this.dataDir = path.resolve(/* turbopackIgnore: true */ deps.dataDir ?? PATHS.data);
		this.authFile = path.resolve(/* turbopackIgnore: true */ deps.authFile ?? AUTH_FILE);
		this.appVersion = deps.appVersion ?? packageJson.version;
		this.getProviderFn = deps.getProvider ?? getSyncProvider;
		this.readSettingsFn = deps.readSettings ?? readSettings;
		this.hasActiveWorkFn = deps.hasActiveWork ?? hasActiveWork;
		this.refreshAdmissionFn = deps.refreshAdmission ?? refreshWorkerRequestAdmission;
		this.resetWakePipelineFn = deps.resetWakePipeline ?? resetWakePipelineOnRestore;
		this.reloadPluginsFn = deps.reloadPlugins ?? reloadPluginsAfterRestore;
	}

	private get syncDir(): string {
		return path.join(/* turbopackIgnore: true */ this.dataDir, "sync");
	}

	private get stateFile(): string {
		return path.join(/* turbopackIgnore: true */ this.syncDir, "state.json");
	}

	private get trustFile(): string {
		return trustedPluginsPathFor(path.join(/* turbopackIgnore: true */ this.dataDir, "plugins"));
	}

	private getSyncSettings() {
		const resolved = resolveSettings(this.readSettingsFn());
		return resolved.sync;
	}

	loadState(): LocalSyncState {
		try {
			if (fs.existsSync(/* turbopackIgnore: true */ this.stateFile)) {
				const raw = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ this.stateFile, "utf8"));
				const parsed = LocalSyncStateSchema.safeParse(raw);
				if (parsed.success) {
					this.fallbackDeviceId = parsed.data.deviceId;
					return parsed.data;
				}
			}
		} catch {
			// Fall through to fresh state
		}
		this.fallbackDeviceId ??= randomUUID();
		return {
			version: 1,
			deviceId: this.fallbackDeviceId,
			files: {},
		};
	}

	private saveState(state: LocalSyncState): void {
		fs.mkdirSync(this.syncDir, { recursive: true });
		writeFileAtomicSync(this.stateFile, `${JSON.stringify(state, null, 2)}\n`);
	}

	prunePendingPluginApproval(pluginId: string): void {
		const state = this.loadState();
		if (!state.pendingPluginApprovals?.length) return;
		const filtered = state.pendingPluginApprovals.filter((entry) => entry.id !== pluginId);
		if (filtered.length !== state.pendingPluginApprovals.length) {
			state.pendingPluginApprovals = filtered;
			this.saveState(state);
			emit("sync-changed", {});
		}
	}

	approveCommunityPlugin(id: string, revision: string): void {
		recordTrustedCommunityPlugin(this.trustFile, id, revision);
		const state = this.loadState();
		if (state.pendingPluginApprovals?.length) {
			state.pendingPluginApprovals = state.pendingPluginApprovals.filter(
				(entry) => entry.id !== id,
			);
			this.saveState(state);
		}
		emit("sync-changed", {});
	}

	/**
	 * Scans `PATHS.data` for synced files, rejecting symlinks, verifying
	 * `realpath` stays inside `realpath(PATHS.data)`, enforcing
	 * `isSyncedDataRelPath`, and skipping credential files.
	 */
	async scanLocalDataFiles(): Promise<Record<string, LocalSyncFileMeta>> {
		const result: Record<string, LocalSyncFileMeta> = {};
		if (!fs.existsSync(/* turbopackIgnore: true */ this.dataDir)) return result;

		const realRoot = await fs.promises.realpath(/* turbopackIgnore: true */ this.dataDir);
		const baseline = this.loadState().files;

		const visitDir = async (absDir: string, relPrefix: string): Promise<void> => {
			let entries: fs.Dirent[];
			try {
				entries = await fs.promises.readdir(/* turbopackIgnore: true */ absDir, { withFileTypes: true });
			} catch {
				return;
			}

			for (const entry of entries) {
				const absPath = path.join(/* turbopackIgnore: true */ absDir, entry.name);
				if (entry.isSymbolicLink()) continue;

				let lstat: fs.Stats;
				try {
					lstat = await fs.promises.lstat(/* turbopackIgnore: true */ absPath);
				} catch {
					continue;
				}
				if (lstat.isSymbolicLink()) continue;

				let realEntry: string;
				try {
					realEntry = await fs.promises.realpath(/* turbopackIgnore: true */ absPath);
				} catch {
					continue;
				}
				if (!isPathInside(realRoot, realEntry)) continue;
				if (isCredentialFile(absPath, this.authFile)) continue;

				const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;

				if (lstat.isDirectory()) {
					// Only recurse into top-level allowed directories
					const top = relPath.split("/")[0];
					if (!top || !SYNCED_DATA_DIRS.has(top)) continue;
					await visitDir(absPath, relPath);
					continue;
				}

				if (!lstat.isFile()) continue;
				if (!isSyncedDataRelPath(relPath)) continue;

				const cached = baseline[relPath];
				const md5 =
					cached && cached.size === lstat.size && cached.mtimeMs === lstat.mtimeMs
						? cached.md5
						: await md5FileAsync(absPath);

				result[relPath] = {
					relPath,
					md5,
					size: lstat.size,
					mtimeMs: lstat.mtimeMs,
				};
			}
		};

		await visitDir(this.dataDir, "");
		return result;
	}

	async start(): Promise<void> {
		this.reconcileWatcher();
		const settings = this.getSyncSettings();
		if (settings.enabled && settings.autoSync) {
			try {
				const provider = this.getProviderFn(settings.provider);
				const auth = await provider.getAuthStatus();
				if (auth.connected) {
					await this.syncNow({ direction: "auto" });
				}
			} catch (err) {
				console.error("[sync] Startup sync check failed:", err);
			}
		}
	}

	isWatching(): boolean {
		return this.watcher !== null;
	}

	/** Watch the data dir only while auto-sync is on; close it otherwise. */
	reconcileWatcher(): void {
		const settings = this.getSyncSettings();
		if (settings.enabled && settings.autoSync) this.startWatcher();
		else void this.stop();
	}

	private startWatcher(): void {
		if (this.watcher) return;
		if (!fs.existsSync(/* turbopackIgnore: true */ this.dataDir)) {
			fs.mkdirSync(/* turbopackIgnore: true */ this.dataDir, { recursive: true });
		}
		this.watcher = chokidar.watch(this.dataDir, {
			ignoreInitial: true,
			followSymlinks: false,
			ignored: (p: string) => isSymlinkPath(p) || !isSyncedWatchPath(p, this.dataDir),
			awaitWriteFinish: { stabilityThreshold: 1200, pollInterval: 100 },
		});

		const onFsEvent = () => {
			if (this.suppressWatch || isRestoreBlocked()) return;
			const settings = this.getSyncSettings();
			if (!settings.enabled || !settings.autoSync) return;
			if (this.debounceTimer) clearTimeout(this.debounceTimer);
			this.debounceTimer = setTimeout(() => {
				this.debounceTimer = null;
				if (this.suppressWatch || isRestoreBlocked()) return;
				void this.syncNow({ direction: "auto" });
			}, WATCH_DEBOUNCE_MS);
		};

		this.watcher.on("add", onFsEvent);
		this.watcher.on("change", onFsEvent);
		this.watcher.on("unlink", onFsEvent);
	}

	async stop(): Promise<void> {
		if (this.debounceTimer) {
			clearTimeout(this.debounceTimer);
			this.debounceTimer = null;
		}
		if (this.watcher) {
			const w = this.watcher;
			this.watcher = null;
			await w.close();
		}
	}

	async getStatus(): Promise<SyncStatusSnapshot> {
		const settings = this.getSyncSettings();
		const provider = this.getProviderFn(settings.provider);
		const auth = await provider.getAuthStatus();
		const state = this.loadState();
		const approved = readTrustedPluginsFailClosed(this.trustFile);
		const pendingPluginApprovals = (state.pendingPluginApprovals ?? []).filter(
			(entry) => approved[entry.id]?.revision !== entry.revision,
		);

		return {
			enabled: settings.enabled,
			autoSync: settings.autoSync,
			provider: settings.provider,
			auth,
			phase: this.phase,
			lastSyncedAt: state.lastSyncedAt,
			lastKnownRemoteRevision: state.lastKnownRemoteRevision,
			remoteRevision: this.remoteRevisionCache,
			...(this.restartRequired ? { restartRequired: true } : {}),
			...(pendingPluginApprovals.length > 0 ? { pendingPluginApprovals } : {}),
			...(this.lastError ? { lastError: this.lastError } : {}),
		};
	}

	async handleOAuthConnected(): Promise<void> {
		const settings = this.getSyncSettings();
		this.reconcileWatcher();
		if (!settings.enabled) {
			emit("sync-changed", {});
			return;
		}
		await this.syncNow({ direction: "auto" });
	}

	async syncNow(options?: { direction?: "auto" | "push" | "pull" }): Promise<SyncActionResult> {
		if (this.activeSync) {
			return {
				ok: false,
				status: 409,
				error: "A sync operation is already in progress",
				snapshot: await this.getStatus(),
			};
		}
		const direction = options?.direction ?? "auto";
		const run = this.executeSync(direction);
		this.activeSync = run;
		try {
			return await run;
		} finally {
			if (this.activeSync === run) {
				this.activeSync = null;
			}
		}
	}

	async resolveConflict(choice: SyncResolutionChoice): Promise<SyncActionResult> {
		return this.syncNow({ direction: choice === "use_local" ? "push" : "pull" });
	}

	async disconnect(): Promise<void> {
		const settings = this.getSyncSettings();
		const provider = this.getProviderFn(settings.provider);
		await this.stop();
		await provider.disconnect();
		safeUnlink(this.stateFile);
		this.phase = "idle";
		this.lastError = undefined;
		this.remoteRevisionCache = undefined;
		emit("sync-changed", {});
	}

	private async executeSync(direction: "auto" | "push" | "pull"): Promise<SyncActionResult> {
		const settings = this.getSyncSettings();
		const provider = this.getProviderFn(settings.provider);
		const auth = await provider.getAuthStatus();
		if (!auth.connected) {
			return {
				ok: false,
				status: 400,
				error: "Sync provider is not connected",
				snapshot: await this.getStatus(),
			};
		}

		if (this.phase === "needs_resolution" && direction === "auto") {
			return {
				ok: false,
				status: 409,
				error: "Sync conflict requires resolution before auto-sync can continue",
				snapshot: await this.getStatus(),
			};
		}

		try {
			const state = this.loadState();
			const { rootId } = await provider.ensureRoot({
				...(state.remoteRootId ? { rootId: state.remoteRootId } : {}),
				...(state.manifestFileId ? { manifestFileId: state.manifestFileId } : {}),
			});
			if (state.remoteRootId && state.remoteRootId !== rootId) {
				// A different remote root: its manifest id, revision and file base describe another folder.
				delete state.manifestFileId;
				delete state.lastKnownRemoteRevision;
				state.files = {};
			}
			const { manifest: remoteManifest, manifestFileId } = await provider.readManifest();
			this.remoteRevisionCache = remoteManifest?.revision;

			if (direction === "auto" && remoteManifest !== null) {
				const isInitialConflict =
					state.lastKnownRemoteRevision === undefined &&
					remoteManifest.deviceId !== state.deviceId;
				const isRevisionConflict =
					remoteManifest.deviceId !== state.deviceId &&
					remoteManifest.revision !== state.lastKnownRemoteRevision;

				if (isInitialConflict || isRevisionConflict) {
					this.phase = "needs_resolution";
					this.lastError = undefined;
					emit("sync-changed", {});
					return {
						ok: false,
						status: 409,
						error: "Remote data differs from local device; resolution required",
						snapshot: await this.getStatus(),
					};
				}
			}

			if (direction === "pull") {
				if (!remoteManifest) {
					this.phase = "idle";
					this.lastError = undefined;
					emit("sync-changed", {});
					return { ok: true, status: 200, snapshot: await this.getStatus() };
				}
				return await this.executePull(provider, rootId, remoteManifest, manifestFileId, state);
			}

			if (direction === "push") {
				return await this.executePush(provider, rootId, remoteManifest, manifestFileId, state, true);
			}

			// direction === "auto"
			if (!remoteManifest) {
				return await this.executePush(provider, rootId, null, manifestFileId, state, false);
			}

			const localFiles = await this.scanLocalDataFiles();
			const diff = computeSyncDiff(localFiles, remoteManifest, state, { direction: "auto" });

			if (diff.toDownload.length > 0 || diff.toDeleteLocal.length > 0) {
				return await this.executePull(provider, rootId, remoteManifest, manifestFileId, state);
			}

			if (
				diff.toUpload.length > 0 ||
				diff.toUpdate.length > 0 ||
				diff.toDeleteRemote.length > 0
			) {
				return await this.executePush(provider, rootId, remoteManifest, manifestFileId, state, false);
			}

			// Already in sync
			state.remoteRootId = rootId;
			if (manifestFileId) state.manifestFileId = manifestFileId;
			state.lastKnownRemoteRevision = remoteManifest.revision;
			state.lastSyncedAt = new Date().toISOString();
			this.saveState(state);
			this.phase = "idle";
			this.lastError = undefined;
			emit("sync-changed", {});
			return { ok: true, status: 200, snapshot: await this.getStatus() };
		} catch (err) {
			this.phase = "error";
			this.lastError = err instanceof Error ? err.message : String(err);
			emit("sync-changed", {});
			return {
				ok: false,
				status: 500,
				error: this.lastError,
				snapshot: await this.getStatus(),
			};
		}
	}

	private recordLocallyEnabledCommunityPlugins(): void {
		const pluginsStatePath = path.join(/* turbopackIgnore: true */ this.dataDir, "plugins-state.json");
		const pluginsDir = path.join(/* turbopackIgnore: true */ this.dataDir, "plugins");
		if (!fs.existsSync(/* turbopackIgnore: true */ pluginsStatePath)) return;
		try {
			const raw = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ pluginsStatePath, "utf8")) as {
				enabled?: Record<string, boolean>;
			};
			if (!raw.enabled || typeof raw.enabled !== "object") return;
			for (const [id, isEnabled] of Object.entries(raw.enabled)) {
				if (isEnabled !== true || CORE_PLUGIN_ID_SET.has(id)) continue;
				const pluginRootDir = path.join(/* turbopackIgnore: true */ pluginsDir, id);
				if (!fs.existsSync(/* turbopackIgnore: true */ pluginRootDir)) continue;
				try {
					const rev = computeCommunityPluginRevision(pluginRootDir, id, this.appVersion);
					if (rev) {
						recordTrustedCommunityPlugin(this.trustFile, id, rev);
					}
				} catch {
					// Skip unhashable community plugins
				}
			}
		} catch {
			// Ignore unreadable plugins-state.json
		}
	}

	private async executePush(
		provider: SyncRemoteProvider,
		rootId: string,
		remoteManifest: RemoteSyncManifest | null,
		manifestFileId: string | undefined,
		state: LocalSyncState,
		forceOverwriteRemote: boolean,
	): Promise<SyncActionResult> {
		this.phase = "syncing";
		this.lastError = undefined;
		emit("sync-changed", {});

		this.recordLocallyEnabledCommunityPlugins();

		const localFiles = await this.scanLocalDataFiles();
		const nextFiles: RemoteSyncManifest["files"] = {};

		if (forceOverwriteRemote && remoteManifest) {
			// Delete remote files not present locally
			for (const [relPath, entry] of Object.entries(remoteManifest.files)) {
				if (!localFiles[relPath]) {
					await provider.deleteFile(entry.remoteId);
				}
			}
			// Upload new or changed files, reuse unchanged remote entries
			for (const [relPath, localMeta] of Object.entries(localFiles)) {
				const existing = remoteManifest.files[relPath];
				if (existing && existing.md5 === localMeta.md5) {
					nextFiles[relPath] = existing;
				} else {
					const uploaded = await provider.uploadFile(
						relPath,
						path.join(/* turbopackIgnore: true */ this.dataDir, relPath),
						existing?.remoteId,
					);
					nextFiles[relPath] = {
						remoteId: uploaded.remoteId,
						md5: localMeta.md5,
						size: localMeta.size,
						mtimeMs: localMeta.mtimeMs,
					};
				}
			}
		} else {
			const diff = computeSyncDiff(localFiles, remoteManifest, state, { direction: "push" });
			// Start from existing remote manifest files
			if (remoteManifest) {
				for (const [relPath, entry] of Object.entries(remoteManifest.files)) {
					nextFiles[relPath] = entry;
				}
			}
			for (const relPath of diff.toDeleteRemote) {
				const existing = nextFiles[relPath];
				if (existing) {
					await provider.deleteFile(existing.remoteId);
					delete nextFiles[relPath];
				}
			}
			for (const relPath of [...diff.toUpload, ...diff.toUpdate]) {
				const localMeta = localFiles[relPath];
				if (!localMeta) continue;
				const existing = nextFiles[relPath];
				const uploaded = await provider.uploadFile(
					relPath,
					path.join(/* turbopackIgnore: true */ this.dataDir, relPath),
					existing?.remoteId,
				);
				nextFiles[relPath] = {
					remoteId: uploaded.remoteId,
					md5: localMeta.md5,
					size: localMeta.size,
					mtimeMs: localMeta.mtimeMs,
				};
			}
		}

		const nextRevision = (remoteManifest?.revision ?? state.lastKnownRemoteRevision ?? 0) + 1;
		const nowIso = new Date().toISOString();
		const nextManifest: RemoteSyncManifest = {
			version: 1,
			deviceId: state.deviceId,
			revision: nextRevision,
			updatedAt: nowIso,
			files: nextFiles,
		};

		// Only the id read from the current root: a remembered id may point into another folder.
		const newManifestFileId = await provider.writeManifest(nextManifest, manifestFileId);

		const nextStateFiles: LocalSyncState["files"] = {};
		for (const [relPath, entry] of Object.entries(nextFiles)) {
			const localMeta = localFiles[relPath];
			nextStateFiles[relPath] = {
				remoteId: entry.remoteId,
				md5: entry.md5,
				size: localMeta?.size ?? entry.size,
				mtimeMs: localMeta?.mtimeMs ?? entry.mtimeMs,
			};
		}

		const nextState: LocalSyncState = {
			version: 1,
			deviceId: state.deviceId,
			remoteRootId: rootId,
			manifestFileId: newManifestFileId,
			lastKnownRemoteRevision: nextRevision,
			lastSyncedAt: nowIso,
			...(state.pendingPluginApprovals?.length
				? { pendingPluginApprovals: state.pendingPluginApprovals }
				: {}),
			files: nextStateFiles,
		};
		this.saveState(nextState);
		this.remoteRevisionCache = nextRevision;
		this.phase = "idle";
		this.lastError = undefined;
		emit("sync-changed", {});

		return { ok: true, status: 200, snapshot: await this.getStatus() };
	}

	private async executePull(
		provider: SyncRemoteProvider,
		rootId: string,
		remoteManifest: RemoteSyncManifest,
		manifestFileId: string | undefined,
		state: LocalSyncState,
	): Promise<SyncActionResult> {
		// Step 1: Pre-flight active work check before any network download
		if (this.hasActiveWorkFn()) {
			return {
				ok: false,
				status: 409,
				error: "Active work is in progress; cannot restore right now",
				snapshot: await this.getStatus(),
			};
		}

		this.phase = "restoring";
		this.lastError = undefined;
		emit("sync-changed", {});

		const stagingDir = path.join(/* turbopackIgnore: true */ this.syncDir, `staging-${randomUUID()}`);
		fs.mkdirSync(stagingDir, { recursive: true });

		try {
			// Step 2: Validate, stage & enforce community plugin trust boundary
			const stagedFiles: string[] = [];
			const nextStateFiles: LocalSyncState["files"] = {};

			for (const [relPath, entry] of Object.entries(remoteManifest.files)) {
				const stagedAbs = validateSafeRelPath(relPath, stagingDir);
				fs.mkdirSync(path.dirname(stagedAbs), { recursive: true });
				await provider.downloadFile(entry.remoteId, stagedAbs);
				stagedFiles.push(relPath);
				const stat = fs.statSync(/* turbopackIgnore: true */ stagedAbs);
				nextStateFiles[relPath] = {
					remoteId: entry.remoteId,
					md5: entry.md5,
					size: stat.size,
					mtimeMs: stat.mtimeMs,
				};
			}

			// Community Plugin Trust Gate (fail-closed)
			const pendingPluginApprovals: Array<{ id: string; revision: string }> = [];
			const stagedPluginsStatePath = path.join(/* turbopackIgnore: true */ stagingDir, "plugins-state.json");
			if (fs.existsSync(/* turbopackIgnore: true */ stagedPluginsStatePath)) {
				const approved = readTrustedPluginsFailClosed(this.trustFile);
				let parsedState: { version?: number; enabled?: Record<string, boolean> } | null = null;
				try {
					parsedState = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ stagedPluginsStatePath, "utf8")) as {
						version?: number;
						enabled?: Record<string, boolean>;
					};
				} catch {
					parsedState = null;
				}

				if (parsedState && parsedState.enabled && typeof parsedState.enabled === "object") {
					let modified = false;
					const stagedPluginsDir = path.join(/* turbopackIgnore: true */ stagingDir, "plugins");
					for (const [pluginId, isEnabled] of Object.entries(parsedState.enabled)) {
						if (isEnabled !== true || CORE_PLUGIN_ID_SET.has(pluginId)) continue;
						const stagedPluginDir = path.join(/* turbopackIgnore: true */ stagedPluginsDir, pluginId);
						if (!fs.existsSync(/* turbopackIgnore: true */ stagedPluginDir)) continue;

						let stagedRev = "";
						let hashable = false;
						try {
							stagedRev = computeCommunityPluginRevision(stagedPluginDir, pluginId, this.appVersion);
							hashable = stagedRev.length > 0;
						} catch {
							hashable = false;
						}

						if (!hashable || approved[pluginId]?.revision !== stagedRev) {
							parsedState.enabled[pluginId] = false;
							modified = true;
							pendingPluginApprovals.push({ id: pluginId, revision: stagedRev });
						}
					}

					if (modified) {
						writeFileAtomicSync(
							stagedPluginsStatePath,
							`${JSON.stringify(parsedState, null, 2)}\n`,
						);
						const sanitizedMeta = md5FileSync(stagedPluginsStatePath);
						const existingEntry = nextStateFiles["plugins-state.json"];
						if (existingEntry) {
							nextStateFiles["plugins-state.json"] = {
								...existingEntry,
								md5: sanitizedMeta.md5,
								size: sanitizedMeta.size,
								mtimeMs: sanitizedMeta.mtimeMs,
							};
						}
					}
				}
			}

			const nowIso = new Date().toISOString();
			const nextState: LocalSyncState = {
				version: 1,
				deviceId: state.deviceId,
				remoteRootId: rootId,
				...(manifestFileId ?? state.manifestFileId
					? { manifestFileId: manifestFileId ?? state.manifestFileId }
					: {}),
				lastKnownRemoteRevision: remoteManifest.revision,
				lastSyncedAt: nowIso,
				...(pendingPluginApprovals.length > 0 ? { pendingPluginApprovals } : {}),
				files: nextStateFiles,
			};

			// Step 3: Close write-gate & disk-swap gate, then re-verify synchronously
			this.suppressWatch = true;
			setRestoreBlocked(true);
			setRestoreSwapping(true);

			if (this.hasActiveWorkFn()) {
				setRestoreSwapping(false);
				setRestoreBlocked(false);
				this.suppressWatch = false;
				removeDirSafe(stagingDir);
				this.phase = "idle";
				emit("sync-changed", {});
				return {
					ok: false,
					status: 409,
					error: "Active work started before restore swap",
					snapshot: await this.getStatus(),
				};
			}

			let refreshSucceeded = false;
			let keepGatesClosed = false;
			try {
				const localFiles = await this.scanLocalDataFiles();
				const originalFiles = Object.keys(localFiles);
				const backupDir = path.join(/* turbopackIgnore: true */ this.syncDir, `backup-${Date.now()}`);
				const journalPath = path.join(/* turbopackIgnore: true */ this.syncDir, "restore-journal.json");

				// Step 4: Write-ahead journal BEFORE moving any file
				const journal: RestoreJournal = {
					version: 1,
					stage: "backing_up",
					backupDir,
					stagingDir,
					originalFiles,
					stagedFiles,
					nextState,
				};
				fs.mkdirSync(this.syncDir, { recursive: true });
				writeFileAtomicSync(journalPath, `${JSON.stringify(journal, null, 2)}\n`);

				try {
					// Step 5: Move current local synced files into backupDir & prune empty subdirs
					for (const relPath of originalFiles) {
						const src = validateSafeRelPath(relPath, this.dataDir);
						if (fs.existsSync(/* turbopackIgnore: true */ src)) {
							const dst = validateSafeRelPath(relPath, backupDir);
							moveFileRetryingSync(src, dst);
						}
					}
					pruneAllowedDataDirs(this.dataDir);

					// Step 6: Update journal to applying, then move staged files into dataDir
					writeFileAtomicSync(
						journalPath,
						`${JSON.stringify({ ...journal, stage: "applying" } satisfies RestoreJournal, null, 2)}\n`,
					);
					for (const relPath of stagedFiles) {
						const src = validateSafeRelPath(relPath, stagingDir);
						const dst = validateSafeRelPath(relPath, this.dataDir);
						moveFileRetryingSync(src, dst);
					}

					// Step 7: Commit phase BEFORE writing state.json
					writeFileAtomicSync(
						journalPath,
						`${JSON.stringify({ ...journal, stage: "committed" } satisfies RestoreJournal, null, 2)}\n`,
					);

					// Step 8: Write state.json, remove journal, stagingDir, and older backups
					this.saveState(nextState);
					safeUnlink(journalPath);
					removeDirSafe(stagingDir);
					cleanupOldBackups(this.syncDir);
				} catch (swapErr) {
					try {
						await recoverPendingSyncRestore(this.dataDir);
					} catch (recoveryErr) {
						keepGatesClosed = true;
						throw new Error(
							`Restore swap failed (${swapErr instanceof Error ? swapErr.message : String(swapErr)}) and recovery failed (${recoveryErr instanceof Error ? recoveryErr.message : String(recoveryErr)})`,
							{ cause: recoveryErr },
						);
					}
					throw swapErr;
				}

				// Post-Restore In-Memory Refresh
				this.refreshAdmissionFn();
				this.reconcileWatcher();
				this.resetWakePipelineFn();
				const reloadResult = await this.reloadPluginsFn();
				if (reloadResult.restartRequired) {
					this.restartRequired = true;
				}
				refreshSucceeded = true;
			} finally {
				if (!keepGatesClosed) {
					setRestoreSwapping(false);
					setRestoreBlocked(false);
				}
				this.suppressWatch = false;
			}

			if (refreshSucceeded) {
				this.remoteRevisionCache = remoteManifest.revision;
				this.phase = "idle";
				this.lastError = undefined;
				emit("chats-changed", {});
				emit("chat-organization-changed", {});
				emit("sources-changed", {});
				emit("topics-changed", {});
				emit("workspaces-changed", {});
				emit("plugins-changed", {});
				emit("settings-changed", {});
				emit("sync-changed", {});
			}

			return { ok: true, status: 200, snapshot: await this.getStatus() };
		} catch (err) {
			removeDirSafe(stagingDir);
			throw err;
		}
	}
}

interface LhSyncEngineGlobal {
	__lhSyncEngine?: SyncEngine;
}

/** Singleton SyncEngine pinned on `globalThis.__lhSyncEngine`. */
export function getSyncEngine(): SyncEngine {
	const g = globalThis as typeof globalThis & LhSyncEngineGlobal;
	return (g.__lhSyncEngine ??= new SyncEngine());
}
