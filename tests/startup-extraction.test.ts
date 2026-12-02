import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { catchUpExtraction } from "../src/server/startup-extraction.ts";
import { ModelsNotConfiguredError } from "../src/core/settings.ts";

const base = () => {
	const calls: string[] = [];
	return {
		calls,
		deps: {
			enabled: () => true,
			pendingChatIds: () => ["a", "b", "c"],
			isTurnRunning: () => false,
			runExtraction: async (id: string) => { calls.push(id); },
		},
	};
};

describe("catchUpExtraction", () => {
	it("resumes every pending session, one at a time", async () => {
		const { calls, deps } = base();
		let active = 0, peak = 0;
		const run = deps.runExtraction;
		deps.runExtraction = async (id) => { active++; peak = Math.max(peak, active); await run(id); await new Promise((r) => setImmediate(r)); active--; };
		assert.deepEqual(await catchUpExtraction(deps), ["a", "b", "c"]);
		assert.deepEqual(calls, ["a", "b", "c"]);
		assert.equal(peak, 1);
	});
	it("does nothing when the graph is off", async () => {
		const { calls, deps } = base();
		assert.deepEqual(await catchUpExtraction({ ...deps, enabled: () => false }), []);
		assert.deepEqual(calls, []);
	});
	it("skips sessions with a running turn", async () => {
		const { calls, deps } = base();
		await catchUpExtraction({ ...deps, isTurnRunning: (id) => id === "b" });
		assert.deepEqual(calls, ["a", "c"]);
	});
	it("continues after one session fails", async () => {
		const { calls, deps } = base();
		const logged: string[] = [];
		await catchUpExtraction({ ...deps, runExtraction: async (id) => { calls.push(id); if (id === "a") throw new Error("boom"); }, log: (m) => logged.push(m) });
		assert.deepEqual(calls, ["a", "b", "c"]);
		assert.equal(logged.length, 1);
	});
	it("stops when providers are not configured instead of failing every session", async () => {
		const { calls, deps } = base();
		await catchUpExtraction({ ...deps, runExtraction: async (id) => { calls.push(id); throw new ModelsNotConfiguredError(["extractor"] as never); } });
		assert.deepEqual(calls, ["a"]);
	});
	it("never throws when listing sessions fails", async () => {
		const { deps } = base();
		assert.deepEqual(await catchUpExtraction({ ...deps, pendingChatIds: () => { throw new Error("disk"); } }), []);
	});
});
