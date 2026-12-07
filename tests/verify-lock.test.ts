import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { acquireLock, GRACE_MS, LOCK_TIMEOUT_CODE, resolveLockPath, STALE_MS } from "../scripts/verify-lock.mjs";

function tmpLock() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-verify-lock-"));
	return { dir, file: path.join(dir, "lh-verify.lock") };
}

describe("verify lock", () => {
	it("creates a lock with pid, hostname and start time and removes it on release", async () => {
		const { dir, file } = tmpLock();
		try {
			const release = await acquireLock(file, { log: () => {} });
			const info = JSON.parse(fs.readFileSync(file, "utf8"));
			assert.equal(info.pid, process.pid);
			assert.equal(info.hostname, os.hostname());
			assert.equal(typeof info.startedAt, "number");
			release();
			assert.equal(fs.existsSync(file), false);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("waits for a live holder and proceeds once it is released", async () => {
		const { dir, file } = tmpLock();
		const holder = spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)"], { stdio: "ignore" });
		try {
			fs.writeFileSync(file, JSON.stringify({ pid: holder.pid, hostname: os.hostname(), startedAt: Date.now() }));
			const logs: string[] = [];
			setTimeout(() => fs.rmSync(file, { force: true }), 300);
			const release = await acquireLock(file, { pollMs: 50, timeoutMs: 5000, log: (line: string) => logs.push(line) });
			assert.deepEqual(logs, [`[verify] waiting for lock held by pid ${holder.pid}`]);
			release();
		} finally {
			holder.kill();
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("times out while a live holder keeps the lock", async () => {
		const { dir, file } = tmpLock();
		try {
			fs.writeFileSync(file, JSON.stringify({ pid: process.ppid, hostname: os.hostname(), startedAt: Date.now() }));
			await assert.rejects(acquireLock(file, { pollMs: 20, timeoutMs: 150, log: () => {} }), (error: { code?: string; holderPid?: number; message: string }) => {
				assert.match(error.message, /timed out/);
				assert.equal(error.code, LOCK_TIMEOUT_CODE);
				assert.equal(error.holderPid, process.ppid);
				return true;
			});
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("takes over a lock whose holder pid is dead", async () => {
		const { dir, file } = tmpLock();
		try {
			const dead = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
			await new Promise((resolve) => dead.on("close", resolve));
			fs.writeFileSync(file, JSON.stringify({ pid: dead.pid, hostname: os.hostname(), startedAt: Date.now() }));
			const release = await acquireLock(file, { pollMs: 20, timeoutMs: 1000, log: () => {} });
			assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).pid, process.pid);
			release();
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("takes over a lock older than the stale threshold even if the pid is alive", async () => {
		const { dir, file } = tmpLock();
		try {
			fs.writeFileSync(file, JSON.stringify({ pid: process.ppid, hostname: os.hostname(), startedAt: Date.now() - STALE_MS - 1000 }));
			const release = await acquireLock(file, { pollMs: 20, timeoutMs: 1000, log: () => {} });
			assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).pid, process.pid);
			release();
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("takes over a corrupt lock file once it is older than the grace period", async () => {
		const { dir, file } = tmpLock();
		try {
			fs.writeFileSync(file, "not json");
			const old = new Date(Date.now() - GRACE_MS - 5000);
			fs.utimesSync(file, old, old);
			const release = await acquireLock(file, { pollMs: 20, timeoutMs: 1000, log: () => {} });
			release();
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("resolves the lock inside the checkout's git dir", () => {
		const file = resolveLockPath(process.cwd());
		assert.equal(path.basename(file), "lh-verify.lock");
		assert.ok(fs.existsSync(path.dirname(file)));
	});

	it("does not take over an empty lock that is still fresh", async () => {
		const { dir, file } = tmpLock();
		try {
			fs.writeFileSync(file, "");
			const logs: string[] = [];
			await assert.rejects(acquireLock(file, { pollMs: 20, timeoutMs: 150, log: (line: string) => logs.push(line) }), /timed out/);
			assert.equal(fs.readFileSync(file, "utf8"), "");
			assert.deepEqual(logs, ["[verify] waiting for lock held by pid unknown"]);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("takes over an empty lock once it is older than the grace period", async () => {
		const { dir, file } = tmpLock();
		try {
			fs.writeFileSync(file, "");
			const old = new Date(Date.now() - GRACE_MS - 5000);
			fs.utimesSync(file, old, old);
			const release = await acquireLock(file, { pollMs: 20, timeoutMs: 1000, log: () => {} });
			assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).pid, process.pid);
			release();
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("leaves a stale lock alone while another process is taking it over", async () => {
		const { dir, file } = tmpLock();
		try {
			const stale = JSON.stringify({ pid: process.ppid, hostname: os.hostname(), startedAt: Date.now() - STALE_MS - 1000 });
			fs.writeFileSync(file, stale);
			fs.writeFileSync(`${file}.takeover`, "");
			await assert.rejects(acquireLock(file, { pollMs: 20, timeoutMs: 150, log: () => {} }), /timed out/);
			assert.equal(fs.readFileSync(file, "utf8"), stale);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("clears a takeover file left behind by a crash once it is older than the grace period", async () => {
		const { dir, file } = tmpLock();
		try {
			fs.writeFileSync(file, JSON.stringify({ pid: process.ppid, hostname: os.hostname(), startedAt: Date.now() - STALE_MS - 1000 }));
			fs.writeFileSync(`${file}.takeover`, "");
			const old = new Date(Date.now() - GRACE_MS - 5000);
			fs.utimesSync(`${file}.takeover`, old, old);
			const release = await acquireLock(file, { pollMs: 20, timeoutMs: 1000, log: () => {} });
			assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).pid, process.pid);
			assert.equal(fs.existsSync(`${file}.takeover`), false);
			release();
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("leaves exactly one holder when several processes take over a stale lock at once", async () => {
		const { dir, file } = tmpLock();
		try {
			const dead = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
			await new Promise((resolve) => dead.on("close", resolve));
			fs.writeFileSync(file, JSON.stringify({ pid: dead.pid, hostname: os.hostname(), startedAt: Date.now() }));
			const lockModule = pathToFileURL(path.resolve("scripts/verify-lock.mjs")).href;
			const script = `
				import(${JSON.stringify(lockModule)}).then(async ({ acquireLock }) => {
					try {
						const release = await acquireLock(${JSON.stringify(file)}, { pollMs: 20, timeoutMs: 1500, log: () => {} });
						console.log("GOT");
						await new Promise((r) => setTimeout(r, 60000));
						release();
					} catch { console.log("TIMEOUT"); }
				});`;
			const children = Array.from({ length: 8 }, () => spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "inherit"] }));
			const results = await Promise.all(
				children.map(
					(child) =>
						new Promise<string>((resolve) => {
							let out = "";
							child.stdout.on("data", (chunk) => {
								out += chunk;
								resolve(out.trim());
							});
							child.on("close", () => resolve(out.trim()));
						}),
				),
			);
			for (const child of children) child.kill();
			assert.equal(results.filter((r) => r === "GOT").length, 1, results.join(","));
			assert.equal(results.filter((r) => r === "TIMEOUT").length, 7, results.join(","));
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
