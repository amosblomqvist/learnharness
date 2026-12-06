import assert from "node:assert/strict";
import test from "node:test";

import { killProcessTree } from "../src/agent/antigravity/process-tree.ts";

test("on Windows, closing agy ends its whole process tree before touching the launcher", () => {
	const steps: string[] = [];
	let finishTaskkill: () => void = () => {};
	const child = { pid: 4321, exitCode: null as number | null, kill: () => { steps.push("kill"); return true; } };
	killProcessTree(child, "win32", (command, args, done) => { steps.push(`${command} ${args.join(" ")}`); finishTaskkill = done; });
	// The launcher must still be alive while taskkill walks its tree.
	assert.deepEqual(steps, ["taskkill /pid 4321 /T /F"]);
	finishTaskkill();
	assert.deepEqual(steps, ["taskkill /pid 4321 /T /F", "kill"]);
});

test("a process that already exited is never signalled, and elsewhere agy is signalled directly", () => {
	const runs: string[] = [];
	let killed = 0;
	killProcessTree({ pid: 4321, exitCode: 0, kill: () => { killed++; return true; } }, "win32", (command) => { runs.push(command); });
	killProcessTree({ pid: 4321, exitCode: null, kill: () => { killed++; return true; } }, "linux", (command) => { runs.push(command); });
	killProcessTree({ exitCode: null, kill: () => { killed++; return true; } }, "win32", (command) => { runs.push(command); });
	assert.deepEqual(runs, []);
	assert.equal(killed, 2);
});
