/**
 * THE VIEW MODEL (Wave D, owner-approved 2026-09-26): the client's transcript
 * view — native record messages (+ the live turn's working messages) grouped
 * into today's exact render shape. The golden master is the pre-Wave-D UI
 * (owner fork 1): everything the agent produces is ONE continuous document
 * per run — step separators between the loop's steps, artifact and answered
 * cards inline, the teacher's reaction continuing below an answered quiz.
 *
 * This is the grouping canon of the deleted server-side projection
 * (core/projection.ts, Wave B), moved client-side, app-owned, with zero AI-SDK
 * types — plus the LIVE-TURN layer the projection never had: mid-turn tool
 * execution states (input-streaming → input-available/output-error/output),
 * so the dock mounts only after a call clears the validation boundary
 * (tool_execution_end) and the shimmer names the running activity.
 *
 * GROUPING RULE: one assistant view message per GROUP — consecutive assistant
 * + toolResult messages, bounded by user/marker messages; toolResults attach
 * to the tool part of their call (searching backward — an answered quiz's
 * result lands on the part that asked it, even turns later); a group's id is
 * its FIRST assistant message's id.
 *
 * Plan blocks: a plan-block marker has no message of its own — its data part
 * splices into the preceding assistant group, IN FLOW right after the last
 * successful plan_init call (the presentation moment).
 *
 * Question tools on the wire (owner fork 2): the agent's closing
 * tool_execution_end carries the in-memory "Question posed" placeholder —
 * projectView IGNORES clean question executions (the part stays
 * input-available; the learner's answer arrives as a real toolResult). The
 * placeholder never persists, so settled records never see it.
 *
 * Pure and deterministic: client-safe (no node deps), same input → same view.
 */

import type { AssistantMessage, ImageContent, ToolResultMessage } from "@earendil-works/pi-ai";
import type { LhMarkerMessage, LhMessage } from "./native-messages.ts";
import { PRACTICE_CONCLUDE_TOOL, problemInputForConclude, SEND_TO_USER_TOOL, sendToUserText, pluginQuestionResultMatches } from "./native-messages.ts";
import { readPluginQuestionMessageAnnotation, readPluginQuestionCancellation, type PluginQuestionAnnotationRead } from "./plugin-questions.ts";
import { pluginProblemForCall, type PluginProblemSnapshot } from "./plugin-problems.ts";
import { activeCompactionOf, type CompactionDetails } from "./compaction.ts";
import { QUESTION_TOOLS } from "./pending.ts";
import { isLessonTrackingTool } from "./lesson-tracking.ts";
import { isPinVisualTool } from "./pinned-visual.ts";
import type { SubagentArtifactData, SubagentResultMeta } from "./contracts/jobs.ts";
import type { PlanBlockData } from "./contracts/chat.ts";

/** One projected transcript part consumed by host renderers and phase/input
 * scanners. type selects the part vocabulary; common fields are optional
 * because text, tools and data parts carry different payloads. Additional
 * fields remain unknown through the index signature and require narrowing. */
export interface LhViewPart extends Record<string, unknown> {
	type: string;
	id?: string;
	text?: string;
	state?: string;
	toolCallId?: string;
	/** Prose delivered through send_to_user (a text part). */
	delivered?: boolean;
	/** Native location, retained across display grouping (client-only). */
	sourceMessageId?: string;
	sourceContentIndex?: number;
	/** Must be selected before any generic tool renderer; never a raw trace. */
	pluginQuestion?: Exclude<PluginQuestionAnnotationRead, { status: "absent" }>;
	pluginProblem?: PluginProblemSnapshot;
	input?: unknown;
	output?: unknown;
	rawInput?: unknown;
	errorText?: string;
	/** Native result retained for public plugin renderers and readable fallbacks. */
	result?: Pick<ToolResultMessage, "content" | "details" | "isError">;
	data?: unknown;
}

/** A view message: user (bubble) or assistant (one continuous run). */
export interface LhViewMessage {
	id: string;
	role: "user" | "assistant";
	parts: LhViewPart[];
	/** The subagentResult meta the steer cards read (marker details). */
	metadata?: unknown;
}

