/** From observation to schedule. Pure. */
import { createSchedule, dayBounds, rate, type Rating, type Schedule, type SchedulerSettings } from "./scheduler.ts";

export interface RatedObservation {
  id: number;
  occurred_at: string;
  outcome: string | null;
  help: string | null;
  claim: string | null;
  /** The observation's task; a right unprompted use does not rate. Missing reads as no task. */
  task?: string | null;
}

/** Only unaided evidence and the "don't know" claims rate. Never Easy. A right unprompted use does not
 * rate, so it does not move the review date; a wrong or partial one rates as any answer does. */
export function ratingOf(o: Pick<RatedObservation, "outcome" | "help" | "claim" | "task">): Rating | null {
  if (o.claim === "dont_know" || o.claim === "asked_meaning") return 1;
  if (o.claim) return null;
  if (o.help !== "none") return null;
  if (o.task === "unprompted" && o.outcome === "right") return null;
  if (o.outcome === "right") return 3;
  if (o.outcome === "partial") return 2;
  if (o.outcome === "wrong") return 1;
  return null;
}

/** Apply an item's new observations to its schedule, in time order, at each message's time.
 * Returns the schedule unchanged when nothing rates and a row exists; null only for an empty list without a row. */
export function applyRatings(schedule: Schedule | null, observations: RatedObservation[], settings: SchedulerSettings): Schedule | null {
  const ordered = [...observations].sort((a, b) => Date.parse(a.occurred_at) - Date.parse(b.occurred_at) || a.id - b.id);
  let current = schedule;
  for (const o of ordered) {
    const rating = ratingOf(o);
    if (rating === null) continue;
    const at = Date.parse(o.occurred_at);
    if (current?.last_review != null && at <= current.last_review) continue; // Late rating
    current = rate(current ?? createSchedule(at), rating, at, settings);
  }
  // Fallback: due at the start of the next study day after the item's first observation.
  if (!current && ordered.length) current = createSchedule(dayBounds(Date.parse(ordered[0]!.occurred_at), settings.dayStart ?? 4).end);
  return current;
}
