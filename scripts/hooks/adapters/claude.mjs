#!/usr/bin/env node
/**
 * Claude Code hook adapter: `node claude.mjs post-tool-use|session-start|stop`.
 * Maps Claude's stdin JSON to the normalized core inputs and core results back to Claude's protocol.
 * Never crashes the session: any internal failure exits 0.
 */
import { lintFile } from "../core/lint-file.mjs";
import { sessionStart, stopCheck } from "../core/stop-gate.mjs";
import { cwdOrProcess, readPayload, sessionKey } from "./shared.mjs";

function emit(json) {
	process.stdout.write(`${JSON.stringify(json)}\n`);
}

function cwdOf(payload) {
	return cwdOrProcess(payload.cwd);
}

function postToolUse(payload) {
	const filePath = payload.tool_input?.file_path ?? payload.tool_response?.filePath;
	if (typeof filePath !== "string") return 0;
	const result = lintFile({ filePath, cwd: cwdOf(payload), projectDir: process.env.CLAUDE_PROJECT_DIR });
	if (result.status !== "errors") return 0;
	process.stderr.write(result.message);
	return 2;
}

async function stop(payload) {
	const result = await stopCheck({ sessionId: sessionKey("claude", payload.session_id), cwd: cwdOf(payload) });
	if (result.action === "block") emit({ decision: "block", reason: result.reason });
	else if (result.action === "warn") emit({ systemMessage: result.message });
	return 0;
}

async function main() {
	const event = process.argv[2];
	const payload = readPayload();
	if (event === "post-tool-use") return postToolUse(payload);
	if (event === "session-start") {
		sessionStart({ sessionId: sessionKey("claude", payload.session_id), cwd: cwdOf(payload) });
		return 0;
	}
	if (event === "stop") return stop(payload);
	return 0;
}

try {
	process.exitCode = (await main()) ?? 0;
} catch {
	process.exitCode = 0;
}
