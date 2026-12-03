/**
 * Hover text for the model menu (Claude-app style): one line per Claude
 * family, the Effort flyout's header, one line per thinking level, and the
 * fast-mode row. Text only; the menus own the tooltips.
 */

import { ANTHROPIC_FAST_MODE_MODELS, anthropicFastMode, fastModeSupported } from "@/src/core";

const FAMILY_HINTS: readonly (readonly [RegExp, string])[] = [
	[/opus/i, "Most capable, for complex reasoning and long work."],
	[/sonnet/i, "Balanced speed and intelligence for everyday work."],
	[/haiku/i, "Fastest, for quick questions and light tasks."],
	[/fable/i, "Requires usage credits."],
];

/** The family line for a Claude model (matched on id or name); undefined
 *  for every other model, which shows only its name and provider:id. */
export function modelFamilyHint(id: string, name: string | undefined): string | undefined {
	const haystack = `${id} ${name ?? ""}`;
	return FAMILY_HINTS.find(([pattern]) => pattern.test(haystack))?.[1];
}

export const EFFORT_HEADER = "Higher effort means more thorough responses, but takes longer and uses your limits faster.";

export const EFFORT_HINTS: Record<string, string> = {
	off: "No extended thinking.",
	minimal: "Barely thinks; quickest replies.",
	low: "Quick answers to simple questions.",
	medium: "Balanced speed and depth.",
	high: "Thinks longer on harder problems.",
	xhigh: "Deep reasoning; slower and uses more of your limits.",
	max: "Thinks as long as it needs; uses the most.",
};

/** The fast-mode row hint for the current model. */
export function fastModeHint(provider: string | undefined, id: string | undefined): string {
	if (!provider || !id) return "Pick a model first.";
	const price = anthropicFastMode(provider, id) ? ANTHROPIC_FAST_MODE_MODELS[id] : undefined;
	if (price) return `Up to 2.5× faster output at $${price.input} / $${price.output} per million tokens. Switching resets the prompt cache.`;
	if (fastModeSupported(provider, id)) return "Faster output from Claude Opus. May use usage credits.";
	return "Fast mode is available on Claude Opus 5.5 and Fable 5.2 only.";
}
