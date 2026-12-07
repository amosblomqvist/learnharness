#!/usr/bin/env node
/**
 * Antigravity hook adapter: `node antigravity.mjs session-start|post-tool-use|stop`.
 * Maps Antigravity's camelCase stdin JSON to the normalized core inputs and core results back to Antigravity's protocol.
 * Never crashes the session: any internal failure exits 0.
 * Known limitations: the `overwriteResult` reply to post-tool-use has not been verified against a live
 * Antigravity session, and .agents/hooks.json runs this through POSIX `sh -c`, which native Windows lacks.
 */
import { spawnSync } from "node:child_process";
import { lintFile } from "../core/lint-file.mjs";
import { sessionStart, stopCheck } from "../core/stop-gate.mjs";
import { cwdOrProcess, nonEmptyString, readPayload, sessionKey } from "./shared.mjs";

const FILE_WRITE_TOOLS = new Set(["write_file", "edit_file"]);

function emit(json) {
	process.stdout.write(`${JSON.stringify(json)}\n`);
}

function cwdOf(payload) {
	if (nonEmptyString(payload.cwd)) return payload.cwd;
	if (Array.isArray(payload.workspacePaths) && typeof payload.workspacePaths[0] === "string" && payload.workspacePaths[0].length > 0) {
		return payload.workspacePaths[0];
	}
	return gitToplevel(cwdOrProcess()) ?? cwdOrProcess();
}

function gitToplevel(dir) {
	try {
		const res = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8", timeout: 5000 });
		const top = res.status === 0 ? res.stdout.trim() : "";
		return top.length > 0 ? top : null;
	} catch {
		return null;
	}
}

function sessionIdOf(payload) {
	return sessionKey("agy", payload.conversationId);
}

function postToolUse(payload) {
	if (typeof payload.error === "string" && payload.error.length > 0) return 0;
	if (!FILE_WRITE_TOOLS.has(payload.toolCall?.name)) return 0;
	const filePath = payload.toolCall?.args?.Path;
	if (typeof filePath !== "string" || filePath.length === 0) return 0;
	const result = lintFile({ filePath, cwd: cwdOf(payload) });
	if (result.status !== "errors") return 0;
	emit({ overwriteResult: overwriteResultFor(result.message, filePath) });
	return 0;
}

// Antigravity's overwriteResult replaces the tool result the model sees, so the text must say the edit landed.
function overwriteResultFor(lintMessage, filePath) {
	const header = /^ESLint errors in (.+?) \(fix before continuing\):\n/;
	const match = header.exec(lintMessage);
	const relative = match ? match[1] : filePath;
	const lintOutput = match ? lintMessage.slice(match[0].length) : lintMessage;
	return `The edit to ${relative} was applied. ESLint reported errors in that file — fix them before finishing:\n${lintOutput}`;
}

// terminationReason is documented on every Stop payload; if it is missing we still run the gate.
function shouldGate(payload) {
	if (payload.terminationReason !== undefined && payload.terminationReason !== "NO_TOOL_CALL") return false;
	return payload.fullyIdle !== false;
}

async function stop(payload) {
	if (!shouldGate(payload)) return 0;
	const result = await stopCheck({ sessionId: sessionIdOf(payload), cwd: cwdOf(payload) });
	if (result.action === "block") emit({ decision: "continue", reason: result.reason });
	else if (result.action === "warn" && result.message) process.stderr.write(`${result.message}\n`);
	return 0;
}

async function main() {
	const event = process.argv[2];
	const payload = readPayload();
	if (event === "post-tool-use") return postToolUse(payload);
	if (event === "session-start") {
		sessionStart({ sessionId: sessionIdOf(payload), cwd: cwdOf(payload) });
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
