/**
 * Standalone sync dependency graph gate (no network or Google API calls).
 * Dynamically imports @googleapis/drive, chokidar, p-queue, and p-retry from
 * the standalone payload and instantiates their core primitives to prove zero
 * missing transitive dependencies or outputFileTracingExcludes regressions.
 *
 * node scripts/smoke-sync-runtime.mjs [--standalone <dir>] [--runtime <Node/Electron>]
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { createRequire, registerHooks } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { formatProbeError, probeEnv } from "./smoke-demo-runtime.mjs";

export function verifySyncRuntime(standalone, runtime = process.execPath) {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sync-runtime-"));
	try {
		fs.writeFileSync(path.join(home, "auth.json"), "{}\n", { mode: 0o600 });
		const result = spawnSync(runtime, [fileURLToPath(import.meta.url), "--probe", path.resolve(standalone)], {
			cwd: home,
			env: { ...probeEnv(process.env, home), ELECTRON_RUN_AS_NODE: "1" },
			encoding: "utf8",
			timeout: 30_000,
			maxBuffer: 128 * 1024,
		});
		if (result.status !== 0 || result.error) {
			throw new Error(`sync runtime probe failed (${result.error?.message ?? result.status}):\n${result.stdout ?? ""}${result.stderr ?? ""}`);
		}
		assert.match(result.stdout, /sync runtime initialization passed/, "probe exited without success marker");
		process.stdout.write(result.stdout);
	} finally {
		fs.rmSync(home, { recursive: true, force: true });
	}
}

async function probe(standalone) {
	const root = fs.realpathSync(standalone);
	const inside = (file) => {
		const relative = path.relative(root, fs.realpathSync(file));
		assert.ok(
			relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative),
			`dependency escaped standalone payload: ${file}`,
		);
	};
	const loaded = new Set();
	const hooks = registerHooks({
		resolve(specifier, context, nextResolve) {
			const result = nextResolve(specifier, context);
			if (result.url.startsWith("file:")) {
				inside(fileURLToPath(result.url));
				loaded.add(fileURLToPath(result.url));
			} else {
				assert.ok(result.url.startsWith("node:"), `unexpected dependency URL: ${result.url}`);
			}
			return result;
		},
	});
	const watchDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sync-watch-"));
	try {
		const require = createRequire(path.join(root, "package.json"));
		const importPkg = async (name) => {
			const resolved = fs.realpathSync(require.resolve(name));
			inside(resolved);
			return import(pathToFileURL(resolved).href);
		};

		const { auth, drive } = await importPkg("@googleapis/drive");
		const oauth2 = new auth.OAuth2("test", "test", "http://127.0.0.1:1/callback");
		assert.ok(oauth2, "OAuth2 client failed to instantiate");
		const driveClient = drive({ version: "v3" });
		assert.ok(driveClient?.files, "Drive v3 client failed to instantiate");

		const { default: PQueue } = await importPkg("p-queue");
		const queue = new PQueue({ concurrency: 3 });
		assert.equal(queue.concurrency, 3);

		const { default: pRetry } = await importPkg("p-retry");
		assert.equal(typeof pRetry, "function");

		const chokidar = await importPkg("chokidar");
		const watcher = chokidar.watch(watchDir);
		try {
			assert.ok(watcher, "chokidar watcher failed to instantiate");
		} finally {
			await watcher.close();
		}

		console.log(`[smoke-sync-runtime] sync runtime initialization passed; ${loaded.size} modules confined to ${root}`);
	} finally {
		hooks.deregister();
		fs.rmSync(watchDir, { recursive: true, force: true });
	}
}

async function main() {
	const args = process.argv.slice(2);
	if (args[0] === "--probe") return probe(args[1]);
	const value = (name, fallback) => {
		const index = args.indexOf(name);
		if (index < 0) return fallback;
		assert.ok(args[index + 1] && !args[index + 1].startsWith("--"), `${name} requires a path`);
		return path.resolve(args[index + 1]);
	};
	verifySyncRuntime(
		value("--standalone", path.resolve(import.meta.dirname, "../.next/standalone")),
		value("--runtime", process.execPath),
	);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main().catch((error) => {
		console.error(`[smoke-sync-runtime] FAIL: ${formatProbeError(error)}`);
		process.exitCode = 1;
	});
}
