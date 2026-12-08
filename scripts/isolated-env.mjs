#!/usr/bin/env node
// Single source of the isolated-instance environment, shared by
// tests/e2e/harness.ts, .claude/skills/run/scripts/instance.sh and check.mjs.
//
//   node scripts/isolated-env.mjs --data-dir D --auth-file F
//
// prints only the isolation variables as shell-safe `export KEY='value'` lines.

import fs from "node:fs";
import { fileURLToPath } from "node:url";

export const CHROME_CANDIDATES = [
	"/usr/bin/google-chrome",
	"/usr/bin/google-chrome-stable",
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
	"/snap/bin/chromium",
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
	"/Applications/Chromium.app/Contents/MacOS/Chromium",
	"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
];

/** Ambient env names that carry credentials; never forwarded to an isolated instance. */
export const AMBIENT_SECRET_ENV = /(API_KEY|ACCESS_KEY|SECRET|_TOKEN|_AUTH|CREDENTIALS)/i;

/**
 * @param {{ dataDir: string, authFile: string }} paths
 * @returns {Record<string, string>}
 */
export function isolationVars({ dataDir, authFile }) {
	return {
		LH_DATA_DIR: dataDir,
		LH_AUTH_FILE: authFile,
		LH_IGNORE_ENV_KEYS: "1",
		NEXT_TELEMETRY_DISABLED: "1",
	};
}

/**
 * Full child environment: ambient env minus secrets, plus the isolation variables.
 * @param {{ dataDir: string, authFile: string, base?: NodeJS.ProcessEnv }} options
 * @returns {NodeJS.ProcessEnv}
 */
export function isolatedEnv({ dataDir, authFile, base = process.env }) {
	/** @type {NodeJS.ProcessEnv} */
	const env = { NODE_ENV: "development" };
	for (const [key, value] of Object.entries(base)) {
		if (value === undefined || key === "NODE_ENV" || AMBIENT_SECRET_ENV.test(key)) continue;
		env[key] = value;
	}
	return Object.assign(env, isolationVars({ dataDir, authFile }));
}

/** @returns {string} */
export function findChrome() {
	const fromEnv = process.env.CHROME_PATH;
	if (fromEnv) {
		if (!fs.existsSync(fromEnv)) throw new Error(`CHROME_PATH is set but does not exist: ${fromEnv}`);
		return fromEnv;
	}
	const found = CHROME_CANDIDATES.find((candidate) => fs.existsSync(candidate));
	if (!found) {
		throw new Error(`No Chrome/Chromium found. Set CHROME_PATH or install one of: ${CHROME_CANDIDATES.join(", ")}`);
	}
	return found;
}

/** @param {string} value */
function shellQuote(value) {
	return `'${value.replaceAll("'", "'\\''")}'`;
}

function main() {
	const usage = "usage: isolated-env.mjs --data-dir DIR --auth-file FILE";
	const args = process.argv.slice(2);
	/** @type {Record<string, string>} */
	const flags = {};
	for (let i = 0; i < args.length; i += 2) {
		const flag = args[i];
		const value = args[i + 1];
		if ((flag !== "--data-dir" && flag !== "--auth-file") || value === undefined) {
			console.error(usage);
			process.exit(2);
		}
		flags[flag] = value;
	}
	const dataDir = flags["--data-dir"];
	const authFile = flags["--auth-file"];
	if (!dataDir || !authFile) {
		console.error(usage);
		process.exit(2);
	}
	for (const [key, value] of Object.entries(isolationVars({ dataDir, authFile }))) {
		console.log(`export ${key}=${shellQuote(value)}`);
	}
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) main();
