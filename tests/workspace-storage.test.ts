/**
 * Workspace browser storage (Phase 3A): the active-id key, namespacing per
 * workspace, and the "default" legacy fallback (pre-workspaces keys were
 * bare `lh:…` names — zero regression means default still reads them until
 * a namespaced value lands).
 */

import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
	getActiveClientWorkspaceId,
	setActiveClientWorkspaceId,
	wsStorageGet,
	wsStorageRemove,
	wsStorageSet,
} from "../components/workspace-storage.ts";

function installFakeStorage() {
	const map = new Map<string, string>();
	const localStorage = {
		getItem: (key: string) => map.get(key) ?? null,
		setItem: (key: string, value: string) => { map.set(key, value); },
		removeItem: (key: string) => { map.delete(key); },
	};
	(globalThis as Record<string, unknown>)["window"] = { localStorage };
	return map;
}

let store: Map<string, string>;

beforeEach(() => {
	store = installFakeStorage();
});

describe("workspace-storage: active client workspace id", () => {
	it("defaults to 'default' when nothing is stored", () => {
		assert.equal(getActiveClientWorkspaceId(), "default");
	});

	it("round-trips through lh:active-workspace", () => {
		setActiveClientWorkspaceId("alpha");
		assert.equal(store.get("lh:active-workspace"), "alpha");
		assert.equal(getActiveClientWorkspaceId(), "alpha");
	});

	it("an empty id falls back to 'default'", () => {
		setActiveClientWorkspaceId("");
		assert.equal(getActiveClientWorkspaceId(), "default");
	});
});

describe("workspace-storage: namespacing", () => {
	it("stores under lh:ws:<workspaceId>:<key> and isolates workspaces", () => {
		wsStorageSet("lh:session-kind-filter", "teach", "alpha");
		wsStorageSet("lh:session-kind-filter", "practice", "beta");

		assert.equal(store.get("lh:ws:alpha:lh:session-kind-filter"), "teach");
		assert.equal(store.get("lh:ws:beta:lh:session-kind-filter"), "practice");
		assert.equal(wsStorageGet("lh:session-kind-filter", "alpha"), "teach");
		assert.equal(wsStorageGet("lh:session-kind-filter", "beta"), "practice");
	});

	it("defaults to the active client workspace when no id is passed", () => {
		setActiveClientWorkspaceId("alpha");
		wsStorageSet("lh:sidebar-open-folders", '["a"]');
		assert.equal(store.get("lh:ws:alpha:lh:sidebar-open-folders"), '["a"]');
		assert.equal(wsStorageGet("lh:sidebar-open-folders"), '["a"]');
		// …and the other workspace sees nothing of it.
		assert.equal(wsStorageGet("lh:sidebar-open-folders", "beta"), null);
	});

	it("remove deletes only that workspace's namespaced entry", () => {
		wsStorageSet("k", "alpha-value", "alpha");
		wsStorageSet("k", "beta-value", "beta");
		wsStorageRemove("k", "alpha");
		assert.equal(wsStorageGet("k", "alpha"), null);
		assert.equal(wsStorageGet("k", "beta"), "beta-value");
	});
});

describe("workspace-storage: legacy fallback for 'default'", () => {
	it("reads the bare legacy key when the namespaced key is absent", () => {
		store.set("lh:session-kind-filter", "teach");
		assert.equal(wsStorageGet("lh:session-kind-filter", "default"), "teach");
		// The default-parameter path (active workspace = default) too.
		assert.equal(wsStorageGet("lh:session-kind-filter"), "teach");
	});

	it("never falls back for a non-default workspace", () => {
		store.set("lh:session-kind-filter", "teach");
		assert.equal(wsStorageGet("lh:session-kind-filter", "alpha"), null);
	});

	it("a namespaced write shadows the legacy value in default", () => {
		store.set("lh:session-kind-filter", "teach");
		wsStorageSet("lh:session-kind-filter", "practice", "default");
		assert.equal(wsStorageGet("lh:session-kind-filter", "default"), "practice");
		assert.equal(store.get("lh:session-kind-filter"), "teach", "legacy key itself untouched");
	});
});

describe("workspace-storage: no storage available (SSR)", () => {
	it("reads default/null and writes no-op without a window", () => {
		(globalThis as Record<string, unknown>)["window"] = undefined;
		delete (globalThis as Record<string, unknown>)["localStorage"];
		assert.equal(getActiveClientWorkspaceId(), "default");
		assert.equal(wsStorageGet("k"), null);
		assert.doesNotThrow(() => {
			setActiveClientWorkspaceId("alpha");
			wsStorageSet("k", "v");
			wsStorageRemove("k");
		});
	});
});
