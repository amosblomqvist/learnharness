/**
 * amend_conclude (Option D) — append-only verdict amendment + view/export/side-chat
 * fold, practice gate/tool validation, UI cards/popover and E2E multi-turn flow.
 */

import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	type AssistantMessage,
	type FauxResponseFactory,
	type FauxResponseStep,
	type ToolResultMessage,
	type TranscriptContext,
} from "@earendil-works/pi-ai";

import { renderWithInteractionLayers as renderToStaticMarkup } from "./interaction-layer-render.tsx";
import { installModalDom } from "./modal-dom.ts";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ConcludeCard, AmendConcludeCard } from "../components/practice-cards.tsx";
import { artifactTranscriptEntryKind } from "../components/artifacts/index.ts";
import { ToolPartRenderer, reservedToolRendererNames } from "../components/plugin-renderers.tsx";

import * as nativeMessages from "../src/core/native-messages.ts";
import type { LhMarkerMessage, LhMessage } from "../src/core/native-messages.ts";
import {
	activeProblemOf,
	concludedByDismissalPair,
	needsContinuation,
	newProblemDismissedMarker,
	newThinkingMessage,
	PRACTICE_CONCLUDE_TOOL,
	PRACTICE_PROBLEM_TOOL,
} from "../src/core/native-messages.ts";
import * as chatContracts from "../src/core/contracts/chat.ts";
import { toolActivityLabel } from "../src/core/pending.ts";
import { projectView, type LiveExecution, type LiveTurnState } from "../src/core/view.ts";
import { messageMarkdown, sessionMarkdown } from "../src/core/session-markdown.ts";
import { sideChatLessonDocument } from "../src/core/side-chat.ts";
import { readPluginProblemSnapshot, type PluginProblemSnapshot, type PluginSelectedProblemSnapshot } from "../src/core/plugin-problems.ts";
import type { SelectedPracticeCloseAck } from "../src/core/plugin-practice.ts";
import { applySessionKindToolDelta } from "../src/core/plugin-session-kinds.ts";
import { ToolCallIdUniquifier } from "../src/server/pi/call-ids.ts";
import { pluginConcludeTools } from "../src/agent/plugin-problem-tools.ts";
import { SelectedPracticeLedger } from "../src/agent/selected-practice.ts";
import { Type } from "typebox";
import type { ArtifactPartProps } from "../src/core";

import * as practiceToolsMod from "../src/agent/tools/practice.ts";
import {
	admitPracticeProblem,
	concludeTool,
	createPracticeGate,
	practiceTools,
	problemTool,
} from "../src/agent/tools/practice.ts";
import { CONVERSATION_TOOL_NAMES, createPracticeAgent } from "../src/agent/teacher-agent.ts";
import type { PiEngine } from "../src/agent/models.ts";
import { handleChatRequest } from "../src/server/chat-handler.ts";
import { runningTurn } from "../src/server/turn-runs.ts";
import { chatStore } from "../src/store/chats.ts";
import { PATHS } from "../config.ts";

process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";

const STAMPS = {
	api: "faux",
	provider: "test",
	model: "test-model",
	usage: {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	},
	stopReason: "toolUse",
} as const;

let seq = 1;
const nextId = (prefix: string) => `${prefix}_${seq++}`;

function assistantCalls(
	calls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>,
	opts: { id?: string; stopReason?: AssistantMessage["stopReason"]; timestamp?: number } = {},
): LhMessage & AssistantMessage {
	return {
		id: opts.id ?? nextId("msg_a"),
		role: "assistant",
		content: calls.map((c) => ({ type: "toolCall" as const, id: c.id, name: c.name, arguments: c.arguments as never })),
		timestamp: opts.timestamp ?? seq * 100,
		...STAMPS,
		stopReason: opts.stopReason ?? "toolUse",
	};
}

function toolResult(
	toolCallId: string,
	toolName: string,
	opts: { isError?: boolean; details?: unknown; text?: string; timestamp?: number } = {},
): LhMessage & ToolResultMessage {
	return {
		id: nextId("msg_r"),
		role: "toolResult",
		toolCallId,
		toolName,
		content: [{ type: "text", text: opts.text ?? "ok" }],
		details: (opts.details ?? null) as never,
		isError: opts.isError ?? false,
		timestamp: opts.timestamp ?? seq * 100,
	};
}

function marker(customType: LhMarkerMessage["customType"], details: unknown = {}): LhMarkerMessage {
	return {
		id: nextId("msg_m"),
		role: "custom",
		customType,
		content: "",
		display: true,
		details,
		timestamp: seq * 100,
	};
}

const POSE_ARGS = {
	statement: "Prove every finite group of prime order is cyclic.",
	mode: "recall",
	target: ["group-order"],
	modelSolution: "Any non-identity element generates a subgroup of order p by Lagrange's theorem.",
};

const CONCLUDE_HINTS_ARGS = {
	outcome: "solvedWithHints",
	verdict: "Needed R1 hint to invoke Lagrange's theorem.",
	rung: "R1",
	missClass: "cue",
	retest: true,
};

const AMEND_SOLVED_ARGS = {
	outcome: "solved",
	verdict: "Pre-conclude submission already used Lagrange's theorem cleanly.",
	rung: null,
	missClass: null,
	retest: false,
	reason: "Learner's pre-conclude trace stated the subgroup order divides prime p without hints.",
};

function pluginPoseMessages(callId: string, problemId = "plug_prob_1"): LhMessage[] {
	const rawSnapshot: PluginProblemSnapshot = {
		protocolVersion: 1,
		problemId,
		pluginId: "demo-plugin",
		typeId: "code-problem",
		label: "Code problem",
		contractVersion: 1,
		input: {
			statement: "Write a sum helper.",
			mode: "recall",
			modelSolution: "return a + b;",
			payload: { starter: "" },
		},
		problemSchema: {
			type: "object",
			properties: { starter: { type: "string" } },
			required: ["starter"],
			additionalProperties: false,
		} as never,
		submissionSchema: {
			type: "object",
			properties: { code: { type: "string" } },
			required: ["code"],
			additionalProperties: false,
		} as never,
		requiresSubmissionRefinement: false,
		requiresProcessing: false,
	};
	const snapshot = readPluginProblemSnapshot(rawSnapshot);
	assert.ok(snapshot, "fixture must produce a valid PluginProblemSnapshot");
	return [
		assistantCalls([{ id: callId, name: "code_problem", arguments: { statement: "Write a sum helper." } }]),
		toolResult(callId, "code_problem", { details: { pluginProblem: snapshot } }),
	];
}

