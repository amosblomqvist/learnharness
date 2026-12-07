import assert from "node:assert/strict";
import { type ChildProcess } from "node:child_process";
import { describe, it, mock } from "node:test";
import { boundedSmokeOperation, stopOwnedSmokeServer } from "../scripts/lib/owned-smoke-lifetime.mjs";

describe("learner-image smoke owned lifetimes", () => {
	it("a never-resolving diagnostic cannot prevent finally cleanup", { timeout: 3000 }, async () => {
		let cleaned = false;
		let diagnosticStarted = false;
		try {
			const result = await boundedSmokeOperation(() => {
				diagnosticStarted = true;
				return new Promise<null>(() => {}); // An unresponsive renderer's evaluate.
			}, 20, null);
			assert.equal(result, null);
		} finally { cleaned = true; }
		assert.equal(diagnosticStarted, true);
		assert.equal(cleaned, true);
	});

	it("consumes a diagnostic failure and returns a successful diagnostic unchanged", async () => {
		assert.equal(await boundedSmokeOperation(async () => { throw new Error("Target closed"); }, 100, null), null);
		assert.deepEqual(await boundedSmokeOperation(async () => ({ text: "synthetic" }), 100, null), { text: "synthetic" });
	});

	it("does not confuse a transient EPERM group probe with group exit", async () => {
		if (process.platform === "win32") return; // POSIX process groups
		const signals: (number | string | undefined)[] = [];
		let probes = 0;
		// Fully stubbed signal function: no real process or group is addressed.
		const kill = mock.method(process, "kill", (target: number, signal?: number | NodeJS.Signals) => {
			assert.equal(target, -424242);
			signals.push(signal);
			if (signal === 0) throw Object.assign(new Error("probe"), { code: probes++ === 0 ? "EPERM" : "ESRCH" });
			return true;
		});
		try {
			assert.deepEqual(await stopOwnedSmokeServer({ pid: 424242 } as ChildProcess, { graceMs: 100 }), { escalated: false });
			assert.deepEqual(signals, ["SIGTERM", 0, 0]);
		} finally { kill.mock.restore(); }
	});

});
