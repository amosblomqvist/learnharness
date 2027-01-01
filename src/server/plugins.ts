import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS, getActiveCommunityPluginDataRoot, getActiveCorePluginDataDir, getActiveDataDir, getActivePluginStateFile, getGraphFormatFile, getRenderSettingsFile, getSharedPluginsDir } from "../../config.ts";
import packageJson from "../../package.json";
import { emit, subscribe } from "../core/events.ts";
import { createPluginAgentService } from "../agent/plugin-agents.ts";
import { createPluginWorkerService } from "../agent/plugin-workers.ts";
import { registerJobAbort, unregisterJobAbort, type JobDeliveryAuthority } from "../agent/subagents/aborts.ts";
import { createPluginAgentRecordStore } from "../store/plugin-agent-records.ts";
import { createPluginTaskRecordStore, readPluginTaskRecord, recoverPluginTaskRecords } from "../store/plugin-task-records.ts";
import corePluginIds from "../../core-plugins.json";
import { assertGraphFormat } from "../store/graph-format.ts";
import { createPluginLearningData } from "./plugin-learning.ts";
import { sideChats } from "./side-chat.ts";
import { createPluginInference } from "./plugin-inference.ts";
import { createPluginBackgroundTool, recoverPluginBackgroundJob } from "./plugin-background-tools.ts";
import { registerPluginWorkerActivity } from "./plugin-worker-activity.ts";
import { deliverJobResult, setPluginJobRecovery } from "./jobs.ts";
import { createPluginHost } from "./plugin-host.ts";
import { createCommunityPluginCatalog } from "./community-plugin-catalog.ts";
import { createPluginTransport } from "./plugin-transport.ts";
import { createPluginDocumentConverter } from "./plugin-documents.ts";
import type { AgentBuildOptions } from "../agent/teacher-agent.ts";
import { stores } from "./stores.ts";
import { isTurnRunning } from "./turn-liveness.ts";
import { compactionInFlight } from "./compaction.ts";
import type { PluginToolContext } from "../core/plugins.ts";
import { isNativeSessionKind } from "../core/session-kinds.ts";
import { chatDeletionReserved } from "./chat-deletion-reservation.ts";

/** Installed plugin PACKAGES: always the shared <base>/plugins dir, in
 *  every workspace (plugin code is not per-workspace data). */
export const pluginDirectory = getSharedPluginsDir();
// Explicitly staged by build-server, not discovered by Next's filesystem tracer.
const core = {
	directory: path.join(/* turbopackIgnore: true */ PATHS.root, "core-plugins"),
	ids: corePluginIds,
};
/** Where plugin data directories live for the ACTIVE workspace (community:
 *  plugins/<id>/data for "default", <wsDir>/plugin-data/<id>/data for
 *  non-default workspaces; core: <wsDir>/core-plugin-data/<id>) — getters,
 *  so bookkeeping that spans every plugin follows a workspace switch. */
export const pluginDataRoots = Object.freeze({
	get community() { return getActiveCommunityPluginDataRoot(); },
	get core() { return getActiveCorePluginDataDir(); },
});
type Host = ReturnType<typeof createPluginHost>;
interface Runtime {
	host: Host;
	ready: Promise<void>;
	contributions(authority: JobDeliveryAuthority): Host["agentContributions"];
}
interface PluginGlobal { __lhPlugins?: Runtime }

function nativeBackgroundSourceCurrent(chatId: string): boolean {
	const saved = stores.chatStore.getChat(chatId);
	return !!saved && isNativeSessionKind(saved.kind) && !chatDeletionReserved(chatId);
}

/** Single composition for every Next entry. Importing this module does not load
 * plugin code or touch plugin storage; instrumentation (or a route) initializes it. */
