import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS, GRAPH_FORMAT_FILE, RENDER_SETTINGS_FILE } from "../../config.ts";
import packageJson from "../../package.json";
import { emit, subscribe } from "../core/events.ts";
import { createPluginAgentService } from "../agent/plugin-agents.ts";
import { createPluginWorkerService } from "../agent/plugin-workers.ts";
import { registerJobAbort, unregisterJobAbort } from "../agent/subagents/aborts.ts";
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
import { createPluginHost, recordTrustedCommunityPlugin, trustedPluginsPathFor } from "./plugin-host.ts";
import { createCommunityPluginCatalog } from "./community-plugin-catalog.ts";
import { setRestoreSwapping } from "../core/restore-gate.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { resolvePluginPageAvailability } from "../core/plugin-pages.ts";
import { configureDirectoryAvailabilityResolver, configurePluginPageAvailabilityResolver, directoryService } from "./directory.ts";
import { workspaceKey } from "../core/organization.ts";
import { createPluginTransport } from "./plugin-transport.ts";
import { createPluginDocumentConverter } from "./plugin-documents.ts";
import { createPluginDocumentService, createPluginSubagentService, createPluginWebService } from "./plugin-services.ts";
import { searchProvider, searchStatus } from "./search.ts";
import type { AgentBuildOptions } from "../agent/teacher-agent.ts";
import { stores } from "./stores.ts";
import { isTurnRunning } from "./turn-liveness.ts";
import { compactionInFlight } from "./compaction.ts";
import { workspaceService } from "./workspaces.ts";

export const pluginDirectory = path.join(/* turbopackIgnore: true */ PATHS.data, "plugins");
// Explicitly staged by build-server, not discovered by Next's filesystem tracer.
const core = {
	directory: path.join(/* turbopackIgnore: true */ PATHS.root, "core-plugins"),
	dataDirectory: path.join(/* turbopackIgnore: true */ PATHS.data, "core-plugin-data"),
	ids: corePluginIds,
};
const coreData = { directory: core.dataDirectory, ids: core.ids };
type Host = ReturnType<typeof createPluginHost>;
interface Runtime { host: Host; ready: Promise<void> }
interface PluginGlobal { __lhPlugins?: Runtime; __lhPluginsReloading?: Promise<{ restartRequired: boolean }> }

/** Single composition for every Next entry. Importing this module does not load
 * plugin code or touch plugin storage; instrumentation (or a route) initializes it. */
