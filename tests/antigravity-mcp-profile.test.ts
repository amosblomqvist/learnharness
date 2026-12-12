import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { AcpMcpServer } from "../src/agent/antigravity/acp-client.ts";
import { prepareAntigravityMcpProfile } from "../src/agent/antigravity/mcp-profile.ts";

function fixture(t: TestContext) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-mcp-profile-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const profileDir = path.join(root, "profile");
	const nativeStore = path.join(profileDir, "antigravity-acp");
	fs.mkdirSync(nativeStore, { recursive: true });
	return { root, profileDir, nativeStore };
}

function bridge(port: number, header: string): AcpMcpServer {
	return {
		type: "http",
		name: "learnharness",
		url: `http://127.0.0.1:${port}/mcp`,
		headers: [{ name: "Authorization", value: `Bearer ${header}` }],
	};
}

const toolNames = ["ask_user_question", "quiz"];
const mcpConfigPath = (root: string) => path.join(root, "config", "mcp_config.json");
const readMcpConfig = (root: string) => JSON.parse(fs.readFileSync(mcpConfigPath(root), "utf8"));

test("isolates bridge URLs and credentials per run while preserving the native ACP store", (t) => {
	const { root, profileDir, nativeStore } = fixture(t);
	const nativeSentinel = path.join(nativeStore, "session-sentinel");
	fs.writeFileSync(nativeSentinel, "existing native session");
	fs.mkdirSync(path.join(profileDir, "config"));
	fs.writeFileSync(mcpConfigPath(profileDir), "{}");
	const firstBridge = bridge(12345, "first");
	const secondBridge = bridge(12346, "second");
	const first = prepareAntigravityMcpProfile(profileDir, path.join(root, "first-run"), firstBridge, toolNames);
	const second = prepareAntigravityMcpProfile(profileDir, path.join(root, "second-run"), secondBridge, toolNames);

	assert.equal(first, path.join(root, "first-run", "gemini"));
	assert.equal(second, path.join(root, "second-run", "gemini"));
	for (const [runProfile, server] of [[first, firstBridge], [second, secondBridge]] as const) {
		assert.deepEqual(readMcpConfig(runProfile), {
			mcpServers: {
				learnharness: {
					serverUrl: server.url,
					headers: { Authorization: server.headers[0]!.value },
					timeoutSeconds: -1,
					tools: { ask_user_question: { eager: true }, quiz: { eager: true } },
				},
			},
		});
		const nativeLink = path.join(runProfile, "antigravity-acp");
		assert.ok(fs.lstatSync(nativeLink).isSymbolicLink());
		assert.equal(fs.realpathSync.native(nativeLink), fs.realpathSync.native(nativeStore));
		if (process.platform !== "win32") {
			assert.equal(fs.statSync(runProfile).mode & 0o777, 0o700);
			assert.equal(fs.statSync(path.dirname(mcpConfigPath(runProfile))).mode & 0o777, 0o700);
			assert.equal(fs.statSync(mcpConfigPath(runProfile)).mode & 0o777, 0o600);
		}
	}
	assert.equal(fs.readFileSync(mcpConfigPath(profileDir), "utf8"), "{}");

	fs.rmSync(first, { recursive: true });
	assert.equal(fs.existsSync(first), false);
	assert.equal(fs.readFileSync(nativeSentinel, "utf8"), "existing native session");
	assert.equal(readMcpConfig(second).mcpServers.learnharness.serverUrl, secondBridge.url);
});

test("updates a resumed run's bridge URL and authorization", (t) => {
	const { root, profileDir } = fixture(t);
	const runDir = path.join(root, "resume-run");
	const runProfile = prepareAntigravityMcpProfile(profileDir, runDir, bridge(12345, "expired"), toolNames);
	const updated = bridge(12346, "current");
	assert.equal(prepareAntigravityMcpProfile(profileDir, runDir, updated, toolNames), runProfile);
	const config = readMcpConfig(runProfile).mcpServers.learnharness;
	assert.equal(config.serverUrl, updated.url);
	assert.deepEqual(config.headers, { Authorization: "Bearer current" });
});

test("copies CLI settings and links existing user skill directories", (t) => {
	const { root, profileDir } = fixture(t);
	const skillDirs = ["skills", path.join("config", "skills"), path.join("antigravity-cli", "skills")];
	for (const dir of skillDirs) fs.mkdirSync(path.join(profileDir, dir), { recursive: true });
	const settings = '{"plugins":{"swarm":{"enabled":true}}}';
	fs.writeFileSync(path.join(profileDir, "config", "config.json"), settings);

	const runProfile = prepareAntigravityMcpProfile(profileDir, path.join(root, "settings-run"), bridge(12345, "first"), toolNames);
	assert.equal(fs.readFileSync(path.join(runProfile, "config", "config.json"), "utf8"), settings);
	for (const dir of skillDirs) {
		assert.ok(fs.lstatSync(path.join(runProfile, dir)).isSymbolicLink());
		assert.equal(fs.realpathSync.native(path.join(runProfile, dir)), fs.realpathSync.native(path.join(profileDir, dir)));
	}
});

test("rejects an incorrect native ACP store link without replacing it", (t) => {
	const { root, profileDir } = fixture(t);
	const runDir = path.join(root, "run");
	const runProfile = path.join(runDir, "gemini");
	const wrongStore = path.join(root, "wrong-store");
	fs.mkdirSync(wrongStore);
	fs.mkdirSync(runProfile, { recursive: true });
	const link = path.join(runProfile, "antigravity-acp");
	fs.symlinkSync(wrongStore, link, process.platform === "win32" ? "junction" : "dir");

	assert.throws(
		() => prepareAntigravityMcpProfile(profileDir, runDir, bridge(12345, "first"), toolNames),
		/Invalid Antigravity profile link/,
	);
	assert.equal(fs.realpathSync.native(link), fs.realpathSync.native(wrongStore));
	assert.equal(fs.existsSync(mcpConfigPath(runProfile)), false);
});