function concludedHistory(concludeId = "call_c1", problemId = "call_p1"): LhMessage[] {
	return [
		assistantCalls([{ id: problemId, name: PRACTICE_PROBLEM_TOOL, arguments: POSE_ARGS }]),
		toolResult(problemId, PRACTICE_PROBLEM_TOOL),
		newThinkingMessage(problemId, "Any x != e generates a subgroup dividing p."),
		assistantCalls([{ id: concludeId, name: PRACTICE_CONCLUDE_TOOL, arguments: CONCLUDE_HINTS_ARGS }]),
		toolResult(concludeId, PRACTICE_CONCLUDE_TOOL),
	];
}

// ── 1. Unit: Native folds ────────────────────────────────────────────────────

describe("amend_conclude native folds", () => {
	it("exports PRACTICE_AMEND_CONCLUDE_TOOL and AMEND_CONCLUDE_ACK_TEXT", () => {
		assert.equal((nativeMessages as Record<string, unknown>).PRACTICE_AMEND_CONCLUDE_TOOL, "amend_conclude");
		assert.equal(typeof (chatContracts as Record<string, unknown>).AMEND_CONCLUDE_ACK_TEXT, "string");
		assert.match(String((chatContracts as Record<string, unknown>).AMEND_CONCLUDE_ACK_TEXT), /between-problems pause/i);
	});

	it("amendableConcludeCallIdOf returns null for empty, active poses, dismissals, and errored/dangling concludes", () => {
		const amendable = (nativeMessages as Record<string, unknown>).amendableConcludeCallIdOf as (
			msgs: readonly LhMessage[],
		) => string | null;
		assert.equal(typeof amendable, "function");

		assert.equal(amendable([]), null, "empty history");

		// Active native problem
		assert.equal(
			amendable([
				assistantCalls([{ id: "p1", name: PRACTICE_PROBLEM_TOOL, arguments: POSE_ARGS }]),
				toolResult("p1", PRACTICE_PROBLEM_TOOL),
			]),
			null,
			"active native problem",
		);

		// Active plugin problem after an earlier conclude
		assert.equal(
			amendable([...concludedHistory("c1", "p1"), ...pluginPoseMessages("plug_p2")]),
			null,
			"active plugin problem seals earlier conclude",
		);

		// problem-dismissed marker seals earlier conclude
		assert.equal(
			amendable([...concludedHistory("c1", "p1"), newProblemDismissedMarker("p2")]),
			null,
			"problem-dismissed seals earlier conclude",
		);

		// Synthetic conclude(outcome: "dismissed") is never amendable and seals earlier concludes
		assert.equal(
			amendable([...concludedHistory("c1", "p1"), ...concludedByDismissalPair("p2")]),
			null,
			"synthetic dismissed conclude is never amendable",
		);

		// Errored conclude does not count
		assert.equal(
			amendable([
				assistantCalls([{ id: "p1", name: PRACTICE_PROBLEM_TOOL, arguments: POSE_ARGS }]),
				toolResult("p1", PRACTICE_PROBLEM_TOOL),
				assistantCalls([{ id: "c_err", name: PRACTICE_CONCLUDE_TOOL, arguments: CONCLUDE_HINTS_ARGS }]),
				toolResult("c_err", PRACTICE_CONCLUDE_TOOL, { isError: true }),
			]),
			null,
			"errored conclude",
		);

		// Dangling conclude (no toolResult) does not count
		assert.equal(
			amendable([
				assistantCalls([{ id: "p1", name: PRACTICE_PROBLEM_TOOL, arguments: POSE_ARGS }]),
				toolResult("p1", PRACTICE_PROBLEM_TOOL),
				assistantCalls([{ id: "c_dangling", name: PRACTICE_CONCLUDE_TOOL, arguments: CONCLUDE_HINTS_ARGS }]),
			]),
			null,
			"dangling conclude",
		);

		// Aborted/errored assistant conclude or unknown outcome does not count (aligned with concludeAmendmentsOf)
		for (const stopReason of ["aborted", "error"] as const) {
			assert.equal(
				amendable([
					assistantCalls([{ id: "p1", name: PRACTICE_PROBLEM_TOOL, arguments: POSE_ARGS }]),
					toolResult("p1", PRACTICE_PROBLEM_TOOL),
					assistantCalls([{ id: `c_${stopReason}`, name: PRACTICE_CONCLUDE_TOOL, arguments: CONCLUDE_HINTS_ARGS }], {
						stopReason,
					}),
					toolResult(`c_${stopReason}`, PRACTICE_CONCLUDE_TOOL),
				]),
				null,
				`conclude with stopReason=${stopReason} is not amendable`,
			);
		}
		assert.equal(
			amendable([
				assistantCalls([{ id: "p1", name: PRACTICE_PROBLEM_TOOL, arguments: POSE_ARGS }]),
				toolResult("p1", PRACTICE_PROBLEM_TOOL),
				assistantCalls([
					{ id: "c_bogus", name: PRACTICE_CONCLUDE_TOOL, arguments: { ...CONCLUDE_HINTS_ARGS, outcome: "unknown" } },
				]),
				toolResult("c_bogus", PRACTICE_CONCLUDE_TOOL),
			]),
			null,
			"conclude with unknown outcome is not amendable",
		);
	});

	it("amendableConcludeCallIdOf returns newest clean conclude across pause activity and prior amendments", () => {
		const amendable = (nativeMessages as Record<string, unknown>).amendableConcludeCallIdOf as (
			msgs: readonly LhMessage[],
		) => string | null;
		const msgs: LhMessage[] = [
			...concludedHistory("c1", "p1"),
			marker("side-question"),
			marker("compaction"),
			marker("practice-next"),
			// Errored problem pose does NOT seal the window
			assistantCalls([{ id: "p_bad", name: PRACTICE_PROBLEM_TOOL, arguments: { statement: "" } }]),
			toolResult("p_bad", PRACTICE_PROBLEM_TOOL, { isError: true }),
			// Prior clean amend_conclude keeps the window open
			assistantCalls([{ id: "a1", name: "amend_conclude", arguments: AMEND_SOLVED_ARGS }]),
			toolResult("a1", "amend_conclude", { details: { targetConcludeCallId: "c1" } }),
		];
		assert.equal(amendable(msgs), "c1");

		// A subsequent clean native pose seals it
		const afterNewPose: LhMessage[] = [
			...msgs,
			assistantCalls([{ id: "p2", name: PRACTICE_PROBLEM_TOOL, arguments: POSE_ARGS }]),
			toolResult("p2", PRACTICE_PROBLEM_TOOL),
		];
		assert.equal(amendable(afterNewPose), null);
	});

	it("concludeAmendmentsOf folds clean amendments, ignores invalid/errored/dismissed/orphan targets, tracks latest + count, and honors liveExecutions", () => {
		const concludeAmendmentsOf = (nativeMessages as Record<string, unknown>).concludeAmendmentsOf as (
			msgs: readonly LhMessage[],
			live?: ReadonlyMap<string, { isError: boolean; output?: unknown }>,
		) => Map<string, nativeMessages.ConcludeAmendment>;
		assert.equal(typeof concludeAmendmentsOf, "function");

		const [dismissAssistant, dismissResult] = concludedByDismissalPair("p_dismiss");
		const dismissCallId = (dismissAssistant.content[0] as { id: string }).id;

		const msgs: LhMessage[] = [
			...concludedHistory("c1", "p1"),
			dismissAssistant,
			dismissResult,
			// Errored conclude
			assistantCalls([{ id: "c_err", name: PRACTICE_CONCLUDE_TOOL, arguments: CONCLUDE_HINTS_ARGS }]),
			toolResult("c_err", PRACTICE_CONCLUDE_TOOL, { isError: true }),
			// Aborted conclude
			assistantCalls([{ id: "c_abort", name: PRACTICE_CONCLUDE_TOOL, arguments: CONCLUDE_HINTS_ARGS }], {
				stopReason: "aborted",
			}),
			toolResult("c_abort", PRACTICE_CONCLUDE_TOOL),
			// Valid amendment #1 on c1
			assistantCalls([{ id: "a1", name: "amend_conclude", arguments: AMEND_SOLVED_ARGS }]),
			toolResult("a1", "amend_conclude", { details: { targetConcludeCallId: "c1" }, timestamp: 5000 }),
			// Ignored: isError: true
			assistantCalls([
				{
					id: "a_err",
					name: "amend_conclude",
					arguments: { ...AMEND_SOLVED_ARGS, outcome: "surrendered", retest: true },
				},
			]),
			toolResult("a_err", "amend_conclude", { isError: true, details: { targetConcludeCallId: "c1" } }),
			// Ignored: dangling call (no toolResult)
			assistantCalls([
				{
					id: "a_dangling",
					name: "amend_conclude",
					arguments: { ...AMEND_SOLVED_ARGS, outcome: "movedOn" },
				},
			]),
			// Ignored: missing targetConcludeCallId
			assistantCalls([{ id: "a_notarget", name: "amend_conclude", arguments: AMEND_SOLVED_ARGS }]),
			toolResult("a_notarget", "amend_conclude", { details: {} }),
			// Ignored: outcome "dismissed"
			assistantCalls([
				{ id: "a_bad_outcome", name: "amend_conclude", arguments: { ...AMEND_SOLVED_ARGS, outcome: "dismissed" } },
			]),
			toolResult("a_bad_outcome", "amend_conclude", { details: { targetConcludeCallId: "c1" } }),
			// Ignored: unknown outcome
			assistantCalls([
				{ id: "a_unknown_outcome", name: "amend_conclude", arguments: { ...AMEND_SOLVED_ARGS, outcome: "bogus" } },
			]),
			toolResult("a_unknown_outcome", "amend_conclude", { details: { targetConcludeCallId: "c1" } }),
			// Ignored: aborted assistant
			assistantCalls([{ id: "a_aborted", name: "amend_conclude", arguments: AMEND_SOLVED_ARGS }], {
				stopReason: "aborted",
			}),
			toolResult("a_aborted", "amend_conclude", { details: { targetConcludeCallId: "c1" } }),
			// Ignored: targeting dismissed conclude
			assistantCalls([{ id: "a_on_dismiss", name: "amend_conclude", arguments: AMEND_SOLVED_ARGS }]),
			toolResult("a_on_dismiss", "amend_conclude", { details: { targetConcludeCallId: dismissCallId } }),
			// Ignored: targeting errored conclude
			assistantCalls([{ id: "a_on_err", name: "amend_conclude", arguments: AMEND_SOLVED_ARGS }]),
			toolResult("a_on_err", "amend_conclude", { details: { targetConcludeCallId: "c_err" } }),
			// Ignored: targeting aborted conclude
			assistantCalls([{ id: "a_on_abort", name: "amend_conclude", arguments: AMEND_SOLVED_ARGS }]),
			toolResult("a_on_abort", "amend_conclude", { details: { targetConcludeCallId: "c_abort" } }),
			// Ignored: targeting non-existent conclude
			assistantCalls([{ id: "a_orphan", name: "amend_conclude", arguments: AMEND_SOLVED_ARGS }]),
			toolResult("a_orphan", "amend_conclude", { details: { targetConcludeCallId: "does_not_exist" } }),
			// Valid amendment #2 on c1 — latest wins, amendmentCount === 2
			assistantCalls([
				{
					id: "a2",
					name: "amend_conclude",
					arguments: {
						outcome: "solved",
						verdict: "Revised verdict after double-checking step 2.",
						rung: "R0",
						missClass: null,
						retest: false,
						reason: "  Step 2 was complete in pre-conclude notes.  ",
					},
				},
			]),
			toolResult("a2", "amend_conclude", { details: { targetConcludeCallId: "c1" }, timestamp: 9000 }),
		];

		const map = concludeAmendmentsOf(msgs);
		assert.equal(map.size, 1);
		const folded = map.get("c1")!;
		assert.ok(folded);
		assert.equal(folded.outcome, "solved");
		assert.equal(folded.verdict, "Revised verdict after double-checking step 2.");
		assert.equal(folded.rung, "R0");
		assert.equal(folded.missClass, null);
		assert.equal(folded.retest, false);
		assert.equal(folded.reason, "Step 2 was complete in pre-conclude notes.");
		assert.equal(folded.amendCallId, "a2");
		assert.equal(folded.targetConcludeCallId, "c1");
		assert.equal(folded.timestamp, 9000);
		assert.equal(folded.amendmentCount, 2);

		// Live executions fold mid-turn before turn_end arrives (and ignore errored liveExecutions)
		const liveMsgs: LhMessage[] = [
			assistantCalls([{ id: "p_live", name: PRACTICE_PROBLEM_TOOL, arguments: POSE_ARGS }]),
			toolResult("p_live", PRACTICE_PROBLEM_TOOL),
			assistantCalls([{ id: "c_live", name: PRACTICE_CONCLUDE_TOOL, arguments: CONCLUDE_HINTS_ARGS }]),
			assistantCalls([
				{ id: "a_live_ok", name: "amend_conclude", arguments: AMEND_SOLVED_ARGS },
				{
					id: "a_live_err",
					name: "amend_conclude",
					arguments: { ...AMEND_SOLVED_ARGS, outcome: "surrendered", retest: true },
				},
			]),
		];
		const liveExecs = new Map<string, { isError: boolean; output?: unknown }>([
			["c_live", { isError: false, output: null }],
			["a_live_ok", { isError: false, output: { targetConcludeCallId: "c_live" } }],
			["a_live_err", { isError: true, output: { targetConcludeCallId: "c_live" } }],
		]);
		const liveMap = concludeAmendmentsOf(liveMsgs, liveExecs);
		assert.equal(liveMap.size, 1);
		assert.equal(liveMap.get("c_live")?.outcome, "solved");
		assert.equal(liveMap.get("c_live")?.amendCallId, "a_live_ok");
		assert.equal(liveMap.get("c_live")?.amendmentCount, 1);
	});
});

