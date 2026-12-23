/** Pure assessment-trigger math. Weights are never stored. */
import type { Claim, Help, Outcome, Settings, Task } from "../sessions/settings.ts";

export const LEVELS = ["unknown", "claimed", "recognizes", "understands", "produces_with_help", "produces"] as const;
export type Level = typeof LEVELS[number];

export interface ObservationFacts {
  task: Task | null;
  help: Help | null;
  outcome: Outcome | null;
  claim: Claim | null;
}

export function weight(o: ObservationFacts, s: Settings): number {
  if (o.claim) return s.claim[o.claim];
  if (!o.task || !o.help || !o.outcome) return 0;
  return s.task[o.task] * s.help[o.help] * s.outcome[o.outcome];
}

/** Down: any wrong at understands or above. Up: an unaided correct free
 * recall or unprompted use while the item is unknown/claimed (or unassessed). */
export function contradicts(o: ObservationFacts, level: Level | null): boolean {
  const rank = LEVELS.indexOf(level ?? "unknown");
  if (o.outcome === "wrong" && rank >= LEVELS.indexOf("understands")) return true;
  return o.outcome === "right" && o.help === "none" && (o.task === "free_recall" || o.task === "unprompted") &&
    rank <= LEVELS.indexOf("claimed");
}

export type Due = { due: false } | { due: true; trigger: "threshold" | "contradiction" };

export function dueStatus(newObservations: ObservationFacts[], level: Level | null, s: Settings): Due {
  if (newObservations.length === 0) return { due: false };
  if (newObservations.some(o => contradicts(o, level))) return { due: true, trigger: "contradiction" };
  const total = newObservations.reduce((sum, o) => sum + weight(o, s), 0);
  return total >= s.threshold ? { due: true, trigger: "threshold" } : { due: false };
}
