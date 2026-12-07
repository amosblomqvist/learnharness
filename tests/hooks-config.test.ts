/**
 * Config contract for the agent hooks (.claude/settings.json, .codex/hooks.json, .agents/hooks.json).
 * Static checks parse the three configs and compare their matchers with the edit tools in AGENTS.md.
 * Run checks execute every configured command against a temp git repo that holds a copy of scripts/hooks/
 * (and scripts/lib/kill-timing.mjs, which stop-gate imports).
 * They never touch the real checkout: a real Stop there would run `npm run verify`.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { statePath } from "../scripts/hooks/core/stop-gate.mjs";

type Agent = "claude" | "codex" | "antigravity";
type Hook = { agent: Agent; event: string; matcher?: string; command: string; timeout?: number };
type RawHook = { command: string; timeout?: number; matcher?: string };
type RawGroup = { matcher?: string; hooks: RawHook[] };

const ROOT = path.resolve(import.meta.dirname, "..");
const AGENTS: Agent[] = ["claude", "codex", "antigravity"];
const CONFIGS: Record<Agent, string> = {
	claude: ".claude/settings.json",
	codex: ".codex/hooks.json",
	antigravity: ".agents/hooks.json",
};
const AGENTS_TABLE_NAMES: Record<string, Agent> = { "Claude Code": "claude", Codex: "codex", Antigravity: "antigravity" };
const EXPECTED_EVENTS = ["PostToolUse", "SessionStart", "Stop"];
const ORDERED_EVENTS = ["SessionStart", "PostToolUse", "Stop"];
const ABSOLUTE_PATH_MARKERS = ["/home/", "/Users/", "C:\\"];
const ADAPTER_REF = /scripts\/hooks\/adapters\/([\w-]+\.mjs)/g;
const IS_WINDOWS = process.platform === "win32";
const README_PATCH = "*** Begin Patch\n*** Update File: README.md\n@@\n-# Fixture\n+# Fixture!\n*** End Patch";

function readConfig(agent: Agent): Record<string, unknown> {
	return JSON.parse(fs.readFileSync(path.join(ROOT, CONFIGS[agent]), "utf8")) as Record<string, unknown>;
}

function loadHooks(agent: Agent): Hook[] {
	const config = readConfig(agent);
	if (agent === "antigravity") {
		// Antigravity entries come in two shapes: a group {matcher, hooks: [...]} or a bare hook {command, ...}.
		// The Stop event is a bare object, the others are arrays.
		const namespace = config.learnharness as Record<string, unknown>;
		return Object.entries(namespace)
			.filter(([key]) => key !== "enabled")
			.flatMap(([event, value]) => {
				const entries = (Array.isArray(value) ? value : [value]) as (RawGroup & RawHook)[];
				return entries.flatMap((entry) => {
					const hooks = Array.isArray(entry.hooks) ? entry.hooks : [entry];
					return hooks.map((hook) => ({ agent, event, matcher: entry.matcher, command: hook.command, timeout: hook.timeout }));
				});
			});
	}
	const byEvent = config.hooks as Record<string, RawGroup[]>;
	return Object.entries(byEvent).flatMap(([event, groups]) =>
		groups.flatMap((group) => group.hooks.map((hook) => ({ agent, event, matcher: group.matcher, command: hook.command, timeout: hook.timeout }))),
	);
}

/**
 * Edit tools per agent, read from the "Per-file lint" column of the AGENTS.md automatic-checks table.
 * Only the sentence before the first ". " counts: later backticked words are outcomes, not tools.
 */
