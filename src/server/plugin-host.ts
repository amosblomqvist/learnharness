import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { z } from "zod";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { COMMUNITY_STAGE_PREFIX, PLUGIN_API_VERSION, PLUGIN_ID_PATTERN, parsePluginManifest } from "../core/plugins.ts";
import { validatePluginSchema } from "../core/plugin-validation.ts";
import { createPluginQuestionParameters, preparePluginQuestionType } from "../core/plugin-questions.ts";
import type { PluginQuestionVariant } from "../core/plugin-questions.ts";
import type { NativePluginQuestionDefinition } from "../agent/plugin-question-tools.ts";
import { preparePluginProblemType, createPluginProblemParameters, type NativePluginProblemDefinition } from "../core/plugin-problems.ts";
import type { NativePluginProblemContribution } from "../agent/plugin-problem-tools.ts";
import type { PluginAgentKind, PluginBackendContext, PluginBackendDocumentService, PluginBackendModule, PluginCleanup, PluginFrontendContext, PluginInfo, PluginInference, PluginInstructions, PluginLearningData, PluginManifest, PluginNotification, PluginSubagentService, PluginToolContext, PluginTools, PluginWebService } from "../core/plugins.ts";
import type { AnyAgentTool } from "../agent/tool-execute.ts";
import type { PluginAgentService } from "../core/plugin-agents.ts";
import type { PluginWorkerService } from "../core/plugin-workers.ts";
import type { ServerEvent } from "../core/events.ts";
import { safePluginDataDirectory } from "../store/plugin-data-paths.ts";
import { PLUGIN_MODE_ID_PATTERN, preparePluginMode } from "../core/plugin-modes.ts";
import type { PluginModeMetadata, PluginWorkspaceCreateContext } from "../core/plugins.ts";
import { parseWorkspaceId, parseWorkspaceTitle, resolveWorkspaceAvailability, type WorkspaceAvailability, type WorkspaceDeletionJournalEntry, type WorkspaceId, type WorkspaceReconciliation, type WorkspaceRecord } from "../core/workspaces.ts";
import type { PluginWorkspaceStateStore } from "../core/ports.ts";
import { compareCommunityVersions, compatibleCommunityRelease, REPOSITORY_PATTERN, SHA256_PATTERN, type CommunityFeed, type CommunityListing, type CommunityRelease } from "../core/community-catalog.ts";
import type { PluginUpdateSettings } from "../core/plugin-update-settings.ts";
import { CatalogRollbackError, catalogTreeDigest, publishCatalogFiles, publishCatalogInstall, recoverCatalogPublications, removeCatalogFiles, retireCatalogRecovery, readStoreSourceMetadata, STORE_SOURCE_FILE, type CatalogRecovery } from "./community-plugin-files.ts";
import { verifyCommunityPluginPackage } from "./community-plugin-package.ts";
import { catalogUpdateId, createCommunityUpdateStore, verifyCommunityUpdate, type StagedCommunityUpdate } from "./community-plugin-updates.ts";

/** Expected host/transport failure. Exceptions thrown by plugin handlers stay ordinary 500 errors. */
export class PluginHostError extends Error {
	constructor(public readonly status: number, message: string) {
		super(message); this.name = "PluginHostError";
		Object.defineProperty(this, Symbol.for("learnharness.plugin-host-error"), { value: true });
	}
}
/** Works across Next module instances holding the same process-global host. */
export function isPluginHostError(error: unknown): error is { status: number; message: string } {
	if (!error || typeof error !== "object") return false;
	try {
		const value = error as Record<string | symbol, unknown>;
		return value[Symbol.for("learnharness.plugin-host-error")] === true &&
			typeof value.message === "string" && typeof value.status === "number" &&
			[400, 404, 409, 413, 500, 503].includes(value.status);
	} catch { return false; }
}

export interface PluginHostDependencies {
	directory: string;
	/** App-owned flat built packages and a separate writable data root. */
	core?: { directory: string; dataDirectory: string; ids: readonly string[] };
	appVersion: string;
	createServices(info: { manifest: PluginManifest; directory: string; dataDirectory: string; signal: AbortSignal; cleanup: (fn: PluginCleanup) => void }): {
		learning: PluginLearningData; inference: PluginInference; agents: PluginAgentService; workers: PluginWorkerService;
		createBackgroundTool: PluginBackendContext["createBackgroundTool"];
		web?: PluginWebService;
		subagents?: PluginSubagentService;
		documents?: PluginBackendDocumentService;
	};
	/** One process-wide pure converter; no backend services are needed for uploads. */
	convertDocument?: (request: Request, signal: AbortSignal) => ReturnType<PluginFrontendContext["documents"]["toMarkdown"]>;
	onChange?: (communityEnabled: boolean) => void;
	onNotification?: (notification: PluginNotification) => void;
	subscribeEvents?: (listener: (event: ServerEvent) => void) => () => void;
	/** Startup installation/recovery failures, including failures before a package directory exists. */
	installationErrors?: Record<string, string>;
	workspaces?: {
		create(input: { pluginId: string; modeId: string; title: string }): WorkspaceRecord;
		read(id: WorkspaceId): WorkspaceRecord | null;
		rename(id: WorkspaceId, title: string): WorkspaceRecord;
		delete(id: WorkspaceId): void;
		inspect?(): WorkspaceReconciliation;
		recoverOrphan?(id: WorkspaceId): void;
		removeMissingReference?(id: WorkspaceId): void;
		readDeletionJournal?(): WorkspaceDeletionJournalEntry[];
		recordPendingDeletion?(entry: WorkspaceDeletionJournalEntry): void;
		clearPendingDeletion?(id: WorkspaceId): void;
	};
	workspaceStateStore?: PluginWorkspaceStateStore;
	onWorkspaceDeleted?: (id: WorkspaceId) => void;
	onWorkspaceChanged?: () => void;
	onApproveCommunityPlugin?: (id: string, revision: string) => void | Promise<void>;
	/** Recover task records after publication recovery, before discovery. */
	recoverTaskRecords?: () => Record<string, string>;
	/** Same bounded, credential-free catalog reader used by the HTTP adapter. */
	readCommunityCatalog?: (signal: AbortSignal) => Promise<CommunityFeed>;
	downloadCommunityUpdate?: (listing: CommunityListing, release: CommunityRelease, signal: AbortSignal) => Promise<Buffer>;
	/** In-process cadence only; the monotonic clock is injectable for tests. */
	automaticUpdateClock?: { now(): number; schedule(run: () => void, delay: number): () => void };
}
interface Instructions { agents: Set<PluginAgentKind>; text: string }
interface Tools { agents: Set<PluginAgentKind>; create: PluginTools["create"] }
type QuestionDefinition = NativePluginQuestionDefinition;
/** Frozen per-turn provenance, admitted atomically with ordinary package contributions. */
export interface PluginQuestionContribution {
	pluginId: string;
	definition: QuestionDefinition;
	variant: PluginQuestionVariant;
	signal: AbortSignal;
	requireActive(): void;
}
export type PluginQuestionResolution =
	| { status: "available"; definition: QuestionDefinition; signal: AbortSignal; requireActive(): void }
	| { status: "incompatible" }
	| { status: "unavailable" };
export type PluginProblemResolution =
	| { status: "available"; definition: NativePluginProblemDefinition; signal: AbortSignal; requireActive(): void }
	| { status: "incompatible" | "unavailable" };
export interface PluginAgentContributions { instructions: string[]; tools: AnyAgentTool[]; questionTypes?: PluginQuestionContribution[]; problemTypes?: NativePluginProblemContribution[] }
interface Activation {
	controller: AbortController;
	cleanups: PluginCleanup[];
	handlers: Map<string, (input: unknown) => unknown | Promise<unknown>>;
	instructions: Set<Instructions>;
	tools: Set<Tools>;
	questions: Map<string, QuestionDefinition>;
	problems: Map<string, NativePluginProblemDefinition>;
	modes: Map<string, { metadata: PluginModeMetadata; initializeWorkspace: (context: PluginWorkspaceCreateContext) => void | Promise<void> }>;
	dataDirectory: string;
	ready: boolean;
	pending?: Promise<PluginCleanup | void>;
	lateCleanups: Set<Promise<void>>;
}
interface Package {
	info: PluginInfo;
	rootDirectory: string;
	directory: string;
	files: Map<string, Buffer>;
	activation?: Activation;
	backend?: PluginBackendModule;
	// Code admission may leave module caches even after cooperative disabling.
	everActivated?: boolean;
	restart?: string;
	blocked?: boolean;
	contributionWarning?: string;
	/** Per-package retirement gate, including a late activation and cleanup. */
	retiring?: Promise<void>;
}
interface CatalogInstall { repository: string; revision: string; tree: string }
interface State { version: 1; enabled: Record<string, boolean>; /** Absent until a choice is stored. */ communityEnabled?: boolean; catalog: Record<string, CatalogInstall>; automaticUpdates: Record<string, string> }
const AUTOMATIC_PERIOD = 24 * 60 * 60 * 1000;
const automaticUpdateClock = {
	now: () => performance.now(),
	schedule(run: () => void, delay: number) { const timer = setTimeout(run, delay); timer.unref(); return () => clearTimeout(timer); },
};
const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);
const exists = (p: string) => { try { fs.lstatSync(p); return true; } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return false; throw e; } };
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const operationId = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
// Common native provider subset: no punctuation, leading digit, or >64-char names.
const nativeToolName = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const agentKinds: readonly PluginAgentKind[] = ["prober", "teacher", "practice"];
function targets(agents: PluginAgentKind[]): Set<PluginAgentKind> {
	if (!Array.isArray(agents) || !agents.length || !agents.every(agent => agentKinds.includes(agent))) throw new Error("Plugin contributions require explicit nonempty prober/teacher/practice targets");
	return new Set(agents);
}
const safeSegment = (p: string) => /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(p);

function readStateSource(filename: string): Buffer | undefined {
	if (!exists(filename)) return undefined;
	if (!fs.lstatSync(filename).isFile() || fs.lstatSync(filename).isSymbolicLink()) throw new Error("Unsafe plugins-state.json");
	return fs.readFileSync(/* turbopackIgnore: true */ filename);
}
function readState(filename: string): State { return parseState(readStateSource(filename)); }
function parseState(source: Buffer | undefined): State {
	if (source === undefined) return { version: 1, enabled: Object.create(null), communityEnabled: false, catalog: Object.create(null), automaticUpdates: Object.create(null) };
	const value: unknown = JSON.parse(source.toString("utf8"));
	if (!object(value) || value.version !== 1 || !object(value.enabled)) throw new Error("Invalid or unsupported plugins-state.json");
	const enabled: Record<string, boolean> = Object.create(null);
	for (const [id, flag] of Object.entries(value.enabled)) {
		if (!PLUGIN_ID_PATTERN.test(id) || typeof flag !== "boolean") throw new Error("Invalid plugins-state.json enabled entry");
		enabled[id] = flag;
	}
	if (value.communityEnabled !== undefined && typeof value.communityEnabled !== "boolean") throw new Error("Invalid community plugin mode");
	const catalog: State["catalog"] = Object.create(null);
	if (value.catalog !== undefined) {
		if (!object(value.catalog)) throw new Error("Invalid catalog plugin state");
		for (const [id, install] of Object.entries(value.catalog)) {
			if (!PLUGIN_ID_PATTERN.test(id) || !object(install) || typeof install.repository !== "string" || !REPOSITORY_PATTERN.test(install.repository) || typeof install.revision !== "string" || !SHA256_PATTERN.test(install.revision) || typeof install.tree !== "string" || !SHA256_PATTERN.test(install.tree)) throw new Error("Invalid catalog plugin state entry");
			catalog[id] = { repository: install.repository, revision: install.revision, tree: install.tree };
		}
	}
	const automaticUpdates: State["automaticUpdates"] = Object.create(null);
	if (value.automaticUpdates !== undefined) {
		if (!Array.isArray(value.automaticUpdates)) throw new Error("Invalid automatic plugin update preferences");
		for (const item of value.automaticUpdates) {
			if (!object(item) || typeof item.id !== "string" || !catalogUpdateId(item.id) || typeof item.repository !== "string" || !REPOSITORY_PATTERN.test(item.repository) || Object.hasOwn(automaticUpdates, item.id)) throw new Error("Invalid automatic plugin update preference");
			automaticUpdates[item.id] = item.repository;
		}
	}
	return { version: 1, enabled, communityEnabled: value.communityEnabled, catalog, automaticUpdates };
}
function writeState(filename: string, state: State | Buffer): void {
	let serialized: string | Buffer;
	if (Buffer.isBuffer(state)) serialized = state;
	else {
		const { automaticUpdates, ...existing } = state;
		const optedIn = Object.keys(automaticUpdates).sort().map(id => ({ id, repository: automaticUpdates[id] }));
		serialized = JSON.stringify(optedIn.length ? { ...existing, automaticUpdates: optedIn } : existing);
	}
	const temp = `${filename}.${randomUUID()}.tmp`;
	try {
		const fd = fs.openSync(temp, "wx", 0o600);
		try { fs.writeFileSync(fd, serialized); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
		fs.renameSync(temp, filename);
	} catch (error) {
		if (exists(temp)) fs.unlinkSync(temp);
		throw error;
	}
}
function regularFile(root: string, relative: string): string {
	const segments = relative.split("/");
	if (!segments.every(safeSegment)) throw new Error("Invalid plugin file path");
	let current = root;
	if (!fs.lstatSync(root).isDirectory() || fs.lstatSync(root).isSymbolicLink()) throw new Error("Unsafe plugin directory");
	const realRoot = fs.realpathSync(/* turbopackIgnore: true */ root);
	for (let i = 0; i < segments.length; i++) {
		current = path.join(current, segments[i]!);
		const stat = fs.lstatSync(current);
		if (stat.isSymbolicLink() || (i === segments.length - 1 ? !stat.isFile() : !stat.isDirectory())) throw new Error("Symlinks and non-files are not plugin assets");
		const real = fs.realpathSync(/* turbopackIgnore: true */ current);
		if (!real.startsWith(realRoot + path.sep)) throw new Error("Plugin file escapes its package");
	}
	return current;
}
function pluginRoot(directory: string): void {
	const stat = fs.lstatSync(directory);
	if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsafe plugin directory");
}
function snapshot(rootDirectory: string, id: string, appVersion: string, origin: "core" | "community"): Package {
	pluginRoot(rootDirectory);
	const directory = origin === "core" ? rootDirectory : path.join(/* turbopackIgnore: true */ rootDirectory, "dist");
	if (!exists(directory)) throw new Error("Missing plugin build: expected dist/manifest.json. Build the plugin into dist/ or install a built package there.");
	pluginRoot(directory);
	const files = new Map<string, Buffer>();
	const manifestBytes = fs.readFileSync(/* turbopackIgnore: true */ regularFile(directory, "manifest.json"));
	const manifest = Object.freeze(parsePluginManifest(JSON.parse(manifestBytes.toString("utf8")), id, appVersion));
	function collect(relative: string): void {
		for (const name of fs.readdirSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ directory, relative)).sort()) {
			if (!safeSegment(name) || (!relative && name === "data")) continue;
			const file = relative ? `${relative}/${name}` : name;
			const stat = fs.lstatSync(path.join(directory, file));
			if (stat.isSymbolicLink()) throw new Error(`Symlinks are not allowed in plugin package files: ${file}`);
			if (stat.isDirectory()) {
				if (file === "assets" || file.startsWith("assets/")) collect(file);
			} else if (stat.isFile()) files.set(file, fs.readFileSync(/* turbopackIgnore: true */ regularFile(directory, file)));
			else throw new Error(`Invalid plugin file: ${file}`);
		}
	}
	collect("");
	for (const entry of [manifest.main, manifest.backend, manifest.styles]) if (entry && !files.has(entry)) throw new Error(`Missing plugin entry: ${entry}`);
	const hash = createHash("sha256");
	for (const [file, bytes] of files) { hash.update(`${file.length}:${file}:${bytes.length}:`); hash.update(bytes); }
	return { rootDirectory, directory, files, info: { id, origin, manifest, enabled: false, status: "disabled", revision: hash.digest("hex") } };
}
const mimeTypes: Record<string, string> = {
	".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
	".woff": "font/woff", ".woff2": "font/woff2", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8",
};

