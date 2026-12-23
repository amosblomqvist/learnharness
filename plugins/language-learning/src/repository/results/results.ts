/** The result of one judged word of one answer, read from its saved row. Pure: no database, no DOM.
 * The words on screen for each result are in repository/cards/result-view.ts. */

/** The five results. */
export const RESULTS = ["right", "helped", "miss", "saidAnotherWay", "didntKnow"] as const;
export type Result = typeof RESULTS[number];

/** The parts of a saved observation a result is read from. */
type ResultRow = { outcome: string | null; help: string | null; claim: string | null };

/** Right with no help is Right, right with any help is Helped, wrong or partial is a Miss, and the
 * dont_know claim is Didn't know. Any other claim is no result. "Said another way" leaves no row, so it never comes
 * from here. */
export function resultOf(row: ResultRow): Result | null {
  if (row.claim !== null) return row.claim === "dont_know" ? "didntKnow" : null;
  if (row.outcome === "right") return row.help === "none" ? "right" : "helped";
  if (row.outcome === "wrong" || row.outcome === "partial") return "miss";
  return null;
}

/** Every result but Right owes a retest. */
export function owes(result: Result): boolean {
  return result !== "right";
}
