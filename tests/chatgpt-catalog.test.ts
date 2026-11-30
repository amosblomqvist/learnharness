import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { piModels } from "../src/agent/models.ts";
import { chatGPTSupportedModels, refreshConnectionCatalog } from "../src/server/model-catalog.ts";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { refreshChatGPTModels, chatGPTModels, chatGPTStatus, chatGPTScope, chatGPTScopeCurrent, chatGPTLease, chatGPTAbortController } from "../src/agent/chatgpt-bridge.ts";
const send = Object.getOwnPropertyDescriptor(process, "send"), connected = Object.getOwnPropertyDescriptor(process, "connected");
const desktopMarker = process.env.LH_DESKTOP_SERVER, desktopSecret = process.env.LH_DESKTOP_API_SECRET;
const pending: any[] = [];
const model = piModels().getModels("openai").find((m) => m.api === "openai-responses")!;
const ipc = (m: unknown) => (process.emit as (name: string, value: unknown) => boolean)("message", m);
const status = (account: string, background = true) => ({ available: true, pending: false, allowBackgroundUse: background, activeId: account, accounts: [{ id: account, connected: true, background: !background, planEnabled: true }], error: null });
const value = (name: string, revision: number, account = "A", authorityRevision = 1) => ({ epoch: account === "A" ? 1 : 2, authorityRevision, revision, status: status(account), accountId: account, models: [{ id: model.id, name }] });
function reply(request: any, v: unknown) { ipc({ channel: "lh:chatgpt", id: request.id, op: request.op, ok: true, value: v }); }
before(() => {
 process.env.LH_DESKTOP_SERVER = "1"; process.env.LH_DESKTOP_API_SECRET = "d".repeat(64);
 Object.defineProperty(process, "connected", { configurable: true, value: true });
 Object.defineProperty(process, "send", { configurable: true, value: (m: unknown, cb?: () => void) => { pending.push(m); cb?.(); return true; } });
});
after(() => {
 if (desktopMarker === undefined) delete process.env.LH_DESKTOP_SERVER; else process.env.LH_DESKTOP_SERVER = desktopMarker;
 if (desktopSecret === undefined) delete process.env.LH_DESKTOP_API_SECRET; else process.env.LH_DESKTOP_API_SECRET = desktopSecret;
 if (send) Object.defineProperty(process, "send", send); else delete process.send;
 if (connected) Object.defineProperty(process, "connected", connected); else delete (process as { connected?: boolean }).connected;
});
test("overlapping catalog requests only install the newest generation", async () => {
 const old = refreshChatGPTModels([model as never]), latest = refreshChatGPTModels([model as never]);
 reply(pending[1], value("newest", 2)); await latest;
 reply(pending[0], value("stale", 1)); await old;
 assert.equal(chatGPTModels()[0]?.name, "newest");
});
test("consent-only status does not discard current-authority catalog or overwrite newer consent from an old status embedded in models", async () => {
 const refresh = refreshChatGPTModels([model as never]); const request = pending.at(-1);
 ipc({ channel: "lh:chatgpt", kind: "state", stamp: { epoch: 1, authorityRevision: 1, revision: 3 }, status: status("A", false), invalidate: "background" });
 reply(request, value("same authority", 2)); await refresh;
 assert.equal(chatGPTModels()[0]?.name, "same authority"); assert.equal(chatGPTStatus().allowBackgroundUse, false);
 const scope = chatGPTScope(model.id); assert(chatGPTScopeCurrent(scope));
 const foreground = chatGPTAbortController(false), background = chatGPTAbortController(true);
 ipc({ channel: "lh:chatgpt", kind: "state", stamp: { epoch: 1, authorityRevision: 1, revision: 4 }, status: status("A", false), invalidate: "background" });
 ipc({ channel: "lh:chatgpt", kind: "state", stamp: { epoch: 1, authorityRevision: 1, revision: 5 }, status: status("A", true), invalidate: "none" });
 assert(!foreground.controller.signal.aborted); assert(background.controller.signal.aborted); assert(chatGPTScopeCurrent(scope));
 foreground.release(); background.release();
});
test("account/full and catalog authority changes reject outstanding old leases without silently switching identity", async () => {
 const scope = chatGPTScope(model.id); const lease = chatGPTLease(scope, false); const request = pending.at(-1);
 ipc({ channel: "lh:chatgpt", kind: "state", stamp: { epoch: 2, authorityRevision: 2, revision: 6 }, status: status("B"), invalidate: "all" });
 assert.equal(chatGPTModels().length, 0); assert(!chatGPTScopeCurrent(scope));
 reply(request, { epoch: 1, authorityRevision: 1, revision: 5, accountId: "A", accessToken: "dummy-old" });
 await assert.rejects(lease, /stale/);
 const refresh = refreshChatGPTModels([model as never]); reply(pending.at(-1), value("B", 7, "B", 2)); await refresh;
 const newScope = chatGPTScope(model.id); assert.equal(newScope.accountId, "B");
 ipc({ channel: "lh:chatgpt", kind: "state", stamp: { epoch: 2, authorityRevision: 3, revision: 8 }, status: status("B"), invalidate: "none" });
 assert.equal(chatGPTModels().length, 0); await assert.rejects(chatGPTLease(newScope, false));
});
test("account-offered GPT-6.1 Terra resolves from the bundled Responses catalog", async () => {
 const refresh = refreshConnectionCatalog("chatgpt");
 reply(pending.at(-1), { ...value("B", 9, "B", 3), models: [
  { id: "gpt-6.1-terra", name: "GPT-6.1 Terra (account)" },
  { id: "not-in-the-bundled-catalog", name: "Unsupported" },
 ] });
 await refresh;
 assert.deepEqual(chatGPTModels().map(({ provider, id, name, api, cost }) => ({ provider, id, name, api, cost })), [{
  provider: "chatgpt", id: "gpt-6.1-terra", name: "GPT-6.1 Terra (account)", api: "openai-responses",
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
 }]);
});
test("an account that offers GPT-6.2 Sol gets it in the subscription catalog", async () => {
 const refresh = refreshConnectionCatalog("chatgpt");
 reply(pending.at(-1), { ...value("B", 10, "B", 4), models: [
  { id: "gpt-6.1-sol", name: "GPT-6.1 Sol" },
  { id: "gpt-6.2-sol", name: "GPT-6.2 Sol (account)" },
 ] });
 await refresh;
 assert.deepEqual(chatGPTModels().map(({ id, name }) => ({ id, name })), [
  { id: "gpt-6.1-sol", name: "GPT-6.1 Sol" },
  { id: "gpt-6.2-sol", name: "GPT-6.2 Sol (account)" },
 ]);
 const sol = chatGPTModels().find((m) => m.id === "gpt-6.2-sol");
 assert(sol);
 assert.equal(sol.provider, "chatgpt"); assert.equal(sol.api, "openai-responses");
 assert.deepEqual(sol.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
 assert.equal(sol.contextWindow, 272000);
 assert.equal(sol.thinkingLevelMap?.off, null);
 assert(!getSupportedThinkingLevels(sol).includes("off"));
});
test("an account that omits GPT-6.2 does not get it, and unknown 6.2 ids stay out", async () => {
 const refresh = refreshConnectionCatalog("chatgpt");
 reply(pending.at(-1), { ...value("B", 11, "B", 5), models: [
  { id: "gpt-6.1-sol", name: "GPT-6.1 Sol" },
  { id: "gpt-6.2-unknown", name: "Unknown" },
 ] });
 await refresh;
 assert.deepEqual(chatGPTModels().map(({ id }) => id), ["gpt-6.1-sol"]);
});
test("GPT-6.2 backports carry upstream list prices and never shadow a bundled entry", () => {
 const supported = chatGPTSupportedModels();
 for (const id of ["gpt-6.2-sol", "gpt-6.2-astra"]) assert.equal(supported.filter((m) => m.id === id).length, 1);
 assert.deepEqual(supported.find((m) => m.id === "gpt-6.2-astra")?.cost, { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 });
 assert.equal(supported.find((m) => m.id === "gpt-6.2-sol")?.provider, "openai");
});
test("a bundled GPT-6.2 entry wins over the backport", () => {
 const bundled = chatGPTSupportedModels().filter((m) => !m.id.startsWith("gpt-6.2-"));
 const sol = bundled.find((m) => m.id === "gpt-6.1-sol")!;
 const upstream = { ...sol, id: "gpt-6.2-sol", name: "GPT-6.2 Sol (bundled)", contextWindow: 400000, cost: { input: 3, output: 12, cacheRead: 0.3, cacheWrite: 3 } };
 const supported = chatGPTSupportedModels([...bundled, upstream]);
 const matches = supported.filter((m) => m.id === "gpt-6.2-sol");
 assert.equal(matches.length, 1);
 assert.equal(matches[0], upstream);
 assert.equal(supported.filter((m) => m.id === "gpt-6.2-astra").length, 1);
});
