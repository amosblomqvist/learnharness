import type { LearningLanguage } from "../core/settings.ts";

/** Runtime instruction appended only for non-default learning languages.
 *  Tool names, JSON contracts, identifiers and model names remain unchanged. */
export function learningLanguageInstruction(language: LearningLanguage = "en"): string {
	if (language === "en") return "";
	return [
		"LEARNING LANGUAGE",
		"Conduct the lesson, practice, side conversation, research brief and generated learning materials in Russian.",
		"Preserve original English technical terms, API names, tool names, JSON keys and model identifiers when they are useful for accuracy or learning.",
		"Keep the established teaching method, structure, evidence standards and user prompt overrides unchanged.",
	].join("\n");
}

export function withLearningLanguage(prompt: string, language: LearningLanguage = "en"): string {
	const instruction = learningLanguageInstruction(language);
	return instruction ? `${prompt}\n\n---\n\n${instruction}` : prompt;
}
