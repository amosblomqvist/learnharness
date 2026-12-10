import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import {
	ANTIGRAVITY_ACP_CLIENT_INFO,
} from "../src/agent/antigravity/constants.ts";
import {
	AcpRpcError,
	formatAntigravityError,
	spawnAcpClient,
} from "../src/agent/antigravity/acp-client.ts";
import { buildAntigravityEnvironment } from "../src/agent/antigravity/profile.ts";

const FAKE_ACP = path.resolve(import.meta.dirname, "fixtures", "antigravity", "fake-acp.mjs");
const fakeAcpCommand = { executablePath: process.execPath, args: [FAKE_ACP] };

function makeTempRoot(prefix = "lh-agy-acp-"): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("formatAntigravityError adds Linux IPv6 remediation hint on AF_INET6 / enforce_kernel_ipv6_support", () => {
	const msg = formatAntigravityError(
		"Socket initialization failed",
		"Address family not supported (AF_INET6) enforce_kernel_ipv6_support",
		"linux",
	);
	assert.match(msg, /Linux/i);
	assert.match(msg, /IPv6/i);
	assert.match(msg, /AF_INET6/);
	assert.equal(formatAntigravityError("Plain failure", "", "linux"), "Plain failure");
});

test("spawnAcpClient handles initialize, session/new metadata/disabledTools, config options, and unconditionally declines session/request_permission", async () => {
	const root = makeTempRoot();
	const geminiHome = path.join(root, "profile");
	const tempDir = path.join(root, "tmp");
	const cwd = path.join(root, "cwd");
	fs.mkdirSync(geminiHome, { recursive: true });
	fs.mkdirSync(tempDir, { recursive: true });
	fs.mkdirSync(cwd, { recursive: true });

	const env = buildAntigravityEnvironment({
		baseEnv: {
			...process.env,
			FAKE_ACP_RECORD_EVENTS: "1",
			FAKE_ACP_STREAM_MODE: "permission-then-text",
		},
		geminiHome,
		tempDir,
		harnessPath: "/tmp/lh_harness",
	});

	const seenPermissions: unknown[] = [];
	const client = spawnAcpClient({
		cwd,
		env,
		runtime: fakeAcpCommand,
		onPermissionRequest: (params) => {
			seenPermissions.push(params);
		},
	});

	try {
		const init = await client.initialize(5_000);
		assert.equal(init.agentInfo?.name, "antigravity-acp");

		const sess = await client.sessionNew(
			{
				cwd,
				mcpServers: [],
				systemPromptAppend: "You are a tutor.",
				disabledTools: ["run_workflow"],
			},
			5_000,
		);
		assert.ok(sess.sessionId);

		const recordedSessionNew = JSON.parse(
			fs.readFileSync(path.join(geminiHome, "antigravity-acp", "last-session-new.json"), "utf8"),
		) as {
			initParams: {
				clientInfo: { name: string; version: string };
				clientCapabilities: { fs: { readTextFile: boolean; writeTextFile: boolean }; terminal: boolean };
			};
			sessionNewParams: {
				_meta: {
					antigravity: {
						disabledTools: string[];
						systemPrompt?: { append: string };
					};
				};
			};
		};
		assert.deepEqual(recordedSessionNew.initParams.clientInfo, { ...ANTIGRAVITY_ACP_CLIENT_INFO });
		assert.equal(recordedSessionNew.initParams.clientInfo.name, "learnharness");
		assert.deepEqual(recordedSessionNew.initParams.clientCapabilities, {
			fs: { readTextFile: false, writeTextFile: false },
			terminal: false,
		});
		assert.deepEqual(recordedSessionNew.sessionNewParams._meta.antigravity.disabledTools, [
			"run_workflow",
			"search_web",
		]);
		assert.equal(recordedSessionNew.sessionNewParams._meta.antigravity.systemPrompt?.append, "You are a tutor.");

		await client.setConfigOption(sess.sessionId, "model", "gemini-3.1-pro", 5_000);
		const promptRes = await client.prompt(sess.sessionId, [{ type: "text", text: "Hi" }], 5_000);
		assert.equal(promptRes.stopReason, "end_turn");

		assert.equal(seenPermissions.length, 1);
		const recordedPerm = JSON.parse(
			fs.readFileSync(path.join(geminiHome, "antigravity-acp", "last-permission-response.json"), "utf8"),
		) as { result?: { outcome?: { outcome?: string; optionId?: string } } };
		assert.equal(recordedPerm.result?.outcome?.outcome, "selected");
		assert.equal(recordedPerm.result?.outcome?.optionId, "reject_once");
	} finally {
		await client.close();
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("spawnAcpClient selects allow_once only when approvePermission returns true", async () => {
	const root = makeTempRoot();
	const geminiHome = path.join(root, "profile");
	const tempDir = path.join(root, "tmp");
	const cwd = path.join(root, "cwd");
	fs.mkdirSync(geminiHome, { recursive: true });
	fs.mkdirSync(tempDir, { recursive: true });
	fs.mkdirSync(cwd, { recursive: true });

	const env = buildAntigravityEnvironment({
		baseEnv: {
			...process.env,
			FAKE_ACP_RECORD_EVENTS: "1",
			FAKE_ACP_STREAM_MODE: "permission-then-text",
		},
		geminiHome,
		tempDir,
		harnessPath: "/tmp/lh_harness",
	});

	const client = spawnAcpClient({
		cwd,
		env,
		runtime: fakeAcpCommand,
		approvePermission: () => true,
	});

	try {
		await client.initialize(5_000);
		const sess = await client.sessionNew({ cwd, mcpServers: [] }, 5_000);
		await client.prompt(sess.sessionId, [{ type: "text", text: "Hi" }], 5_000);
		const recordedPerm = JSON.parse(
			fs.readFileSync(path.join(geminiHome, "antigravity-acp", "last-permission-response.json"), "utf8"),
		) as { result?: { outcome?: { outcome?: string; optionId?: string } } };
		assert.equal(recordedPerm.result?.outcome?.outcome, "selected");
		assert.equal(recordedPerm.result?.outcome?.optionId, "allow_once");
	} finally {
		await client.close();
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("spawnAcpClient declines session/request_permission when only allow_always is offered", async () => {
	const root = makeTempRoot();
	const geminiHome = path.join(root, "profile");
	const tempDir = path.join(root, "tmp");
	const cwd = path.join(root, "cwd");
	const fakeScript = path.join(root, "perm-always-acp.mjs");
	fs.mkdirSync(geminiHome, { recursive: true });
	fs.mkdirSync(tempDir, { recursive: true });
	fs.mkdirSync(cwd, { recursive: true });
	fs.writeFileSync(
		fakeScript,
		`import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
let permResp = null;
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
  if (msg.method === "session/new") return send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s1", configOptions: [] } });
  if (msg.method === "session/prompt") {
    return send({
      jsonrpc: "2.0",
      id: 9001,
      method: "session/request_permission",
      params: {
        sessionId: "s1",
        options: [{ optionId: "allow_always", kind: "allow_always", name: "Always" }],
      },
    });
  }
  if (msg.id === 9001) {
    permResp = msg;
    return send({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn", outcome: permResp.result?.outcome } });
  }
});
`,
	);

	const env = buildAntigravityEnvironment({ baseEnv: process.env, geminiHome, tempDir, harnessPath: "/tmp/lh" });
	const client = spawnAcpClient({
		cwd,
		env,
		runtime: { executablePath: process.execPath, args: [fakeScript], kind: "acp-server" },
		approvePermission: () => true,
	});
	try {
		await client.initialize(5_000);
		const sess = await client.sessionNew({ cwd, mcpServers: [] }, 5_000);
		const res = await client.prompt(sess.sessionId, [{ type: "text", text: "Hi" }], 5_000) as { outcome?: { outcome?: string } };
		assert.equal(res.outcome?.outcome, "cancelled");
	} finally {
		await client.close();
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("spawnAcpClient uses reject_once when offered and never selects reject_always or allow_always", async () => {
	const runCase = async (
		approvePermission: () => boolean,
		options: Array<{ optionId: string; kind: string; name: string }>,
	) => {
		const root = makeTempRoot();
		const geminiHome = path.join(root, "profile");
		const tempDir = path.join(root, "tmp");
		const cwd = path.join(root, "cwd");
		const fakeScript = path.join(root, "perm-matrix-acp.mjs");
		fs.mkdirSync(geminiHome, { recursive: true });
		fs.mkdirSync(tempDir, { recursive: true });
		fs.mkdirSync(cwd, { recursive: true });
		fs.writeFileSync(
			fakeScript,
			`import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
  if (msg.method === "session/new") return send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s1", configOptions: [] } });
  if (msg.method === "session/prompt") {
    return send({
      jsonrpc: "2.0",
      id: 9002,
      method: "session/request_permission",
      params: { sessionId: "s1", options: ${JSON.stringify(options)} },
    });
  }
  if (msg.id === 9002) {
    return send({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn", outcome: msg.result?.outcome } });
  }
});
`,
		);
		const env = buildAntigravityEnvironment({ baseEnv: process.env, geminiHome, tempDir, harnessPath: "/tmp/lh" });
		const client = spawnAcpClient({
			cwd,
			env,
			runtime: { executablePath: process.execPath, args: [fakeScript], kind: "acp-server" },
			approvePermission,
		});
		try {
			await client.initialize(5_000);
			const sess = await client.sessionNew({ cwd, mcpServers: [] }, 5_000);
			return await client.prompt(sess.sessionId, [{ type: "text", text: "Hi" }], 5_000) as {
				outcome?: { outcome?: string; optionId?: string };
			};
		} finally {
			await client.close();
			fs.rmSync(root, { recursive: true, force: true });
		}
	};

	const deniedWithCustomId = await runCase(() => false, [
		{ optionId: "allow", kind: "allow_once", name: "Allow" },
		{ optionId: "deny", kind: "reject_once", name: "Deny" },
	]);
	assert.deepEqual(deniedWithCustomId.outcome, { outcome: "selected", optionId: "deny" });

	const approvedWithoutAllowOnce = await runCase(() => true, [
		{ optionId: "allow_always", kind: "allow_always", name: "Always" },
		{ optionId: "deny_once", kind: "reject_once", name: "Deny" },
	]);
	assert.deepEqual(approvedWithoutAllowOnce.outcome, { outcome: "selected", optionId: "deny_once" });

	const deniedWithOnlyRejectAlways = await runCase(() => false, [
		{ optionId: "allow_once", kind: "allow_once", name: "Allow" },
		{ optionId: "reject_always", kind: "reject_always", name: "Never" },
	]);
	assert.deepEqual(deniedWithOnlyRejectAlways.outcome, { outcome: "cancelled" });
});

test("spawnAcpClient surfaces AcpRpcError with IPv6 context on Linux stderr failure", async () => {
	const root = makeTempRoot();
	const geminiHome = path.join(root, "profile");
	const tempDir = path.join(root, "tmp");
	const cwd = path.join(root, "cwd");
	fs.mkdirSync(geminiHome, { recursive: true });
	fs.mkdirSync(tempDir, { recursive: true });
	fs.mkdirSync(cwd, { recursive: true });

	const env = buildAntigravityEnvironment({
		baseEnv: {
			...process.env,
			FAKE_ACP_STREAM_MODE: "ipv6-error",
		},
		geminiHome,
		tempDir,
		harnessPath: "/tmp/lh_harness",
	});

	const client = spawnAcpClient({
		cwd,
		env,
		runtime: fakeAcpCommand,
		platform: "linux",
	});

	try {
		await client.initialize(5_000);
		const sess = await client.sessionNew({ cwd }, 5_000);
		await assert.rejects(
			() => client.prompt(sess.sessionId, [{ type: "text", text: "Hi" }], 5_000),
			(err: unknown) =>
				err instanceof AcpRpcError && /Linux/.test(err.message) && /IPv6/i.test(err.message),
		);
	} finally {
		await client.close();
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("spawnAcpClient enforces disabledTools=['run_workflow','search_web'] on sessionNew, sessionLoad, and sessionResume without creating SKILL.md", async () => {
	const root = makeTempRoot();
	const geminiHome = path.join(root, "profile");
	const tempDir = path.join(root, "tmp");
	const cwd = path.join(root, "cwd");
	fs.mkdirSync(geminiHome, { recursive: true });
	fs.mkdirSync(tempDir, { recursive: true });
	fs.mkdirSync(cwd, { recursive: true });

	const env = buildAntigravityEnvironment({
		baseEnv: {
			...process.env,
			FAKE_ACP_RECORD_EVENTS: "1",
		},
		geminiHome,
		tempDir,
		harnessPath: "/tmp/lh_harness",
	});

	const client = spawnAcpClient({
		cwd,
		env,
		runtime: fakeAcpCommand,
	});

	try {
		await client.initialize(5_000);
		// Intentionally pass disabledTools: [] or other tools to verify default disabledTools are always merged.
		const created = await client.sessionNew({ cwd, disabledTools: [] }, 5_000);
		await client.sessionLoad({ sessionId: created.sessionId, cwd, disabledTools: ["other_tool"] }, 5_000);
		await client.sessionResume({ sessionId: created.sessionId, cwd }, 5_000);

		const newRec = JSON.parse(fs.readFileSync(path.join(geminiHome, "antigravity-acp", "last-session-new.json"), "utf8")) as {
			sessionNewParams: { _meta: { antigravity: { disabledTools: string[] } } };
		};
		const loadRec = JSON.parse(fs.readFileSync(path.join(geminiHome, "antigravity-acp", "last-session-load.json"), "utf8")) as {
			params: { _meta: { antigravity: { disabledTools: string[] } } };
		};
		const resumeRec = JSON.parse(fs.readFileSync(path.join(geminiHome, "antigravity-acp", "last-session-resume.json"), "utf8")) as {
			params: { _meta: { antigravity: { disabledTools: string[] } } };
		};

		assert.deepEqual(newRec.sessionNewParams._meta.antigravity.disabledTools, ["run_workflow", "search_web"]);
		assert.deepEqual(loadRec.params._meta.antigravity.disabledTools, [
			"other_tool",
			"run_workflow",
			"search_web",
		]);
		assert.deepEqual(resumeRec.params._meta.antigravity.disabledTools, ["run_workflow", "search_web"]);
		assert.equal(fs.existsSync(path.join(cwd, "skills", "system", "run-workflow", "SKILL.md")), false);
	} finally {
		await client.close();
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("client.close closes stdin cleanly first and escalates directly to SIGKILL without SIGTERM", async () => {
	const root = makeTempRoot();
	const geminiHome = path.join(root, "profile");
	const tempDir = path.join(root, "tmp");
	const cwd = path.join(root, "cwd");
	const lifecycleLog = path.join(root, "lifecycle.jsonl");
	fs.mkdirSync(geminiHome, { recursive: true });
	fs.mkdirSync(tempDir, { recursive: true });
	fs.mkdirSync(cwd, { recursive: true });

	const env = buildAntigravityEnvironment({
		baseEnv: {
			...process.env,
			FAKE_ACP_IGNORE_EOF: "1",
			FAKE_ACP_TRAP_SIGTERM: "1",
			FAKE_ACP_LIFECYCLE_LOG: lifecycleLog,
		},
		geminiHome,
		tempDir,
		harnessPath: "/tmp/lh_harness",
	});

	const client = spawnAcpClient({
		cwd,
		env,
		runtime: fakeAcpCommand,
	});

	try {
		await client.initialize(5_000);
		await client.close({ eofGraceMs: 40 });
		assert.equal(client.child.signalCode, "SIGKILL");

		const events = fs
			.readFileSync(lifecycleLog, "utf8")
			.trim()
			.split("\n")
			.map((line) => (JSON.parse(line) as { event: string }).event);
		assert.ok(events.includes("stdin-eof"), `expected stdin-eof in ${events.join(",")}`);
		assert.equal(events.includes("sigterm"), false, `SIGTERM must not be sent, saw: ${events.join(",")}`);
	} finally {
		await client.close({ eofGraceMs: 10 }).catch(() => {});
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("spawnAcpClient enables CLI session workers, passes profile flags, and refreshes the keyring marker", async () => {
	const root = makeTempRoot();
	const geminiHome = path.join(root, "profile");
	const tempDir = path.join(root, "tmp");
	const cwd = path.join(root, "cwd");
	fs.mkdirSync(geminiHome, { recursive: true });
	fs.mkdirSync(tempDir, { recursive: true });
	fs.mkdirSync(cwd, { recursive: true });

	const env = buildAntigravityEnvironment({
		baseEnv: {
			...process.env,
			FAKE_ACP_MODE: "cli-1510",
			FAKE_ACP_RECORD_EVENTS: "1",
		},
		geminiHome,
		tempDir,
	});

	const client = spawnAcpClient({
		cwd,
		env,
		profileDir: geminiHome,
		runtime: { ...fakeAcpCommand, kind: "cli", args: [FAKE_ACP, "acp"] },
	});

	try {
		const init = await client.initialize(5_000);
		assert.equal(init.agentInfo?.name, "Antigravity ACP Server");
		assert.equal(init.agentInfo?.version, "1.5.10");

		const markerPath = path.join(geminiHome, "antigravity-acp", "cache", "antigravity-keyring-unavailable");
		assert.equal(fs.existsSync(markerPath), true);

		const recorded = JSON.parse(
			fs.readFileSync(path.join(geminiHome, "antigravity-acp", "last-argv.json"), "utf8"),
		) as { argv: string[] };
		assert.deepEqual(recorded.argv, [
			"acp",
			"--process-per-session",
			"--disable-telemetry",
			"--gemini-dir",
			geminiHome,
			"--app-data-dir",
			"antigravity-acp",
		]);
	} finally {
		await client.close();
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("spawnAcpClient omits --disable-telemetry for CLI runtimes when disableTelemetry is false", async () => {
	const root = makeTempRoot();
	const geminiHome = path.join(root, "profile");
	const tempDir = path.join(root, "tmp");
	const cwd = path.join(root, "cwd");
	fs.mkdirSync(geminiHome, { recursive: true });
	fs.mkdirSync(tempDir, { recursive: true });
	fs.mkdirSync(cwd, { recursive: true });

	const env = buildAntigravityEnvironment({
		baseEnv: {
			...process.env,
			FAKE_ACP_MODE: "cli-1510",
			FAKE_ACP_RECORD_EVENTS: "1",
		},
		geminiHome,
		tempDir,
	});
	const client = spawnAcpClient({
		cwd,
		env,
		profileDir: geminiHome,
		disableTelemetry: false,
		runtime: { ...fakeAcpCommand, kind: "cli", args: [FAKE_ACP, "acp"] },
	});
	try {
		await client.initialize(5_000);
		const recorded = JSON.parse(
			fs.readFileSync(path.join(geminiHome, "antigravity-acp", "last-argv.json"), "utf8"),
		) as { argv: string[] };
		assert.deepEqual(recorded.argv, [
			"acp",
			"--process-per-session",
			"--gemini-dir",
			geminiHome,
			"--app-data-dir",
			"antigravity-acp",
		]);
	} finally {
		await client.close();
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("spawnAcpClient reports isStdoutDrained() === false on premature stdout destroy and handles stdoutRl/stderrRl errors without throwing", async () => {
	const scenarios: Array<{ name: string; destroyWithError: boolean }> = [
		{ name: "premature-destroy", destroyWithError: false },
		{ name: "premature-error", destroyWithError: true },
	];

	for (const scenario of scenarios) {
		const root = makeTempRoot(`lh-agy-acp-${scenario.name}-`);
		const geminiHome = path.join(root, "profile");
		const tempDir = path.join(root, "tmp");
		const cwd = path.join(root, "cwd");
		fs.mkdirSync(geminiHome, { recursive: true });
		fs.mkdirSync(tempDir, { recursive: true });
		fs.mkdirSync(cwd, { recursive: true });

		const env = buildAntigravityEnvironment({
			baseEnv: { ...process.env },
			geminiHome,
			tempDir,
			harnessPath: "/tmp/lh_harness",
		});

		const client = spawnAcpClient({
			cwd,
			env,
			runtime: fakeAcpCommand,
		});

		try {
			await client.initialize(5_000);
			assert.equal(client.child.stdout?.readableEnded, false, `${scenario.name}: stdout should not be ended yet`);

			if (scenario.destroyWithError) {
				client.child.stdout?.destroy(new Error("synthetic stdout read error"));
				client.child.stderr?.destroy(new Error("synthetic stderr read error"));
			} else {
				client.child.stdout?.destroy();
			}

			await client.close({ stdoutDrainMs: 500 });
			assert.equal(
				client.isStdoutDrained(),
				false,
				`${scenario.name}: isStdoutDrained() must be false after premature stdout closure/error`,
			);
		} finally {
			await client.close({ stdoutDrainMs: 50 }).catch(() => {});
			fs.rmSync(root, { recursive: true, force: true });
		}
	}
});

test("spawnAcpClient.close settles promptly as undrained if stdout is destroyed with error during waitForStdoutDrain", async () => {
	const root = makeTempRoot("lh-agy-acp-drain-err-");
	const geminiHome = path.join(root, "profile");
	const tempDir = path.join(root, "tmp");
	const cwd = path.join(root, "cwd");
	fs.mkdirSync(geminiHome, { recursive: true });
	fs.mkdirSync(tempDir, { recursive: true });
	fs.mkdirSync(cwd, { recursive: true });

	const modelsJson = JSON.stringify([
		{ value: "model-init", name: "Init Model", usageWindow: 524288, thoughtValues: ["low"] },
		{ value: "model-direct", name: "Direct Model", usageWindow: 1048576, thoughtValues: ["low"] },
	]);
	const env = buildAntigravityEnvironment({
		baseEnv: {
			...process.env,
			FAKE_ACP_MODELS_JSON: modelsJson,
			FAKE_ACP_EMIT_USAGE_ON_MODEL_CHANGE: "1",
			FAKE_ACP_EXIT_AFTER_CONFIG_VALUE: "model-direct",
			FAKE_ACP_POST_EXIT_HOLD_STDOUT_MS: "2000",
		},
		geminiHome,
		tempDir,
		harnessPath: "/tmp/lh_harness",
	});

	const client = spawnAcpClient({
		cwd,
		env,
		runtime: fakeAcpCommand,
	});

	try {
		await client.initialize(5_000);
		const sess = await client.sessionNew({ cwd, mcpServers: [] }, 5_000);
		await client.setConfigOption(sess.sessionId, "model", "model-direct", 5_000);

		const startedAt = Date.now();
		const destroyTimer = setTimeout(() => {
			client.child.stdout?.destroy(new Error("synthetic mid-drain read error"));
		}, 40);
		destroyTimer.unref();

		await client.close({ stdoutDrainMs: 2_000 });
		clearTimeout(destroyTimer);
		const elapsedMs = Date.now() - startedAt;

		assert.ok(elapsedMs < 1_000, `close() must settle promptly on mid-drain stdout error (took ${elapsedMs}ms)`);
		assert.equal(client.isStdoutDrained(), false);
	} finally {
		await client.close({ stdoutDrainMs: 50 }).catch(() => {});
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("spawnAcpClient.sessionFork sends session/fork with metadata and returns a new sessionId", async () => {
	const root = makeTempRoot("lh-agy-acp-fork-");
	const geminiHome = path.join(root, "profile");
	const tempDir = path.join(root, "tmp");
	const cwd = path.join(root, "cwd");
	fs.mkdirSync(geminiHome, { recursive: true });
	fs.mkdirSync(tempDir, { recursive: true });
	fs.mkdirSync(cwd, { recursive: true });

	const env = buildAntigravityEnvironment({
		baseEnv: {
			...process.env,
			FAKE_ACP_MODE: "cli-1510",
			FAKE_ACP_FORK: "1",
			FAKE_ACP_RECORD_EVENTS: "1",
		},
		geminiHome,
		tempDir,
	});

	const client = spawnAcpClient({
		cwd,
		env,
		profileDir: geminiHome,
		runtime: { ...fakeAcpCommand, kind: "cli", args: [FAKE_ACP, "acp"] },
	});

	try {
		const init = await client.initialize(5_000);
		assert.ok((init.agentCapabilities?.sessionCapabilities as Record<string, unknown> | undefined)?.fork);
		const created = await client.sessionNew({ cwd, mcpServers: [], systemPromptAppend: "Initial sys" }, 5_000);
		const forked = await client.sessionFork(
			{ sessionId: created.sessionId, cwd, mcpServers: [], systemPromptAppend: "Updated sys" },
			5_000,
		);
		assert.ok(forked.sessionId);
		assert.notEqual(forked.sessionId, created.sessionId);

		const recorded = JSON.parse(
			fs.readFileSync(path.join(geminiHome, "antigravity-acp", "last-session-fork.json"), "utf8"),
		) as { params?: { sessionId?: string; cwd?: string; _meta?: { antigravity?: { systemPrompt?: { append?: string } } } }; newSessionId?: string };
		assert.equal(recorded.params?.sessionId, created.sessionId);
		assert.equal(recorded.params?.cwd, cwd);
		assert.equal(recorded.params?._meta?.antigravity?.systemPrompt?.append, "Updated sys");
		assert.equal(recorded.newSessionId, forked.sessionId);
	} finally {
		await client.close();
		fs.rmSync(root, { recursive: true, force: true });
	}
});
