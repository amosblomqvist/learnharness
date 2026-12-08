import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import type { AntigravityCliStatus } from "../../core/contracts/antigravity-cli.ts";
import { antigravityCliEnv } from "./auth.ts";
import { getAntigravityLaunch, meetsAntigravityMinimum, parseAntigravityVersion, type AntigravityLaunchSpec } from "./binary.ts";
import { ANTIGRAVITY_CLI_MINIMUM_VERSION } from "./constants.ts";

export type ReadAntigravityVersion = (launch: AntigravityLaunchSpec) => Promise<string>;

export const readAntigravityVersion: ReadAntigravityVersion = (launch) =>
	new Promise((resolve, reject) => {
		execFile(
			launch.command,
			[...launch.prefixArgs, "--version"],
			{
				cwd: tmpdir(),
				env: antigravityCliEnv(),
				windowsHide: true,
				timeout: 8_000,
				killSignal: "SIGKILL",
				maxBuffer: 8_192,
			},
			(error, stdout, stderr) => {
				if (error) reject(error);
				else resolve(`${stdout}\n${stderr}`);
			},
		);
	});

export async function inspectAntigravityInstallation(
	findLaunch: () => AntigravityLaunchSpec | null = getAntigravityLaunch,
	readVersion: ReadAntigravityVersion = readAntigravityVersion,
): Promise<AntigravityCliStatus> {
	const base = { version: null, minimumVersion: ANTIGRAVITY_CLI_MINIMUM_VERSION };
	const launch = findLaunch();
	if (!launch) return { ...base, state: "not-found" };
	try {
		const output = await readVersion(launch);
		const version = parseAntigravityVersion(output);
		if (!version) return { ...base, state: "version-unchecked" };
		return {
			...base,
			version,
			state: meetsAntigravityMinimum(version, ANTIGRAVITY_CLI_MINIMUM_VERSION) ? "meets-minimum" : "update-required",
		};
	} catch {
		return { ...base, state: "version-unchecked" };
	}
}