/** A tool call's live execution outcome (from tool_execution_end). */
export interface LiveExecution {
	isError: boolean;
	/** The clean result's details payload (the card's output). */
	output?: unknown;
	/** The failure text (output-error parts). */
	errorText?: string;
	result?: Pick<ToolResultMessage, "content" | "details" | "isError">;
}

/** The live turn's execution layer, maintained by the session hook. */
export interface LiveTurnState {
	/** toolCallId → its execution outcome seen so far. */
	executions: ReadonlyMap<string, LiveExecution>;
	/** True while the turn runs — calls with no execution yet render
	 *  input-streaming (the shimmer); settled dangling calls render
	 *  input-available (the dock mounts from the record). */
	inFlight: boolean;
	/** Ids of the messages THIS consume is streaming (optimistic round 3,
	 *  2026-10-02): an arrived-but-empty streaming message projects one
	 *  empty reasoning part — the thinking row — so the placeholder's
	 *  handoff is seamless; settled empty messages stay hidden. */
	streamingIds: ReadonlySet<string>;
}

function textPart(text: string): LhViewPart {
	return { type: "text", text, state: "done" };
}

/** The result a tool part should show, from a native toolResult. */
function applyResult(part: LhViewPart, result: ToolResultMessage): void {
	if (part.pluginQuestion) {
		// Authored payload/error prose must never escape through generic trace.
		if (result.isError) { part.state = "output-error"; return; }
		part.state = "output-available";
		part.output = result.details;
		return;
	}
	part.result = { content: result.content, details: result.details, isError: result.isError };
	if (result.isError) {
		part.state = "output-error";
		part.rawInput = part.input;
		const text = result.content.find((c) => c.type === "text");
		part.errorText = text && text.type === "text" ? text.text : "The tool call failed.";
	} else {
		part.state = "output-available";
		part.output = result.details;
	}
}

/** Does this assistant group carry a successful plan_init (the splice target)? */
function lastSuccessfulPlanInit(parts: LhViewPart[]): number {
	let idx = -1;
	parts.forEach((p, i) => {
		if (p.type !== "tool-plan_init") return;
		const ok = (p.output as { ok?: unknown } | undefined)?.ok;
		if (ok === true) idx = i;
	});
	return idx;
}

/** The active compaction marker (the cut divider's source). */
export type ActiveCompaction = ReturnType<typeof activeCompactionOf>;

/** The fold's running state. projectView owns every object it creates
 *  (`owned` null — mutate in place). The incremental projector
 *  (view-incremental.ts) resumes from a cached prefix whose rows it must
 *  never mutate: `owned` then lists the objects this pass created, and
 *  every other row/part is copied before it changes (copy-on-write). */
export interface ViewFoldState {
	out: LhViewMessage[];
	owned: WeakSet<object> | null;
	/** Every toolCallId that got a tool part (a superset is fine): a result
	 *  for any other id has no part to land on, so it skips the scan. */
	toolPartIds: Set<string>;
}

/** The record-wide inputs one message's projection reads. */
export interface ViewFoldContext {
	messages: readonly LhMessage[];
	live?: LiveTurnState;
	compaction: ActiveCompaction;
	/** The settled send_to_user / pin_visual failure for this call id, if any. */
	outputError(toolCallId: string): ToolResultMessage | undefined;
}

/** The tools whose calls project no part unless they fail: send_to_user
 *  (its prose renders as text) and pin_visual (pinned-visual.ts — invisible;
 *  a failure keeps the "Retrying…" line). */
export function isErrorOnlyTool(name: string): boolean {
	return name === SEND_TO_USER_TOOL || isPinVisualTool(name);
}

/** Settled send_to_user / pin_visual failures by call id (the last one wins). */
export function outputErrorsOf(messages: readonly LhMessage[]): Map<string, ToolResultMessage> {
	const outputErrors = new Map<string, ToolResultMessage>();
	for (const message of messages) {
		if (message.role === "toolResult" && isErrorOnlyTool(message.toolName) && message.isError) {
			outputErrors.set(message.toolCallId, message);
		}
	}
	return outputErrors;
}

