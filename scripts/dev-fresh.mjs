import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RESERVED_PORTS = new Set([3000, 3001, 3002, 3003, 3004]);

const USAGE = [
	"THE EXACT NEW-USER SIMULATOR: one command, a fresh instance with zero keys and zero data.",
	"",
	"  node scripts/dev-fresh.mjs            # http://localhost:3005",
	"  npm run dev:fresh                     # the same, via package.json",
	"  npm run dev:fresh -- --port 3006      # any port OUTSIDE 3000-3004",
	"  npm run dev:fresh -- --keep           # don't wipe between runs",
].join("\n");

export function parseDevFreshArgs(argv) {
	let port = 3005;
	let keep = false;

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "-h" || arg === "--help") {
			return { help: true, port, keep };
		}
		if (arg === "--keep") {
			keep = true;
			continue;
		}
		let rawPort;
		if (arg === "--port") {
			if (i + 1 >= argv.length) throw new Error("--port needs a value");
			rawPort = argv[++i];
		} else if (arg.startsWith("--port=")) {
			rawPort = arg.slice("--port=".length);
		} else {
			throw new Error(`unknown flag: ${arg}`);
		}
		if (!/^\d+$/.test(rawPort)) {
			throw new Error(`--port must be a number, got "${rawPort}"`);
		}
		port = Number.parseInt(rawPort, 10);
		if (RESERVED_PORTS.has(port)) {
			throw new Error(
				`port ${port} is a standing assignment (3000 master, 3001 UI, 3002 graph, 3003 teacher, 3004 platform) — the fresh instance runs on a dedicated port (default 3005)`,
			);
		}
	}
	return { help: false, port, keep };
}

function main() {
	let parsed;
	try {
		parsed = parseDevFreshArgs(process.argv.slice(2));
	} catch (error) {
		console.error(`error: ${(error).message}`);
		console.error(USAGE);
		process.exit(1);
	}
	if (parsed.help) {
		console.log(USAGE);
		process.exit(0);
	}

	const dataDir = path.join(ROOT, ".fresh-data");
	if (!parsed.keep) {
		fs.rmSync(dataDir, { recursive: true, force: true });
	}
	fs.mkdirSync(dataDir, { recursive: true });

	const env = {
		...process.env,
		LH_DATA_DIR: dataDir,
		LH_AUTH_FILE: path.join(dataDir, "auth.json"),
		LH_IGNORE_ENV_KEYS: "1",
		PORT: String(parsed.port),
	};

	console.log("── fresh-user instance ─────────────────────────────────");
	console.log(`  URL      : http://localhost:${parsed.port}`);
	console.log(`  data dir : ${dataDir} (${parsed.keep ? "kept across runs" : "wiped next launch unless --keep"})`);
	console.log("  keys     : env keys hidden (LH_IGNORE_ENV_KEYS=1), auth.json empty");
	console.log("─────────────────────────────────────────────────────────");

	const res = process.env.npm_execpath
		? spawnSync(process.execPath, [process.env.npm_execpath, "run", "dev"], { cwd: ROOT, env, stdio: "inherit" })
		: process.platform === "win32"
			? spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", "npm run dev"], { cwd: ROOT, env, stdio: "inherit" })
			: spawnSync("npm", ["run", "dev"], { cwd: ROOT, env, stdio: "inherit" });

	process.exit(res.status ?? 1);
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) main();
