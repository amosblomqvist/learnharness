/**
 * The LearnHarness-owned agy profile and the launch that pins agy to it.
 *
 * Every `agy acp` process (sessions and sign-in) runs on one profile directory
 * beside the app's credential files, so its Google sign-in is separate from the
 * learner's terminal agy and from other apps such as T3 Code. LearnHarness
 * never reads the token agy stores there; it only checks that the file exists.
 *
 * The environment rules are adapted from T3 Code's Antigravity provider
 * (apps/server/src/provider/antigravityAuthSupport.ts, MIT License,
 * Copyright (c) 2026 T3 Tools Inc.; https://github.com/pingdotgg/t3code).
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { AUTH_FILE } from "../../../config.ts";
import { getAntigravityBinary } from "./binary.ts";
import { ANTIGRAVITY_BROWSER_MARKER, AntigravityError } from "./constants.ts";
import { trackAgy } from "./process-tree.ts";

/** agy writes its data beneath --gemini-dir under this name (also for absolute values). */
export const ANTIGRAVITY_APP_DATA_DIR = "antigravity-acp";


/** Inherited variables that would point agy at another account, project or profile. */
const REMOVED_ENVIRONMENT_KEYS = new Set([
	"GEMINI_API_KEY",
	"GOOGLE_API_KEY",
	"GOOGLE_APPLICATION_CREDENTIALS",
	"GOOGLE_CLOUD_PROJECT",
	"GOOGLE_CLOUD_LOCATION",
	"GOOGLE_CLOUD_QUOTA_PROJECT",
	"GOOGLE_GENAI_USE_VERTEXAI",
	"GCLOUD_PROJECT",
	"CLOUDSDK_CORE_PROJECT",
	"AGY_ACP_CCPA_PROJECT",
	"AGY_ACP_ENABLE_OAUTH",
	"GEMINI_HOME",
	"AGY_ACP_FORCE_FILE_STORAGE",
	"AGY_CLI_DISABLE_AUTO_UPDATE",
	"BROWSER",
	"PYTHONUNBUFFERED",
	"ELECTRON_RUN_AS_NODE",
	"CHROME_CRASHPAD_PIPE_NAME",
]);

/** Prints the URL agy tries to open, instead of opening a browser on this machine. */
const BROWSER_HELPER_SOURCE =
	`process.stderr.on("error",()=>process.exit(0)).write(` +
	`"${ANTIGRAVITY_BROWSER_MARKER}"+JSON.stringify(process.argv[1])+"\\n",()=>process.exit(0))`;

function quoteBrowserArgument(value: string): string {
	return `'${value.replaceAll("'", `'"'"'`)}'`;
}

/** Python's webbrowser module reads BROWSER as a shell-style command with %s for the URL. */
function browserCommand(nodeExecutable: string): string {
	return [nodeExecutable.replaceAll("\\", "/"), "-e", BROWSER_HELPER_SOURCE, "--", "%s"].map(quoteBrowserArgument).join(" ");
}

export function antigravityProfileDirectory(authFile: string = AUTH_FILE): string {
	return path.join(path.dirname(authFile), "antigravity-profile");
}

export function antigravityTokenPath(profileDirectory: string = antigravityProfileDirectory()): string {
	// The file agy 1.5 writes after a Google sign-in (as seen in T3 Code's profiles).
	return path.join(profileDirectory, ANTIGRAVITY_APP_DATA_DIR, "antigravity-oauth-token");
}

/** Existence only: a sign-in happened on this profile. Never reads the token. */
export function antigravitySignedIn(profileDirectory: string = antigravityProfileDirectory()): boolean {
	return fs.existsSync(antigravityTokenPath(profileDirectory));
}

/** Starts agy for a session or a one-shot call; null when agy is not installed.
 *  Existence check only: a stale sign-in still surfaces as agy's own auth error. */
export function spawnSignedInAgy(args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }): ChildProcessWithoutNullStreams | null {
	const binary = getAntigravityBinary();
	if (!binary) return null;
	if (!antigravitySignedIn()) throw new Error(AntigravityError.NotSignedIn);
	return trackAgy(spawn(binary, args, { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true }));
}

/** Create the profile with personal Google sign-in selected (owner-only on POSIX). */
export function prepareAntigravityProfile(profileDirectory: string = antigravityProfileDirectory()): void {
	const dataDirectory = path.join(profileDirectory, ANTIGRAVITY_APP_DATA_DIR);
	for (const directory of [profileDirectory, dataDirectory]) {
		fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
		if (process.platform !== "win32") fs.chmodSync(directory, 0o700);
	}
	fs.writeFileSync(path.join(dataDirectory, "settings.json"), `${JSON.stringify({ auth: { type: "oauth-personal" } })}\n`);
}

export interface AntigravityLaunch {
	args: string[];
	env: NodeJS.ProcessEnv;
}

/** The `agy acp` arguments and environment for one process on the profile. */
export function antigravityLaunch(input: {
	profileDirectory?: string;
	baseEnv: Record<string, string | undefined>;
	nodeExecutable?: string;
}): AntigravityLaunch {
	const profileDirectory = input.profileDirectory ?? antigravityProfileDirectory();
	const env = {} as NodeJS.ProcessEnv;
	// Windows treats environment keys as case-insensitive: drop every spelling.
	for (const [key, value] of Object.entries(input.baseEnv)) {
		if (!REMOVED_ENVIRONMENT_KEYS.has(key.toUpperCase())) env[key] = value;
	}
	return {
		args: [
			"acp",
			"--gemini-dir", profileDirectory,
			"--app-data-dir", ANTIGRAVITY_APP_DATA_DIR,
			"--include-default-customizations=false",
			"--sandbox",
		],
		env: {
			...env,
			// The 1.5 CLI ignores AGY_ACP_FORCE_FILE_STORAGE and keeps Google sign-ins in one OS
			// keyring entry for every profile, unless it believes it runs over SSH.
			SSH_CONNECTION: input.baseEnv.SSH_CONNECTION || "127.0.0.1 0 127.0.0.1 0",
			GEMINI_HOME: profileDirectory,
			AGY_ACP_FORCE_FILE_STORAGE: "1",
			AGY_CLI_DISABLE_AUTO_UPDATE: "true",
			BROWSER: browserCommand(input.nodeExecutable ?? process.execPath),
			PYTHONUNBUFFERED: "1",
			// Lets the browser helper run under Electron's executable as plain Node.
			ELECTRON_RUN_AS_NODE: "1",
		},
	};
}