/** Project the native record (+ live turn working list) into the client's
 *  view messages. Pure: the same input always projects to the same list. */
export function projectView(messages: readonly LhMessage[], live?: LiveTurnState): LhViewMessage[] {
	// Output calls become text rather than tool parts, so read settled
	// failures up front: a failed call must retain the normal error path.
	const outputErrors = outputErrorsOf(messages);
	// The active compaction: the fold emits the CUT DIVIDER — the longer,
	// at-the-seam marker — immediately BEFORE the first kept message, so the
	// transcript shows exactly where history was summarized away. Everything
	// before it stays visible to the user (full history is never hidden); only
	// the MODEL's context jumps.
	const ctx: ViewFoldContext = {
		messages,
		live,
		compaction: activeCompactionOf(messages),
		outputError: (toolCallId) => outputErrors.get(toolCallId),
	};
	const state: ViewFoldState = { out: [], owned: null, toolPartIds: new Set() };
	for (const m of messages) foldViewMessage(state, ctx, m);
	return state.out;
}

/** Row `i`, safe to mutate (copied first when a cached prefix shares it). */
function ownRow(state: ViewFoldState, i: number): LhViewMessage {
	const row = state.out[i]!;
	if (!state.owned || state.owned.has(row)) return row;
	const copy = { ...row, parts: row.parts.slice() };
	state.out[i] = copy;
	state.owned.add(copy);
	return copy;
}

/** Part `p` of row `i`, safe to mutate. */
function ownPart(state: ViewFoldState, i: number, p: number): LhViewPart {
	const row = ownRow(state, i);
	const part = row.parts[p]!;
	if (!state.owned || state.owned.has(part)) return part;
	const copy = { ...part };
	row.parts[p] = copy;
	state.owned.add(copy);
	return copy;
}

function pushRow(state: ViewFoldState, row: LhViewMessage): void {
	state.out.push(row);
	if (state.owned) {
		state.owned.add(row);
		for (const part of row.parts) state.owned.add(part);
	}
}

/** The tool part a result pairs with, as its (row, part) location. */
function findToolPart(state: ViewFoldState, result: LhMessage & ToolResultMessage): { i: number; p: number } | undefined {
	if (!state.toolPartIds.has(result.toolCallId)) return undefined;
	const out = state.out;
	for (let i = out.length - 1; i >= 0; i--) {
		// NEWEST-FIRST part scan within a group: a result pairs with the most
		// RECENT call carrying its id. Unique ids (the uniquifier guarantees
		// them for new turns) make scan order irrelevant; for legacy
		// duplicate-id records (e.g. a provider's per-response `call_0`) this
		// routes each answer to its own call instead of letting a later
		// result overwrite an earlier question's card.
		const parts = out[i]!.parts;
		for (let p = parts.length - 1; p >= 0; p--) {
			const part = parts[p]!;
			if (!part.type.startsWith("tool-") || part.toolCallId !== result.toolCallId) continue;
			if (part.pluginQuestion) {
				const occurrence = { messageId: part.sourceMessageId!, contentIndex: part.sourceContentIndex!, toolCallId: part.toolCallId!, toolName: part.type.slice(5) };
				if (pluginQuestionResultMatches(result, occurrence, part.pluginQuestion) || (result.isError && part.pluginQuestion.status !== "posed")) return { i, p };
				continue;
			}
			if (!result.lhQuestionOccurrence && !readPluginQuestionCancellation(result.details)) return { i, p };
		}
	}
	return undefined;
}

