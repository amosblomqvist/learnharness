import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AgentEvent } from "@earendil-works/pi-agent-core";
import { ToolCallIdUniquifier, collectToolCallIds } from "../src/server/pi/call-ids.ts";

/**
 * THE LACAN INCIDENT (owner-approved fix, 2026-10-04): DeepSeek (via
 * OpenRouter) returns tool-call ids that reset every response — a
 * one-call-per-turn session names EVERY call `call_0`. The uniquifier sits
 * at the wire boundary (runPiTurn): colliding ids remint once, and the
 * same minting applies at settlement, so wire + record + next-turn context
 * agree. These pins drive it as a pure unit: event sequences in, remapped
 * events and settled messages out.
 *
 * REFERENCE-IDENTITY CONTRACT: streaming messages carry no ids (stamped
 * at persist), so tables key by object identity — the message_end object
 * is the object agent.state.messages holds (verified against
 * pi-agent-core). The pins hold references the same way.
 */

const assistantMsg = (id: string, callIds: string[]): any => ({
	id,
	role: "assistant",
	content: callIds.map((cid) => ({ type: "toolCall", id: cid, name: "quiz", arguments: {} })),
});
const toolResultMsg = (callId: string): any => ({
	id: `r_${callId}`,
	role: "toolResult",
	toolCallId: callId,
	content: [],
	details: { kind: "quiz" },
});
const asEvent = (e: unknown): AgentEvent => e as AgentEvent;
const firstCallId = (e: AgentEvent): string => (e as any).message.content[0].id;

