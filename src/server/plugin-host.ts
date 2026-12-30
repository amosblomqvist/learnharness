import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { AUTH_FILE } from "../../config.ts";
import { COMMUNITY_STAGE_PREFIX, PLUGIN_API_VERSION, PLUGIN_ID_PATTERN, parsePluginManifest } from "../core/plugins.ts";
import { validatePluginSchema } from "../core/plugin-validation.ts";
import { createPluginQuestionParameters, preparePluginQuestionType, prepareSessionKindFilter } from "../core/plugin-questions.ts";
import { isSessionKindId } from "../core/session-kinds.ts";
import type { ChatKind } from "../core/contracts/chat.ts";
import { preparePluginRecordKind, preparePluginSessionKind, type PreparedPluginRecordKind, type PreparedPluginSessionKind } from "../core/plugin-session-kinds.ts";
import type { PluginQuestionVariant } from "../core/plugin-questions.ts";
import type { NativePluginQuestionDefinition } from "../agent/plugin-question-tools.ts";
import { allSegmentPaths } from "../agent/prompt-segments.ts";
import { preparePluginProblemType, createPluginProblemParameters, preparePluginConcludeType, createPluginConcludeParameters, type PluginConcludeTypeDefinition, type PluginSelectedProblemSnapshot } from "../core/plugin-problems.ts";
import type { HostProblemRegistration, NativePluginConcludeContribution, NativePluginProblemContribution } from "../agent/plugin-problem-tools.ts";
import type { PluginExtractNowResult, PluginAgentKind, PluginBackendContext, PluginBackendModule, PluginCleanup, PluginFrontendContext, PluginInfo, PluginInference, PluginInstructions, PluginLearningData, PluginRecordKindSummary, PluginSessionKindSummary, PluginManifest, PluginNotification, PluginToolContext, PluginTools } from "../core/plugins.ts";
import type { PluginAgentService } from "../core/plugin-agents.ts";
import type { PluginWorkerService } from "../core/plugin-workers.ts";
import type { ServerEvent } from "../core/events.ts";
import { safePluginDataDirectory } from "../store/plugin-data-paths.ts";
import { createPluginRecordCoverage } from "../store/plugin-record-coverage.ts";
import { createPluginStorage, insidePluginStorageCallback } from "../store/plugin-storage.ts";
import { captureRecordStorageAuthority } from "./record-lock.ts";
import { compareCommunityVersions, compatibleCommunityRelease, REPOSITORY_PATTERN, SHA256_PATTERN, type CommunityFeed, type CommunityListing, type CommunityRelease } from "../core/community-catalog.ts";
import type { PluginUpdateSettings } from "../core/plugin-update-settings.ts";
import { CatalogRollbackError, catalogTreeDigest, publishCatalogFiles, publishCatalogInstall, recoverCatalogPublications, removeCatalogFiles, retireCatalogRecovery, type CatalogRecovery } from "./community-plugin-files.ts";
import { verifyCommunityPluginPackage } from "./community-plugin-package.ts";
import { catalogUpdateId, createCommunityUpdateStore, verifyCommunityUpdate, type StagedCommunityUpdate } from "./community-plugin-updates.ts";
import { serverLocale, serverTranslate, serverTranslateFor } from "./i18n";
import { pluralForm } from "../core/i18n.ts";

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
	/** Configured authorization path; isolated host fixtures may supply a stand-in. */
	authFile?: string;
	createServices(info: { manifest: PluginManifest; directory: string; dataDirectory: string; signal: AbortSignal; cleanup: (fn: PluginCleanup) => void }): {
		learning: PluginLearningData; inference: PluginInference; agents: PluginAgentService; workers: PluginWorkerService;
		createBackgroundTool: PluginBackendContext["createBackgroundTool"];
	};
	/** One process-wide pure converter; no backend services are needed for uploads. */
	convertDocument?: (request: Request, signal: AbortSignal) => ReturnType<PluginFrontendContext["documents"]["toMarkdown"]>;
	onChange?: (communityEnabled: boolean) => void;
	onNotification?: (notification: PluginNotification) => void;
	subscribeEvents?: (listener: (event: ServerEvent) => void) => () => void;
	/** ctx.records.extractNow: the host's record extraction for one chat, scoped to
	 *  the calling plugin's own records. Absent (tests): every call is refused. */
	extractRecordNow?: (pluginId: string, chatId: string, caller: AbortSignal) => Promise<PluginExtractNowResult>;
	/** Startup installation/recovery failures, including failures before a package directory exists. */
	installationErrors?: Record<string, string>;
	/** Recover task records after publication recovery, before discovery. */
	recoverTaskRecords?: () => Record<string, string>;
	/** Same bounded, credential-free catalog reader used by the HTTP adapter. */
	readCommunityCatalog?: (signal: AbortSignal) => Promise<CommunityFeed>;
	downloadCommunityUpdate?: (listing: CommunityListing, release: CommunityRelease, signal: AbortSignal) => Promise<Buffer>;
	/** In-process cadence only; the monotonic clock is injectable for tests. */
	automaticUpdateClock?: { now(): number; schedule(run: () => void, delay: number): () => void };
}
interface Instructions { agents: Set<PluginAgentKind>; sessionKinds?: Set<ChatKind>; text: string }
interface Tools { agents: Set<PluginAgentKind>; sessionKinds?: Set<ChatKind>; create: PluginTools["create"] }
/** Session/record kinds (stage B): live registry lookups by full id. A disabled,
 * missing or unregistering plugin resolves unavailable; names stay displayable. */
export type PluginSessionKindResolution =
	| { status: "available"; pluginId: string; pluginName: string; definition: PreparedPluginSessionKind; signal: AbortSignal; requireActive(): void }
	| { status: "unavailable"; pluginId: string; pluginName: string };
export type PluginRecordKindResolution =
	| { status: "available"; pluginId: string; definition: PreparedPluginRecordKind;
		/** Host-owned bookkeeping at <dataDirectory>/records/<localId>/coverage.jsonl. */
		readonly coverage: ReturnType<typeof createPluginRecordCoverage>;
		signal: AbortSignal; registrationSignal: AbortSignal; storageOwner: object; requireActive(): void }
	| { status: "unavailable"; pluginId: string };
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
	| { status: "incompatible"; availability?: "selected" }
	| { status: "unavailable" };
export type PluginProblemResolution =
	| { status: "available"; definition: HostProblemRegistration; signal: AbortSignal; requireActive(): void }
	| { status: "incompatible" | "unavailable" };