/** Fold ONE native message into the view (the body of projectView's loop). */
export function foldViewMessage(state: ViewFoldState, ctx: ViewFoldContext, m: LhMessage): void {
	const { out } = state;
	const { live, compaction } = ctx;
	const role = (m as { role?: string }).role;

	if (compaction && m.id === compaction.details.firstKeptMessageId) {
		pushRow(state, {
			id: `cut_${compaction.id}`,
			role: "user",
			parts: [
				{
					type: "data-compaction-cut",
					id: `cc_${compaction.id}`,
					data: { content: compaction.content, details: compaction.details },
				},
			],
		});
	}

	if (role === "user") {
		const content = m.content as string | Array<{ type: string; text?: string }>;
		const parts = typeof content === "string" ? [textPart(content)] : content.flatMap((block): LhViewPart[] => {
			if (block.type === "text") return [textPart(block.text as string)];
			if (block.type === "image") return [{ ...block as ImageContent }];
			return [];
		});
		pushRow(state, { id: m.id, role: "user", parts });
		return;
	}

	if (role === "custom") {
		projectMarker(m as LhMarkerMessage, state);
		return;
	}

	if (role === "toolResult") {
		const at = findToolPart(state, m as LhMessage & ToolResultMessage);
		applyResultTo(at && ownPart(state, at.i, at.p), m as ToolResultMessage);
		return;
	}

	if (role === "assistant") {
		const assistant = m as AssistantMessage;
		// Reasoning ALWAYS renders above the message it belongs to. Some
		// providers emit a trailing reasoning burst after the answer, which
		// lands the thinking block AFTER the text in the persisted content.
		// The view owns presentation order: stable-partition each assistant
		// message, reasoning parts first (their own order kept), then
		// everything else.
		const rest: LhViewPart[] = [];
		const reasoning: LhViewPart[] = [];
		// A message whose only content is hidden tracking calls is not "silent":
		// it must not get the arrival placeholder below.
		let hiddenTracking = false;
		let textN = 0;
		// LIVE IS POSITIVE EVIDENCE: a call renders live ONLY when its own
		// message is streaming THIS turn — session busyness alone can never
		// resurrect a settled call as a spinner mid-transcript; live cards
		// belong at the bottom, and this gate puts them there by
		// construction.
		const streamingMessage = live?.streamingIds.has(m.id) === true;
		// THE COLLAPSED RECAP: once this turn (the assistant group) has
		// delivered prose through send_to_user, later ordinary text — usually a
		// recap of what was just sent — renders as a collapsed thinking row
		// instead of being shown twice. An answered question starts a new turn
		// (answers are tool results, so they do not break the group): only
		// parts after the last question card count.
		let delivered = false;
		const prev = out[out.length - 1];
		if (prev?.role === "assistant") {
			for (let i = prev.parts.length - 1; i >= 0; i--) {
				const p = prev.parts[i]!;
				if (p.sourceMessageId !== undefined) break; // a question card
				if (p.delivered === true) {
					delivered = true;
					break;
				}
			}
		}
		for (const [contentIndex, block] of assistant.content.entries()) {
			if (block.type === "text") {
				const id = `${m.id}-t${textN++}`;
				rest.push(delivered && block.text.trim()
					? { type: "reasoning", id, text: block.text, state: "done" }
					: { type: "text", id, text: block.text, state: "done" });
			} else if (block.type === "thinking") {
				// A provider can split one response into many reasoning items,
				// including encrypted items with no display text. They are one
				// thinking phase, not separate model requests. Native history
				// (and its signatures) remains untouched by this projection.
				if (!reasoning.length) reasoning.push({ type: "reasoning", id: `${m.id}-r0`, text: "", state: "done" });
				if (block.thinking) reasoning[0]!.text = [reasoning[0]!.text, block.thinking].filter(Boolean).join("\n\n");
			} else if (block.type === "toolCall") {
				// Lesson tracking: the four tracking tools never render in the
				// transcript — no card, no live card, no retry line. The
				// tracking card reads the record instead
				// (core/lesson-tracking.ts); with no part, their results drop
				// here too (applyResultTo's no-part path).
				if (isLessonTrackingTool(block.name)) {
					hiddenTracking = true;
					continue;
				}
				const annotation = readPluginQuestionMessageAnnotation(m, contentIndex);
				if (annotation.status !== "absent") {
					// Source position, not reasoning-partitioned/grouped view index.
					state.toolPartIds.add(block.id);
					rest.push({ type: `tool-${block.name}`, toolCallId: block.id,
						sourceMessageId: m.id, sourceContentIndex: contentIndex, pluginQuestion: annotation,
						state: annotation.status === "posed" ? "input-available" : streamingMessage ? "input-streaming" : "output-error" });
					continue;
				}
				const part = toolPartOf(block, live, streamingMessage);
				const pluginProblem = pluginProblemForCall(ctx.messages, { messageId: m.id, contentIndex, toolCallId: block.id, toolName: block.name });
				if (pluginProblem) { part.pluginProblem = pluginProblem; part.input = pluginProblem.input; }
				// pin_visual is invisible like the tracking tools, except that a
				// failed call keeps the quiet "Retrying…" line.
				if (isPinVisualTool(block.name)) {
					const error = ctx.outputError(block.id);
					if (error) applyResult(part, error);
					if (part.state === "output-error") rest.push(part);
					else hiddenTracking = true;
					continue;
				}
				state.toolPartIds.add(block.id);
				if ((QUESTION_TOOLS as readonly string[]).includes(block.name)) {
					part.sourceMessageId = m.id;
					part.sourceContentIndex = contentIndex;
				}
				if (block.name === SEND_TO_USER_TOOL) {
					// Failed/aborted generations never execute their calls;
					// the provider error/abort UI already owns that outcome.
					if (assistant.stopReason === "error" || assistant.stopReason === "aborted") continue;
					const error = ctx.outputError(block.id);
					if (error) applyResult(part, error);
					if (part.state === "output-error") {
						rest.push(part);
					} else {
						const text = sendToUserText(block);
						if (text !== undefined) {
							rest.push({ type: "text", id: `${m.id}-t${textN++}`, text, state: "done", delivered: true });
							delivered = true;
						}
					}
					// No live tool card or acknowledgement: this channel is
					// ordinary prose, including while its arguments stream.
					continue;
				}
				// The conclusion's reveal join: the hero of a conclude card is
				// the modelSolution committed at POSE time — a record fold,
				// enriched here so the card renders pure.
				if (block.name === PRACTICE_CONCLUDE_TOOL) {
					const input = problemInputForConclude(ctx.messages, block.id);
					part.reveal = typeof input?.modelSolution === "string" ? input.modelSolution : undefined;
					part.problemInput = input;
				}
				rest.push(part);
			}
		}
		// A hidden tracking step with only empty (e.g. encrypted) reasoning shows
		// nothing: an empty thinking row alone would be a phantom.
		const parts: LhViewPart[] =
			hiddenTracking && rest.length === 0 && reasoning.every((r) => !r.text) ? [] : [...reasoning, ...rest];
		if (parts.length === 0) {
			// An arrived-but-silent STREAMING message: the turn's first applied
			// event can carry empty content — project ONE empty reasoning part
			// so the message's ARRIVAL renders the thinking row (chat.tsx's
			// Reasoning isStreamings the last part: the same spinner + shimmer
			// as the placeholder it replaces — the handoff is seamless and the
			// two can never double). Settled empty messages stay hidden
			// (presentation-only).
			if (live?.streamingIds.has(m.id) && !hiddenTracking) {
				parts.push({ type: "reasoning", id: `${m.id}-r0`, text: "", state: "done" });
			} else {
				return;
			}
		}
		const last = out[out.length - 1];
		if (last && last.role === "assistant") {
			// Same group: the step separator renders between the steps.
			const step: LhViewPart = { type: "step-start", sourceMessageId: m.id };
			if (state.owned) {
				state.owned.add(step);
				for (const part of parts) state.owned.add(part);
			}
			ownRow(state, out.length - 1).parts.push(step, ...parts);
		} else {
			pushRow(state, { id: m.id, role: "assistant", parts: [{ type: "step-start", sourceMessageId: m.id }, ...parts] });
		}
		return;
	}
}

