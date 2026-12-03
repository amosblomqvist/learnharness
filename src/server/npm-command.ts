/** How to start npm for plugin builds, without a shell. */
import * as path from "node:path";

type Env = Record<string, string | undefined>;

export type NpmCommand = { command: string; prefixArgs: string[] };

type NpmLookup = {
	env: Env;
	platform: NodeJS.Platform;
	isFile: (path: string) => boolean;
};

/** A plain copy of process.env loses Windows' case-insensitive lookup. */
function windowsValue(env: Env, name: string): string | undefined {
	const key = Object.keys(env).find((candidate) => candidate.toUpperCase() === name);
	return key === undefined ? undefined : env[key];
}

/**
 * On Windows npm is npm.cmd, which only a shell can start. Run what it would run instead.
 * Returns null when PATH has no usable npm.
 */
export function resolveNpmCommand({ env, platform, isFile }: NpmLookup): NpmCommand | null {
	if (platform !== "win32") return { command: "npm", prefixArgs: [] };

	const paths = path.win32;
	// Relative entries would resolve inside the downloaded plugin directory.
	const dirs = (windowsValue(env, "PATH") ?? "")
		.split(paths.delimiter)
		.map((dir) => dir.replaceAll('"', ""))
		.filter((dir) => paths.isAbsolute(dir));
	const find = (name: string) => dirs.map((dir) => paths.join(dir, name)).find(isFile);

	const voltaHome = windowsValue(env, "VOLTA_HOME");
	const isVoltaShimDir = (dir: string) => {
		const normalized = paths.resolve(dir).toLowerCase();
		return normalized.endsWith("\\volta\\bin")
			|| (voltaHome !== undefined && normalized === paths.resolve(voltaHome, "bin").toLowerCase())
			|| isFile(paths.join(dir, "volta.exe"));
	};

	for (const dir of dirs) {
		// Node.js installer, nvm-windows, fnm, scoop, and npm's own global prefix.
		const cli = paths.join(dir, "node_modules", "npm", "bin", "npm-cli.js");
		if (isFile(cli)) {
			const adjacent = paths.join(dir, "node.exe");
			const node = isFile(adjacent) ? adjacent : find("node.exe");
			return node ? { command: node, prefixArgs: [cli] } : null;
		}
		// Shims that are real executables (Volta 1.x, mise).
		const exe = paths.join(dir, "npm.exe");
		if (isFile(exe)) return { command: exe, prefixArgs: [] };
		// Volta's .cmd shims only call `volta run`.
		if (isFile(paths.join(dir, "npm.cmd")) && isVoltaShimDir(dir)) {
			const volta = find("volta.exe");
			if (volta) return { command: volta, prefixArgs: ["run", "npm"] };
		}
	}
	return null;
}

/** Remove app-server settings; everything else, including the system variables, stays. */
export function withoutServerSettings(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): NodeJS.ProcessEnv {
	// Windows environment names are case-insensitive.
	const hidden = new RegExp("^(NODE_ENV$|PORT$|HOSTNAME$|ELECTRON_|LH_|__NEXT_)", platform === "win32" ? "i" : "");
	return Object.fromEntries(Object.entries(env).filter(([name]) => !hidden.test(name))) as NodeJS.ProcessEnv;
}
