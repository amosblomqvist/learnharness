import { isDeepStrictEqual } from "node:util";

/** In-memory accepted facts and provenance, supplied as plain data. These types do not define a file format. */
type Fact = string | number | boolean | null | readonly Fact[] | Facts;
interface Facts { readonly [name: string]: Fact }

/** The caller already authorized this observation, including its resolved item and any code overrides. */
export interface AcceptedObservation {
  /** Identity of the individual observation occurrence, not necessarily the identity of its whole source message. */
  readonly occurrenceId: string;
  readonly revision: string;
  readonly observationId: string;
  readonly itemId: string;
  readonly evidence: Facts;
  readonly interpretation: Facts;
  readonly provenance: Facts;
}

type ObservationPlan =
  | { readonly outcome: "append"; readonly observation: AcceptedObservation }
  | { readonly outcome: "duplicate" }
  | { readonly outcome: "conflict"; readonly observationId: string };

/** `find` returns the immutable accepted observation for this exact occurrence, or `undefined`.
 * Both `input` and the observation returned by `find` must be canonical plain data: objects with the ordinary
 * prototype, dense arrays, and `Fact` scalars. No `undefined`, Dates, functions, symbols, classes, storage rows,
 * null-prototype wrappers, or extra enumerable fields outside the observation DTO and its accepted payload.
 * Non-canonical data is unsupported: a nested class or null-prototype object can lose its prototype in the
 * snapshot and conflict with a replay of the same input.
 * A different revision at the same occurrence is a conflict, not a decision about which revision should survive.
 * Authority and atomic uniqueness belong to the writer, not this planner. */
export function planObservation(input: AcceptedObservation, find: (occurrenceId: string) => AcceptedObservation | undefined): ObservationPlan {
  const { occurrenceId, revision, observationId, itemId, evidence, interpretation, provenance } = input;
  const observation = { occurrenceId, revision, observationId, itemId, evidence, interpretation, provenance };
  const previous = find(occurrenceId);
  if (!previous) return { outcome: "append", observation: structuredClone(observation) };
  if (isDeepStrictEqual(previous, observation)) return { outcome: "duplicate" };
  return { outcome: "conflict", observationId: previous.observationId };
}