/** The dock-owned tools: question tools (client-owned results — the dock
 *  mounts on the dangling call) and the practice pose (its ack is FINAL —
 *  details: null, never replaced — and the card + dock read the call's
 *  input; the placeholder must never flip the part to output-available).
 *  PRACTICE (2026-10-04): problem joins the placeholder fork; conclude is
 *  a NORMAL tool part (its result acks with no payload, details null —
 *  but the ConcludeCard reads the call's input, and output-available with
 *  output undefined renders fine). */
function isPlaceholderResultTool(name: string): boolean {
	return (QUESTION_TOOLS as readonly string[]).includes(name) || name === "problem";
}

/** A tool call block → its view part, with the live execution layer.
 * `streamingMessage` — POSITIVE EVIDENCE (owner, 2026-10-05): this call's
 * own message is streaming THIS turn. The input-streaming shimmer keys on
 * it, never on session busyness: a call from a settled message can never
 * render live, whatever else is running. */
function toolPartOf(
	block: { id: string; name: string; arguments?: unknown },
	live: LiveTurnState | undefined,
	streamingMessage: boolean,
): LhViewPart {
	const part: LhViewPart = {
		type: `tool-${block.name}`,
		toolCallId: block.id,
		input: block.arguments,
	};
	const exec = live?.executions.get(block.id);
	const isQuestion = isPlaceholderResultTool(block.name);
	if (exec) {
		if (exec.result) part.result = exec.result;
		if (exec.isError) {
			// An invalid call NEVER becomes input-available — the dock's mount
			// gate keys on the clean execution end (the live modal-realism
			// crash: a malformed quiz must never mount).
			part.state = "output-error";
			part.rawInput = block.arguments;
			part.errorText = exec.errorText ?? "The tool call failed.";
		} else if (isQuestion) {
			// Fork 2: the clean "Question posed" placeholder is IGNORED —
			// question tools are client-owned; the dock mounts on the clean
			// end, the answer arrives as a real toolResult.
			part.state = "input-available";
		} else {
			part.state = "output-available";
			part.output = exec.output;
		}
	} else {
		// No execution yet: live ONLY on positive evidence — the call's own
		// message is streaming this turn (its arguments may literally be
		// mid-write). Anything else is a dangling call from a settled
		// message — the dock's pending state, never a shimmer.
		part.state = streamingMessage ? "input-streaming" : "input-available";
	}
	return part;
}

