import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { governingStepStart, lessonParts, outlineEntries, pageRows, partIndexAt } from "../components/lesson-parts.ts";
import { planSteps } from "../components/plan-steps.ts";
import { derivePlanStatuses, projectView, type PlanTree } from "../src/core/index.ts";

type P = { type: string; state?: string; input?: unknown; output?: unknown };
const text = (): P => ({ type: "text" });
const step = (): P => ({ type: "step-start" });
const quiz = (nodeId: string): P => ({ type: "tool-quiz", state: "output-available", input: { nodeId } });
const probeDone = (): P => ({ type: "tool-probe_done", state: "output-available", output: { ok: true } });
const user = (...parts: P[]) => ({ role: "user", parts: parts.length ? parts : [text()] });
const teacher = (...parts: P[]) => ({ role: "assistant", parts });
const handoff = () => user({ type: "data-probe-handoff" });

const tree: PlanTree = {
	nodes: [{ id: "a", title: "First idea" }, { id: "b", title: "Second idea" }, { id: "c", title: "Third idea" }],
	edges: [{ from: "a", to: "b" }, { from: "b", to: "c" }],
	version: 1,
};

describe("lessonParts — a lesson cut into pages", () => {
	it("a lesson still probing is one part", () => {
		const parts = lessonParts([user(), teacher(step(), text())], null);
		assert.deepEqual(parts.map((p) => p.kind), ["start"]);
	});

	it("cuts at the handoff, the first tagged question, and each new step", () => {
		const messages = [
			user(),
			teacher(step(), text(), probeDone()),
			handoff(),
			teacher(step(), text()),
			user(),
			// The plan presentation and the first prediction share a message:
			// the cut lands on the provider step that asked.
			teacher(step(), text(), step(), text(), quiz("a")),
			teacher(step(), text(), quiz("a")),
			teacher(step(), text(), quiz("b")),
		];
		const parts = lessonParts(messages, tree);
		assert.deepEqual(parts.map((p) => [p.kind, p.nodeId ?? null, p.number ?? null, p.start.message, p.start.part]), [
			["start", null, null, 0, 0],
			["plan", null, null, 2, 0],
			["step", "a", 1, 5, 2],
			["step", "b", 2, 7, 0],
		]);
		assert.equal(parts[2]!.title, "First idea");
	});

	it("without a handoff marker, the plan starts after the message that ended probing", () => {
		const parts = lessonParts([user(), teacher(step(), probeDone()), user(), teacher(step(), text())], tree);
		assert.deepEqual(parts.map((p) => [p.kind, p.start.message]), [["start", 0], ["plan", 2]]);
	});

	it("ignores nodes missing from the plan and keeps one page per stay", () => {
		const messages = [user(), teacher(step(), quiz("a")), teacher(step(), quiz("zzz")), teacher(step(), quiz("a")), teacher(step(), quiz("c"))];
		const parts = lessonParts(messages, tree);
		assert.deepEqual(parts.map((p) => p.nodeId ?? p.kind), ["start", "a", "c"]);
	});

	it("a revisit is its own page, with a key that stays stable as the lesson grows", () => {
		const messages = [user(), teacher(step(), quiz("a")), teacher(step(), quiz("b")), teacher(step(), quiz("a"))];
		const keys = lessonParts(messages, tree).map((p) => p.key);
		assert.deepEqual(keys, ["start", "step:0:a", "step:1:b", "step:2:a"]);
		const longer = lessonParts([...messages, teacher(step(), quiz("c"))], tree).map((p) => p.key);
		assert.deepEqual(longer.slice(0, keys.length), keys);
	});

	it("teaching with no plan node to name gets a plain Teaching part", () => {
		const parts = lessonParts([user(), teacher(step(), probeDone()), handoff(), teacher(step(), text()), teacher(step(), quiz("a"))], null);
		assert.deepEqual(parts.map((p) => [p.kind, p.start.message]), [["start", 0], ["plan", 2], ["teach", 4]]);
	});
});

