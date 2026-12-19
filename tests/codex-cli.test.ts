import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { normalizeContext, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import {
	hasLocalCodexOAuthFile,
	inspectCodexCliAuth,
	resolveCodexAccessToken,
	resolveCodexAuthPath,
} from "../src/agent/codex-cli/auth.ts";
import { CODEX_CLI_PROVIDER } from "../src/agent/codex-cli/constants.ts";
import { createCodexCliProvider, getCodexCliModels } from "../src/agent/codex-cli/provider.ts";
import { createCodexCliStreamFunction } from "../src/agent/codex-cli/stream.ts";
import { sanitizeUserSettings } from "../src/core/settings.ts";
import { codexCliStatusResponse } from "../src/server/codex-cli.ts";

function makeJwt(payload: Record<string, unknown>): string {
	const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
	const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
	return `${header}.${body}.sig`;
}

function makeTempDir(): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), "lh-codex-cli-"));
}

describe("Local Codex CLI OAuth provider (~/.codex/auth.json)", () => {
	it("resolves auth path with CODEX_HOME precedence and inspects non-secret metadata", () => {
		const home = path.join(os.tmpdir(), "fake-codex-home");
		assert.equal(resolveCodexAuthPath({ env: {}, homeDir: home }), path.join(home, ".codex", "auth.json"));
		assert.equal(resolveCodexAuthPath({ env: { CODEX_HOME: "/custom/codex" }, homeDir: home }), path.join("/custom/codex", "auth.json"));

		const dir = makeTempDir();
		try {
			const authFile = path.join(dir, "auth.json");
			assert.equal(hasLocalCodexOAuthFile({ authFile }), false);
			assert.equal(inspectCodexCliAuth(11, { authFile }).state, "not-found");

			const nowMs = 1_800_000_000_000;
			const validJwt = makeJwt({
				exp: Math.floor((nowMs + 3_600_000) / 1000),
				"https://api.openai.com/auth": {
					chatgpt_plan_type: "pro",
					chatgpt_account_id: "acct_test_123",
				},
			});
			const idJwt = makeJwt({ email: "learner@example.test" });
			fs.writeFileSync(authFile, JSON.stringify({
				auth_mode: "chatgpt",
				tokens: { access_token: validJwt, refresh_token: "rt_initial", id_token: idJwt },
			}));

			assert.equal(hasLocalCodexOAuthFile({ authFile }), true);
			const status = inspectCodexCliAuth(11, { authFile, now: () => nowMs });
			assert.deepEqual(status, {
				state: "ready",
				planType: "pro",
				email: "learner@example.test",
				expiresAt: Math.floor((nowMs + 3_600_000) / 1000) * 1000,
				modelCount: 11,
			});
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("returns valid access token without refreshing, and atomically refreshes & deduplicates when expired", async () => {
		const dir = makeTempDir();
		try {
			const authFile = path.join(dir, "auth.json");
			const nowMs = 1_800_000_000_000;
			const freshJwt = makeJwt({ exp: Math.floor((nowMs + 600_000) / 1000) });
			fs.writeFileSync(authFile, JSON.stringify({
				OPENAI_API_KEY: null,
				auth_mode: "chatgpt",
				tokens: { access_token: freshJwt, refresh_token: "rt_keep" },
			}));

			let fetchCalls = 0;
			const fakeFetch = (async () => {
				fetchCalls++;
				const rotatedJwt = makeJwt({
					exp: Math.floor((nowMs + 7_200_000) / 1000),
					"https://api.openai.com/auth": { chatgpt_account_id: "acct_rotated" },
				});
				return new Response(JSON.stringify({
					access_token: rotatedJwt,
					refresh_token: "rt_rotated",
				}), { status: 200, headers: { "Content-Type": "application/json" } });
			}) as typeof globalThis.fetch;

			const token1 = await resolveCodexAccessToken({ authFile, fetch: fakeFetch, now: () => nowMs });
			assert.equal(token1, freshJwt);
			assert.equal(fetchCalls, 0);

			const expiredJwt = makeJwt({ exp: Math.floor((nowMs - 10_000) / 1000) });
			fs.writeFileSync(authFile, JSON.stringify({
				OPENAI_API_KEY: null,
				auth_mode: "chatgpt",
				tokens: { access_token: expiredJwt, refresh_token: "rt_old" },
			}));

			const [r1, r2] = await Promise.all([
				resolveCodexAccessToken({ authFile, fetch: fakeFetch, now: () => nowMs }),
				resolveCodexAccessToken({ authFile, fetch: fakeFetch, now: () => nowMs }),
			]);
			assert.equal(fetchCalls, 1);
			assert.equal(r1, r2);
			assert.notEqual(r1, expiredJwt);

			const persisted = JSON.parse(fs.readFileSync(authFile, "utf8")) as {
				OPENAI_API_KEY: null;
				tokens: { access_token: string; refresh_token: string; account_id: string };
			};
			assert.equal(persisted.OPENAI_API_KEY, null);
			assert.equal(persisted.tokens.access_token, r1);
			assert.equal(persisted.tokens.refresh_token, "rt_rotated");
			assert.equal(persisted.tokens.account_id, "acct_rotated");
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("exposes builtin Codex models with zero subscription cost and retries once on 401 before visible deltas", async () => {
		const models = getCodexCliModels();
		assert.ok(models.length > 0, "builtin openai-codex models must be exposed");
		const sample = models[0]!;
		assert.equal(sample.provider, CODEX_CLI_PROVIDER);
		assert.equal(sample.cost.input, 0);

		const provider = createCodexCliProvider(createCodexCliStreamFunction());
		assert.equal(provider.id, CODEX_CLI_PROVIDER);

		const seenTokens: string[] = [];
		const seenProviders: string[] = [];
		let attempt = 0;
		const streamFn = createCodexCliStreamFunction({
			resolveToken: async (opts) => (opts?.forceRefresh ? "tok_refreshed" : "tok_stale"),
			streamTransport: ((model: Model<"openai-codex-responses">, _ctx: unknown, opts?: { apiKey?: string }) => {
				attempt++;
				seenProviders.push(model.provider);
				seenTokens.push(String(opts?.apiKey));
				const s = new AssistantMessageEventStream();
				queueMicrotask(() => {
					if (attempt === 1) {
						const errMsg: AssistantMessage = {
							role: "assistant",
							api: "openai-codex-responses",
							provider: "openai-codex",
							model: model.id,
							content: [],
							stopReason: "error",
							errorMessage: "401 Unauthorized: token expired",
							timestamp: Date.now(),
							usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
						};
						s.push({ type: "error", reason: "error", error: errMsg });
						s.end();
						return;
					}
					const okMsg: AssistantMessage = {
						role: "assistant",
						api: "openai-codex-responses",
						provider: "openai-codex",
						model: model.id,
						content: [{ type: "text", text: "Hello from Codex CLI OAuth" }],
						stopReason: "stop",
						timestamp: Date.now(),
						usage: {
							input: 100, output: 20, cacheRead: 10, cacheWrite: 0, totalTokens: 130,
							cost: { input: 0.5, output: 0.5, cacheRead: 0.1, cacheWrite: 0, total: 1.1 },
						},
					};
					s.push({ type: "done", reason: "stop", message: okMsg });
					s.end();
				});
				return s;
			}) as NonNullable<Parameters<typeof createCodexCliStreamFunction>[0]>["streamTransport"],
		});

		const ctx = normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: 1 }] });
		const res = await streamFn(sample as Model<typeof sample.api>, ctx, {}).result();
		assert.equal(res.stopReason, "stop");
		assert.equal(res.provider, CODEX_CLI_PROVIDER);
		assert.equal(res.usage.totalTokens, 130);
		assert.equal(res.usage.cost.total, 0);
		assert.deepEqual(seenProviders, ["openai-codex", "openai-codex"]);
		assert.deepEqual(seenTokens, ["tok_stale", "tok_refreshed"]);
	});

	it("enforces same-origin HTTP guards on GET /api/codex-cli and sanitizes settings", async () => {
		assert.deepEqual(sanitizeUserSettings({ version: 1, codexCli: { enabled: true } })?.codexCli, { enabled: true });
		assert.deepEqual(sanitizeUserSettings({ version: 1, codexCli: { enabled: "yes" } })?.codexCli, {});

		const badGet = await codexCliStatusResponse(
			new Request("http://127.0.0.1:3000/api/codex-cli", {
				headers: { origin: "https://evil.invalid", "x-learnharness-codex-cli": "1" },
			}),
			() => assert.fail("unauthorized request must not inspect auth file"),
			() => true,
		);
		assert.equal(badGet.status, 403);

		const disabledGet = await codexCliStatusResponse(
			new Request("http://127.0.0.1:3000/api/codex-cli", {
				headers: { origin: "http://127.0.0.1:3000", "x-learnharness-codex-cli": "1" },
			}),
			() => assert.fail("disabled provider must not inspect auth file"),
			() => false,
		);
		assert.equal(disabledGet.status, 403);

		const getRes = await codexCliStatusResponse(
			new Request("http://127.0.0.1:3000/api/codex-cli", {
				headers: { origin: "http://127.0.0.1:3000", "x-learnharness-codex-cli": "1" },
			}),
			() => ({ state: "ready", planType: "pro", email: "a@b.test", expiresAt: 1234567890000, modelCount: 11 }),
			() => true,
		);
		assert.equal(getRes.status, 200);
		const body = await getRes.json() as { state: string; planType: string; modelCount: number };
		assert.equal(body.state, "ready");
		assert.equal(body.planType, "pro");
		assert.equal(body.modelCount, 11);
	});
});
