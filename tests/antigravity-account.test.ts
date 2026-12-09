import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { parseAntigravityUsage, readAntigravityAccountEmail } from "../src/agent/antigravity/account.ts";

const fakeAcp = `
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const [mode, recordPath, ...args] = process.argv.slice(2);
const logPath = args[args.indexOf("--log-file") + 1];
const profileDir = args[args.indexOf("--gemini-dir") + 1];
const methods = [];
const record = () => writeFileSync(recordPath, JSON.stringify({ args, logPath, profileDir, methods }));
const logLine = "I1209 13:02:36.662108      27 server_oauth.go:258] OAuth: authenticated successfully as learner@example.com\\r\\n";
createInterface({ input: process.stdin }).on("line", (line) => {
	const { id, method } = JSON.parse(line);
	methods.push(method);
	record();
	if (method === "initialize") {
		console.log(JSON.stringify({ jsonrpc: "2.0", id, result: { protocolVersion: 1 } }));
		return;
	}
	if (method !== "session/list") throw new Error("Unexpected ACP method: " + method);
	if (mode === "timeout") return;
	const content = mode === "success" ? logLine
		: mode === "oversize" ? logLine + "x".repeat(128 * 1024)
		: "Unrelated diagnostic for attacker@example.com\\n";
	writeFileSync(logPath, content);
	console.log(JSON.stringify({ jsonrpc: "2.0", id, result: { sessions: [] } }));
});
`;

for (const [mode, expected] of [
	["success", "learner@example.com"],
	["missing", null],
	["oversize", null],
	["timeout", null],
] as const) {
	test(`account probe handles ${mode} and removes its temporary log directory`, async (t) => {
		const root = await mkdtemp(join(tmpdir(), "lh-agy-account-test-"));
		t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
		const fake = join(root, "agy.mjs");
		const record = join(root, "record.json");
		const profileDir = join(root, "profile");
		await writeFile(fake, fakeAcp);

		const email = await readAntigravityAccountEmail({
			source: "custom",
			kind: "cli",
			executablePath: process.execPath,
			args: [fake, mode, record],
			version: "1.5.27",
		}, { profileDir });

		assert.equal(email, expected);
		const observed = JSON.parse(await readFile(record, "utf8"));
		assert.deepEqual(observed.methods, ["initialize", "session/list"]);
		assert.equal(observed.profileDir, profileDir);
		assert.equal(observed.args.includes("--process-per-session"), false);
		assert.ok(observed.args.includes("--process-per-session=false"));
		assert.equal(existsSync(dirname(observed.logPath)), false);
	});
}

function quotaResponse(fraction = 0.3825, reset = "2026-12-14T14:41:26Z") {
	return {
		status: "SUCCESS",
		num_turns: 0,
		command: { name: "usage", data: { groups: [
			{ name: "Gemini Models", buckets: [{
				id: "gemini-weekly",
				name: "Weekly Limit Remaining",
				window: "weekly",
				remaining_fraction: fraction,
				reset_time: reset,
			}] },
		] } },
	};
}

const usageEmail = "learner@example.com";

test("account quota keeps exact fractions and only includes data for the confirmed account", () => {
	const stdout = JSON.stringify(quotaResponse());
	assert.deepEqual(parseAntigravityUsage(stdout, usageEmail, "Learner@Example.com"), [{
		name: "Gemini Models",
		buckets: [{
			id: "gemini-weekly",
			name: "Weekly Limit Remaining",
			window: "weekly",
			remainingFraction: 0.3825,
			resetAt: "2026-12-14T14:41:26Z",
		}],
	}]);
	assert.equal(parseAntigravityUsage(stdout, usageEmail, "other@example.com"), null);
	assert.equal(parseAntigravityUsage(stdout, usageEmail, null), null);
});

test("account quota rejects unexpected command, turn count, and out-of-range fractions", () => {
	for (const result of [
		{ ...quotaResponse(), num_turns: 1 },
		{ ...quotaResponse(), command: { ...quotaResponse().command, name: "model" } },
		quotaResponse(-0.02),
		quotaResponse(1.02),
	]) {
		assert.equal(parseAntigravityUsage(JSON.stringify(result), usageEmail, usageEmail), null);
	}
});

test("account quota with an invalid or unset reset retains the fraction without a timestamp", () => {
	for (const reset of ["", "2026-02-31T14:41:26Z", "1970-01-01T00:00:00Z"]) {
		const groups = parseAntigravityUsage(JSON.stringify(quotaResponse(1, reset)), usageEmail, usageEmail);
		assert.equal(groups?.[0]?.buckets[0]?.remainingFraction, 1);
		assert.equal(groups?.[0]?.buckets[0]?.resetAt, null);
	}
});
