import { claudeCodeFastMode } from "./contracts/claude-code.ts";

/** Anthropic API models that accept `speed: "fast"` on a plain Messages
 *  request (no beta flag). Opus 5.5 runs at 2x price ($8 / $40 per MTok),
 *  Fable 5.2 at $16 / $80. Changing speed invalidates the prompt cache. */
export const ANTHROPIC_FAST_MODE_MODELS: Readonly<Record<string, { input: number; output: number }>> = {
	"claude-opus-5-5": { input: 8, output: 40 },
	"claude-fable-5-2": { input: 16, output: 80 },
};

/** The `anthropic` API route (API key or Claude sign-in). */
export function anthropicFastMode(provider: string, id: string): boolean {
	return provider === "anthropic" && Object.hasOwn(ANTHROPIC_FAST_MODE_MODELS, id);
}

/** Whether a model accepts the app's fast-mode toggle: the Anthropic API
 *  models above, or Claude Code's Opus 5.x / 4.8 (`--fast-mode on`). */
export function fastModeSupported(provider: string, id: string): boolean {
	return anthropicFastMode(provider, id) || claudeCodeFastMode(provider, id);
}