function runtime(): Runtime {
	const global = globalThis as typeof globalThis & PluginGlobal;
	if (global.__lhPlugins) return global.__lhPlugins;
	// Per-workspace roots, resolved when this runtime is built (a switch
	// disposes and reinitializes the runtime, so these never go stale):
	// packages shared, state file + plugin data of the active workspace.
	const sharedPluginsDir = getSharedPluginsDir();
	const communityDataRoot = getActiveCommunityPluginDataRoot();
	const coreData = { directory: getActiveCorePluginDataDir(), ids: corePluginIds };
	const learning = createPluginLearningData({
		directory: getActiveDataDir(), chatStore: stores.chatStore, graphStore: stores.graphStore, coverage: stores.coverage,
		isBusy: isTurnRunning, isCompacting: compactionInFlight, projectSideThreads: sideChats.projectThreads,
		readMetadata(name) {
			assertGraphFormat();
			try { return JSON.parse(fs.readFileSync(name === "format.json" ? getGraphFormatFile() : getRenderSettingsFile(), "utf8")); }
			catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
		},
	});
	// Factories run synchronously inside one per-turn loadout. Keep the
	// originating turn's exact authority private to this process-wide runtime,
	// not on the SDK context or on a mutable plugin registration.
	let origin: { context: PluginToolContext; authority: JobDeliveryAuthority } | undefined;
	const host = createPluginHost({
		directory: sharedPluginsDir, stateFile: getActivePluginStateFile(), communityDataRoot,
		core: { directory: core.directory, dataDirectory: coreData.directory, ids: core.ids },
		appVersion: packageJson.version,
		// The host first restores any interrupted build swap, then sweeps
		// task records (including disabled packages), then discovers code.
		recoverTaskRecords: () => Object.fromEntries(Object.entries(recoverPluginTaskRecords(communityDataRoot, coreData)).map(([id, error]) => [id, `Task recovery failed: ${error}`])),
		readCommunityCatalog: communityPluginCatalog.readFeed,
		downloadCommunityUpdate: communityPluginCatalog.downloadUpdate,
		// The process-global runtime owns one admission slot across all plugins
		// and every separately compiled Next route module.
		convertDocument: createPluginDocumentConverter().convert,
		createServices({ manifest, dataDirectory, signal }) {
			const inference = createPluginInference({ signal, dataDirectory });
			const agents = createPluginAgentService({
				store: createPluginAgentRecordStore(path.join(/* turbopackIgnore: true */ dataDirectory, "agents")),
				engineFor: inference.engineFor, onUsage: inference.onUsage, signal,
				onChange: () => { if (!signal.aborted) emit("plugin-message", { pluginId: manifest.id, topic: "agents-changed" }); },
			});
			const workerActivity = registerPluginWorkerActivity({
				pluginId: manifest.id, pluginName: manifest.name, signal,
				cancel: taskId => workers.cancel(taskId),
			});
			const workers = createPluginWorkerService({
				store: createPluginTaskRecordStore(path.join(/* turbopackIgnore: true */ dataDirectory, "tasks")),
				engineFor: inference.engineFor, onUsage: inference.onUsage, signal,
				onChange: workerActivity,
			});
			return { learning, inference: inference.inference, agents, workers,
				createBackgroundTool(context, definition) {
					// Use one identity snapshot for both authority selection and the bridge.
					const source = Object.freeze({ chatId: context.chatId, sessionKindId: context.sessionKindId, agent: context.agent });
					const authority = origin?.context.chatId === source.chatId && origin.context.sessionKindId === source.sessionKindId
						? origin.authority : undefined;
					return createPluginBackgroundTool({
						pluginId: manifest.id, context: source, definition, workers, signal, jobStore: stores.jobStore,
						sourceCurrent: chatId => authority
							? !authority.signal?.aborted && authority.current() && !chatDeletionReserved(chatId)
							: nativeBackgroundSourceCurrent(chatId),
						sourceSignal: authority?.signal,
						deliver: steer => deliverJobResult(steer, authority?.current, authority?.signal), isActive: () => !signal.aborted,
						registerAbort: (jobId, controller) => registerJobAbort(jobId, controller, authority?.current, authority?.signal),
						unregisterAbort: unregisterJobAbort,
					});
				},
			};
		},
		subscribeEvents: subscribe,
		// Loaded on first call: record extraction resolves kinds through this host.
		extractRecordNow: async (pluginId, chatId, caller) => (await import("./record-extraction.ts")).extractRecordNow({ chatStore: stores.chatStore }, pluginId, chatId, caller),
		onChange: communityEnabled => emit("plugins-changed", { communityEnabled }),
		onNotification: (notification) => emit("plugin-message", notification),
	});
	// Defer recovery/activation until the process-wide holder is published.
	const ready = Promise.resolve().then(async () => {
		// A disk-only linked job cannot prove its original bound registration,
		// even if a compatible kind is live. Only native recovery imports content.
		setPluginJobRecovery(job => recoverPluginBackgroundJob(job, {
			jobStore: stores.jobStore, sourceCurrent: nativeBackgroundSourceCurrent, deliver: deliverJobResult,
			readTask: (pluginId, taskId, requestId) => readPluginTaskRecord(communityDataRoot, pluginId, taskId, requestId, coreData),
			registerAbort: registerJobAbort, unregisterAbort: unregisterJobAbort,
		}));
		// List and Off stay available during asynchronous saved community activation.
		await host.initialize({ backgroundCommunity: true });
	});
	global.__lhPlugins = { host, ready, contributions: authority => (context, reservedToolNames, selectedKind, pending) => {
		const prior = origin;
		origin = { context, authority };
		try { return host.agentContributions(context, reservedToolNames, selectedKind, pending); }
		finally { origin = prior; }
	} };
	return global.__lhPlugins;
}

