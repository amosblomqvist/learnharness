"use client";

import { defaultOrderLevel } from "@/src/core";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";

/** Lowercase: the settings menus render level strings raw, and every trigger must match. */
export const THINKING_LABEL: Record<string, string> = {
	off: "off",
	minimal: "minimal",
	low: "low",
	medium: "medium",
	high: "high",
	xhigh: "xhigh",
	max: "max",
};

/** An explicit level always rides, even when the new model lacks it (the write clamps it server-side).
 *  Otherwise the ordering's level for that model. */
export function populateLevel(
	explicit: ThinkingLevel | undefined,
	supported: readonly ThinkingLevel[],
): ThinkingLevel {
	return explicit ?? defaultOrderLevel(supported);
}