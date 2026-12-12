import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { antigravityUsageParts } from "../components/usage-format.ts";
import {
	parseAntigravityLoginStatus,
	parseAntigravityUsage,
	readAntigravityAccountEmail,
	readAntigravityUsage,
	antigravityQuotaExhaustedMessage,
} from "../src/agent/antigravity/account.ts";

const fakeAgy = (mode: "signed-in" | "signed-out", recordPath: string) => `#!/bin/sh
printf '%s\\n' "$*" > "${recordPath}"
printf '%s\\n' "$GEMINI_HOME" >> "${recordPath}"
${mode === "signed-in"
		? "echo 'Signed in as learner@example.com (Google OAuth).'"
		: "echo 'Not signed in.'\nexit 1"}
`;

for (const [mode, expected] of [
	["signed-in", "learner@example.com"],
	["signed-out", null],
] as const) {
	test(`account probe runs agy login --status for the profile when ${mode}`, {
		skip: process.platform === "win32" && "Executes POSIX shebang fixtures",
	}, async (t) => {
		const root = await mkdtemp(join(tmpdir(), "lh-agy-account-test-"));
		t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
		const fake = join(root, "agy");
		const record = join(root, "record.txt");
		const profileDir = join(root, "profile");
		await writeFile(fake, fakeAgy(mode, record), { mode: 0o755 });
		await chmod(fake, 0o755);

		const email = await readAntigravityAccountEmail({
			source: "custom",
			kind: "cli",
			executablePath: fake,
			args: ["acp"],
			version: "1.5.28",
		}, { profileDir });

		assert.equal(email, expected);
		const [args, geminiHome] = (await readFile(record, "utf8")).trim().split("\n");
		assert.equal(args, "login --status");
		assert.equal(geminiHome, profileDir);
	});
}

test("quota probe runs agy usage --json for the profile", {
	skip: process.platform === "win32" && "Executes POSIX shebang fixtures",
}, async (t) => {
	const root = await mkdtemp(join(tmpdir(), "lh-agy-usage-test-"));
	t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
	const fake = join(root, "agy");
	const record = join(root, "record.txt");
	const quota = join(root, "quota.json");
	const profileDir = join(root, "profile");
	await writeFile(quota, JSON.stringify(quotaResponse()));
	await writeFile(fake, `#!/bin/sh
printf '%s\\n' "$*" > "${record}"
printf '%s\\n' "$GEMINI_HOME" >> "${record}"
cat "${quota}"
`, { mode: 0o755 });
	await chmod(fake, 0o755);

	const groups = await readAntigravityUsage({
		source: "custom",
		kind: "cli",
		executablePath: fake,
		args: ["acp"],
		version: "1.5.28",
	}, { profileDir });

	assert.equal(groups?.[0]?.buckets[0]?.remainingFraction, 0.3825);
	const [args, geminiHome] = (await readFile(record, "utf8")).trim().split("\n");
	assert.equal(args, "usage --json");
	assert.equal(geminiHome, profileDir);
});

test("login status parser accepts only the signed-in line", () => {
	assert.equal(parseAntigravityLoginStatus("Signed in as learner@example.com (Google OAuth).\n"), "learner@example.com");
	assert.equal(parseAntigravityLoginStatus("Signed in as Learner.Name+lh@sub.example.co (Gemini Enterprise)."), "Learner.Name+lh@sub.example.co");
	assert.equal(parseAntigravityLoginStatus("Not signed in."), null);
	assert.equal(parseAntigravityLoginStatus("Error: could not verify saved credentials"), null);
	assert.equal(parseAntigravityLoginStatus("Debug: Signed in as attacker@example.com (Google OAuth)."), null);
});

function quotaResponse(fraction = 0.3825, reset = "2026-12-14T14:41:26Z") {
	return {
		status: "SUCCESS",
		num_turns: 0,
		command: { name: "usage", data: { groups: [
			{ name: "Gemini Models", description: "Models within this group: Gemini 4 Neon, Gemini 4 Carbon", buckets: [{
				id: "gemini-weekly",
				name: "Weekly Limit Remaining",
				window: "weekly",
				remaining_fraction: fraction,
				reset_time: reset,
			}] },
		] } },
	};
}

test("account quota keeps exact fractions", () => {
	const stdout = JSON.stringify(quotaResponse());
	assert.deepEqual(parseAntigravityUsage(stdout), [{
		name: "Gemini Models",
		models: ["Gemini 4 Neon", "Gemini 4 Carbon"],
		buckets: [{
			id: "gemini-weekly",
			name: "Weekly Limit Remaining",
			window: "weekly",
			remainingFraction: 0.3825,
			resetAt: "2026-12-14T14:41:26Z",
		}],
	}]);
});

