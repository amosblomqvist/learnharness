import assert from "node:assert/strict";
import { test } from "node:test";
import type { GraphChain } from "../src/core/contracts/graph.ts";
import { simplifyChains } from "../src/core/graph.ts";

function chain(id: string, premises: string[], conclusion: string, day = 1): GraphChain {
	return { id, premises, conclusion, createdAt: `2026-09-0${day}T10:00:00.000Z`, provenance: [{ chatId: id, messageId: "" }] };
}

test("ancestry coverage can consult different premises without losing independent derivations or provenance", () => {
	const basisA = chain("arg_a", ["root-a"], "mid-a");
	const basisB = chain("arg_b", ["root-b"], "mid-b");
	const first = chain("arg_first", ["mid-a", "mid-b"], "target");
	const firstRepeat = chain("arg_first-repeat", ["mid-b", "mid-a"], "target", 2);
	const redundant = chain("arg_redundant", ["root-a", "root-b"], "target", 3);
	const redundantRepeat = chain("arg_redundant-repeat", ["root-b", "root-a"], "target", 4);
	const other = chain("arg_other", ["root-a", "independent"], "target", 3);
	const lines = [redundant, basisA, first, other, firstRepeat, redundantRepeat, basisB];
	const before = structuredClone(lines);

	const result = simplifyChains(lines);
	assert.deepEqual(result, [basisA, first, other, firstRepeat, basisB]);
	assert.deepEqual(lines, before, "the pass must not rewrite kept premises or their provenance");
});

test("ancestry coverage handles a cycle and keeps unrelated arguments", () => {
	const forward = chain("arg_forward", ["p"], "q");
	const reverse = chain("arg_reverse", ["q"], "p");
	const first = chain("arg_first", ["q", "support"], "target");
	const redundant = chain("arg_redundant", ["p", "support"], "target", 2);
	const other = chain("arg_other", ["other"], "target", 2);

	assert.deepEqual(simplifyChains([reverse, redundant, first, other, forward]), [reverse, first, other, forward]);
});

test("wide co-premise lists preserve the same ancestry decisions", () => {
	const common = Array.from({ length: 64 }, (_, i) => `input-${i}`);
	const bridge = chain("arg_bridge", ["origin"], "derived");
	const first = chain("arg_first", [...common, "derived"], "target");
	const redundant = chain("arg_redundant", ["origin", ...common], "target", 2);
	const other = chain("arg_other", ["other-origin", ...common], "target", 3);
	assert.deepEqual(simplifyChains([bridge, first, redundant, other]), [bridge, first, other]);
});
