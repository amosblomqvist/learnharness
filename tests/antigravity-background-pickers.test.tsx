import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AntigravityBackgroundOffNote, AntigravityEmptySlotNote, antigravityBackgroundModels } from "../components/settings/antigravity-status.tsx";
import { WaitingFollowUpsNotice } from "../components/chat.tsx";
import { resolveAntigravityCompactionSpec } from "../src/core/settings-resolution.ts";

const models = [{ provider: "antigravity", id: "claude-opus-5-5" }, { provider: "openrouter", id: "cheap" }];

test("background-tier pickers list Antigravity only while background use is on", () => {
	assert.deepEqual(antigravityBackgroundModels(models, true), models);
	assert.deepEqual(antigravityBackgroundModels(models, false), [models[1]]);
	assert.deepEqual(antigravityBackgroundModels(models, undefined), [models[1]]);
});

test("a saved Antigravity pick is marked only once background use is known to be off", () => {
	const note = (provider: string, allowed: boolean | undefined) => renderToStaticMarkup(<AntigravityBackgroundOffNote provider={provider} allowed={allowed} />);
	assert.match(note("antigravity", false), /Background use is off for Antigravity\. Choose another model\./);
	assert.equal(note("antigravity", true), "");
	assert.equal(note("antigravity", undefined), "");
	assert.equal(note("openrouter", false), "");
});

test("an empty Cheap or Vision picker explains that only Antigravity could fill it", () => {
	const agy = { provider: "antigravity", input: ["text", "image"] };
	const textOnly = { provider: "openrouter", input: ["text"] };
	const note = (slot: "cheap" | "vision", list: { provider: string; input: string[] }[], allowed: boolean | undefined) =>
		renderToStaticMarkup(<AntigravityEmptySlotNote slot={slot} models={list} allowed={allowed} />);
	assert.match(note("cheap", [agy], false), /No other connected model can fill this slot\.[\s\S]*research, demos, grading, graph extraction, and automatic session compaction stay off\./);
	assert.match(note("vision", [agy, textOnly], false), /visuals and the PDF reader stay off\./, "a text-only model cannot fill Vision");
	assert.equal(note("cheap", [agy, textOnly], false), "", "another model can fill Cheap");
	assert.equal(note("cheap", [agy], true), "", "background use on lists Antigravity");
	assert.equal(note("cheap", [agy], undefined), "");
	assert.equal(note("cheap", [textOnly], false), "", "without Antigravity the note does not apply");
});

test("waiting results show Continue, a pending lesson start shows Start lesson", () => {
	const html = (results: number, handoff: boolean) => renderToStaticMarkup(<WaitingFollowUpsNotice followUps={{ results, handoff }} onContinue={() => {}} />);
	assert.match(html(1, false), /A background result is ready\.[\s\S]*Continue/);
	assert.match(html(2, false), /2 background results are ready\./);
	assert.match(html(1, true), /Your assessment is done\.[\s\S]*Start lesson/);
});

test("Antigravity compaction follows the cheap slot unless a model is chosen", () => {
	const cheap = { model: { provider: "openrouter", id: "cheap" }, thinkingLevel: "low" as const };
	assert.deepEqual(resolveAntigravityCompactionSpec({ version: 1, models: { cheap } }), { provider: "openrouter", id: "cheap", thinkingLevel: "low" });
	assert.deepEqual(
		resolveAntigravityCompactionSpec({ version: 1, models: { cheap }, antigravity: { compactionModel: { provider: "openai", id: "mini" } } }),
		{ provider: "openai", id: "mini", thinkingLevel: undefined },
	);
	assert.equal(resolveAntigravityCompactionSpec({ version: 1 }), null);
});
