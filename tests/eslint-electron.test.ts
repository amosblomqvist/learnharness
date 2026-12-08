import assert from "node:assert/strict";
import * as path from "node:path";
import { describe, it } from "node:test";
import { ESLint } from "eslint";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

const eslint = new ESLint({ cwd: REPO_ROOT });

async function lintElectron(code: string, filePath = "electron/x.ts") {
	const [result] = await eslint.lintText(code, { filePath });
	assert.ok(result);
	return result;
}

describe("eslint electron/** security rules", () => {
	it("flags nodeIntegration: true", async () => {
		const res = await lintElectron(`const prefs = { nodeIntegration: true };`);
		assert.equal(res.errorCount, 1);
		assert.equal(res.messages[0]?.ruleId, "no-restricted-syntax");
		assert.match(res.messages[0]?.message ?? "", /nodeIntegration/);
	});

	it("flags string-keyed 'nodeIntegration': true", async () => {
		const res = await lintElectron(`const prefs = { "nodeIntegration": true };`);
		assert.equal(res.errorCount, 1);
		assert.equal(res.messages[0]?.ruleId, "no-restricted-syntax");
	});

	it("flags contextIsolation: false", async () => {
		const res = await lintElectron(`const prefs = { contextIsolation: false };`);
		assert.equal(res.errorCount, 1);
		assert.equal(res.messages[0]?.ruleId, "no-restricted-syntax");
		assert.match(res.messages[0]?.message ?? "", /contextIsolation/);
	});

	it("flags webSecurity: false", async () => {
		const res = await lintElectron(`const prefs = { webSecurity: false };`);
		assert.equal(res.errorCount, 1);
		assert.equal(res.messages[0]?.ruleId, "no-restricted-syntax");
		assert.match(res.messages[0]?.message ?? "", /webSecurity/);
	});

	it("flags sandbox: false", async () => {
		const res = await lintElectron(`const prefs = { sandbox: false };`);
		assert.equal(res.errorCount, 1);
		assert.equal(res.messages[0]?.ruleId, "no-restricted-syntax");
		assert.match(res.messages[0]?.message ?? "", /sandbox/);
	});

	it("allows secure webPreferences defaults", async () => {
		const res = await lintElectron(`
			const prefs = {
				nodeIntegration: false,
				contextIsolation: true,
				webSecurity: true,
				sandbox: true,
			};
		`);
		assert.equal(res.errorCount, 0);
		assert.equal(res.warningCount, 0);
	});

	it("flags unapproved shell.openExternal calls in electron/x.cjs", async () => {
		const res = await lintElectron(
			`function handleUrl(url) { shell.openExternal(url); }`,
			"electron/x.cjs",
		);
		assert.equal(res.errorCount, 1);
		assert.equal(res.messages[0]?.ruleId, "lh/electron-open-external");
		assert.match(res.messages[0]?.message ?? "", /openExternalLink/);
	});

	it("flags openExternalLink in electron/x.cjs (per-file allow)", async () => {
		const res = await lintElectron(
			`function openExternalLink(url) { shell.openExternal(url); }`,
			"electron/x.cjs",
		);
		assert.equal(res.errorCount, 1);
		assert.equal(res.messages[0]?.ruleId, "lh/electron-open-external");
	});

	it("allows openExternalFromMain and flags openExternal in electron/main.cjs", async () => {
		const allowed = await lintElectron(
			`function openExternalFromMain(url) { return shell.openExternal(url); }`,
			"electron/main.cjs",
		);
		assert.equal(allowed.errorCount, 0);

		const disallowed = await lintElectron(
			`function openExternal(url) { shell.openExternal(url); }`,
			"electron/main.cjs",
		);
		assert.equal(disallowed.errorCount, 1);
		assert.equal(disallowed.messages[0]?.ruleId, "lh/electron-open-external");
	});

	it("flags shell aliased through an object literal", async () => {
		for (const code of [
			`const api = { shell }; api.shell.openExternal(x);`,
			`const api = { shell: shell }; api.shell.openExternal(x);`,
			`const api = { s: shell }; api.s.openExternal(x);`,
			`const { shell: sh } = require("electron"); const api = { s: sh }; api.s.openExternal(x);`,
		]) {
			const res = await lintElectron(code, "electron/main.cjs");
			assert.equal(res.errorCount, 1, code);
			assert.equal(res.messages[0]?.ruleId, "lh/electron-open-external");
		}
		const unrelated = await lintElectron(`const api = { shell: other }; api.shell.openExternal(x);`, "electron/main.cjs");
		assert.equal(unrelated.errorCount, 0);
	});

	it("flags openExternalFromMain reachable from an IPC handler", async () => {
		for (const code of [
			`ipcMain.handle("x", (_e, url) => openExternalFromMain(url));`,
			`trustedIpc.on("x", (_e, url) => { openExternalFromMain(url); });`,
			`trustedIpc.handle("x", async (_e, a) => { await run(a, { openExternal: openExternalFromMain }); });`,
			`trustedIpc.handle("x", (_e, a) => run(a, { openExternalFromMain }));`,
		]) {
			const res = await lintElectron(code, "electron/main.cjs");
			assert.equal(res.errorCount, 1, code);
			assert.equal(res.messages[0]?.ruleId, "lh/electron-open-external");
			assert.match(res.messages[0]?.message ?? "", /IPC handler/);
		}
	});

	it("allows openExternalFromMain outside IPC handlers and openExternalLink inside them", async () => {
		const res = await lintElectron(
			`
			function openExternalFromMain(url) { return shell.openExternal(url); }
			function openExternalLink(url) { shell.openExternal(url); }
			const chatgpt = createChatGPT({ openExternal: openExternalFromMain });
			const subscriptions = createSubscriptions({ openExternal: openExternalFromMain });
			trustedIpc.handle("lh:open", (_e, url) => openExternalLink(url));
			`,
			"electron/main.cjs",
		);
		assert.equal(res.errorCount, 0);
	});

	it("requires explicit secure webPreferences on every BrowserWindow", async () => {
		const bare = await lintElectron(`const win = new BrowserWindow({ show: false });`, "electron/main.cjs");
		assert.equal(bare.errorCount, 1);
		assert.equal(bare.messages[0]?.ruleId, "lh/electron-browser-window");

		const secure = await lintElectron(
			`const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } });`,
			"electron/main.cjs",
		);
		assert.equal(secure.errorCount, 0);
	});

	it("does not apply import-law or Next/lh rules to electron/**", async () => {
		const res = await lintElectron(`
			import { x } from "../src/server/index";
			import { y } from "@/src/store/z";
			export const el = x ?? y;
		`);
		assert.equal(res.errorCount, 0);
		assert.equal(res.warningCount, 0);
	});
});
