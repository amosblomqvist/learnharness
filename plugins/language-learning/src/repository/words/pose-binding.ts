/** An exact saved pose occurrence and one of its target slots. Both identities are supplied by the caller. */
export interface PoseSlot {
  readonly occurrenceId: string;
  readonly slot: string;
}

/** An already validated and normalized introduction, not the word's current meaning or spelling. */
interface WordIntroduction {
  readonly language: string;
  readonly kind: "word" | "expression";
  readonly form: string;
  readonly formKey: string;
  readonly meaning: string;
}

/** The caller has already established that this successful pose may bind this item and, if present, introduce it. */
export interface AuthorizedPoseBinding extends PoseSlot {
  readonly itemId: string;
  /** Absent when the authorized target refers to an existing word. */
  readonly introduction?: WordIntroduction;
}

type PoseBindingPlan =
  | { readonly outcome: "append"; readonly binding: AuthorizedPoseBinding }
  | { readonly outcome: "duplicate" }
  | { readonly outcome: "conflict"; readonly itemId: string };

/** Plan a binding without resolving words by form. `find` returns the immutable original binding for this exact
 * `(occurrenceId, slot)`, or `undefined`; it never reconstructs a binding from today's word.
 * The future writer owns authority and must enforce slot uniqueness atomically with the write. */
export function planPoseBinding(input: AuthorizedPoseBinding, find: (slot: PoseSlot) => AuthorizedPoseBinding | undefined): PoseBindingPlan {
  const { occurrenceId, slot, itemId, introduction } = input;
  const previous = find({ occurrenceId, slot });
  if (previous) {
    if (previous.itemId === itemId && sameIntroduction(previous.introduction, introduction)) return { outcome: "duplicate" };
    return { outcome: "conflict", itemId: previous.itemId };
  }
  return { outcome: "append", binding: { occurrenceId, slot, itemId, ...(introduction ? { introduction: { ...introduction } } : {}) } };
}

function sameIntroduction(a: WordIntroduction | undefined, b: WordIntroduction | undefined): boolean {
  if (!a || !b) return a === b;
  return a.language === b.language && a.kind === b.kind && a.form === b.form && a.formKey === b.formKey && a.meaning === b.meaning;
}