describe("pageRows and partIndexAt", () => {
	const messages = [user(), handoff(), teacher(step(), text(), step(), text(), quiz("a")), user(), teacher(step(), quiz("b"))];
	const parts = lessonParts(messages, tree);

	it("splits a message between two pages at the cut", () => {
		assert.deepEqual(pageRows(messages, parts, 1), [{ mi: 1, from: 0, to: 1 }, { mi: 2, from: 0, to: 2 }]);
		assert.deepEqual(pageRows(messages, parts, 2), [{ mi: 2, from: 2, to: 5 }]);
		// What the learner said just before the teacher moved on goes with the reply.
		assert.deepEqual(pageRows(messages, parts, 3), [{ mi: 3, from: 0, to: 1 }, { mi: 4, from: 0, to: 2 }]);
		assert.deepEqual(pageRows(messages, parts, 9), []);
	});

	it("every transcript part lands on exactly one page", () => {
		const seen = new Map<string, number>();
		parts.forEach((_, index) => {
			for (const row of pageRows(messages, parts, index)) {
				for (let p = row.from; p < row.to; p++) seen.set(`${row.mi}:${p}`, (seen.get(`${row.mi}:${p}`) ?? 0) + 1);
			}
		});
		const total = messages.reduce((n, m) => n + m.parts.length, 0);
		assert.equal(seen.size, total);
		assert.ok([...seen.values()].every((n) => n === 1));
	});

	it("finds the page that holds a position", () => {
		assert.equal(partIndexAt(parts, 0), 0);
		assert.equal(partIndexAt(parts, 2, 1), 1);
		assert.equal(partIndexAt(parts, 2, 3), 2);
		assert.equal(partIndexAt(parts, 3), 3);
		assert.equal(partIndexAt(parts, 4), 3);
	});

	it("never pulls a marker or a delivery onto the next page", () => {
		const delivery = { role: "user", parts: [text(), { type: "data-subagent-artifact" }] };
		const withDelivery = [user(), handoff(), teacher(step(), quiz("a")), delivery, teacher(step(), quiz("b"))];
		assert.equal(lessonParts(withDelivery, tree).at(-1)!.start.message, 4);
		// Nor past the cut before it: the handoff stays the Plan's first row.
		const planFirst = [user(), teacher(step(), probeDone()), handoff(), teacher(step(), quiz("a"))];
		assert.deepEqual(lessonParts(planFirst, tree).map((p) => [p.kind, p.start.message]), [["start", 0], ["plan", 2], ["step", 3]]);
	});
});

describe("governingStepStart", () => {
	it("is 0 in the message's first step, else the step-start before the call", () => {
		assert.equal(governingStepStart([step(), text(), quiz("a")], 2), 0);
		assert.equal(governingStepStart([step(), text(), step(), quiz("a")], 3), 2);
		assert.equal(governingStepStart([text(), quiz("a")], 1), 0);
	});
});

describe("outlineEntries", () => {
	it("marks left-behind steps done, the last part live, and lists steps not reached", () => {
		const messages = [user(), handoff(), teacher(step(), quiz("a")), teacher(step(), quiz("b"))];
		const parts = lessonParts(messages, tree);
		const steps = planSteps(tree, derivePlanStatuses(tree, messages as never));
		assert.deepEqual(outlineEntries(parts, steps).map((e) => [e.kind, e.number ?? null, e.state, e.index]), [
			["start", null, "past", 0],
			["plan", null, "past", 1],
			["step", 1, "done", 2],
			["step", 2, "live", 3],
			["upcoming", 3, "upcoming", null],
		]);
	});
});

describe("the golden teaching record", () => {
	it("cuts into pages that cover the whole transcript once", () => {
		const here = path.dirname(fileURLToPath(import.meta.url));
		const record = JSON.parse(fs.readFileSync(path.join(here, "fixtures/golden-data/chats/chat_mv27rrra_feff23b6.json"), "utf8"));
		const view = projectView(record.messages);
		const parts = lessonParts(view, record.tree);
		assert.equal(parts[0]!.kind, "start");
		assert.equal(parts[1]!.kind, "plan");
		assert.ok(parts.filter((p) => p.kind === "step").length >= 3);
		let covered = 0;
		parts.forEach((_, index) => {
			for (const row of pageRows(view, parts, index)) covered += row.to - row.from;
		});
		assert.equal(covered, view.reduce((n, m) => n + m.parts.length, 0));
	});
});