export async function initializePlugins(): Promise<void> { await runtime().ready; }

/** Tear the process-wide plugin runtime down (workspace switch): the host
 *  is disposed and forgotten, so the next getPluginHost()/initializePlugins()
 *  rebuilds it against the then-active workspace's state file and plugin
 *  data roots. A no-op when no runtime was ever built. */
export async function disposePluginsRuntime(): Promise<void> {
	const global = globalThis as typeof globalThis & PluginGlobal;
	const current = global.__lhPlugins;
	if (!current) return;
	delete global.__lhPlugins;
	// The recovery closure captured the OLD workspace's roots; retire it
	// until a reinitialized runtime installs its own.
	setPluginJobRecovery(async () => {});
	await current.host.dispose();
}

/** Dispose and rebuild the plugin runtime (workspace switch, after the
 *  active workspace has been repointed). Throws when the new runtime's
 *  startup fails — callers treat that as non-fatal (the instrumentation
 *  precedent: existing learning data stays reachable without plugins). */
export async function reinitializePluginsRuntime(): Promise<void> {
	await disposePluginsRuntime();
	await initializePlugins();
}
export async function getPluginHost(): Promise<Host> {
	const { host, ready } = runtime();
	await ready;
	return host;
}
/** Await startup once; actual factories run synchronously during per-turn Agent construction. */
export async function getPluginAgentContributions(authority?: JobDeliveryAuthority): Promise<NonNullable<AgentBuildOptions["pluginContributions"]>> {
	const { host, ready, contributions } = runtime();
	await ready;
	return authority ? contributions(authority) : host.agentContributions;
}
/** Await startup before reading canonical truth; the returned resolver itself is synchronous. */
export async function getPluginQuestionTypeResolver(): Promise<Host["resolveQuestionType"]> {
	return (await getPluginHost()).resolveQuestionType;
}
export const pluginTransport = createPluginTransport({ getHost: getPluginHost, directory: pluginDirectory });

export const communityPluginCatalog = createCommunityPluginCatalog({ getHost: getPluginHost, appVersion: packageJson.version, coreIds: core.ids });
