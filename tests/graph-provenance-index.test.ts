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

for (const count of [16, 17]) test("provenance at the " + count + "-point join boundary matches exact string-pair equality", () => {
	const initial: ProvenancePoint[] = [
		{ chatId: "a\0b", messageId: "c" },
		{ chatId: "a\0b", messageId: "c" }, // Already present on the first ledger line.
		{ chatId: "__proto__", messageId: "constructor" },
		{ chatId: "", messageId: "same" },
		{ chatId: "café", messageId: "same" },
		...Array.from({ length: count - 9 }, (_, i) => ({ chatId: "pad", messageId: String(i) })),
	];
	const incoming: ProvenancePoint[] = [
		{ chatId: "a", messageId: "b\0c" }, // Same naïve concatenation; different pair.
		{ chatId: "cafe\u0301", messageId: "same" }, // Not NFC-normalized equality.
		{ chatId: "a", messageId: "c" },
		{ chatId: "__proto__", messageId: "constructor" },
	];
	assert.equal(initial.length + incoming.length, count);
	const later = [
		{ chatId: "", messageId: "same" },
		{ chatId: "__proto__", messageId: "" },
		{ chatId: "a", messageId: "b\0c" },
	];
	const provenance = [initial, incoming, [], later];
	const expected = [...initial, ...incoming.slice(0, 3), later[1]!];
	const nodes = provenance.map((points): GraphNode => ({
		id: "node", createdAt: "first", name: "Node", statement: "Statement", aliases: [], provenance: points,
	}));
	const chains = provenance.map((points, index): GraphChain => ({
		id: "arg-" + index, premises: index % 2 ? ["b", "a"] : ["a", "b"], conclusion: "node", createdAt: "first", provenance: points,
	}));
	const before = JSON.stringify({ nodes, chains });
	const actual = getGraph({ readNodes: () => nodes, readChains: () => chains });
	assert.deepEqual(actual.nodes[0]?.provenance, expected);
	assert.deepEqual(actual.chains, [{ ...chains[0]!, provenance: expected }]);
	assert.equal(JSON.stringify({ nodes, chains }), before);
});