function editToolsFromAgentsMd(): Record<Agent, string[]> {
	const rows = fs
		.readFileSync(path.join(ROOT, "AGENTS.md"), "utf8")
		.split("\n")
		.filter((line) => /^\| (Claude Code|Codex|Antigravity) \|/.test(line));
	const tools: Partial<Record<Agent, string[]>> = {};
	for (const row of rows) {
		const cells = row.split("|").map((cell) => cell.trim());
		const agent = AGENTS_TABLE_NAMES[cells[1] ?? ""];
		const toolSentence = (cells[3] ?? "").split(". ")[0] ?? "";
		if (agent) tools[agent] = [...toolSentence.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? "");
	}
	assert.equal(Object.keys(tools).length, AGENTS.length, "AGENTS.md automatic-checks table must list all three agents");
	return tools as Record<Agent, string[]>;
}

function matcherMatches(matcher: string, tool: string): boolean {
	return new RegExp(`^(?:${matcher})$`).test(tool);
}

const statePathTyped = statePath as (sessionId: string) => string;
const tmpRoots: string[] = [];
const sessionIds: string[] = [];

after(() => {
	for (const dir of tmpRoots) fs.rmSync(dir, { recursive: true, force: true });
	for (const sid of sessionIds) {
		for (const prefix of ["claude:", "codex:", "agy:"]) {
			fs.rmSync(statePathTyped(`${prefix}${sid}`), { force: true });
		}
	}
});

for (const agent of AGENTS) {
	test(`${agent}: config parses and declares ${EXPECTED_EVENTS.join(", ")}`, () => {
		const events = [...new Set(loadHooks(agent).map((hook) => hook.event))].sort();
		assert.deepEqual(events, EXPECTED_EVENTS);
	});
}

test("antigravity: learnharness namespace is enabled", () => {
	const namespace = readConfig("antigravity").learnharness as Record<string, unknown>;
	assert.equal(namespace.enabled, true);
});

for (const agent of AGENTS) {
	test(`${agent}: PostToolUse matcher covers the edit tools listed in AGENTS.md`, () => {
		const tools = editToolsFromAgentsMd()[agent];
		assert.ok(tools.length > 0, `no edit tools listed for ${agent}`);
		const matchers = loadHooks(agent)
			.filter((hook) => hook.event === "PostToolUse")
			.map((hook) => hook.matcher ?? "");
		for (const tool of tools) {
			assert.ok(
				matchers.some((matcher) => matcherMatches(matcher, tool)),
				`${agent} PostToolUse matchers ${JSON.stringify(matchers)} do not cover ${tool}`,
			);
		}
	});

	test(`${agent}: Stop hook timeout is 300 seconds`, () => {
		const stop = loadHooks(agent).find((hook) => hook.event === "Stop");
		assert.equal(stop?.timeout, 300);
	});

	test(`${agent}: no command contains an absolute machine path`, () => {
		for (const hook of loadHooks(agent)) {
			for (const marker of ABSOLUTE_PATH_MARKERS) {
				assert.ok(!hook.command.includes(marker), `${agent} ${hook.event} command contains ${marker}: ${hook.command}`);
			}
		}
	});

	test(`${agent}: every adapter a command references exists`, () => {
		for (const hook of loadHooks(agent)) {
			const refs = [...hook.command.matchAll(ADAPTER_REF)].map((match) => match[1] ?? "");
			assert.ok(refs.length > 0, `${agent} ${hook.event} command references no adapter: ${hook.command}`);
			for (const ref of refs) {
				assert.ok(fs.existsSync(path.join(ROOT, "scripts", "hooks", "adapters", ref)), `${agent} references missing adapter ${ref}`);
			}
		}
	});
}

function git(cwd: string, ...args: string[]): void {
	execFileSync("git", args, { cwd, stdio: "pipe" });
}

type Fixture = { repo: string; binDir: string; marker: string };

