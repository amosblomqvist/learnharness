import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { externalCliEnv } from "../../core/auth-env.ts";
import { claudeModelVersionLabel } from "../../core/contracts/claude-code.ts";

/** One model from the installed CLI's own list. */
export interface ClaudeModelInfo {
	/** What `--model` receives: an alias such as `opus`, or a full ID. */
	id: string;
	/** The full ID behind it. */
	resolvedModel: string;
	/** Short name with its version, such as "Opus 5.6". */
	label: string;
	/** Effort levels the CLI accepts, empty when the model has none.
	 * Absent when this CLI reports no levels for any model. */
	levels?: readonly ThinkingLevel[];
	/** The CLI lists it as an earlier version. */
	older: boolean;
}

const READ_TIMEOUT_MS = 5_000;
/** A leading letter or digit keeps a name from reading as a CLI flag. */
const MODEL_NAME = /^[a-z0-9][\w.:/@[\]-]*$/i;
const EFFORT_LEVELS: readonly ThinkingLevel[] = ["low", "medium", "high", "xhigh", "max"];

export function isClaudeModelName(id: string): boolean {
	return MODEL_NAME.test(id);
}

/** Older CLIs name a model only "Opus", so the version then comes from its ID. */
function labelFor(displayName: unknown, resolvedModel: string): string {
	const reported = typeof displayName === "string" ? displayName.trim() : "";
	const versioned = claudeModelVersionLabel(resolvedModel);
	if (!versioned) return reported || resolvedModel;
	return reported.includes(versioned.slice(versioned.indexOf(" ") + 1)) ? reported : versioned;
}

/** Read `models[]` from an `initialize` response. `default` is the user's CLI
 * setting rather than a model, and a row without a full ID is skipped. */
export function parseInitializeModels(body: unknown): ClaudeModelInfo[] {
	if (!body || typeof body !== "object" || !("models" in body) || !Array.isArray(body.models)) return [];
	const rows = body.models.filter((row: unknown): row is Record<string, unknown> => !!row && typeof row === "object");
	const reportsLevels = rows.some((row) => Array.isArray(row.supportedEffortLevels));
	return rows.flatMap((row) => {
		const { value, resolvedModel, displayName, supportedEffortLevels, overflow } = row;
		if (typeof value !== "string" || value === "default" || !isClaudeModelName(value)) return [];
		if (typeof resolvedModel !== "string" || !resolvedModel) return [];
		const reported: unknown[] = Array.isArray(supportedEffortLevels) ? supportedEffortLevels : [];
		return [{
			id: value,
			resolvedModel,
			label: labelFor(displayName, resolvedModel),
			...(reportsLevels ? { levels: EFFORT_LEVELS.filter((level) => reported.includes(level)) } : {}),
			older: overflow === true,
		}];
	});
}

type SpawnClaude = (binary: string, args: string[], options: object) => ChildProcessWithoutNullStreams;
const spawnClaude: SpawnClaude = (binary, args, options) => spawn(binary, args, { ...options, stdio: "pipe" });

/** Ask the CLI for its models with only an `initialize` request. No message is
 * sent, so no model runs. An error or timeout returns an empty list. */
export async function readClaudeModels(
	binary: string,
	{ spawnProcess = spawnClaude, timeoutMs = READ_TIMEOUT_MS }: { spawnProcess?: SpawnClaude; timeoutMs?: number } = {},
): Promise<ClaudeModelInfo[]> {
	let cwd: string | undefined;
	try {
		cwd = await mkdtemp(join(tmpdir(), "lh-claude-models-"));
		const child = spawnProcess(binary, [
			"-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
			"--tools", "", "--strict-mcp-config", "--setting-sources", "user",
			"--settings", JSON.stringify({ disableAllHooks: true, env: { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" } }),
			"--disable-slash-commands", "--no-session-persistence", "--permission-prompts", "none",
		], { cwd, env: externalCliEnv(), windowsHide: true });
		const requestId = randomUUID();
		return await new Promise<ClaudeModelInfo[]>((resolve) => {
			let models: ClaudeModelInfo[] = [];
			const stop = () => { child.kill("SIGKILL"); };
			const timer = setTimeout(stop, timeoutMs);
			const lines = createInterface({ input: child.stdout });
			// Wait for the exit, so Windows can remove the working directory.
			const finish = () => { clearTimeout(timer); lines.close(); resolve(models); };
			child.on("error", finish);
			child.on("exit", finish);
			child.stdin.on("error", stop);
			child.stderr.resume();
			lines.on("line", (line) => {
				let value: { type?: unknown; response?: Record<string, unknown> } | null;
				try { value = JSON.parse(line); } catch { return; }
				if (value?.type !== "control_response" || value.response?.request_id !== requestId) return;
				if (value.response.subtype === "success") models = parseInitializeModels(value.response.response);
				stop();
			});
			child.stdin.write(`${JSON.stringify({ type: "control_request", request_id: requestId, request: { subtype: "initialize" } })}\n`);
		});
	} catch {
		return [];
	} finally {
		if (cwd) await rm(cwd, { recursive: true, force: true }).catch(() => {});
	}
}

// Next.js route handlers can load separate copies of this module, so they
// share the last list the CLI reported through globalThis.
const MODELS_KEY = Symbol.for("lh.claude-code.models");
const modelsGlobal = globalThis as typeof globalThis & { [MODELS_KEY]?: readonly ClaudeModelInfo[] };

export function claudeModels(): readonly ClaudeModelInfo[] {
	return modelsGlobal[MODELS_KEY] ?? [];
}

export function setClaudeModels(models: readonly ClaudeModelInfo[]): void {
	modelsGlobal[MODELS_KEY] = models;
}
