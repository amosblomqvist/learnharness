import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import { probeDoneInputSchema, PROBE_DONE_ACK_TEXT } from "../../core/contracts.ts";
import { hasUnresolvedQuestion, hasProbeDone, type LhMessage } from "../../core/native-messages.ts";
import type { ChatStore } from "../../core/ports.ts";
import type { SteerMessage } from "../../core/contracts.ts";

/** What the probe_done tool closes over. */
export interface ProbeDoneContext {
	chatId: string;
	/** The storage port (open-question + already-concluded checks). */
	chatStore: ChatStore;
	/** Optional handoff-steer deliverer bound by createProberAgent and invoked
	 *  by chat-handler onFinish strictly AFTER persistTurn commits. Never
	 *  called inside probe_done.execute itself (prevents premature handoffs or
	 *  deterministic steer_probe_<chatId> poisoning on persistence failure). */
	deliver?: (steer: SteerMessage) => void;
}

/** TURN-SCOPED GATE STATE (mirroring PracticeGate in practice.ts): the stored
 *  record freezes at the turn's write-ahead until persistTurn lands at turn
 *  end, so intra-turn batches ([probe, probe_done], [probe_done, probe],
 *  [probe_done, probe_done]) cannot observe each other on disk. Seeded ONCE
 *  from the record at turn construction and updated synchronously by
 *  prober question tools and probe_done (all sequential). */
export interface ProbeGate {
	questionOpen: boolean;
	probeConcluded: boolean;
}

/** Seed the turn's probe gate from durable record state. */
export function createProbeGate(ctx: Pick<ProbeDoneContext, "chatId"> & { chatStore?: ChatStore }): ProbeGate {
	const record = ctx.chatStore?.getChat(ctx.chatId);
	const messages = Array.isArray(record?.messages) ? record.messages : [];
	return {
		questionOpen: hasUnresolvedQuestion(messages),
		probeConcluded: hasProbeDone(messages),
	};
}

/** Does the transcript already carry a concluded probe (any state)?
 *  Wave B: the native scan (any probe_done tool call, any state) — same
 *  semantics the UIMessage part scan had. */
function probeConcluded(messages: readonly LhMessage[]): boolean {
	return hasProbeDone(messages);
}

/**
 * probe_done — the probe→planning seam (docs/archive/probe-teach-split.md §2).
 *
 * SERVER-SIDE. The prober concludes the probe by authoring the learner
 * assessment (the tool INPUT — it streams to the learner live and is
 * durable in the transcript as the tool part itself). Three outcomes:
 *
 *   ok:false + error — a question is still open ("resolve it first"), or
 *     the probe is already concluded. The refusal returns to the prober as
 *     a tool result; it fixes course and retries (the return-to-agent
 *     doctrine, same as nodeId validation).
 *   ok:true — the assessment is recorded, and the HANDOFF is queued: a
 *     steer through the wake pipeline that fires the teacher's first turn
 *     (plan authoring) the moment the prober's turn ends. Auto-wake is the
 *     user-decided trigger — the learner experiences assessment → plan as
 *     one continuous flow. CONTEXT-SLIM (owner, context diet 2026-10-09):
 *     the call's arguments already carry the assessment (durable, streamed
 *     live), so the agent sees the fixed PROBE_DONE_ACK_TEXT — never an
 *     echo. details = {ok:true} only.
 *
 * The first concluded probe_done (non-failed call plus matching successful
 * result) is also the construction seam: from that result on, every request
 * builds the TEACHER agent. Bare calls and refused results keep probing.
 */
export function probeDoneTool(
	ctx: ProbeDoneContext,
	gate: ProbeGate = createProbeGate(ctx),
): Record<string, AgentTool<any>> {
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
				"the probe is already concluded. Calling it cleanly ends your turn immediately and hands off to the teaching phase — do not send a duplicate closing summary.",
			// The core-owned schema (contracts/probe.ts) — the SAME schema the UI
			// parse seam (tool-parts.ts) runs, so boundary-valid ⇔ consumer-parseable.
			parameters: probeDoneInputSchema,
			executionMode: "sequential",
			execute: serverExecute("probe_done", probeDoneInputSchema, async () => {
				const record = ctx.chatStore.getChat(ctx.chatId);
				if (!record) return { ok: false, error: `Chat not found: ${ctx.chatId}` };

				if (gate.questionOpen || hasUnresolvedQuestion(record.messages)) {
					return {
						ok: false,
						error:
							"A question is still open — resolve it (or let him answer) before concluding the probe. " +
							"probe_done only fires with no question outstanding.",
					};
				}
				if (gate.probeConcluded || probeConcluded(record.messages)) {
					return { ok: false, error: "The probe is already concluded — probe_done fires exactly once." };
				}
				gate.probeConcluded = true;
				// Context diet (owner, 2026-10-09): the assessment lives ONCE — as
				// this call's arguments. content is the fixed ack (the agent never
				// sees an echo); details = {ok:true} for the record/UI — the
				// probe-done card reads the call's input, which it always preferred.
				// Handoff delivery runs in chat-handler onFinish strictly AFTER
				// persistTurn commits so persistence failures never fire premature
				// handoffs or poison deterministic steer_probe_<chatId>.
				return {
					text: PROBE_DONE_ACK_TEXT,
					details: { ok: true },
				};
			}),
		},
	};
}
