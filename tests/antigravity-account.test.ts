import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	parseAntigravityLoginStatus,
	parseAntigravityUsage,
	readAntigravityAccountEmail,
	readAntigravityUsage,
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

test("account quota rejects unexpected command, turn count, and out-of-range fractions", () => {
	for (const result of [
		{ ...quotaResponse(), num_turns: 1 },
		{ ...quotaResponse(), command: { ...quotaResponse().command, name: "model" } },
		quotaResponse(-0.02),
		quotaResponse(1.02),
	]) {
		assert.equal(parseAntigravityUsage(JSON.stringify(result)), null);
	}
});

test("account quota with an invalid or unset reset retains the fraction without a timestamp", () => {
	for (const reset of ["", "2026-02-31T14:41:26Z", "1970-01-01T00:00:00Z"]) {
		const groups = parseAntigravityUsage(JSON.stringify(quotaResponse(1, reset)));
		assert.equal(groups?.[0]?.buckets[0]?.remainingFraction, 1);
		assert.equal(groups?.[0]?.buckets[0]?.resetAt, null);
	}
});
