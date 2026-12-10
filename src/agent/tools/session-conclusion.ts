import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { concludeSession } from "../../core/session-conclusion.ts";
import { serverExecute } from "../tool-execute.ts";
import type { PlanToolContext } from "./plan.ts";

const inputSchema = Type.Object({
	summary: Type.String({ minLength: 1, description: "Briefly summarize what was covered and what remains untaught." }),
	skippedNodeIds: Type.Optional(
		Type.Array(Type.String(), {
			description: "Untouched plan node ids when stopping early. Omit if the learner explicitly asks to mark all topics covered.",
		}),
	),
});

export function sessionConclusionTool(ctx: PlanToolContext): Record<string, AgentTool<any>> {
	return {
		conclude_session: {
			name: "conclude_session",
			label: "conclude_session",
			description:
				"Conclude the teaching session when the plan's sink has been taught and checked, or the learner asks to stop, wrap up, or mark all topics covered. Call this tool rather than claiming completion in prose. Refused with an unresolved question or an existing conclusion. Use skippedNodeIds for untouched topics when stopping early, unless the learner insists all are covered. The learner can keep chatting afterward.",
			parameters: inputSchema,
			execute: serverExecute("conclude_session", inputSchema, async (input) => {
				const result = concludeSession(ctx.chatStore, ctx.chatId, "teacher", input);
				return result.ok ? { text: "Session complete. The conclusion is saved.", details: result } : result;
			}),
		},
	};
}
