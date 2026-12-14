import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { piEngineForSpec, piModels } from "../src/agent/models.ts";
import { modelCatalog, refreshConnectionCatalog } from "../src/server/model-catalog.ts";
import {
	refreshChatGPTModels,
	chatGPTModels,
	chatGPTStatus,
	chatGPTScope,
	chatGPTScopeCurrent,
	chatGPTLease,
	chatGPTAbortController,
} from "../src/agent/chatgpt-bridge.ts";
const send = Object.getOwnPropertyDescriptor(process, "send"),
	connected = Object.getOwnPropertyDescriptor(process, "connected");
const desktopMarker = process.env.LH_DESKTOP_SERVER,
	desktopSecret = process.env.LH_DESKTOP_API_SECRET;
const pending: any[] = [];
const model = piModels()
	.getModels("openai")
	.find((m) => m.api === "openai-responses")!;
const ipc = (m: unknown) => (process.emit as (name: string, value: unknown) => boolean)("message", m);
const status = (account: string, background = true) => ({
	available: true,
	pending: false,
	allowBackgroundUse: background,
	activeId: account,
	accounts: [{ id: account, connected: true, background: !background, planEnabled: true }],
	error: null,
});
const value = (name: string, revision: number, account = "A", authorityRevision = 1) => ({
	epoch: account === "A" ? 1 : 2,
	authorityRevision,
	revision,
	status: status(account),
	accountId: account,
	models: [{ id: model.id, name }],
});
function reply(request: any, v: unknown) {
	ipc({ channel: "lh:chatgpt", id: request.id, op: request.op, ok: true, value: v });
}
before(() => {
	process.env.LH_DESKTOP_SERVER = "1";
	process.env.LH_DESKTOP_API_SECRET = "d".repeat(64);
	Object.defineProperty(process, "connected", { configurable: true, value: true });
	Object.defineProperty(process, "send", {
		configurable: true,
		value: (m: unknown, cb?: () => void) => {
			pending.push(m);
			cb?.();
			return true;
		},
	});
});
after(() => {
	if (desktopMarker === undefined) delete process.env.LH_DESKTOP_SERVER;
	else process.env.LH_DESKTOP_SERVER = desktopMarker;
	if (desktopSecret === undefined) delete process.env.LH_DESKTOP_API_SECRET;
	else process.env.LH_DESKTOP_API_SECRET = desktopSecret;
	if (send) Object.defineProperty(process, "send", send);
	else delete process.send;
	if (connected) Object.defineProperty(process, "connected", connected);
	else delete (process as { connected?: boolean }).connected;
});
test("overlapping cold catalog callers await the winning generation even when the older reply arrives first", async () => {
	assert.equal(chatGPTModels().length, 0);
	let settled = false;
	const old = refreshConnectionCatalog("chatgpt").then(() => {
		settled = true;
	});
	const latest = refreshConnectionCatalog("chatgpt");
	reply(pending.at(-2), value("discarded", 1));
	// Let both the bridge and composition-root promise continuations run.
	await new Promise<void>((resolve) => setImmediate(resolve));
	assert.equal(settled, false);
	assert.equal(chatGPTModels().length, 0);
	reply(pending.at(-1), value("winner", 2));
	await Promise.all([old, latest]);
	assert.equal(chatGPTModels()[0]?.name, "winner");
	assert.ok(chatGPTScopeCurrent(chatGPTScope(model.id)));
});
test("overlapping catalog requests only install the newest generation", async () => {
	const old = refreshChatGPTModels([model as never]),
		latest = refreshChatGPTModels([model as never]);
	reply(pending.at(-1), value("newest", 2));
	await latest;
	reply(pending.at(-2), value("stale", 1));
	await old;
	assert.equal(chatGPTModels()[0]?.name, "newest");
});
test("consent-only status does not discard current-authority catalog or overwrite newer consent from an old status embedded in models", async () => {
	const refresh = refreshChatGPTModels([model as never]);
	const request = pending.at(-1);
	ipc({
		channel: "lh:chatgpt",
		kind: "state",
		stamp: { epoch: 1, authorityRevision: 1, revision: 3 },
		status: status("A", false),
		invalidate: "background",
	});
	reply(request, value("same authority", 2));
	await refresh;
	assert.equal(chatGPTModels()[0]?.name, "same authority");
	assert.equal(chatGPTStatus().allowBackgroundUse, false);
	const scope = chatGPTScope(model.id);
	assert(chatGPTScopeCurrent(scope));
	const foreground = chatGPTAbortController(false),
		background = chatGPTAbortController(true);
	ipc({
		channel: "lh:chatgpt",
		kind: "state",
		stamp: { epoch: 1, authorityRevision: 1, revision: 4 },
		status: status("A", false),
		invalidate: "background",
	});
	ipc({
		channel: "lh:chatgpt",
		kind: "state",
		stamp: { epoch: 1, authorityRevision: 1, revision: 5 },
		status: status("A", true),
		invalidate: "none",
	});
	assert(!foreground.controller.signal.aborted);
	assert(background.controller.signal.aborted);
	assert(chatGPTScopeCurrent(scope));
	foreground.release();
	background.release();
});
test("account/full and catalog authority changes reject outstanding old leases without silently switching identity", async () => {
	const scope = chatGPTScope(model.id);
	const lease = chatGPTLease(scope, false);
	const request = pending.at(-1);
	const old = refreshChatGPTModels([model as never]),
		latest = refreshChatGPTModels([model as never]);
	const latestRequest = pending.at(-1);
	reply(pending.at(-2), value("discarded", 5));
	await new Promise<void>((resolve) => setImmediate(resolve));
	ipc({
		channel: "lh:chatgpt",
		kind: "state",
		stamp: { epoch: 2, authorityRevision: 2, revision: 6 },
		status: status("B"),
		invalidate: "all",
	});
	assert.equal(chatGPTModels().length, 0);
	assert(!chatGPTScopeCurrent(scope));
	reply(latestRequest, value("invalidated", 5));
	await Promise.all([old, latest]);
	assert.equal(chatGPTModels().length, 0, "waiting for the winning request must not resurrect invalidated authority");
	reply(request, { epoch: 1, authorityRevision: 1, revision: 5, accountId: "A", accessToken: "dummy-old" });
	await assert.rejects(lease, /stale/);
	const refresh = refreshChatGPTModels([model as never]);
	reply(pending.at(-1), value("B", 7, "B", 2));
	await refresh;
	const newScope = chatGPTScope(model.id);
	assert.equal(newScope.accountId, "B");
	ipc({
		channel: "lh:chatgpt",
		kind: "state",
		stamp: { epoch: 2, authorityRevision: 3, revision: 8 },
		status: status("B"),
		invalidate: "none",
	});
	assert.equal(chatGPTModels().length, 0);
	await assert.rejects(chatGPTLease(newScope, false));
});
test("account-offered GPT-6.1 Terra resolves from the bundled Responses catalog", async () => {
	const refresh = refreshConnectionCatalog("chatgpt");
	reply(pending.at(-1), {
		...value("B", 9, "B", 3),
		models: [
			{ id: "gpt-6.1-terra", name: "GPT-6.1 Terra (account)" },
			{ id: "not-in-the-bundled-catalog", name: "Unsupported" },
		],
	});
	await refresh;
	assert.deepEqual(
		chatGPTModels().map(({ provider, id, name, api, cost }) => ({ provider, id, name, api, cost })),
		[
			{
				provider: "chatgpt",
				id: "gpt-6.1-terra",
				name: "GPT-6.1 Terra (account)",
				api: "openai-responses",
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			},
		],
	);
});

