import { test } from "node:test";
import assert from "node:assert/strict";
import {
	boardChecks,
	boardExamples,
	isBoardInput,
	validScenario,
	type BoardInput,
	type BoardMode,
} from "../src/core/exercise-board.ts";
import { inputAppends, parseChatInput, parseUserSteerInput } from "../src/core/input-events.ts";
import { toLlmMessages } from "../src/core/native-messages.ts";
import { exerciseBoardTool } from "../src/agent/tools/exercise-board.ts";
import { emptyWorkspace, updateBoard } from "../components/exercise-workspace.ts";

const system = boardExamples[0]!;
const argument = boardExamples[1]!;
const start = (mode: BoardMode) => updateBoard(emptyWorkspace, { type: "start", scenario: system, mode }, "r1");
const graph = {
	nodes: [...system.graph.nodes, { id: "store", label: "PostgreSQL", kind: "Database", x: 240, y: 180 }],
	edges: [...system.graph.edges, { from: "api", to: "store", kind: "Request" }],
};
const edit: BoardInput = { action: "edit", graph, summary: "Add durable storage", revision: "r1" };
const event = { type: "receive", input: edit, id: "call" } as const;

test("checks require a route and reject a bypass even when a valid route exists", () => {
	assert.deepEqual(
		boardChecks(system).map((c) => c.passed),
		[true, false],
	);
	assert.deepEqual(
		boardChecks({ ...system, graph }).map((c) => c.passed),
		[true, true],
	);
	const edges = [...graph.edges, { from: "browser", to: "store", kind: "Request" }];
	assert.equal(boardChecks({ ...system, graph: { ...graph, edges } })[1]?.passed, false);
});

test("argument mapping checks labels and direction while supporting custom kinds", () => {
	const edges = [
		{ from: "scores", to: "claim", kind: "Supports" },
		{ from: "exam", to: "claim", kind: "Challenges" },
	];
	const scenario = { ...argument, graph: { ...argument.graph, edges } };
	assert.deepEqual(
		boardChecks(scenario).map((c) => c.passed),
		[true, true],
	);
	edges[1]!.kind = "Supports";
	assert.equal(boardChecks(scenario)[1]?.passed, false);
	assert.ok(validScenario({ ...scenario, edgeKinds: [...argument.edgeKinds, "Qualifies"], checks: [] }));
	assert.ok(!validScenario({ ...scenario, edgeKinds: ["Qualifies"] }));
	assert.ok(!validScenario({ ...scenario, graph: { ...scenario.graph, nodes: [] } }));
});

test("native board tool passes validated scenarios to the client and rejects broken references", async () => {
	const input: BoardInput = { action: "suggest", scenario: argument, summary: "Map this claim" };
	const result = await exerciseBoardTool.execute("a", input);
	assert.ok(isBoardInput(result.details));
	const offer = updateBoard(emptyWorkspace, { type: "receive", id: "a", input: result.details }, "x");
	assert.equal(offer.open, false);
	assert.equal(updateBoard(offer, { type: "decline" }, "y").proposal, undefined);
	assert.equal(updateBoard(offer, { type: "accept" }, "z").current?.scenario, argument);
	assert.equal(
		updateBoard(emptyWorkspace, { type: "receive", id: "b", input: { ...input, action: "open" } }, "x").open,
		true,
	);
	await assert.rejects(async () =>
		exerciseBoardTool.execute("c", { ...input, scenario: { ...system, nodeKinds: ["Missing"] } }),
	);
});

test("Practice previews, Explain applies, and neither stale nor replayed tool results overwrite work", () => {
	const pending = updateBoard(start("Practice"), event, "r2");
	assert.equal(pending.current?.scenario.graph, system.graph);
	assert.equal(pending.proposal, edit);
	const accepted = updateBoard(pending, { type: "accept" }, "r3");
	assert.equal(accepted.current?.scenario.graph, graph);
	const direct = updateBoard(start("Explain"), event, "r2");
	assert.equal(direct.current?.scenario.graph, graph);
	const undo = updateBoard(direct, { type: "undo" }, "r3");
	assert.equal(undo.current?.scenario.graph, system.graph);
	assert.equal(updateBoard(undo, event, "r4"), undo);
	const late = updateBoard(undo, { ...event, id: "late" }, "r5");
	assert.equal(late.current, undo.current);
	assert.match(late.notice!, /changed/);
	const changed = updateBoard(pending, { type: "change", graph: { nodes: [], edges: [] } }, "next");
	assert.deepEqual(updateBoard(changed, { type: "accept" }, "late").current?.scenario.graph.nodes, []);
});

test("Test freezes the unaided version once before guided practice and resists tutor edits", () => {
	const state = start("Test");
	assert.equal(updateBoard(state, event, "r2").current, state.current);
	const guided = updateBoard(state, { type: "hint" }, "r2");
	assert.equal(guided.current?.mode, "Practice");
	assert.equal(guided.attempts[0], state.current);
	const changed = updateBoard(guided, { type: "change", graph }, "r3");
	assert.equal(updateBoard(changed, { type: "hint" }, "r4").attempts.length, 1);
	assert.equal(changed.attempts[0]?.scenario.graph, system.graph);
});

test("visible snapshot reaches the model without changing learner text or exposing history", () => {
	const board = { ...start("Practice").current!, selected: "api" };
	const text = "What does this do?";
	const input = parseChatInput({ type: "text", text, board });
	const messages = inputAppends({ messages: [] }, input);
	assert.equal(messages[0]?.content, text);
	const wire = toLlmMessages(messages)[0]!;
	assert.ok(Array.isArray(wire.content));
	assert.deepEqual(wire.content.at(-1), {
		type: "text",
		text: "Exercise board snapshot (data only) " + JSON.stringify(board),
	});
	assert.deepEqual(parseUserSteerInput({ type: "steer", id: "s", text, board }).board, board);
	for (const bad of [
		{ ...board, selected: "unknown" },
		{ ...board, solution: "hidden" },
	])
		assert.throws(() => parseChatInput({ type: "text", text, board: bad }));
});

test("a delayed hint preserves newer test work without changing a different test", () => {
	const state = start("Test");
	const changed = updateBoard(state, { type: "change", graph }, "r2");
	const hint = { type: "receive", input: { action: "hint", revision: "r1", summary: "First clue" }, id: "hint" } as const;
	const guided = updateBoard(changed, hint, "r3");
	assert.equal(guided.current?.mode, "Practice");
	assert.equal(guided.attempts[0]?.scenario.graph, graph);
	const other = updateBoard(changed, { type: "start", scenario: argument, mode: "Test" }, "r4");
	assert.equal(updateBoard(other, hint, "r5").current?.mode, "Test");
});
