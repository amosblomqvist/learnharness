import assert from "node:assert/strict";
import type { ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import packageMetadata from "../package.json" with { type: "json" };
import {
	AcpRpcError,
	buildAntigravitySessionMeta,
	classifyAntigravityRpcError,
	clientInfoForRuntime,
	formatAntigravityError,
	isAntigravitySignInRequiredError,
	spawnAcpClient,
	supportsAntigravityLogout,
	supportsAntigravitySessionClose,
	supportsAntigravitySystemPromptAppend,
} from "../src/agent/antigravity/acp-client.ts";
import { buildAntigravitySpawnTarget, quoteWindowsCmdArg } from "../src/agent/antigravity/installation.ts";
import { buildAntigravityEnvironment } from "../src/agent/antigravity/profile.ts";

const FAKE_ACP = path.resolve(import.meta.dirname, "fixtures", "antigravity", "fake-acp.mjs");

function makeTempRoot(prefix = "lh-agy-acp-"): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("clientInfoForRuntime always identifies LearnHarness and capability helpers inspect 1.5.13 initialize payload", () => {
	assert.deepEqual(clientInfoForRuntime(), {
		name: "learnharness",
		title: "LearnHarness",
		version: packageMetadata.version,
	});
	assert.equal(
		supportsAntigravitySystemPromptAppend({
			agentCapabilities: { _meta: { antigravity: { systemPrompt: { append: true } } } },
		}),
		true,
	);
	assert.equal(supportsAntigravitySystemPromptAppend({ agentCapabilities: {} }), false);
	assert.equal(supportsAntigravitySystemPromptAppend(null), false);
	assert.equal(supportsAntigravitySessionClose({ agentCapabilities: { sessionCapabilities: { close: {} } } }), true);
	assert.equal(supportsAntigravitySessionClose({ agentCapabilities: { session_capabilities: { close: {} } } }), true);
	assert.equal(supportsAntigravitySessionClose({ agentCapabilities: { sessionCapabilities: { resume: {} } } }), false);
	assert.equal(supportsAntigravityLogout({ agentCapabilities: { auth: { logout: {} } } }), true);
	assert.equal(supportsAntigravityLogout({ agentCapabilities: {} }), false);

	assert.deepEqual(
		buildAntigravitySessionMeta({ systemPromptAppend: "You are a tutor.", supportsSystemPromptAppend: true }),
		{
			disableBuiltInTools: true,
			antigravity: { systemPrompt: { append: "You are a tutor." } },
		},
	);
	assert.deepEqual(
		buildAntigravitySessionMeta({ systemPromptAppend: "You are a tutor.", supportsSystemPromptAppend: false }),
		{ disableBuiltInTools: true },
	);
	assert.deepEqual(
		buildAntigravitySessionMeta({ systemPromptAppend: "   ", supportsSystemPromptAppend: true }),
		{ disableBuiltInTools: true },
	);
});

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

test("classifyAntigravityRpcError and isAntigravitySignInRequiredError classify 1.5.13 auth, subscription, session/new, IPv6, and large-page kernel failures", () => {
	const unauth = new AcpRpcError("Authentication required", -32000);
	const noBrowser = new AcpRpcError("No browser is available here (this is a remote (SSH) session)", -32603);
	const subReq = new AcpRpcError("SUBSCRIPTION_REQUIRED: upgrade plan", -32603);
	const subReqWith32000 = new AcpRpcError("SUBSCRIPTION_REQUIRED: account not eligible", -32000);
	const sessionFail = new AcpRpcError("internal model load failure", -32603);

	assert.equal(isAntigravitySignInRequiredError(unauth), true);
	assert.equal(isAntigravitySignInRequiredError(noBrowser), true);
	assert.equal(isAntigravitySignInRequiredError(sessionFail), false);
	assert.equal(isAntigravitySignInRequiredError(new Error("Authentication required")), false);

	assert.match(classifyAntigravityRpcError(unauth), /sign-in is required or expired/i);
	assert.match(classifyAntigravityRpcError(noBrowser), /sign-in is required or expired/i);
	assert.match(classifyAntigravityRpcError(subReq), /eligible Antigravity subscription/i);
	assert.match(classifyAntigravityRpcError(subReqWith32000), /eligible Antigravity subscription/i);
	assert.match(
		classifyAntigravityRpcError(new AcpRpcError("Authentication error", -32000), {
			stderrTail: "rpc failed: SUBSCRIPTION_REQUIRED",
		}),
		/eligible Antigravity subscription/i,
	);
	assert.match(
		classifyAntigravityRpcError(new Error("oauth error: access_denied"), { phase: "auth" }),
		/Google sign-in was not approved/i,
	);
	assert.match(
		classifyAntigravityRpcError(sessionFail, { method: "session/new" }),
		/could not initialize a session or load models/i,
	);
	assert.match(
		classifyAntigravityRpcError(new Error("socket failed"), {
			stderrTail: "Address family not supported (AF_INET6)",
			platform: "linux",
		}),
		/kernel IPv6 support is disabled/i,
	);
	assert.match(
		classifyAntigravityRpcError(new Error("exited"), {
			stderrTail: "page-size.cc: Compile-time page size does not match",
			platform: "linux",
		}),
		/4 KiB memory pages/i,
	);

	// Idempotent formatting: re-formatting or classifying an already-formatted AcpRpcError must not duplicate hints.
	const formattedIpv6 = formatAntigravityError(
		"Socket initialization failed",
		"Address family not supported (AF_INET6) enforce_kernel_ipv6_support",
		"linux",
	);
	assert.equal(formatAntigravityError(formattedIpv6, "AF_INET6", "linux"), formattedIpv6);
	const classifiedIpv6 = classifyAntigravityRpcError(new AcpRpcError(formattedIpv6, -32603), {
		method: "session/new",
		stderrTail: "AF_INET6",
		platform: "linux",
	});
	assert.equal(classifiedIpv6, formattedIpv6);
	assert.equal(classifiedIpv6.match(/kernel IPv6 support is disabled/gi)?.length, 1);

	const formattedPageSize = formatAntigravityError(
		"Process exited",
		"page-size.cc: Compile-time page size does not match",
		"linux",
	);
	assert.equal(formatAntigravityError(formattedPageSize, "page-size.cc", "linux"), formattedPageSize);
	const classifiedPageSize = classifyAntigravityRpcError(new AcpRpcError(formattedPageSize, -32603), {
		method: "session/new",
		platform: "linux",
	});
	assert.equal(classifiedPageSize, formattedPageSize);
	assert.equal(classifiedPageSize.match(/4 KiB memory pages/gi)?.length, 1);
});

test("spawnAcpClient gates _meta.antigravity.systemPrompt.append and session/close on 1.5.13 capabilities and always sends disableBuiltInTools: true", async () => {
	const root = makeTempRoot();
	const geminiHome = path.join(root, "profile");
	const tempDir = path.join(root, "tmp");
	const cwd = path.join(root, "cwd");
	fs.mkdirSync(geminiHome, { recursive: true });
	fs.mkdirSync(tempDir, { recursive: true });
	fs.mkdirSync(cwd, { recursive: true });

	try {
		// 1. Capabilities advertised: sends systemPrompt.append and session/close
		const envOn = buildAntigravityEnvironment({
			baseEnv: { ...process.env, FAKE_ACP_RECORD_EVENTS: "1" },
			geminiHome,
			tempDir,
		});
		const clientOn = spawnAcpClient({
			cwd,
			env: envOn,
			profileDir: geminiHome,
			runtime: { executablePath: FAKE_ACP, args: ["acp"], version: "1.5.13" },
		});
		try {
			assert.equal(clientOn.getInitializeResult(), null);
			const init = await clientOn.initialize(5_000);
			assert.equal(init.agentInfo?.name, "Antigravity ACP Server");
			assert.deepEqual(clientOn.getInitializeResult(), init);
			const sess = await clientOn.sessionNew({ cwd, systemPromptAppend: "You are a tutor." }, 5_000);
			await clientOn.sessionClose(sess.sessionId, 2_000);

			const rec = JSON.parse(
				fs.readFileSync(path.join(geminiHome, "antigravity-acp", "last-session-new.json"), "utf8"),
			) as {
				initParams: { clientInfo: { name: string; title?: string; version: string } };
				sessionNewParams: { _meta: Record<string, unknown> };
			};
			assert.deepEqual(rec.initParams.clientInfo, {
				name: "learnharness",
				title: "LearnHarness",
				version: packageMetadata.version,
			});
			assert.deepEqual(rec.sessionNewParams._meta, {
				disableBuiltInTools: true,
				antigravity: { systemPrompt: { append: "You are a tutor." } },
			});
			assert.equal(fs.existsSync(path.join(geminiHome, "antigravity-acp", "last-session-close.json")), true);
		} finally {
			await clientOn.close();
		}

		// 2. Capabilities omitted: omits systemPrompt.append and skips session/close
		fs.rmSync(path.join(geminiHome, "antigravity-acp", "last-session-close.json"), { force: true });
		const envOff = buildAntigravityEnvironment({
			baseEnv: {
				...process.env,
				FAKE_ACP_RECORD_EVENTS: "1",
				FAKE_ACP_DISABLE_SYSTEM_PROMPT_APPEND: "1",
				FAKE_ACP_DISABLE_SESSION_CLOSE: "1",
			},
			geminiHome,
			tempDir,
		});
		const clientOff = spawnAcpClient({
			cwd,
			env: envOff,
			profileDir: geminiHome,
			runtime: { executablePath: FAKE_ACP, args: ["acp"], version: "1.5.13" },
		});
		try {
			await clientOff.initialize(5_000);
			const sess = await clientOff.sessionNew({ cwd, systemPromptAppend: "Should be omitted" }, 5_000);
			await clientOff.sessionClose(sess.sessionId, 2_000);

			const rec = JSON.parse(
				fs.readFileSync(path.join(geminiHome, "antigravity-acp", "last-session-new.json"), "utf8"),
			) as { sessionNewParams: { _meta: Record<string, unknown> } };
			assert.deepEqual(rec.sessionNewParams._meta, { disableBuiltInTools: true });
			assert.equal(fs.existsSync(path.join(geminiHome, "antigravity-acp", "last-session-close.json")), false);

			// Explicit supportsSystemPromptAppend: true must NOT bypass initialize capability negotiation.
			const sessForced = await clientOff.sessionNew(
				{ cwd, systemPromptAppend: "Must still be omitted", supportsSystemPromptAppend: true },
				5_000,
			);
			await clientOff.sessionLoad(
				{ sessionId: sessForced.sessionId, cwd, systemPromptAppend: "Must still be omitted", supportsSystemPromptAppend: true },
				5_000,
			);
			await clientOff.sessionResume(
				{ sessionId: sessForced.sessionId, cwd, systemPromptAppend: "Must still be omitted", supportsSystemPromptAppend: true },
				5_000,
			);
			const recNewForced = JSON.parse(
				fs.readFileSync(path.join(geminiHome, "antigravity-acp", "last-session-new.json"), "utf8"),
			) as { sessionNewParams: { _meta: Record<string, unknown> } };
			const recLoadForced = JSON.parse(
				fs.readFileSync(path.join(geminiHome, "antigravity-acp", "last-session-load.json"), "utf8"),
			) as { params: { _meta: Record<string, unknown> } };
			const recResumeForced = JSON.parse(
				fs.readFileSync(path.join(geminiHome, "antigravity-acp", "last-session-resume.json"), "utf8"),
			) as { params: { _meta: Record<string, unknown> } };
			assert.deepEqual(recNewForced.sessionNewParams._meta, { disableBuiltInTools: true });
			assert.deepEqual(recLoadForced.params._meta, { disableBuiltInTools: true });
			assert.deepEqual(recResumeForced.params._meta, { disableBuiltInTools: true });
		} finally {
			await clientOff.close();
		}
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("spawnAcpClient handles initialize, session/new metadata, config options, and unconditionally declines session/request_permission", async () => {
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
	});

	const seenPermissions: unknown[] = [];
	const client = spawnAcpClient({
		cwd,
		env,
		profileDir: geminiHome,
		runtime: { executablePath: FAKE_ACP, args: ["acp"], version: "1.5.13" },
		onPermissionRequest: (params) => {
			seenPermissions.push(params);
		},
	});

	try {
		const init = await client.initialize(5_000);
		assert.equal(init.agentInfo?.name, "Antigravity ACP Server");

		const sess = await client.sessionNew(
			{
				cwd,
				mcpServers: [],
				systemPromptAppend: "You are a tutor.",
			},
			5_000,
		);
		assert.ok(sess.sessionId);

		const recordedSessionNew = JSON.parse(
			fs.readFileSync(path.join(geminiHome, "antigravity-acp", "last-session-new.json"), "utf8"),
		) as {
			initParams: {
				clientInfo: { name: string; title?: string; version: string };
				clientCapabilities: { fs: { readTextFile: boolean; writeTextFile: boolean }; terminal: boolean };
			};
			sessionNewParams: {
				_meta: Record<string, unknown>;
			};
		};
		assert.deepEqual(recordedSessionNew.initParams.clientInfo, {
			name: "learnharness",
			title: "LearnHarness",
			version: packageMetadata.version,
		});
		assert.deepEqual(recordedSessionNew.initParams.clientCapabilities, {
			fs: { readTextFile: false, writeTextFile: false },
			terminal: false,
		});
		assert.deepEqual(recordedSessionNew.sessionNewParams._meta, {
			disableBuiltInTools: true,
			antigravity: { systemPrompt: { append: "You are a tutor." } },
		});

		await client.setConfigOption(sess.sessionId, "model", "gemini-3.1-pro", 5_000);
		const promptRes = await client.prompt(sess.sessionId, [{ type: "text", text: "Hi" }], 5_000);
		assert.equal(promptRes.stopReason, "end_turn");

		assert.equal(seenPermissions.length, 1);
		const recordedPerm = JSON.parse(
			fs.readFileSync(path.join(geminiHome, "antigravity-acp", "last-permission-response.json"), "utf8"),
		) as { result?: { outcome?: { outcome?: string } } };
		assert.equal(recordedPerm.result?.outcome?.outcome, "cancelled");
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
	});

	const client = spawnAcpClient({
		cwd,
		env,
		profileDir: geminiHome,
		runtime: { executablePath: FAKE_ACP, args: ["acp"], version: "1.5.13" },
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

test("spawnAcpClient surfaces AcpRpcError with IPv6 context on Linux stderr failure and classifies session/new errors", async () => {
	const root = makeTempRoot();
	const geminiHome = path.join(root, "profile");
	const tempDir = path.join(root, "tmp");
	const cwd = path.join(root, "cwd");
	fs.mkdirSync(geminiHome, { recursive: true });
	fs.mkdirSync(tempDir, { recursive: true });
	fs.mkdirSync(cwd, { recursive: true });

	try {
		const env = buildAntigravityEnvironment({
			baseEnv: {
				...process.env,
				FAKE_ACP_STREAM_MODE: "ipv6-error",
			},
			geminiHome,
			tempDir,
		});

		const client = spawnAcpClient({
			cwd,
			env,
			profileDir: geminiHome,
			runtime: { executablePath: FAKE_ACP, args: ["acp"], version: "1.5.13" },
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
		}

		const envSessionErr = buildAntigravityEnvironment({
			baseEnv: {
				...process.env,
				FAKE_ACP_SESSION_NEW_ERROR_CODE: "-32603",
				FAKE_ACP_SESSION_NEW_ERROR_MSG: "No browser is available here (SSH)",
			},
			geminiHome,
			tempDir,
		});
		const errClient = spawnAcpClient({
			cwd,
			env: envSessionErr,
			profileDir: geminiHome,
			runtime: { executablePath: FAKE_ACP, args: ["acp"], version: "1.5.13" },
		});
		try {
			await errClient.initialize(5_000);
			await assert.rejects(
				() => errClient.sessionNew({ cwd }, 5_000),
				(err: unknown) =>
					err instanceof AcpRpcError &&
					err.code === -32603 &&
					isAntigravitySignInRequiredError(err) &&
					/sign-in is required or expired/i.test(classifyAntigravityRpcError(err, { method: "session/new" })),
			);
		} finally {
			await errClient.close();
		}
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("spawnAcpClient sends _meta.disableBuiltInTools: true (never disabledTools) on sessionNew, sessionLoad, and sessionResume without creating SKILL.md", async () => {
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
	});

	const client = spawnAcpClient({
		cwd,
		env,
		profileDir: geminiHome,
		runtime: { executablePath: FAKE_ACP, args: ["acp"], version: "1.5.13" },
	});

	try {
		await client.initialize(5_000);
		const created = await client.sessionNew({ cwd }, 5_000);
		await client.sessionLoad({ sessionId: created.sessionId, cwd }, 5_000);
		await client.sessionResume({ sessionId: created.sessionId, cwd }, 5_000);

		const newRec = JSON.parse(fs.readFileSync(path.join(geminiHome, "antigravity-acp", "last-session-new.json"), "utf8")) as {
			sessionNewParams: { _meta: Record<string, unknown> };
		};
		const loadRec = JSON.parse(fs.readFileSync(path.join(geminiHome, "antigravity-acp", "last-session-load.json"), "utf8")) as {
			params: { _meta: Record<string, unknown> };
		};
		const resumeRec = JSON.parse(fs.readFileSync(path.join(geminiHome, "antigravity-acp", "last-session-resume.json"), "utf8")) as {
			params: { _meta: Record<string, unknown> };
		};

		assert.deepEqual(newRec.sessionNewParams._meta, { disableBuiltInTools: true });
		assert.deepEqual(loadRec.params._meta, { disableBuiltInTools: true });
		assert.deepEqual(resumeRec.params._meta, { disableBuiltInTools: true });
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
	});

	const client = spawnAcpClient({
		cwd,
		env,
		profileDir: geminiHome,
		runtime: { executablePath: FAKE_ACP, args: ["acp"], version: "1.5.13" },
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

test("spawnAcpClient refreshes keyring marker and passes --gemini-dir/--app-data-dir uniformly", async () => {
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
		runtime: { executablePath: FAKE_ACP, args: ["acp"], version: "1.5.13" },
	});

	try {
		const init = await client.initialize(5_000);
		assert.equal(init.agentInfo?.name, "Antigravity ACP Server");
		assert.equal(init.agentInfo?.version, "1.5.13");

		const markerPath = path.join(geminiHome, "antigravity-acp", "cache", "antigravity-keyring-unavailable");
		assert.equal(fs.existsSync(markerPath), true);

		const recorded = JSON.parse(
			fs.readFileSync(path.join(geminiHome, "antigravity-acp", "last-argv.json"), "utf8"),
		) as { argv: string[] };
		assert.deepEqual(recorded.argv, ["acp", "--gemini-dir", geminiHome, "--app-data-dir", "antigravity-acp"]);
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
		});

		const client = spawnAcpClient({
			cwd,
			env,
			profileDir: geminiHome,
			runtime: { executablePath: FAKE_ACP, args: ["acp"], version: "1.5.13" },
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
	});

	const client = spawnAcpClient({
		cwd,
		env,
		profileDir: geminiHome,
		runtime: { executablePath: FAKE_ACP, args: ["acp"], version: "1.5.13" },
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

test("spawnAcpClient fails closed before spawning when profileDir is missing or keyring cache path is a regular file", () => {
	const root = makeTempRoot("lh-agy-acp-failclosed-");
	const cwd = path.join(root, "cwd");
	fs.mkdirSync(cwd, { recursive: true });

	let spawnCalls = 0;
	const spySpawn = (() => {
		spawnCalls++;
		throw new Error("spawnProcess must not be called when keyring isolation fails");
	}) as unknown as typeof spawn;

	try {
		// 1. Missing profileDir and missing env.GEMINI_HOME
		const envWithoutProfile: NodeJS.ProcessEnv = { ...process.env };
		delete envWithoutProfile.GEMINI_HOME;
		assert.throws(
			() =>
				spawnAcpClient({
					cwd,
					env: envWithoutProfile,
					runtime: { executablePath: FAKE_ACP, args: ["acp"], version: "1.5.13" },
					spawnProcess: spySpawn,
				}),
			/profileDir/i,
		);
		assert.equal(spawnCalls, 0);

		const missingProfile = path.join(root, "missing-profile");
		assert.throws(() => spawnAcpClient({ cwd, env: process.env, profileDir: missingProfile,
			runtime: { executablePath: FAKE_ACP, args: ["acp"], version: "1.5.13" }, spawnProcess: spySpawn }), /profileDir/i);
		assert.equal(fs.existsSync(missingProfile), false);
		assert.equal(spawnCalls, 0);
		const unresolvedProfile = `${path.join(cwd, "missing")}${path.sep}..`;
		assert.throws(() => spawnAcpClient({ cwd, env: process.env, profileDir: unresolvedProfile,
			runtime: { executablePath: FAKE_ACP, args: ["acp"], version: "1.5.13" }, spawnProcess: spySpawn }), /profileDir/i);
		assert.equal(spawnCalls, 0);
		assert.equal(fs.existsSync(path.join(cwd, "antigravity-acp")), false);
		const linkProfile = path.join(root, "profile-link");
		fs.symlinkSync(cwd, linkProfile);
		assert.throws(() => spawnAcpClient({ cwd, env: process.env, profileDir: `${linkProfile}/`,
			runtime: { executablePath: FAKE_ACP, args: ["acp"], version: "1.5.13" }, spawnProcess: spySpawn }), /profileDir/i);
		assert.equal(spawnCalls, 0);

		// 2. profileDir is a regular file
		const fileProfile = path.join(root, "not-a-dir");
		fs.writeFileSync(fileProfile, "corrupt", "utf8");
		assert.throws(() =>
			spawnAcpClient({
				cwd,
				env: { ...process.env, GEMINI_HOME: fileProfile },
				profileDir: fileProfile,
				runtime: { executablePath: FAKE_ACP, args: ["acp"], version: "1.5.13" },
				spawnProcess: spySpawn,
			}),
		);
		assert.equal(spawnCalls, 0);

		// 3. antigravity-acp/cache is a regular file
		const corruptCacheProfile = path.join(root, "corrupt-cache-profile");
		fs.mkdirSync(path.join(corruptCacheProfile, "antigravity-acp"), { recursive: true });
		fs.writeFileSync(path.join(corruptCacheProfile, "antigravity-acp", "cache"), "not-a-directory", "utf8");
		assert.throws(() =>
			spawnAcpClient({
				cwd,
				env: { ...process.env, GEMINI_HOME: corruptCacheProfile },
				profileDir: corruptCacheProfile,
				runtime: { executablePath: FAKE_ACP, args: ["acp"], version: "1.5.13" },
				spawnProcess: spySpawn,
			}),
		);
		assert.equal(spawnCalls, 0);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("spawnAcpClient wraps Windows .cmd/.bat launches via ComSpec with quoted path boundaries for paths containing spaces", async () => {
	const root = makeTempRoot("lh-agy-acp-win32-");
	const profileDir = path.join(root, "profile with spaces ");
	const cwd = path.join(root, "cwd");
	fs.mkdirSync(profileDir, { recursive: true });
	fs.mkdirSync(cwd, { recursive: true });

	const capturedCalls: Array<{ command: string; args: readonly string[]; options: Parameters<typeof spawn>[2] }> = [];
	const fakeStdout = new PassThrough();
	const fakeStderr = new PassThrough();
	const fakeChild = Object.assign(new EventEmitter(), {
		stdin: new PassThrough(),
		stdout: fakeStdout,
		stderr: fakeStderr,
		exitCode: 0,
		signalCode: null,
		kill: () => true,
	}) as unknown as ChildProcess;

	const mockSpawn = ((command: string, args: readonly string[], options: Parameters<typeof spawn>[2]) => {
		capturedCalls.push({ command, args, options });
		return fakeChild;
	}) as unknown as typeof spawn;

	try {
		const executablePath = "C:\\Program Files\\Antigravity\\agy.cmd";
		const client = spawnAcpClient({
			cwd,
			env: { ...process.env, ComSpec: "C:\\Windows\\System32\\cmd.exe", GEMINI_HOME: profileDir },
			profileDir,
			platform: "win32",
			runtime: { executablePath, args: ["acp"], version: "1.5.13" },
			spawnProcess: mockSpawn,
		});

		const captured = capturedCalls[0];
		assert.ok(captured, "expected spawnProcess to be invoked");
		assert.equal(captured.command, "C:\\Windows\\System32\\cmd.exe");
		assert.deepEqual(captured.args.slice(0, 3), ["/d", "/s", "/c"]);
		assert.equal(
			captured.args[3],
			`""C:\\Program Files\\Antigravity\\agy.cmd" acp --gemini-dir "${profileDir}" --app-data-dir antigravity-acp"`,
		);
		assert.equal(captured.options?.shell, false);
		assert.equal(captured.options?.windowsVerbatimArguments, true);
		assert.equal(
			fs.existsSync(path.join(profileDir, "antigravity-acp", "cache", "antigravity-keyring-unavailable")),
			true,
		);

		// Also verify metacharacter escaping and direct spawn for non-.cmd Windows executables.
		assert.equal(quoteWindowsCmdArg("C:\\Users\\A&B (1)\\profile"), '"C:\\Users\\A&B (1)\\profile"');
		assert.equal(quoteWindowsCmdArg("C:\\Users\\100%Test\\profile"), '"C:\\Users\\100"%"Test\\profile"');
		assert.equal(quoteWindowsCmdArg('foo"bar&baz'), '"foo"\\^""bar&baz"');
		assert.throws(() => quoteWindowsCmdArg("bad\narg"), /newline/i);

		const directWinExe = buildAntigravitySpawnTarget(
			"C:\\Program Files\\Antigravity\\agy.exe",
			["acp", "--gemini-dir", profileDir],
			"win32",
		);
		assert.equal(directWinExe.command, "C:\\Program Files\\Antigravity\\agy.exe");
		assert.deepEqual(directWinExe.args, ["acp", "--gemini-dir", profileDir]);
		assert.deepEqual(directWinExe.options, { shell: false });

		const defaultComSpec = buildAntigravitySpawnTarget(
			"C:\\Program Files\\Antigravity\\agy.BAT",
			["acp"],
			"win32",
			{},
		);
		assert.equal(defaultComSpec.command, "cmd.exe");
		assert.deepEqual(defaultComSpec.args, ["/d", "/s", "/c", '""C:\\Program Files\\Antigravity\\agy.BAT" acp"']);
		assert.deepEqual(defaultComSpec.options, { shell: false, windowsVerbatimArguments: true });

		fakeStdout.end();
		fakeStderr.end();
		await client.close();
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test(
	"spawnAcpClient preserves trailing backslashes in POSIX profileDir and rejects missing backslash-suffixed paths even when the prefix exists",
	{ skip: process.platform === "win32" },
	async () => {
		const root = makeTempRoot("lh-agy-acp-posix-bs-");
		const cwd = path.join(root, "cwd");
		const backslashProfile = path.join(root, "dir-with-backslash\\");
		const prefixOnlyDir = path.join(root, "prefix-only");
		const missingBackslashProfile = `${prefixOnlyDir}\\`;
		fs.mkdirSync(cwd, { recursive: true });
		fs.mkdirSync(backslashProfile, { recursive: true });
		fs.mkdirSync(prefixOnlyDir, { recursive: true });

		const capturedCalls: Array<{ command: string; args: readonly string[] }> = [];
		const fakeStdout = new PassThrough();
		const fakeStderr = new PassThrough();
		const fakeChild = Object.assign(new EventEmitter(), {
			stdin: new PassThrough(),
			stdout: fakeStdout,
			stderr: fakeStderr,
			exitCode: 0,
			signalCode: null,
			kill: () => true,
		}) as unknown as ChildProcess;

		const mockSpawn = ((command: string, args: readonly string[]) => {
			capturedCalls.push({ command, args });
			return fakeChild;
		}) as unknown as typeof spawn;

		try {
			// 1. Existing POSIX directory ending with "\" succeeds and preserves the trailing backslash.
			const client = spawnAcpClient({
				cwd,
				env: { ...process.env, GEMINI_HOME: backslashProfile },
				profileDir: backslashProfile,
				runtime: { executablePath: FAKE_ACP, args: ["acp"], version: "1.5.13" },
				spawnProcess: mockSpawn,
			});

			assert.equal(capturedCalls.length, 1);
			assert.deepEqual(capturedCalls[0]?.args, ["acp", "--gemini-dir", backslashProfile, "--app-data-dir", "antigravity-acp"]);
			assert.equal(
				fs.existsSync(path.join(backslashProfile, "antigravity-acp", "cache", "antigravity-keyring-unavailable")),
				true,
			);
			assert.equal(fs.existsSync(path.join(root, "dir-with-backslash")), false);

			fakeStdout.end();
			fakeStderr.end();
			await client.close();

			// 2. Non-existent path ending in "\" is rejected even when the prefix without "\" exists.
			let unexpectedSpawns = 0;
			const spySpawn = (() => {
				unexpectedSpawns++;
				throw new Error("spawnProcess must not be called for non-existent backslash-suffixed profileDir");
			}) as unknown as typeof spawn;

			assert.throws(
				() =>
					spawnAcpClient({
						cwd,
						env: { ...process.env, GEMINI_HOME: missingBackslashProfile },
						profileDir: missingBackslashProfile,
						runtime: { executablePath: FAKE_ACP, args: ["acp"], version: "1.5.13" },
						spawnProcess: spySpawn,
					}),
				/profileDir/i,
			);
			assert.equal(unexpectedSpawns, 0);
			assert.equal(fs.existsSync(missingBackslashProfile), false);
			assert.equal(fs.existsSync(path.join(prefixOnlyDir, "antigravity-acp")), false);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	},
);
