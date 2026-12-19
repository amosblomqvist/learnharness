import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore } from "@earendil-works/pi-ai";
import { renderWithInteractionLayers } from "./interaction-layer-render.tsx";

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-formula-ref-"));
process.env.LH_DATA_DIR = TMP_ROOT;
process.env.LH_AUTH_FILE = path.join(TMP_ROOT, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");
after(() => fs.rmSync(TMP_ROOT, { recursive: true, force: true }));

const {
	FORMULA_REFERENCE_MODES,
	isFormulaReferenceMode,
	resolveSettings,
	resolvedFormulaReferenceMode,
	sanitizeUserSettings,
} = await import("../src/core/index.ts");
const {
	clampChatLevel,
	parseAgentSettingsBody,
	parseSettingsBody,
	stores,
} = await import("../src/server/index.ts");
const {
	createPracticeAgent,
	createProberAgent,
	createTeacherAgent,
	formulaReferenceRule,
} = await import("../src/agent/teacher-agent.ts");
const { AgentSection, composeFormulaReference } = await import("../components/settings/agent-section.tsx");
const { ModelControl } = await import("../components/model-picker.tsx");

function fauxEngine() {
	const faux = createFauxCore({});
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

describe("3-mode question formula reference (off / sheet / exact)", () => {
	it("sanitizes formulaReference settings and validates modes strictly", () => {
		assert.deepEqual([...FORMULA_REFERENCE_MODES], ["off", "sheet", "exact"]);
		for (const mode of FORMULA_REFERENCE_MODES) {
			assert.equal(isFormulaReferenceMode(mode), true);
			assert.deepEqual(
				sanitizeUserSettings({ version: 1, agent: { formulaReference: { mode } } })?.agent?.formulaReference,
				{ mode },
			);
			assert.deepEqual(parseAgentSettingsBody({ formulaReference: { mode } }), {
				ok: true,
				settings: { formulaReference: { mode } },
			});
			assert.deepEqual(
				parseSettingsBody({ model: { provider: "openai", id: "gpt-4o" }, thinkingLevel: "medium", formulaMode: mode }),
				{
					ok: true,
					settings: { model: { provider: "openai", id: "gpt-4o" }, thinkingLevel: "medium", formulaMode: mode },
				},
			);
		}

		assert.equal(isFormulaReferenceMode("custom"), false);
		assert.equal(sanitizeUserSettings({ version: 1, agent: { formulaReference: { mode: "custom" } } })?.agent?.formulaReference, undefined);
		assert.deepEqual(sanitizeUserSettings({ version: 1, agent: { formulaReference: {} } })?.agent?.formulaReference, {});
		assert.equal(parseAgentSettingsBody({ formulaReference: "sheet" }).ok, false);
		assert.equal(parseAgentSettingsBody({ formulaReference: { mode: "bad" } }).ok, false);
		assert.equal(parseSettingsBody({ formulaMode: "bad" }).ok, false);
	});

	it("preserves formulaMode through clampChatLevel and resolves per-chat override -> global -> off", () => {
		const clamped = clampChatLevel(
			{ model: { provider: "openai", id: "gpt-4o" }, thinkingLevel: "high", formulaMode: "sheet" },
			null,
		);
		assert.equal(clamped.formulaMode, "sheet");

		const defaultEffective = resolveSettings({ version: 1 });
		assert.equal(resolvedFormulaReferenceMode(defaultEffective), "off");
		assert.equal(resolvedFormulaReferenceMode(defaultEffective, "exact"), "exact");

		const globalSheet = resolveSettings({ version: 1, agent: { formulaReference: { mode: "sheet" } } });
		assert.equal(resolvedFormulaReferenceMode(globalSheet), "sheet");
		assert.equal(resolvedFormulaReferenceMode(globalSheet, "off"), "off");
		assert.equal(resolvedFormulaReferenceMode(globalSheet, "exact"), "exact");
	});

	it("builds distinct English-only prompt rules and wires them into Prober, Teacher, and Practice agents", () => {
		assert.equal(formulaReferenceRule("off"), undefined);

		const sheetRule = formulaReferenceRule("sheet");
		assert.ok(sheetRule);
		assert.match(sheetRule, /2–4 relevant formulas/i);
		assert.match(sheetRule, /never.*indicate which formula/i);
		assert.match(sheetRule, /discrimination intact/i);

		const exactRule = formulaReferenceRule("exact");
		assert.ok(exactRule);
		assert.match(exactRule, /exact formula\(s\)/i);
		assert.match(exactRule, /symbol definitions/i);
		assert.match(exactRule, /Never reveal solution steps/i);

		const engine = fauxEngine();
		const proberOff = createProberAgent(
			{ chatId: "c1", chatStore: stores.chatStore, jobStore: stores.jobStore, deliver: () => {}, spawn: () => {} },
			{ engine, formulaReferenceMode: "off" },
		);
		const proberSheet = createProberAgent(
			{ chatId: "c1", chatStore: stores.chatStore, jobStore: stores.jobStore, deliver: () => {}, spawn: () => {} },
			{ engine, formulaReferenceMode: "sheet" },
		);
		const teacherExact = createTeacherAgent(undefined, { engine, formulaReferenceMode: "exact" });
		const practiceSheet = createPracticeAgent(
			{ chatId: "c1", chatStore: stores.chatStore },
			{ engine, formulaReferenceMode: "sheet" },
		);

		assert.ok(!proberOff.state.systemPrompt.includes("Reference Formula Sheet"));
		assert.ok(!proberOff.state.systemPrompt.includes("Open-Book Reference Formulas"));
		assert.ok(proberSheet.state.systemPrompt.includes(sheetRule));
		assert.ok(teacherExact.state.systemPrompt.includes(exactRule));
		assert.ok(practiceSheet.state.systemPrompt.includes(sheetRule));
	});

	it("composeFormulaReference preserves sibling agent settings and UI components render formula switches", () => {
		const prev = {
			workerRequestConcurrency: 3,
			graphTools: { enabled: false },
			tools: { research: false, quiz: true },
			prompts: { "teacher/05-method.md": true },
		};
		assert.deepEqual(composeFormulaReference(prev, "exact"), {
			...prev,
			formulaReference: { mode: "exact" },
		});

		const settingsHtml = renderWithInteractionLayers(
			React.createElement(AgentSection, {
				agent: { formulaReference: { mode: "sheet" } },
				models: undefined,
				graph: undefined,
				compaction: undefined,
				onSectionChange: () => true,
				onModelsChange: () => {},
				onCompactionChange: () => true,
			}),
		);
		assert.match(settingsHtml, /data-testid="formula-reference-row"/);
		assert.match(settingsHtml, /Question formulas/);
		assert.match(settingsHtml, /role="radio"[^>]*aria-checked="true"[^>]*data-testid="formula-reference-sheet"|data-testid="formula-reference-sheet"[^>]*aria-checked="true"/);

		const pickerHtml = renderWithInteractionLayers(React.createElement(ModelControl, { chatId: "c1" }));
		assert.match(pickerHtml, /data-testid="stats-formula"[^>]*>.*Formulas: Off/);
	});
});