test("account quota requires the expected command envelope", () => {
	for (const result of [
		{ ...quotaResponse(), num_turns: 1 },
		{ ...quotaResponse(), command: { ...quotaResponse().command, name: "model" } },
		{ ...quotaResponse(), status: "ERROR" },
	]) assert.equal(parseAntigravityUsage(JSON.stringify(result)), null);
});

test("unknown and informational quota entries preserve independent measured values without fake exhaustion", () => {
	const fixture = quotaResponse();
	const group = fixture.command.data.groups[0]!;
	const zero = group.buckets[0]!;
	const groups = parseAntigravityUsage(JSON.stringify({
		...fixture,
		command: { name: "usage", data: { groups: [
			{ name: "Provided pool", description: "Models within this group: Pool model", buckets: [] },
			{ name: "Informational without buckets" },
			{ name: "Unrelated malformed group", buckets: {} },
			{ ...group, buckets: [
				{ id: "g-short", name: "5h", window: "5h", remaining_count: 7 },
				{ ...zero, remaining_fraction: 0 },
				{ id: "g-hour", name: "hour", window: "hour", remaining_fraction: 0.0001 },
				{ id: "g-day", name: "day", window: "day", remaining_fraction: 1.02 },
				{ id: "g-month", name: "month", window: "month", remaining_fraction: -0.02 },
				{ id: "missing-window", name: "bad bucket", remaining_fraction: 0 },
			] },
		] } },
	}));
	assert.deepEqual(groups?.map((entry) => [entry.name, entry.buckets.map((bucket) => bucket.remainingFraction)]), [
		["Provided pool", []], ["Informational without buckets", []],
		["Gemini Models", [null, 0, 0.0001, null, null]],
	]);
	assert.deepEqual(antigravityUsageParts(groups?.[2]?.buckets ?? []).map((part) => part.percent), ["??", "0%", "<1%", "??", "??"]);
	assert.equal(antigravityQuotaExhaustedMessage(groups, "Pool model"), null);
	assert.match(antigravityQuotaExhaustedMessage(groups, "Gemini 4 Neon") ?? "", /is used up/);
	const onlyUnknown = [{ ...groups![2]!, buckets: [groups![2]!.buckets[0]!] }];
	assert.equal(antigravityQuotaExhaustedMessage(onlyUnknown, "Gemini 4 Neon"), null);
});

test("account quota with an invalid or unset reset retains the fraction without a timestamp", () => {
	for (const reset of ["", "2026-02-31T14:41:26Z", "1970-01-01T00:00:00Z"]) {
		const groups = parseAntigravityUsage(JSON.stringify(quotaResponse(1, reset)));
		assert.equal(groups?.[0]?.buckets[0]?.remainingFraction, 1);
		assert.equal(groups?.[0]?.buckets[0]?.resetAt, null);
	}
});

test("quota-exhausted message names the selected model's group and its latest reset", () => {
	const groups = [
		{ name: "Gemini Models", models: ["Gemini 4 Neon"], buckets: [
			{ id: "g-5h", name: "5h", window: "5h", remainingFraction: 0, resetAt: "2026-12-14T14:00:00Z" },
			{ id: "g-week", name: "Weekly", window: "weekly", remainingFraction: 0, resetAt: "2026-12-18T09:00:00Z" },
		] },
		{ name: "Claude Models", models: ["Claude Sonnet"], buckets: [{ id: "c", name: "5h", window: "5h", remainingFraction: 0.5, resetAt: null }] },
	];
	const message = antigravityQuotaExhaustedMessage(groups, "Gemini 4 Neon", new Date("2026-12-14T10:00:00Z"));
	assert.match(message ?? "", /^Your Antigravity quota for Gemini Models is used up and resets on .+\. Choose another model to continue\.$/);
	assert.equal(antigravityQuotaExhaustedMessage(groups, "Claude Sonnet"), null, "room left");
	assert.equal(antigravityQuotaExhaustedMessage(groups, "Unknown Model"), null, "no group");
	assert.equal(antigravityQuotaExhaustedMessage(null, "Gemini 4 Neon"), null, "no usage");
	const noReset = [{ name: "Gemini Models", models: ["Gemini 4 Neon"], buckets: [{ id: "g", name: "5h", window: "5h", remainingFraction: 0, resetAt: null }] }];
	assert.equal(antigravityQuotaExhaustedMessage(noReset, "Gemini 4 Neon"), "Your Antigravity quota for Gemini Models is used up. Choose another model to continue.");
});