function applyResultTo(part: LhViewPart | undefined, result: ToolResultMessage): void {
	if (part) {
		// Fork 2 (owner, Wave D): the clean "Question posed" placeholder
		// (details: null — tool-execute questionResult) is client-owned
		// question territory. The dock mounts on the dangling call; the
		// AnsweredCard renders only the learner's REAL answer (details set).
		// Flipping the part to output-available on the placeholder would hand
		// AnsweredCard a null and crash the render (the live crash, 2026-09-26).
		const tool = part.type.startsWith("tool-") ? part.type.slice("tool-".length) : part.type;
		const isQuestion = isPlaceholderResultTool(tool);
		if (!result.isError && ((isQuestion && result.details == null) || part.pluginProblem)) {
			// The placeholder fork (fork 2) stands: the clean pose/ask ack carries
			// no card data — NEVER output-available. But the call IS settled
			// (the practice bug, 2026-10-05: this early-return left the part on
			// whatever toolPartOf guessed, which mid-turn resurrected a settled
			// problem as a live spinner). input-available is the settled truth:
			// the ProblemCard reads the call's input, the dock keys on the
			// native fold — neither wants the ack's (null) payload.
			part.state = "input-available";
			return;
		}
		applyResult(part, result);
	}
	// A result with no visible part (e.g. a call whose assistant message
	// rendered nothing) is dropped from the view — the record keeps it.
}

