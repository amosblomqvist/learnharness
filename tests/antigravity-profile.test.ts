import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { antigravityLaunch } from "../src/agent/antigravity/profile.ts";

const PROFILE = path.join("C:", "lh", "antigravity-profile");

test("agy acp runs on the LearnHarness-owned profile with default customizations off and the sandbox on", () => {
	const launch = antigravityLaunch({ profileDirectory: PROFILE, baseEnv: {}, nodeExecutable: "C:/node.exe" });
	assert.deepEqual(launch.args, [
		"acp",
		"--gemini-dir", PROFILE,
		"--app-data-dir", "antigravity-acp",
		"--include-default-customizations=false",
		"--sandbox",
	]);
});

test("the agy environment drops inherited Google credentials and pins file storage to the profile", () => {
	const launch = antigravityLaunch({
		profileDirectory: PROFILE,
		nodeExecutable: "C:/node.exe",
		baseEnv: { PATH: "C:/bin", gemini_api_key: "leaked", GOOGLE_APPLICATION_CREDENTIALS: "C:/adc.json", GEMINI_HOME: "C:/other", BROWSER: "chrome" },
	});
	assert.equal(launch.env.PATH, "C:/bin");
	for (const key of ["gemini_api_key", "GOOGLE_APPLICATION_CREDENTIALS"]) assert.equal(launch.env[key], undefined, key);
	assert.equal(launch.env.GEMINI_HOME, PROFILE);
	assert.equal(launch.env.AGY_ACP_FORCE_FILE_STORAGE, "1");
	assert.equal(launch.env.AGY_CLI_DISABLE_AUTO_UPDATE, "true");
	// The 1.5 CLI keeps Google sign-ins in one shared OS keyring entry unless it believes it runs over SSH.
	assert.ok(launch.env.SSH_CONNECTION);
	assert.notEqual(launch.env.BROWSER, "chrome");
	assert.match(launch.env.BROWSER!, /C:\/node\.exe/);
});