describe("ToolCallIdUniquifier", () => {
	it("unique ids pass through verbatim — the wire stays honest when the provider is", () => {
		const u = new ToolCallIdUniquifier(["call_9"]);
		const e = u.event(asEvent({ type: "message_end", message: assistantMsg("m1", ["toolu_abc"]) }));
		assert.equal(firstCallId(e), "toolu_abc");
	});

	it("a colliding id mints `orig~2` — on the message, the execution events, and the settle, identically", () => {
		const u = new ToolCallIdUniquifier(["call_0"]);
		const m1 = assistantMsg("m1", ["call_0"]);
		// the streaming shape: start/update/end — same logical message
		for (const t of ["message_start", "message_update", "message_end"]) {
			const e = u.event(asEvent({ type: t, message: m1 }));
			assert.equal(firstCallId(e), "call_0~2", `${t} shows the mint`);
		}
		const exec = u.event(asEvent({ type: "tool_execution_end", toolCallId: "call_0", toolName: "quiz", result: null, isError: false })) as { toolCallId: string };
		assert.equal(exec.toolCallId, "call_0~2");
		// settle: the SAME mint, paired call + result (m1 is the state object)
		const settled = u.remapSettled([m1, toolResultMsg("call_0")]) as Array<{
			role: string;
			content?: Array<{ id: string }>;
			toolCallId?: string;
		}>;
		assert.equal(settled[0]!.content![0]!.id, "call_0~2");
		assert.equal(settled[1]!.toolCallId, "call_0~2");
	});

	it("the same id in a SECOND message of the turn (a retry step) gets its own mint", () => {
		const u = new ToolCallIdUniquifier(["call_0"]);
		const m1 = assistantMsg("m1", ["call_0"]);
		const m2 = assistantMsg("m2", ["call_0"]);
		u.event(asEvent({ type: "message_end", message: m1 }));
		// message_start opens the second message's epoch (the loop's shape)
		u.event(asEvent({ type: "message_start", message: assistantMsg("m2", []) }));
		assert.equal(firstCallId(u.event(asEvent({ type: "message_end", message: m2 }))), "call_0~3");
		// each result pairs with ITS message's call (the scope walk)
		const settled = u.remapSettled([m1, toolResultMsg("call_0"), m2, toolResultMsg("call_0")]) as Array<{
			role: string;
			content?: Array<{ id: string }>;
			toolCallId?: string;
		}>;
		assert.equal(settled[0]!.content![0]!.id, "call_0~2");
		assert.equal(settled[1]!.toolCallId, "call_0~2");
		assert.equal(settled[2]!.content![0]!.id, "call_0~3");
		assert.equal(settled[3]!.toolCallId, "call_0~3");
	});

	it("mint candidates skip ids already used (a provider that counts globally can't be ambushed)", () => {
		const u = new ToolCallIdUniquifier(["call_0", "call_0~2"]);
		assert.equal(firstCallId(u.event(asEvent({ type: "message_end", message: assistantMsg("m1", ["call_0"]) }))), "call_0~3");
	});

	it("parallel calls in one message keep their distinct provider ids unless they collide", () => {
		const u = new ToolCallIdUniquifier(["call_1"]);
		const e = u.event(asEvent({ type: "message_end", message: assistantMsg("m1", ["call_0", "call_1"]) })) as unknown as {
			message: { content: Array<{ id: string }> };
		};
		assert.equal(e.message.content[0]!.id, "call_0", "non-colliding sibling untouched");
		assert.equal(e.message.content[1]!.id, "call_1~2", "colliding sibling minted");
	});

	it("agent_end carries the full state: prior-turn history verbatim, this turn remapped", () => {
		const priorTurn = [assistantMsg("m0", ["call_0"]), toolResultMsg("call_0")]; // legacy dupes in the record
		// seeded exactly as chat-handler seeds it: the record's ids
		const u = new ToolCallIdUniquifier(collectToolCallIds(priorTurn));
		const m1 = assistantMsg("m1", ["call_0"]);
		u.event(asEvent({ type: "message_end", message: m1 }));
		const e = u.event(asEvent({ type: "agent_end", messages: [...priorTurn, m1, toolResultMsg("call_0")] })) as unknown as {
			messages: Array<{ id?: string; role: string; content?: Array<{ id: string }>; toolCallId?: string }>;
		};
		// history is NEVER rewritten (its dupes heal at the fold, view.ts)
		assert.equal(e.messages[0]!.content![0]!.id, "call_0");
		assert.equal(e.messages[1]!.toolCallId, "call_0");
		// this turn's pair is the mint
		assert.equal(e.messages[2]!.content![0]!.id, "call_0~2");
		assert.equal(e.messages[3]!.toolCallId, "call_0~2");
	});

	it("turn_end remaps its message and toolResults together", () => {
		const u = new ToolCallIdUniquifier(["call_0"]);
		const m1 = assistantMsg("m1", ["call_0"]);
		u.event(asEvent({ type: "message_end", message: m1 }));
		const e = u.event(asEvent({ type: "turn_end", message: m1, toolResults: [toolResultMsg("call_0")] })) as unknown as {
			message: { content: Array<{ id: string }> };
			toolResults: Array<{ toolCallId: string }>;
		};
		assert.equal(e.message.content[0]!.id, "call_0~2");
		assert.equal(e.toolResults[0]!.toolCallId, "call_0~2");
	});

	it("non-message events pass through untouched", () => {
		const u = new ToolCallIdUniquifier([]);
		assert.deepEqual(u.event({ type: "agent_start" }), { type: "agent_start" });
	});

	it("same-turn colliding conclude + non-colliding amend_conclude across steps remaps targetConcludeCallId across tool_execution_end, turn_end, and remapSettled", () => {
		const u = new ToolCallIdUniquifier(["call_0"]);
		const m1: any = {
			id: "m1",
			role: "assistant",
			content: [{ type: "toolCall", id: "call_0", name: "conclude", arguments: { outcome: "solvedWithHints" } }],
		};
		const r1: any = {
			id: "r1",
			role: "toolResult",
			toolCallId: "call_0",
			toolName: "conclude",
			content: [],
			details: null,
			isError: false,
		};
		const m2: any = {
			id: "m2",
			role: "assistant",
			content: [{ type: "toolCall", id: "call_1", name: "amend_conclude", arguments: { outcome: "solved" } }],
		};
		const r2: any = {
			id: "r2",
			role: "toolResult",
			toolCallId: "call_1",
			toolName: "amend_conclude",
			content: [],
			details: { targetConcludeCallId: "call_0" },
			isError: false,
		};

		u.event(asEvent({ type: "message_start", message: { role: "assistant", content: [] } }));
		u.event(asEvent({ type: "message_end", message: m1 }));
		const exec1 = u.event(asEvent({ type: "tool_execution_end", toolCallId: "call_0", toolName: "conclude", result: { content: [], details: null }, isError: false })) as any;
		assert.equal(exec1.toolCallId, "call_0~2");
		u.event(asEvent({ type: "turn_end", message: m1, toolResults: [r1] }));

		u.event(asEvent({ type: "message_start", message: { role: "assistant", content: [] } }));
		u.event(asEvent({ type: "message_end", message: m2 }));
		const exec2 = u.event(asEvent({
			type: "tool_execution_end",
			toolCallId: "call_1",
			toolName: "amend_conclude",
			result: { content: [], details: { targetConcludeCallId: "call_0" } },
			isError: false,
		})) as any;
		assert.equal(exec2.toolCallId, "call_1", "amend_conclude own id did not collide");
		assert.equal(exec2.result.details.targetConcludeCallId, "call_0~2", "tool_execution_end remapped targetConcludeCallId");

		const turn2 = u.event(asEvent({ type: "turn_end", message: m2, toolResults: [r2] })) as any;
		assert.equal(turn2.toolResults[0].toolCallId, "call_1");
		assert.equal(turn2.toolResults[0].details.targetConcludeCallId, "call_0~2", "turn_end remapped targetConcludeCallId");

		const settled = u.remapSettled([m1, r1, m2, r2]) as any[];
		assert.equal(settled[0].content[0].id, "call_0~2");
		assert.equal(settled[1].toolCallId, "call_0~2");
		assert.equal(settled[2].content[0].id, "call_1");
		assert.equal(settled[3].toolCallId, "call_1");
		assert.equal(settled[3].details.targetConcludeCallId, "call_0~2", "remapSettled remapped targetConcludeCallId");
	});

	it("same-step [conclude(colliding), amend_conclude(non-colliding), problem] preserves remapped targetConcludeCallId on turn_end and remapSettled", () => {
		const u = new ToolCallIdUniquifier(["call_0"]);
		const m1: any = {
			id: "m1",
			role: "assistant",
			content: [
				{ type: "toolCall", id: "call_0", name: "conclude", arguments: { outcome: "solvedWithHints" } },
				{ type: "toolCall", id: "call_1", name: "amend_conclude", arguments: { outcome: "solved" } },
				{ type: "toolCall", id: "call_2", name: "problem", arguments: { statement: "Next" } },
			],
		};
		const rConclude: any = { id: "r0", role: "toolResult", toolCallId: "call_0", toolName: "conclude", content: [], details: null, isError: false };
		const rAmend: any = { id: "r1", role: "toolResult", toolCallId: "call_1", toolName: "amend_conclude", content: [], details: { targetConcludeCallId: "call_0" }, isError: false };
		const rProblem: any = { id: "r2", role: "toolResult", toolCallId: "call_2", toolName: "problem", content: [], details: null, isError: false };

		u.event(asEvent({ type: "message_start", message: { role: "assistant", content: [] } }));
		u.event(asEvent({ type: "message_end", message: m1 }));
		u.event(asEvent({ type: "tool_execution_end", toolCallId: "call_0", toolName: "conclude", result: { content: [], details: null }, isError: false }));
		const execAmend = u.event(asEvent({
			type: "tool_execution_end",
			toolCallId: "call_1",
			toolName: "amend_conclude",
			result: { content: [], details: { targetConcludeCallId: "call_0" } },
			isError: false,
		})) as any;
		assert.equal(execAmend.result.details.targetConcludeCallId, "call_0~2");
		// Clean problem pose clears live lastConcludeRemap before turn_end fires
		u.event(asEvent({ type: "tool_execution_end", toolCallId: "call_2", toolName: "problem", result: { content: [], details: null }, isError: false }));

		// turn_end must replay from stepStartConcludeRemap so rAmend STILL gets remapped to call_0~2
		const turnEnd = u.event(asEvent({ type: "turn_end", message: m1, toolResults: [rConclude, rAmend, rProblem] })) as any;
		assert.equal(turnEnd.toolResults[0].toolCallId, "call_0~2");
		assert.equal(turnEnd.toolResults[1].toolCallId, "call_1");
		assert.equal(turnEnd.toolResults[1].details.targetConcludeCallId, "call_0~2", "turn_end preserves remapped targetConcludeCallId despite trailing problem pose");
		assert.equal(turnEnd.toolResults[2].toolCallId, "call_2");

		const settled = u.remapSettled([m1, rConclude, rAmend, rProblem]) as any[];
		assert.equal(settled[2].details.targetConcludeCallId, "call_0~2");
	});

	it("2-step turn: colliding conclude in step 1 -> [amend_conclude, problem] batch in step 2 preserves remapped targetConcludeCallId on turn_end via stepStartConcludeRemap", () => {
		const u = new ToolCallIdUniquifier(["call_0"]);
		const m1: any = {
			id: "m1",
			role: "assistant",
			content: [{ type: "toolCall", id: "call_0", name: "conclude", arguments: { outcome: "solvedWithHints" } }],
		};
		const rConclude: any = {
			id: "r0",
			role: "toolResult",
			toolCallId: "call_0",
			toolName: "conclude",
			content: [],
			details: null,
			isError: false,
		};
		const m2: any = {
			id: "m2",
			role: "assistant",
			content: [
				{ type: "toolCall", id: "call_1", name: "amend_conclude", arguments: { outcome: "solved" } },
				{ type: "toolCall", id: "call_2", name: "problem", arguments: { statement: "Next" } },
			],
		};
		const rAmend: any = {
			id: "r1",
			role: "toolResult",
			toolCallId: "call_1",
			toolName: "amend_conclude",
			content: [],
			details: { targetConcludeCallId: "call_0" },
			isError: false,
		};
		const rProblem: any = {
			id: "r2",
			role: "toolResult",
			toolCallId: "call_2",
			toolName: "problem",
			content: [],
			details: null,
			isError: false,
		};

		// Step 1: colliding conclude (call_0 -> call_0~2)
		u.event(asEvent({ type: "message_start", message: { role: "assistant", content: [] } }));
		u.event(asEvent({ type: "message_end", message: m1 }));
		u.event(asEvent({ type: "tool_execution_end", toolCallId: "call_0", toolName: "conclude", result: { content: [], details: null }, isError: false }));
		u.event(asEvent({ type: "turn_end", message: m1, toolResults: [rConclude] }));

		// Step 2: [amend_conclude(call_1), problem(call_2)] — tool_execution_end(problem) clears lastConcludeRemap BEFORE turn_end
		u.event(asEvent({ type: "message_start", message: { role: "assistant", content: [] } }));
		u.event(asEvent({ type: "message_end", message: m2 }));
		const execAmend = u.event(asEvent({
			type: "tool_execution_end",
			toolCallId: "call_1",
			toolName: "amend_conclude",
			result: { content: [], details: { targetConcludeCallId: "call_0" } },
			isError: false,
		})) as any;
		assert.equal(execAmend.result.details.targetConcludeCallId, "call_0~2");
		u.event(asEvent({ type: "tool_execution_end", toolCallId: "call_2", toolName: "problem", result: { content: [], details: null }, isError: false }));

		// turn_end must replay from stepStartConcludeRemap (captured at step 2 message_start)
		const turn2 = u.event(asEvent({ type: "turn_end", message: m2, toolResults: [rAmend, rProblem] })) as any;
		assert.equal(turn2.toolResults[0].toolCallId, "call_1");
		assert.equal(turn2.toolResults[0].details.targetConcludeCallId, "call_0~2", "step 2 turn_end preserves remapped targetConcludeCallId via stepStartConcludeRemap");

		const settled = u.remapSettled([m1, rConclude, m2, rAmend, rProblem]) as any[];
		assert.equal(settled[3].details.targetConcludeCallId, "call_0~2");
	});

	it("cross-turn amend_conclude targeting prior turn call_0 is left untouched; clean plugin pose clears remap on tool_execution_end, turn_end, and remapSettled; errored conclude does not poison target", () => {
		const priorConclude: any = {
			id: "m0",
			role: "assistant",
			content: [{ type: "toolCall", id: "call_0", name: "conclude", arguments: { outcome: "solvedWithHints" } }],
		};
		const priorConcludeRes: any = {
			id: "r0",
			role: "toolResult",
			toolCallId: "call_0",
			toolName: "conclude",
			content: [],
			details: null,
			isError: false,
		};
		const priorAmend: any = {
			id: "m0b",
			role: "assistant",
			content: [{ type: "toolCall", id: "call_prior_a", name: "amend_conclude", arguments: { outcome: "solved" } }],
		};
		const priorAmendRes: any = {
			id: "r0b",
			role: "toolResult",
			toolCallId: "call_prior_a",
			toolName: "amend_conclude",
			content: [],
			details: { targetConcludeCallId: "call_0" },
			isError: false,
		};

		const u = new ToolCallIdUniquifier(collectToolCallIds([priorConclude, priorConcludeRes, priorAmend, priorAmendRes]));
		const m1: any = {
			id: "m1",
			role: "assistant",
			content: [{ type: "toolCall", id: "call_new_a", name: "amend_conclude", arguments: { outcome: "solved" } }],
		};
		const r1: any = {
			id: "r1",
			role: "toolResult",
			toolCallId: "call_new_a",
			toolName: "amend_conclude",
			content: [],
			details: { targetConcludeCallId: "call_0" },
			isError: false,
		};

		u.event(asEvent({ type: "message_start", message: { role: "assistant", content: [] } }));
		u.event(asEvent({ type: "message_end", message: m1 }));
		const exec = u.event(asEvent({
			type: "tool_execution_end",
			toolCallId: "call_new_a",
			toolName: "amend_conclude",
			result: { content: [], details: { targetConcludeCallId: "call_0" } },
			isError: false,
		})) as any;
		assert.equal(exec.result.details.targetConcludeCallId, "call_0", "cross-turn target untouched");

		const settledCross = u.remapSettled([priorConclude, priorConcludeRes, priorAmend, priorAmendRes, m1, r1]) as any[];
		assert.equal(settledCross[3].details.targetConcludeCallId, "call_0");
		assert.equal(settledCross[5].details.targetConcludeCallId, "call_0");

		// Clean plugin pose mid-turn clears remap BEFORE turn_end (same-step [code_problem, amend_conclude]) AND in remapSettled
		const u2 = new ToolCallIdUniquifier(["call_0"]);
		const cMsg: any = {
			id: "mc",
			role: "assistant",
			content: [{ type: "toolCall", id: "call_0", name: "conclude", arguments: { outcome: "solved" } }],
		};
		const cRes: any = {
			id: "rc",
			role: "toolResult",
			toolCallId: "call_0",
			toolName: "conclude",
			content: [],
			details: null,
			isError: false,
		};
		const paMsg: any = {
			id: "mpa",
			role: "assistant",
			content: [
				{ type: "toolCall", id: "call_plug", name: "code_problem", arguments: { statement: "Code" } },
				{ type: "toolCall", id: "call_a", name: "amend_conclude", arguments: { outcome: "solved" } },
			],
		};
		const pluginDetails = {
			pluginProblem: {
				protocolVersion: 1,
				problemId: "prob1",
				pluginId: "demo-plugin",
				typeId: "code-problem",
				label: "Code problem",
				contractVersion: 1,
				input: { statement: "Code", mode: "recall", modelSolution: "sol", payload: { starter: "" } },
				problemSchema: {
					type: "object",
					properties: { starter: { type: "string" } },
					required: ["starter"],
					additionalProperties: false,
				},
				submissionSchema: {
					type: "object",
					properties: { code: { type: "string" } },
					required: ["code"],
					additionalProperties: false,
				},
				requiresSubmissionRefinement: false,
				requiresProcessing: false,
			},
		};
		const pRes: any = {
			id: "rp",
			role: "toolResult",
			toolCallId: "call_plug",
			toolName: "code_problem",
			content: [],
			details: pluginDetails,
			isError: false,
		};
		const aRes: any = {
			id: "ra",
			role: "toolResult",
			toolCallId: "call_a",
			toolName: "amend_conclude",
			content: [],
			details: { targetConcludeCallId: "call_0" },
			isError: false,
		};

		// Step 1: colliding conclude (call_0 -> call_0~2)
		u2.event(asEvent({ type: "message_start", message: { role: "assistant", content: [] } }));
		u2.event(asEvent({ type: "message_end", message: cMsg }));
		u2.event(asEvent({ type: "tool_execution_end", toolCallId: "call_0", toolName: "conclude", result: { content: [], details: null }, isError: false }));
		u2.event(asEvent({ type: "turn_end", message: cMsg, toolResults: [cRes] }));

		// Step 2: same-step [code_problem, amend_conclude] — tool_execution_end(code_problem) clears remap BEFORE turn_end
		u2.event(asEvent({ type: "message_start", message: { role: "assistant", content: [] } }));
		u2.event(asEvent({ type: "message_end", message: paMsg }));
		u2.event(asEvent({ type: "tool_execution_end", toolCallId: "call_plug", toolName: "code_problem", result: { content: [], details: pluginDetails }, isError: false }));
		const lateExec = u2.event(asEvent({
			type: "tool_execution_end",
			toolCallId: "call_a",
			toolName: "amend_conclude",
			result: { content: [], details: { targetConcludeCallId: "call_0" } },
			isError: false,
		})) as any;
		assert.equal(lateExec.result.details.targetConcludeCallId, "call_0", "tool_execution_end cleared remap on clean plugin pose before turn_end");

		const lateTurn = u2.event(asEvent({ type: "turn_end", message: paMsg, toolResults: [pRes, aRes] })) as any;
		assert.equal(lateTurn.toolResults[1].details.targetConcludeCallId, "call_0", "turn_end cleared remap on clean plugin pose");

		const settledPlugin = u2.remapSettled([cMsg, cRes, paMsg, pRes, aRes]) as any[];
		assert.equal(settledPlugin[4].details.targetConcludeCallId, "call_0", "remapSettled cleared remap on clean plugin pose");

		// Errored colliding conclude in current turn MUST NOT rewrite cross-turn amend_conclude targetConcludeCallId
		const u3 = new ToolCallIdUniquifier(["call_0"]);
		const errConcludeMsg: any = {
			id: "me1",
			role: "assistant",
			content: [{ type: "toolCall", id: "call_0", name: "conclude", arguments: { outcome: "solved" } }],
		};
		const errConcludeRes: any = {
			id: "re1",
			role: "toolResult",
			toolCallId: "call_0",
			toolName: "conclude",
			content: [],
			details: { tool: "conclude", problems: ["no active problem"] },
			isError: true,
		};
		const crossAmendMsg: any = {
			id: "me2",
			role: "assistant",
			content: [{ type: "toolCall", id: "call_a_err", name: "amend_conclude", arguments: { outcome: "solved" } }],
		};
		const crossAmendRes: any = {
			id: "re2",
			role: "toolResult",
			toolCallId: "call_a_err",
			toolName: "amend_conclude",
			content: [],
			details: { targetConcludeCallId: "call_0" },
			isError: false,
		};

		u3.event(asEvent({ type: "message_start", message: { role: "assistant", content: [] } }));
		u3.event(asEvent({ type: "message_end", message: errConcludeMsg }));
		u3.event(asEvent({ type: "tool_execution_end", toolCallId: "call_0", toolName: "conclude", result: { content: [], details: errConcludeRes.details }, isError: true }));
		u3.event(asEvent({ type: "turn_end", message: errConcludeMsg, toolResults: [errConcludeRes] }));

		u3.event(asEvent({ type: "message_start", message: { role: "assistant", content: [] } }));
		u3.event(asEvent({ type: "message_end", message: crossAmendMsg }));
		const execAfterErr = u3.event(asEvent({
			type: "tool_execution_end",
			toolCallId: "call_a_err",
			toolName: "amend_conclude",
			result: { content: [], details: { targetConcludeCallId: "call_0" } },
			isError: false,
		})) as any;
		assert.equal(execAfterErr.result.details.targetConcludeCallId, "call_0", "errored conclude did not rewrite tool_execution_end target");
		const turnAfterErr = u3.event(asEvent({ type: "turn_end", message: crossAmendMsg, toolResults: [crossAmendRes] })) as any;
		assert.equal(turnAfterErr.toolResults[0].details.targetConcludeCallId, "call_0", "errored conclude did not rewrite turn_end target");
		const settledAfterErr = u3.remapSettled([errConcludeMsg, errConcludeRes, crossAmendMsg, crossAmendRes]) as any[];
		assert.equal(settledAfterErr[3].details.targetConcludeCallId, "call_0", "errored conclude did not rewrite remapSettled target");
	});
});

describe("collectToolCallIds (the seen-set seed)", () => {
	it("gathers call ids and result ids from a record", () => {
		const ids = collectToolCallIds([
			{ id: "a", role: "user", content: "hi" },
			assistantMsg("m1", ["call_0", "toolu_x"]),
			toolResultMsg("call_0"),
			{ id: "m2", role: "assistant", content: [{ type: "text", text: "no calls" }] },
		]);
		assert.deepEqual(ids, ["call_0", "toolu_x", "call_0"]);
	});
});