/** A marker's projected message (handoff/steers) or splice (plan block). */
function projectMarker(marker: LhMarkerMessage, state: ViewFoldState): void {
	switch (marker.customType) {
		case "graph-context": {
			// The session's map context: user-side — a minimal collapsible card
			// ABOVE the first user message; never a text bubble (scaffolding,
			// like the thinking card).
			pushRow(state, {
				id: marker.id,
				role: "user",
				parts: [{ type: "data-graph-context", id: `gc_${marker.id}`, data: marker.details }],
			});
			return;
		}
		case "probe-handoff": {
			pushRow(state, {
				id: marker.id,
				role: "user",
				parts: [{ type: "data-probe-handoff", id: `ph_${marker.id}`, data: marker.details }],
			});
			return;
		}
		case "subagent-steer": {
			const meta = marker.details as SubagentResultMeta;
			const artifact = marker.details as {
				kind: SubagentArtifactData["kind"];
				result: SubagentArtifactData["result"];
				ui?: SubagentArtifactData["ui"];
			};
			pushRow(state, {
				id: marker.id,
				role: "user",
				metadata: { subagentResult: meta },
				parts: [
					textPart(marker.content),
					{
						type: "data-subagent-artifact",
						id: `sa_${marker.id}`,
						data: { kind: artifact.kind, result: artifact.result, ui: artifact.ui },
					},
				],
			});
			return;
		}
		case "subagent-abort": {
			const meta = marker.details as SubagentResultMeta & { aborted: true };
			pushRow(state, {
				id: marker.id,
				role: "user",
				metadata: { subagentResult: meta },
				parts: [textPart(marker.content), { type: "data-subagent-aborted", id: `sa_${marker.id}`, data: meta }],
			});
			return;
		}
		case "plugin-problem-submission": {
			pushRow(state, { id: marker.id, role: "user", parts: [{ type: "data-plugin-problem-submission", id: `ps_${marker.id}`, data: marker.details }] });
			return;
		}
		case "practice-thinking": {
			// The learner's thinking submission (practice sessions): a
			// user-side card keyed on the structured details (problemCallId,
			// text), not re-parsed from content.
			pushRow(state, {
				id: marker.id,
				role: "user",
				parts: [{ type: "data-practice-thinking", id: `pt_${marker.id}`, data: marker.details }],
			});
			return;
		}
		case "practice-next": {
			// The learner's explicit move-on signal: a compact centered system
			// line — the mono-caps chrome register, not prose. The model reads
			// the marker's content; the transcript never shows it (the label is
			// chrome, single-sourced in the renderer).
			pushRow(state, {
				id: marker.id,
				role: "user",
				parts: [{ type: "data-practice-next", id: `pn_${marker.id}`, data: null }],
			});
			return;
		}
		case "side-question":
		case "side-question-told":
			// Raw context entries do not split the teaching segment or render
			// loud transcript pills. Its quiet speech-bubble reopens the saved
			// conversation in the floating/docked companion.
			return;
		case "problem-dismissed":
			// UI-only (the ask-style dismissal): the synthesized conclude
			// pair — which rides the NEXT input — carries the record's face.
			return;
		case "compaction": {
			// THE MOMENT DIVIDER: minimal centered small text at the compaction
			// moment — where the user currently is (the marker appends at the
			// record's tail). Clicking opens the full summary. The cut divider
			// is emitted by the fold loop at the kept boundary (see
			// projectView).
			pushRow(state, {
				id: marker.id,
				role: "user",
				parts: [
					{
					type: "data-compaction",
					id: `cm_${marker.id}`,
					data: { content: marker.content, details: marker.details as CompactionDetails },
				},
				],
			});
			return;
		}
		case "plan-block": {
			// No message of its own: splice into the preceding assistant
			// group, IN FLOW after the last successful plan_init call.
			const group = state.out[state.out.length - 1];
			if (!group || group.role !== "assistant") return;
			const idx = lastSuccessfulPlanInit(group.parts);
			if (idx === -1) return;
			const { block } = marker.details as { planCallId: string; block: PlanBlockData };
			const part: LhViewPart = { type: "data-plan-block", id: marker.id, data: block };
			state.owned?.add(part);
			ownRow(state, state.out.length - 1).parts.splice(idx + 1, 0, part);
			return;
		}
	}
}
