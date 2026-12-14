/**
 * THE PRACTICE TOOLS (practice sessions, owner design 2026-10-04): the
 * practice agent's interaction tools — `problem` (pose: terminates the turn;
 * the commitment rides the call's arguments, hidden from the learner UI)
 * and `conclude` (end the problem: normal result, allowing closing prose).
 * The registry also carries side tools. The gating law (owner
 * ruling): an agent cannot pose while a problem is active and cannot
 * conclude with nothing active — activeProblemOf is the single fold both
 * gates read.
 *
 * Mechanics-only descriptions (the doctrine ruling, 2026-10-04): the tool
 * descriptions carry WHAT to pass and WHAT happens — the theory, the
 * commit-before-pose law, the hint ladder all live in the system prompt
 * (prompts/practice/10-doctrine.md).
 */

import { Type, type Static } from "typebox";
import { practiceProblemInputSchema, practiceTargetParameters } from "../../core/practice-problems.ts";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { resolveTargetId } from "../../core/chains.ts";
import { readTool } from "./read.ts";
import { lsTool } from "./ls.ts";
import { findTool } from "./find.ts";
import { grepTool } from "./grep.ts";
import { jobTools, type JobToolContext } from "./jobs.ts";
import { proberGraphTools, type GraphToolContext } from "./graph.ts";
import { createShowImageTool } from "./show-image.ts";
import type { ChatStore } from "../../core/ports.ts";
import { activeProblemOf, activeProblemOccurrenceOf, amendableConcludeCallIdOf } from "../../core/native-messages.ts";
import type { SelectedPracticePoseAck } from "../../core/plugin-practice.ts";
import type { LhMessage } from "../../core/native-messages.ts";
import { amendConcludeResult, concludeResult, invalidInputResult, problemResult } from "../tool-execute.ts";
import { healEncodedArguments, healToolRecord } from "./heal.ts";
import { omitEmptyPracticeTarget, type PracticeTargetLedger } from "../practice-targets.ts";


/** The record-reading context the gates need (the plan-tools idiom). */
export interface PracticeToolContext {
	chatId: string;
	chatStore: { getChat(id: string): { messages: LhMessage[]; kind?: string } | null } & Partial<Pick<ChatStore, "saveImageSnapshot">>;
	/** The WHOLE-graph node list, read fresh per pose (owner round 9 — the
	 *  mastery-trace contract): targets validate against every proposition,
	 *  not just the session's picks, so pickless sessions and future
	 *  graph-tools poses stay valid. Absent (tests) = no validation. */
	graphNodes?: () => ReadonlyArray<Pick<import("../../core/contracts/graph.ts").GraphNode, "id" | "name">>;
	/** THE RARELY-NEEDED SET (owner round 10, 2026-10-05): the map readers
	 *  behind the SAME settings gate as the prober's (graphToolsEnabled at
	 *  the composition root); the research + pdf jobs (both keyless).
	 *  Each absent context (tests) = absent from the registry. */
	graph?: GraphToolContext;
	jobs?: JobToolContext;
}

/** TURN-SCOPED GATE STATE (the BKT incident, 2026-10-05): the gates used
 *  to read the STORED record — but the record freezes at the turn's
 *  write-ahead (persistTurn lands only at turn END), so a mid-turn
 *  conclude → pose pair could never see each other: every conclude
 *  succeeded against the stale record and every following pose died on
 *  "a problem is already active" until the model gave up ("the problem
 *  slot is stuck"). The gate seeds ONCE from the record at construction
 *  (one practiceTools per turn — chat-handler builds the agent per
 *  request, so there is no cross-turn leakage), and the executes flip
 *  this closure — the intra-turn truth the record cannot hold yet. */
export interface PracticeGate {
	problemActive: boolean;
	/** A selected pose stops the turn. Until saved it has no closable occurrence. */
	selected?: SelectedPracticePoseAck | true;
	lastConcludeCallId?: string | null;
}

/** Seed the turn's gate from the record (result-aware activeProblemOf —
 *  only a cleanly-posed problem counts). */
export function createPracticeGate(ctx: PracticeToolContext): PracticeGate {
	const record = ctx.chatStore.getChat(ctx.chatId);
	if (!record) return { problemActive: false, lastConcludeCallId: null };
	const active = activeProblemOf(record.messages);
	const occurrence = active?.pluginProblem?.protocolVersion === 2 ? activeProblemOccurrenceOf(record.messages) : null;
	const problemActive = active !== null;
	return {
		problemActive,
		lastConcludeCallId: problemActive ? null : amendableConcludeCallIdOf(record.messages),
		...(occurrence && active?.pluginProblem?.protocolVersion === 2 ? { selected: { occurrence, snapshot: active.pluginProblem } } : {}),
	};
}

