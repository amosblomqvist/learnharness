import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { transcriptToolDisplay } from "../components/plugin-renderers.tsx";
import type { ToolRendererRegistration } from "../components/plugin-manager.ts";
import { transcriptStepDividers, type TranscriptPartDisplay } from "../components/transcript-step-dividers.ts";
import type { LhViewPart } from "../src/core/view.ts";

const display = (name: string, state = "output-available", renderers: readonly ToolRendererRegistration[] = [], extra?: Partial<LhViewPart>) =>
	transcriptToolDisplay({ type: `tool-${name}`, state, ...extra }, renderers, []);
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

	it("looks past parts and anchors that render nothing", () => {
		const hidden = display("plan_init");
		const hiddenDispatch = display("research", "input-available");
		assert.equal(hidden, "hidden");
		assert.equal(hiddenDispatch, "hidden");
		assert.deepEqual(dividers([plain, hidden, "step", hiddenDispatch, "step", plain]), []);
		assert.deepEqual(dividers([prose, hidden, "step", hiddenDispatch, plain]), [2]);
	});

	it("keeps the rule at a side entry and lets a teach divider replace the plain rule", () => {
		assert.deepEqual(dividers([plain, "side-entry", plain]), [1]);
		assert.deepEqual(dividers([plain, "teach", plain]), []);
		assert.deepEqual(dividers([plain, "step", "hidden", "teach", "step", plain]), [1, 4]);
	});

	it("does not paint a provisional divider as a plain tool step starts streaming", () => {
		assert.deepEqual(dividers([plain, "step"], true), []);
		assert.deepEqual(dividers([plain, "step", "hidden"], true), []);
		assert.deepEqual(dividers([plain, "step", display("read", "input-streaming")], true), []);
		assert.deepEqual(dividers([plain, "step", display("read")], true), []);
		assert.deepEqual(dividers([plain, "step", display("read")]), []);
		assert.deepEqual(dividers([plain, "step", prose], true), [1]);
		assert.deepEqual(dividers([plain, "step", "hidden"]), [1], "an already settled dock-only step keeps its divider");
	});
});
