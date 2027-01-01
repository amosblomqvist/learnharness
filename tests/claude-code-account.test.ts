import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { inspectClaudeAccount, parseClaudeAccount, readClaudeAuthStatus } from "../src/agent/claude-code/account.ts";
import { claudeCodeInstallationStatus } from "../src/server/claude-code.ts";
import type { ClaudeCodeAccount, ClaudeCodeStatus } from "../src/core/contracts/claude-code.ts";

const login = { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", email: "learner@example.invalid", orgName: "Private Org" };

// Shapes recorded from the real CLI with synthetic credentials.
const cases: [string, unknown, ClaudeCodeAccount][] = [
	["plan login", { ...login, subscriptionType: "pro" }, { source: "plan", plan: "pro" }],
	["API key", { loggedIn: true, authMethod: "api_key", apiKeySource: "ANTHROPIC_API_KEY" }, { source: "api-key" }],
	["2.1.259 login with a key set, still reported as claude.ai", { ...login, apiKeySource: "ANTHROPIC_API_KEY", subscriptionType: null }, { source: "api-key" }],
	["2.1.259 Console login", { ...login, apiKeySource: "/login managed key", subscriptionType: null }, { source: "api-key" }],
	["plan login beside a saved Console key", { ...login, apiKeySource: "/login managed key", subscriptionType: "pro" }, { source: "unknown" }],
	["key helper", { loggedIn: true, authMethod: "api_key_helper", apiKeySource: "apiKeyHelper" }, { source: "api-key-helper" }],
	["cloud provider with a key also set", { loggedIn: true, authMethod: "third_party", apiProvider: "bedrock", apiKeySource: "ANTHROPIC_API_KEY" }, { source: "cloud" }],
	["environment token", { loggedIn: true, authMethod: "oauth_token" }, { source: "token" }],
	["environment token with a key also set", { loggedIn: true, authMethod: "oauth_token", apiKeySource: "ANTHROPIC_API_KEY" }, { source: "token" }],
	["signed out", { loggedIn: false, authMethod: "none" }, { source: "signed-out" }],
	["login without a plan", { ...login, subscriptionType: null }, { source: "unknown" }],
	["login with a new plan name", { ...login, subscriptionType: "future" }, { source: "unknown" }],
	["new method", { loggedIn: true, authMethod: "future" }, { source: "unknown" }],
	["not an object", [], { source: "unknown" }],
];
for (const [name, output, expected] of cases) test(`account source: ${name}`, () => {
	assert.deepEqual(parseClaudeAccount(JSON.stringify(output)), expected, "only the category and plan survive");
});

test("unreadable output and failed checks are unknown", async () => {
	assert.deepEqual(parseClaudeAccount("Logged in as learner@example.invalid"), { source: "unknown" });
	assert.deepEqual(await inspectClaudeAccount("/claude", async () => { throw new Error("timed out"); }), { source: "unknown" });
});

const installed: ClaudeCodeStatus = { state: "meets-minimum", version: "2.1.310", minimumVersion: "2.1.259" };
test("the status checks the account of the executable lessons would run", async () => {
	const result = await claudeCodeInstallationStatus(async () => ({ binary: "/bin/claude", status: installed }), async (binary) => {
		assert.equal(binary, "/bin/claude");
		return { source: "plan", plan: "max" };
	});
	assert.deepEqual(result, { ...installed, account: { source: "plan", plan: "max" } });
});

test("an unusable installation is never asked for its account", async () => {
	const status: ClaudeCodeStatus = { ...installed, state: "update-required", version: "2.1.74" };
	assert.deepEqual(await claudeCodeInstallationStatus(async () => ({ binary: "/bin/claude", status }), async () => assert.fail("must not check")), status);
});

function fixture(t: TestContext, body: string): string {
	const dir = mkdtempSync(join(tmpdir(), "lh-claude-account-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const binary = join(dir, "claude");
	writeFileSync(binary, `#!${process.execPath}\n${body}`, { mode: 0o755 });
	return binary;
}
const unsupportedShebang = process.platform === "win32" || /\s/.test(process.execPath);

test("the signed-out JSON is read even though the CLI exits 1", { skip: unsupportedShebang }, async (t) => {
	const binary = fixture(t, `
if (JSON.stringify(process.argv.slice(2)) !== '["auth","status","--json"]') process.exit(2);
process.stdout.write('{"loggedIn":false,"authMethod":"none"}');
process.exitCode = 1;`);
	assert.deepEqual(await inspectClaudeAccount(binary), { source: "signed-out" });
});

test("a crash without output rejects", { skip: unsupportedShebang }, async (t) => {
	await assert.rejects(readClaudeAuthStatus(fixture(t, "process.exit(1);")));
});