// ─── problem: the pose ───────────────────────────────────────────────────────

export const problemInputObject = practiceProblemInputSchema;

export type ProblemInput = Static<typeof problemInputObject>;

export function problemTool(
	gate: PracticeGate,
	graphNodes?: PracticeToolContext["graphNodes"],
	targets?: PracticeTargetLedger,
): AgentTool<typeof problemInputObject> {
	const resolver = targets?.usesGraph ? undefined : targets;
	return {
		name: "problem",
		label: "problem",
		description:
			"Pose one practice problem. Ends the turn — the learner works in the thinking field; their thinking " +
			"traces and answer commits arrive back as labeled messages. The modelSolution rides this call's " +
			"arguments and stays hidden from the learner until you conclude (conclude shows it verbatim — the " +
			"reveal needs no new field). Only one problem may be active — conclude it before posing the next.",
		parameters: resolver ? practiceTargetParameters(problemInputObject, resolver.source.capability?.description) : problemInputObject,
		executionMode: "sequential",
		prepareArguments: (args: unknown) => {
			const healed = healEncodedArguments(args, problemInputObject);
			if (resolver) return omitEmptyPracticeTarget(healed) as ProblemInput;
			// TARGET NORMALIZATION (owner round 9): names silently become ids —
			// the RECORD carries canonical ids (the mastery trace groups on
			// them); unresolvable strings pass through for execute to reject.
			// UNTAGGED PROBLEMS (owner round 12): an explicit empty list is
			// the model saying "no targets" — healed AWAY, so the record's
			// canonical form is tagged-or-absent, never [].
			if (!graphNodes) {
				const bare = (healed as { target?: unknown }).target;
				return Array.isArray(bare) && bare.length === 0
					? ({ ...(healed as Record<string, unknown>), target: undefined } as never)
					: (healed as never);
			}
			const target = (healed as { target?: unknown }).target;
			if (!Array.isArray(target) || target.length === 0) {
				return { ...(healed as Record<string, unknown>), target: undefined } as never;
			}
			const list = graphNodes();
			const normalized = target.map((t) =>
				typeof t === "string" ? (resolveTargetId(t, list) ?? t) : t,
			);
			if (normalized.every((t, i) => t === target[i])) return healed as never;
			return { ...(healed as Record<string, unknown>), target: normalized } as never;
		},
		execute: async (_toolCallId, input, signal) => {
			if (!resolver) {
				const admission = admitPracticeProblem(gate, input, graphNodes);
				if ("error" in admission) return admission.error;
				const result = problemResult();
				targets?.acknowledgeGraph(input, "problem", result, admission.graphTarget);
				return result;
			}
			if (gate.problemActive) return activePracticeProblemError("problem");
			const resolved = resolver.admit(input, "problem", signal);
			if ("problems" in resolved) return invalidInputResult("problem", resolved.problems);
			const result = problemResult();
			if (!resolved.accepted.isCurrent()) return invalidInputResult("problem", ["The saved practice target source is no longer available."]);
			const admission = admitPracticeProblem(gate, input);
			if ("error" in admission) return admission.error;
			resolved.accepted.acknowledge(result);
			return result;
		},
	};
}

/** One synchronous admission for native AND plugin poses; no await can split the gate. */
export function admitPracticeProblem(gate: PracticeGate, input: { target?: string[] }, graphNodes?: PracticeToolContext["graphNodes"], toolName = "problem"):
	{ error: ReturnType<typeof invalidInputResult> } | { graphTarget?: readonly string[] } {
	if (gate.problemActive) return { error: activePracticeProblemError(toolName) };
	let graphTarget: string[] | undefined;
	if (graphNodes && input.target?.length) {
		const list = graphNodes();
		const unknown: string[] = [];
		graphTarget = [];
		for (const target of input.target) {
			const id = resolveTargetId(target, list);
			if (id === null) unknown.push(target);
			else graphTarget.push(id);
		}
		if (unknown.length) return { error: invalidInputResult(toolName, [`target ${JSON.stringify(unknown)} is not a known proposition — targets must be proposition ids from the session context; if the material is not in the map, omit target entirely`]) };
	}
	gate.problemActive = true;
	gate.lastConcludeCallId = null;
	return { graphTarget };
}

