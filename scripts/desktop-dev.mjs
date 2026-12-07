import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

function spawnNpmDev() {
	if (process.env.npm_execpath) {
		return spawn(process.execPath, [process.env.npm_execpath, "run", "dev"], {
			cwd: ROOT,
			env: process.env,
			stdio: "inherit",
		});
	}
	if (process.platform === "win32") {
		return spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", "npm run dev"], {
			cwd: ROOT,
			env: process.env,
			stdio: "inherit",
		});
	}
	return spawn("npm", ["run", "dev"], {
		cwd: ROOT,
		env: process.env,
		stdio: "inherit",
	});
}

function main() {
	const electronCli = require.resolve("electron/cli.js");
	const nextDev = spawnNpmDev();
	const electronProc = spawn(process.execPath, [electronCli, "."], {
		cwd: ROOT,
		env: { ...process.env, LH_DEV_URL: process.env.LH_DEV_URL || "http://localhost:3000" },
		stdio: "inherit",
	});

	let shuttingDown = false;
	const stopAll = (exitCode) => {
		if (shuttingDown) return;
		shuttingDown = true;
		for (const child of [nextDev, electronProc]) {
			if (!child.killed && child.exitCode === null) {
				try {
					child.kill();
				} catch {
					// Ignore already-exited child.
				}
			}
		}
		process.exit(exitCode);
	};

	for (const signal of ["SIGINT", "SIGTERM"]) {
		process.on(signal, () => stopAll(0));
	}
	nextDev.on("exit", (code) => stopAll(code ?? 0));
	electronProc.on("exit", (code) => stopAll(code ?? 0));
}

main();
