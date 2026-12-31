"use client";

/**
 * The default-order resolution, CLIENT-SIDE (chunk 2, Platform interlude
 * bd68486): the UI mirrors defaultThinkingLevel from src/agent/models.ts
 * EXACTLY — first DEFAULT_THINKING_ORDER entry the model supports, else
 * the first supported level, else "off". One source of truth for the
 * ordering (the core barrel); this helper is its only client
 * interpretation, so a fresh model pick can auto-populate the SAME
 * level the engine would run for an unset record (owner ruling: the
 * ordering's ONLY purpose is first assignment — an explicit pick always
 * wins, and after a swap the WRITE clamps server-side, the signal
 * re-reads, and the clamped truth displays).
 */
import { CUSTOM_PROVIDER, DEFAULT_THINKING_ORDER, THINKING_LEVELS, type ModelCatalogEntry } from "@/src/core";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";

/** Display labels for the levels (shared by every trigger that shows
 *  one). Lowercase, always (owner refinement round, 2026-09-24): the
 *  level strings ARE the display form — the settings menus render them
 *  raw, so the composer pill and setup dialog must match, never Title
 *  Case. */
export const THINKING_LABEL: Record<string, string> = {
	off: "off",
	minimal: "minimal",
	low: "low",
	medium: "medium",
	high: "high",
	xhigh: "xhigh",
	max: "max",
};

/** A level as shown for one model. "off" reads "server default" where it sends
 *  nothing, because the server may still think. */
export function thinkingLabel(level: string, model?: { offUsesServerDefault?: boolean }): string {
	return level === "off" && model?.offUsesServerDefault ? "server default" : THINKING_LABEL[level] ?? level;
}

/** The level a fresh pick of `supported` populates with. Empty support
 *  (shouldn't happen — the catalog always reports at least ["off"])
 *  resolves "off", matching the server's fallback. */
export function defaultOrderLevel(supported: readonly ThinkingLevel[]): ThinkingLevel {
	for (const level of DEFAULT_THINKING_ORDER) {
		if (supported.includes(level)) return level;
	}
	return supported[0] ?? "off";
}

/** Read-only projection. Custom metadata can change without a model pick, so
 * show what Pi will run without overwriting the user's saved preference. Match
 * Pi's clamp: prefer the first supported level at or above the requested one,
 * then the highest supported level below it. The catalog is already in Pi order. */
export function displayedThinkingLevel(
	preferred: ThinkingLevel | undefined,
	model?: Pick<ModelCatalogEntry, "provider" | "supportedLevels">,
): ThinkingLevel | undefined {
	if (!preferred || model?.provider !== CUSTOM_PROVIDER.id) return preferred;
	const levels = model.supportedLevels;
	if (levels.includes(preferred)) return preferred;
	const requested = THINKING_LEVELS.indexOf(preferred);
	if (requested === -1) return levels[0] ?? "off";
	return levels.find(level => THINKING_LEVELS.indexOf(level) >= requested) ?? levels.at(-1) ?? "off";
}

/** An EXPLICIT level always rides — even when the fresh pick's model
 *  doesn't support it: the WRITE clamps it to the nearest supported level
 *  server-side (Platform's interlude bd68486 — the owner's swap-400 case
 *  now just works), and the cross-surface signal re-reads so the clamped
 *  truth displays. The ordering only assigns FIRST: when no explicit
 *  level exists, a fresh model pick populates the ordering's level for
 *  that model (chunk 2: the unset state can never re-enter). */
export function populateLevel(
	explicit: ThinkingLevel | undefined,
	supported: readonly ThinkingLevel[],
): ThinkingLevel {
	return explicit ?? defaultOrderLevel(supported);
}