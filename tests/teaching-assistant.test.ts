/**
 * The teaching assistant's model call (src/agent/subagents/teaching-assistant.ts)
 * on pi's faux provider: the tool set it is given, a review read back from
 * submit_review, the step cap, and the text-only PDF tools' path guard.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai";
import {
	SUBMIT_REVIEW_TOOL, TEACHING_ASSISTANT_INSTRUCTIONS, TEACHING_ASSISTANT_MAX_TURNS, runTeachingAssistant, teachingAssistantTools,
} from "../src/agent/subagents/teaching-assistant.ts";
import { createPdfTextTools } from "../src/agent/tools/pdf-text.ts";
import { setFileAccessPolicy } from "../src/agent/tools/file-access.ts";
import type { CallUsage } from "../src/core/contracts/chat.ts";

function scripted(steps: FauxResponseStep[]) {
	const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
	faux.setResponses(steps);
	return { faux, engine: { model: faux.getModel(), streamFn: faux.streamSimple } };
}
const submit = (findings: unknown, id = "submit_1") => fauxAssistantMessage([fauxToolCall(SUBMIT_REVIEW_TOOL, { findings: findings as never }, { id })], { stopReason: "toolUse" });
const textOf = (result: { content: Array<{ type: string; text?: string }> }) => result.content.map((block) => block.text ?? "").join("");

describe("the teaching assistant's run", () => {
	it("is given the learner-file tools and text-only PDF reading, and nothing that writes, renders or dispatches", () => {
		assert.deepEqual(Object.keys(teachingAssistantTools()).sort(), ["find", "grep", "ls", "pdf_extract", "pdf_info", "pdf_search", "read"]);
		assert.ok(TEACHING_ASSISTANT_INSTRUCTIONS.includes("Finish by calling submit_review exactly once."));
	});

	it("returns the submitted findings, trimmed, and reports each model call's usage", async () => {
		const { faux, engine } = scripted([submit([
			{ category: "render", summary: " 图没有显示。 ", detail: "给标签加花括号。" },
			{ category: "content", summary: "符号错了。", detail: "应为负号。" },
		])]);
		const usage: CallUsage[] = [];
		const findings = await runTeachingAssistant({ prompt: "check this", engine, modelId: "faux:faux", onUsage: (steps) => usage.push(...steps) });
		assert.deepEqual(findings, [
			{ category: "render", summary: "图没有显示。", detail: "给标签加花括号。" },
			{ category: "content", summary: "符号错了。", detail: "应为负号。" },
		]);
		assert.equal(faux.state.callCount, 1, "an accepted submission needs no follow-up request");
		assert.equal(usage.length, 1);
	});

	it("an empty list is a clean turn; the system prompt and the built prompt are what the model reads", async () => {
		const { engine } = scripted([(context) => {
			assert.ok(JSON.stringify(context).includes("You are the teaching assistant in a learning app."));
			assert.ok(context.messages.some((message) => message.role === "user" && message.content === "THE BUILT PROMPT"));
			return submit([]);
		}]);
		assert.deepEqual(await runTeachingAssistant({ prompt: "THE BUILT PROMPT", engine, modelId: "faux:faux" }), []);
	});

	it("a submission the schema refuses is corrected within the run", async () => {
		const { faux, engine } = scripted([
			submit([{ category: "style", summary: "太啰嗦", detail: "x" }], "bad"),
			submit([{ category: "presentation", summary: "“见上图”没有图。", detail: "补上图。" }], "good"),
		]);
		const findings = await runTeachingAssistant({ prompt: "check", engine, modelId: "faux:faux" });
		assert.deepEqual(findings, [{ category: "presentation", summary: "“见上图”没有图。", detail: "补上图。" }]);
		assert.equal(faux.state.callCount, 2);
	});

	it("stops at its step cap and fails when it never submitted", async () => {
		const { faux, engine } = scripted(Array.from({ length: TEACHING_ASSISTANT_MAX_TURNS + 3 }, (_, index) =>
			fauxAssistantMessage([fauxText("looking"), fauxToolCall("ls", { path: "~/__lh_missing_dir__" }, { id: `ls_${index}` })], { stopReason: "toolUse" })));
		await assert.rejects(runTeachingAssistant({ prompt: "check", engine, modelId: "faux:faux" }), /without submitting a review/);
		assert.equal(faux.state.callCount, TEACHING_ASSISTANT_MAX_TURNS);
	});

	it("an abort ends the run with an AbortError", async () => {
		const controller = new AbortController();
		controller.abort();
		const { engine } = scripted([submit([])]);
		await assert.rejects(runTeachingAssistant({ prompt: "check", engine, modelId: "faux:faux", signal: controller.signal }), { name: "AbortError" });
	});
});

describe("the text-only PDF tools", () => {
	const tools = createPdfTextTools();
	const call = async (name: string, args: Record<string, unknown>) => textOf(await tools[name]!.execute(`${name}_1`, args as never, undefined as never, undefined as never) as never);

	it("never throw into the loop: a missing file comes back as a readable failure", async () => {
		for (const [name, args] of [["pdf_info", {}], ["pdf_extract", { pages: "1" }], ["pdf_search", { query: "T" }]] as const) {
			assert.match(await call(name, { path: "~/__lh_missing__/nope.pdf", ...args }), new RegExp(`^${name} failed: `));
		}
	});

	it("go through the same path guard as read: a protected location and a folder outside File access are refused", async () => {
		assert.match(await call("pdf_extract", { path: "~/.ssh/id_rsa.pdf", pages: "1" }), /^pdf_extract failed: .*(denied|protected|not allowed)/i);
		setFileAccessPolicy(() => ({ restricted: true, folders: [] }));
		try {
			assert.match(await call("pdf_info", { path: "~/Documents/book.pdf" }), /^pdf_info failed: .*(denied|allowed)/i);
		} finally { setFileAccessPolicy(() => ({ restricted: false, folders: [] })); }
	});
});
