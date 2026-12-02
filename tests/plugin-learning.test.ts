import assert from "node:assert/strict";
import { it } from "node:test";
import type { ChatStore, GraphStore } from "../src/core/ports.ts";
import { createPluginLearningData } from "../src/server/plugin-learning.ts";

it("plugin learning reader preserves native data and provides reads only", () => {
	const record = { id: "chat_a", createdAt: "2026-01-01", updatedAt: "2026-01-01", messages: [{ role: "user", content: "Learner thought", timestamp: 1 }], title: "Source" };
	const nodes = [{ id: "node", name: "Evidence", statement: "Evidence", aliases: [], createdAt: "2026-01-01", provenance: [{ chatId: "chat_a", messageId: "message_a" }] }];
	const sources = [{ id: "source", filePath: "/notes.pdf" }];
	const checkpoints = [{ chatId: "chat_a", foldedAt: "2026-01-01" }];
	const reader = createPluginLearningData({ directory: "/learning", currentProjectId: () => "default", isBusy: () => true, isCompacting: () => false,
		chatStore: { getChat: (id: string) => id === "chat_a" ? record : null, listChats: () => [{ id: "chat_a", kind: "teach" }] } as unknown as ChatStore,
		graphStore: () => ({ readNodes: () => nodes, readChains: () => [], readCheckpoints: () => checkpoints, readCoverage: () => [], readSources: () => sources, readPositions: () => ({ node: { x: 1, y: 2 } }) }) as unknown as GraphStore,
		readMetadata: (name) => name === "format.json" ? { version: 1 } : { enabled: true },
	});
	assert.equal(reader.directory, "/learning");
	assert.deepEqual(reader.getSession("chat_a"), record);
	assert.equal(reader.getSession("missing"), null);
	assert.deepEqual(reader.listSessions(), [{ id: "chat_a", kind: "teach", busy: true, compacting: false }]);
	assert.deepEqual(reader.readGraphFile("nodes.jsonl"), nodes);
	assert.deepEqual(reader.readGraphFile("sources.json"), sources);
	assert.deepEqual(reader.readGraphFile("sessions.jsonl"), checkpoints);
	assert.deepEqual(reader.readGraphFile("positions.json"), { node: { x: 1, y: 2 } });
	assert.deepEqual(reader.readGraphFile("format.json"), { version: 1 });
	const graph = reader.graph();
	assert.deepEqual(graph.propositions, nodes);
	assert.deepEqual(graph.sessions, { chat_a: "Source" });
	assert.deepEqual(graph.positions, { node: { x: 1, y: 2 } });
	assert.throws(() => reader.getSession("../../auth"), /Invalid/);
	assert.throws(() => reader.readGraphFile("../../auth.json" as never), /Unknown/);
	assert.deepEqual(Object.keys(reader).sort(), ["currentProjectId", "directory", "getSession", "graph", "listSessions", "readGraphFile"]);
});

it("plugin learning reads follow the named project and default to the host's choice", () => {
	const asked: (string | undefined)[] = [];
	let shown = "default";
	const nodeOf = (id: string) => ({ id, name: id, statement: id, aliases: [], createdAt: "2026-01-01", provenance: [{ chatId: "chat_a", messageId: "m" }] });
	const reader = createPluginLearningData({ directory: "/learning", currentProjectId: () => shown, isBusy: () => false, isCompacting: () => false,
		chatStore: { getChat: () => null, listChats: () => [{ id: "chat_a", kind: "teach", projectId: "physics" }] } as unknown as ChatStore,
		graphStore: (projectId) => {
			asked.push(projectId);
			const nodes = [nodeOf(projectId ?? "current")];
			return { readNodes: () => nodes, readChains: () => [], readCheckpoints: () => [], readCoverage: () => [], readSources: () => [], readPositions: () => ({}) } as unknown as GraphStore;
		},
		readMetadata: (name, projectId) => ({ name, projectId }),
	});
	assert.equal((reader.listSessions()[0] as { projectId?: string }).projectId, "physics");
	assert.deepEqual(reader.readGraphFile("nodes.jsonl").map((n) => n.id), ["current"]);
	assert.deepEqual(reader.readGraphFile("nodes.jsonl", "physics").map((n) => n.id), ["physics"]);
	assert.deepEqual(reader.graph("p-1").propositions.map((n) => n.id), ["p-1"]);
	assert.deepEqual(reader.graph().propositions.map((n) => n.id), ["current"]);
	assert.deepEqual(asked, [undefined, "physics", "p-1", undefined]);
	assert.deepEqual(reader.readGraphFile("format.json", "physics"), { name: "format.json", projectId: "physics" });
	assert.deepEqual(reader.readGraphFile("render-settings.json"), { name: "render-settings.json", projectId: undefined });
	assert.throws(() => reader.graph("../other"), /Invalid project/);
	assert.throws(() => reader.readGraphFile("nodes.jsonl", 3 as never), /Invalid project/);
	assert.deepEqual(asked.length, 4, "an invalid project id reaches no store");
	assert.equal(reader.currentProjectId(), "default");
	shown = "physics";
	assert.equal(reader.currentProjectId(), "physics", "read fresh on every call");
});
