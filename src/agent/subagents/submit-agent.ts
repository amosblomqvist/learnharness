// One validated submit call is the whole deliverable; it runs as a pi agent only so the
// model can retry a schema-invalid call.

import type { Usage } from "@earendil-works/pi-ai";
import type { AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import type { TSchema } from "typebox";
import { invalidInputResult, toToolResult } from "../tool-execute.ts";
import type { ModelRole } from "../../../config.ts";
import type { PiEngine } from "../models.ts";
import { runSubagent } from "./pi-run.ts";
import { healToolRecord } from "../tools/heal.ts";
import { healEncodedArguments } from "../../core/argument-heal.ts";

// Weak models under a big payload often send a whole array as one JSON string.
// Heal only a string that parses to an array; anything else fails validation as usual.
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

export async function runSubmitAgent<T>(opts: {
	role: ModelRole;
	toolName: string;
	toolDescription: string;
	parameters: TSchema;
	// Defaults for weak models, applied to the schema-valid input.
	fill: (input: any) => T;
	systemPrompt: string;
	prompt: string;
	// Instead of `prompt`: an opening transcript.
	messages?: AgentMessage[];
	engine: PiEngine;
	signal: AbortSignal | undefined;
	/** `ms`: the call's wall time, from its request to its last token. */
	onStep: (usage: Usage, model: string, step: number, finishReason: string, tools: string, ms: number) => void;
	// A function gets the model's final text.
	neverSubmitted: string | ((finalText: string) => string);
	extraTools?: Record<string, AgentTool<any>>;
	// Omitted = no turn limit.
	maxTurns?: number;
	chatId?: string;
	// Runs before schema validation.
	prepareArguments?: (args: unknown) => unknown;
	// Checks beyond the schema; a problem string goes back to the model as an error. null = accept.
	validate?: (value: T) => string | null;
	/** Other tools that also deliver the value: `toValue` builds it from their input, or names the problem. `validate` still applies. */
	alternates?: { name: string; description: string; parameters: TSchema; toValue: (input: any) => { value: T } | { problem: string } }[];
}): Promise<T> {
	let submitted: T | undefined;
	const result = await runSubagent(
		[
		...(opts.extraTools ? Object.values(healToolRecord(opts.extraTools)) : []),
			{
				name: opts.toolName,
				label: opts.toolName,
				description: opts.toolDescription,
				parameters: opts.parameters,
				prepareArguments: (args) =>
					// The standard heal runs after the caller's shim.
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
			...(opts.alternates ?? []).map((a) => ({
				name: a.name,
				label: a.name,
				description: a.description,
				parameters: a.parameters,
				prepareArguments: (args: unknown) => healEncodedArguments(args, a.parameters) as never,
				execute: async (_toolCallId: string, input: unknown) => {
					const built = a.toValue(input);
					if ("problem" in built) return invalidInputResult(a.name, [built.problem]);
					const problem = opts.validate?.(built.value) ?? null;
					if (problem) return invalidInputResult(a.name, [problem]);
					submitted = built.value;
					return toToolResult(submitted);
				},
			}) satisfies AgentTool<any>),
		],
		{
			role: opts.role,
			engine: opts.engine,
			systemPrompt: opts.systemPrompt,
			...(opts.messages ? { messages: opts.messages } : { prompt: opts.prompt }),
			maxTurns: opts.maxTurns,
			abortSignal: opts.signal,
			chatId: opts.chatId,
			onAssistantMessage: (message, step) =>
				opts.onStep(
					message.usage,
					// The price table is keyed by provider:id; pi reports the bare id.
					`${message.provider}:${message.model}`,
					step,
					message.stopReason,
					message.content.filter((c) => c.type === "toolCall").map((c) => (c as { name: string }).name).join(", ") || "(none)",
					Date.now() - message.timestamp,
				),
			shouldStop: (_message, toolResults) => toolResults.some((r) => (r.toolName === opts.toolName || opts.alternates?.some((a) => a.name === r.toolName)) && !r.isError),
		},
	);
	if (!submitted) throw new Error(typeof opts.neverSubmitted === "function" ? opts.neverSubmitted(result.text) : opts.neverSubmitted);
	return submitted;
}
