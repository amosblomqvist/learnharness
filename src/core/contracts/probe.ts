// The first probe_done call in the transcript ends the probe phase; the teacher agent is built from there on.
import { Type, type Static } from "typebox";

export interface ProbeStrand {
	strand: string;
	assessment: string;
}

export interface ProbeAssessment {
	strands: ProbeStrand[];
	summary?: string;
}

export interface ProbeDoneInput {
	assessment: ProbeAssessment;
}

// The tool and the UI parse with this same schema, so anything valid at the boundary is parseable by consumers.
export const probeDoneInputSchema = Type.Object({
	assessment: Type.Object(
		{
			strands: Type.Array(
				Type.Object({
					strand: Type.String({
						description:
							"The dependency strand (e.g. 'the derivative as a limit') — a name the plan can hang a node on.",
					}),
					assessment: Type.String({
						description:
							"Describe what the learner reliably reasons from (the floor) and where their reasoning runs out (the ceiling), " +
							"as supported by the evidence. Include relevant misconceptions and distinguish untested bounds from observed gaps.",
					}),
				}),
				{ minItems: 1, description: "The strands the lesson depends on, with what the evidence shows and what still needs checking." },
			),
			summary: Type.Optional(
				Type.String({
					description: "Optional overall synthesis: the learner's goal and where teaching should start.",
				}),
			),
		},
		{ description: "The learner assessment — the probe's distilled output." },
	),
});

// Compile-time check that the schema's static type matches ProbeDoneInput.
const probeDoneSchemaLock = (v: Static<typeof probeDoneInputSchema>): ProbeDoneInput => v;
void probeDoneSchemaLock;

export interface ProbeDoneResult {
	ok: boolean;
	/** Refusal reason when ok is false. */
	error?: string;
}

// The assessment already lives in the call's arguments, so the result must not echo it back into every future context.
export const PROBE_DONE_ACK_TEXT =
	"Assessment recorded — it is shown to the learner now and the teacher plans from it. Say your closing sentence and end your turn; the teaching phase takes over from here.";
