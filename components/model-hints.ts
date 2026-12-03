/**
 * Hover text for the model menu (Claude-app style): one line per Claude
 * family, the Effort flyout's header, one line per thinking level, and the
 * fast-mode row. Text only; the menus own the tooltips.
 */

import { ANTHROPIC_FAST_MODE_MODELS, CLAUDE_CODE_PROVIDER, CLAUDE_CODE_ROUTED_PROVIDER, anthropicFastMode, fastModeSupported } from "@/src/core";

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

/** The fast-mode row hint for the current model, on the route serving it
 *  (`route` "claude-code": an Anthropic model run through Claude Code). */
export function fastModeHint(provider: string | undefined, id: string | undefined, route?: string): string {
	if (!provider || !id) return "Pick a model first.";
	const served = route === CLAUDE_CODE_PROVIDER ? CLAUDE_CODE_PROVIDER : provider;
	const price = anthropicFastMode(served, id) ? ANTHROPIC_FAST_MODE_MODELS[id] : undefined;
	if (price) return `Up to 2.5× faster output at $${price.input} / $${price.output} per million tokens. Switching resets the prompt cache.`;
	if (fastModeSupported(served, id)) return "Faster output from Claude Opus. May use usage credits.";
	return served === CLAUDE_CODE_PROVIDER
		? "Fast mode through Claude Code is available on Claude Opus 5.x and 4.8 only."
		: "Fast mode is available on Claude Opus 5.5 and Fable 5.2 only.";
}

/** The hover detail for one menu model: Claude models name the route that
 *  serves them now; others show provider:id. */
export function modelRouteDetail(model: { provider: string; id: string; route?: string }): string {
	if (model.provider !== CLAUDE_CODE_ROUTED_PROVIDER) return `${model.provider}:${model.id}`;
	return `${model.id} · ${model.route === CLAUDE_CODE_PROVIDER ? "via Claude Code (your Claude sign-in)" : "Anthropic API key"}`;
}
