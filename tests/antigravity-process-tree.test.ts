import assert from "node:assert/strict";
import test from "node:test";

import { killProcessTree } from "../src/agent/antigravity/process-tree.ts";

test("on Windows, closing agy ends its whole process tree, not just the launcher", () => {
	const runs: Array<{ command: string; args: string[] }> = [];
	let killed = 0;
	killProcessTree({ pid: 4321, kill: () => { killed++; return true; } }, "win32", (command, args) => { runs.push({ command, args }); });
	assert.deepEqual(runs, [{ command: "taskkill", args: ["/pid", "4321", "/T", "/F"] }]);
	assert.equal(killed, 1);
});

test("elsewhere, or without a pid, closing agy signals the process itself", () => {
	const runs: string[] = [];
	let killed = 0;
	killProcessTree({ pid: 4321, kill: () => { killed++; return true; } }, "linux", (command) => { runs.push(command); });
	killProcessTree({ kill: () => { killed++; return true; } }, "win32", (command) => { runs.push(command); });
	assert.deepEqual(runs, []);
	assert.equal(killed, 2);
});