export function activePracticeProblemError(toolName: string) {
	return invalidInputResult(toolName, ["a problem is already active — call conclude on it before posing the next one"]);
}

// ─── conclude: the end of a problem ──────────────────────────────────────────

export const concludeInputObject = Type.Object({
	outcome: Type.Union(
		[
			Type.Literal("solved"),
			Type.Literal("solvedWithHints"),
			Type.Literal("movedOn"),
			Type.Literal("surrendered"),
			Type.Literal("dismissed"),
		],
		{ description: "REQUIRED — the outcome: solved, solvedWithHints, movedOn, or surrendered — bare words, no quotes (dismissed is synthesized, never yours)." },
	),
	verdict: Type.String({
		description: "REQUIRED — the plain-language verdict: what was credited, where it broke. On a wrong answer: localize the break, do NOT give the correction.",
	}),
	rung: Type.Union(
		[Type.Literal("R0"), Type.Literal("R1"), Type.Literal("R2"), Type.Literal("R3"), Type.Literal("R4"), Type.Literal("R5"), Type.Null()],
		{ description: "REQUIRED — the hint-ladder rung the problem needed: R0 through R5, or null = no hint was given (bare, no quotes)." },
	),
	missClass: Type.Union(
		[
			Type.Literal("cue"),
			Type.Literal("discrimination"),
			Type.Literal("execution"),
			Type.Literal("careless"),
			Type.Literal("structural"),
			Type.Null(),
		],
		{ description: "REQUIRED — the miss classification: cue, discrimination, execution, careless, or structural — or null = no miss (bare, no quotes)." },
	),
	retest: Type.Boolean({ description: "REQUIRED — true marks the problem for a fresh-surface retest before the session ends." }),
});

export type ConcludeInput = Static<typeof concludeInputObject>;

export function concludeTool(gate: PracticeGate): AgentTool<typeof concludeInputObject> {
	return {
		name: "conclude",
		label: "conclude",
		description:
			"Conclude the active problem: records the outcome + verdict, reveals the committed solution, and frees " +
			"the learner's composer. Lightweight post-conclude plugin bookkeeping tools (such as logging a mistake proposal " +
			"or proposing progress) are allowed alongside or right after conclude; after the result, finish any needed " +
			"bookkeeping, say your closing words about the learner's work if useful, then END YOUR TURN. " +
			"The next problem is not posed here by default (no `problem` or plugin question tool call): it waits for the learner's " +
			"explicit go-ahead (a *Next problem* message, asking to continue, or a brief acknowledgement without a question like " +
			"\"ok\"/\"sure\"/\"next\"). One opt-in exception: ONLY if the learner explicitly opted into continuous/auto-advance flow " +
			"(until paused), you may pose the next problem in the same turn after conclude, any lightweight bookkeeping, and a 1-line " +
			"note for clean `solved` (`retest: false`), low-friction `cue`/slip, or clean R5 atomic-fact reveal (`retest: true`) with " +
			"no `structural` misconception, contested/uncertain verdict, or complex derivation breakdown; always pause on " +
			"`missClass: \"structural\"`, contested/uncertain verdicts, or complex derivation/misconception breakdowns. Between problems, " +
			"answer their questions about the concluded one. Nothing may conclude unless a problem is active.",
		parameters: concludeInputObject,
		prepareArguments: (args: unknown) => healEncodedArguments(args, concludeInputObject) as never,
		executionMode: "sequential",
		execute: async (toolCallId, _input) => {
			if (!gate.problemActive) {
				return invalidInputResult("conclude", ["no active problem to conclude — pose one first"]);
			}
			if (gate.selected) return invalidInputResult("conclude", ["The active problem requires its paired conclusion tool."]);
			gate.problemActive = false;
			gate.lastConcludeCallId = toolCallId;
			return concludeResult();
		},
	};
}

// ─── amend_conclude: append-only verdict amendment during pause ──────────────

export const amendConcludeInputObject = Type.Object({
	...concludeInputObject.properties,
	reason: Type.String({
		description:
			"REQUIRED — concise factual justification grounded in the learner's pre-conclude submission or a tutor grading/key error.",
	}),
});

export type AmendConcludeInput = Static<typeof amendConcludeInputObject>;

const HINT_RUNGS = new Set<ConcludeInput["rung"]>(["R1", "R2", "R3", "R4", "R5"]);
const RETEST_RUNGS = new Set<ConcludeInput["rung"]>(["R3", "R4", "R5"]);

