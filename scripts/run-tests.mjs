import * as fs from "node:fs";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scratchRoot = path.join(root, ".test-runtime");

/** Give every invocation its own scratch records, credentials and home. */
export function createTestEnvironment(baseEnv = process.env) {
	fs.mkdirSync(scratchRoot, { recursive: true });
	const directory = fs.mkdtempSync(path.join(scratchRoot, "learnharness-tests-"));
	const tmp = path.join(directory, "tmp");
	fs.mkdirSync(tmp);
	const env = Object.fromEntries(Object.entries(baseEnv).filter(([key]) =>
		!/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i.test(key) &&
		!/^(AWS_|GOOGLE_|GCLOUD_|CLOUDSDK_|AZURE_|ANTHROPIC_|OPENAI_|OPENROUTER_|GEMINI_)/.test(key) &&
		!["NODE_OPTIONS", "NODE_PATH", "ELECTRON_RUN_AS_NODE", "LH_IGNORE_ENV_KEYS"].includes(key),
	));
	Object.assign(env, {
		NODE_ENV: "test",
		LH_DATA_DIR: path.join(directory, "data"),
		LH_AUTH_FILE: path.join(directory, "auth.json"),
		HOME: directory,
		USERPROFILE: directory,
		XDG_CONFIG_HOME: path.join(directory, "config"),
		XDG_CACHE_HOME: path.join(directory, "cache"),
		TMPDIR: tmp,
		TMP: tmp,
		TEMP: tmp,
	});
	return { directory, env };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const files = process.argv.slice(2);
	const tests = files.length ? files : fs.readdirSync(path.join(root, "tests"))
		.filter((name) => /\.test\.tsx?$/.test(name))
		.sort()
		.map((name) => path.join("tests", name));
	// BRAND PACKS: the suite runs against an unbranded build (STUDY_BRAND=none)
	// so the dormant theme system stays covered; brand behavior is tested by
	// passing a pack explicitly. The developer's selection is restored after.
	const brand = await import("./brand/generate.mjs");
	brand.writeBrandOutputs(brand.buildBrandOutputs("none"));
	const restoreBrand = () => {
		try {
			brand.writeBrandOutputs(brand.buildBrandOutputs(brand.selectedBrandId([], process.env)));
		} catch (error) {
			console.error(`[brand] could not restore the selected pack: ${error instanceof Error ? error.message : String(error)}`);
		}
	};
	const { directory, env } = createTestEnvironment();
	console.error(`Test data is isolated in ${directory}`);
	const child = spawn(process.execPath, ["--import", "tsx", "--test", "--test-concurrency=4", ...tests], {
		cwd: root, env, stdio: "inherit",
	});
	for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
	child.once("error", (error) => { console.error(error); process.exitCode = 1; });
	child.once("close", (code) => {
		fs.rmSync(directory, { recursive: true, force: true });
		restoreBrand();
		process.exitCode = code ?? 1;
	});
}
