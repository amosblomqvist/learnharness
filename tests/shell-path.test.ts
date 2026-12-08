/** GUI-launched macOS apps must recover the user's PATH from their shell. */
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const { applyShellPath } = createRequire(import.meta.url)("../electron/shell-path.cjs") as {
	applyShellPath(options: { platform: string; env: Record<string, string>; timeoutMs?: number; log?: (line: string) => void }): Promise<void>;
};

const LAUNCHD = "/usr/bin:/bin:/usr/sbin:/sbin";
const HOME = "/fixture/home";
const COMMON = `/opt/homebrew/bin:/usr/local/bin:${HOME}/.docker/bin:${HOME}/.orbstack/bin`;
const FALLBACK = `${LAUNCHD}:${COMMON}`;

describe("login shell PATH", () => {
	if (process.platform === "win32") return; // POSIX shells only
	const root = mkdtempSync(path.join(tmpdir(), "lh-shell-path-"));
	after(() => rmSync(root, { recursive: true, force: true }));

	/** A stand-in shell: `body` runs in place of the user's startup files. */
	function fakeShell(name: string, body: string) {
		const file = path.join(root, name);
		writeFileSync(file, `#!/bin/sh\n${body}\n`);
		chmodSync(file, 0o755);
		return file;
	}

	async function resolve(shell: string, platform = "darwin", timeoutMs?: number) {
		const env = { SHELL: shell, PATH: LAUNCHD, HOME };
		await applyShellPath({ platform, env, timeoutMs });
		return env.PATH;
	}

	it("puts the shell's directories first, keeps the rest, ignores startup noise", async () => {
		const shell = fakeShell("noisy", `echo welcome\nPATH=/fixture/nvm/bin:/usr/bin; export PATH\neval "$2"`);
		assert.equal(await resolve(shell), `/fixture/nvm/bin:/usr/bin:/bin:/usr/sbin:/sbin:${COMMON}`);
	});

	it("asks for a login, interactive shell", async () => {
		const shell = fakeShell("flags", `[ "$1" = "-ilc" ] || exit 1\nPATH=/fixture/bin; export PATH\neval "$2"`);
		assert.equal(await resolve(shell), `/fixture/bin:${FALLBACK}`);
	});

	it("does not repeat a common directory the shell already lists", async () => {
		const shell = fakeShell("listed", `PATH=${HOME}/.orbstack/bin:/usr/local/bin; export PATH\neval "$2"`);
		assert.equal(await resolve(shell), `${HOME}/.orbstack/bin:/usr/local/bin:${LAUNCHD}:/opt/homebrew/bin:${HOME}/.docker/bin`);
	});

	it("falls back and logs when the shell is missing or fails", async () => {
		for (const shell of [path.join(root, "absent"), fakeShell("broken", "exit 1")]) {
			const env = { SHELL: shell, PATH: LAUNCHD, HOME };
			const logged: string[] = [];
			await applyShellPath({ platform: "darwin", env, log: (line) => logged.push(line) });
			assert.equal(env.PATH, FALLBACK);
			assert.equal(logged.length, 1);
		}
	});

	it("leaves other platforms alone", async () => {
		const shell = fakeShell("unused", `PATH=/fixture/bin; export PATH\neval "$2"`);
		assert.equal(await resolve(shell, "linux"), LAUNCHD);
	});
});