/** Temp repo with a copy of scripts/hooks/ committed, plus a fake `npm` that fails and leaves a marker if ever run. */
function makeFixture(): Fixture {
	const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-hooks-config-")));
	const binDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-hooks-config-bin-")));
	tmpRoots.push(repo, binDir);
	const marker = path.join(binDir, "verify-ran");
	fs.writeFileSync(path.join(binDir, "npm"), `#!/bin/sh\ntouch "${marker}"\nexit 1\n`, { mode: 0o755 });
	git(repo, "init", "-q", "-b", "main");
	git(repo, "config", "user.email", "t@example.com");
	git(repo, "config", "user.name", "t");
	git(repo, "config", "commit.gpgsign", "false");
	fs.cpSync(path.join(ROOT, "scripts", "hooks"), path.join(repo, "scripts", "hooks"), { recursive: true });
	fs.cpSync(path.join(ROOT, "scripts", "lib", "kill-timing.mjs"), path.join(repo, "scripts", "lib", "kill-timing.mjs"));
	fs.writeFileSync(path.join(repo, "README.md"), "# Fixture\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-q", "-m", "fixture");
	fs.appendFileSync(path.join(repo, ".git", "info", "exclude"), "node_modules/\n");
	fs.mkdirSync(path.join(repo, "node_modules", ".bin"), { recursive: true });
	return { repo, binDir, marker };
}

function payloadFor(agent: Agent, event: string, cwd: string, sid: string): Record<string, unknown> {
	if (agent === "antigravity") {
		const base = { conversationId: sid, workspacePaths: [cwd], cwd, hookEventName: event };
		if (event === "PostToolUse") {
			return { ...base, toolCall: { name: "edit_file", args: { Path: "README.md", Target: "# Fixture", Replacement: "# Fixture!" } } };
		}
		if (event === "Stop") return { ...base, terminationReason: "NO_TOOL_CALL", fullyIdle: true };
		return base;
	}
	const base = { session_id: sid, cwd, hook_event_name: event };
	if (event === "PostToolUse") {
		if (agent === "claude") {
			return { ...base, tool_name: "Edit", tool_input: { file_path: "README.md", old_string: "# Fixture", new_string: "# Fixture!" } };
		}
		return { ...base, tool_name: "apply_patch", tool_input: { command: README_PATCH } };
	}
	if (event === "Stop") return { ...base, stop_hook_active: false };
	return base;
}

function runHook(hook: Hook, fixture: Fixture, stdin: Record<string, unknown>) {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		PATH: [fixture.binDir, path.dirname(process.execPath), process.env.PATH ?? ""].join(path.delimiter),
	};
	if (hook.agent === "claude") env.CLAUDE_PROJECT_DIR = fixture.repo;
	return spawnSync("sh", ["-c", hook.command], {
		cwd: fixture.repo,
		env,
		input: JSON.stringify(stdin),
		encoding: "utf8",
		timeout: 120_000,
	});
}

function assertHookOutput(hook: Hook, stdout: string): void {
	if (hook.event === "Stop") {
		if (stdout === "") return;
		const parsed = JSON.parse(stdout) as Record<string, unknown>;
		assert.equal(parsed.decision, undefined, `${hook.agent} Stop allowed the stop but printed a block decision`);
		return;
	}
	assert.equal(stdout, "", `${hook.agent} ${hook.event} must print nothing for a non-lintable file`);
}

for (const agent of AGENTS) {
	test(`${agent}: each configured command runs for real in a temp repo and allows`, () => {
		// Hook commands run through POSIX sh, which Windows lacks.
		if (IS_WINDOWS) return;
		const fixture = makeFixture();
		const sid = `lh-config-${agent}-${process.pid}-${Date.now()}`;
		sessionIds.push(sid);
		for (const event of ORDERED_EVENTS) {
			const hooks = loadHooks(agent).filter((hook) => hook.event === event);
			assert.ok(hooks.length > 0, `${agent} has no ${event} hook`);
			for (const hook of hooks) {
				const res = runHook(hook, fixture, payloadFor(agent, event, fixture.repo, sid));
				assert.equal(res.status, 0, `${agent} ${event} exited ${res.status}\n${res.stderr}`);
				assertHookOutput(hook, res.stdout);
			}
		}
		assert.equal(fs.existsSync(fixture.marker), false, `${agent}: a Stop in the temp repo ran npm run verify`);
	});
}