test("bundled GPT-6.2 Sol/Astra and GPT-6.3 Astra are selectable only when the ChatGPT account offers them", async () => {
	const offers = [
		{ id: "gpt-6.2-sol", name: "GPT-6.2 Sol (account)" },
		{ id: "gpt-6.2-astra", name: "GPT-6.2 Astra (account)" },
		{ id: "gpt-6.3-astra", name: "GPT-6.3 Astra (account)" },
	];
	const unknown = { id: "gpt-6.2-unknown", name: "Unknown GPT-6.2 offer" };
	const builtin = getBuiltinModels("openai");
	const refresh = refreshConnectionCatalog("chatgpt");
	reply(pending.at(-1), { ...value("B", 10, "B", 3), models: [...offers, unknown] });
	await refresh;
	const inPicker = () => modelCatalog().models.filter(({ provider }) => provider === "chatgpt");
	assert.deepEqual(
		inPicker()
			.map(({ id, name }) => ({ id, name }))
			.sort((a, b) => a.id.localeCompare(b.id)),
		[...offers].sort((a, b) => a.id.localeCompare(b.id)),
	);
	for (const offer of offers) {
		const baseline = builtin.find((m) => m.id === offer.id && m.api === "openai-responses");
		assert.ok(baseline, `${offer.id} must come from the installed SDK's Responses metadata`);
		const { model } = piEngineForSpec({ provider: "chatgpt", id: offer.id });
		assert.equal(model.provider, "chatgpt");
		assert.equal(model.api, "openai-responses");
		assert.equal(model.contextWindow, baseline.contextWindow);
		assert.deepEqual(model.input, baseline.input);
		assert.deepEqual(model.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
	}
	const withoutOffers = refreshConnectionCatalog("chatgpt");
	reply(pending.at(-1), { ...value("B", 11, "B", 3), models: [{ id: "gpt-6.1-terra", name: "GPT-6.1 Terra" }, unknown] });
	await withoutOffers;
	assert.deepEqual(
		inPicker().map(({ id }) => id),
		["gpt-6.1-terra"],
	);
	for (const { id } of offers) assert.throws(() => piEngineForSpec({ provider: "chatgpt", id }), /catalog has no model/);
});
