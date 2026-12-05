// The first probe_done call in the transcript ends the probe phase; the teacher agent is built from there on.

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

export interface ProbeDoneResult {
	ok: boolean;
	/** Refusal reason when ok is false. */
	error?: string;
}

// The assessment already lives in the call's arguments, so the result must not echo it back into every future context.
export const PROBE_DONE_ACK_TEXT =
	"Assessment recorded — it is shown to the learner now and the teacher plans from it. Say your closing sentence and end your turn; the teaching phase takes over from here.";
