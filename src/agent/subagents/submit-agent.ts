/**
 * runSubmitAgent — the shared single-submit agent seam (moved verbatim from
 * extraction.ts): one TypeBox-validated submit
 * call is the whole deliverable (a pi agent purely so the model can retry a
 * schema-invalid call). The submitted value is captured from the execute
 * seam, which only fires on a schema-valid call — the ??-fill (the old zod
 * defaults) applies at the capture.
 */

import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import type { AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import type { TSchema } from "typebox";
import { invalidInputResult, toToolResult } from "../tool-execute.ts";
import type { ModelRole } from "../../../config.ts";
import type { PiEngine } from "../models.ts";
import { runSubagent } from "./pi-run.ts";
import { healToolRecord } from "../tools/heal.ts";
import { healEncodedArguments } from "../../core/argument-heal.ts";

// ── the weak-model string-heal (owner, 2026-09-28; moved here from
// extraction.ts with the digest-aware redesign, 2026-09-30 — the heal
// is wire-format medicine shared by every submit agent) ──
//
// OpenRouter log evidence: weak models under a big submit payload often
// emit a whole array as ONE JSON-STRING instead of a native array
// ("propositions.0: must be object"). pi-agent-core runs
// `prepareArguments` BEFORE TypeBox validation — the sanctioned shim
// point (same doctrine as restoreMathEscapes at the display seam: heal
// weak-model wire behavior, don't punish it with a retry). Best-effort:
// heal only a string that parses to an array; anything else passes
// through untouched and fails validation exactly as before.
export function healStringifiedArrays(raw: unknown): unknown {
	if (typeof raw !== "object" || raw === null) return raw;
	const out: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
	for (const key of ["propositions", "chains"]) {
		const v = out[key];
		if (typeof v !== "string" || v.trim().length === 0) continue;
		try {
			const parsed: unknown = JSON.parse(v);
			if (Array.isArray(parsed)) out[key] = parsed;
		} catch {
			// not a clean stringify (e.g. truncated) — leave for validation
		}
	}
	return out;
}

/** The run ended without an accepted submit call. `model` is the last
 *  reply's provider-qualified id (the usage-stamp form) — a structured
 *  field, so the user-facing message never echoes raw error text. */
export class SubmitMissingError extends Error {
	constructor(
		message: string,
		public readonly role: ModelRole,
		public readonly model: string | undefined,
	) {
		super(message);
		this.name = "SubmitMissingError";
	}
}

/** The one reminder turn (#1495): sent when the model ended its turn with
 *  text instead of the submit call. Every current submit tool accepts
 *  empty lists. */
const submitReminder = (toolName: string) =>
	`Your reply did not call ${toolName}, so nothing was submitted. Call ${toolName} now. If there is nothing to report, call it with empty lists.`;

export async function runSubmitAgent<T>(opts: {
	role: ModelRole;
	toolName: string;
	toolDescription: string;
	parameters: TSchema;
	/** Weak-model tolerance: the old zod `.default()`s, applied to the
	 *  schema-valid raw input at the submit seam. */
	fill: (input: any) => T;
	systemPrompt: string;
	prompt: string;
	engine: PiEngine | undefined;
	signal: AbortSignal | undefined;
	onStep: (usage: Usage, model: string, step: number, finishReason: string, tools: string) => void;
	neverSubmitted: string;
	/** Extra tools beside the submit call (the auditor's graph-exploration
	 *  set, 2026-09-27): a small agentic loop instead of a bare retry. */
	extraTools?: Record<string, AgentTool<any>>;
	/** Optional assistant-turn cap; omitted = no turn-count limit. */
	maxTurns?: number;
	/** Debug: raw provider-event recording key (LH_PROVIDER_EVENTS=1). */
	chatId?: string;
	/** Weak-model argument heal at pi's prepareArguments seam (runs BEFORE
	 *  TypeBox validation — the sanctioned shim point). Identity by
	 *  default; extraction wires healStringifiedArrays here. */
	prepareArguments?: (args: unknown) => unknown;
	/** Semantic validation at the submit seam: the value is schema-valid
	 *  but may violate a PIPELINE law (coverage, echo-equality). Returning
	 *  a problem string yields an isError result (invalidInputResult) →
	 *  the model can correct its submission. null = accept. */
	validate?: (value: T) => string | null;
}): Promise<T> {
	let submitted: T | undefined;
	const tools: AgentTool<any>[] = [
		// healToolRecord (owner, 2026-10-09): the standard argument heal
		// over the extra tools (the auditor's graph set) — same as every
		// registry.
		...(opts.extraTools ? Object.values(healToolRecord(opts.extraTools)) : []),
		{
			name: opts.toolName,
			label: opts.toolName,
			description: opts.toolDescription,
			parameters: opts.parameters,
			prepareArguments: (args) =>
				// The standard heal composes AFTER the caller's shim (the
				// whitehead generalization, 2026-10-09) — extraction's
				// healStringifiedArrays stays the inner pass.
				healEncodedArguments(
					opts.prepareArguments ? opts.prepareArguments(args) : args,
					opts.parameters,
				) as never,
			execute: async (_toolCallId, input) => {
				const value = opts.fill(input);
				const problem = opts.validate?.(value) ?? null;
				if (problem) return invalidInputResult(opts.toolName, [problem]);
				submitted = value;
				return toToolResult(submitted);
			},
		} satisfies AgentTool<any>,
	];
	const run = (input: { prompt: string } | { messages: AgentMessage[] }, stepOffset: number, maxTurns: number | undefined) =>
		runSubagent(tools, {
			role: opts.role,
			engine: opts.engine,
			systemPrompt: opts.systemPrompt,
			...input,
			maxTurns,
			abortSignal: opts.signal,
			chatId: opts.chatId,
			onAssistantMessage: (message, step) =>
				opts.onStep(
					message.usage,
					// Provider-qualified stamp (model slots wave, 2026-09-20):
					// pi reports the bare id; usage stamps carry provider:id to
					// match the price table's uniform keys.
					`${message.provider}:${message.model}`,
					stepOffset + step,
					message.stopReason,
					message.content.filter((c) => c.type === "toolCall").map((c) => (c as { name: string }).name).join(", ") || "(none)",
				),
			shouldStop: (_message, toolResults) => toolResults.some((r) => r.toolName === opts.toolName && !r.isError),
		});
	const assistants = (messages: AgentMessage[]) =>
		messages.filter((m) => (m as { role?: string }).role === "assistant") as AssistantMessage[];

	const first = await run({ prompt: opts.prompt }, 0, opts.maxTurns);
	let last = assistants(first.newMessages).at(-1);
	const turnsUsed = assistants(first.newMessages).length;
	// At most ONE reminder (#1495), only when the model stopped on plain
	// text and the turn budget has room. An abort already threw above, and
	// runSubagent refuses to start on an aborted signal.
	if (
		!submitted &&
		last?.stopReason === "stop" &&
		!last.content.some((c) => c.type === "toolCall") &&
		(opts.maxTurns === undefined || turnsUsed < opts.maxTurns)
	) {
		const reminded = await run(
			{
				messages: [...first.newMessages, { role: "user", content: submitReminder(opts.toolName), timestamp: Date.now() }],
			},
			turnsUsed,
			opts.maxTurns === undefined ? undefined : opts.maxTurns - turnsUsed,
		);
		last = assistants(reminded.newMessages).at(-1) ?? last;
	}
	if (!submitted) throw new SubmitMissingError(opts.neverSubmitted, opts.role, last ? `${last.provider}:${last.model}` : undefined);
	return submitted;
}