function runtime(): Runtime {
	const global = globalThis as typeof globalThis & PluginGlobal;
	if (global.__lhPlugins) return global.__lhPlugins;
	const learning = createPluginLearningData({
		directory: PATHS.data, chatStore: stores.chatStore, graphStore: stores.graphStore,
		isBusy: isTurnRunning, isCompacting: compactionInFlight, projectSideThreads: sideChats.projectThreads,
		readMetadata(name) {
			assertGraphFormat();
			try { return JSON.parse(fs.readFileSync(name === "format.json" ? GRAPH_FORMAT_FILE : RENDER_SETTINGS_FILE, "utf8")); }
			catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
		},
	});
	const host = createPluginHost({
		directory: pluginDirectory, core, appVersion: packageJson.version,
		// The host first restores any interrupted build swap, then sweeps
		// task records (including disabled packages), then discovers code.
		recoverTaskRecords: () => Object.fromEntries(Object.entries(recoverPluginTaskRecords(pluginDirectory, coreData)).map(([id, error]) => [id, `Task recovery failed: ${error}`])),
		readCommunityCatalog: communityPluginCatalog.readFeed,
		downloadCommunityUpdate: communityPluginCatalog.downloadUpdate,
		workspaces: workspaceService,
		workspaceStateStore: stores.pluginWorkspaceStateStore,
		onWorkspaceDeleted: (id) => directoryService.removePlacement(workspaceKey(id)),
		onWorkspaceChanged: () => emit("workspaces-changed", {}),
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
			const web = createPluginWebService({ signal, searchStatus, searchProvider });
			const subagents = createPluginSubagentService({
				signal, dataDirectory,
				readSettings: () => stores.settingsStore.readSettings(),
				engineFor: inference.engineFor, onUsage: inference.onUsage,
				searchProvider,
			});
			const documents = createPluginDocumentService({ signal, dataDirectory });
			return { learning, inference: inference.inference, agents, workers,
				web, subagents, documents,
				createBackgroundTool(context, definition) {
					return createPluginBackgroundTool({
						pluginId: manifest.id, context, definition, workers, signal, jobStore: stores.jobStore,
						deliver: deliverJobResult, isActive: () => !signal.aborted,
						registerAbort: registerJobAbort, unregisterAbort: unregisterJobAbort,
					});
				},
			};
		},
		subscribeEvents: subscribe,
		onChange: communityEnabled => emit("plugins-changed", { communityEnabled }),
		onNotification: (notification) => emit("plugin-message", notification),
		onApproveCommunityPlugin(id, revision) {
			recordTrustedCommunityPlugin(trustedPluginsPathFor(pluginDirectory), id, revision);
			const syncGlobal = (globalThis as typeof globalThis & {
				__lhSyncEngine?: { prunePendingPluginApproval?: (pluginId: string) => void };
			}).__lhSyncEngine;
			if (syncGlobal?.prunePendingPluginApproval) {
				syncGlobal.prunePendingPluginApproval(id);
			} else {
				const syncStateFile = path.join(/* turbopackIgnore: true */ PATHS.data, "sync", "state.json");
				if (fs.existsSync(/* turbopackIgnore: true */ syncStateFile)) {
					try {
						const raw = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ syncStateFile, "utf8")) as Record<string, unknown>;
						if (Array.isArray(raw.pendingPluginApprovals)) {
							const filtered = raw.pendingPluginApprovals.filter(
								(entry) => !(entry && typeof entry === "object" && (entry as { id?: unknown }).id === id),
							);
							if (filtered.length !== raw.pendingPluginApprovals.length) {
								raw.pendingPluginApprovals = filtered;
								writeFileAtomicSync(syncStateFile, `${JSON.stringify(raw, null, 2)}\n`);
								emit("sync-changed", {});
							}
						}
					} catch { /* ignore unreadable sync state */ }
				}
			}
		},
	});
	// Defer recovery/activation until the process-wide holder is published.
	const ready = Promise.resolve().then(async () => {
		setPluginJobRecovery(job => recoverPluginBackgroundJob(job, {
			jobStore: stores.jobStore, deliver: deliverJobResult,
			readTask: (pluginId, taskId, requestId) => readPluginTaskRecord(pluginDirectory, pluginId, taskId, requestId, coreData),
			registerAbort: registerJobAbort, unregisterAbort: unregisterJobAbort,
		}));
		// List and Off stay available during asynchronous saved community activation.
		await host.initialize({ backgroundCommunity: true });
		// The shared directory resolves workspace availability through the
		// live host (synchronous once ready; until this line every workspace
		// reports the conservative "plugin-missing" fallback).
		configureDirectoryAvailabilityResolver((workspace) => host.workspaceAvailability(workspace));
		configurePluginPageAvailabilityResolver((page) => resolvePluginPageAvailability(page, host.list()));
		emit("workspaces-changed", {});
	});
	global.__lhPlugins = { host, ready };
	return global.__lhPlugins;
}

export async function initializePlugins(): Promise<void> {
	const global = globalThis as typeof globalThis & PluginGlobal;
	if (global.__lhPluginsReloading) {
		await global.__lhPluginsReloading;
		return;
	}
	await runtime().ready;
}
export async function getPluginHost(): Promise<Host> {
	const global = globalThis as typeof globalThis & PluginGlobal;
	if (global.__lhPluginsReloading) {
		await global.__lhPluginsReloading;
	}
	const { host, ready } = runtime();
	await ready;
	return host;
}
export async function reloadPluginsAfterRestore(): Promise<{ restartRequired: boolean }> {
	const global = globalThis as typeof globalThis & PluginGlobal;
	if (global.__lhPluginsReloading) {
		return global.__lhPluginsReloading;
	}
	const task = (async () => {
		const existing = global.__lhPlugins;
		if (existing) {
			await existing.ready.catch(() => {});
			await existing.host.dispose();
			global.__lhPlugins = undefined;
		}
		setRestoreSwapping(false);
		const next = runtime();
		await next.ready;
		return { restartRequired: next.host.hasRestartRequired() };
	})();
	global.__lhPluginsReloading = task;
	try {
		return await task;
	} finally {
		if (global.__lhPluginsReloading === task) {
			global.__lhPluginsReloading = undefined;
		}
	}
}
/** Await startup once; actual factories run synchronously during per-turn Agent construction. */
export async function getPluginAgentContributions(): Promise<NonNullable<AgentBuildOptions["pluginContributions"]>> {
	return (await getPluginHost()).agentContributions;
}
/** Await startup before reading canonical truth; the returned resolver itself is synchronous. */
export async function getPluginQuestionTypeResolver(): Promise<Host["resolveQuestionType"]> {
	return (await getPluginHost()).resolveQuestionType;
}
export const pluginTransport = createPluginTransport({ getHost: getPluginHost, directory: pluginDirectory });

export const communityPluginCatalog = createCommunityPluginCatalog({ getHost: getPluginHost, appVersion: packageJson.version, coreIds: core.ids });
