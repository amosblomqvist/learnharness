#!/usr/bin/env node
/**
 * Codex hook adapter: `node codex.mjs session-start|post-tool-use|stop`.
 * Maps Codex's stdin JSON (snake_case) to the normalized core inputs and core results back to Codex's protocol.
 * Never crashes the session: malformed input or any internal failure exits 0 with no output.
 * Known limitations: Codex runs project hooks only in a trusted project (`codex exec --trust`), per-file
 * lint covers only `apply_patch` (shell edits reach only the Stop gate), and .codex/hooks.json runs this
 * through POSIX `sh -c`, which native Windows lacks.
 */
import { pathToFileURL } from "node:url";
import { lintFile } from "../core/lint-file.mjs";
import { sessionStart, stopCheck } from "../core/stop-gate.mjs";
import { cwdOrProcess, readPayload, sessionKey } from "./shared.mjs";

const PATCH_HEADER = /^\*\*\* (Add File|Update File|Move to|Delete File): (.+?)\s*$/;
const DIRECT_WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit"]);

function cwdOf(payload) {
	return cwdOrProcess(payload.cwd);
}

function sessionIdOf(payload) {
	return sessionKey("codex", payload.session_id);
}

/** Added, updated or moved-to paths of an apply_patch body, in order, deduplicated. Deleted files are skipped. */
export function extractPatchPaths(patch) {
	if (typeof patch !== "string") return [];
	const paths = [];
	for (const line of patch.split(/\r?\n/)) {
		const match = PATCH_HEADER.exec(line);
		if (match && match[1] !== "Delete File" && !paths.includes(match[2])) paths.push(match[2]);
	}
	return paths;
}

function patchText(toolInput) {
	if (typeof toolInput === "string") return toolInput;
	if (!toolInput || typeof toolInput !== "object") return "";
	for (const key of ["command", "input", "patch", "cmd"]) {
		const value = toolInput[key];
		if (typeof value === "string" && value.includes("*** Begin Patch")) return value;
		if (Array.isArray(value)) {
			const joined = value.filter((part) => typeof part === "string").join("\n");
			if (joined.includes("*** Begin Patch")) return joined;
		}
	}
	return "";
}

/** File paths edited by a PostToolUse payload; shell and other tools yield none. */
export function editedPaths(payload) {
	const tool = payload.tool_name;
	const input = payload.tool_input;
	if (tool === "apply_patch") return extractPatchPaths(patchText(input));
	if (DIRECT_WRITE_TOOLS.has(tool) && input && typeof input === "object") {
		const file = input.file_path ?? input.path;
		return typeof file === "string" ? [file] : [];
	}
	return [];
}

/** @returns {object | undefined} Codex stdout JSON, or undefined for no output. */
export function handlePostToolUse(payload, lint = lintFile) {
	const cwd = cwdOf(payload);
	const messages = [];
	for (const filePath of editedPaths(payload)) {
		const result = lint({ filePath, cwd });
		if (result.status === "errors") messages.push(result.message.trimEnd());
	}
	if (messages.length === 0) return undefined;
	return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: messages.join("\n\n") } };
}

export async function handleStop(payload, check = stopCheck) {
	const result = await check({ sessionId: sessionIdOf(payload), cwd: cwdOf(payload) });
	if (result.action === "block") return { decision: "block", reason: result.reason };
	if (result.action === "warn") return { systemMessage: result.message };
	return undefined;
}

async function main() {
	const event = process.argv[2];
	if (event !== "session-start" && event !== "post-tool-use" && event !== "stop") return;
	const payload = readPayload();
	let output;
	if (event === "session-start") sessionStart({ sessionId: sessionIdOf(payload), cwd: cwdOf(payload) });
	else if (event === "post-tool-use") output = handlePostToolUse(payload);
	else output = await handleStop(payload);
	if (output) process.stdout.write(`${JSON.stringify(output)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	try {
		await main();
	} catch {
		// Never crash the Codex session.
	}
	process.exitCode = 0;
}
