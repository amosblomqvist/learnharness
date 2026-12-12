import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { createBrowserWrapper, verifyBrowserWrapper } from "../src/agent/antigravity/profile.ts";
import { ANTIGRAVITY_AUTH_URL_MARKER } from "../src/agent/antigravity/constants.ts";

test("Windows browser wrapper works in a directory with spaces", { skip: process.platform !== "win32" }, async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh browser test "));
	const wrapper = createBrowserWrapper({ baseTmpDir: root });
	try {
		await verifyBrowserWrapper(wrapper.scriptPath);
		const url = "https://example.com/callback?first=1&second=2";
		const result = spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `""${wrapper.scriptPath}" "${url}""`], {
			encoding: "utf8",
			windowsHide: true,
			windowsVerbatimArguments: true,
		});
		assert.equal(result.status, 0, result.stderr);
		assert.ok(result.stderr.includes(`${ANTIGRAVITY_AUTH_URL_MARKER}${JSON.stringify(url)}`));
		assert.equal(fs.readFileSync(wrapper.capturedUrlPath!, "utf8").trim(), url);
	} finally {
		wrapper.cleanup();
		fs.rmSync(root, { recursive: true, force: true });
	}
});
