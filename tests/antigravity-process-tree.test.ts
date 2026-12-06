import assert from "node:assert/strict";
import test from "node:test";

import { EventEmitter } from "node:events";

import { killProcessTree, stopAllAgy, trackAgy } from "../src/agent/antigravity/process-tree.ts";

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

test("a process ended by a signal is gone too: its PID may already name another process", () => {
	const runs: string[] = [];
	let killed = 0;
	killProcessTree({ pid: 4321, exitCode: null, signalCode: "SIGTERM", kill: () => { killed++; return true; } }, "win32", (command) => { runs.push(command); });
	assert.deepEqual(runs, []);
	assert.equal(killed, 0);
});

test("sign-out can end every agy still running, and one that already exited is forgotten", async () => {
	const fake = () => {
		const child = Object.assign(new EventEmitter(), { exitCode: null as number | null, killed: 0, kill: () => { child.killed++; child.exitCode = 1; child.emit("exit", 1, null); return true; } });
		return child;
	};
	const stuck = trackAgy(fake());
	const done = trackAgy(fake());
	done.exitCode = 0;
	done.emit("exit", 0, null);
	await stopAllAgy(1_000, "linux");
	assert.equal(stuck.killed, 1);
	assert.equal(done.killed, 0);
	await stopAllAgy(1_000, "linux");
	assert.equal(stuck.killed, 1);
});