const TrustedPluginsSchema = z.object({
	version: z.literal(1),
	approved: z.record(z.string(), z.object({
		revision: z.string().min(1),
		approvedAt: z.string(),
	})),
});

interface LhPluginBackendGlobal {
	__lhLoadedPluginBackends?: Map<string, string>;
}

function loadedPluginBackends(): Map<string, string> {
	const g = globalThis as typeof globalThis & LhPluginBackendGlobal;
	return (g.__lhLoadedPluginBackends ??= new Map<string, string>());
}

export function trustedPluginsPathFor(pluginDirectory: string): string {
	return path.resolve(/* turbopackIgnore: true */ pluginDirectory, "..", "sync", "trusted-plugins.json");
}

export function readTrustedCommunityRevisions(trustFile: string): Record<string, string> {
	try {
		const stat = fs.lstatSync(/* turbopackIgnore: true */ trustFile);
		if (stat.isSymbolicLink() || !stat.isFile()) return {};
		const raw = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ trustFile, "utf8"));
		const parsed = TrustedPluginsSchema.safeParse(raw);
		if (!parsed.success) return {};
		const out: Record<string, string> = Object.create(null);
		for (const [id, entry] of Object.entries(parsed.data.approved)) {
			out[id] = entry.revision;
		}
		return out;
	} catch {
		return {};
	}
}

export function recordTrustedCommunityPlugin(trustFile: string, id: string, revision: string): void {
	const syncDir = path.dirname(trustFile);
	try {
		const dirStat = fs.lstatSync(/* turbopackIgnore: true */ syncDir);
		if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
			throw new PluginHostError(500, "Unsafe sync trust directory");
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			if (error instanceof PluginHostError) throw error;
			throw new PluginHostError(500, "Unsafe sync trust directory");
		}
	}
	let data: z.infer<typeof TrustedPluginsSchema> = { version: 1, approved: {} };
	let fileExists = false;
	try {
		const stat = fs.lstatSync(/* turbopackIgnore: true */ trustFile);
		if (stat.isSymbolicLink() || !stat.isFile()) {
			throw new PluginHostError(500, "Unsafe trusted-plugins.json");
		}
		fileExists = true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			if (error instanceof PluginHostError) throw error;
			throw new PluginHostError(500, "Unsafe trusted-plugins.json");
		}
	}
	if (fileExists) {
		try {
			const parsed = TrustedPluginsSchema.safeParse(JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ trustFile, "utf8")));
			if (!parsed.success) throw new PluginHostError(500, "Corrupt trusted-plugins.json");
			data = parsed.data;
		} catch (error) {
			if (error instanceof PluginHostError) throw error;
			throw new PluginHostError(500, "Corrupt trusted-plugins.json");
		}
	}
	data.approved[id] = { revision, approvedAt: new Date().toISOString() };
	fs.mkdirSync(syncDir, { recursive: true });
	writeFileAtomicSync(trustFile, `${JSON.stringify(data, null, 2)}\n`);
}

export function computeCommunityPluginRevision(rootDirectory: string, id: string, appVersion: string): string {
	return snapshot(rootDirectory, id, appVersion, "community").info.revision;
}

