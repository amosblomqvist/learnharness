/** The packaged server launch contract, without launching Electron or touching a user profile. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../", import.meta.url));
const mainFile = path.join(root, "electron/main.cjs");
const mainSource = readFileSync(mainFile, "utf8");
const mainRequire = createRequire(mainFile);
async function serverLaunch(platform: string) {
	let launch!: { binary: string; args: string[]; options: { cwd: string; env: Record<string, string>; stdio: string[] } };
	const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
	const context = {
		require: (id: string) =>
			id === "electron"
				? {
						app: { setName() {}, requestSingleInstanceLock: () => false, quit() {}, getPath: () => "/fixture/user-data" },
					}
				: id === "node:child_process"
					? {
							spawn(binary: string, args: string[], options: typeof launch.options) {
								launch = JSON.parse(JSON.stringify({ binary, args, options }));
								return child;
							},
						}
					: mainRequire(id),
		process: {
			platform,
			argv: [],
			env: { FIXTURE: "kept" },
			on() {},
			execPath: "/fixture/LearnHarness",
			resourcesPath: "/fixture/resources with spaces",
		},
		__dirname: path.dirname(mainFile),
	};
	runInNewContext(mainSource, context, { filename: mainFile });
	runInNewContext("spawnServer()", context);
	return launch;
}

describe("server launch and packaging", () => {
	for (const platform of ["darwin", "win32", "linux"]) {
		it(`${platform} spawns the bundled server.mjs directly, with no preload`, async () => {
			const launch = await serverLaunch(platform);
			const entry = path.join("/fixture/resources with spaces", "server", "standalone", "server.mjs");
			assert.equal(launch.binary, "/fixture/LearnHarness");
			assert.deepEqual(launch.args, [entry]);
			assert.equal(launch.options.cwd, path.dirname(entry));
			assert.equal(launch.options.env.NODE_OPTIONS, undefined, "do not add NODE_OPTIONS to the child environment");
			assert.equal(launch.options.env.ELECTRON_RUN_AS_NODE, "1");
			assert.equal(launch.options.env.LH_DESKTOP_SERVER, "1");
			assert.equal(launch.options.env.LH_DATA_DIR, path.join("/fixture/user-data", "data"));
			assert.equal(launch.options.env.LH_AUTH_FILE, path.join("/fixture/user-data", "auth.json"));
			assert.equal(launch.options.env.PORT, "0");
			assert.equal(launch.options.env.LH_HOST, "127.0.0.1");
			assert.equal(launch.options.env.FIXTURE, "kept");
			assert.deepEqual(launch.options.stdio, ["ignore", "pipe", "pipe", "ipc"]);
		});
	}

	it("electron-builder ships the staged payload as Resources/server/standalone on every platform, and nothing else server-side", async () => {
		const yaml = require("js-yaml");
		const config = yaml.load(readFileSync(path.join(root, "electron-builder.yml"), "utf8"));
		const { getFileMatchers } = require("app-builder-lib/out/fileMatcher.js");
		const destination = mkdtempSync(path.join(tmpdir(), "lh-server-resource-"));
		try {
			for (const platform of ["mac", "win", "linux"]) {
				const matchers = getFileMatchers(config, "extraResources", destination, {
					defaultSrc: root,
					customBuildOptions: config[platform],
					macroExpander: (value: string) => value,
					globalOutDir: path.join(root, "dist"),
				});
				const server = matchers.filter((matcher: { to: string }) => matcher.to === path.join(destination, "server"));
				assert.equal(server.length, 1, `${platform}: one server resource`);
				assert.equal(server[0].from, path.join(root, "dist-server"));
				assert.deepEqual(server[0].patterns, ["standalone/**/*"]);
				assert.ok(!matchers.some((matcher: { to: string }) => /title-guard/.test(matcher.to)), `${platform}: no preload resource`);
			}
		} finally {
			rmSync(destination, { recursive: true, force: true });
		}
	});
});