// ── 2. Unit: Practice Tool & Gate ────────────────────────────────────────────

describe("amend_conclude practice tool & gate", () => {
	const ctxOf = (messages: LhMessage[]) => ({
		chatId: "c1",
		chatStore: { getChat: () => ({ messages, kind: "practice" }) },
	});

	it("createPracticeGate seeds lastConcludeCallId and keeps { problemActive: false } literals compatible", () => {
		const quiet = createPracticeGate(ctxOf([]));
		assert.equal(quiet.problemActive, false);
		assert.equal(quiet.lastConcludeCallId, null);

		const paused = createPracticeGate(ctxOf(concludedHistory("c_seed", "p_seed")));
		assert.equal(paused.problemActive, false);
		assert.equal(paused.lastConcludeCallId, "c_seed");

		const active = createPracticeGate(
			ctxOf([
				assistantCalls([{ id: "p_act", name: PRACTICE_PROBLEM_TOOL, arguments: POSE_ARGS }]),
				toolResult("p_act", PRACTICE_PROBLEM_TOOL),
			]),
		);
		assert.equal(active.problemActive, true);
		assert.equal(active.lastConcludeCallId, null);

		// Legacy literal without lastConcludeCallId compiles and works
		const legacyGate: practiceToolsMod.PracticeGate = { problemActive: false };
		assert.equal(legacyGate.problemActive, false);
	});

	it("validates gate state, reason, and conclude invariants; preserves/clears lastConcludeCallId accurately", async () => {
		const amendToolFactory = (practiceToolsMod as Record<string, unknown>).amendConcludeTool as (
			gate: practiceToolsMod.PracticeGate,
		) => {
			execute: (
				id: string,
				input: unknown,
			) => Promise<{ isError?: boolean; terminate?: boolean; content: Array<{ text?: string }>; details?: unknown }>;
		};
		assert.equal(typeof amendToolFactory, "function");

		// Reject when problemActive is true EVEN IF lastConcludeCallId is populated (problemActive guard fires first)
		const activeWithTargetGate: practiceToolsMod.PracticeGate = {
			problemActive: true,
			lastConcludeCallId: "c_prev",
		};
		const errActive = await amendToolFactory(activeWithTargetGate).execute("a1", AMEND_SOLVED_ARGS);
		assert.equal(errActive.isError, true);
		assert.match(errActive.content[0]?.text ?? "", /cannot amend while a problem is active/i);
		assert.match((errActive.details as { problems: string[] }).problems[0] ?? "", /cannot amend while a problem is active/i);

		// Reject when lastConcludeCallId is null or undefined
		const emptyGate: practiceToolsMod.PracticeGate = { problemActive: false };
		const errEmpty = await amendToolFactory(emptyGate).execute("a2", AMEND_SOLVED_ARGS);
		assert.equal(errEmpty.isError, true);
		assert.match(errEmpty.content[0]?.text ?? "", /no immediately preceding non-dismissed conclusion/i);

		// Clean conclude sets lastConcludeCallId = toolCallId
		const gate = createPracticeGate(
			ctxOf([
				assistantCalls([{ id: "p1", name: PRACTICE_PROBLEM_TOOL, arguments: POSE_ARGS }]),
				toolResult("p1", PRACTICE_PROBLEM_TOOL),
			]),
		);
		const conc = await concludeTool(gate).execute("call_conclude_42", CONCLUDE_HINTS_ARGS as never);
		assert.equal(conc.isError, undefined);
		assert.equal(gate.problemActive, false);
		assert.equal(gate.lastConcludeCallId, "call_conclude_42");

		// Rejected problem pose MUST NOT wipe lastConcludeCallId
		const badPose = await problemTool(gate, () => [{ id: "group-order", name: "Group order" }]).execute(
			"call_p_bad",
			{ ...POSE_ARGS, target: ["unknown-node"] } as never,
		);
		assert.equal(badPose.isError, true);
		assert.equal(gate.lastConcludeCallId, "call_conclude_42");

		// Validation failures on amend_conclude
		const amend = amendToolFactory(gate);
		for (const bad of [
			{ ...AMEND_SOLVED_ARGS, reason: "   " },
			{ ...AMEND_SOLVED_ARGS, outcome: "dismissed" },
			{ ...AMEND_SOLVED_ARGS, verdict: "  " },
			{ ...AMEND_SOLVED_ARGS, outcome: "solved", rung: "R2" },
			{ ...AMEND_SOLVED_ARGS, outcome: "solved", missClass: "structural", retest: true },
			{ ...AMEND_SOLVED_ARGS, outcome: "solvedWithHints", rung: "R3", retest: false },
			{ ...AMEND_SOLVED_ARGS, outcome: "surrendered", retest: false },
		]) {
			const res = await amend.execute("a_bad", bad);
			assert.equal(res.isError, true, `expected reject for ${JSON.stringify(bad)}`);
		}

		// Clean amend_conclude returns targetConcludeCallId, non-terminating, keeps pause & target intact
		const ok1 = await amend.execute("a_ok_1", AMEND_SOLVED_ARGS);
		assert.equal(ok1.isError, undefined);
		assert.equal(ok1.terminate, undefined);
		assert.deepEqual(ok1.details, { targetConcludeCallId: "call_conclude_42" });
		assert.equal(gate.problemActive, false);
		assert.equal(gate.lastConcludeCallId, "call_conclude_42");

		// Second amendment during same pause also succeeds
		const ok2 = await amend.execute("a_ok_2", { ...AMEND_SOLVED_ARGS, rung: "R0" });
		assert.equal(ok2.isError, undefined);
		assert.deepEqual(ok2.details, { targetConcludeCallId: "call_conclude_42" });

		// Clean pose (native or plugin via admitPracticeProblem) clears lastConcludeCallId
		const admitted = admitPracticeProblem(gate, {}, undefined, "code_problem");
		assert.equal("error" in admitted, false);
		assert.equal(gate.problemActive, true);
		assert.equal(gate.lastConcludeCallId, null);
	});

	it("registers amend_conclude in practiceTools, CONVERSATION_TOOL_NAMES, and toolActivityLabel", () => {
		const tools = practiceTools(ctxOf([]));
		assert.ok("amend_conclude" in tools, "practiceTools exposes amend_conclude");
		assert.ok((CONVERSATION_TOOL_NAMES as readonly string[]).includes("amend_conclude"));
		assert.equal(toolActivityLabel("amend_conclude"), "Amending verdict…");
	});
});