/** Injectable, trusted-local-code host. Importing this module does no IO. */
export function createPluginHost(deps: PluginHostDependencies) {
	// Installed packages/state are runtime inputs, not build-time dependencies.
	const directory = path.resolve(/* turbopackIgnore: true */ deps.directory);
	const stateFile = path.resolve(/* turbopackIgnore: true */ directory, "..", "plugins-state.json");
	const trustFile = trustedPluginsPathFor(directory);
	const approveCommunityPlugin = async (id: string, revision: string): Promise<void> => {
		if (deps.onApproveCommunityPlugin) {
			await deps.onApproveCommunityPlugin(id, revision);
			return;
		}
		recordTrustedCommunityPlugin(trustFile, id, revision);
	};
	/** An applied catalog update keeps this device's approval of the build it replaced. */
	type ApprovalCarry = { id: string; from: string; to: string };
	const carryApprovals = async (carries: readonly ApprovalCarry[]): Promise<void> => {
		if (!carries.length) return;
		const trusted = readTrustedCommunityRevisions(trustFile);
		for (const { id, from, to } of carries) if (trusted[id] === from) await approveCommunityPlugin(id, to);
	};
	const updates = createCommunityUpdateStore(directory);
	const bootUpdateHolds = new Set<string>();
	const updatesInFlight = new Map<string, AbortSignal>();
	const updateFailures = new Map<string, string>();
	const waitingUpdates = new Map<string, { identity: string; reason: string }>();
	const automaticEpochs = new Map<string, AbortController>();
	const automaticDownloads = new Map<string, AbortSignal>();
	const failedReceiptWrites = new Set<string>();
	const clock = deps.automaticUpdateClock ?? automaticUpdateClock;
	let nextAutomaticPass = 0, automaticPassRunning = false, bootUpdatesSettled = false;
	let cancelAutomaticTimer: (() => void) | undefined;
	let communityStartup: Promise<void> | undefined;
	let catalogRecoveries = new Map<string, CatalogRecovery>();
	let catalogRecoveryErrors: Record<string, string> = Object.create(null);
	let bootstrapErrors: Record<string, string> = Object.create(null);
	const core = deps.core ? { ...deps.core, ids: Object.freeze([...deps.core.ids]) } : undefined;
	const coreIds = new Set(core?.ids ?? []);
	if (core && (coreIds.size !== core.ids.length || core.ids.some(id => typeof id !== "string" || !PLUGIN_ID_PATTERN.test(id)))) throw new Error("Invalid core plugin catalog");
	if (core) {
		const code = path.resolve(/* turbopackIgnore: true */ core.directory);
		const data = path.resolve(/* turbopackIgnore: true */ core.dataDirectory);
		const relative = path.relative(code, data);
		if (relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))) throw new Error("Core plugin data must be outside app-owned code");
	}
	const coreData = core ? { directory: core.dataDirectory, ids: core.ids } : undefined;
	let conflicts: { id: string; error: string }[] = [];
	const packages = new Map<string, Package>();
	const retiredCatalogIds = new Set<string>();
	const questionControllers = new WeakMap<QuestionDefinition, AbortController>();
	const problemControllers = new WeakMap<NativePluginProblemDefinition, AbortController>();
	let initialized = false, disposed = false, communityEnabled = false;
	let communityModeError: string | undefined;
	let communityGeneration = new AbortController();
	let communityOffEpoch = 0;
	let serial: Promise<unknown> = Promise.resolve();
	let disposing: Promise<void> | undefined;
	const assertOpen = () => { if (disposed) throw new PluginHostError(503, "Plugin host is disposed"); };
	const change = () => { if (disposed) return; try { deps.onChange?.(communityEnabled); } catch { /* Observers do not own host lifecycle. */ } };
	const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
		const result = serial.then(fn); serial = result.catch(() => {}); return result;
	};
	const get = (id: string) => { const pkg = packages.get(id); if (!pkg) throw new PluginHostError(404, `Unknown plugin: ${id}`); return pkg; };
	const live = (pkg: Package, activation: Activation) => !disposed && (pkg.info.origin === "core" || communityEnabled) && pkg.activation === activation && !activation.controller.signal.aborted;

	function invalidateActivation(pkg: Package, activation: Activation) {
		pkg.activation = undefined; // Invalidate callbacks BEFORE abort listeners and cleanup run.
		activation.ready = false;
		activation.handlers.clear();
		activation.instructions.clear();
		activation.tools.clear();
		activation.questions.clear();
		activation.problems.clear();
		activation.modes.clear();
		activation.controller.abort();
	}
	async function runCleanups(activation: Activation): Promise<string[]> {
		const failures: string[] = [];
		for (const cleanup of activation.cleanups.splice(0).reverse()) {
			try { await cleanup(); } catch (e) { failures.push(errorText(e)); }
		}
		return failures;
	}
	async function deactivate(pkg: Package): Promise<string[]> {
		const activation = pkg.activation;
		if (!activation) return [];
		invalidateActivation(pkg, activation);
		return runCleanups(activation);
	}
	/** Community teardown never holds the host-wide management queue. The
	 * old generation is invalidated now; only its own successor waits. */
	function stopCommunity(pkg: Package, failure?: string): Promise<void> {
		if (pkg.retiring) return pkg.retiring;
		const activation = pkg.activation;
		if (!activation) {
			delete pkg.contributionWarning;
			if (!pkg.blocked) { pkg.info.status = "disabled"; pkg.info.error = pkg.restart; }
			return Promise.resolve();
		}
		let finish!: () => void;
		const retirement = new Promise<void>(resolve => { finish = resolve; });
		pkg.retiring = retirement;
		invalidateActivation(pkg, activation);
		pkg.info.status = failure || pkg.blocked ? "error" : "disabled";
		if (!pkg.blocked) pkg.info.error = failure ?? pkg.restart ?? "Previous activation is still stopping.";
		delete pkg.contributionWarning;
		void (async () => {
			const failures = await runCleanups(activation);
			// An interrupted backend may return a cleanup after its signal aborts.
			// It belongs to this retirement, not to a replacement generation.
			if (activation.pending) {
				try {
					const late = await activation.pending;
					if (typeof late === "function") await late();
				} catch (error) { failures.push(errorText(error)); }
			}
			while (activation.lateCleanups.size) await Promise.all([...activation.lateCleanups]);
			delete pkg.retiring;
			pkg.info.status = failure || failures.length || pkg.blocked ? "error" : "disabled";
			pkg.info.error = [failure, ...failures.map(value => `Cleanup: ${value}`), pkg.restart, pkg.blocked ? pkg.info.error : undefined].filter(Boolean).join("; ") || undefined;
			finish(); change();
			// A fresh opt-in may have requested this package while its previous
			// activation was stopping. Resume only that still-current choice.
			if (!failure && !disposed && communityEnabled && pkg.info.enabled && !pkg.activation && !pkg.blocked && !pkg.restart && packages.get(pkg.info.id) === pkg) {
				background(enqueue(async () => {
					if (!disposed && communityEnabled && pkg.info.enabled && !pkg.activation && !pkg.retiring && !pkg.blocked && !pkg.restart) { await activate(pkg); change(); }
				}));
			}
		})();
		return retirement;
	}
	async function activate(pkg: Package): Promise<void> {
		assertOpen();
		const gate = pkg.info.origin === "community" ? communityGeneration.signal : undefined;
		if ((gate && (!communityEnabled || bootUpdateHolds.has(pkg.info.id))) || pkg.retiring) return;
		if (!pkg.info.manifest || pkg.blocked || pkg.restart) {
			pkg.info.status = "error";
			return;
		}
		if (pkg.info.origin === "community") {
			const trusted = readTrustedCommunityRevisions(trustFile);
			if (!pkg.info.revision || trusted[pkg.info.id] !== pkg.info.revision) {
				pkg.info.status = "error";
				pkg.info.error = "Community plugin approval required: re-enable this plugin in Settings → Plugins to trust and activate it.";
				return;
			}
		}
		if (pkg.info.manifest.backend) {
			try {
				const entry = regularFile(pkg.directory, pkg.info.manifest.backend);
				const loadedRevision = loadedPluginBackends().get(`${pkg.info.id}:${entry}`);
				if (loadedRevision !== undefined && loadedRevision !== pkg.info.revision) {
					pkg.restart = "Restart required: plugin backend code changed since it was loaded";
					pkg.info.error = [pkg.restart, pkg.contributionWarning].filter(Boolean).join("; ");
					pkg.info.status = "error";
					return;
				}
			} catch (e) {
				pkg.info.status = "error";
				pkg.info.error = errorText(e);
				return;
			}
		}
		const manifest = pkg.info.manifest;
		pkg.everActivated = true;
		const activation: Activation = { controller: new AbortController(), cleanups: [], handlers: new Map(), instructions: new Set(), tools: new Set(), questions: new Map(), problems: new Map(), modes: new Map(), dataDirectory: "", ready: false, lateCleanups: new Set() };
		pkg.activation = activation;
		const requireLive = () => { if (!live(pkg, activation)) throw new Error("Plugin activation is no longer active"); };
		const cleanup = (fn: PluginCleanup) => {
			if (typeof fn !== "function") throw new Error("Plugin cleanup must be a function");
			if (live(pkg, activation)) activation.cleanups.push(fn);
			else {
				try {
					const task = Promise.resolve(fn()).catch(() => {});
					activation.lateCleanups.add(task);
					void task.then(() => activation.lateCleanups.delete(task));
				} catch { /* Late cleanup still gets a chance to release resources. */ }
			}
		};
		try {
			if (manifest.backend) {
				pluginRoot(pkg.rootDirectory);
				activation.dataDirectory = safePluginDataDirectory(directory, manifest.id, coreData, true)!;
				const dataDirectory = activation.dataDirectory;
				const services = deps.createServices({ manifest, directory: pkg.directory, dataDirectory, signal: activation.controller.signal, cleanup });
				cleanup(() => services.agents.dispose());
				cleanup(() => services.workers.dispose());
				const defaultWebService: PluginWebService = {
					status: () => ({ available: false, engine: null, reason: "Web service is unavailable" }),
					async search() { throw new Error("Web search service is unavailable"); },
					async fetch() { throw new Error("Web fetch service is unavailable"); },
				};
				const defaultSubagentService: PluginSubagentService = {
					async readPdf() { throw new Error("Subagent PDF service is unavailable"); },
					async research() { throw new Error("Subagent research service is unavailable"); },
				};
				const defaultDocumentService: PluginBackendDocumentService = {
					async extractPdfText() { throw new Error("Document extraction service is unavailable"); },
				};
				const webSource = services.web ?? defaultWebService;
				const subagentsSource = services.subagents ?? defaultSubagentService;
				const documentsSource = services.documents ?? defaultDocumentService;
				const combineSignal = (caller?: AbortSignal) =>
					caller ? AbortSignal.any([activation.controller.signal, caller]) : activation.controller.signal;
				const web: PluginWebService = {
					status() { requireLive(); return webSource.status(); },
					async search(query, count, options) {
						requireLive();
						const signal = combineSignal(options?.signal);
						signal.throwIfAborted();
						return webSource.search(query, count, { ...options, signal });
					},
					async fetch(url, options) {
						requireLive();
						const signal = combineSignal(options?.signal);
						signal.throwIfAborted();
						return webSource.fetch(url, { ...options, signal });
					},
				};
				const subagents: PluginSubagentService = {
					async readPdf(input) {
						requireLive();
						const signal = combineSignal(input?.signal);
						signal.throwIfAborted();
						return subagentsSource.readPdf({ ...input, signal });
					},
					async research(input) {
						requireLive();
						const signal = combineSignal(input?.signal);
						signal.throwIfAborted();
						return subagentsSource.research({ ...input, signal });
					},
				};
				const documents: PluginBackendDocumentService = {
					async extractPdfText(filePath, options) {
						requireLive();
						const signal = combineSignal(options?.signal);
						signal.throwIfAborted();
						return documentsSource.extractPdfText(filePath, { ...options, signal });
					},
				};
				const ctx: PluginBackendContext = {
					manifest, directory: pkg.directory, dataDirectory, signal: activation.controller.signal, cleanup, ...services,
					web,
					subagents,
					documents,
					createBackgroundTool(context, definition) { requireLive(); return services.createBackgroundTool(context, definition); },
					registerInstructions(contribution: PluginInstructions) {
						requireLive();
						const agents = targets(contribution?.agents);
						if (typeof contribution.text !== "string" || !contribution.text.trim()) throw new Error("Plugin instructions must contain nonempty text");
						const registered = { agents, text: contribution.text };
						activation.instructions.add(registered);
						return () => { activation.instructions.delete(registered); };
					},
					registerTools(contribution: PluginTools) {
						requireLive();
						const agents = targets(contribution?.agents);
						if (typeof contribution.create !== "function") throw new Error("Plugin tools require a native tool factory");
						const registered = { agents, create: contribution.create.bind(contribution) };
						activation.tools.add(registered);
						return () => { activation.tools.delete(registered); };
					},
					registerQuestionType(definition) {
						requireLive();
						const registered = preparePluginQuestionType(definition);
						if (activation.questions.has(registered.id)) throw new Error(`Duplicate plugin question type: ${registered.id}`);
						const controller = new AbortController();
						questionControllers.set(registered, controller);
						activation.questions.set(registered.id, registered);
						if (activation.ready) change();
						return () => {
							if (activation.questions.get(registered.id) !== registered) return;
							activation.questions.delete(registered.id);
							controller.abort();
							if (activation.ready && live(pkg, activation)) change();
						};
					},
					registerProblemType(definition) {
						requireLive();
						const registered = preparePluginProblemType(definition);
						if (activation.problems.has(registered.id)) throw new Error(`Duplicate plugin problem type: ${registered.id}`);
						const controller = new AbortController();
						problemControllers.set(registered, controller);
						activation.problems.set(registered.id, registered);
						if (activation.ready) change();
						return () => {
							if (activation.problems.get(registered.id) !== registered) return;
							activation.problems.delete(registered.id);
							controller.abort();
							if (activation.ready && live(pkg, activation)) change();
						};
					},
					registerMode(definition) {
						requireLive();
						const registered = preparePluginMode(definition, manifest.id);
						if (activation.modes.has(registered.metadata.id)) throw new Error(`Duplicate plugin mode: ${registered.metadata.id}`);
						activation.modes.set(registered.metadata.id, registered);
						if (activation.ready) change();
						return () => {
							if (activation.modes.get(registered.metadata.id) !== registered) return;
							activation.modes.delete(registered.metadata.id);
							if (activation.ready && live(pkg, activation)) change();
						};
					},
					handle(name, handler) {
						requireLive();
						if (!operationId.test(name) || typeof handler !== "function") throw new Error("Invalid plugin operation id or handler");
						if (activation.handlers.has(name)) throw new Error(`Duplicate plugin operation: ${name}`);
						// Unique token prevents a stale unregister from deleting a replacement.
						const registered = (input: unknown) => handler(input);
						activation.handlers.set(name, registered);
						return () => { if (activation.handlers.get(name) === registered) activation.handlers.delete(name); };
					},
					events: {
						on(listener) {
							requireLive();
							if (typeof listener !== "function") throw new Error("Invalid plugin event listener");
							let subscribed = true;
							const unsubscribe = deps.subscribeEvents?.(event => {
								if (!subscribed || !live(pkg, activation)) return;
								try { Promise.resolve(listener(event)).catch(() => {}); } catch { /* Isolate plugin listeners. */ }
							});
							const off = () => { if (subscribed) { subscribed = false; unsubscribe?.(); } };
							cleanup(off); return off;
						},
						emit(topic, data) {
							if (!live(pkg, activation)) return;
							if (!operationId.test(topic)) throw new Error("Invalid plugin notification topic");
							try { deps.onNotification?.({ pluginId: manifest.id, topic, data }); } catch { /* Isolate observers. */ }
						},
					},
				};
				if (!pkg.backend) {
					const entry = regularFile(pkg.directory, manifest.backend);
					// This absolute runtime path is deliberately NOT an import/require in
					// Next's module graph. Ship scripts/plugin-loader.cjs alongside app.
					const sidecar = path.join(process.cwd(), "scripts", "plugin-loader.cjs");
					const nativeRequire = createRequire(sidecar);
					const loader = nativeRequire(sidecar) as { load(filename: string): PluginBackendModule };
					pkg.backend = loader.load(entry);
					if (!pkg.backend || typeof pkg.backend.activate !== "function") throw new Error("Plugin backend must export activate(context)");
					loadedPluginBackends().set(`${manifest.id}:${entry}`, pkg.info.revision);
				}
				const pending = Promise.resolve(pkg.backend.activate(ctx));
				if (gate) {
					activation.pending = pending;
					const interrupted = Symbol();
					const signal = AbortSignal.any([gate, activation.controller.signal]);
					let abort!: () => void;
					const stop = new Promise<typeof interrupted>(resolve => { abort = () => resolve(interrupted); });
					if (signal.aborted) abort(); else signal.addEventListener("abort", abort, { once: true });
					let returned: PluginCleanup | void | typeof interrupted;
					try { returned = await Promise.race([pending, stop]); }
					finally { signal.removeEventListener("abort", abort); }
					if (returned === interrupted || !live(pkg, activation)) {
						if (pkg.activation === activation) void stopCommunity(pkg);
						return;
					}
					delete activation.pending;
					if (returned !== undefined) cleanup(returned);
				} else {
					const returned = await pending;
					if (returned !== undefined) cleanup(returned);
				}
			}
			if (!live(pkg, activation)) {
				if (pkg.activation === activation) {
					if (gate) void stopCommunity(pkg);
					else { await deactivate(pkg); pkg.info.status = "disabled"; }
				}
				return;
			}
			activation.ready = true;
			pkg.info.status = "active";
			if (pkg.contributionWarning) pkg.info.error = pkg.contributionWarning;
			else delete pkg.info.error;
		} catch (e) {
			if (pkg.activation !== activation) return;
			if (gate) {
				delete activation.pending; // The activation rejection is the error, not a second cleanup failure.
				void stopCommunity(pkg, errorText(e));
			} else {
				const failures = await deactivate(pkg);
				pkg.info.status = "error";
				pkg.info.error = [errorText(e), ...failures.map(f => `Cleanup: ${f}`)].join("; ");
			}
		}
	}

	// The existing catalog provenance is retained when only dist is removed.
	// A data-only catalog directory is not an installed plugin, and remains
	// available for explicit reinstallation from the same repository.
	function retainedCatalogRoot(id: string, state: State): boolean {
		if (!state.catalog[id]) return false;
		const root = path.join(directory, id);
		try { pluginRoot(root); return !exists(path.join(root, "dist")); }
		catch { return false; }
	}
	function requireCatalogRestart(pkg: Package, message: string) {
		pkg.restart = message; pkg.info.error = message; pkg.info.restartRequired = true;
	}
	async function discover(state: State, resumeCommunity = true, approvedRevisions?: Record<string, string>): Promise<void> {
		const installationErrors = { ...deps.installationErrors, ...bootstrapErrors };
		const failed = (id: string) => Object.hasOwn(installationErrors, id);
		const communityIds = fs.readdirSync(/* turbopackIgnore: true */ directory).filter(id => {
			if (id.startsWith(COMMUNITY_STAGE_PREFIX)) return false;
			const stat = fs.lstatSync(path.join(/* turbopackIgnore: true */ directory, id));
			return stat.isDirectory() || stat.isSymbolicLink();
		});
		conflicts = communityIds.filter(id => coreIds.has(id)).sort().map(id => ({ id, error: `Community package ${id} was skipped: this ID is reserved for a Core plugin. Its files were not changed.` }));
		const ids = new Set([...communityIds.filter(id => !coreIds.has(id) && !retainedCatalogRoot(id, state)), ...coreIds, ...Object.keys(installationErrors).filter(id => !id.startsWith(COMMUNITY_STAGE_PREFIX))]);
		for (const id of [...ids].sort()) {
			const origin = coreIds.has(id) ? "core" : "community";
			const root = path.join(/* turbopackIgnore: true */ origin === "core" ? core!.directory : directory, id);
			let candidate: Package;
			try {
				// An unverified interrupted catalog publication must never run; task-recovery errors only warn.
				if (Object.hasOwn(catalogRecoveryErrors, id)) throw new Error("unverified catalog publication");
				if (origin === "core") pluginRoot(core!.directory);
				candidate = snapshot(root, id, deps.appVersion, origin);
				if (failed(id)) candidate.contributionWarning = installationErrors[id];
			} catch (e) {
				const errorMsg = failed(id) ? `Plugin startup failed: ${installationErrors[id]}` : errorText(e);
				candidate = { rootDirectory: root, directory: origin === "core" ? root : path.join(/* turbopackIgnore: true */ root, "dist"), files: new Map(), info: { id, origin, enabled: false, status: "error", error: errorMsg, revision: "" }, blocked: true };
			}
			const install = state.catalog[id];
			const repository = origin === "community" && candidate.info.revision && install?.revision === candidate.info.revision ? install.repository : undefined;
			const storeSource = origin === "community" && !repository ? readStoreSourceMetadata(directory, id)?.sourceUrl : undefined;
			const current = packages.get(id);
			if (current && storeSource && !current.info.repository) current.info.storeSource = storeSource;
			// An unbuilt/invalid package has never admitted executable code. Its
			// first valid build is ordinary discovery, not a code reload.
			if (current && !(current.blocked && !current.info.manifest)) {
				if (failed(id) && candidate.blocked) {
					current.blocked = true; current.info.status = "error";
					current.info.error = candidate.info.error;
					if (current.info.origin === "community") void stopCommunity(current);
					else await deactivate(current);
				} else if (candidate.info.revision !== current.info.revision || candidate.info.error !== undefined) {
					current.restart = `Restart required: plugin package changed${candidate.info.error ? ` (${candidate.info.error})` : ""}`;
					current.info.error = [current.restart, current.contributionWarning].filter(Boolean).join("; ");
				}
				continue;
			}
			if (repository) candidate.info.repository = repository;
			if (storeSource) candidate.info.storeSource = storeSource;
			candidate.info.enabled = state.enabled[id] === true && (origin === "core" || communityEnabled);
			if (origin === "community" && retiredCatalogIds.has(id)) {
				requireCatalogRestart(candidate, "Restart required before enabling this reinstalled version");
				candidate.info.enabled = false;
			}
			packages.set(id, candidate);
			if (approvedRevisions && Object.hasOwn(approvedRevisions, id) && candidate.info.revision !== approvedRevisions[id]) {
				candidate.blocked = true;
				candidate.info.status = "error";
				candidate.info.error = "Community plugin package changed during approval; re-enable to trust the current version.";
			} else if (candidate.info.enabled && !candidate.blocked && (origin === "core" || resumeCommunity)) await activate(candidate);
		}
		for (const [id, pkg] of packages) if (!ids.has(id)) {
			pkg.restart = "Restart required: plugin package removed";
			pkg.info.error = [pkg.restart, pkg.contributionWarning].filter(Boolean).join("; ");
		}
	}
	const inMemoryJournal = new Map<WorkspaceId, WorkspaceDeletionJournalEntry>();

	function getJournalEntries(): WorkspaceDeletionJournalEntry[] {
		if (deps.workspaces?.readDeletionJournal) {
			try {
				return deps.workspaces.readDeletionJournal();
			} catch {
				return [...inMemoryJournal.values()];
			}
		}
		return [...inMemoryJournal.values()];
	}

	function recordJournal(entry: WorkspaceDeletionJournalEntry): void {
		inMemoryJournal.set(entry.workspaceId, entry);
		if (deps.workspaces?.recordPendingDeletion) {
			try {
				deps.workspaces.recordPendingDeletion(entry);
			} catch (error) {
				console.warn(`[plugin-host] failed to persist deletion journal for ${entry.workspaceId}: ${errorText(error)}`);
			}
		}
	}

	function clearJournal(id: WorkspaceId): void {
		inMemoryJournal.delete(id);
		if (deps.workspaces?.clearPendingDeletion) {
			try {
				deps.workspaces.clearPendingDeletion(id);
			} catch (error) {
				console.warn(`[plugin-host] failed to clear deletion journal for ${id}: ${errorText(error)}`);
			}
		}
	}

	async function deleteWorkspaceInternal(id: WorkspaceId, existingEntry?: WorkspaceDeletionJournalEntry): Promise<void> {
		const pendingEntry = existingEntry ?? getJournalEntries().find((e) => e.workspaceId === id);
		const workspace = deps.workspaces?.read(id);

		if (!workspace && !pendingEntry) {
			// Workspace record not found and no deletion was in progress.
			// Clean up any dangling placement in directory.
			if (deps.onWorkspaceDeleted) {
				try { deps.onWorkspaceDeleted(id); } catch { /* ignore */ }
			}
			throw new PluginHostError(404, "Workspace not found");
		}

		const pluginId = workspace ? workspace.pluginId : pendingEntry!.pluginId;
		let stage: "started" | "state-deleted" | "metadata-deleted" = pendingEntry ? pendingEntry.stage : "started";

		if (!pendingEntry) {
			recordJournal({ workspaceId: id, pluginId, stage: "started", startedAt: new Date().toISOString() });
		}

		let stateRemoved = stage === "state-deleted" || stage === "metadata-deleted";
		if (!stateRemoved) {
			const dataDirectory = safePluginDataDirectory(directory, pluginId, coreData, false);
			if (deps.workspaceStateStore && dataDirectory) {
				try {
					deps.workspaceStateStore.remove(dataDirectory, id);
					stateRemoved = true;
					stage = "state-deleted";
					recordJournal({ workspaceId: id, pluginId, stage: "state-deleted", startedAt: pendingEntry?.startedAt || new Date().toISOString() });
				} catch (error) {
					throw new PluginHostError(500, `Failed to delete plugin workspace state: ${errorText(error)} (workspace metadata remains intact)`);
				}
			} else {
				stateRemoved = true;
				stage = "state-deleted";
				recordJournal({ workspaceId: id, pluginId, stage: "state-deleted", startedAt: pendingEntry?.startedAt || new Date().toISOString() });
			}
		}

		let metadataRemoved = stage === "metadata-deleted";
		if (!metadataRemoved) {
			try {
				deps.workspaces!.delete(id);
				metadataRemoved = true;
				stage = "metadata-deleted";
				recordJournal({ workspaceId: id, pluginId, stage: "metadata-deleted", startedAt: pendingEntry?.startedAt || new Date().toISOString() });
				deps.onWorkspaceChanged?.();
			} catch (error) {
				const stateNote = stateRemoved ? " (plugin state was already deleted; metadata remains)" : "";
				throw new PluginHostError(500, `Failed to delete workspace metadata: ${errorText(error)}${stateNote}`);
			}
		}

		if (deps.onWorkspaceDeleted) {
			try {
				deps.onWorkspaceDeleted(id);
			} catch (error) {
				throw new PluginHostError(500, `Failed to remove workspace placement from directory: ${errorText(error)} (workspace metadata and state were deleted)`);
			}
		}

		clearJournal(id);
	}

	async function resumeCommunity(state: State, only?: ReadonlyMap<string, string>) {
		const gate = communityGeneration.signal;
		for (const pkg of packages.values()) {
			if (gate.aborted || !communityEnabled || disposed) break;
			if (pkg.info.origin !== "community" || (only && !only.has(pkg.info.id)) || bootUpdateHolds.has(pkg.info.id) || state.enabled[pkg.info.id] !== true || pkg.activation || pkg.blocked || pkg.restart) continue;
			pkg.info.enabled = true;
			if (!pkg.retiring) await activate(pkg);
			if (!gate.aborted) { change(); deps.onWorkspaceChanged?.(); }
		}
	}
	function background(task: Promise<void>) {
		void task.catch(error => { if (!disposed) console.error("Community plugin lifecycle failed:", errorText(error)); });
	}
	async function initializeInternal(): Promise<void> {
		assertOpen();
		if (initialized) return;
		const state = readState(stateFile); // Never hide corrupt/future state or execute code first.
		fs.mkdirSync(directory, { recursive: true });
		pluginRoot(directory);
		// Pre-opt-in state: someone already running community plugins stays on.
		if (state.communityEnabled === undefined && Object.entries(state.enabled).some(([id, on]) => on && !coreIds.has(id))) {
			state.communityEnabled = true;
			writeState(stateFile, state);
		}
		const recovery = recoverCatalogPublications(directory, state.catalog, coreIds, {
			allowCompletion: state.communityEnabled === true,
			proveSettingsCandidate(id, live) {
				const install = state.catalog[id], pending = updates.read(id, true);
				return !!install && !!pending?.zip && pending.metadata.repository === install.repository &&
					pending.metadata.installedRevision === install.revision && pending.metadata.installedTree === install.tree &&
					pendingMatchesTree(id, pending.metadata, pending.zip, live);
			},
			commit(id, live, tree) {
				const installed = state.catalog[id]!;
				const candidate = snapshot(path.dirname(live), id, deps.appVersion, "community");
				if (catalogTreeDigest(live) !== tree) throw new Error("The live candidate changed before recovery committed");
				const install = { repository: installed.repository, revision: candidate.info.revision, tree };
				writeState(stateFile, { ...state, catalog: { ...state.catalog, [id]: install } });
				state.catalog[id] = install;
			},
		});
		catalogRecoveries = recovery.publications;
		catalogRecoveryErrors = recovery.errors;
		bootstrapErrors = { ...deps.recoverTaskRecords?.(), ...catalogRecoveryErrors };
		communityEnabled = state.communityEnabled === true;
		await discover(state, false);
		if (deps.workspaces) {
			const pendingJournal = getJournalEntries();
			for (const entry of pendingJournal) {
				try {
					await deleteWorkspaceInternal(entry.workspaceId, entry);
				} catch (error) {
					console.warn(`[plugin-host] failed to resume interrupted deletion for workspace ${entry.workspaceId}: ${errorText(error)}`);
				}
			}
		}
		initialized = true;
		if (communityEnabled) {
			communityStartup = startCommunity(communityGeneration.signal);
			background(communityStartup);
		} else bootUpdatesSettled = true;
		change();
	}

	function disableCommunity(backgroundCleanup = false): Promise<void> {
		assertOpen();
		if (!initialized) return enqueue(initializeInternal).then(() => disableCommunity(backgroundCleanup));
		communityOffEpoch++;
		communityEnabled = false; // Fence admission before even attempting persistence.
		const community = [...packages.values()].filter(pkg => pkg.info.origin === "community");
		for (const pkg of community) {
			pkg.info.enabled = false;
			if (!pkg.blocked) pkg.info.status = "disabled";
		}
		communityGeneration.abort();
		bootUpdatesSettled = true;
		cancelAutomaticTimer?.(); cancelAutomaticTimer = undefined;
		bootUpdateHolds.clear();
		updatesInFlight.clear();
		// Abort every generation before invoking any registered cleanup. Each
		// package owns its retirement; a stuck cleanup cannot hold the queue.
		for (const pkg of community) pkg.activation?.controller.abort();
		const stopped = Promise.all(community.map(pkg => stopCommunity(pkg))).then(() => {});
		try {
			const state = readState(stateFile);
			if (state.communityEnabled) { state.communityEnabled = false; writeState(stateFile, state); }
			communityModeError = undefined;
		} catch (error) {
			communityModeError = `Community plugins are off in this process, but Restricted mode could not be saved: ${errorText(error)}. They may resume after restart; retry saving Restricted mode before restarting.`;
			change();
			return Promise.reject(new PluginHostError(500, communityModeError));
		}
		change();
		deps.onWorkspaceChanged?.();
		if (backgroundCleanup) { background(stopped); return Promise.resolve(); }
		return stopped;
	}

	function attestedUpdate(pkg: Package, state: State): CatalogInstall | undefined {
		const { id, origin, manifest, revision } = pkg.info;
		const install = state.catalog[id];
		if (origin !== "community" || !manifest || pkg.blocked || !catalogUpdateId(id) || !install || install.revision !== revision) return;
		try { pluginRoot(directory); pluginRoot(pkg.rootDirectory); } catch { return; }
		return catalogTreeDigest(pkg.directory) === install.tree ? install : undefined;
	}
	const matchesInstalled = (pending: StagedCommunityUpdate, installed: CatalogInstall, version: string) =>
		pending.repository === installed.repository && pending.installedRevision === installed.revision && pending.installedTree === installed.tree && compareCommunityVersions(pending.version, version) > 0;
	const bindsInstalled = (binding: Pick<StagedCommunityUpdate, "repository" | "installedRevision" | "installedTree">, install: CatalogInstall) =>
		binding.repository === install.repository && binding.installedRevision === install.revision && binding.installedTree === install.tree;
	const stageBinding = (id: string, install: CatalogInstall, release: CommunityRelease): StagedCommunityUpdate =>
		({ id, repository: install.repository, installedRevision: install.revision, installedTree: install.tree, version: release.version, sha256: release.sha256 });
	function saveStagedUpdate(binding: StagedCommunityUpdate, zip: Buffer, admit: () => void) {
		updates.write(binding, zip, admit);
		waitingUpdates.delete(binding.id);
	}
	function recordTerminalFailure(binding: StagedCommunityUpdate) {
		try { updates.writeFailure(binding); failedReceiptWrites.delete(binding.id); }
		catch (error) { failedReceiptWrites.add(binding.id); throw error; }
	}
	function clearStaleReceipt(id: string, install: CatalogInstall, newerStage?: string) {
		try {
			const failure = updates.readFailure(id);
			if (failure && (!bindsInstalled(failure, install) || (newerStage && compareCommunityVersions(newerStage, failure.version) > 0))) updates.discardFailure(id);
		} catch { /* An unreadable receipt must not undo an already committed build or stage. */ }
	}
	const compatibleUpdate = (release: CommunityRelease) => release.apiVersion === PLUGIN_API_VERSION && compareCommunityVersions(deps.appVersion, release.minAppVersion) >= 0;
	function updateGeneration(): AbortSignal {
		assertOpen();
		if (!communityEnabled || !readState(stateFile).communityEnabled) throw new PluginHostError(409, "Community plugins are off.");
		return communityGeneration.signal;
	}
	function catalogRecoveryIssue(id: string): string | undefined {
		return catalogRecoveryErrors[id] ?? (catalogRecoveries.has(id) ? updateFailures.get(id) ?? "An interrupted catalog update still needs recovery." : undefined);
	}
	function catalogUpdateSettings(id: string): PluginUpdateSettings {
		const pkg = get(id), version = pkg.info.manifest?.version ?? null;
		if (pkg.info.origin === "core") return { source: "core", version };
		updateGeneration();
		const recoveryFailure = catalogRecoveryIssue(id);
		if (recoveryFailure) return { source: "unverified", version, failure: recoveryFailure };
		const state = readState(stateFile);
		if (!state.catalog[id]) return { source: "manual", version, failure: updateFailures.get(id) };
		const install = attestedUpdate(pkg, state);
		if (!install || !version) return { source: "modified", version, failure: updateFailures.get(id) };
		const view: PluginUpdateSettings = { source: "catalog", version, repository: install.repository, checking: bootUpdateHolds.has(id), staging: updatesInFlight.has(id), failure: updateFailures.get(id), automaticUpdates: state.automaticUpdates[id] === install.repository };
		try {
			const failure = updates.readFailure(id);
			if (failure && bindsInstalled(failure, install)) view.suppressedVersion = failure.version;
		} catch { view.failure ??= "Could not read the previous plugin update result."; }
		try {
			const metadata = updates.read(id)?.metadata;
			if (metadata && matchesInstalled(metadata, install, version)) {
				const waiting = waitingUpdates.get(id);
				view.pending = { version: metadata.version, sha256: metadata.sha256, waiting: waiting && updates.identity(id) === waiting.identity ? waiting.reason : undefined };
			}
		} catch { view.failure ??= "Could not read the pending plugin update."; }
		return view;
	}
	function rejectPendingUpdate(id: string, identity: string, reason: string) {
		try { if (!updates.discard(id, identity)) return; }
		catch { reason += "; the pending file could not be removed"; }
		updateFailures.set(id, `Could not finish the plugin update: ${reason}.`);
	}
	function rejectTerminalPendingUpdate(binding: StagedCommunityUpdate, pkg: Package, identity: string, reason: string) {
		const { id } = binding;
		try {
			if (updates.identity(id) !== identity) return;
			const install = attestedUpdate(pkg, readState(stateFile));
			if (install && bindsInstalled(binding, install)) recordTerminalFailure(binding);
			else reason = "The installed catalog build changed";
		} catch { reason += "; the previous update result could not be saved"; }
		rejectPendingUpdate(id, identity, reason);
	}

	/** Compare recovered files to the exact persisted ZIP, never a new listing
	 * or merely the manifest version. This is local evidence, not apply admission. */
	function pendingMatchesTree(id: string, metadata: StagedCommunityUpdate, zip: Buffer, target: string): boolean {
		const { files } = verifyCommunityPluginPackage(zip, { expectedId: id, expectedVersion: metadata.version, expectedSha256: metadata.sha256 });
		return !!catalogTreeDigest(target, files);
	}

	function settleCatalogRecoveries(state: State): ApprovalCarry[] {
		const carries: ApprovalCarry[] = [];
		for (const [id, recovery] of catalogRecoveries) {
			const pkg = packages.get(id), install = pkg && attestedUpdate(pkg, state);
			if (!install || !pkg?.info.manifest) continue;
			try {
				const provedCommittedCopy = recovery.outcome === "committed" && recovery.candidateTree === install.tree;
				// The retained Browse copy proves this commit on its own. Leave
				// unrelated Settings pins for ordinary stale-stage preflight.
				const identity = provedCommittedCopy ? undefined : updates.identity(id);
				const saved = identity && updates.read(id);
				let remainingIdentity = identity;
				let verified = provedCommittedCopy;
				if (saved && identity) {
					const { metadata } = saved;
					const rolledBack = recovery.outcome === "rolled-back" && matchesInstalled(metadata, install, pkg.info.manifest.version);
					const committed = recovery.outcome === "committed" && metadata.installedTree === recovery.backupTree && metadata.repository === install.repository && metadata.version === pkg.info.manifest.version;
					if (rolledBack || committed) {
						const zip = updates.read(id, true)?.zip;
						verified = !!zip && pendingMatchesTree(id, metadata, zip, rolledBack ? recovery.incoming : recovery.live);
						if (!verified) throw new Error("The pending ZIP could not be matched to the recovered build; the pending file was not changed");
						if (updates.identity(id) !== identity) throw new Error("The pending file changed during recovery");
						if (rolledBack) recordTerminalFailure(metadata);
						else carries.push({ id, from: metadata.installedRevision, to: pkg.info.revision });
						if (!updates.discard(id, identity)) throw new Error("The pending file changed during recovery");
						if (rolledBack) {
							remainingIdentity = undefined;
							updateFailures.set(id, "The plugin update was interrupted. The previous build was restored. Use Update now to try again.");
						}
					}
				}
				if (recovery.outcome === "rolled-back" && updates.identity(id) !== remainingIdentity) throw new Error("The pending file changed during recovery");
				retireCatalogRecovery(recovery, install.tree, verified);
				if (recovery.outcome === "committed") clearStaleReceipt(id, install);
				catalogRecoveries.delete(id);
			} catch (error) {
				// If proof or cleanup failed, don't attempt a publication with
				// unresolved evidence. Leave the storage intact for inspection.
				updateFailures.set(id, `Could not settle the interrupted plugin update: ${errorText(error)}. Close all hosts before inspecting the retained staging folders and plugin build.`);
			}
		}
		return carries;
	}

	function preflightPendingUpdates(state: State): Map<string, string> {
		const eligible = new Map<string, string>();
		let pending: Map<string, string>;
		try { pending = updates.entries(); }
		catch { return eligible; /* Never follow or mutate an unsafe staging folder. */ }
		for (const [id, identity] of pending) {
			if (coreIds.has(id) || catalogRecoveries.has(id) || Object.hasOwn(bootstrapErrors, id)) continue;
			try {
				if (updates.identity(id) !== identity) continue;
				const metadata = updates.read(id)?.metadata;
				const pkg = packages.get(id), install = pkg && attestedUpdate(pkg, state);
				if (metadata && pkg?.info.manifest && install && matchesInstalled(metadata, install, pkg.info.manifest.version)) {
					let failure: StagedCommunityUpdate | undefined;
					try { failure = updates.readFailure(id); } catch { /* A manual stage does not depend on reading a receipt. */ }
					// A crash can land after the terminal receipt but before the
					// pending ZIP was removed. Do not replay that exact artifact.
					if (failure && bindsInstalled(failure, install) && failure.version === metadata.version && failure.sha256 === metadata.sha256) updates.discard(id, identity);
					else eligible.set(id, identity);
					continue;
				}
				rejectPendingUpdate(id, identity, "The installed catalog build changed");
			} catch (error) { rejectPendingUpdate(id, identity, errorText(error)); }
		}
		return eligible;
	}

	function applyPendingUpdate(id: string, identity: string, catalog: CommunityFeed): ApprovalCarry | undefined {
		let settled = false, cleanupError: string | undefined;
		let pkg: Package | undefined, binding: StagedCommunityUpdate | undefined;
		const settle = (committed: boolean) => {
			settled = true;
			try {
				if (updates.identity(id) !== identity) return false;
				const restored = !committed && binding && pkg && attestedUpdate(pkg, readState(stateFile));
				if (restored && binding && bindsInstalled(binding, restored)) recordTerminalFailure(binding);
			} catch { cleanupError = "The previous update result could not be saved."; return false; }
			try { return updates.discard(id, identity); }
			catch { cleanupError = "The pending file could not be removed."; return false; }
		};
		try {
			if (updates.identity(id) !== identity) return;
			const pending = updates.read(id, true);
			if (!pending?.zip) throw new Error("Pending update is missing or incomplete");
			const { metadata, zip } = pending;
			const state = readState(stateFile);
			if (!state.communityEnabled) return;
			pkg = packages.get(id);
			const install = pkg && attestedUpdate(pkg, state);
			if (!pkg || !install || !matchesInstalled(metadata, install, pkg.info.manifest!.version) || pkg.everActivated) throw new Error("The installed catalog build changed");
			binding = metadata;
			const listing = catalog.plugins.find(listing => listing.id === id && listing.repository === metadata.repository);
			const release = listing?.releases.find(release => release.version === metadata.version && release.sha256 === metadata.sha256 && compatibleUpdate(release));
			if (!release) throw new Error("The catalog no longer offers this exact compatible release");
			const files = verifyCommunityUpdate(zip, id, release, deps.appVersion), root = pkg.rootDirectory;
			if (updates.identity(id) !== identity) return;
			let candidate: Package | undefined;
			publishCatalogFiles(directory, id, files, tree => {
				candidate = snapshot(root, id, deps.appVersion, "community");
				candidate.info.repository = install.repository;
				candidate.info.enabled = state.enabled[id] === true;
				state.catalog[id] = { repository: install.repository, revision: candidate.info.revision, tree };
				writeState(stateFile, state);
			}, install.tree, settle);
			packages.set(id, candidate!);
			clearStaleReceipt(id, state.catalog[id]!);
			if (cleanupError) updateFailures.set(id, cleanupError);
			else updateFailures.delete(id);
			return { id, from: metadata.installedRevision, to: candidate!.info.revision };
		} catch (error) {
			const reason = errorText(error);
			if (error instanceof CatalogRollbackError && pkg) {
				// Don't activate a package whose on-disk files might no longer
				// match this snapshot. Leave the evidence for restart recovery.
				pkg.blocked = true; pkg.info.status = "error"; pkg.info.error = reason;
				updateFailures.set(id, reason);
			} else if (!settled) {
				if (binding && pkg) rejectTerminalPendingUpdate(binding, pkg, identity, reason);
				else rejectPendingUpdate(id, identity, reason);
			} else updateFailures.set(id, `Could not finish the plugin update: ${reason}.${cleanupError ? ` ${cleanupError}` : ""}`);
		}
	}
	function optInSignal(id: string) {
		let controller = automaticEpochs.get(id);
		if (!controller) { controller = new AbortController(); automaticEpochs.set(id, controller); }
		return controller.signal;
	}
	function cancelOptIn(id: string) {
		automaticEpochs.get(id)?.abort();
		automaticEpochs.delete(id);
		const automatic = automaticDownloads.get(id);
		if (automatic && updatesInFlight.get(id) === automatic) updatesInFlight.delete(id);
		automaticDownloads.delete(id);
	}

	function scheduleAutomaticPass(bootCatalog?: { feed?: CommunityFeed }) {
		if (!bootUpdatesSettled || !communityEnabled || disposed || automaticPassRunning || cancelAutomaticTimer || !deps.readCommunityCatalog || !deps.downloadCommunityUpdate) return;
		const gate = communityGeneration.signal;
		cancelAutomaticTimer = clock.schedule(() => {
			cancelAutomaticTimer = undefined;
			if (gate.aborted || disposed) return;
			if (clock.now() < nextAutomaticPass) { scheduleAutomaticPass(); return; }
			automaticPassRunning = true;
			background(runAutomaticPass(gate, bootCatalog).finally(() => { automaticPassRunning = false; scheduleAutomaticPass(); }));
		}, Math.max(0, nextAutomaticPass - clock.now()));
	}

	async function runAutomaticPass(gate: AbortSignal, bootCatalog?: { feed?: CommunityFeed }) {
		const candidates = await enqueue(async () => {
			if (gate.aborted || disposed || !communityEnabled) return [];
			// Reserve the cadence slot before I/O so even a storage error
			// cannot re-arm an immediate retry loop.
			nextAutomaticPass = clock.now() + AUTOMATIC_PERIOD;
			const state = readState(stateFile);
			if (!state.communityEnabled) return [];
			return Object.entries(state.automaticUpdates).flatMap(([id, repository]) => {
				const pkg = packages.get(id), install = pkg && attestedUpdate(pkg, state);
				if (!pkg || !install || install.repository !== repository || catalogRecoveryIssue(id) || failedReceiptWrites.has(id) || updatesInFlight.has(id)) return [];
				try { if (updates.identity(id)) return []; } catch { return []; }
				return [{ id, pkg, install, signal: AbortSignal.any([gate, optInSignal(id)]) }];
			});
		});
		if (!candidates.length || gate.aborted) return;
		let feed: CommunityFeed | undefined;
		try { feed = bootCatalog ? bootCatalog.feed : await deps.readCommunityCatalog!(gate); }
		catch { return; }
		if (!feed || gate.aborted) return;
		for (const { id, pkg, install, signal } of candidates) {
			const listing = feed.plugins.find(plugin => plugin.id === id && plugin.repository === install.repository);
			if (!listing) continue;
			const original = { repository: install.repository, installedRevision: install.revision, installedTree: install.tree };
			const stillEligible = () => {
				if (signal.aborted || disposed || !communityEnabled || catalogRecoveryIssue(id) || failedReceiptWrites.has(id) || packages.get(id) !== pkg) return false;
				const state = readState(stateFile), current = attestedUpdate(pkg, state);
				return state.communityEnabled && state.automaticUpdates[id] === install.repository && !!current && bindsInstalled(original, current) && !updates.identity(id);
			};
			const release = await enqueue(async () => {
				if (signal.aborted || updatesInFlight.has(id)) return;
				try {
					if (!stillEligible()) return;
					const failure = updates.readFailure(id);
					const excluded = failure && bindsInstalled(failure, install) ? failure.version : undefined;
					const target = compatibleCommunityRelease({ ...listing, releases: listing.releases.filter(release => release.version !== excluded) }, deps.appVersion, PLUGIN_API_VERSION);
					if (!target || compareCommunityVersions(target.version, pkg.info.manifest!.version) <= 0) return;
					updatesInFlight.set(id, signal);
					automaticDownloads.set(id, signal);
					updateFailures.delete(id);
					change();
					return target;
				} catch { return; }
			});
			if (!release) continue;
			const binding = stageBinding(id, install, release);
			try {
				const zip = await deps.downloadCommunityUpdate!(listing, release, signal);
				if (signal.aborted) continue;
				try { verifyCommunityUpdate(zip, id, release, deps.appVersion); }
				catch (error) {
					await enqueue(async () => {
						if (!stillEligible() || updatesInFlight.get(id) !== signal) return;
						recordTerminalFailure(binding);
						updateFailures.set(id, `Cannot stage the automatic update: ${errorText(error)}.`);
					});
					continue;
				}
				await enqueue(async () => {
					const admit = () => {
						if (updatesInFlight.get(id) !== signal || !stillEligible()) throw new Error("The automatic update was cancelled");
					};
					admit();
					saveStagedUpdate(binding, zip, admit);
					clearStaleReceipt(id, install, release.version);
				});
			} catch (error) {
				// Network errors, cancellations and staging I/O are not terminal
				// release outcomes. Never replace an existing receipt for them.
				if (!signal.aborted && packages.get(id) === pkg && updatesInFlight.get(id) === signal) updateFailures.set(id, `Could not download or stage the automatic update: ${errorText(error)}.`);
			} finally {
				if (automaticDownloads.get(id) === signal) automaticDownloads.delete(id);
				if (updatesInFlight.get(id) === signal) { updatesInFlight.delete(id); change(); }
			}
		}
	}

	async function startCommunity(gate: AbortSignal) {
		const state = readState(stateFile);
		await carryApprovals(settleCatalogRecoveries(state));
		const pending = preflightPendingUpdates(state);
		for (const id of pending.keys()) bootUpdateHolds.add(id);
		// The feed request is outside the management queue. Off stays immediate,
		// and packages without a staged artifact can start normally.
		const resume = enqueue(async () => { if (!gate.aborted && !disposed) await resumeCommunity(readState(stateFile)); });
		if (!pending.size) {
			bootUpdatesSettled = true;
			scheduleAutomaticPass();
			return resume;
		}
		background(resume);
		let catalog: CommunityFeed | undefined;
		try { catalog = await deps.readCommunityCatalog?.(gate); } catch { /* No catalog decision; preserve pending intent. */ }
		if (gate.aborted || disposed) return;
		await enqueue(async () => {
			if (gate.aborted || disposed || !communityEnabled) return;
			const carries: ApprovalCarry[] = [];
			for (const [id, identity] of pending) {
				const carry = catalog ? applyPendingUpdate(id, identity, catalog) : undefined;
				if (carry) carries.push(carry);
				if (!catalog) waitingUpdates.set(id, { identity, reason: "The catalog was unavailable at startup. The update will wait for another restart." });
			}
			await carryApprovals(carries);
			bootUpdateHolds.clear();
			bootUpdatesSettled = true;
			scheduleAutomaticPass({ feed: catalog });
			change();
			await resumeCommunity(readState(stateFile), pending);
		});
	}

	function catalogAction(listing: CommunityListing, release: CommunityRelease): "Install" | "Update" | null {
		if (!communityEnabled || coreIds.has(listing.id) || !PLUGIN_ID_PATTERN.test(listing.id) || Object.hasOwn(deps.installationErrors ?? {}, listing.id) || Object.hasOwn(bootstrapErrors, listing.id) || catalogRecoveries.has(listing.id)) return null;
		pluginRoot(directory);
		const root = path.join(directory, listing.id);
		const pkg = packages.get(listing.id), state = readState(stateFile), previous = state.catalog[listing.id];
		const retained = retainedCatalogRoot(listing.id, state);
		if (!exists(root) || (retained && previous?.repository === listing.repository)) return pkg && (!pkg.blocked || pkg.info.manifest) ? null : "Install";
		if (!pkg?.info.manifest || pkg.info.enabled || pkg.activation || pkg.restart || pkg.blocked) return null;
		if (previous?.repository !== listing.repository || previous.revision !== pkg.info.revision || state.enabled[listing.id] === true || compareCommunityVersions(release.version, pkg.info.manifest.version) <= 0 || pkg.retiring) return null;
		try { pluginRoot(root); } catch { return null; }
		return catalogTreeDigest(path.join(root, "dist")) === previous.tree ? "Update" : null;
	}
	function catalogUninstallable(id: string, repository: string, state = readState(stateFile)): boolean {
		if (!communityEnabled || !state.communityEnabled || coreIds.has(id) || !PLUGIN_ID_PATTERN.test(id) || Object.hasOwn(deps.installationErrors ?? {}, id) || Object.hasOwn(bootstrapErrors, id) || catalogRecoveries.has(id)) return false;
		const pkg = packages.get(id), previous = state.catalog[id];
		if (!pkg?.info.manifest || pkg.blocked || previous?.repository !== repository || previous.revision !== pkg.info.revision) return false;
		const root = path.join(directory, id);
		try { pluginRoot(directory); pluginRoot(root); }
		catch { return false; }
		return catalogTreeDigest(path.join(root, "dist")) === previous.tree;
	}

	/** Repository installs record no attested tree, only their source marker. */
	function storeUninstallable(id: string, state = readState(stateFile)): boolean {
		if (!communityEnabled || !state.communityEnabled || coreIds.has(id) || Object.hasOwn(deps.installationErrors ?? {}, id)) return false;
		const pkg = packages.get(id);
		if (!pkg?.info.manifest || pkg.blocked || !pkg.info.storeSource) return false;
		const root = path.join(directory, id);
		try { pluginRoot(directory); pluginRoot(root); }
		catch { return false; }
		return catalogTreeDigest(path.join(root, "dist")) !== undefined;
	}

	function removable(pkg: Package, state: State): boolean {
		return pkg.info.repository ? catalogUninstallable(pkg.info.id, pkg.info.repository, state) : storeUninstallable(pkg.info.id, state);
	}
	function canUninstall(pkg: Package, state: State): boolean {
		return !pkg.info.enabled && !pkg.activation && !pkg.retiring && state.enabled[pkg.info.id] !== true && pkg.info.status === "disabled";
	}
	/** One synchronous per-turn snapshot. Failed packages contribute nothing, not even instructions. */
	function agentContributions(context: PluginToolContext, reservedToolNames: readonly string[]): PluginAgentContributions {
		assertOpen();
		if (!initialized) throw new PluginHostError(503, "Plugin host is not initialized");
		if (!context || typeof context.chatId !== "string" || !context.chatId.trim() || !agentKinds.includes(context.agent)) throw new PluginHostError(400, "Invalid plugin tool context");
		const turn = Object.freeze({ chatId: context.chatId, agent: context.agent });
		const names = new Set(reservedToolNames);
		const result: PluginAgentContributions = { instructions: [], tools: [] };
		// Capture ALL registration lists before any factory can change registrations.
		const contributions = [...packages.keys()].sort().flatMap(id => {
			const pkg = packages.get(id)!, activation = pkg.activation;
			return pkg.info.enabled && activation?.ready && live(pkg, activation)
				? [{ pkg, activation, instructions: [...activation.instructions], factories: [...activation.tools], questions: [...activation.questions.values()], problems: [...activation.problems.values()] }]
				: [];
		});
		for (const { pkg, activation, instructions, factories, questions, problems } of contributions) {
			try {
				const texts = instructions.filter(item => item.agents.has(turn.agent)).map(item => item.text);
				const tools: AnyAgentTool[] = [];
				const packageNames = new Set<string>();
				for (const factory of factories.filter(item => item.agents.has(turn.agent))) {
					if (!live(pkg, activation)) break;
					const created: unknown = factory.create(turn);
					if (!Array.isArray(created)) {
						// A contract-violating async factory must not leak an unhandled rejection.
						if (created && typeof (created as { then?: unknown }).then === "function") void Promise.resolve(created).catch(() => {});
						throw new Error("Plugin tool factory must synchronously return a native tool array");
					}
					for (const tool of created as AnyAgentTool[]) {
						if (!tool || typeof tool.name !== "string" || !nativeToolName.test(tool.name)) throw new Error("Invalid native plugin tool name (letter/underscore first, letters/digits/_/-, max 64 characters)");
						if (names.has(tool.name) || packageNames.has(tool.name)) throw new Error(`Plugin tool name collision: ${tool.name}`);
						if (typeof tool.execute !== "function" || typeof tool.label !== "string" || typeof tool.description !== "string" ||
							(tool.prepareArguments !== undefined && typeof tool.prepareArguments !== "function") ||
							(tool.executionMode !== undefined && tool.executionMode !== "parallel" && tool.executionMode !== "sequential") ||
							(tool.replay !== undefined && tool.replay !== "safe" && tool.replay !== "never")) throw new Error(`Invalid native plugin tool definition: ${tool.name}`);
						try {
							validatePluginSchema(tool.parameters);
							if (tool.outputSchema !== undefined) validatePluginSchema(tool.outputSchema);
						} catch (error) { throw new Error(`Invalid native plugin tool schema (${tool.name}): ${errorText(error)}`); }
						packageNames.add(tool.name);
						const execute = tool.execute, prepare = tool.prepareArguments;
						const requireActive = () => { if (!live(pkg, activation)) throw new PluginHostError(409, `Plugin ${pkg.info.id} is disabled or unavailable`); };
						tools.push({
							...tool,
							...(prepare ? { prepareArguments: args => { requireActive(); return prepare.call(tool, args); } } : {}),
							async execute(toolCallId, input, signal, onUpdate) {
								requireActive();
								const combined = signal ? AbortSignal.any([signal, activation.controller.signal]) : activation.controller.signal;
								combined.throwIfAborted();
								const output = await execute.call(tool, toolCallId, input, combined, onUpdate ? update => {
									if (live(pkg, activation) && !combined.aborted) onUpdate(update);
								} : undefined);
								combined.throwIfAborted();
								return output;
							},
						});
					}
				}
				const questionTypes: PluginQuestionContribution[] = [];
				const variant = turn.agent === "prober" ? "probe" : turn.agent === "teacher" ? "teach" : undefined;
				if (variant) for (const definition of questions) {
					const tool = definition[variant];
					if (!tool) continue;
					if (names.has(tool.toolName) || packageNames.has(tool.toolName)) throw new Error(`Plugin tool name collision: ${tool.toolName}`);
					validatePluginSchema(createPluginQuestionParameters(definition, variant));
					packageNames.add(tool.toolName);
					questionTypes.push(Object.freeze({
						pluginId: pkg.info.id, definition, variant, signal: activation.controller.signal,
						requireActive() { if (!live(pkg, activation)) throw new PluginHostError(409, `Plugin ${pkg.info.id} is disabled or unavailable`); },
					}));
				}
				const problemTypes: NativePluginProblemContribution[] = [];
				if (turn.agent === "practice") for (const definition of problems) {
					const tool = definition.tool;
					if (names.has(tool.toolName) || packageNames.has(tool.toolName)) throw new Error(`Plugin tool name collision: ${tool.toolName}`);
					validatePluginSchema(createPluginProblemParameters(definition));
					packageNames.add(tool.toolName);
					problemTypes.push(Object.freeze({ pluginId: pkg.info.id, definition,
						signal: AbortSignal.any([activation.controller.signal, problemControllers.get(definition)!.signal]),
						requireActive() {
							if (!live(pkg, activation) || activation.problems.get(definition.id) !== definition) throw new PluginHostError(409, `Plugin ${pkg.info.id} is disabled or unavailable`);
						} }));
				}
				if (!live(pkg, activation)) continue;
				for (const name of packageNames) names.add(name);
				result.instructions.push(...texts);
				result.tools.push(...tools);
				if (questionTypes.length) (result.questionTypes ??= []).push(...questionTypes);
				if (problemTypes.length) (result.problemTypes ??= []).push(...problemTypes);
				if (pkg.contributionWarning !== undefined) {
					delete pkg.contributionWarning;
					if (pkg.restart) pkg.info.error = pkg.restart;
					else delete pkg.info.error;
					change(); // The current loadout recovered; independent package diagnostics remain.
				}
			} catch (e) {
				if (!live(pkg, activation)) continue;
				const warning = `Agent contributions (${turn.agent}): ${errorText(e)}`;
				if (pkg.contributionWarning !== warning) {
					pkg.contributionWarning = warning;
					pkg.info.error = [pkg.restart, warning].filter(Boolean).join("; ");
					change(); // Activation stays active: views, assets and operations remain usable.
				}
			}
		}
		return result;
	}

	return {
		initialize: (options?: { backgroundCommunity: boolean }) => enqueue(initializeInternal)
			.then(() => options?.backgroundCommunity ? undefined : communityStartup),
		agentContributions,
		resolveQuestionType(pluginId: string, typeId: string, contractVersion: number): PluginQuestionResolution {
			assertOpen();
			if (!initialized) throw new PluginHostError(503, "Plugin host is not initialized");
			const pkg = packages.get(pluginId), activation = pkg?.activation;
			if (!pkg || !pkg.info.enabled || !activation?.ready || !live(pkg, activation)) return { status: "unavailable" };
			const definition = activation.questions.get(typeId);
			if (!definition) return { status: "unavailable" };
			if (definition.incompatibleContractVersions?.includes(contractVersion)) return { status: "incompatible" };
			if (definition.contractVersion !== contractVersion) return { status: "unavailable" };
			return { status: "available", definition, signal: AbortSignal.any([activation.controller.signal, questionControllers.get(definition)!.signal]),
				requireActive() {
					if (!live(pkg, activation) || activation.questions.get(typeId) !== definition) throw new PluginHostError(409, `Plugin ${pkg.info.id} is disabled or unavailable`);
				} };
		},
		resolveProblemType(pluginId: string, typeId: string, contractVersion: number): PluginProblemResolution {
			assertOpen();
			if (!initialized) throw new PluginHostError(503, "Plugin host is not initialized");
			const pkg = packages.get(pluginId), activation = pkg?.activation;
			if (!pkg || !pkg.info.enabled || !activation?.ready || !live(pkg, activation)) return { status: "unavailable" };
			const definition = activation.problems.get(typeId);
			if (!definition) return { status: "unavailable" };
			if (definition.incompatibleContractVersions?.includes(contractVersion)) return { status: "incompatible" };
			if (definition.contractVersion !== contractVersion) return { status: "unavailable" };
			return { status: "available", definition, signal: AbortSignal.any([activation.controller.signal, problemControllers.get(definition)!.signal]),
				requireActive() {
					if (!live(pkg, activation) || activation.problems.get(typeId) !== definition) throw new PluginHostError(409, `Plugin ${pkg.info.id} is disabled or unavailable`);
				} };
		},
		conflicts(): { id: string; error: string }[] { assertOpen(); return conflicts.map(value => ({ ...value })); },
		list(): PluginInfo[] {
			assertOpen();
			return [...packages.values()].map(({ info }) => ({ ...info, ...(info.manifest ? { manifest: { ...info.manifest } } : {}) })).sort((a, b) => a.id.localeCompare(b.id));
		},
		modes(): PluginModeMetadata[] {
			assertOpen();
			if (!initialized) throw new PluginHostError(503, "Plugin host is not initialized");
			return [...packages.values()].flatMap(pkg => {
				const activation = pkg.activation;
				if (!pkg.info.enabled || pkg.restart || !activation?.ready || !live(pkg, activation)) return [];
				return [...activation.modes.values()].map(mode => ({ ...mode.metadata }));
			}).sort((a, b) => a.name.localeCompare(b.name) || a.pluginId.localeCompare(b.pluginId) || a.id.localeCompare(b.id));
		},
		workspaceAvailability(workspace: WorkspaceRecord) {
			const snapshots = [...packages.values()].map(candidate => ({
				id: candidate.info.id,
				enabled: candidate.info.enabled && !!candidate.activation?.ready && !candidate.restart,
				modeIds: candidate.activation?.ready ? [...candidate.activation.modes.keys()] : [],
			}));
			return resolveWorkspaceAvailability(workspace, snapshots);
		},
		async createWorkspace(input: { pluginId: string; modeId: string; title?: string }): Promise<WorkspaceRecord> {
			assertOpen();
			if (!initialized) throw new PluginHostError(503, "Plugin host is not initialized");
			if (!deps.workspaces) throw new PluginHostError(503, "Workspace creation is unavailable");
			if (!input || typeof input !== "object" || typeof input.pluginId !== "string" || !PLUGIN_ID_PATTERN.test(input.pluginId)
				|| typeof input.modeId !== "string" || !PLUGIN_MODE_ID_PATTERN.test(input.modeId)) throw new PluginHostError(400, "Invalid workspace mode identity");
			const pkg = packages.get(input.pluginId), activation = pkg?.activation;
			if (!pkg || !pkg.info.enabled || pkg.restart || !activation?.ready || !live(pkg, activation)) throw new PluginHostError(409, "Plugin is disabled or unavailable");
			const mode = activation.modes.get(input.modeId);
			if (!mode) throw new PluginHostError(404, "Mode is not registered or available");
			let title: string;
			try { title = parseWorkspaceTitle(input.title ?? mode.metadata.name); } catch (error) { throw new PluginHostError(400, error instanceof Error ? error.message : "Invalid workspace title"); }
			const workspace = deps.workspaces.create({ pluginId: pkg.info.id, modeId: mode.metadata.id, title });
			try {
				const signal = activation.controller.signal;
				signal.throwIfAborted();
				await mode.initializeWorkspace(Object.freeze({
					workspace: Object.freeze({ ...workspace }), signal,
					storage: deps.workspaceStateStore?.open(activation.dataDirectory, workspace.id) ?? (() => { throw new PluginHostError(503, "Plugin workspace state storage is unavailable"); })(),
				}));
				if (!live(pkg, activation) || activation.modes.get(input.modeId) !== mode) throw new PluginHostError(409, "Mode became unavailable during workspace creation");
				deps.onWorkspaceChanged?.();
				return workspace;
			} catch (error) {
				const rollbackErrors: string[] = [];
				let recordDeleted = false;
				try { deps.workspaceStateStore?.remove(activation.dataDirectory, workspace.id); }
				catch (rollbackError) { rollbackErrors.push(`state namespace rollback failed: ${errorText(rollbackError)}`); }
				if (!rollbackErrors.length) {
					try {
						deps.workspaces.delete(workspace.id);
						recordDeleted = true;
					}
					catch (rollbackError) { rollbackErrors.push(`host record rollback failed: ${errorText(rollbackError)}`); }
				}
				if (!recordDeleted) {
					try { deps.onWorkspaceChanged?.(); } catch { /* ignore */ }
				}
				throw new PluginHostError(500, `Workspace initialization failed (${workspace.id}): ${errorText(error)}${rollbackErrors.length ? `; rollback diagnostics: ${rollbackErrors.join("; ")}${rollbackErrors.some(item => item.startsWith("state namespace")) ? "; host record rollback was skipped to preserve the workspace identity" : ""}; workspace remains identifiable for recovery` : "; workspace record and plugin state namespace were rolled back"}`);
			}
		},
		workspaceState(idValue: string, key: string, operation: "get" | "set" | "delete", value?: unknown): { found: boolean; value?: unknown } {
			assertOpen();
			if (!initialized) throw new PluginHostError(503, "Plugin host is not initialized");
			if (!deps.workspaces) throw new PluginHostError(503, "Workspace storage is unavailable");
			let id: WorkspaceId;
			try { id = parseWorkspaceId(idValue); } catch { throw new PluginHostError(400, "Invalid workspace ID"); }
			if (typeof key !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(key)) throw new PluginHostError(400, "Invalid workspace state key");
			const workspace = deps.workspaces.read(id);
			if (!workspace) throw new PluginHostError(404, "Workspace not found");
			const pkg = packages.get(workspace.pluginId), activation = pkg?.activation;
			if (!pkg || !pkg.info.enabled || pkg.restart || !activation?.ready || !live(pkg, activation)) throw new PluginHostError(409, "Workspace plugin is disabled or unavailable");
			if (!activation.modes.has(workspace.modeId)) throw new PluginHostError(409, "Workspace mode is unavailable");
			const storage = deps.workspaceStateStore?.open(activation.dataDirectory, id);
			if (!storage) throw new PluginHostError(503, "Plugin workspace state storage is unavailable");
			if (operation === "get") { const stored = storage.get(key); return stored === undefined ? { found: false } : { found: true, value: stored }; }
			if (operation === "set") { storage.set(key, value); return { found: true }; }
			storage.delete(key); return { found: false };
		},
		getWorkspace(idValue: string): { workspace: WorkspaceRecord; availability: WorkspaceAvailability } {
			assertOpen();
			if (!initialized) throw new PluginHostError(503, "Plugin host is not initialized");
			if (!deps.workspaces) throw new PluginHostError(503, "Workspace storage is unavailable");
			let id: WorkspaceId;
			try { id = parseWorkspaceId(idValue); } catch { throw new PluginHostError(400, "Invalid workspace ID"); }
			const workspace = deps.workspaces.read(id);
			if (!workspace) throw new PluginHostError(404, "Workspace not found");
			const availability = this.workspaceAvailability(workspace);
			return { workspace, availability };
		},
		renameWorkspace(idValue: string, title: string): WorkspaceRecord {
			assertOpen();
			if (!initialized) throw new PluginHostError(503, "Plugin host is not initialized");
			if (!deps.workspaces) throw new PluginHostError(503, "Workspace metadata is unavailable");
			let id: WorkspaceId;
			try { id = parseWorkspaceId(idValue); } catch { throw new PluginHostError(400, "Invalid workspace ID"); }
			if (!deps.workspaces.read(id)) throw new PluginHostError(404, "Workspace not found");
			try {
				const workspace = deps.workspaces.rename(id, parseWorkspaceTitle(title));
				deps.onWorkspaceChanged?.();
				return workspace;
			}
			catch (error) { if (error instanceof PluginHostError) throw error; throw new PluginHostError(400, error instanceof Error ? error.message : "Invalid workspace title"); }
		},
		async deleteWorkspace(idValue: string): Promise<void> {
			assertOpen();
			if (!initialized) throw new PluginHostError(503, "Plugin host is not initialized");
			if (!deps.workspaces) throw new PluginHostError(503, "Workspace storage is unavailable");
			let id: WorkspaceId;
			try { id = parseWorkspaceId(idValue); } catch { throw new PluginHostError(400, "Invalid workspace ID"); }
			await deleteWorkspaceInternal(id);
		},
		inspectWorkspaces(): WorkspaceReconciliation & { interruptedDeletions: WorkspaceDeletionJournalEntry[] } {
			assertOpen();
			if (!deps.workspaces) throw new PluginHostError(503, "Workspace storage is unavailable");
			const reconciliation = deps.workspaces.inspect ? deps.workspaces.inspect() : { orphanIds: [], missingIds: [], invalidOrphanIds: [], invalidRecordIds: [], unreadableRecordIds: [] };
			const journal = getJournalEntries();
			return {
				...reconciliation,
				interruptedDeletions: journal,
			};
		},
		async recoverWorkspace(input: { id: string; action: "recover-orphan" | "remove-missing-reference" | "resume-deletion" }): Promise<{ ok: boolean; message: string; reconciliation: WorkspaceReconciliation }> {
			assertOpen();
			if (!deps.workspaces) throw new PluginHostError(503, "Workspace storage is unavailable");
			let id: WorkspaceId;
			try { id = parseWorkspaceId(input.id); } catch { throw new PluginHostError(400, "Invalid workspace ID"); }

			switch (input.action) {
				case "recover-orphan": {
					if (!deps.workspaces.recoverOrphan) throw new PluginHostError(501, "Orphan recovery is not supported");
					try {
						deps.workspaces.recoverOrphan(id);
						deps.onWorkspaceChanged?.();
						const reconciliation = deps.workspaces.inspect ? deps.workspaces.inspect() : { orphanIds: [], missingIds: [], invalidOrphanIds: [], invalidRecordIds: [], unreadableRecordIds: [] };
						return { ok: true, message: `Orphan workspace ${id} successfully recovered`, reconciliation };
					} catch (error) {
						throw new PluginHostError(400, error instanceof Error ? error.message : "Failed to recover orphan workspace");
					}
				}
				case "remove-missing-reference": {
					if (!deps.workspaces.removeMissingReference) throw new PluginHostError(501, "Missing reference removal is not supported");
					try {
						deps.workspaces.removeMissingReference(id);
						if (deps.onWorkspaceDeleted) {
							try { deps.onWorkspaceDeleted(id); } catch { /* ignore */ }
						}
						deps.onWorkspaceChanged?.();
						const reconciliation = deps.workspaces.inspect ? deps.workspaces.inspect() : { orphanIds: [], missingIds: [], invalidOrphanIds: [], invalidRecordIds: [], unreadableRecordIds: [] };
						return { ok: true, message: `Missing reference for workspace ${id} successfully removed`, reconciliation };
					} catch (error) {
						throw new PluginHostError(400, error instanceof Error ? error.message : "Failed to remove missing reference");
					}
				}
				case "resume-deletion": {
					await deleteWorkspaceInternal(id);
					const reconciliation = deps.workspaces.inspect ? deps.workspaces.inspect() : { orphanIds: [], missingIds: [], invalidOrphanIds: [], invalidRecordIds: [], unreadableRecordIds: [] };
					return { ok: true, message: `Interrupted deletion for workspace ${id} successfully completed`, reconciliation };
				}
				default: {
					const action = typeof input === "object" && input !== null && "action" in input ? String((input as { action: unknown }).action) : String(input);
					throw new PluginHostError(400, `Unknown recovery action: ${action}`);
				}
			}
		},
		communityEnabled: () => communityEnabled,
		communityModeError: () => communityModeError,
		catalogAction,
		catalogUninstallable,
		catalogRecoveryIssue,
		catalogUpdateSettings,
		updateGeneration,
		setAutomaticUpdates(id: string, enabled: boolean): Promise<void> {
			return enqueue(async () => {
				assertOpen(); await initializeInternal(); updateGeneration();
				const state = readState(stateFile), pkg = get(id), install = attestedUpdate(pkg, state);
				if (!install || catalogRecoveryIssue(id)) throw new PluginHostError(409, "Only unchanged catalog builds can use automatic updates.");
				if (enabled && state.automaticUpdates[id] === install.repository) return;
				if (!enabled && !Object.hasOwn(state.automaticUpdates, id)) return;
				if (enabled) state.automaticUpdates[id] = install.repository;
				else delete state.automaticUpdates[id];
				writeState(stateFile, state);
				if (!enabled) cancelOptIn(id);
				change(); // Never start an extra automatic pass when a preference changes.
			});
		},
		async stageCatalogUpdate(id: string, sha256: string, requestSignal: AbortSignal, load: (installed: { repository: string; version: string }, signal: AbortSignal) => Promise<{ listing: CommunityListing; release: CommunityRelease; zip: Buffer }>): Promise<void> {
			const admitted = await enqueue(async () => {
				assertOpen(); await initializeInternal();
				const signal = AbortSignal.any([updateGeneration(), requestSignal]);
				if (signal.aborted) throw new PluginHostError(409, "The plugin update was cancelled.");
				const recoveryFailure = catalogRecoveryIssue(id);
				if (recoveryFailure) throw new PluginHostError(409, recoveryFailure);
				const pkg = get(id), install = attestedUpdate(pkg, readState(stateFile));
				if (!install) throw new PluginHostError(409, "Only unchanged catalog builds can be updated here.");
				if (updatesInFlight.has(id)) throw new PluginHostError(409, "An update is already downloading for this plugin.");
				updates.discardFailure(id); // Explicit retry resets suppression, independent of opt-in.
				failedReceiptWrites.delete(id);
				updatesInFlight.set(id, signal);
				updateFailures.delete(id);
				change();
				return { pkg, install, version: pkg.info.manifest!.version, signal };
			});
			const { pkg, install, version, signal } = admitted;
			const requireInstalled = () => {
				if (signal.aborted || !communityEnabled || disposed) throw new PluginHostError(409, "The plugin update was cancelled.");
				const state = readState(stateFile), current = packages.get(id);
				const live = state.communityEnabled && current === pkg && attestedUpdate(pkg, state);
				if (!live || live.repository !== install.repository || live.revision !== install.revision || live.tree !== install.tree) throw new PluginHostError(409, "The installed plugin changed while checking for updates.");
			};
			try {
				const { listing, release, zip } = await load({ repository: install.repository, version }, signal);
				if (signal.aborted) throw new PluginHostError(409, "The plugin update was cancelled.");
				if (listing.id !== id || listing.repository !== install.repository || release.sha256 !== sha256 || !compatibleUpdate(release) || compareCommunityVersions(release.version, version) <= 0) throw new PluginHostError(409, "This exact update is no longer available.");
				try { verifyCommunityUpdate(zip, id, release, deps.appVersion); }
				catch (error) {
					await enqueue(async () => {
						requireInstalled();
						const ready = updates.read(id)?.metadata;
						// A failed fetch/validation must not make an already-verified
						// Ready artifact of the same pin look like a crash tail.
						if (!ready || !matchesInstalled(ready, install, version) || ready.sha256 !== release.sha256 || ready.version !== release.version) {
							recordTerminalFailure(stageBinding(id, install, release));
						}
					});
					throw new PluginHostError(409, `Cannot stage this update: ${errorText(error)}.`);
				}
				await enqueue(async () => {
					requireInstalled();
					saveStagedUpdate(stageBinding(id, install, release), zip, requireInstalled);
				});
			} catch (error) {
				if (signal.aborted || disposed) throw new PluginHostError(409, "The plugin update was cancelled.");
				const failure = isPluginHostError(error) ? error.message : "Could not save the pending plugin update. No build changed.";
				if (packages.get(id) === pkg) updateFailures.set(id, failure);
				throw isPluginHostError(error) ? error : new PluginHostError(500, failure);
			} finally {
				if (updatesInFlight.get(id) === signal) { updatesInFlight.delete(id); change(); }
			}
		},
		catalogUninstallableIds(): string[] {
			try {
				const state = readState(stateFile);
				return [...packages.values()].filter(pkg => canUninstall(pkg, state) && removable(pkg, state)).map(pkg => pkg.info.id);
			} catch { return []; } // State failure must never hide the live Off fence.
		},
		/** Plugins that pass every permanent uninstall check; they may still need to be turned off and finish stopping. */
		catalogRemovableIds(): string[] {
			try {
				const state = readState(stateFile);
				return [...packages.values()].filter(pkg => removable(pkg, state)).map(pkg => pkg.info.id);
			} catch { return []; }
		},
		installFromCatalog(listing: CommunityListing, release: CommunityRelease, action: "Install" | "Update", files: ReadonlyMap<string, Buffer>, signal: AbortSignal): Promise<boolean> {
			return enqueue(async () => {
				assertOpen(); await initializeInternal();
				if (signal.aborted || catalogAction(listing, release) !== action) throw new PluginHostError(409, "Plugin availability changed. Refresh the plugin list.");
				const id = listing.id, root = path.join(directory, id), update = action === "Update";
				const previous = readStateSource(stateFile), state = parseState(previous);
				if (previous === undefined || !state.communityEnabled) throw new PluginHostError(409, "Community plugins are off.");
				// Capture the retained directory itself, not just its pathname, at
				// queued admission. No-live publication rechecks it after attesting.
				const retained = update ? undefined : fs.lstatSync(root, { bigint: true, throwIfNoEntry: false });
				if (retained && (!retained.isDirectory() || state.catalog[id]?.repository !== listing.repository || exists(path.join(root, "dist")))) throw new PluginHostError(409, "Plugin availability changed. Refresh the plugin list.");
				if (update && state.enabled[id] !== false) { state.enabled[id] = false; writeState(stateFile, state); }
				let candidate: Package | undefined;
				const attest = (stagedRoot: string, tree: string) => {
					candidate = snapshot(stagedRoot, id, deps.appVersion, "community");
					state.catalog[id] = { repository: listing.repository, revision: candidate.info.revision, tree };
					writeState(stateFile, state);
				};
				try {
					if (update) publishCatalogFiles(directory, id, files, tree => attest(root, tree), state.catalog[id]?.tree);
					else {
						publishCatalogInstall(directory, id, files, retained, (stagedRoot, tree) => {
							state.enabled[id] = false;
							delete state.automaticUpdates[id]; // A no-live install always needs a new opt-in.
							attest(stagedRoot, tree);
							return () => writeState(stateFile, previous);
						});
						// Revision and contents are path-independent; only retarget the
						// in-memory package after the staged bytes become live.
						candidate!.rootDirectory = root;
						candidate!.directory = path.join(root, "dist");
					}
				} catch (error) {
					const pkg = packages.get(listing.id);
					if (error instanceof CatalogRollbackError && pkg) {
						pkg.blocked = true; pkg.info.status = "error"; pkg.info.error = error.message;
						change();
					}
					throw new PluginHostError(500, `Could not publish the plugin build: ${errorText(error)}`);
				}
				candidate!.info.repository = listing.repository;
				if (update || retiredCatalogIds.has(listing.id)) requireCatalogRestart(candidate!, `Restart required before enabling this ${update ? "updated" : "reinstalled"} version`);
				packages.set(listing.id, candidate!);
				clearStaleReceipt(listing.id, state.catalog[listing.id]!);
				updateFailures.delete(listing.id);
				waitingUpdates.delete(listing.id);
				change(); // Deliberately no discovery or activation here.
				return candidate!.info.restartRequired === true;
			});
		},
		uninstallFromCatalog(id: string, repository: string, revision: string, signal: AbortSignal): Promise<void> {
			return enqueue(async () => {
				assertOpen(); await initializeInternal();
				const state = readState(stateFile);
				const pkg = packages.get(id);
				if (signal.aborted || !pkg || pkg.info.revision !== revision || !catalogUninstallable(id, repository, state)) throw new PluginHostError(409, "This catalog build cannot be uninstalled in its current state. Refresh the plugin list.");
				if (!canUninstall(pkg, state)) throw new PluginHostError(409, "Disable the plugin and let it finish stopping before uninstalling.");
				// Keep the disabled choice, provenance and data. Reset update
				// preferences and artifacts when the build removal commits.
				try {
					removeCatalogFiles(directory, id, state.catalog[id]!.tree, () => {
						if (catalogUpdateId(id)) { updates.discard(id); updates.discardFailure(id); }
						if (Object.hasOwn(state.automaticUpdates, id)) { delete state.automaticUpdates[id]; writeState(stateFile, state); }
					});
				} catch (error) { throw new PluginHostError(500, `Could not uninstall the plugin build: ${errorText(error)}`); }
				cancelOptIn(id);
				failedReceiptWrites.delete(id);
				if (pkg.everActivated || pkg.restart) retiredCatalogIds.add(id);
				packages.delete(id);
				updateFailures.delete(id);
				waitingUpdates.delete(id);
				change();
			});
		},
		uninstallFromStore(id: string, revision: string, signal: AbortSignal): Promise<void> {
			return enqueue(async () => {
				assertOpen(); await initializeInternal();
				const state = readState(stateFile);
				const pkg = packages.get(id);
				if (signal.aborted || !pkg || pkg.info.revision !== revision || !storeUninstallable(id, state)) throw new PluginHostError(409, "This catalog build cannot be uninstalled in its current state. Refresh the plugin list.");
				if (!canUninstall(pkg, state)) throw new PluginHostError(409, "Disable the plugin and let it finish stopping before uninstalling.");
				const root = path.join(directory, id);
				try {
					safePluginDataDirectory(directory, id, coreData, true); // Move any legacy in-package data out first.
					removeCatalogFiles(directory, id, catalogTreeDigest(path.join(root, "dist"))!);
					fs.rmSync(path.join(root, STORE_SOURCE_FILE), { force: true });
					if (!fs.readdirSync(root).length) fs.rmdirSync(root);
				} catch (error) { throw new PluginHostError(500, `Could not uninstall the plugin build: ${errorText(error)}`); }
				if (pkg.everActivated || pkg.restart) retiredCatalogIds.add(id);
				packages.delete(id);
				change();
			});
		},
		async setCommunityEnabled(enabled: boolean, options?: { background: boolean }): Promise<void> {
			if (!enabled) return disableCommunity(options?.background);
			const offEpoch = communityOffEpoch;
			let resume: Promise<void> | undefined;
			await enqueue(async () => {
				assertOpen(); await initializeInternal();
				if (communityEnabled || offEpoch !== communityOffEpoch) return;
				const state = readState(stateFile);
				state.communityEnabled = true;
				writeState(stateFile, state);
				// Leaving Restricted can settle terminal local recovery; it never
				// applies a pending update or fetches for it in this session.
				await carryApprovals(settleCatalogRecoveries(state));
				communityGeneration = new AbortController();
				communityModeError = undefined;
				communityEnabled = true;
				scheduleAutomaticPass();
				const gate = communityGeneration.signal;
				resume = enqueue(async () => {
					if (gate.aborted || disposed) return;
					const current = readState(stateFile);
					await discover(current, false);
					if (!gate.aborted) await resumeCommunity(current);
				});
				change();
			});
			if (resume) {
				if (options?.background) background(resume);
				else await resume;
			}
		},
		setEnabled(id: string, enabled: boolean, options?: { background: boolean }): Promise<void> {
			// Let a cooperative in-flight activation finish so queued teardown cannot deadlock.
			if (!enabled) {
				const activation = packages.get(id)?.activation;
				if (activation && !activation.ready) activation.controller.abort();
			}
			let retirement: Promise<void> | undefined;
			return enqueue(async () => {
				assertOpen(); await initializeInternal();
				if (!PLUGIN_ID_PATTERN.test(id) || typeof enabled !== "boolean") throw new PluginHostError(400, "Invalid plugin enable request");
				const pkg = get(id), recoveryFailure = catalogRecoveryErrors[id];
				if (enabled && recoveryFailure) throw new PluginHostError(409, recoveryFailure);
				if (enabled && pkg.info.origin === "community" && (!communityEnabled || pkg.retiring)) throw new PluginHostError(409, pkg.retiring ? "A previous plugin activation is still stopping." : "Community plugins are off.");
				if (enabled && pkg.info.restartRequired) throw new PluginHostError(409, pkg.restart ?? "Restart required before enabling this build");
				if (enabled) {
					let approvedRevisions: Record<string, string> | undefined;
					if (pkg.info.origin === "community") {
						let candidate: Package | undefined;
						try {
							candidate = (pkg.blocked && !pkg.info.manifest)
								? snapshot(pkg.rootDirectory, id, deps.appVersion, "community")
								: pkg;
						} catch {
							candidate = undefined;
						}
						if (candidate && !candidate.blocked && !candidate.restart && candidate.info.revision.length > 0) {
							await approveCommunityPlugin(id, candidate.info.revision);
							approvedRevisions = { [id]: candidate.info.revision };
						}
					}
					const state = readState(stateFile); // Recheck before overwriting externally changed state.
					state.enabled[id] = true; writeState(stateFile, state);
					if (pkg.activation?.ready) return;
					pkg.info.enabled = true;
					// Discover edits BEFORE first native evaluation or reactivation.
					await discover(state, true, approvedRevisions);
					const current = get(id);
					if (current === pkg) await activate(current);
				} else {
					const state = readState(stateFile); // Recheck before overwriting externally changed state.
					state.enabled[id] = false; writeState(stateFile, state);
					pkg.info.enabled = false;
					if (pkg.info.origin === "community") retirement = stopCommunity(pkg);
					else {
						delete pkg.contributionWarning;
						const failures = await deactivate(pkg);
						pkg.info.status = failures.length || pkg.blocked ? "error" : "disabled";
						pkg.info.error = failures.length ? `Cleanup: ${failures.join("; ")}` : pkg.restart ?? (pkg.blocked ? pkg.info.error : undefined);
					}
				}
				change();
				deps.onWorkspaceChanged?.();
			}).then(() => {
				if (retirement && options?.background) { background(retirement); return; }
				return retirement;
			});
		},
		refresh: () => enqueue(async () => {
			assertOpen();
			await initializeInternal();
			await discover(readState(stateFile));
			change();
			deps.onWorkspaceChanged?.();
		}),
		async call(id: string, operation: string, input?: unknown): Promise<unknown> {
			assertOpen();
			const pkg = get(id), activation = pkg.activation;
			if (!pkg.info.enabled || !activation?.ready || !live(pkg, activation)) throw new PluginHostError(409, "Plugin is disabled or unavailable");
			if (!operationId.test(operation)) throw new PluginHostError(400, "Invalid plugin operation id");
			const handler = activation.handlers.get(operation);
			if (!handler) throw new PluginHostError(404, `Unknown plugin operation: ${operation}`);
			return handler(input);
		},
		async convertDocument(id: string, request: Request): ReturnType<PluginFrontendContext["documents"]["toMarkdown"]> {
			assertOpen();
			const pkg = get(id), activation = pkg.activation;
			if (!pkg.info.enabled || !activation?.ready || !live(pkg, activation)) throw new PluginHostError(409, "Plugin is disabled or unavailable");
			const requireCurrent = () => {
				assertOpen();
				if (!pkg.info.enabled || !activation.ready || !live(pkg, activation)) throw new PluginHostError(409, "Plugin is disabled or unavailable");
				if (request.signal.aborted) throw new PluginHostError(409, "Document conversion was cancelled");
			};
			requireCurrent();
			if (!deps.convertDocument) throw new PluginHostError(503, "Document conversion is unavailable");
			const signal = AbortSignal.any([activation.controller.signal, request.signal]);
			try {
				const result = await deps.convertDocument(request, signal);
				requireCurrent();
				return result;
			} catch (error) { requireCurrent(); throw error; }
		},
		asset(id: string, segments: string[]): { bytes: Uint8Array; contentType: string } {
			assertOpen();
			const pkg = get(id), manifest = pkg.info.manifest;
			if (!pkg.info.enabled || pkg.info.status !== "active" || !manifest || pkg.blocked || !pkg.activation?.ready || !live(pkg, pkg.activation)) throw new PluginHostError(409, "Plugin assets are disabled or unavailable");
			if (!segments.length || !segments.every(safeSegment)) throw new PluginHostError(400, "Invalid plugin asset path");
			const file = segments.join("/");
			if (!(segments.length === 1 && (file === manifest.main || file === manifest.styles || (manifest.image && file === manifest.image))) && !(segments.length > 1 && segments[0] === "assets")) throw new PluginHostError(404, "Plugin asset is not allowlisted");
			if (segments.some(s => s === "data") || file === manifest.backend) throw new PluginHostError(404, "Private plugin file");
			try {
				if (pkg.info.origin === "core") pluginRoot(core!.directory);
				pluginRoot(pkg.rootDirectory); regularFile(pkg.directory, file);
			} catch { throw new PluginHostError(404, "Unknown or unsafe plugin asset"); }
			const bytes = pkg.files.get(file);
			if (!bytes) throw new PluginHostError(404, "Unknown plugin asset");
			return { bytes: Uint8Array.from(bytes), contentType: mimeTypes[path.extname(file).toLowerCase()] ?? "application/octet-stream" };
		},
		readme(id: string): string | null {
			assertOpen();
			const pkg = packages.get(id);
			if (!pkg) throw new PluginHostError(404, "Plugin not found");
			const candidates = [
				pkg.info.manifest?.readme ? path.join(/* turbopackIgnore: true */ pkg.rootDirectory, pkg.info.manifest.readme) : null,
				path.join(/* turbopackIgnore: true */ pkg.rootDirectory, "README.md"),
				path.join(/* turbopackIgnore: true */ pkg.directory, "README.md"),
				path.join(/* turbopackIgnore: true */ pkg.rootDirectory, "readme.md"),
				path.join(/* turbopackIgnore: true */ pkg.directory, "readme.md"),
			].filter(Boolean) as string[];

			for (const file of candidates) {
				try {
					if (fs.existsSync(/* turbopackIgnore: true */ file) && fs.statSync(/* turbopackIgnore: true */ file).isFile()) {
						return fs.readFileSync(/* turbopackIgnore: true */ file, "utf8");
					}
				} catch {}
			}
			return null;
		},
		hasRestartRequired(): boolean {
			for (const pkg of packages.values()) {
				if (pkg.restart) return true;
			}
			return false;
		},
		dispose(): Promise<void> {
			if (disposing) return disposing;
			disposed = true; // Immediately fence callers, including queued work.
			communityGeneration.abort();
			cancelAutomaticTimer?.(); cancelAutomaticTimer = undefined;
			for (const pkg of packages.values()) pkg.activation?.controller.abort();
			const stopped = [...packages.values()].filter(pkg => pkg.info.origin === "community").map(pkg => stopCommunity(pkg));
			disposing = enqueue(async () => {
				for (const pkg of packages.values()) {
					if (pkg.info.origin === "core") { await deactivate(pkg); pkg.info.status = "disabled"; }
				}
			}).then(async () => { await Promise.all(stopped); });
			return disposing;
		},
	};
}
