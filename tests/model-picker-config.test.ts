import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import {
	badgeLetterFromName,
	formatAccountProvider,
	isAntigravityProvider,
	isChatGPTPlan,
	isChatGPTProvider,
	isClaudeCodeProvider,
	isModelHidden,
	isModelVisible,
	parseAccountProvider,
	sanitizeModelPickerConfig,
	shortModelLabel,
	slugifyAccountId,
	sortModelsByOrder,
	subscriptionLabel,
	toggleFavorite,
} from "../src/core/index.ts";
import { createModelPickerConfigStore } from "../src/store/model-picker-config.ts";
import { createClaudeCodeProvider } from "../src/agent/claude-code/provider.ts";
import { createClaudeCodeStreamFunction } from "../src/agent/claude-code/stream.ts";
import { toPiModel } from "../src/agent/antigravity/models.ts";
import { AntigravityRuntime, resolveAntigravityProfile } from "../src/agent/antigravity/runtime.ts";

describe("model-picker-config pure helpers", () => {
	it("parses and formats account-scoped provider IDs without colons", () => {
		assert.deepEqual(parseAccountProvider("claude-code"), { base: "claude-code" });
		assert.deepEqual(parseAccountProvider("claude-code@gmail"), { base: "claude-code", accountId: "gmail" });
		assert.deepEqual(parseAccountProvider("chatgpt@acc-123"), { base: "chatgpt", accountId: "acc-123" });
		assert.equal(formatAccountProvider("antigravity", "default"), "antigravity");
		assert.equal(formatAccountProvider("antigravity", "personal"), "antigravity@personal");
		assert.equal(isClaudeCodeProvider("claude-code@gmail"), true);
		assert.equal(isAntigravityProvider("antigravity@work"), true);
		assert.equal(isChatGPTProvider("chatgpt@acc-1"), true);
		assert.equal(isChatGPTPlan("chatgpt@acc-1:gpt-5"), true);
		assert.equal(subscriptionLabel("chatgpt@acc-1:gpt-5"), "ChatGPT");
	});

	it("uses hiddenModels as a denylist so newly released models appear automatically", () => {
		const config = sanitizeModelPickerConfig({
			hiddenModels: { openai: ["gpt-4o-mini"] },
		});
		assert.equal(isModelHidden(config, "openai", "gpt-4o-mini"), true);
		assert.equal(isModelVisible(config, "openai", "gpt-4o-mini"), false);
		assert.equal(isModelVisible(config, "openai", "gpt-6-new-release"), true);
		assert.equal(isModelVisible(config, "anthropic", "claude-opus-4"), true);
	});

	it("orders models by custom modelOrder and appends new/unordered models", () => {
		const models = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "new-d" }];
		const sorted = sortModelsByOrder(models, ["c", "a"]);
		assert.deepEqual(
			sorted.map((m) => m.id),
			["c", "a", "b", "new-d"],
		);
	});

	it("derives badge letter directly from account display name and sanitizes unified accounts", () => {
		assert.equal(badgeLetterFromName("Personal"), "P");
		assert.equal(badgeLetterFromName("neon@gmail.com"), "N");
		assert.equal(slugifyAccountId("My Work Account", ["my-work-account"]), "my-work-account-2");
		assert.equal(shortModelLabel("gemini-4-neon", "Gemini 4 Neon"), "4 Neon");
		assert.equal(shortModelLabel("opus", "Claude Opus 4.6"), "Opus 4.6");

		const sanitized = sanitizeModelPickerConfig({
			favorites: [
				{ provider: "antigravity@personal", id: "gemini-4-neon" },
				{ provider: "antigravity@personal", id: "gemini-4-neon" }, // deduped
				{ provider: "bad:colon", id: "x" }, // rejected
			],
			hiddenModels: { openrouter: ["m1", "m1", ""], empty: [] },
			modelOrder: { "claude-code": ["opus", "sonnet"] },
			accounts: [
				{
					id: "gmail",
					provider: "claude-code",
					name: "Gmail",
					accentColor: "purple",
					enabled: true,
					settings: { configDir: "~/.claude-gmail" },
				},
				{
					id: "broken-no-dir",
					provider: "claude-code",
					name: "Missing Dir",
					accentColor: "blue",
					enabled: true,
					settings: {},
				},
				{
					id: "personal",
					provider: "antigravity",
					name: "Personal",
					accentColor: "amber",
					enabled: true,
					settings: { appDataDir: "/tmp/ag-personal", models: [{ id: "g4", name: "Gemini 4", levels: ["low", "high"] }] },
				},
				{
					id: "default",
					provider: "antigravity",
					name: "Neon",
					accentColor: "purple",
					enabled: true,
					settings: {},
				},
			],
		});

		assert.equal(sanitized.favorites.length, 1);
		assert.deepEqual(sanitized.hiddenModels, { openrouter: ["m1"] });
		assert.deepEqual(sanitized.modelOrder, { "claude-code": ["opus", "sonnet"] });
		assert.deepEqual(
			sanitized.accounts.map((a) => `${a.provider}:${a.id}:${a.name}:${a.accentColor}`),
			[
				"claude-code:gmail:Gmail:purple",
				"antigravity:personal:Personal:amber",
				"antigravity:default:Neon:purple",
			],
		);
		assert.deepEqual(toggleFavorite(sanitized.favorites, "antigravity@personal", "gemini-4-neon"), []);
	});
});

