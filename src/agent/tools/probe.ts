import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import { PROBE_DONE_ACK_TEXT } from "../../core/contracts.ts";
import { probeDoneInputSchema } from "../../core/tool-schemas.ts";
import { hasProbeDone, type LhMessage } from "../../core/native-messages.ts";
import { hasUnresolvedQuestion } from "../../core/question-calls.ts";
import type { ChatStore } from "../../core/ports.ts";
import { buildProbeHandoffSteer, type SteerMessage } from "../../core/contracts.ts";

export interface ProbeDoneContext {
	chatId: string;
	chatStore: ChatStore;
	// Injected so this module never imports the server.
	deliver: (steer: SteerMessage) => void;
}

function probeConcluded(messages: readonly LhMessage[]): boolean {
	return hasProbeDone(messages);
}

// The assessment is the tool input itself. Success queues a steer that starts the teacher's first
// turn as soon as the prober's ends; from the first successful result on, requests build the teacher.
export function probeDoneTool(ctx: ProbeDoneContext): Record<string, AgentTool<any>> {
	return {
		probe_done: {
			name: "probe_done",
			label: "probe_done",
			description:
				"Conclude the probing phase and hand off to the teaching phase. Call this ONCE, when the learner's " +
				"goal is clear and the evidence about their understanding is sufficient to choose a starting point and " +
				"plan a path. A topic request alone isn't that evidence. The input IS the learner assessment: for the " +
				"strands the lesson depends on, report what the learner can reason from, how they connect the ideas, " +
				"where their reasoning ran out, and what still needs checking. Report bounds supported by the evidence; " +
				"don't force a miss once the learner has demonstrated what the lesson needs. The assessment streams to the learner live and " +
				"becomes the handoff artifact the teacher plans from. Refused while a question is still open, and after " +
				"the probe is already concluded. After it succeeds, say your closing sentence and end your turn.",
			// Same schema the UI parses with, so anything accepted here renders.
			parameters: probeDoneInputSchema,
			execute: serverExecute("probe_done", probeDoneInputSchema, async (input) => {
				const record = ctx.chatStore.getChat(ctx.chatId);
				if (!record) return { ok: false, error: `Chat not found: ${ctx.chatId}` };

				if (hasUnresolvedQuestion(record.messages)) {
					return {
						ok: false,
						error:
							"A question is still open — resolve it (or let him answer) before concluding the probe. " +
							"probe_done only fires with no question outstanding.",
					};
				}
				if (probeConcluded(record.messages)) {
					return { ok: false, error: "The probe is already concluded — probe_done fires exactly once." };
				}
				try {
					ctx.deliver(buildProbeHandoffSteer(ctx.chatId));
				} catch (err) {
					console.error(`[chat ${ctx.chatId}] probe handoff queueing failed:`, err);
					// Not fatal: the next client message builds the teacher from the transcript anyway.
				}
				// The assessment already lives in the call's arguments, so the model gets a fixed ack, not an echo.
				return {
					text: PROBE_DONE_ACK_TEXT,
					details: { ok: true },
				};
			}),
		},
	};
}
