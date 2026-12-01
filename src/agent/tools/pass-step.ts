import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import { answeredExplainChecks } from "../../core/coverage.ts";
import type { PlanToolContext } from "./plan.ts";

const passStepInput = Type.Object({
	nodeId: Type.String({ minLength: 1, description: "The plan node id of the explain check the learner's answer passed." }),
});

/**
 * pass_step (owner, 2026-11-30): explain answers carry no verdict — the
 * teacher grades them in prose — so the teacher marks a passed one here.
 * A pass counts exactly like a correct quiz check for that step (core/
 * coverage.ts passedChecks): it claims the step's prose for the graph.
 * Allowed only for a nodeId with an answered explain check in the record
 * (the answer is saved before the turn that reads it starts). Free-recall
 * mechanics only; behind the plan guard like every teaching tool.
 */
export function passStepTool(ctx: PlanToolContext): AgentTool<any> {
	return {
		name: "pass_step",
		label: "pass_step",
		description:
			"Mark a plan step passed after the learner's answer to an explain check on that node shows he understands it. " +
			"Only for a nodeId with an answered explain check.",
		parameters: passStepInput,
		execute: serverExecute("pass_step", passStepInput, async ({ nodeId }) => {
			const record = ctx.chatStore.getChat(ctx.chatId);
			if (!record) return { ok: false, error: `Chat not found: ${ctx.chatId}` };
			if (!answeredExplainChecks(record.messages).has(nodeId)) {
				return { ok: false, error: `No answered explain check for "${nodeId}" — pass_step follows an explain answer on that node.` };
			}
			return { ok: true, nodeId };
		}),
	};
}
