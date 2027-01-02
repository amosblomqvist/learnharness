import assert from "node:assert/strict";
import { type ChildProcessWithoutNullStreams, type spawn } from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { inspectClaudeInstallation } from "../src/agent/claude-code/installation.ts";
import { ClaudeLaunchError, createClaudeLauncher } from "../src/agent/claude-code/launch.ts";

const binary = "/fake/claude";
const options = { cwd: "/fake/work", env: { NODE_ENV: "test" as const, ANTHROPIC_API_KEY: "native-test-key" } };

test("missing installation does not execute a command", async () => {
	assert.deepEqual(await inspectClaudeInstallation(() => null, async () => { throw new Error("must not run"); }), {
		state: "not-found", version: null, minimumVersion: "2.1.259",
	});
});

for (const [output, state, version] of [
	["2.1.258 (Claude Code)\n", "update-required", "2.1.258"],
	["2.1.259 (Claude Code)", "meets-minimum", "2.1.259"],
	["2.1.310 (Claude Code)", "meets-minimum", "2.1.310"],
	["claude 2.1.330.1791 ", "meets-minimum", "2.1.330"],
	["claude 2.1.330.1781", "meets-minimum", "2.1.330"],
	["claude 2.1.259", "meets-minimum", "2.1.259"],
	["2.1.259.1 (Claude Code)\n", "meets-minimum", "2.1.259"],
	["claude 2.1.258.9999", "update-required", "2.1.258"],
	["2.2.0", "meets-minimum", "2.2.0"],
	["2.0.999", "update-required", "2.0.999"],
	["3.0.0", "meets-minimum", "3.0.0"],
	["unexpected output containing private details", "version-unchecked", null],
	["2.1.310-preview", "version-unchecked", null],
	["claude 2.1.330.1781-preview", "version-unchecked", null],
	["claude 2.1.330.1781.1", "version-unchecked", null],
	["claude\n2.1.330.1781", "version-unchecked", null],
	["2.1.330.1781 (unexpected output)", "version-unchecked", null],
	["99999999999999999999999999.1.1", "version-unchecked", null],
] as const) test(`installation version output ${JSON.stringify(output)} gives ${state}`, async () => {
	const status = await inspectClaudeInstallation(() => binary, async (path) => { assert.equal(path, binary); return output; });
	assert.deepEqual(status, { state, version, minimumVersion: "2.1.259" });
});

test("probe failures expose neither raw errors nor binary paths", async () => {
	const status = await inspectClaudeInstallation(() => binary, async () => { throw new Error("timeout /private/path secret-token"); });
	assert.deepEqual(status, { state: "version-unchecked", version: null, minimumVersion: "2.1.259" });
});

for (const output of ["2.1.258", "claude 2.1.258.9999", "garbage", null]) test(`launcher refuses ${output ?? "failed"} version check before model work`, async () => {
	const launch = createClaudeLauncher({ findBinary: () => binary,
		readVersion: async () => { if (output === null) throw new Error("failed probe"); return output; },
		spawnProcess: (() => { assert.fail("must not start model work"); }) as typeof spawn,
	});
	await assert.rejects(launch(["-p"], options) as Promise<unknown>, ClaudeLaunchError);
});

for (const output of ["2.1.310 (Claude Code)", "claude 2.1.330.1781"]) test(`launcher with ${output} uses the verified executable directly and preserves model args and native env`, async () => {
	const child = {} as ChildProcessWithoutNullStreams;
	let calls = 0;
	const launch = createClaudeLauncher({ findBinary: () => binary, readVersion: async () => output,
		spawnProcess: ((path: string, args: string[], opts: unknown) => {
			calls++;
			assert.equal(path, binary);
			assert.deepEqual(args, ["-p", "--tools", ""]);
			assert.deepEqual(opts, { ...options, stdio: "pipe", windowsHide: true });
			return child;
		}) as typeof spawn,
	});
	assert.equal(await launch(["-p", "--tools", ""], options), child);
	assert.equal(calls, 1);
});

