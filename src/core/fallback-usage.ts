/**
 * ONE MODEL CALL → SAVED USAGE STEPS. Anthropic can answer a request on a fallback model of its own
 * (a server-side fallback), and it bills the attempt that declined as well. Pi's Anthropic adapter,
 * patched by scripts/patch-pi.mjs, exposes both on the call's `usage.lhFallback`:
 *
 *   served    the model that answered (bare id), present when a fallback model answered
 *   declined  one entry per attempt that ran on another model first, with its own token counts
 *
 * Every place that saves a call's usage turns it into steps through here, so a fallback call is
 * recorded as the served call (with its `model` when it differs from the turn's) plus one
 * `fallbackDeclined` step per declined attempt, each priced at its own model's rates at read time.
 * Declined steps come first: the served call stays the last step of its message.
 *
 * Pure and client-safe. The fields are app metadata on Pi's `Usage`; nothing here reaches a provider.
 */

import type { Usage } from "@earendil-works/pi-ai";
import type { CallUsage } from "./contracts/chat.ts";
import { piUsageToStep, type UsageStepLike } from "./contracts/jobs.ts";

/** One attempt a provider ran on a model that then declined (cut off, handed to a fallback). */
export interface DeclinedAttempt {
	/** Bare model id, as the provider reports it. */
	model: string;
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cacheWrite1h: number;
}

/** What the patched adapter records on `Usage` once a server-side fallback is known. */
export interface UsageFallback {
	served?: string;
	declined: DeclinedAttempt[];
}

const count = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

/** The fallback record of a call's usage, validated; undefined when absent or malformed. */
export function usageFallback(usage: unknown): UsageFallback | undefined {
	const raw = (usage as { lhFallback?: unknown } | undefined)?.lhFallback;
	if (!raw || typeof raw !== "object") return undefined;
	const { served, declined } = raw as { served?: unknown; declined?: unknown };
	const attempts = Array.isArray(declined) ? declined.filter((entry): entry is DeclinedAttempt => !!entry && typeof entry === "object"
		&& typeof (entry as DeclinedAttempt).model === "string" && (entry as DeclinedAttempt).model !== ""
		&& [entry.input, entry.output, entry.cacheRead, entry.cacheWrite, entry.cacheWrite1h].every(count)) : [];
	const servedModel = typeof served === "string" && served !== "" ? served : undefined;
	return servedModel === undefined && attempts.length === 0 ? undefined : { ...(servedModel !== undefined ? { served: servedModel } : {}), declined: attempts };
}

/** A model call split into what was billed on which model: the declined attempts, then the served call. */
export interface BilledCall {
	/** Provider-qualified; set on a declined attempt always, on the served call only when it differs from the turn's model. */
	model?: string;
	fallbackDeclined?: true;
	usage: Pick<Usage, "input" | "output" | "cacheRead" | "cacheWrite" | "cacheWrite1h" | "reasoning">;
}

export function billedCalls(usage: Usage, turnModel: string): BilledCall[] {
	const fallback = usageFallback(usage);
	if (!fallback) return [{ usage }];
	const colon = turnModel.indexOf(":");
	const qualify = (model: string) => (colon < 0 ? model : `${turnModel.slice(0, colon)}:${model}`);
	const declined = fallback.declined.map((attempt): BilledCall => ({
		model: qualify(attempt.model), fallbackDeclined: true,
		usage: { input: attempt.input, output: attempt.output, cacheRead: attempt.cacheRead, cacheWrite: attempt.cacheWrite, cacheWrite1h: attempt.cacheWrite1h, reasoning: 0 },
	}));
	const served = fallback.served !== undefined && qualify(fallback.served) !== turnModel ? qualify(fallback.served) : undefined;
	return [...declined, { ...(served !== undefined ? { model: served } : {}), usage }];
}

/** The persisted steps for one model call of a turn run on `turnModel` ("provider:id"). */
export function callUsageSteps(usage: Usage, turnModel: string): CallUsage[] {
	return billedCalls(usage, turnModel).map((call) => ({
		inputTokens: call.usage.input,
		outputTokens: call.usage.output,
		cacheReadTokens: call.usage.cacheRead,
		cacheWriteTokens: call.usage.cacheWrite,
		cacheWrite1hTokens: call.usage.cacheWrite1h ?? 0,
		// Optional in pi's Usage — persisted as 0, never dropped.
		reasoningTokens: call.usage.reasoning ?? 0,
		...(call.model !== undefined ? { model: call.model } : {}),
		...(call.fallbackDeclined ? { fallbackDeclined: true as const } : {}),
	}));
}

/** The same split for a job's running totals (`accumulateJobUsage` takes one step at a time). */
export function jobUsageSteps(usage: Usage, turnModel: string): UsageStepLike[] {
	return billedCalls(usage, turnModel).map((call) => ({
		...piUsageToStep(call.usage),
		...(call.model !== undefined ? { model: call.model } : {}),
		...(call.fallbackDeclined ? { fallbackDeclined: true as const } : {}),
	}));
}
