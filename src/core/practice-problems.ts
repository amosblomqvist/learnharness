/** The native common practice pose fields, shared unchanged by plugin poses. */
import { Type } from "typebox";

export const practiceProblemInputSchema = Type.Object({
	statement: Type.String({
		description:
			"REQUIRED — the problem as the learner sees it (markdown + LaTeX). Must be self-contained and " +
			"solvable from the session's material. NEVER announces the target proposition.",
	}),
	mode: Type.Union([Type.Literal("recall"), Type.Literal("discrimination"), Type.Literal("composition")], {
		description: "REQUIRED — the demand mode: recall, discrimination, or composition (bare words, no quotes).",
	}),
	target: Type.Optional(
		Type.Array(Type.String(), {
			minItems: 1,
			description:
				"The proposition id(s) this problem exercises, from the session context's [id] list — include when " +
				"the material is in the map; OMIT entirely when it is not (a topic session poses untagged problems). " +
				"Names are normalized to ids at the seam; an unknown proposition is rejected.",
		}),
	),
	modelSolution: Type.String({
		description: "REQUIRED — the full solution, moves in order, committed BEFORE the learner sees the problem. This IS the reveal — conclude shows it verbatim; never re-author it.",
	}),
});

/** A bound pose advertises only the target vocabulary of its own record. */
export function practiceTargetParameters<T extends { properties: Record<string, unknown> }>(schema: T, description: string | undefined): T {
	const { target, ...rest } = schema.properties;
	return {
		...schema,
		properties: description === undefined ? rest : { ...schema.properties, target: { ...(target as object), description } },
		...(description === undefined ? { additionalProperties: false } : {}),
	};
}