test("aborting during a version check prevents model process creation", async () => {
	const controller = new AbortController();
	const launch = createClaudeLauncher({ findBinary: () => binary,
		readVersion: async () => { controller.abort(); return "2.1.310"; },
		spawnProcess: (() => { assert.fail("must not start after abort"); }) as typeof spawn,
	});
	await assert.rejects(launch([], { ...options, signal: controller.signal }) as Promise<unknown>, /aborted/);
});

test("missing executable is not mistaken for an unchecked version", async () => {
	const launch = createClaudeLauncher({ findBinary: () => null, readVersion: async () => assert.fail("must not probe") });
	assert.equal(await launch([], options), null);
});

for (const [first, second, expectedProbes] of [
	["2.1.74", "2.1.318 (Claude Code)", 2],
	["private stdout /fake/claude", "2.1.318", 2],
	[new Error("private stderr /fake/claude"), "2.1.318", 2],
	["2.1.310", "2.1.318", 1],
	["2.1.318", "2.1.318", 1],
] as const) test(`inspection and launch choose the same qualifying candidate (${String(first)}, ${second})`, async () => {
	const newer = "/another/claude";
	const findBinary = () => ["", binary, binary, newer] as const;
	const probes: string[] = [];
	const readVersion = async (path: string) => {
		probes.push(path);
		if (path === binary && first instanceof Error) throw first;
		return path === binary ? String(first) : second;
	};
	const expected = [binary, newer].slice(0, expectedProbes);
	assert.deepEqual(await inspectClaudeInstallation(findBinary, readVersion), {
		state: "meets-minimum", version: expectedProbes === 1 ? first : "2.1.318", minimumVersion: "2.1.259",
	});
	assert.deepEqual(probes.splice(0), expected);
	const child = {} as ChildProcessWithoutNullStreams;
	const launch = createClaudeLauncher({ findBinary, readVersion,
		spawnProcess: ((path: string) => {
			assert.equal(path, expected.at(-1));
			return child;
		}) as typeof spawn,
	});
	assert.equal(await launch([], options), child);
	assert.deepEqual(probes, expected);
});

for (const [first, second, version] of [
	["2.1.74", "2.1.258", "2.1.258"],
	["2.1.74", null, "2.1.74"],
	["private stdout", null, null],
] as const) test(`inspection and launch agree when all candidates fail (${first}, ${second})`, async () => {
	const candidates = [binary, "/private/second"];
	const findBinary = () => candidates;
	const probes: string[] = [];
	const readVersion = async (path: string) => {
		probes.push(path);
		if (path === binary) return first;
		if (second === null) throw new Error("private stderr /private/second");
		return second;
	};
	assert.deepEqual(await inspectClaudeInstallation(findBinary, readVersion), {
		state: version ? "update-required" : "version-unchecked", version, minimumVersion: "2.1.259",
	});
	assert.deepEqual(probes.splice(0), candidates);
	const launch = createClaudeLauncher({ findBinary, readVersion,
		spawnProcess: (() => assert.fail("must not launch")) as typeof spawn,
	});
	await assert.rejects(launch([], options) as Promise<unknown>, (error) => error instanceof ClaudeLaunchError &&
		error.message === (version
			? `Claude Code ${version} requires an update. LearnHarness requires at least 2.1.259; update Claude Code outside LearnHarness.`
			: "Claude Code's version could not be checked. Check your installation outside LearnHarness and try again."));
	assert.deepEqual(probes, candidates);
});

