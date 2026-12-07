import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

function runOrExit(cmd, args) {
	const res = spawnSync(cmd, args, { cwd: ROOT, env: process.env, stdio: "inherit" });
	if (res.error) {
		console.error(res.error);
		process.exit(1);
	}
	if ((res.status ?? 1) !== 0) {
		process.exit(res.status ?? 1);
	}
}

function runNpmBuild() {
	if (process.env.npm_execpath) {
		runOrExit(process.execPath, [process.env.npm_execpath, "run", "build"]);
		return;
	}
	if (process.platform === "win32") {
		runOrExit(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", "npm run build"]);
		return;
	}
	runOrExit("npm", ["run", "build"]);
}

function main() {
	fs.rmSync(path.join(ROOT, "dist"), { recursive: true, force: true });
	fs.rmSync(path.join(ROOT, ".next", "standalone"), { recursive: true, force: true });

	runNpmBuild();
	runOrExit(process.execPath, ["scripts/smoke-provider-runtime.mjs"]);
	runOrExit(process.execPath, ["scripts/build-server.mjs"]);
	runOrExit(process.execPath, ["scripts/smoke-server.mjs"]);

	const builderCli = require.resolve("electron-builder/cli.js");
	runOrExit(process.execPath, [builderCli, "--win", "--x64", "--publish", "never"]);
}

main();