/** Runtime invariants for amend_conclude (validates honest conclusion fields + non-blank reason). */
export function amendConcludeInputProblems(input: AmendConcludeInput): string[] {
	const problems: string[] = [];
	if (input.outcome === "dismissed") {
		problems.push(
			"dismissed is synthesized by the UI when the learner discards a problem — use solved, solvedWithHints, movedOn, or surrendered",
		);
	}
	if (input.verdict.trim().length === 0) {
		problems.push("verdict must not be blank — state what was credited or where reasoning broke");
	}
	if (input.outcome === "solved" && HINT_RUNGS.has(input.rung)) {
		problems.push(
			"outcome 'solved' is for unaided completion (rung null or R0) — use 'solvedWithHints' when R1–R5 hints were given",
		);
	}
	if (input.outcome === "solved" && input.missClass === "structural") {
		problems.push(
			"outcome 'solved' cannot carry missClass 'structural' — use 'solvedWithHints' or 'surrendered' with retest: true",
		);
	}
	if (!input.retest && (RETEST_RUNGS.has(input.rung) || input.missClass === "structural" || input.outcome === "surrendered")) {
		problems.push("retest must be true whenever rung is R3–R5, missClass is 'structural', or outcome is 'surrendered'");
	}
	if (input.reason.trim().length === 0) {
		problems.push(
			"reason must not be blank — state the concrete pre-conclude evidence or grading error that justifies the amendment",
		);
	}
	return problems;
}

export function amendConcludeTool(gate: PracticeGate): AgentTool<typeof amendConcludeInputObject> {
	return {
		name: "amend_conclude",
		label: "amend_conclude",
		description:
			"Amend the recorded outcome, verdict, rung, missClass, and retest of the immediately preceding " +
			"non-dismissed concluded problem during the between-problems pause. Automatically targets that conclusion " +
			"with a factual reason and keeps the between-problems pause open without posing a new problem.",
		parameters: amendConcludeInputObject,
		prepareArguments: (args: unknown) => healEncodedArguments(args, amendConcludeInputObject) as never,
		executionMode: "sequential",
		execute: async (_toolCallId, input) => {
			if (gate.problemActive) {
				return invalidInputResult("amend_conclude", [
					"cannot amend while a problem is active — conclude or work on the current problem instead",
				]);
			}
			const targetConcludeCallId = gate.lastConcludeCallId ?? null;
			if (!targetConcludeCallId) {
				return invalidInputResult("amend_conclude", [
					"no immediately preceding non-dismissed conclusion to amend",
				]);
			}
			const problems = amendConcludeInputProblems(input);
			if (problems.length) {
				return invalidInputResult("amend_conclude", problems);
			}
			return amendConcludeResult(targetConcludeCallId);
		},
	};
}

/** The practice toolset (the practice agent's whole registry). */
export function practiceTools(ctx: PracticeToolContext, gate: PracticeGate = createPracticeGate(ctx), targets?: PracticeTargetLedger): Record<string, AgentTool<any>> {
	// ONE gate per turn, shared by native/plugin poses and conclude.
	// THE RARELY-NEEDED SET (owner round 10): read/ls/find/grep over the
	// learner's files (always — the same read-only set the teacher and
	// prober carry), show_image when the snapshot port is present, the
	// research + pdf jobs (available without search keys; demo/visual stay
	// teach-only), and the prober's map readers when the settings gate opened. None are
	// toggle-filtered: problem/conclude are the session; these are
	// exceptions the doctrine says to reach for rarely.
	const jobs = ctx.jobs ? jobTools(ctx.jobs) : null;
	// healToolRecord (owner, 2026-10-09 — the whitehead generalization):
	// the standard argument heal over the WHOLE registry. problem/conclude
	// keep their own (target-normalizing) prepareArguments as the composed
	// inner pass; the double heal is idempotent by construction.
	return healToolRecord({
		problem: problemTool(gate, ctx.graphNodes, targets),
		conclude: concludeTool(gate),
		amend_conclude: amendConcludeTool(gate),
		read: readTool,
		ls: lsTool,
		find: findTool,
		grep: grepTool,
		...(jobs?.research ? { research: jobs.research } : {}),
		...(jobs ? { pdf: jobs.pdf! } : {}),
		...(ctx.graph ? proberGraphTools(ctx.graph) : {}),
		...(ctx.chatStore?.saveImageSnapshot
			? { show_image: createShowImageTool({ chatId: ctx.chatId, chatStore: { saveImageSnapshot: ctx.chatStore.saveImageSnapshot.bind(ctx.chatStore) }, canAnnotate: false }) }
			: {}),
	});
}
