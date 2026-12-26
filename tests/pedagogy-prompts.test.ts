import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

// Isolate LH_DATA_DIR before loading config-dependent modules.
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-pedagogy-prompts-"));
process.env.LH_DATA_DIR = TMP_DATA;

const teacherAgent = await import("../src/agent/teacher-agent.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

describe("pedagogy prompt refinements (voice, mental model, and teaching)", () => {
	const promptsRoot = path.resolve(import.meta.dirname, "../src/agent/prompts");

	it("delivers shared clarity, analogy-breakdown, and thinking-audit rules to Teacher and Practice without leaking Teacher pacing rules", () => {
		const voiceSource = fs.readFileSync(path.join(promptsRoot, "shared/10-voice.md"), "utf8");
		const mentalModelSource = fs.readFileSync(path.join(promptsRoot, "shared/16-mental-model.md"), "utf8");
		const teachingSource = fs.readFileSync(path.join(promptsRoot, "teacher/20-teaching.md"), "utf8");
		const teacherComposed = teacherAgent.composeInstructions("teacher");
		const practiceComposed = teacherAgent.composeInstructions("practice");
		const proberComposed = teacherAgent.composeInstructions("prober");

		// 1. Anti-telegraphic clarity + analogy breakdown (shared/10-voice.md -> Teacher + Practice)
		const voiceClarityRule = /concise means zero filler, never telegraphic[^\n]*causal "why"[^\n]*everyday image[^\n]*analogy[^\n]*breaks down/i;
		for (const [label, text] of [
			["shared/10-voice.md", voiceSource],
			["composeInstructions(teacher)", teacherComposed],
			["composeInstructions(practice)", practiceComposed],
		] as const) {
			assert.match(text, voiceClarityRule, `${label} must include anti-telegraphic clarity and analogy breakdown guidance`);
		}

		// 2-4. Thinking-field audit + anti-over-attribution + STT dictation tolerance (shared/16-mental-model.md -> Teacher + Practice)
		const thinkingAuditRule = /right pick paired with faulty reasoning in `thinking` is not mastery[^\n]*surface the flaw and verify the model before advancing/i;
		const overAttributionRule = /Credit only voiced reasoning[^\n]*never attribute unstated causal links[^\n]*name what he gave[^\n]*missing/i;
		const sttToleranceRule = /phonetic STT slips without nitpicking mic errors, never excusing concept swaps/i;
		for (const [label, text] of [
			["shared/16-mental-model.md", mentalModelSource],
			["composeInstructions(teacher)", teacherComposed],
			["composeInstructions(practice)", practiceComposed],
		] as const) {
			assert.match(text, thinkingAuditRule, `${label} must audit right-pick + faulty thinking before advancing`);
			assert.match(text, overAttributionRule, `${label} must forbid over-attribution of unstated causal links`);
			assert.match(text, sttToleranceRule, `${label} must tolerate phonetic STT slips without excusing concept swaps`);
		}

		// 5-6. Optional moves + two-turn misconception repair + stop cleanly & narrow focus on stalls (teacher/20-teaching.md -> Teacher only)
		const optionalMovesRule = /Optional moves \(by judgment, never a checklist\)[^\n]*vary one condition[^\n]*concrete case ↔ formal rule[^\n]*counterexample/i;
		const twoTurnRepairRule = /real conceptual misconception or swap[^\n]*repair in two turns[^\n]*fresh-case discriminating `quiz`/i;
		const stopAndNarrowRule = /Stop cleanly after posing; narrow focus on stalls[^\n]*without trailing tips or hidden clues[^\n]*hold the step without giving away the answer or advancing[^\n]*narrow the question's focus to one sub-step/i;
		for (const [label, text] of [
			["teacher/20-teaching.md", teachingSource],
			["composeInstructions(teacher)", teacherComposed],
		] as const) {
			assert.match(text, optionalMovesRule, `${label} must include judgment-based optional moves`);
			assert.match(text, twoTurnRepairRule, `${label} must include two-turn misconception repair with transfer verification`);
			assert.match(text, stopAndNarrowRule, `${label} must stop cleanly after posing and narrow focus on stalls`);
		}
		for (const [kind, text] of [
			["practice", practiceComposed],
			["prober", proberComposed],
		] as const) {
			assert.doesNotMatch(text, optionalMovesRule, `${kind} must not inherit Teacher optional moves`);
			assert.doesNotMatch(text, twoTurnRepairRule, `${kind} must not inherit Teacher two-turn repair`);
			assert.doesNotMatch(text, stopAndNarrowRule, `${kind} must not inherit Teacher pause/stall rules`);
		}

		// Isolation: Practice and shared segments must not leak Teacher prediction terminology
		assert.doesNotMatch(voiceSource, /predict/i, "shared/10-voice.md must stay free of /predict/i");
		assert.doesNotMatch(mentalModelSource, /predict/i, "shared/16-mental-model.md must stay free of /predict/i");
		assert.doesNotMatch(practiceComposed, /predict/i, "composeInstructions(practice) must stay free of /predict/i");
	});
});
