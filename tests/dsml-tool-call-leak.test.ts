/** DeepSeek tool-call markup leaked as text (issue #208): synthetic faux
 * streams only; no provider calls. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText, type FauxResponseStep } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-dsml-leak-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { DSML_TOOL_CALL_REMINDER, stripDsmlToolCalls } = await import("../src/agent/dsml-leak.ts");

const lead = "Continuing to bracket. Fine-tuning, on ground where your parameter arithmetic should carry you:";
// DeepSeek's native DSML tool-call template, emitted as plain text.
const dsml = [
	"<｜DSML｜function_calls>",
	"<｜DSML｜invoke name=\"quiz\">",
	"<｜DSML｜parameter name=\"question\" string=\"true\">How many trainable parameters does the adapter add?</｜DSML｜parameter>",
	"<｜DSML｜parameter name=\"options\" string=\"false\">[{\"label\": \"About 65,500\"}]</｜DSML｜parameter>",
	"</｜DSML｜invoke>",
	"</｜DSML｜function_calls>",
].join("\n");

function scripted(steps: FauxResponseStep[]) {
	const faux = createFauxCore({ provider: "deepseek", models: [{ id: "deepseek-v4.1-flash" }] });
	const requests: Array<Array<{ role: string; content: unknown }>> = [];
	faux.setResponses(steps.map((step) => (context, ...rest) => {
		requests.push(context.messages.filter((m) => m.role !== "system") as never);
		return typeof step === "function" ? step(context, ...rest) : step;
	}));
	const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
	return { engine, faux, requests };
}

const assistantTexts = (messages: readonly { role: string; content?: unknown }[]) =>
	messages.filter((m) => m.role === "assistant").map((m) =>
		(m.content as Array<{ type: string; text?: string }>).filter((b) => b.type === "text").map((b) => b.text).join(""));

const userTexts = (messages: readonly { role: string; content: unknown }[]) =>
	messages.filter((m) => m.role === "user").map((m) => typeof m.content === "string"
		? m.content
		: (m.content as Array<{ type: string; text?: string }>).filter((b) => b.type === "text").map((b) => b.text).join(""));

describe("DSML tool-call markup in assistant text (issue #208)", () => {
	it("hides the markup and nudges the model once to call the tool", async () => {
		const { engine, faux, requests } = scripted([
			fauxAssistantMessage([fauxText(`${lead}\n${dsml}`)]),
			fauxAssistantMessage([fauxText("Here is the question.")]),
		]);
		const agent = createTeacherAgent(undefined, { engine });
		await agent.prompt("Synthetic request.");
		assert.equal(faux.state.callCount, 2);
		assert.deepEqual(assistantTexts(agent.state.messages as never), [lead, "Here is the question."]);
		assert.equal(userTexts(requests[1]!).at(-1), DSML_TOOL_CALL_REMINDER);
		// The reminder rides only the retried request, never the saved record.
		assert.ok(!userTexts(agent.state.messages as never).includes(DSML_TOOL_CALL_REMINDER));
	});

	it("drops a text block that held only the markup", async () => {
		const { engine, faux } = scripted([
			fauxAssistantMessage([fauxText(dsml)]),
			fauxAssistantMessage([fauxText("Here is the question.")]),
		]);
		const agent = createTeacherAgent(undefined, { engine });
		await agent.prompt("Synthetic request.");
		assert.equal(faux.state.callCount, 2);
		const first = agent.state.messages.find((m) => m.role === "assistant")!;
		assert.deepEqual(first.content, []);
	});

	it("nudges at most once per turn and leaves a repeat untouched", async () => {
		const { engine, faux } = scripted([
			fauxAssistantMessage([fauxText(`${lead}\n${dsml}`)]),
			fauxAssistantMessage([fauxText(`${lead}\n${dsml}`)]),
			fauxAssistantMessage([fauxText("Should never be requested.")]),
		]);
		const agent = createTeacherAgent(undefined, { engine });
		await agent.prompt("Synthetic request.");
		assert.equal(faux.state.callCount, 2);
		assert.deepEqual(assistantTexts(agent.state.messages as never), [lead, `${lead}\n${dsml}`]);
	});

	it("strips a block whose opening tags are missing, as in the issue's transcript", () => {
		const leaked = `${lead}</｜DSML｜parameter>\n<｜DSML｜parameter name="question" string="true">Why?</｜DSML｜parameter>\n</｜DSML｜invoke>\n</｜DSML｜function_calls>`;
		assert.equal(stripDsmlToolCalls(leaked), lead);
		assert.equal(stripDsmlToolCalls(`Before.\n${dsml}\nAfter.`), "Before.\n\nAfter.");
	});

	it("leaves ordinary text that mentions tool-call tags alone", async () => {
		const sample = "An Anthropic-style call looks like this:\n\n```xml\n<function_calls>\n<invoke name=\"quiz\">\n<parameter name=\"question\">Why?</parameter>\n</invoke>\n</function_calls>\n```";
		const { engine, faux } = scripted([fauxAssistantMessage([fauxText(sample)])]);
		const agent = createTeacherAgent(undefined, { engine });
		await agent.prompt("Synthetic request.");
		assert.equal(faux.state.callCount, 1);
		assert.deepEqual(assistantTexts(agent.state.messages as never), [sample]);
	});
});
