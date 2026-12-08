#!/usr/bin/env node
/**
 * Hook doctor: `node scripts/hooks/doctor.mjs`. Prints a checklist for the current checkout and exits 1
 * when a required item fails. Read-only: no network, no writes. The adapter dry runs use a cwd outside any
 * git repo, so their session-start hooks write no state.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const AGENTS = [
	{
		name: "Claude Code",
		config: ".claude/settings.json",
		adapter: "claude.mjs",
		sessionStartPayload: (cwd) => ({ session_id: "doctor", cwd, hook_event_name: "SessionStart" }),
	},
	{
		name: "Codex",
		config: ".codex/hooks.json",
		adapter: "codex.mjs",
		sessionStartPayload: (cwd) => ({ session_id: "doctor", cwd }),
	},
	{
		name: "Antigravity",
		config: ".agents/hooks.json",
		adapter: "antigravity.mjs",
		sessionStartPayload: (cwd) => ({ conversationId: "doctor", workspacePaths: [cwd], cwd }),
	},
];
const ADAPTER_REF = /scripts\/hooks\/adapters\/([\w-]+\.mjs)/g;
const ENGINE_RANGE = /^\s*(>=|\^|~)?\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?\s*$/;

const results = [];

function record(label, status, detail, required = true) {
	results.push({ label, status, detail, required });
}

function run(command, args, options = {}) {
	return spawnSync(command, args, { encoding: "utf8", timeout: 10_000, ...options });
}

function gitOutput(cwd, args, env) {
	const res = run("git", args, { cwd, env });
	return res.status === 0 ? res.stdout.trim() : null;
}

/** Does `version` (like "v22.11.0") satisfy an engines range? null when the range form is not understood. */
function meetsEngine(version, range) {
	const match = ENGINE_RANGE.exec(range);
	if (!match) return null;
	const have = version.replace(/^v/, "").split(".").map(Number);
	const want = [Number(match[2]), Number(match[3] ?? 0), Number(match[4] ?? 0)];
	const compare = (a, b) => {
		for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
		return 0;
	};
	const op = match[1] ?? ">=";
	if (op === ">=") return compare(have, want) >= 0;
	if (op === "^") return have[0] === want[0] && compare(have, want) >= 0;
	return have[0] === want[0] && have[1] === want[1] && compare(have, want) >= 0;
}

function checkNode(root) {
	const version = process.version;
	let range;
	try {
		range = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).engines?.node;
	} catch {
		range = undefined;
	}
	if (range === undefined) {
		record("node", "ok", `${version} (package.json declares no engines.node)`);
		return;
	}
	const met = meetsEngine(version, range);
	if (met === null) record("node", "skip", `${version}; engines.node "${range}" is not a form this doctor understands, check by hand`);
	else if (met) record("node", "ok", `${version} meets engines.node "${range}"`);
	else record("node", "FAIL", `${version} does not meet engines.node "${range}"`);
}

function checkConfig(root, agent) {
	const label = `${agent.config} parses and its adapters exist`;
	let text;
	try {
		text = readFileSync(path.join(root, agent.config), "utf8");
		JSON.parse(text);
	} catch (error) {
		record(label, "FAIL", `cannot read or parse: ${error.message}`);
		return;
	}
	const refs = [...new Set([...text.matchAll(ADAPTER_REF)].map((match) => match[1]))];
	if (!refs.includes(agent.adapter)) {
		record(label, "FAIL", `no command references scripts/hooks/adapters/${agent.adapter}`);
		return;
	}
	const missing = refs.filter((ref) => !existsSync(path.join(root, "scripts", "hooks", "adapters", ref)));
	if (missing.length > 0) record(label, "FAIL", `missing adapter(s): ${missing.join(", ")}`);
	else record(label, "ok", `${refs.length} adapter reference(s) present`);
}

function checkSessionStarts(root, agent) {
	const label = `${agent.name} session-start dry run exits 0`;
	const tmp = os.tmpdir();
	const ceilingEnv = { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(tmp) };
	if (gitOutput(tmp, ["rev-parse", "--show-toplevel"], ceilingEnv) !== null) {
		record(label, "skip", "temp dir is inside a git repo, so the dry run would write state; skipped", false);
		return;
	}
	const adapter = path.join(root, "scripts", "hooks", "adapters", agent.adapter);
	const res = run(process.execPath, [adapter, "session-start"], {
		cwd: tmp,
		env: ceilingEnv,
		input: JSON.stringify(agent.sessionStartPayload(tmp)),
	});
	if (res.status === 0) {
		record(label, "ok", "exit 0");
		return;
	}
	const reason = res.error?.message ?? (res.stderr ?? "").split("\n").find((line) => /Error/.test(line)) ?? "no error output";
	record(label, "FAIL", `exit ${res.status}: ${reason.trim()}`);
}

function report() {
	const failed = results.filter((r) => r.status === "FAIL" && r.required);
	for (const r of results) console.log(`[${r.status.padEnd(4)}] ${r.label}: ${r.detail}`);
	console.log(
		failed.length === 0
			? "\nAll required checks passed."
			: `\n${failed.length} required check(s) failed. Fix the FAIL lines above and run this again.`,
	);
	return failed.length === 0 ? 0 : 1;
}

function main() {
	const cwd = process.cwd();
	const gitVersion = run("git", ["--version"]);
	if (gitVersion.status === 0) record("git", "ok", gitVersion.stdout.trim());
	else record("git", "FAIL", "not found on PATH");

	const top = gitVersion.status === 0 ? gitOutput(cwd, ["rev-parse", "--show-toplevel"]) : null;
	if (top === null) {
		record("git work tree", "FAIL", `${cwd} is not inside a git work tree; run this from a LearnHarness checkout`);
		return report();
	}
	console.log(`LearnHarness hook doctor: ${top}`);
	record("git work tree", "ok", top);

	checkNode(top);

	const sh = run("sh", ["-c", "exit 0"]);
	if (sh.status === 0) record("POSIX sh", "ok", "found");
	else
		record(
			"POSIX sh",
			"FAIL",
			process.platform === "win32"
				? "not found; the Codex and Antigravity hooks need POSIX sh, so use WSL or Git Bash"
				: "not found on PATH; the Codex and Antigravity hooks need it",
		);

	if (existsSync(path.join(top, "node_modules", ".bin"))) record("node_modules/.bin", "ok", "present");
	else record("node_modules/.bin", "FAIL", "missing; run npm ci");

	const eslint = path.join(top, "node_modules", "eslint", "bin", "eslint.js");
	if (existsSync(eslint)) record("eslint", "ok", "node_modules/eslint/bin/eslint.js present");
	else record("eslint", "FAIL", "node_modules/eslint/bin/eslint.js missing; run npm ci");

	for (const agent of AGENTS) checkConfig(top, agent);
	for (const agent of AGENTS) checkSessionStarts(top, agent);

	return report();
}

process.exitCode = main();
