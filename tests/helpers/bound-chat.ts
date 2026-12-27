import assert from "node:assert/strict";
import type { PluginSessionKindId } from "../../src/core/contracts/chat.ts";
import type { ChatStore } from "../../src/core/ports.ts";
import type { PluginSessionKindResolution } from "../../src/server/plugin-host.ts";

/** Store-level fixture for suites that exercise a turn/record, not the creation route. */
export function createBoundFixtureChat(store: ChatStore, host: { resolveSessionKind(id: string): PluginSessionKindResolution }, title: string, id: PluginSessionKindId) {
	const kind = host.resolveSessionKind(id);
	assert.equal(kind.status, "available");
	return store.createChat(title, id, { shape: kind.definition.shape, recordKindId: kind.definition.record });
}
