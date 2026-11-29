/** Three-way confidence (Guess / Fairly sure / Certain), sent to the engine
 *  as a percentage. The engine reads a value at or below chance (100 / n
 *  options) as "I think my answer is wrong", so Guess always sits just
 *  above chance. */
export const CONFIDENCE_CHOICES = ["guess", "fairly", "certain"] as const;
export type ConfidenceChoice = (typeof CONFIDENCE_CHOICES)[number];

export const CONFIDENCE_LABEL: Record<ConfidenceChoice, string> = {
	guess: "Guess",
	fairly: "Fairly sure",
	certain: "Certain",
};

/** The default, untouched choice. */
export const DEFAULT_CONFIDENCE_CHOICE: ConfidenceChoice = "fairly";

export function confidenceValue(choice: ConfidenceChoice, optionCount: number): number {
	if (choice === "certain") return 90;
	if (choice === "fairly") return 70;
	const n = Math.max(2, optionCount);
	return Math.min(65, Math.ceil(100 / n) + 10);
}

/** Back from a stored percentage to the label the learner picked. */
export function confidenceChoiceOf(value: number): ConfidenceChoice {
	if (value >= 85) return "certain";
	if (value >= 66) return "fairly";
	return "guess";
}
