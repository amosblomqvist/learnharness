import assert from "node:assert/strict";
import { test } from "node:test";
import type { GraphChain, GraphNode, ProvenancePoint } from "../src/core/contracts.ts";
import { getGraph } from "../src/core/graph.ts";

test("reassertions merge provenance without changing first-line data, equality or ordering", () => {
	const initial = { chatId: "chat-before", messageId: "before" };
	const splitA = { chatId: "a\0b", messageId: "c" };
	const splitB = { chatId: "a", messageId: "b\0c" };
	const readPoints = [
		...Array.from({ length: 28 }, (_, i) => ({ chatId: `chat_${i % 5}`, messageId: `msg_${i}` })),
		splitA, splitA, splitB, initial,
	];
	const createdAt = "2026-10-10T00:00:00Z";
	const original: GraphNode = {
		id: "n_a", name: "Original", statement: "Statement", aliases: ["original-alias", "original-alias"],
		createdAt, provenance: [initial, initial],
	};
	const originalChain: GraphChain = {
		id: "arg_start", premises: ["n_b", "n_a"], conclusion: "n_end", createdAt, provenance: [initial, initial],
	};
	const moreNodes = readPoints.map((point, i) => ({
		...original, name: "Not the name", statement: i % 2 ? "another phrase" : "", aliases: ["extra", ""], provenance: [point],
	}));
	const moreChains = readPoints.map((point, i) => ({
		...originalChain, id: "ignored-" + i, premises: ["n_a", "n_b"], provenance: [point],
	}));
	const readNodes = [original, ...moreNodes], readChains = [originalChain, ...moreChains];
	const before = JSON.stringify({ readNodes, readChains });
	const expectedPoints: ProvenancePoint[] = [initial, initial, ...readPoints.slice(0, 29), splitB];
	const result = getGraph({ readNodes: () => readNodes, readChains: () => readChains });
	assert.deepEqual(result, {
		nodes: [{ ...original, aliases: ["original-alias", "original-alias", "extra", "another phrase"], provenance: expectedPoints }],
		chains: [{ ...originalChain, provenance: expectedPoints }],
	});
	assert.equal(JSON.stringify({ readNodes, readChains }), before, "the input ledgers are not mutated");
});
