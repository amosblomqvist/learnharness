import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Type } from "typebox";
import { measureAntigravityToolBudget } from "../src/agent/antigravity/tool-budget.ts";
import { createTeacherTools } from "../src/agent/tools.ts";
import { createQuerySessionsTool } from "../src/agent/tools/query-sessions.ts";
import { createGrepSessionsTool } from "../src/agent/tools/grep-sessions.ts";
import { ANTIGRAVITY_MCP_TOOL_BUDGET_BYTES, antigravityToolBudgetWarning } from "../src/core/contracts/antigravity.ts";

describe("Antigravity MCP tool budget", () => {
	it("measures serialized MCP wire bytes and ranks largest tools first", () => {
		const small = { name: "small", description: "short", parameters: Type.Object({ a: Type.String() }) };
		const medium = { name: "medium", description: "m".repeat(500), parameters: Type.Object({ a: Type.String() }) };
		const large = { name: "large", description: "l".repeat(1200), parameters: Type.Object({ a: Type.String() }) };
		const budget = measureAntigravityToolBudget([small, medium, large], 2_000);
		assert.equal(budget.toolCount, 3);
		assert.equal(budget.limitBytes, 2_000);
		assert.equal(budget.exceeded, budget.bytes > 2_000);
		assert.deepEqual(budget.largestTools.map(t => t.name), ["large", "medium", "small"]);
	});

	it("flags when default teacher tools + session tools exceed the safe Antigravity ceiling", () => {
		const dummy = { chatId: "c1", chatStore: { getChat: () => undefined } as never, jobStore: {} as never, spawn: () => {} };
		const baseTools = Object.values(createTeacherTools(dummy, { pdf: true }));
		const baseBudget = measureAntigravityToolBudget(baseTools);
		assert.equal(baseBudget.exceeded, false, `base teacher tools (${baseBudget.bytes} B) should stay under ${ANTIGRAVITY_MCP_TOOL_BUDGET_BYTES} B`);
		assert.equal(antigravityToolBudgetWarning(baseBudget), null);

		const withSessionTools = [
			...baseTools,
			createQuerySessionsTool(async () => { throw new Error("unused"); }),
			createGrepSessionsTool(async () => { throw new Error("unused"); }),
		];
		const fullBudget = measureAntigravityToolBudget(withSessionTools);
		assert.equal(fullBudget.exceeded, true, `teacher + session tools (${fullBudget.bytes} B) should exceed ${ANTIGRAVITY_MCP_TOOL_BUDGET_BYTES} B`);
		assert.equal(fullBudget.largestTools[0]?.name, "quiz");

		const warning = antigravityToolBudgetWarning(fullBudget);
		assert.ok(warning);
		assert.match(warning, /quiz/);
		assert.match(warning, /Session tools/);
	});

	it("returns null warning when budget is undefined or within limit", () => {
		assert.equal(antigravityToolBudgetWarning(undefined), null);
		assert.equal(antigravityToolBudgetWarning({
			bytes: 10_000,
			limitBytes: ANTIGRAVITY_MCP_TOOL_BUDGET_BYTES,
			toolCount: 10,
			exceeded: false,
			largestTools: [{ name: "quiz", bytes: 5_000 }],
		}), null);
	});
});
