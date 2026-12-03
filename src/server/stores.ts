/**
 * THE COMPOSITION ROOT for storage — the single place concrete store
 * adapters are wired. Everything else (core, services, agents) codes against
 * the port types in core/ports.ts and receives instances through this
 * module. Swapping the fs adapter for SQLite later changes exactly this
 * file (and the adapter implementations in src/store/).
 */

import { graphPaths } from "../../config.ts";
import { chatStore } from "../store/chats.ts";
import { createGraphStore } from "../store/graph.ts";
import { createSourceOrganizationStore } from "../store/source-organization.ts";
import { projectStore } from "../store/projects.ts";
import type { GraphStore, SourceOrganizationStore } from "../core/ports.ts";
import { jobStore } from "../store/jobs.ts";
import { settingsStore } from "../store/settings.ts";
import { memoryStore } from "../store/memory.ts";
import { themeStore } from "../store/themes.ts";
import { resolveSettings, type EffectiveSettings } from "../core/settings-resolution.ts";
import { syncCustomProvider } from "./custom-provider.ts";
import { configureWorkerRequestAdmission } from "../agent/worker-request-admission.ts";
/** The wired adapters. The graph and its folders are per project — see
 *  graphStoreFor / sourceOrganizationStoreFor below. */
export const stores = {
	chatStore,
	projectStore,
	jobStore,
	settingsStore,
	themeStore,
	memoryStore,
};

export type Stores = typeof stores;

const graphStores = new Map<string, GraphStore>();
const organizationStores = new Map<string, SourceOrganizationStore>();

/** One project's graph (data/graph for the default project,
 *  data/projects/<id>/graph for the others — config.ts graphPaths). There
 *  is deliberately no default instance: every caller names the project,
 *  taken from the session record inside a session and from the request
 *  (or the current project) at a route. Throws on an invalid project id;
 *  whether the project exists is the caller's question. */
export function graphStoreFor(projectId: string): GraphStore {
	let store = graphStores.get(projectId);
	if (!store) graphStores.set(projectId, store = createGraphStore(graphPaths(projectId)));
	return store;
}

/** One project's folders and source names, beside its graph. */
export function sourceOrganizationStoreFor(projectId: string): SourceOrganizationStore {
	let store = organizationStores.get(projectId);
	if (!store) organizationStores.set(projectId, store = createSourceOrganizationStore(graphPaths(projectId)));
	return store;
}

/**
 * The resolved view of the settings record (core/settings-resolution.ts):
 * every knob concrete over its factory default — EXCEPT MODELS (BYOK all
 * the way down, owner 2026-09-22): no factory pins exist, so unset model
 * slots resolve to null and per-need refusal gates fire downstream. Read
 * fresh on every call — the record is a small file and turns are rare, so
 * no caching layer (stale toggles after a settings PUT would be worse).
 */
export function effectiveSettings(): EffectiveSettings {
	return resolveSettings(settingsStore.readSettings());
}

// Runtime policy is supplied at the composition root, never imported by agents.
configureWorkerRequestAdmission(() => effectiveSettings().agent.workerRequestConcurrency);

// Boot: register the custom endpoint (when configured) into piModels(); the
// POST /api/custom-provider route re-syncs after every connect.
syncCustomProvider();
