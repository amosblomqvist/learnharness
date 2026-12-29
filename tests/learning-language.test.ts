import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { learningLanguageInstruction, withLearningLanguage } from "@/src/agent/learning-language";

describe("learning language", () => {
	it("leaves English prompts unchanged", () => {
		assert.equal(withLearningLanguage("Teach this topic.", "en"), "Teach this topic.");
		assert.equal(learningLanguageInstruction("en"), "");
	});

	it("adds Russian teaching guidance without translating contracts", () => {
		const prompt = withLearningLanguage("Use the probe_done tool and preserve JSON keys.", "ru");
		assert.match(prompt, /in Russian/);
		assert.match(prompt, /probe_done/);
		assert.match(prompt, /JSON/);
	});
});