describe("model-picker config store & multi-account runtimes", () => {
	const tmpDirs: string[] = [];
	afterEach(() => {
		for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
	});

	it("persists and reloads config atomically", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-picker-store-"));
		tmpDirs.push(dir);
		const file = path.join(dir, "model-picker.json");
		const store = createModelPickerConfigStore(file);

		assert.deepEqual(store.read().accounts, []);
		store.update({
			favorites: [{ provider: "claude-code@gmail", id: "opus" }],
			hiddenModels: { openrouter: ["slow-model"] },
			modelOrder: { "claude-code@gmail": ["sonnet", "opus"] },
			accounts: [
				{
					id: "gmail",
					provider: "claude-code",
					name: "Gmail",
					accentColor: "purple",
					enabled: true,
					settings: { configDir: "/tmp/claude-gmail" },
				},
			],
		});
		const reloaded = createModelPickerConfigStore(file).read();
		assert.deepEqual(reloaded.favorites, [{ provider: "claude-code@gmail", id: "opus" }]);
		assert.deepEqual(reloaded.hiddenModels, { openrouter: ["slow-model"] });
		assert.deepEqual(reloaded.modelOrder, { "claude-code@gmail": ["sonnet", "opus"] });
		assert.equal(reloaded.accounts[0]?.settings.configDir, "/tmp/claude-gmail");
	});

	it("passes CLAUDE_CONFIG_DIR when streaming for a custom Claude Code account", async () => {
		let capturedEnv: NodeJS.ProcessEnv | undefined;
		const streamFn = createClaudeCodeStreamFunction(
			async (_args, options) => {
				capturedEnv = options.env;
				return null;
			},
			{ configDir: "/tmp/custom-claude-profile" },
		);
		const provider = createClaudeCodeProvider(streamFn, "claude-code@gmail", "Claude Code (Gmail)");
		const opus = provider.getModels().find((m) => m.id === "opus")!;
		assert.equal(opus.provider, "claude-code@gmail");
		const stream = streamFn(opus, { messages: [{ role: "user", content: "hi", timestamp: Date.now() }] } as Parameters<typeof streamFn>[1]);
		for await (const _event of stream) {
			// drain until error (null child)
		}
		assert.equal(capturedEnv?.CLAUDE_CONFIG_DIR, "/tmp/custom-claude-profile");
	});

	it("passes --gemini-dir + relative --app-data-dir and file storage env when spawning an isolated Antigravity account", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ag-acc-"));
		tmpDirs.push(dir);
		const profileDir = path.join(dir, "profile-p");
		let capturedArgs: readonly string[] | undefined;
		let capturedEnv: NodeJS.ProcessEnv | undefined;
		const runtime = new AntigravityRuntime({
			appDataDir: profileDir,
			tempBase: path.join(dir, "tmp"),
			launch: (args, opts) => {
				capturedArgs = args;
				capturedEnv = opts.env;
				return null;
			},
		});
		await assert.rejects(() => runtime.connect());
		assert.deepEqual(capturedArgs, ["acp", "--sandbox", "--gemini-dir", profileDir, "--app-data-dir", "antigravity-acp"]);
		assert.equal(capturedEnv?.GEMINI_HOME, profileDir);
		assert.equal(capturedEnv?.AGY_ACP_FORCE_FILE_STORAGE, "1");
		assert.equal(capturedEnv?.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, "1");
		assert.equal(fs.statSync(path.join(profileDir, "antigravity-acp")).isDirectory(), true);

		// Pointing directly at an inner `antigravity-acp` folder splits parent + subdir name.
		assert.deepEqual(resolveAntigravityProfile(path.join(profileDir, "antigravity-acp")), {
			geminiDir: profileDir,
			appDataDirName: "antigravity-acp",
		});

		// Existing `antigravity-cli/acp_token.json` profile keeps `antigravity-cli`.
		const cliProfile = path.join(dir, "profile-cli");
		fs.mkdirSync(path.join(cliProfile, "antigravity-cli"), { recursive: true });
		fs.writeFileSync(path.join(cliProfile, "antigravity-cli", "acp_token.json"), "{}");
		assert.deepEqual(resolveAntigravityProfile(cliProfile), {
			geminiDir: cliProfile,
			appDataDirName: "antigravity-cli",
		});

		const model = toPiModel({ id: "gemini-4-neon", name: "Gemini 4 Neon", levels: ["low", "high"] }, "antigravity@personal");
		assert.equal(model.provider, "antigravity@personal");
	});
});
