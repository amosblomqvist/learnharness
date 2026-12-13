import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateSimulation } from "../components/simulation-engine.ts";
import { updateLab, emptyLab } from "../components/simulation-state.ts";
import {
	isSimulationInput,
	parseSimulationOutput,
	migrateSimulation,
	type SimulationModel,
	type SimulationInput,
} from "../src/core/simulation.ts";
import { parseChatInput } from "../src/core/input-events.ts";
import { simulationTool } from "../src/agent/tools/simulation.ts";

const rate = { id: "arrival", label: "Arrivals", unit: "req/s", min: 0, max: 50, step: 1, initial: 12 };
const servers = { ...rate, id: "servers", unit: "", label: "Servers", initial: 2, min: 1 };
const queue: SimulationModel = {
	id: "queue",
	title: "Traffic",
	goal: "Observe queue growth",
	controls: [rate],
	columns: ["Seconds", "Waiting"],
	code: 'return {rows:[[0,0],[30,Math.max(0,p.arrival-8*(p.servers??1))*30]],frames:[[],[["circle",20,50,5,1]]]}',
};
const two = { ...queue, controls: [servers, rate] };
const open: SimulationInput = { action: "open", model: queue, summary: "Traffic" };
const start = updateLab(emptyLab, { type: "tutor", input: open }, "1");
const changed = updateLab(start, { type: "set", values: [13] }, "2");
const edit: SimulationInput = { ...open, action: "edit", revision: "2", model: two };

test("the simulation guest has no host APIs, runs custom models and interrupts loops", async () => {
	const run = async (model: SimulationModel, values: number[]) =>
		parseSimulationOutput(await evaluateSimulation(model, values), 2);
	assert.deepEqual((await run(queue, [12])).rows.at(-1), [30, 120]);
	assert.deepEqual((await run(two, [2, 13])).rows.at(-1), [30, 0]);
	const pendulum = {
		...queue,
		code: 'if(typeof fetch!=="undefined"||typeof window!=="undefined"||typeof process!=="undefined")throw Error("host");return {rows:[[0,1],[1,Math.cos(Math.sqrt(9.81/p.arrival))]]}',
	};
	assert.ok(Math.abs((await run(pendulum, [1])).rows[1]![1]! + 1) < 0.001);
	await assert.rejects(run({ ...queue, code: "while(true){}" }, [12]), /interrupted/);
});
test("reject malformed inputs, bad output and unsupported visual marks", async () => {
	assert.ok(isSimulationInput(open));
	assert.ok(!isSimulationInput({ ...edit, model: { ...queue, controls: [rate, rate] } }));
	await assert.rejects(simulationTool.execute("a", { ...open, model: { ...queue, id: "bad id" } }), /model\/id/);
	for (const rows of [
		[
			[0, 0],
			[0, 2],
		],
		[
			[1, 1],
			[0, 2],
		],
		[
			[1, 1],
			[2, NaN],
		],
		[[1, 0]],
	])
		assert.throws(() => parseSimulationOutput(JSON.stringify({ rows }), 2));
	for (const mark of [
		["circle", 0, 0, -1, 2],
		["html", "x"],
		["text", 1, 2, "x", 7],
	])
		assert.throws(() =>
			parseSimulationOutput(
				JSON.stringify({
					rows: [
						[0, 1],
						[1, 2],
					],
					frames: [[], [mark]],
				}),
				2,
			),
		);
	assert.doesNotThrow(() => parseChatInput({ type: "text", text: "review", board: changed.current }));
	assert.throws(() => parseChatInput({ type: "text", text: "review", board: { ...changed.current, values: [99] } }));
});
test("Practice previews, migrates by ID, preserves runs and rejects stale edits", () => {
	const pending = updateLab(changed, { type: "tutor", input: edit }, "3");
	assert.equal(pending.current, changed.current);
	assert.equal(pending.pending, edit);
	const accepted = updateLab(pending, { type: "accept" }, "4");
	assert.deepEqual(accepted.current?.values, [2, 13]);
	const result = {
		run: 1,
		values: [2, 13],
		controls: ["Servers", "Rate"],
		columns: queue.columns,
		title: queue.title,
		last: [30, 0],
	};
	const ran = updateLab(accepted, { type: "run", result, revision: "4" }, "5");
	const undone = updateLab(ran, { type: "undo" }, "6");
	assert.deepEqual(undone.current?.values, [13]);
	assert.deepEqual(undone.current?.recent, [result]);
	assert.equal(updateLab(undone, { type: "tutor", input: edit }, "7").current, undone.current);
});
test("Explain applies compatible edits, but needs consent for any reset", () => {
	const lab = updateLab(changed, { type: "mode", mode: "Explain" }, "2");
	assert.deepEqual(updateLab(lab, { type: "tutor", input: edit }, "3").current?.values, [2, 13]);
	for (const model of [
		{ ...queue, id: "other" },
		...[[servers], [{ ...rate, unit: "req/min" }], [{ ...rate, max: 12 }], [{ ...rate, step: 2 }]].map((controls) => ({
			...queue,
			controls,
		})),
	]) {
		assert.equal(migrateSimulation(lab.current, model).resets.length, 1);
		const pending = updateLab(lab, { type: "tutor", input: { ...edit, model } }, "3");
		assert.equal(pending.current, lab.current);
		assert.equal(updateLab(pending, { type: "decline" }, "4").current, lab.current);
		assert.equal(updateLab(pending, { type: "accept" }, "4").current?.model, model);
	}
});
test("Test freezes unaided settings before a hint and rejects tutor edits", () => {
	const lab = updateLab(changed, { type: "mode", mode: "Test" }, "2");
	assert.equal(updateLab(lab, { type: "tutor", input: edit }, "3").current, lab.current);
	const guided = updateLab(lab, { type: "hint" }, "4");
	assert.equal(guided.current?.mode, "Practice");
	assert.equal(updateLab(guided, { type: "set", values: [10] }, "5").attempts[0], lab.current);
});