// ── 3. Unit: View, Markdown & Side-Chat ──────────────────────────────────────

describe("amend_conclude view, session-markdown & side-chat", () => {
	it("projectView attaches part.amendment onto matching conclude while keeping part.input intact", () => {
		const [dismissA, dismissR] = concludedByDismissalPair("p_dis");
		const msgs: LhMessage[] = [
			...concludedHistory("c_view", "p_view"),
			assistantCalls([{ id: "a_view", name: "amend_conclude", arguments: AMEND_SOLVED_ARGS }]),
			toolResult("a_view", "amend_conclude", { details: { targetConcludeCallId: "c_view" }, timestamp: 7000 }),
			dismissA,
			dismissR,
		];
		const view = projectView(msgs);
		const parts = view.flatMap((m) => m.parts);
		const concludePart = parts.find((p) => p.type === "tool-conclude" && p.toolCallId === "c_view");
		assert.ok(concludePart, "conclude part exists");
		assert.equal((concludePart.input as { outcome: string }).outcome, "solvedWithHints", "original input untouched");
		const amendment = concludePart.amendment as nativeMessages.ConcludeAmendment | undefined;
		assert.ok(amendment, "amendment folded onto conclude part");
		assert.equal(amendment.outcome, "solved");
		assert.equal(amendment.reason, AMEND_SOLVED_ARGS.reason);

		const dismissPart = parts.find(
			(p) => p.type === "tool-conclude" && p.toolCallId === (dismissA.content[0] as { id: string }).id,
		);
		assert.equal(dismissPart?.amendment, undefined);

		// Also folds mid-turn via live.executions
		const liveMsgs: LhMessage[] = [
			...concludedHistory("c_live2", "p_live2"),
			assistantCalls([{ id: "a_live2", name: "amend_conclude", arguments: AMEND_SOLVED_ARGS }], { id: "msg_live_a" }),
		];
		const live: LiveTurnState = {
			executions: new Map<string, LiveExecution>([
				["a_live2", { isError: false, output: { targetConcludeCallId: "c_live2" } }],
			]),
			inFlight: true,
			streamingIds: new Set(["msg_live_a"]),
		};
		const liveView = projectView(liveMsgs, live);
		const liveConclude = liveView.flatMap((m) => m.parts).find((p) => p.toolCallId === "c_live2");
		assert.equal((liveConclude?.amendment as nativeMessages.ConcludeAmendment | undefined)?.outcome, "solved");
	});

	it("sessionMarkdown, messageMarkdown fallback, and sideChatLessonDocument render amended verdict and suppress amend_conclude tool block", () => {
		const unamended = concludedHistory("c_unam", "p_unam");
		const unamendedMd = sessionMarkdown(unamended, { anchors: false });
		assert.match(unamendedMd, /\*\*Solved with hints\.\*\*/);
		assert.doesNotMatch(unamendedMd, /amended/i);

		const amended: LhMessage[] = [
			...concludedHistory("c_md", "p_md"),
			assistantCalls([{ id: "a_md", name: "amend_conclude", arguments: AMEND_SOLVED_ARGS }]),
			toolResult("a_md", "amend_conclude", { details: { targetConcludeCallId: "c_md" } }),
		];

		for (const learnerRecord of [false, true]) {
			const md = sessionMarkdown(amended, { anchors: false, learnerRecord });
			assert.match(md, /\*\*Solved \(amended\)\.\*\*/);
			assert.match(md, /Pre-conclude submission already used Lagrange's theorem cleanly\./);
			assert.match(md, /\*\(Amended: Learner's pre-conclude trace stated the subgroup order divides prime p without hints\.\)\*/);
			assert.match(md, /> \*\*Model solution\*\*/);
			assert.doesNotMatch(md, /### Tool/);
			assert.doesNotMatch(md, /amend_conclude result delivered/);
		}

		// Direct messageMarkdown without ctx.concludeAmendments still folds via fallback
		const concludeResultMsg = amended.find(
			(m) => m.role === "toolResult" && m.toolName === PRACTICE_CONCLUDE_TOOL,
		)!;
		const calls = new Map<string, { name: string; args: Record<string, unknown> | undefined }>([
			["c_md", { name: PRACTICE_CONCLUDE_TOOL, args: CONCLUDE_HINTS_ARGS }],
		]);
		const directMd = messageMarkdown(concludeResultMsg, concludeResultMsg.id, false, { messages: amended, calls });
		assert.ok(directMd);
		assert.match(directMd, /\*\*Solved \(amended\)\.\*\*/);

		// sideChatLessonDocument renders amended verdict and no amend_conclude noise
		const sideDoc = sideChatLessonDocument(amended);
		assert.match(sideDoc, /\*\*Solved \(amended\)\.\*\*/);
		assert.match(sideDoc, /Pre-conclude submission already used Lagrange's theorem cleanly\./);
		assert.doesNotMatch(sideDoc, /amend_conclude/);
	});
});

// ── 4. Component / UI ────────────────────────────────────────────────────────

describe("amend_conclude UI components", () => {
	it("reserves amend_conclude in reservedToolRendererNames and classifies AmendConcludeCard as problem", () => {
		assert.ok(reservedToolRendererNames().includes("amend_conclude"));
		assert.equal(artifactTranscriptEntryKind(AmendConcludeCard), "problem");
	});

	it("ConcludeCard shows effective verdict + Amended badge, and MetadataPopover displays original + reason + revisions", async () => {
		const amendment: nativeMessages.ConcludeAmendment = {
			outcome: "solved",
			verdict: "Clean unaided solution after re-reading trace.",
			rung: null,
			missClass: null,
			retest: false,
			reason: "Trace had the full argument before conclude.",
			amendCallId: "a_ui_2",
			targetConcludeCallId: "c_ui",
			timestamp: 1000,
			amendmentCount: 2,
		};

		const part: ArtifactPartProps["part"] = {
			type: "tool-conclude",
			state: "output-available",
			toolCallId: "c_ui",
			input: CONCLUDE_HINTS_ARGS,
			problemInput: { mode: "recall", target: ["group-order"] },
			reveal: POSE_ARGS.modelSolution,
			amendment,
		};

		const html = renderToStaticMarkup(<ConcludeCard part={part} />);
		const doc = parseHTML(html).document;
		assert.match(html, /Clean unaided solution after re-reading trace\./);
		assert.doesNotMatch(html, /Needed R1 hint/);
		assert.equal(doc.querySelector('[data-testid="conclude-amended"]')?.textContent, "Amended");
		assert.equal(doc.querySelector('[data-testid="conclude-amended"]')?.getAttribute("title"), amendment.reason);
		assert.equal(doc.querySelector('[data-testid="conclude-retest"]'), null);
		assert.equal(doc.querySelector('[data-testid="conclude-rung"]'), null);

		// Interactive MetadataPopover open check
		const dom = parseHTML("<html><body><div id='root'></div></body></html>");
		const values = {
			React,
			window: dom.window,
			document: dom.document,
			HTMLElement: dom.window.HTMLElement,
			Element: dom.window.Element,
			Event: dom.window.Event,
			IS_REACT_ACT_ENVIRONMENT: true,
			fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({ nodes: [] }) }),
		};
		const saved = new Map(Object.keys(values).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
		Object.assign(globalThis, values);
		const restore = installModalDom(dom);
		const { createRoot } = await import("react-dom/client");
		const root = createRoot(document.querySelector("#root")!);
		try {
			await act(async () => {
				root.render(
					<InteractionLayersProvider>
						<ConcludeCard part={part} />
					</InteractionLayersProvider>,
				);
			});
			const toggle = document.querySelector<HTMLButtonElement>('[data-testid="metadata-toggle"]')!;
			assert.ok(toggle);
			toggle.getBoundingClientRect = () => ({
				left: 16, top: 20, right: 100, bottom: 40, width: 84, height: 20, x: 16, y: 20, toJSON: () => ({}),
			});
			await act(async () => { toggle.click(); });
			const box = document.querySelector<HTMLElement>('[data-testid="metadata-box"]')!;
			assert.ok(box);
			const amendSection = box.querySelector<HTMLElement>('[data-testid="metadata-amendment"]')!;
			assert.ok(amendSection, "metadata-amendment block renders");
			assert.match(amendSection.textContent ?? "", /solvedWithHints/);
			assert.match(amendSection.textContent ?? "", /rung R1/);
			assert.match(amendSection.textContent ?? "", /Trace had the full argument before conclude\./);
			assert.match(amendSection.textContent ?? "", /Revisions/);
			assert.match(amendSection.textContent ?? "", /2/);
		} finally {
			await act(async () => { root.unmount(); });
			restore();
			for (const [k, d] of saved) {
				if (d) Object.defineProperty(globalThis, k, d);
				else Reflect.deleteProperty(globalThis, k);
			}
		}
	});

	it("AmendConcludeCard renders quiet 1-line audit on output-available and null on error/streaming/input-available; ToolPartRenderer shows LiveToolCard while streaming", () => {
		const okHtml = renderToStaticMarkup(
			<AmendConcludeCard
				part={{
					type: "tool-amend_conclude",
					state: "output-available",
					toolCallId: "a1",
					input: AMEND_SOLVED_ARGS,
				}}
			/>,
		);
		assert.match(okHtml, /data-testid="amend-conclude-card"/);
		assert.match(okHtml, /Verdict amended · Solved/);
		assert.doesNotMatch(okHtml, /\bmy-1\b/);

		for (const state of ["output-error", "input-available", "input-streaming"] as const) {
			const hidden = renderToStaticMarkup(
				<AmendConcludeCard
					part={{ type: "tool-amend_conclude", state, toolCallId: "a1", input: AMEND_SOLVED_ARGS }}
				/>,
			);
			assert.equal(hidden, "", `AmendConcludeCard must return null on state=${state}`);
		}

		// ToolPartRenderer intercepts input-streaming for built-in amend_conclude -> LiveToolCard
		const streamingHtml = renderToStaticMarkup(
			<ToolPartRenderer
				part={{
					type: "tool-amend_conclude",
					state: "input-streaming",
					toolCallId: "a_stream",
					input: AMEND_SOLVED_ARGS,
				}}
			/>,
		);
		assert.match(streamingHtml, /Amending verdict…/);
	});
});

// ── 5. Integration / E2E Flow ────────────────────────────────────────────────

const createdChats: string[] = [];
after(() => {
	for (const id of createdChats) {
		try {
			fs.unlinkSync(path.join(PATHS.chats, `${id}.json`));
		} catch {
			/* ignore */
		}
	}
});

describe("amend_conclude E2E practice flow (handleChatRequest)", () => {
	function post(chatId: string, input: unknown): Request {
		return new Request("http://test/api/chat", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ chatId, input }),
		});
	}

	async function drainTurn(req: Request, factory: Parameters<typeof handleChatRequest>[1]): Promise<string> {
		const cloned = req.clone();
		const ack = await handleChatRequest(req, factory);
		if (ack.status !== 200) assert.fail(`expected 200 ack, got ${ack.status}: ${await ack.text()}`);
		const { chatId } = (await cloned.json()) as { chatId: string };
		const handle = runningTurn(chatId);
		if (!handle) return "";
		return new Response(handle.subscribe()).text();
	}

	function scripted(steps: FauxResponseStep[]): PiEngine {
		const faux = createFauxCore({});
		const wrap = (step: FauxResponseStep) =>
			async (context: TranscriptContext): Promise<AssistantMessage> =>
				typeof step === "function"
					? await (step as FauxResponseFactory)(context, undefined, undefined as never, undefined as never)
					: step;
		faux.setResponses(steps.map(wrap));
		return { model: faux.getModel(), streamFn: faux.streamSimple };
	}

	it("pose -> thinking -> conclude(solvedWithHints) -> pushback -> amend_conclude(solved) -> next pose blocks old amend", async () => {
		const chat = chatStore.createChat("Test: amend_conclude e2e", "practice");
		chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
		createdChats.push(chat.id);

		const engine = scripted([
			// Turn 1: pose problem
			() => fauxAssistantMessage([fauxToolCall("problem", POSE_ARGS, { id: "call-p1" })], { stopReason: "toolUse" }),
			// Turn 2: conclude as solvedWithHints + closing note
			() =>
				fauxAssistantMessage([fauxToolCall("conclude", CONCLUDE_HINTS_ARGS, { id: "call-c1" })], {
					stopReason: "toolUse",
				}),
			() => fauxAssistantMessage([fauxText("Concluded with R1 hint.")]),
			// Turn 3: learner objects -> agent amends conclusion + closing note
			() =>
				fauxAssistantMessage([fauxToolCall("amend_conclude", AMEND_SOLVED_ARGS, { id: "call-a1" })], {
					stopReason: "toolUse",
				}),
			() => fauxAssistantMessage([fauxText("Verified your pre-conclude trace — verdict amended to solved.")]),
			// Turn 4: learner requests next problem -> agent poses new problem (seals old conclude)
			() =>
				fauxAssistantMessage([fauxToolCall("problem", { ...POSE_ARGS, statement: "Second problem." }, { id: "call-p2" })], {
					stopReason: "toolUse",
				}),
		]);
		const factory: Parameters<typeof handleChatRequest>[1] = (opts) =>
			createPracticeAgent({ chatId: chat.id, chatStore }, { engine, messages: opts.messages });

		await drainTurn(post(chat.id, { type: "text", text: "Practice group theory" }), factory);
		await drainTurn(
			post(chat.id, { type: "thinking", problemCallId: "call-p1", text: "|G|=p so every x!=e has order p." }),
			factory,
		);
		await drainTurn(
			post(chat.id, { type: "text", text: "Wait, I wrote the full subgroup-order proof before any hint!" }),
			factory,
		);

		const afterAmend = chatStore.getChat(chat.id)!.messages;
		const amendResult = afterAmend.find(
			(m): m is LhMessage & ToolResultMessage => m.role === "toolResult" && m.toolName === "amend_conclude",
		);
		assert.ok(amendResult, "amend_conclude toolResult persisted");
		assert.equal(amendResult.isError, false);
		assert.deepEqual(amendResult.details, { targetConcludeCallId: "call-c1" });
		assert.equal(activeProblemOf(afterAmend), null);
		assert.equal(needsContinuation(afterAmend), false);

		const concludeAmendmentsOf = (nativeMessages as Record<string, unknown>).concludeAmendmentsOf as (
			msgs: readonly LhMessage[],
		) => Map<string, nativeMessages.ConcludeAmendment>;
		const folded = concludeAmendmentsOf(afterAmend).get("call-c1");
		assert.ok(folded);
		assert.equal(folded.outcome, "solved");
		assert.equal(folded.retest, false);

		// Turn 4: next problem poses and blocks amending the older conclusion
		await drainTurn(post(chat.id, { type: "next" }), factory);
		const afterNextPose = chatStore.getChat(chat.id)!.messages;
		assert.equal(activeProblemOf(afterNextPose)?.toolCallId, "call-p2");
		const amendable = (nativeMessages as Record<string, unknown>).amendableConcludeCallIdOf as (
			msgs: readonly LhMessage[],
		) => string | null;
		assert.equal(amendable(afterNextPose), null);
	});
});

// ── 6. v2 Selected Practice Boundary Isolation (#1745 / #1763) ───────────────

describe("amend_conclude isolation across v2 selected plugin practice boundaries", () => {
	const selectedSnapshot = (problemId = "sel_prob_1"): PluginSelectedProblemSnapshot => ({
		protocolVersion: 2,
		problemId,
		pluginId: "fixture",
		typeId: "drill",
		label: "Selected drill",
		contractVersion: 1,
		input: { statement: "Solve the selected drill.", payload: { seed: 1 } },
		problemSchema: { type: "object", properties: { seed: { type: "number" } }, required: ["seed"] },
		submissionSchema: { type: "string" },
		requiresSubmissionRefinement: false,
		requiresProcessing: false,
		conclude: {
			typeId: "drill_close",
			contractVersion: 1,
			toolName: "drill_close",
			conclusionSchema: { type: "object", properties: { score: { type: "number" } }, required: ["score"] },
		},
	});

	function selectedPoseMessages(callId = "call_sel_1", problemId = "sel_prob_1") {
		const snapshot = selectedSnapshot(problemId);
		const occurrence = { messageId: `msg_sel_${callId}`, contentIndex: 0, toolCallId: callId, toolName: "drill_pose" };
		const assistant: LhMessage & AssistantMessage = {
			id: occurrence.messageId,
			role: "assistant",
			content: [{ type: "toolCall", id: callId, name: "drill_pose", arguments: snapshot.input as never }],
			timestamp: 100,
			...STAMPS,
		};
		const ack: LhMessage & ToolResultMessage = {
			id: `msg_sel_ack_${callId}`,
			role: "toolResult",
			toolCallId: callId,
			toolName: "drill_pose",
			content: [{ type: "text", text: "Problem posed." }],
			details: {},
			isError: false,
			timestamp: 101,
			lhPracticePose: { occurrence, snapshot },
		};
		return { snapshot, occurrence, messages: [assistant, ack] as LhMessage[] };
	}

	function selectedCloseMessages(
		pose: ReturnType<typeof selectedPoseMessages>,
		callId = "call_sel_close_1",
	): LhMessage[] {
		const closeOccurrence = {
			messageId: `msg_close_${callId}`,
			contentIndex: 0,
			toolCallId: callId,
			toolName: "drill_close",
		};
		const closeInput = { statement: "Closed selected drill.", payload: { score: 1 } };
		const closeAck: SelectedPracticeCloseAck = {
			protocolVersion: 1,
			problemId: pose.snapshot.problemId,
			problem: pose.occurrence,
			occurrence: closeOccurrence,
			pluginId: "fixture",
			typeId: "drill_close",
			contractVersion: 1,
			input: closeInput,
			attemptIds: [],
		};
		const assistant: LhMessage & AssistantMessage = {
			id: closeOccurrence.messageId,
			role: "assistant",
			content: [{ type: "toolCall", id: callId, name: "drill_close", arguments: closeInput }],
			timestamp: 110,
			...STAMPS,
		};
		const ack: LhMessage & ToolResultMessage = {
			id: `msg_close_ack_${callId}`,
			role: "toolResult",
			toolCallId: callId,
			toolName: "drill_close",
			content: [{ type: "text", text: "Concluded." }],
			details: {},
			isError: false,
			timestamp: 111,
			lhPracticeClose: closeAck,
		};
		return [assistant, ack];
	}

	it("never reaches past a v2 selected pose, selected dismissal, or paired v2 close to amend an older native conclude", async () => {
		const native1: LhMessage[] = [
			assistantCalls([{ id: "p1", name: PRACTICE_PROBLEM_TOOL, arguments: POSE_ARGS }]),
			toolResult("p1", PRACTICE_PROBLEM_TOOL),
			assistantCalls([{ id: "c1", name: PRACTICE_CONCLUDE_TOOL, arguments: CONCLUDE_HINTS_ARGS }]),
			toolResult("c1", PRACTICE_CONCLUDE_TOOL),
		];
		assert.equal(nativeMessages.amendableConcludeCallIdOf(native1), "c1");

		// 1. Active v2 selected pose blocks amending c1
		const sel = selectedPoseMessages("sel_p1", "sel_1");
		const withSelectedActive: LhMessage[] = [...native1, ...sel.messages];
		assert.equal(nativeMessages.amendableConcludeCallIdOf(withSelectedActive), null);

		// 2. Dismissed v2 selected problem stops backward scan — never reaches c1
		const dismissedSelected: LhMessage[] = [
			...withSelectedActive,
			{
				id: "msg_sel_dismiss_1",
				role: "custom",
				customType: "selected-practice-dismissed",
				content: "",
				display: false,
				details: { problemId: sel.snapshot.problemId, occurrence: sel.occurrence },
				timestamp: 105,
			},
		];
		assert.equal(nativeMessages.amendableConcludeCallIdOf(dismissedSelected), null);

		// 3. Closed v2 selected problem stops backward scan — never reaches c1
		const closedSelected: LhMessage[] = [...withSelectedActive, ...selectedCloseMessages(sel, "sel_c1")];
		assert.equal(nativeMessages.amendableConcludeCallIdOf(closedSelected), null);

		// Gate & amend_conclude tool refuse across all three boundaries
		for (const transcript of [withSelectedActive, dismissedSelected, closedSelected]) {
			const gate = createPracticeGate({
				chatId: "sel-boundary",
				chatStore: { getChat: () => ({ messages: transcript }) },
			});
			assert.equal(gate.lastConcludeCallId, null);
			const res = await practiceToolsMod.amendConcludeTool(gate).execute("a_bad", AMEND_SOLVED_ARGS as never);
			assert.equal(res.isError, true);
		}

		// 4. A LATER native problem + native conclude AFTER the closed selected problem IS amendable
		const afterLaterNative: LhMessage[] = [
			...closedSelected,
			assistantCalls([{ id: "p2", name: PRACTICE_PROBLEM_TOOL, arguments: POSE_ARGS }]),
			toolResult("p2", PRACTICE_PROBLEM_TOOL),
			assistantCalls([{ id: "c2", name: PRACTICE_CONCLUDE_TOOL, arguments: CONCLUDE_HINTS_ARGS }]),
			toolResult("c2", PRACTICE_CONCLUDE_TOOL),
		];
		assert.equal(nativeMessages.amendableConcludeCallIdOf(afterLaterNative), "c2");
	});

	it("clears gate.lastConcludeCallId in pluginConcludeTools and hides amend_conclude during active selected poses or native-off kinds", async () => {
		const sel = selectedPoseMessages("sel_p2", "sel_2");
		const gate = {
			problemActive: true,
			selected: { occurrence: sel.occurrence, snapshot: sel.snapshot },
			lastConcludeCallId: "stale_native_conclude",
		};
		const ledger = new SelectedPracticeLedger(false);
		const closeDef = {
			id: "drill_close",
			label: "Close drill",
			contractVersion: 1,
			tool: { toolName: "drill_close", description: "Close selected drill" },
			conclusionSchema: Type.Object({ score: Type.Number() }),
		};
		const closeTool = pluginConcludeTools(
			[{ pluginId: "fixture", definition: closeDef, signal: new AbortController().signal, requireActive() {} }],
			gate,
			ledger,
			{ source: { authority: () => "record" } } as never,
		)[0]!;
		const closeArgs = { statement: "Done.", payload: { score: 1 } };
		const assistantMsg: AssistantMessage = {
			role: "assistant",
			content: [{ type: "toolCall", id: "call_sel_close", name: "drill_close", arguments: closeArgs }],
			timestamp: 200,
			...STAMPS,
		};
		// Seed validated call on the ledger so pluginConcludeTools succeeds
		ledger.bind({ subscribe() { return () => {}; } } as never, ["drill_pose"], ["drill_close"]);
		ledger.validatedCall({ assistantMessage: assistantMsg, toolCall: assistantMsg.content[0] as never, args: closeArgs } as never);
		const closed = await closeTool.execute("call_sel_close", closeArgs);
		assert.equal(closed.isError, undefined);
		assert.equal(gate.problemActive, false);
		assert.equal(gate.selected, undefined);
		assert.equal(gate.lastConcludeCallId, null, "paired v2 close must clear lastConcludeCallId");

		// teacher-agent hides amend_conclude when pendingPose (gate.selected) is active
		const faux = createFauxCore({});
		const agent = createPracticeAgent(
			{ chatId: "sel-hide", chatStore: { getChat: () => ({ messages: sel.messages }) } },
			{
				chatId: "sel-hide",
				engine: { model: faux.getModel(), streamFn: faux.streamSimple },
				sessionKind: {
					id: "fixture:drill",
					shape: "practice",
					selected: { shape: "practice", pluginId: "fixture", pairs: [{ problemTypeId: "drill", concludeTypeId: "drill_close" }] },
				} as never,
			},
		);
		const toolNames = agent.state.tools.map((t) => t.name);
		assert.equal(toolNames.includes("problem"), false);
		assert.equal(toolNames.includes("conclude"), false);
		assert.equal(toolNames.includes("amend_conclude"), false, "amend_conclude must stay hidden while a selected pose is pending");

		// applySessionKindToolDelta hides amend_conclude when selected practice disables native problem
		const filtered = applySessionKindToolDelta(
			[{ name: "problem" }, { name: "conclude" }, { name: "amend_conclude" }, { name: "read" }],
			{ problem: false },
			"practice",
			true,
		).map((t) => t.name);
		assert.deepEqual(filtered, ["read"]);
	});

	it("ToolCallIdUniquifier clears lastConcludeRemap on clean lhPracticePose results", () => {
		const sel = selectedPoseMessages("call_0", "sel_remap");
		const u = new ToolCallIdUniquifier(["call_0"]);
		const concludeMsg: AssistantMessage = {
			role: "assistant",
			content: [{ type: "toolCall", id: "call_0", name: "conclude", arguments: CONCLUDE_HINTS_ARGS }],
			timestamp: 1,
			...STAMPS,
		};
		const concludeRes: ToolResultMessage = {
			role: "toolResult",
			toolCallId: "call_0",
			toolName: "conclude",
			content: [],
			details: null,
			isError: false,
			timestamp: 2,
		};
		const poseMsg = sel.messages[0]!;
		const poseRes = sel.messages[1]!;
		const strayAmendMsg: AssistantMessage = {
			role: "assistant",
			content: [{ type: "toolCall", id: "call_a", name: "amend_conclude", arguments: AMEND_SOLVED_ARGS }],
			timestamp: 102,
			...STAMPS,
		};
		const strayAmendRes: ToolResultMessage = {
			role: "toolResult",
			toolCallId: "call_a",
			toolName: "amend_conclude",
			content: [],
			details: { targetConcludeCallId: "call_0" },
			isError: false,
			timestamp: 103,
		};
		u.event({ type: "message_start", message: { role: "assistant", content: [] } } as never);
		u.event({ type: "message_end", message: concludeMsg } as never);
		u.event({ type: "tool_execution_end", toolCallId: "call_0", toolName: "conclude", result: concludeRes, isError: false } as never);
		u.event({ type: "message_start", message: { role: "assistant", content: [] } } as never);
		u.event({ type: "message_end", message: poseMsg } as never);
		u.event({ type: "tool_execution_end", toolCallId: "call_0", toolName: "drill_pose", result: poseRes, isError: false } as never);
		u.event({ type: "message_start", message: { role: "assistant", content: [] } } as never);
		u.event({ type: "message_end", message: strayAmendMsg } as never);
		const amendEvt = u.event({
			type: "tool_execution_end",
			toolCallId: "call_a",
			toolName: "amend_conclude",
			result: strayAmendRes,
			isError: false,
		} as never) as { result: { details: { targetConcludeCallId: string } } };
		assert.equal(amendEvt.result.details.targetConcludeCallId, "call_0", "lhPracticePose must clear prior conclude remap");

		const settled = u.remapSettled([concludeMsg, concludeRes, poseMsg, poseRes, strayAmendMsg, strayAmendRes]) as ToolResultMessage[];
		assert.equal(
			(settled[5]!.details as { targetConcludeCallId: string }).targetConcludeCallId,
			"call_0",
			"remapSettled must also clear prior conclude remap on lhPracticePose",
		);
	});
});
