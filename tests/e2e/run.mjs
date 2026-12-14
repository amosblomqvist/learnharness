/** `npm run test:e2e` — build the client and server payload, then run the
 * feature safety net (tests/e2e/*.test.mjs). `--skip-build` reuses dist-server.
 * Update the manifest snapshot on purpose: UPDATE_E2E_SNAPSHOT=1 npm run test:e2e -- --skip-build */
import { spawnSync } from "node:child_process";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const run = (command, args) => {
	const result = spawnSync(command, args, { cwd: root, stdio: "inherit" });
	if (result.status !== 0) process.exit(result.status ?? 1);
};

if (!process.argv.includes("--skip-build")) {
	run("npm", ["run", "build"]);
	run(process.execPath, ["scripts/build-server.mjs"]);
}
run(process.execPath, ["--test", "--test-concurrency=1", "tests/e2e/static.test.mjs", "tests/e2e/e2e.test.mjs"]);