for (const output of ["2.1.74", "2.1.318", null]) test(`abort during the first probe (${output}) stops probing and launching`, async () => {
	const controller = new AbortController();
	const probes: string[] = [];
	const launch = createClaudeLauncher({ findBinary: () => [binary, "/another/claude"],
		readVersion: async (path) => {
			probes.push(path);
			controller.abort();
			if (output === null) throw new Error("private stderr");
			return output;
		},
		spawnProcess: (() => assert.fail("must not launch")) as typeof spawn,
	});
	await assert.rejects(launch([], { ...options, signal: controller.signal }) as Promise<unknown>,
		(error) => error instanceof ClaudeLaunchError && error.message === "Request was aborted");
	assert.deepEqual(probes, [binary]);
});

for (const caller of ["inspection", "launch"] as const) test(`${caller} stops consuming a lazy source at the first qualifying binary`, async () => {
	const older = "/older/claude";
	const events: string[] = [];
	function* findBinary() {
		events.push("discover older");
		yield older;
		yield "";
		yield older;
		events.push("discover qualifying");
		yield binary;
		assert.fail("must not advance the iterator after a qualifying binary");
	}
	const readVersion = async (path: string) => {
		events.push(`probe ${path}`);
		return path === older ? "2.1.74" : "2.1.318";
	};
	if (caller === "inspection") {
		assert.deepEqual(await inspectClaudeInstallation(findBinary, readVersion), {
			state: "meets-minimum", version: "2.1.318", minimumVersion: "2.1.259",
		});
	} else {
		const child = {} as ChildProcessWithoutNullStreams;
		const launch = createClaudeLauncher({ findBinary, readVersion,
			spawnProcess: ((path: string) => { assert.equal(path, binary); return child; }) as typeof spawn,
		});
		assert.equal(await launch([], options), child);
	}
	assert.deepEqual(events, ["discover older", `probe ${older}`, "discover qualifying", `probe ${binary}`]);
});

for (const caller of ["inspection", "launch"] as const) test(`${caller} default discovery stops checking directories at the first qualifying binary`, async (t) => {
	const dir = fs.mkdtempSync(join(tmpdir(), "lh-lazy-claude-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const executable = join(dir, process.platform === "win32" ? "claude.exe" : "claude");
	fs.writeFileSync(executable, "", { mode: 0o755 });

	const priorPath = process.env.PATH;
	t.after(() => {
		if (priorPath === undefined) delete process.env.PATH;
		else process.env.PATH = priorPath;
	});
	process.env.PATH = [dir, join(dir, "trailing")].join(delimiter);
	const checked: string[] = [];
	const accessSync = fs.accessSync;
	const mock = t.mock.method(fs, "accessSync", (path: string, mode?: number) => {
		checked.push(path);
		return accessSync(path, mode);
	});
	syncBuiltinESMExports();
	t.after(() => {
		mock.mock.restore();
		syncBuiltinESMExports();
	});

	const readVersion = async (path: string) => { assert.equal(path, executable); return "2.1.318"; };
	if (caller === "inspection") {
		assert.deepEqual(await inspectClaudeInstallation(undefined, readVersion), {
			state: "meets-minimum", version: "2.1.318", minimumVersion: "2.1.259",
		});
	} else {
		const child = {} as ChildProcessWithoutNullStreams;
		const launch = createClaudeLauncher({ readVersion,
			spawnProcess: ((path: string) => { assert.equal(path, executable); return child; }) as typeof spawn,
		});
		assert.equal(await launch([], options), child);
	}
	assert.deepEqual(checked, [executable]);
});

test("launch does not advance a lazy source after an aborted version probe rejects", async () => {
	const controller = new AbortController();
	function* findBinary() {
		yield binary;
		assert.fail("must not discover another candidate after abort");
	}
	const launch = createClaudeLauncher({ findBinary,
		readVersion: async () => {
			controller.abort();
			throw new Error("probe rejected");
		},
		spawnProcess: (() => assert.fail("must not launch")) as typeof spawn,
	});
	await assert.rejects(launch([], { ...options, signal: controller.signal }) as Promise<unknown>,
		(error) => error instanceof ClaudeLaunchError && error.message === "Request was aborted");
});