export interface PluginAgentContributions { instructions: string[]; tools: AgentTool<any>[]; questionTypes?: PluginQuestionContribution[]; problemTypes?: NativePluginProblemContribution[]; concludeTypes?: NativePluginConcludeContribution[] }
interface Activation {
	controller: AbortController;
	cleanups: PluginCleanup[];
	handlers: Map<string, (input: unknown) => unknown | Promise<unknown>>;
	instructions: Set<Instructions>;
	tools: Set<Tools>;
	questions: Map<string, QuestionDefinition>;
	problems: Map<string, HostProblemRegistration>;
	conclusions: Map<string, PluginConcludeTypeDefinition>;
	sessionKinds: Map<string, PreparedPluginSessionKind>;
	recordKinds: Map<string, PreparedPluginRecordKind>;
	dataDirectory?: string;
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
interface State { version: 1; enabled: Record<string, boolean>; communityEnabled: boolean; catalog: Record<string, CatalogInstall>; automaticUpdates: Record<string, string> }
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
const agentKinds: readonly PluginAgentKind[] = ["prober", "teacher", "practice", "free"];
function targets(agents: PluginAgentKind[]): Set<PluginAgentKind> {
	if (!Array.isArray(agents) || !agents.length || !agents.every(agent => agentKinds.includes(agent))) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.contributionsTargets"));
	return new Set(agents);
}
/** Optional exact session-kind filter; absent applies in every session kind. */
function sessionKindTargets(sessionKinds: unknown): Set<ChatKind> | undefined {
	return sessionKinds === undefined ? undefined : new Set(prepareSessionKindFilter(sessionKinds));
}
const inSessionKind = (filter: ReadonlySet<ChatKind> | readonly ChatKind[] | undefined, kind: ChatKind) =>
	filter === undefined || (Array.isArray(filter) ? filter.includes(kind) : (filter as ReadonlySet<ChatKind>).has(kind));
const safeSegment = (p: string) => /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(p);

function readStateSource(filename: string): Buffer | undefined {
	if (!exists(filename)) return undefined;
	if (!fs.lstatSync(filename).isFile() || fs.lstatSync(filename).isSymbolicLink()) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.unsafeState"));
	return fs.readFileSync(/* turbopackIgnore: true */ filename);
}
function readState(filename: string): State { return parseState(readStateSource(filename)); }
function parseState(source: Buffer | undefined): State {
	if (source === undefined) return { version: 1, enabled: Object.create(null), communityEnabled: false, catalog: Object.create(null), automaticUpdates: Object.create(null) };
	const value: unknown = JSON.parse(source.toString("utf8"));
	if (!object(value) || value.version !== 1 || !object(value.enabled)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.invalidState"));
	const enabled: Record<string, boolean> = Object.create(null);
	for (const [id, flag] of Object.entries(value.enabled)) {
		if (!PLUGIN_ID_PATTERN.test(id) || typeof flag !== "boolean") throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.invalidStateEnabledEntry"));
		enabled[id] = flag;
	}
	if (value.communityEnabled !== undefined && typeof value.communityEnabled !== "boolean") throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.invalidCommunityMode"));
	const catalog: State["catalog"] = Object.create(null);
	if (value.catalog !== undefined) {
		if (!object(value.catalog)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.invalidCatalogState"));
		for (const [id, install] of Object.entries(value.catalog)) {
			if (!PLUGIN_ID_PATTERN.test(id) || !object(install) || typeof install.repository !== "string" || !REPOSITORY_PATTERN.test(install.repository) || typeof install.revision !== "string" || !SHA256_PATTERN.test(install.revision) || typeof install.tree !== "string" || !SHA256_PATTERN.test(install.tree)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.invalidCatalogEntry"));
			catalog[id] = { repository: install.repository, revision: install.revision, tree: install.tree };
		}
	}
	const automaticUpdates: State["automaticUpdates"] = Object.create(null);
	if (value.automaticUpdates !== undefined) {
		if (!Array.isArray(value.automaticUpdates)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.invalidAutomaticUpdatePreferences"));
		for (const item of value.automaticUpdates) {
			if (!object(item) || typeof item.id !== "string" || !catalogUpdateId(item.id) || typeof item.repository !== "string" || !REPOSITORY_PATTERN.test(item.repository) || Object.hasOwn(automaticUpdates, item.id)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.invalidAutomaticUpdatePreference"));
			automaticUpdates[item.id] = item.repository;
		}
	}
	return { version: 1, enabled, communityEnabled: value.communityEnabled === true, catalog, automaticUpdates };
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
	if (!segments.every(safeSegment)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.invalidFilePath"));
	let current = root;
	if (!fs.lstatSync(root).isDirectory() || fs.lstatSync(root).isSymbolicLink()) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.unsafeDirectory"));
	const realRoot = fs.realpathSync(/* turbopackIgnore: true */ root);
	for (let i = 0; i < segments.length; i++) {
		current = path.join(current, segments[i]!);
		const stat = fs.lstatSync(current);
		if (stat.isSymbolicLink() || (i === segments.length - 1 ? !stat.isFile() : !stat.isDirectory())) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.symlinksAndNonFiles"));
		const real = fs.realpathSync(/* turbopackIgnore: true */ current);
		if (!real.startsWith(realRoot + path.sep)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.fileEscapesPackage"));
	}
	return current;
}
function pluginRoot(directory: string): void {
	const stat = fs.lstatSync(directory);
	if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.unsafeDirectory"));
}
function snapshot(rootDirectory: string, id: string, appVersion: string, origin: "core" | "community"): Package {
	pluginRoot(rootDirectory);
	const directory = origin === "core" ? rootDirectory : path.join(/* turbopackIgnore: true */ rootDirectory, "dist");
	if (!exists(directory)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.missingBuild"));
	pluginRoot(directory);
	const files = new Map<string, Buffer>();
	const manifestBytes = fs.readFileSync(/* turbopackIgnore: true */ regularFile(directory, "manifest.json"));
	const manifest = Object.freeze(parsePluginManifest(JSON.parse(manifestBytes.toString("utf8")), id, appVersion));
	function collect(relative: string): void {
		for (const name of fs.readdirSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ directory, relative)).sort()) {
			if (!safeSegment(name) || (!relative && name === "data")) continue;
			const file = relative ? `${relative}/${name}` : name;
			const stat = fs.lstatSync(path.join(directory, file));
			if (stat.isSymbolicLink()) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.symlinksNotAllowed", { file }));
			if (stat.isDirectory()) {
				if (file === "assets" || file.startsWith("assets/")) collect(file);
			} else if (stat.isFile()) files.set(file, fs.readFileSync(/* turbopackIgnore: true */ regularFile(directory, file)));
			else throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.invalidFile", { file }));
		}
	}
	collect("");
	for (const entry of [manifest.main, manifest.backend, manifest.styles]) if (entry && !files.has(entry)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.missingEntry", { entry }));
	const hash = createHash("sha256");
	for (const [file, bytes] of files) { hash.update(`${file.length}:${file}:${bytes.length}:`); hash.update(bytes); }
	return { rootDirectory, directory, files, info: { id, origin, manifest, enabled: false, status: "disabled", revision: hash.digest("hex") } };
}
const mimeTypes: Record<string, string> = {
	".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
	".woff": "font/woff", ".woff2": "font/woff2", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8",
};

/** Injectable, trusted-local-code host. Importing this module does no IO. */
export function createPluginHost(deps: PluginHostDependencies) {
	// Installed packages/state are runtime inputs, not build-time dependencies.
	// Keep the runtime dist joins annotated too: a dynamic root plus a literal
	// "dist" otherwise picks up test fixture builds in the standalone trace.
	const directory = path.resolve(/* turbopackIgnore: true */ deps.directory);
	const stateFile = path.resolve(/* turbopackIgnore: true */ directory, "..", "plugins-state.json");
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
	const problemControllers = new WeakMap<HostProblemRegistration, AbortController>();
	const concludeControllers = new WeakMap<PluginConcludeTypeDefinition, AbortController>();
	const sessionKindSignals = new WeakMap<PreparedPluginSessionKind, { controller: AbortController; signal: AbortSignal }>();
	const recordKindControllers = new WeakMap<PreparedPluginRecordKind, AbortController>();
	let initialized = false, disposed = false, communityEnabled = false;
	let communityModeError: string | undefined;
	let communityGeneration = new AbortController();
	let communityOffEpoch = 0;
	let serial: Promise<unknown> = Promise.resolve();
	let disposing: Promise<void> | undefined;
	const assertOpen = () => { if (disposed) throw new PluginHostError(503, serverTranslate(serverLocale(), "pluginHostErrors.hostDisposed")); };
	const change = () => { if (disposed) return; try { deps.onChange?.(communityEnabled); } catch { /* Observers do not own host lifecycle. */ } };
	const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
		const result = serial.then(fn); serial = result.catch(() => {}); return result;
	};
	const get = (id: string) => { const pkg = packages.get(id); if (!pkg) throw new PluginHostError(404, serverTranslate(serverLocale(), "pluginHostErrors.unknownPlugin", { id })); return pkg; };
	const live = (pkg: Package, activation: Activation) => !disposed && (pkg.info.origin === "core" || communityEnabled) && pkg.activation === activation && !activation.controller.signal.aborted;

	function invalidateActivation(pkg: Package, activation: Activation) {
		pkg.activation = undefined; // Invalidate callbacks BEFORE abort listeners and cleanup run.
		activation.ready = false;
		activation.handlers.clear();
		activation.instructions.clear();
		activation.tools.clear();
		activation.questions.clear();
		activation.problems.clear();
		activation.conclusions.clear();
		activation.sessionKinds.clear();
		activation.recordKinds.clear();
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
		if (!pkg.blocked) pkg.info.error = failure ?? pkg.restart ?? serverTranslate(serverLocale(), "pluginHostErrors.stillStopping");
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
			pkg.info.error = [failure, ...failures.map(value => serverTranslate(serverLocale(), "pluginHostErrors.cleanupPrefix", { value })), pkg.restart, pkg.blocked ? pkg.info.error : undefined].filter(Boolean).join("; ") || undefined;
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
		const manifest = pkg.info.manifest;
		pkg.everActivated = true;
		const activation: Activation = { controller: new AbortController(), cleanups: [], handlers: new Map(), instructions: new Set(), tools: new Set(), questions: new Map(), problems: new Map(), conclusions: new Map(), sessionKinds: new Map(), recordKinds: new Map(), ready: false, lateCleanups: new Set() };
		pkg.activation = activation;
		const requireLive = () => { if (!live(pkg, activation)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.activationNoLongerActive")); };
		const cleanup = (fn: PluginCleanup) => {
			if (typeof fn !== "function") throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.cleanupMustBeFunction"));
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
				const dataDirectory = safePluginDataDirectory(directory, manifest.id, coreData, true)!;
				activation.dataDirectory = dataDirectory;
				const services = deps.createServices({ manifest, directory: pkg.directory, dataDirectory, signal: activation.controller.signal, cleanup });
				cleanup(() => services.agents.dispose());
				cleanup(() => services.workers.dispose());
				// i18n-wave inc-14-base: backend activations capture the learner's
				// language ONCE (switching requires an Electron restart), mirroring the
				// frontend binding. t rides the memoized locale-bound closure; the
				// generation-time serverTranslate(serverLocale(), …) calls above keep
				// their established live-read behavior.
				const backendLocale = serverLocale();
				const ctx: PluginBackendContext = {
					manifest, directory: pkg.directory, dataDirectory, signal: activation.controller.signal, cleanup, ...services,
					storage: createPluginStorage({
						resolveRoot: () => safePluginDataDirectory(directory, manifest.id, coreData),
						authFile: deps.authFile ?? AUTH_FILE,
						signal: activation.controller.signal,
						requireActive: requireLive,
						captureAuthority: () => captureRecordStorageAuthority(activation),
					}),
					locale: backendLocale,
					t: serverTranslateFor(backendLocale),
					pluralForm: count => pluralForm(backendLocale, count),
					createBackgroundTool(context, definition) { requireLive(); return services.createBackgroundTool(context, definition); },
					registerInstructions(contribution: PluginInstructions) {
						requireLive();
						const agents = targets(contribution?.agents);
						const sessionKinds = sessionKindTargets(contribution.sessionKinds);
						if (typeof contribution.text !== "string" || !contribution.text.trim()) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.instructionsNonemptyText"));
						const registered = { agents, ...(sessionKinds ? { sessionKinds } : {}), text: contribution.text };
						activation.instructions.add(registered);
						return () => { activation.instructions.delete(registered); };
					},
					registerTools(contribution: PluginTools) {
						requireLive();
						const agents = targets(contribution?.agents);
						const sessionKinds = sessionKindTargets(contribution.sessionKinds);
						if (typeof contribution.create !== "function") throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.toolsRequireNativeFactory"));
						const registered = { agents, ...(sessionKinds ? { sessionKinds } : {}), create: contribution.create.bind(contribution) };
						activation.tools.add(registered);
						return () => { activation.tools.delete(registered); };
					},
					registerQuestionType(definition) {
						requireLive();
						const registered = preparePluginQuestionType(definition);
						if (activation.questions.has(registered.id)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.duplicateQuestionType", { id: registered.id }));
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
						if (activation.problems.has(registered.id)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.duplicateProblemType", { id: registered.id }));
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
					registerConcludeType(definition) {
						requireLive();
						const registered = preparePluginConcludeType(definition);
						if (activation.conclusions.has(registered.id)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.duplicateConclusionType", { id: registered.id }));
						const controller = new AbortController();
						concludeControllers.set(registered, controller);
						activation.conclusions.set(registered.id, registered);
						if (activation.ready) change();
						return () => {
							if (activation.conclusions.get(registered.id) !== registered) return;
							activation.conclusions.delete(registered.id);
							controller.abort();
							if (activation.ready && live(pkg, activation)) change();
						};
					},
					registerSessionKind(definition) {
						requireLive();
						const registered = preparePluginSessionKind(manifest.id, definition, new Set(allSegmentPaths()));
						if (activation.sessionKinds.has(registered.localId)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.duplicateSessionKind", { id: registered.localId }));
						const controller = new AbortController();
						sessionKindSignals.set(registered, { controller, signal: AbortSignal.any([activation.controller.signal, controller.signal]) });
						activation.sessionKinds.set(registered.localId, registered);
						if (activation.ready) change();
						return () => {
							if (activation.sessionKinds.get(registered.localId) !== registered) return;
							activation.sessionKinds.delete(registered.localId);
							controller.abort();
							if (activation.ready && live(pkg, activation)) change();
						};
					},
					registerRecordKind(definition) {
						requireLive();
						const registered = preparePluginRecordKind(manifest.id, definition);
						if (activation.recordKinds.has(registered.localId)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.duplicateRecordKind", { id: registered.localId }));
						const controller = new AbortController();
						recordKindControllers.set(registered, controller);
						activation.recordKinds.set(registered.localId, registered);
						if (activation.ready) change();
						return () => {
							if (activation.recordKinds.get(registered.localId) !== registered) return;
							activation.recordKinds.delete(registered.localId);
							controller.abort();
							if (activation.ready && live(pkg, activation)) change();
						};
					},
					records: Object.freeze({
						async extractNow(chatId: string): Promise<PluginExtractNowResult> {
							requireLive();
							if (typeof chatId !== "string" || !/^[A-Za-z0-9_-]+$/.test(chatId)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.invalidChatId"));
							if (insidePluginStorageCallback()) return { status: "refused", reason: "re-entry" };
							if (!deps.extractRecordNow) return { status: "refused", reason: "unavailable" };
							return deps.extractRecordNow(manifest.id, chatId, activation.controller.signal);
						},
					}),
					handle(name, handler) {
						requireLive();
						if (!operationId.test(name) || typeof handler !== "function") throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.invalidOperationIdOrHandler"));
						if (activation.handlers.has(name)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.duplicateOperation", { name }));
						// Unique token prevents a stale unregister from deleting a replacement.
						const registered = (input: unknown) => handler(input);
						activation.handlers.set(name, registered);
						return () => { if (activation.handlers.get(name) === registered) activation.handlers.delete(name); };
					},
					events: {
						on(listener) {
							requireLive();
							if (typeof listener !== "function") throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.invalidEventListener"));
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
							if (!operationId.test(topic)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.invalidNotificationTopic"));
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
					if (!pkg.backend || typeof pkg.backend.activate !== "function") throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.backendMustExportActivate"));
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
			delete pkg.contributionWarning;
			delete pkg.info.error;
		} catch (e) {
			if (pkg.activation !== activation) return;
			if (gate) {
				delete activation.pending; // The activation rejection is the error, not a second cleanup failure.
				void stopCommunity(pkg, errorText(e));
			} else {
				const failures = await deactivate(pkg);
				pkg.info.status = "error";
				pkg.info.error = [errorText(e), ...failures.map(f => serverTranslate(serverLocale(), "pluginHostErrors.cleanupPrefix", { value: f }))].join("; ");
			}
		}
	}

	// The existing catalog provenance is retained when only dist is removed.
	// A data-only catalog directory is not an installed plugin, and remains
	// available for explicit reinstallation from the same repository.
	function retainedCatalogRoot(id: string, state: State): boolean {
		if (!state.catalog[id]) return false;
		const root = path.join(directory, id);
		try { pluginRoot(root); return !exists(path.join(/* turbopackIgnore: true */ root, "dist")); }
		catch { return false; }
	}
	function requireCatalogRestart(pkg: Package, message: string) {
		pkg.restart = message; pkg.info.error = message; pkg.info.restartRequired = true;
	}
	async function discover(state: State, resumeCommunity = true): Promise<void> {
		const installationErrors = { ...deps.installationErrors, ...bootstrapErrors };
		const failed = (id: string) => Object.hasOwn(installationErrors, id);
		const communityIds = fs.readdirSync(/* turbopackIgnore: true */ directory).filter(id => {
			if (id.startsWith(COMMUNITY_STAGE_PREFIX)) return false;
			const stat = fs.lstatSync(path.join(/* turbopackIgnore: true */ directory, id));
			return stat.isDirectory() || stat.isSymbolicLink();
		});
		conflicts = communityIds.filter(id => coreIds.has(id)).sort().map(id => ({ id, error: serverTranslate(serverLocale(), "pluginHostErrors.conflictSkipped", { id }) }));
		const ids = new Set([...communityIds.filter(id => !coreIds.has(id) && !retainedCatalogRoot(id, state)), ...coreIds, ...Object.keys(installationErrors).filter(id => !id.startsWith(COMMUNITY_STAGE_PREFIX))]);
		for (const id of [...ids].sort()) {
			const origin = coreIds.has(id) ? "core" : "community";
			const root = path.join(/* turbopackIgnore: true */ origin === "core" ? core!.directory : directory, id);
			let candidate: Package;
			try {
				if (failed(id)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.startupFailed", { detail: installationErrors[id] }));
				if (origin === "core") pluginRoot(core!.directory);
				candidate = snapshot(root, id, deps.appVersion, origin);
			} catch (e) {
				candidate = { rootDirectory: root, directory: origin === "core" ? root : path.join(/* turbopackIgnore: true */ root, "dist"), files: new Map(), info: { id, origin, enabled: false, status: "error", error: errorText(e), revision: "" }, blocked: true };
			}
			const current = packages.get(id);
			// An unbuilt/invalid package has never admitted executable code. Its
			// first valid build is ordinary discovery, not a code reload.
			if (current && !(current.blocked && !current.info.manifest)) {
				if (failed(id)) {
					current.blocked = true; current.info.status = "error";
					current.info.error = candidate.info.error;
					if (current.info.origin === "community") void stopCommunity(current);
					else await deactivate(current);
				} else if (candidate.info.revision !== current.info.revision || candidate.info.error !== undefined) {
					current.restart = candidate.info.error ? serverTranslate(serverLocale(), "pluginHostErrors.packageChangedDetail", { detail: candidate.info.error }) : serverTranslate(serverLocale(), "pluginHostErrors.packageChanged");
					current.info.error = [current.restart, current.contributionWarning].filter(Boolean).join("; ");
				}
				continue;
			}
			const install = state.catalog[id];
			if (origin === "community" && candidate.info.revision && install?.revision === candidate.info.revision) candidate.info.repository = install.repository;
			candidate.info.enabled = state.enabled[id] === true && (origin === "core" || communityEnabled);
			if (origin === "community" && retiredCatalogIds.has(id)) {
				requireCatalogRestart(candidate, serverTranslate(serverLocale(), "pluginHostErrors.restartRequiredReinstalled"));
				candidate.info.enabled = false;
			}
			packages.set(id, candidate);
			if (candidate.info.enabled && !candidate.blocked && (origin === "core" || resumeCommunity)) await activate(candidate);
		}
		for (const [id, pkg] of packages) if (!ids.has(id)) {
			pkg.restart = serverTranslate(serverLocale(), "pluginHostErrors.packageRemoved");
			pkg.info.error = [pkg.restart, pkg.contributionWarning].filter(Boolean).join("; ");
		}
	}
	async function resumeCommunity(state: State, only?: ReadonlyMap<string, string>) {
		const gate = communityGeneration.signal;
		for (const pkg of packages.values()) {
			if (gate.aborted || !communityEnabled || disposed) break;
			if (pkg.info.origin !== "community" || (only && !only.has(pkg.info.id)) || bootUpdateHolds.has(pkg.info.id) || state.enabled[pkg.info.id] !== true || pkg.activation || pkg.blocked || pkg.restart) continue;
			pkg.info.enabled = true;
			if (!pkg.retiring) await activate(pkg);
			if (!gate.aborted) change();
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
		const recovery = recoverCatalogPublications(directory, state.catalog, coreIds, {
			allowCompletion: state.communityEnabled,
			proveSettingsCandidate(id, live) {
				const install = state.catalog[id], pending = updates.read(id, true);
				return !!install && !!pending?.zip && pending.metadata.repository === install.repository &&
					pending.metadata.installedRevision === install.revision && pending.metadata.installedTree === install.tree &&
					pendingMatchesTree(id, pending.metadata, pending.zip, live);
			},
			commit(id, live, tree) {
				const installed = state.catalog[id]!;
				const candidate = snapshot(path.dirname(live), id, deps.appVersion, "community");
				if (catalogTreeDigest(live) !== tree) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.liveCandidateChangedBeforeCommit"));
				const install = { repository: installed.repository, revision: candidate.info.revision, tree };
				writeState(stateFile, { ...state, catalog: { ...state.catalog, [id]: install } });
				state.catalog[id] = install;
			},
		});
		catalogRecoveries = recovery.publications;
		catalogRecoveryErrors = recovery.errors;
		bootstrapErrors = { ...deps.recoverTaskRecords?.(), ...catalogRecoveryErrors };
		communityEnabled = state.communityEnabled;
		await discover(state, false);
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
			communityModeError = serverTranslate(serverLocale(), "pluginHostErrors.communityModeSaveFailed", { detail: errorText(error) });
			change();
			return Promise.reject(new PluginHostError(500, communityModeError));
		}
		change();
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
		if (!communityEnabled || !readState(stateFile).communityEnabled) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.communityOff"));
		return communityGeneration.signal;
	}
	function catalogRecoveryIssue(id: string): string | undefined {
		return catalogRecoveryErrors[id] ?? (catalogRecoveries.has(id) ? updateFailures.get(id) ?? serverTranslate(serverLocale(), "pluginHostErrors.interruptedRecoveryNeeded") : undefined);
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
		} catch { view.failure ??= serverTranslate(serverLocale(), "pluginHostErrors.previousResultUnreadable"); }
		try {
			const metadata = updates.read(id)?.metadata;
			if (metadata && matchesInstalled(metadata, install, version)) {
				const waiting = waitingUpdates.get(id);
				view.pending = { version: metadata.version, sha256: metadata.sha256, waiting: waiting && updates.identity(id) === waiting.identity ? waiting.reason : undefined };
			}
		} catch { view.failure ??= serverTranslate(serverLocale(), "pluginHostErrors.pendingUnreadable"); }
		return view;
	}
	function rejectPendingUpdate(id: string, identity: string, reason: string) {
		try { if (!updates.discard(id, identity)) return; }
		catch { reason += serverTranslate(serverLocale(), "pluginHostErrors.pendingFileNotRemovedFragment"); }
		updateFailures.set(id, serverTranslate(serverLocale(), "pluginHostErrors.finishUpdateFailed", { reason }));
	}
	function rejectTerminalPendingUpdate(binding: StagedCommunityUpdate, pkg: Package, identity: string, reason: string) {
		const { id } = binding;
		try {
			if (updates.identity(id) !== identity) return;
			const install = attestedUpdate(pkg, readState(stateFile));
			if (install && bindsInstalled(binding, install)) recordTerminalFailure(binding);
			else reason = serverTranslate(serverLocale(), "pluginHostErrors.installedCatalogBuildChanged");
		} catch { reason += serverTranslate(serverLocale(), "pluginHostErrors.previousResultNotSavedFragment"); }
		rejectPendingUpdate(id, identity, reason);
	}

	/** Compare recovered files to the exact persisted ZIP, never a new listing
	 * or merely the manifest version. This is local evidence, not apply admission. */
	function pendingMatchesTree(id: string, metadata: StagedCommunityUpdate, zip: Buffer, target: string): boolean {
		const { files } = verifyCommunityPluginPackage(zip, { expectedId: id, expectedVersion: metadata.version, expectedSha256: metadata.sha256 });
		return !!catalogTreeDigest(target, files);
	}

	function settleCatalogRecoveries(state: State) {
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
						if (!verified) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.pendingZipMismatch"));
						if (updates.identity(id) !== identity) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.pendingFileChangedDuringRecovery"));
						if (rolledBack) recordTerminalFailure(metadata);
						if (!updates.discard(id, identity)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.pendingFileChangedDuringRecovery"));
						if (rolledBack) {
							remainingIdentity = undefined;
							updateFailures.set(id, serverTranslate(serverLocale(), "pluginHostErrors.updateInterruptedRestored"));
						}
					}
				}
				if (recovery.outcome === "rolled-back" && updates.identity(id) !== remainingIdentity) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.pendingFileChangedDuringRecovery"));
				retireCatalogRecovery(recovery, install.tree, verified);
				if (recovery.outcome === "committed") clearStaleReceipt(id, install);
				catalogRecoveries.delete(id);
			} catch (error) {
				// If proof or cleanup failed, don't attempt a publication with
				// unresolved evidence. Leave the storage intact for inspection.
				updateFailures.set(id, serverTranslate(serverLocale(), "pluginHostErrors.settleFailed", { detail: errorText(error) }));
			}
		}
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
				rejectPendingUpdate(id, identity, serverTranslate(serverLocale(), "pluginHostErrors.installedCatalogBuildChanged"));
			} catch (error) { rejectPendingUpdate(id, identity, errorText(error)); }
		}
		return eligible;
	}

	function applyPendingUpdate(id: string, identity: string, catalog: CommunityFeed) {
		let settled = false, cleanupError: string | undefined;
		let pkg: Package | undefined, binding: StagedCommunityUpdate | undefined;
		const settle = (committed: boolean) => {
			settled = true;
			try {
				if (updates.identity(id) !== identity) return false;
				const restored = !committed && binding && pkg && attestedUpdate(pkg, readState(stateFile));
				if (restored && binding && bindsInstalled(binding, restored)) recordTerminalFailure(binding);
			} catch { cleanupError = serverTranslate(serverLocale(), "pluginHostErrors.previousResultUnsaved"); return false; }
			try { return updates.discard(id, identity); }
			catch { cleanupError = serverTranslate(serverLocale(), "pluginHostErrors.pendingFileNotRemoved"); return false; }
		};
		try {
			if (updates.identity(id) !== identity) return;
			const pending = updates.read(id, true);
			if (!pending?.zip) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.pendingMissingOrIncomplete"));
			const { metadata, zip } = pending;
			const state = readState(stateFile);
			if (!state.communityEnabled) return;
			pkg = packages.get(id);
			const install = pkg && attestedUpdate(pkg, state);
			if (!pkg || !install || !matchesInstalled(metadata, install, pkg.info.manifest!.version) || pkg.everActivated) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.installedCatalogBuildChanged"));
			binding = metadata;
			const listing = catalog.plugins.find(listing => listing.id === id && listing.repository === metadata.repository);
			const release = listing?.releases.find(release => release.version === metadata.version && release.sha256 === metadata.sha256 && compatibleUpdate(release));
			if (!release) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.catalogNoLongerOffersRelease"));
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
			} else updateFailures.set(id, serverTranslate(serverLocale(), "pluginHostErrors.finishUpdateFailed", { reason }) + (cleanupError ? ` ${cleanupError}` : ""));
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
						updateFailures.set(id, serverTranslate(serverLocale(), "pluginHostErrors.cannotStageAutomatic", { detail: errorText(error) }));
					});
					continue;
				}
				await enqueue(async () => {
					const admit = () => {
						if (updatesInFlight.get(id) !== signal || !stillEligible()) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.automaticUpdateCancelled"));
					};
					admit();
					saveStagedUpdate(binding, zip, admit);
					clearStaleReceipt(id, install, release.version);
				});
			} catch (error) {
				// Network errors, cancellations and staging I/O are not terminal
				// release outcomes. Never replace an existing receipt for them.
				if (!signal.aborted && packages.get(id) === pkg && updatesInFlight.get(id) === signal) updateFailures.set(id, serverTranslate(serverLocale(), "pluginHostErrors.downloadOrStageFailed", { detail: errorText(error) }));
			} finally {
				if (automaticDownloads.get(id) === signal) automaticDownloads.delete(id);
				if (updatesInFlight.get(id) === signal) { updatesInFlight.delete(id); change(); }
			}
		}
	}

	async function startCommunity(gate: AbortSignal) {
		const state = readState(stateFile);
		settleCatalogRecoveries(state);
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
			for (const [id, identity] of pending) {
				if (catalog) applyPendingUpdate(id, identity, catalog);
				else waitingUpdates.set(id, { identity, reason: serverTranslate(serverLocale(), "pluginHostErrors.catalogUnavailableAtStartup") });
			}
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
		return catalogTreeDigest(path.join(/* turbopackIgnore: true */ root, "dist")) === previous.tree ? "Update" : null;
	}
	function catalogUninstallable(id: string, repository: string, state = readState(stateFile)): boolean {
		if (!communityEnabled || !state.communityEnabled || coreIds.has(id) || !PLUGIN_ID_PATTERN.test(id) || Object.hasOwn(deps.installationErrors ?? {}, id) || Object.hasOwn(bootstrapErrors, id) || catalogRecoveries.has(id)) return false;
		const pkg = packages.get(id), previous = state.catalog[id];
		if (!pkg?.info.manifest || pkg.blocked || previous?.repository !== repository || previous.revision !== pkg.info.revision) return false;
		const root = path.join(directory, id);
		try { pluginRoot(directory); pluginRoot(root); }
		catch { return false; }
		return catalogTreeDigest(path.join(/* turbopackIgnore: true */ root, "dist")) === previous.tree;
	}

	function canUninstall(pkg: Package, state: State): boolean {
		return !pkg.info.enabled && !pkg.activation && !pkg.retiring && state.enabled[pkg.info.id] !== true && pkg.info.status === "disabled";
	}
	/** One synchronous per-turn snapshot. Failed packages contribute nothing, not even instructions. */
	function selectedQuestions(activation: Activation, kind: PreparedPluginSessionKind): readonly QuestionDefinition[] {
		if (kind.shape !== "teaching" || !kind.quizTypes) return [];
		return kind.quizTypes.flatMap(id => {
			const definition = activation.questions.get(id);
			return definition?.availability === "selected" ? [definition] : [];
		});
	}

	function selectedPracticePairs(activation: Activation, kind: PreparedPluginSessionKind) {
		if (kind.shape !== "practice" || !kind.practiceLifecycle) return [];
		return kind.practiceLifecycle.problems.flatMap(pair => {
			const definition = activation.problems.get(pair.problemTypeId), conclude = activation.conclusions.get(pair.concludeTypeId);
			return definition?.availability === "selected" && conclude ? [{ definition, conclude }] : [];
		});
	}

	function agentContributions(context: PluginToolContext, reservedToolNames: readonly string[], selectedKind?: PreparedPluginSessionKind, pending?: PluginSelectedProblemSnapshot): PluginAgentContributions {
		assertOpen();
		if (!initialized) throw new PluginHostError(503, serverTranslate(serverLocale(), "pluginHostErrors.hostNotInitialized"));
		if (!context || typeof context.chatId !== "string" || !context.chatId.trim() || !agentKinds.includes(context.agent) || !isSessionKindId(context.sessionKindId)) throw new PluginHostError(400, serverTranslate(serverLocale(), "pluginHostErrors.invalidToolContext"));
		const turn: PluginToolContext = Object.freeze({ chatId: context.chatId, agent: context.agent, sessionKindId: context.sessionKindId });
		const names = new Set(reservedToolNames);
		const result: PluginAgentContributions = { instructions: [], tools: [] };
		// Capture ALL registration lists before any factory can change registrations.
		const contributions = [...packages.keys()].sort().flatMap(id => {
			const pkg = packages.get(id)!, activation = pkg.activation;
			if (!pkg.info.enabled || !activation?.ready || !live(pkg, activation)) return [];
			const owner = selectedKind?.id === turn.sessionKindId && activation.sessionKinds.get(selectedKind.localId) === selectedKind;
			const selectedQuizzes = selectedKind?.shape === "teaching" && selectedKind.quizTypes !== undefined;
			const questions = selectedQuizzes
				? owner ? selectedQuestions(activation, selectedKind) : []
				: [...activation.questions.values()].filter(q => q.availability === undefined && inSessionKind(q.sessionKinds, turn.sessionKindId));
			const selectedPractice = selectedKind?.shape === "practice" && selectedKind.practiceLifecycle !== undefined;
			const pairs: { definition: HostProblemRegistration; conclude?: PluginConcludeTypeDefinition }[] = selectedPractice
				? owner && !pending ? selectedPracticePairs(activation, selectedKind) : []
				: [...activation.problems.values()].filter(definition => definition.availability === undefined).map(definition => ({ definition }));
			const stillSelected = pending && selectedKind?.shape === "practice" && selectedKind.practiceLifecycle?.problems.some(pair =>
				pair.problemTypeId === pending.typeId && pair.concludeTypeId === pending.conclude.typeId);
			const pendingConclude = stillSelected && owner && pending.pluginId === id ? activation.conclusions.get(pending.conclude.typeId) : undefined;
			const savedConclusion = pendingConclude && pending && pendingConclude.tool.toolName === pending.conclude.toolName &&
				pendingConclude.contractVersion === pending.conclude.contractVersion && isDeepStrictEqual(pendingConclude.conclusionSchema, pending.conclude.conclusionSchema) ? pendingConclude : undefined;
			return [{ pkg, activation, instructions: [...activation.instructions], factories: [...activation.tools], questions, pairs, savedConclusion }];
		});
		for (const { pkg, activation, instructions, factories, questions, pairs, savedConclusion } of contributions) {
			try {
				const texts = instructions.filter(item => item.agents.has(turn.agent) && inSessionKind(item.sessionKinds, turn.sessionKindId)).map(item => item.text);
				const tools: AgentTool<any>[] = [];
				const packageNames = new Set<string>();
				for (const factory of factories.filter(item => item.agents.has(turn.agent) && inSessionKind(item.sessionKinds, turn.sessionKindId))) {
					if (!live(pkg, activation)) break;
					const created: unknown = factory.create(turn);
					if (!Array.isArray(created)) {
						// A contract-violating async factory must not leak an unhandled rejection.
						if (created && typeof (created as { then?: unknown }).then === "function") void Promise.resolve(created).catch(() => {});
						throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.factoryMustReturnToolArray"));
					}
					for (const tool of created as AgentTool<any>[]) {
						if (!tool || typeof tool.name !== "string" || !nativeToolName.test(tool.name)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.invalidNativeToolName"));
						if (names.has(tool.name) || packageNames.has(tool.name)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.toolNameCollision", { name: tool.name }));
						if (typeof tool.execute !== "function" || typeof tool.label !== "string" || typeof tool.description !== "string" ||
							(tool.prepareArguments !== undefined && typeof tool.prepareArguments !== "function") ||
							(tool.executionMode !== undefined && tool.executionMode !== "parallel" && tool.executionMode !== "sequential") ||
							(tool.replay !== undefined && tool.replay !== "safe" && tool.replay !== "never")) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.invalidNativeToolDefinition", { name: tool.name }));
						try {
							validatePluginSchema(tool.parameters);
							if (tool.outputSchema !== undefined) validatePluginSchema(tool.outputSchema);
						} catch (error) { throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.invalidNativeToolSchema", { name: tool.name, detail: errorText(error) })); }
						packageNames.add(tool.name);
						const execute = tool.execute, prepare = tool.prepareArguments;
						const requireActive = () => { if (!live(pkg, activation)) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.pluginDisabledOrUnavailableWithId", { id: pkg.info.id })); };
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
					if (names.has(tool.toolName) || packageNames.has(tool.toolName)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.toolNameCollision", { name: tool.toolName }));
					validatePluginSchema(createPluginQuestionParameters(definition, variant));
					packageNames.add(tool.toolName);
					const isSelected = definition.availability === "selected";
					questionTypes.push(Object.freeze({
						pluginId: pkg.info.id, definition, variant,
						signal: isSelected ? AbortSignal.any([sessionKindSignals.get(selectedKind!)!.signal, questionControllers.get(definition)!.signal]) : activation.controller.signal,
						requireActive() {
							if (!live(pkg, activation) || (isSelected && (activation.questions.get(definition.id) !== definition || activation.sessionKinds.get(selectedKind!.localId) !== selectedKind))) {
								throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.pluginDisabledOrUnavailableWithId", { id: pkg.info.id }));
							}
						},
					}));
				}
				const problemTypes: NativePluginProblemContribution[] = [];
				const concludeTypes = new Map<PluginConcludeTypeDefinition, NativePluginConcludeContribution>();
				const addConclusion = (definition: PluginConcludeTypeDefinition): NativePluginConcludeContribution => {
					const existing = concludeTypes.get(definition);
					if (existing) return existing;
					const name = definition.tool.toolName;
					if (names.has(name) || packageNames.has(name)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.toolNameCollision", { name }));
					validatePluginSchema(createPluginConcludeParameters(definition));
					packageNames.add(name);
					const contribution = Object.freeze({ pluginId: pkg.info.id, definition,
						signal: AbortSignal.any([sessionKindSignals.get(selectedKind!)!.signal, concludeControllers.get(definition)!.signal]),
						requireActive() {
							if (!live(pkg, activation) || activation.conclusions.get(definition.id) !== definition || activation.sessionKinds.get(selectedKind!.localId) !== selectedKind) {
								throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.pluginDisabledOrUnavailableWithId", { id: pkg.info.id }));
							}
						} });
					concludeTypes.set(definition, contribution);
					return contribution;
				};
				if (turn.agent === "practice") {
					if (savedConclusion) addConclusion(savedConclusion);
					for (const { definition, conclude } of pairs) {
						const name = definition.tool.toolName;
						if (names.has(name) || packageNames.has(name)) throw new Error(serverTranslate(serverLocale(), "pluginHostErrors.toolNameCollision", { name }));
						validatePluginSchema(createPluginProblemParameters(definition));
						packageNames.add(name);
						const close = conclude && addConclusion(conclude);
						problemTypes.push(Object.freeze({ pluginId: pkg.info.id, definition, ...(close ? { conclude: close } : {}),
							signal: AbortSignal.any([activation.controller.signal, problemControllers.get(definition)!.signal, ...(close ? [close.signal] : [])]),
							requireActive() {
								if (!live(pkg, activation) || activation.problems.get(definition.id) !== definition) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.pluginDisabledOrUnavailableWithId", { id: pkg.info.id }));
								close?.requireActive();
							} }));
					}
				}
				if (!live(pkg, activation)) continue;
				for (const name of packageNames) names.add(name);
				result.instructions.push(...texts);
				result.tools.push(...tools);
				if (questionTypes.length) (result.questionTypes ??= []).push(...questionTypes);
				if (problemTypes.length) (result.problemTypes ??= []).push(...problemTypes);
				if (concludeTypes.size) (result.concludeTypes ??= []).push(...concludeTypes.values());
				if (pkg.contributionWarning !== undefined) {
					delete pkg.contributionWarning;
					if (pkg.restart) pkg.info.error = pkg.restart;
					else delete pkg.info.error;
					change(); // The current loadout recovered; independent package diagnostics remain.
				}
			} catch (e) {
				if (!live(pkg, activation)) continue;
				const warning = serverTranslate(serverLocale(), "pluginHostErrors.agentContributionsWarning", { agent: turn.agent, detail: errorText(e) });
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
		/** Creation checks registration and static name collisions without invoking arbitrary tool factories. */
		sessionKindHasRunnableTools(kind: PreparedPluginSessionKind, reservedToolNames: readonly string[]): boolean {
			if (kind.shape === "free" || (kind.shape === "teaching" ? !kind.quizTypes : !kind.practiceLifecycle)) return true;
			const pkg = packages.get(kind.pluginId), activation = pkg?.activation;
			if (!pkg || !pkg.info.enabled || !activation?.ready || !live(pkg, activation) || activation.sessionKinds.get(kind.localId) !== kind) return false;
			const runnable = (names: readonly string[]) => names.length > 0 && names.every(name => !reservedToolNames.includes(name)) && new Set(names).size === names.length;
			if (kind.shape === "practice") {
				const pairs = selectedPracticePairs(activation, kind);
				return runnable([...pairs.map(pair => pair.definition.tool.toolName), ...[...new Set(pairs.map(pair => pair.conclude))].map(definition => definition.tool.toolName)]);
			}
			const selected = selectedQuestions(activation, kind);
			return (["probe", "teach"] as const).some(variant => runnable(selected.flatMap(definition => definition[variant]?.toolName ?? [])));
		},
		resolveQuestionType(pluginId: string, typeId: string, contractVersion: number): PluginQuestionResolution {
			assertOpen();
			if (!initialized) throw new PluginHostError(503, serverTranslate(serverLocale(), "pluginHostErrors.hostNotInitialized"));
			const pkg = packages.get(pluginId), activation = pkg?.activation;
			if (!pkg || !pkg.info.enabled || !activation?.ready || !live(pkg, activation)) return { status: "unavailable" };
			const definition = activation.questions.get(typeId);
			if (!definition) return { status: "unavailable" };
			if (definition.incompatibleContractVersions?.includes(contractVersion)) return { status: "incompatible", ...(definition.availability ? { availability: definition.availability } : {}) };
			if (definition.contractVersion !== contractVersion) return { status: "unavailable" };
			return { status: "available", definition, signal: AbortSignal.any([activation.controller.signal, questionControllers.get(definition)!.signal]),
				requireActive() {
					if (!live(pkg, activation) || activation.questions.get(typeId) !== definition) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.pluginDisabledOrUnavailableWithId", { id: pkg.info.id }));
				} };
		},
		resolveProblemType(pluginId: string, typeId: string, contractVersion: number): PluginProblemResolution {
			assertOpen();
			if (!initialized) throw new PluginHostError(503, serverTranslate(serverLocale(), "pluginHostErrors.hostNotInitialized"));
			const pkg = packages.get(pluginId), activation = pkg?.activation;
			if (!pkg || !pkg.info.enabled || !activation?.ready || !live(pkg, activation)) return { status: "unavailable" };
			const definition = activation.problems.get(typeId);
			if (!definition) return { status: "unavailable" };
			if (definition.incompatibleContractVersions?.includes(contractVersion)) return { status: "incompatible" };
			if (definition.contractVersion !== contractVersion) return { status: "unavailable" };
			return { status: "available", definition, signal: AbortSignal.any([activation.controller.signal, problemControllers.get(definition)!.signal]),
				requireActive() {
					if (!live(pkg, activation) || activation.problems.get(typeId) !== definition) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.pluginDisabledOrUnavailableWithId", { id: pkg.info.id }));
				} };
		},
		/** Exact live lookup of a plugin session kind by full id. */
		resolveSessionKind(id: string): PluginSessionKindResolution {
			assertOpen();
			if (!initialized) throw new PluginHostError(503, serverTranslate(serverLocale(), "pluginHostErrors.hostNotInitialized"));
			const [pluginId = "", localId = ""] = typeof id === "string" ? id.split(":") : [];
			const pkg = packages.get(pluginId), activation = pkg?.activation;
			const pluginName = pkg?.info.manifest?.name ?? pluginId;
			if (!pkg || !pkg.info.enabled || !activation?.ready || !live(pkg, activation)) return { status: "unavailable", pluginId, pluginName };
			const definition = activation.sessionKinds.get(localId);
			if (!definition || definition.id !== id) return { status: "unavailable", pluginId, pluginName };
			return { status: "available", pluginId, pluginName, definition, signal: sessionKindSignals.get(definition)!.signal,
				requireActive() {
					if (!live(pkg, activation) || activation.sessionKinds.get(localId) !== definition) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.pluginDisabledOrUnavailableWithId", { id: pluginId }));
				} };
		},
		/** Exact live lookup of a plugin record kind by full id. */
		resolveRecordKind(id: string): PluginRecordKindResolution {
			assertOpen();
			if (!initialized) throw new PluginHostError(503, serverTranslate(serverLocale(), "pluginHostErrors.hostNotInitialized"));
			const [pluginId = "", localId = ""] = typeof id === "string" ? id.split(":") : [];
			const pkg = packages.get(pluginId), activation = pkg?.activation;
			if (!pkg || !pkg.info.enabled || !activation?.ready || !live(pkg, activation) || !activation.dataDirectory) return { status: "unavailable", pluginId };
			const definition = activation.recordKinds.get(localId);
			if (!definition || definition.id !== id) return { status: "unavailable", pluginId };
			let ledger: ReturnType<typeof createPluginRecordCoverage> | undefined;
			return { status: "available", pluginId, definition,
				get coverage() {
					return ledger ??= createPluginRecordCoverage({
						resolveRoot: () => safePluginDataDirectory(directory, pluginId, coreData),
						localRecordId: localId, authFile: deps.authFile ?? AUTH_FILE,
					});
				},
				signal: activation.controller.signal, registrationSignal: recordKindControllers.get(definition)!.signal, storageOwner: activation,
				requireActive() {
					if (!live(pkg, activation) || activation.recordKinds.get(localId) !== definition) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.pluginDisabledOrUnavailableWithId", { id: pluginId }));
				} };
		},
		conflicts(): { id: string; error: string }[] { assertOpen(); return conflicts.map(value => ({ ...value })); },
		list(): PluginInfo[] {
			assertOpen();
			const liveActivation = (pkg: Package) => {
				const activation = pkg.activation;
				return pkg.info.enabled && activation?.ready && live(pkg, activation) ? activation : undefined;
			};
			const sessionSummaries = (pkg: Package): PluginSessionKindSummary[] | undefined => {
				const activation = liveActivation(pkg);
				if (!activation?.sessionKinds.size) return undefined;
				return [...activation.sessionKinds.values()].map(kind => ({ id: kind.id, label: kind.label, ...(kind.record !== undefined ? { record: kind.record } : {}), shape: kind.shape, ...(kind.icon ? { icon: kind.icon } : {}) }));
			};
			const recordSummaries = (pkg: Package): PluginRecordKindSummary[] | undefined => {
				const activation = liveActivation(pkg);
				if (!activation?.recordKinds.size) return undefined;
				return [...activation.recordKinds.values()].map(kind => ({ id: kind.id, label: kind.label, chunkTokens: kind.chunkTokens, purge: kind.purge !== undefined }));
			};
			return [...packages.values()].map(pkg => {
				const { info } = pkg, sessionKinds = sessionSummaries(pkg), recordKinds = recordSummaries(pkg);
				return { ...info, ...(info.manifest ? { manifest: { ...info.manifest } } : {}), ...(sessionKinds ? { sessionKinds } : {}), ...(recordKinds ? { recordKinds } : {}) };
			}).sort((a, b) => a.id.localeCompare(b.id));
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
				if (!install || catalogRecoveryIssue(id)) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.onlyUnchangedAutomatic"));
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
				if (signal.aborted) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.updateCancelled"));
				const recoveryFailure = catalogRecoveryIssue(id);
				if (recoveryFailure) throw new PluginHostError(409, recoveryFailure);
				const pkg = get(id), install = attestedUpdate(pkg, readState(stateFile));
				if (!install) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.onlyUnchangedHere"));
				if (updatesInFlight.has(id)) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.alreadyDownloading"));
				updates.discardFailure(id); // Explicit retry resets suppression, independent of opt-in.
				failedReceiptWrites.delete(id);
				updatesInFlight.set(id, signal);
				updateFailures.delete(id);
				change();
				return { pkg, install, version: pkg.info.manifest!.version, signal };
			});
			const { pkg, install, version, signal } = admitted;
			const requireInstalled = () => {
				if (signal.aborted || !communityEnabled || disposed) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.updateCancelled"));
				const state = readState(stateFile), current = packages.get(id);
				const live = state.communityEnabled && current === pkg && attestedUpdate(pkg, state);
				if (!live || live.repository !== install.repository || live.revision !== install.revision || live.tree !== install.tree) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.installedPluginChangedWhileChecking"));
			};
			try {
				const { listing, release, zip } = await load({ repository: install.repository, version }, signal);
				if (signal.aborted) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.updateCancelled"));
				if (listing.id !== id || listing.repository !== install.repository || release.sha256 !== sha256 || !compatibleUpdate(release) || compareCommunityVersions(release.version, version) <= 0) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.exactUpdateNoLongerAvailable"));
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
					throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.cannotStageThis", { detail: errorText(error) }));
				}
				await enqueue(async () => {
					requireInstalled();
					saveStagedUpdate(stageBinding(id, install, release), zip, requireInstalled);
				});
			} catch (error) {
				if (signal.aborted || disposed) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.updateCancelled"));
				const failure = isPluginHostError(error) ? error.message : serverTranslate(serverLocale(), "pluginHostErrors.pendingSaveFailedNoBuildChanged");
				if (packages.get(id) === pkg) updateFailures.set(id, failure);
				throw isPluginHostError(error) ? error : new PluginHostError(500, failure);
			} finally {
				if (updatesInFlight.get(id) === signal) { updatesInFlight.delete(id); change(); }
			}
		},
		catalogUninstallableIds(): string[] {
			try {
				const state = readState(stateFile);
				return [...packages.values()].filter(pkg => pkg.info.repository && canUninstall(pkg, state) && catalogUninstallable(pkg.info.id, pkg.info.repository, state)).map(pkg => pkg.info.id);
			} catch { return []; } // State failure must never hide the live Off fence.
		},
		installFromCatalog(listing: CommunityListing, release: CommunityRelease, action: "Install" | "Update", files: ReadonlyMap<string, Buffer>, signal: AbortSignal): Promise<boolean> {
			return enqueue(async () => {
				assertOpen(); await initializeInternal();
				if (signal.aborted || catalogAction(listing, release) !== action) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.availabilityChanged"));
				const id = listing.id, root = path.join(directory, id), update = action === "Update";
				const previous = readStateSource(stateFile), state = parseState(previous);
				if (previous === undefined || !state.communityEnabled) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.communityOff"));
				// Capture the retained directory itself, not just its pathname, at
				// queued admission. No-live publication rechecks it after attesting.
				const retained = update ? undefined : fs.lstatSync(root, { bigint: true, throwIfNoEntry: false });
				if (retained && (!retained.isDirectory() || state.catalog[id]?.repository !== listing.repository || exists(path.join(/* turbopackIgnore: true */ root, "dist")))) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.availabilityChanged"));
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
						candidate!.directory = path.join(/* turbopackIgnore: true */ root, "dist");
					}
				} catch (error) {
					const pkg = packages.get(listing.id);
					if (error instanceof CatalogRollbackError && pkg) {
						pkg.blocked = true; pkg.info.status = "error"; pkg.info.error = error.message;
						change();
					}
					throw new PluginHostError(500, serverTranslate(serverLocale(), "pluginHostErrors.publishFailed", { detail: errorText(error) }));
				}
				candidate!.info.repository = listing.repository;
				if (update || retiredCatalogIds.has(listing.id)) requireCatalogRestart(candidate!, (update ? serverTranslate(serverLocale(), "pluginHostErrors.restartRequiredUpdated") : serverTranslate(serverLocale(), "pluginHostErrors.restartRequiredReinstalled")));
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
				if (signal.aborted || !pkg || pkg.info.revision !== revision || !catalogUninstallable(id, repository, state)) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.cannotUninstallState"));
				if (!canUninstall(pkg, state)) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.disableBeforeUninstall"));
				// Keep the disabled choice, provenance and data. Reset update
				// preferences and artifacts when the build removal commits.
				try {
					removeCatalogFiles(directory, id, state.catalog[id]!.tree, () => {
						if (catalogUpdateId(id)) { updates.discard(id); updates.discardFailure(id); }
						if (Object.hasOwn(state.automaticUpdates, id)) { delete state.automaticUpdates[id]; writeState(stateFile, state); }
					});
				} catch (error) { throw new PluginHostError(500, serverTranslate(serverLocale(), "pluginHostErrors.uninstallFailed", { detail: errorText(error) })); }
				cancelOptIn(id);
				failedReceiptWrites.delete(id);
				if (pkg.everActivated || pkg.restart) retiredCatalogIds.add(id);
				packages.delete(id);
				updateFailures.delete(id);
				waitingUpdates.delete(id);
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
				settleCatalogRecoveries(state);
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
				if (!PLUGIN_ID_PATTERN.test(id) || typeof enabled !== "boolean") throw new PluginHostError(400, serverTranslate(serverLocale(), "pluginHostErrors.invalidEnableRequest"));
				const pkg = get(id), recoveryFailure = catalogRecoveryErrors[id];
				if (enabled && recoveryFailure) throw new PluginHostError(409, recoveryFailure);
				if (enabled && pkg.info.origin === "community" && (!communityEnabled || pkg.retiring)) throw new PluginHostError(409, pkg.retiring ? serverTranslate(serverLocale(), "pluginHostErrors.stillStoppingWithPlugin") : serverTranslate(serverLocale(), "pluginHostErrors.communityOff"));
				if (enabled && pkg.info.restartRequired) throw new PluginHostError(409, pkg.restart ?? serverTranslate(serverLocale(), "pluginHostErrors.restartRequiredBuild"));
				const state = readState(stateFile); // Recheck before overwriting externally changed state.
				state.enabled[id] = enabled; writeState(stateFile, state);
				if (enabled && pkg.activation?.ready) return;
				pkg.info.enabled = enabled;
				if (!enabled) {
					if (pkg.info.origin === "community") retirement = stopCommunity(pkg);
					else {
						delete pkg.contributionWarning;
						const failures = await deactivate(pkg);
						pkg.info.status = failures.length || pkg.blocked ? "error" : "disabled";
						pkg.info.error = failures.length ? serverTranslate(serverLocale(), "pluginHostErrors.cleanupPrefix", { value: failures.join("; ") }) : pkg.restart ?? (pkg.blocked ? pkg.info.error : undefined);
					}
				} else {
					// Discover edits BEFORE first native evaluation or reactivation.
					await discover(state);
					await activate(pkg);
				}
				change();
			}).then(() => {
				if (retirement && options?.background) { background(retirement); return; }
				return retirement;
			});
		},
		refresh: () => enqueue(async () => { assertOpen(); await initializeInternal(); await discover(readState(stateFile)); change(); }),
		async call(id: string, operation: string, input?: unknown): Promise<unknown> {
			assertOpen();
			const pkg = get(id), activation = pkg.activation;
			if (!pkg.info.enabled || !activation?.ready || !live(pkg, activation)) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.pluginDisabledOrUnavailable"));
			if (!operationId.test(operation)) throw new PluginHostError(400, serverTranslate(serverLocale(), "pluginHostErrors.invalidOperationId"));
			const handler = activation.handlers.get(operation);
			if (!handler) throw new PluginHostError(404, serverTranslate(serverLocale(), "pluginHostErrors.unknownOperation", { operation }));
			return handler(input);
		},
		async convertDocument(id: string, request: Request): ReturnType<PluginFrontendContext["documents"]["toMarkdown"]> {
			assertOpen();
			const pkg = get(id), activation = pkg.activation;
			if (!pkg.info.enabled || !activation?.ready || !live(pkg, activation)) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.pluginDisabledOrUnavailable"));
			const requireCurrent = () => {
				assertOpen();
				if (!pkg.info.enabled || !activation.ready || !live(pkg, activation)) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.pluginDisabledOrUnavailable"));
				if (request.signal.aborted) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.documentConversionCancelled"));
			};
			requireCurrent();
			if (!deps.convertDocument) throw new PluginHostError(503, serverTranslate(serverLocale(), "pluginHostErrors.documentConversionUnavailable"));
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
			if (!pkg.info.enabled || pkg.info.status !== "active" || !manifest || pkg.blocked || !pkg.activation?.ready || !live(pkg, pkg.activation)) throw new PluginHostError(409, serverTranslate(serverLocale(), "pluginHostErrors.assetsDisabledOrUnavailable"));
			if (!segments.length || !segments.every(safeSegment)) throw new PluginHostError(400, serverTranslate(serverLocale(), "pluginHostErrors.invalidAssetPath"));
			const file = segments.join("/");
			if (!(segments.length === 1 && (file === manifest.main || file === manifest.styles)) && !(segments.length > 1 && segments[0] === "assets")) throw new PluginHostError(404, serverTranslate(serverLocale(), "pluginHostErrors.assetNotAllowlisted"));
			if (segments.some(s => s === "data") || file === manifest.backend) throw new PluginHostError(404, serverTranslate(serverLocale(), "pluginHostErrors.privatePluginFile"));
			try {
				if (pkg.info.origin === "core") pluginRoot(core!.directory);
				pluginRoot(pkg.rootDirectory); regularFile(pkg.directory, file);
			} catch { throw new PluginHostError(404, serverTranslate(serverLocale(), "pluginHostErrors.unknownOrUnsafeAsset")); }
			const bytes = pkg.files.get(file);
			if (!bytes) throw new PluginHostError(404, serverTranslate(serverLocale(), "pluginHostErrors.unknownAsset"));
			return { bytes: Uint8Array.from(bytes), contentType: mimeTypes[path.extname(file).toLowerCase()] ?? "application/octet-stream" };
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
