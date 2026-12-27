/**
 * The keys composition (auth-keys wave, 2026-09-19): env-reflecting store +
 * env-wins precedence + the masked status view. Owner decisions pinned:
 *  - real env always wins; a PUT to an env-owned var persists to the file
 *    but never overwrites the env copy (status reports shadowedByEnv);
 *  - saves/deletes take effect immediately (file + process.env together);
 *  - unknown file vars are preserved and surfaced, never editable.
 *
 * LH_AUTH_FILE redirects to a fresh tmp dir BEFORE the imports (the seam is
 * module-load bound); the \"real env\" var is set before src/server/keys.ts
 * first loads so the boot snapshot treats it as real environment. All
 * values here are throwaway test strings — never real secrets.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { externalCliEnv } from "../src/core/auth-env.ts";

// THIS PROCESS'S ENV IS THE TEST SUBJECT — strip any inherited catalog vars
// (a developer shell may export REAL keys; tests use throwaway values only,
// never real secrets). The strip affects only this disposable child process.
for (const varName of [
	"OPENROUTER_API_KEY",
	"DEEPGRAM_API_KEY",
	"TAVILY_API_KEY",
	"BRAVE_API_KEY",
	"EXA_API_KEY",
	"FIRECRAWL_API_KEY",
	"OLLAMA_API_KEY",
	"DEEPSEEK_SEARCH_API_KEY",
	"DEEPSEEK_API_KEY",
	"GOOGLE_SEARCH_API_KEY",
	"GOOGLE_CSE_ID",
	"OPENAI_API_KEY",
	"ANTHROPIC_API_KEY",
	"ANTHROPIC_AUTH_TOKEN",
	"ANTHROPIC_OAUTH_TOKEN",
	"FUTURE_PLANS_TOKEN",
	...Object.keys(process.env).filter((name) => name.startsWith("QWEN_TOKEN_PLAN_")),
]) {
	delete process.env[varName];
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "lh-server-keys-"));
const AUTH_DIR = path.join(TMP, "credentials");
fs.mkdirSync(AUTH_DIR);
const AUTH = path.join(AUTH_DIR, "auth.json");
process.env.LH_AUTH_FILE = AUTH;
// The route test below imports the server barrel; keep its data dir here too.
process.env.LH_DATA_DIR = TMP;

// The file BEFORE first boot: a shadowed OpenRouter (env will differ) + an
// unknown var that must survive every write and surface as a generic row.
fs.writeFileSync(
	AUTH,
	JSON.stringify({
		OPENROUTER_API_KEY: "sk-or-v1-filefilefile",
		FUTURE_PLANS_TOKEN: "opaque-plans-token",
		QWEN_TOKEN_PLAN_API_KEY: "scratch-region-global",
		QWEN_TOKEN_PLAN_CN_API_KEY: "scratch-region-china",
	}),
);
// Real env (set BEFORE the module's first import → boot snapshots it):
process.env.OPENROUTER_API_KEY = "sk-or-v1-envvalue99";

// Import AFTER env setup — module init runs the boot fill-gap + snapshot.
const { deleteKey, initAuthEnv, keyStatuses, keyValue, resolveKeyStatuses, saveKey, isWritableAuthKey, providerKeyPresent } = await import(
	"../src/server/keys.ts"
);
const { authStore } = await import("../src/store/auth.ts");
const { catalogProviders } = await import("../src/server/model-catalog.ts");
const { piEngineForSpec, piModels } = await import("../src/agent/models.ts");
const { normalizeContext } = await import("@earendil-works/pi-ai");

const ENV_OWNED = "sk-or-v1-envvalue99";

after(() => {
	delete process.env.OPENROUTER_API_KEY;
	delete process.env.DEEPGRAM_API_KEY;
	delete process.env.OPENAI_API_KEY;
	delete process.env.TAVILY_API_KEY;
	fs.rmSync(TMP, { recursive: true, force: true });
});

describe("boot fill-gap + precedence", () => {
	it("env-owned var: env wins, shadow reported, file copy kept", () => {
		const row = keyStatuses().find((s) => s.id === "OPENROUTER_API_KEY")!;
		assert.equal(row.source, "env");
		assert.ok(row.shadowedByEnv, "file value differs from the env value");
		assert.equal(row.masked, `…${ENV_OWNED.slice(-4)} (${ENV_OWNED.length} chars)`);
		assert.equal(authStore.authVars().OPENROUTER_API_KEY, "sk-or-v1-filefilefile", "file copy untouched");
		assert.equal(externalCliEnv().OPENROUTER_API_KEY, ENV_OWNED, "external CLIs retain launch-env ownership");
	});

	it("external CLIs exclude DeepSeek Search credentials injected from storage", () => {
		assert.ok(saveKey("DEEPSEEK_SEARCH_API_KEY", "fake-search-only").ok);
		try {
			assert.equal(process.env.DEEPSEEK_SEARCH_API_KEY, "fake-search-only");
			assert.equal(externalCliEnv().DEEPSEEK_SEARCH_API_KEY, undefined);
		} finally {
			deleteKey("DEEPSEEK_SEARCH_API_KEY");
		}
	});

	it("external CLIs never receive the desktop API capability", () => {
		const env = externalCliEnv({ ...process.env, PATH: "/usr/bin", LH_DESKTOP_SERVER: "1", LH_DESKTOP_API_SECRET: "d".repeat(64) });
		assert.equal(env.LH_DESKTOP_API_SECRET, undefined);
		assert.equal(env.LH_DESKTOP_SERVER, undefined);
		assert.equal(env.PATH, "/usr/bin", "ordinary launch env is kept");
	});

	it("unknown file var: fill-gapped into env, surfaced as a generic row", () => {
		assert.equal(process.env.FUTURE_PLANS_TOKEN, "opaque-plans-token", "reflected at boot");
		assert.equal(externalCliEnv().FUTURE_PLANS_TOKEN, undefined, "external CLIs exclude unknown file-only injections too");
		const row = keyStatuses().find((s) => s.id === "FUTURE_PLANS_TOKEN")!;
		assert.equal(row.info, null, "no curated form");
		assert.equal(row.source, "file");
		assert.ok(row.present);
	});

	it("legacy Qwen regional keys still work and a plan key takes precedence on its own route", async () => {
		const regions = [
			{ regional: "QWEN_TOKEN_PLAN_API_KEY", specific: "QWEN_TOKEN_PLAN_TEAM_API_KEY", team: "qwen-token-plan", individual: "qwen-token-plan-individual", original: "scratch-region-global" },
			{ regional: "QWEN_TOKEN_PLAN_CN_API_KEY", specific: "QWEN_TOKEN_PLAN_TEAM_CN_API_KEY", team: "qwen-token-plan-cn", individual: "qwen-token-plan-individual-cn", original: "scratch-region-china" },
		];
		async function checkWire(provider: string, expected: string) {
			const model = piModels().getModels(provider)[0]!;
			const engine = piEngineForSpec({ provider, id: model.id });
			const requests: Request[] = [];
			await engine.streamFn(engine.model, normalizeContext({ messages: [{ role: "user", content: "offline", timestamp: 1 }] }), {
				fetch: async (input, init) => {
					requests.push(new Request(input, init));
					return new Response("{}", { status: 400, headers: { "content-type": "application/json" } });
				},
			}).result();
			assert.equal(requests.length, 1);
			assert.equal(requests[0]!.url, `${model.baseUrl}/chat/completions`);
			assert.equal(requests[0]!.headers.get("authorization"), `Bearer ${expected}`);
		}
		for (const { regional, specific, team, individual, original } of regions) {
			assert.equal(process.env[regional], original, "legacy file values reflect at boot without migrating");
			assert.equal(process.env[specific], undefined);
			assert.equal(keyStatuses().find((row) => row.id === regional)?.source, "file");
			for (const id of [team, individual]) {
				assert.equal(providerKeyPresent(id), true);
				assert.equal(catalogProviders().find((row) => row.id === id)?.keyPresent, true);
				await checkWire(id, original);
			}
			try {
				assert.ok(saveKey(regional, "scratch-region-edited").ok);
				assert.ok(saveKey(specific, "scratch-team-specific").ok);
				await checkWire(team, "scratch-team-specific");
				await checkWire(individual, "scratch-region-edited");
			} finally {
				deleteKey(specific);
				saveKey(regional, original);
			}
		}
	});

	it("absent curated keys: not present, source none", () => {
		const row = keyStatuses().find((s) => s.id === "DEEPGRAM_API_KEY")!;
		assert.ok(!row.present);
		assert.equal(row.source, "none");
		assert.equal(row.masked, null);
		assert.ok(row.info, "catalog metadata still present for the page form");
	});

	it("keyValue resolves env-first", () => {
		assert.equal(keyValue("OPENROUTER_API_KEY"), ENV_OWNED);
		assert.equal(keyValue("FUTURE_PLANS_TOKEN"), "opaque-plans-token");
		assert.equal(keyValue("DEEPGRAM_API_KEY"), undefined);
	});
});

describe("saveKey / deleteKey (immediate effect, no restart)", () => {
	it("save reflects into env + file (fill-gap set)", () => {
		const value = "d".repeat(40); // throwaway, ≥ Deepgram floor
		const r = saveKey("DEEPGRAM_API_KEY", value);
		assert.ok(r.ok);
		assert.equal(process.env.DEEPGRAM_API_KEY, value, "env updated immediately");
		assert.equal(externalCliEnv().DEEPGRAM_API_KEY, undefined);
		assert.equal(authStore.authVars().DEEPGRAM_API_KEY, value, "file updated");
		assert.equal(r.status.source, "file", "the reflected copy is the store's — the file is its origin of truth");
		assert.ok(!r.status.shadowedByEnv);
	});

	it("save to an env-owned var: file updated, env NOT overwritten, shadow reported", () => {
		const r = saveKey("OPENROUTER_API_KEY", "sk-or-v1-newvalue12345");
		assert.ok(r.ok);
		assert.equal(process.env.OPENROUTER_API_KEY, ENV_OWNED, "real env untouched");
		assert.equal(externalCliEnv().OPENROUTER_API_KEY, ENV_OWNED, "saving a shadowed key cannot remove real env ownership");
		assert.equal(authStore.authVars().OPENROUTER_API_KEY, "sk-or-v1-newvalue12345", "file updated for later");
		assert.ok(r.status.shadowedByEnv);
	});

	it("bad shape: rejected, nothing stored or reflected", () => {
		const before = JSON.stringify(authStore.authVars());
		const r = saveKey("DEEPGRAM_API_KEY", "short");
		assert.ok(!r.ok);
		if (!r.ok) assert.match(r.error, /at least 20/);
		assert.equal(JSON.stringify(authStore.authVars()), before);
		assert.equal(process.env.DEEPGRAM_API_KEY, "d".repeat(40));
	});

	it("unknown id: rejected with the supported list", () => {
		const r = saveKey("FUTURE_PLANS_TOKEN", "anything-at-all-here");
		assert.ok(!r.ok);
		if (!r.ok) assert.match(r.error, /FUTURE_PLANS_TOKEN/);
	});

	it("delete removes env + file for fill-gap vars", () => {
		const row = deleteKey("DEEPGRAM_API_KEY");
		assert.ok(!row.present);
		assert.equal(process.env.DEEPGRAM_API_KEY, undefined, "env copy was ours — removed");
		assert.ok(!("DEEPGRAM_API_KEY" in authStore.authVars()));
	});

	it("delete of an env-owned var: file copy gone, env remains (env wins)", () => {
		const row = deleteKey("OPENROUTER_API_KEY");
		assert.equal(row.source, "env");
		assert.ok(row.present, "still live from the real env");
		assert.ok(!row.shadowedByEnv, "nothing left in the file to shadow");
		assert.equal(process.env.OPENROUTER_API_KEY, ENV_OWNED);
	});

	it("re-running initAuthEnv is idempotent — deleted vars never resurrect", () => {
		initAuthEnv();
		assert.equal(process.env.DEEPGRAM_API_KEY, undefined, "file entry gone → no re-fill");
	});

	describe("model-provider keys (provider-keys interlude)", () => {
		it("absent provider keys do NOT spam status rows — the dropdown is discovery", () => {
			const rows = keyStatuses().map((s) => s.id);
			assert.ok(!rows.includes("OPENAI_API_KEY"), "never saved → no row");
			assert.ok(!rows.includes("ZAI_API_KEY"));
		});

		it("save via provider env var: generic guard, reflected immediately", () => {
			const value = "sk-throwaway-openai-0123456789"; // never a real secret
			const r = saveKey("OPENAI_API_KEY", value);
			assert.ok(r.ok);
			assert.equal(process.env.OPENAI_API_KEY, value, "env updated immediately");
			assert.equal(authStore.authVars().OPENAI_API_KEY, value, "file updated");
			const row = keyStatuses().find((s) => s.id === "OPENAI_API_KEY")!;
			assert.ok(row.present);
			assert.equal(row.source, "file", "fill-gap reflection — origin is the store");
		});

		it("provider truncations/whitespace are 400s (paste hygiene only)", () => {
			assert.ok(!saveKey("OPENAI_API_KEY", "short").ok);
			assert.ok(!saveKey("OPENAI_API_KEY", "has whitespace now").ok);
			// no family check anymore — any ≥12-char token passes
			assert.ok(saveKey("OPENROUTER_API_KEY", "not-sk-or-but-12chars").ok);
		});

		it("isWritableAuthKey: curated ∪ provider env vars; unknown stays unwritable", () => {
			assert.ok(isWritableAuthKey("DEEPGRAM_API_KEY"));
			assert.ok(isWritableAuthKey("OPENROUTER_API_KEY"));
			assert.ok(isWritableAuthKey("OPENAI_API_KEY"));
			assert.ok(!isWritableAuthKey("FUTURE_PLANS_TOKEN"));
			assert.ok(!isWritableAuthKey("ANTHROPIC_AUTH_TOKEN"), "anthropic alternates stay env-only");
			assert.ok(!isWritableAuthKey("ANTHROPIC_OAUTH_TOKEN"), "anthropic oauth stays env-only");
		});

		it("delete of a provider key: env + file both cleared", () => {
			deleteKey("OPENAI_API_KEY");
			assert.equal(process.env.OPENAI_API_KEY, undefined);
			assert.ok(!("OPENAI_API_KEY" in authStore.authVars()));
			// cleanup the openrouter save from the guard test too
			deleteKey("OPENROUTER_API_KEY");
			assert.ok(!("OPENROUTER_API_KEY" in authStore.authVars()));
		});
	});
});

describe("resolveKeyStatuses (pure projection)", () => {
	it("same value in env and file is NOT shadowed (redundant, not misleading)", () => {
		const row = resolveKeyStatuses(
			{ BRAVE_API_KEY: "BSA-same-value-throwaway-01234" },
			{ BRAVE_API_KEY: "BSA-same-value-throwaway-01234" },
			new Set(["BRAVE_API_KEY"]),
		).find((s) => s.id === "BRAVE_API_KEY")!;
		assert.ok(row, "the curated id is always in the projection");
		assert.equal(row.source, "env");
		assert.ok(!row.shadowedByEnv, "same value both places: redundant, not shadowed");
	});

	it("surfaces non-empty ANTHROPIC_AUTH_TOKEN/OAUTH_TOKEN as env rows and shadows file-backed ANTHROPIC_API_KEY", () => {
		for (const tokenVar of ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_OAUTH_TOKEN"] as const) {
			const rows = resolveKeyStatuses(
				{ ANTHROPIC_API_KEY: "sk-ant-file-key-012345" },
				{ ANTHROPIC_API_KEY: "sk-ant-file-key-012345", [tokenVar]: "tok-ant-env-value-9999" },
				new Set([tokenVar]),
				new Set(["ANTHROPIC_API_KEY"]),
			);
			const tokenRow = rows.find((s) => s.id === tokenVar);
			assert.ok(tokenRow, `${tokenVar} must appear as an env status row`);
			assert.equal(tokenRow.source, "env");
			assert.equal(tokenRow.present, true);
			assert.equal(tokenRow.shadowedByEnv, false);
			const apiRow = rows.find((s) => s.id === "ANTHROPIC_API_KEY");
			assert.ok(apiRow);
			assert.equal(apiRow.source, "file");
			assert.equal(apiRow.shadowedByEnv, true, `${tokenVar} has higher precedence than file ANTHROPIC_API_KEY`);
		}
	});

	it("ignores empty/whitespace ANTHROPIC_AUTH_TOKEN/OAUTH_TOKEN and never surfaces hand-edited file entries", () => {
		const rows = resolveKeyStatuses(
			{ ANTHROPIC_API_KEY: "sk-ant-file-key-012345", ANTHROPIC_AUTH_TOKEN: "hand-edited-file-token" },
			{ ANTHROPIC_API_KEY: "sk-ant-file-key-012345", ANTHROPIC_AUTH_TOKEN: "   ", ANTHROPIC_OAUTH_TOKEN: "" },
			new Set(["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_OAUTH_TOKEN"]),
			new Set(["ANTHROPIC_API_KEY"]),
		);
		assert.equal(rows.some((s) => s.id === "ANTHROPIC_AUTH_TOKEN"), false);
		assert.equal(rows.some((s) => s.id === "ANTHROPIC_OAUTH_TOKEN"), false);
		const apiRow = rows.find((s) => s.id === "ANTHROPIC_API_KEY")!;
		assert.equal(apiRow.shadowedByEnv, false);
	});

	it("providerKeyPresent recognizes non-empty Anthropic env-only tokens and ignores empty/whitespace values", () => {
		assert.equal(providerKeyPresent("anthropic"), false);
		try {
			process.env.ANTHROPIC_AUTH_TOKEN = "   ";
			assert.equal(providerKeyPresent("anthropic"), false);
			process.env.ANTHROPIC_AUTH_TOKEN = "tok-ant-live-012345";
			assert.equal(providerKeyPresent("anthropic"), true);
			delete process.env.ANTHROPIC_AUTH_TOKEN;
			process.env.ANTHROPIC_OAUTH_TOKEN = "oauth-ant-live-012345";
			assert.equal(providerKeyPresent("anthropic"), true);
		} finally {
			delete process.env.ANTHROPIC_AUTH_TOKEN;
			delete process.env.ANTHROPIC_OAUTH_TOKEN;
		}
	});

	it("initAuthEnv never reflects hand-edited env-only Anthropic tokens from auth.json into process.env", () => {
		const beforeRaw = fs.readFileSync(AUTH, "utf8");
		try {
			const vars = JSON.parse(beforeRaw) as Record<string, string>;
			fs.writeFileSync(AUTH, JSON.stringify({ ...vars, ANTHROPIC_AUTH_TOKEN: "file-should-not-leak", ANTHROPIC_OAUTH_TOKEN: "file-oauth-should-not-leak" }));
			initAuthEnv();
			assert.equal(process.env.ANTHROPIC_AUTH_TOKEN, undefined);
			assert.equal(process.env.ANTHROPIC_OAUTH_TOKEN, undefined);
			assert.equal(keyValue("ANTHROPIC_AUTH_TOKEN"), undefined);
		} finally {
			delete process.env.ANTHROPIC_AUTH_TOKEN;
			delete process.env.ANTHROPIC_OAUTH_TOKEN;
			fs.writeFileSync(AUTH, beforeRaw);
		}
	});
});

// Issue #523: one typo in auth.json must not let a save wipe the other keys.
describe("corrupt auth.json: saves and deletes fail, nothing changes", () => {
	const value = "d".repeat(40); // throwaway, ≥ Deepgram floor
	const repaired = JSON.stringify({ DEEPGRAM_API_KEY: value, FUTURE_PLANS_TOKEN: "opaque-plans-token" });
	const damaged = '{\n\t"DEEPGRAM_API_KEY": "' + value + '",\n\t"FUTURE_PLANS_TOKEN": "opaque-plans-token",\n}\n';
	const params = (id: string) => ({ params: Promise.resolve({ id }) });
	const putRequest = () => new Request("http://localhost/api/keys/TAVILY_API_KEY", { method: "PUT", body: JSON.stringify({ value: "tvly-throwaway-0123456789" }) });
	const deleteRequest = () => new Request("http://localhost/api/keys/DEEPGRAM_API_KEY", { method: "DELETE" });

	it("saveKey / deleteKey throw; file bytes and env copy are kept", () => {
		fs.writeFileSync(AUTH, repaired);
		assert.ok(saveKey("DEEPGRAM_API_KEY", value).ok);
		fs.writeFileSync(AUTH, damaged);
		assert.throws(() => saveKey("TAVILY_API_KEY", "tvly-throwaway-0123456789"), /storage unavailable/);
		assert.equal(process.env.TAVILY_API_KEY, undefined, "a failed save is not reflected");
		assert.throws(() => deleteKey("DEEPGRAM_API_KEY"), /storage unavailable/);
		assert.equal(process.env.DEEPGRAM_API_KEY, value, "a failed delete keeps the live key");
		assert.equal(fs.readFileSync(AUTH, "utf8"), damaged);
	});

	it("PUT / DELETE /api/keys/:id answer 500 and succeed on retry after repair", async () => {
		const route = await import("../app/api/keys/[id]/route.ts");
		fs.writeFileSync(AUTH, repaired);
		assert.ok(saveKey("DEEPGRAM_API_KEY", value).ok);
		fs.writeFileSync(AUTH, damaged);
		const put = await route.PUT(putRequest(), params("TAVILY_API_KEY"));
		assert.equal(put.status, 500);
		assert.deepEqual(await put.json(), { error: "Authorization storage is unavailable. No changes were saved." });
		const del = await route.DELETE(deleteRequest(), params("DEEPGRAM_API_KEY"));
		assert.equal(del.status, 500);
		assert.deepEqual(await del.json(), { error: "Authorization storage is unavailable. No changes were saved." });
		assert.equal(fs.readFileSync(AUTH, "utf8"), damaged);
		assert.equal(process.env.DEEPGRAM_API_KEY, value);
		assert.equal(process.env.TAVILY_API_KEY, undefined);

		fs.writeFileSync(AUTH, repaired);
		assert.equal((await route.PUT(putRequest(), params("TAVILY_API_KEY"))).status, 200);
		assert.equal((await route.DELETE(deleteRequest(), params("DEEPGRAM_API_KEY"))).status, 200);
		assert.equal(process.env.DEEPGRAM_API_KEY, undefined);
		assert.equal(process.env.TAVILY_API_KEY, "tvly-throwaway-0123456789");
		assert.deepEqual(authStore.authVars(), { FUTURE_PLANS_TOKEN: "opaque-plans-token", TAVILY_API_KEY: "tvly-throwaway-0123456789" });
		deleteKey("TAVILY_API_KEY");
	});

	it("failed atomic replacement returns the same nonsecret error before changing live keys", async (t) => {
		const route = await import("../app/api/keys/[id]/route.ts");
		fs.writeFileSync(AUTH, repaired);
		assert.ok(saveKey("DEEPGRAM_API_KEY", value).ok);
		const before = fs.readFileSync(AUTH, "utf8");
		t.mock.method(fs, "renameSync", () => { throw Object.assign(new Error("fixture private path"), { code: "EIO" }); });
		for (const response of [await route.PUT(putRequest(), params("TAVILY_API_KEY")), await route.DELETE(deleteRequest(), params("DEEPGRAM_API_KEY"))]) {
			assert.equal(response.status, 500);
			assert.deepEqual(await response.json(), { error: "Authorization storage is unavailable. No changes were saved." });
		}
		t.mock.restoreAll();
		assert.equal(fs.readFileSync(AUTH, "utf8"), before);
		assert.equal(process.env.DEEPGRAM_API_KEY, value);
		assert.equal(process.env.TAVILY_API_KEY, undefined);
	});

	it("unavailable parent directory refuses both mutations without changing live keys", async (t) => {
		const route = await import("../app/api/keys/[id]/route.ts");
		fs.writeFileSync(AUTH, repaired);
		assert.ok(saveKey("DEEPGRAM_API_KEY", value).ok);
		const before = fs.readFileSync(AUTH, "utf8");
		const savedDir = path.join(TMP, "saved-credentials");
		const missing = path.join(TMP, "unavailable-credentials");
		fs.renameSync(AUTH_DIR, savedDir);
		try {
			try { fs.symlinkSync(missing, AUTH_DIR, "dir"); }
			catch { t.skip("symlinks need extra rights on this machine"); return; }
			try {
				for (const response of [await route.PUT(putRequest(), params("TAVILY_API_KEY")), await route.DELETE(deleteRequest(), params("DEEPGRAM_API_KEY"))]) {
					assert.equal(response.status, 500);
					assert.deepEqual(await response.json(), { error: "Authorization storage is unavailable. No changes were saved." });
				}
				assert.equal(fs.readFileSync(path.join(savedDir, "auth.json"), "utf8"), before);
				assert.equal(fs.readlinkSync(AUTH_DIR), missing);
				assert.equal(fs.existsSync(missing), false);
				assert.equal(process.env.DEEPGRAM_API_KEY, value);
				assert.equal(process.env.TAVILY_API_KEY, undefined);
			} finally { fs.unlinkSync(AUTH_DIR); }
		} finally { fs.renameSync(savedDir, AUTH_DIR); }
	});

	it("genuinely missing parent directory still permits first save", async () => {
		const route = await import("../app/api/keys/[id]/route.ts");
		fs.unlinkSync(AUTH);
		fs.rmdirSync(AUTH_DIR);
		assert.equal((await route.DELETE(deleteRequest(), params("DEEPGRAM_API_KEY"))).status, 200);
		assert.equal(fs.existsSync(AUTH_DIR), false, "delete initializes nothing");
		assert.equal((await route.PUT(putRequest(), params("TAVILY_API_KEY"))).status, 200);
		assert.deepEqual(authStore.authVars(), { TAVILY_API_KEY: "tvly-throwaway-0123456789" });
	});
});
