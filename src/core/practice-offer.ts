import { Type, type Static } from "typebox";
import { Value } from "typebox/value";

/** The teacher's offer of a separate practice session: the input of the
 *  `offer_practice` tool. Clicking the card's button creates the session. */
export const offerPracticeInputSchema = Type.Object({
	topic: Type.String({ minLength: 1, description: "What the practice is about, in a few words." }),
	nodeIds: Type.Array(Type.String(), {
		minItems: 1,
		description: "Plan node ids the practice covers — validated against this session's plan map.",
	}),
	materials: Type.Optional(Type.Array(Type.String(), {
		description: "File paths of the course material the practice should draw from.",
	})),
	message: Type.String({
		minLength: 1,
		description:
			"The practice session's opening message, written as the learner's request — topic, what was covered, " +
			"material paths, the kind of problems wanted.",
	}),
});

export type OfferPracticeInput = Static<typeof offerPracticeInputSchema>;

/** The tool's record-facing result (the card renders from it). */
export interface OfferPracticeDetails {
	ok: true;
	topic: string;
	nodes: { id: string; title: string }[];
	materials: string[];
	message: string;
}

/** Boundary parse for the DISPLAY side: the call input, or undefined when
 *  it is malformed (a streaming partial or a rejected call). */
export function parseOfferPracticeInput(input: unknown): OfferPracticeInput | undefined {
	if (typeof input !== "object" || input === null) return undefined;
	if (!Value.Check(offerPracticeInputSchema, input)) return undefined;
	return Value.Clean(offerPracticeInputSchema, structuredClone(input)) as OfferPracticeInput;
}

/** The record-facing result, or undefined for any other output (an
 *  invalid-input result, a missing output). */
export function parseOfferPracticeDetails(output: unknown): OfferPracticeDetails | undefined {
	const o = output as Partial<OfferPracticeDetails> | null | undefined;
	if (!o || typeof o !== "object" || o.ok !== true) return undefined;
	if (typeof o.topic !== "string" || typeof o.message !== "string") return undefined;
	if (!Array.isArray(o.nodes) || !o.nodes.every((n) => n && typeof n.id === "string" && typeof n.title === "string")) return undefined;
	if (!Array.isArray(o.materials) || !o.materials.every((m) => typeof m === "string")) return undefined;
	return o as OfferPracticeDetails;
}

/** The practice session's first message: the teacher's words plus the app's
 *  own lines (topic, covered node titles, material paths) — always present,
 *  whatever the teacher wrote. */
export function practiceOpeningMessage(details: Pick<OfferPracticeDetails, "topic" | "nodes" | "materials" | "message">): string {
	const lines = [details.message.trim(), "", `Topic: ${details.topic}`];
	if (details.nodes.length > 0) lines.push(`Covered: ${details.nodes.map((n) => n.title).join("; ")}`);
	if (details.materials.length > 0) lines.push(`Materials: ${details.materials.join("; ")}`);
	return lines.join("\n");
}
