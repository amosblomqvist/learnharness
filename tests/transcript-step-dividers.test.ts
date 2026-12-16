import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { transcriptToolPresentation } from "../components/plugin-renderers.tsx";
import type { ToolRendererRegistration } from "../components/plugin-manager.ts";
import { transcriptStepDividers, type TranscriptPartDisplay } from "../components/transcript-step-dividers.ts";
import type { LhViewPart } from "../src/core/view.ts";

const display = (name: string, state = "output-available", renderers: readonly ToolRendererRegistration[] = [], extra?: Partial<LhViewPart>) =>
	transcriptToolPresentation({ type: `tool-${name}`, state, ...extra }, renderers, []).display;
const dividers = (parts: TranscriptPartDisplay[], live = false) => [...transcriptStepDividers(parts, live)];
const plain = display("query_sessions");
const prose = "visible";
const thinking = "visible";

const registration: ToolRendererRegistration = { pluginId: "fixture", renderer: { toolName: "grep_sessions", mount() {} } };

describe("transcript step dividers", () => {
	it("omits the rule only between the default tool traces", () => {
		for (const tool of ["query_sessions", "grep_sessions", "list_sessions", "read", "find", "ls"]) {
			assert.equal(display(tool), "plain-tool", tool);
			assert.deepEqual(dividers([plain, "step", display(tool)]), [], tool);
		}
		assert.deepEqual(dividers([plain, "step", prose]), [1]);
		assert.deepEqual(dividers([prose, "step", plain]), [1]);
		assert.deepEqual(dividers([plain, "step", thinking, plain]), [1]);
	});

	it("keeps rules next to special tool displays, including plugin renders and dispatch cards", () => {
		const registered = display("grep_sessions", "output-available", [registration]);
		assert.equal(registered, "visible");
		assert.equal(display("read", "output-available", [{ ...registration, renderer: { ...registration.renderer, toolName: "read" } }]), "plain-tool", "built-in traces retain precedence");
		const dispatch = display("grep_sessions", "output-available", [], { result: { content: [], details: { dispatched: true, jobId: "fixture" }, isError: false } });
		for (const other of [display("probe_done"), display("research"), registered, dispatch]) {
			assert.deepEqual(dividers([plain, "step", other]), [1]);
			assert.deepEqual(dividers([other, "step", plain]), [1]);
		}
	});

	it("counts invisible parts as plain traces instead of skipping them", () => {
		const plan = display("plan_init");
		const waitingForDispatch = display("research", "input-available");
		assert.equal(plan, "plain-tool");
		assert.equal(waitingForDispatch, "plain-tool");
		assert.deepEqual(dividers([plain, plan, "step", waitingForDispatch, "step", plain]), []);
		assert.deepEqual(dividers([prose, "step", plan, "step", plain]), [1]);
		assert.deepEqual(dividers([prose, plan, "step", waitingForDispatch, plain]), []);
	});

	it("treats background artifacts as plain until a dispatch card appears", () => {
		for (const tool of ["research", "pdf", "demo", "visual"]) {
			assert.equal(display(tool, "input-streaming"), "plain-tool", tool);
			assert.equal(display(tool, "input-available"), "plain-tool", tool);
			assert.deepEqual(dividers([plain, "step", display(tool)]), [1], tool);
		}
	});

	it("classifies show_image as plain while live and executing, then separates the image", () => {
		const states = ["input-streaming", "input-available", "output-available"];
		const rules = (previous: TranscriptPartDisplay) => states.map(state => dividers([previous, "step", display("show_image", state)]).length);
		assert.deepEqual(rules(plain), [0, 0, 1]);
		assert.deepEqual(rules(prose), [1, 1, 1]);
	});

	it("keeps the rule at a side entry and lets a teach divider replace the plain rule", () => {
		assert.deepEqual(dividers([plain, "side-entry", plain]), [1]);
		assert.deepEqual(dividers([plain, "teach", plain]), []);
		assert.deepEqual(dividers([plain, "step", plain, "teach", thinking, "step", plain]), [5]);
	});

	it("does not paint a provisional divider as a plain tool step starts streaming", () => {
		assert.deepEqual(dividers([plain, "step"], true), []);
		assert.deepEqual(dividers([prose, "step"], true), []);
		assert.deepEqual(dividers([prose, "step", display("plan_init")], true), [1]);
		assert.deepEqual(dividers([plain, "step", display("read", "input-streaming")], true), []);
		assert.deepEqual(dividers([plain, "step", display("read")], true), []);
		assert.deepEqual(dividers([plain, "step", display("read")]), []);
		assert.deepEqual(dividers([plain, "step", prose], true), [1]);
		assert.deepEqual(dividers([plain, "step", display("plan_init")]), [], "an invisible settled step follows the same rule");
	});
});
