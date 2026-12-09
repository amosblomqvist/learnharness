import assert from "node:assert/strict";
import test, { after } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import type { ModelCatalogHttpResponse } from "../src/core/index.ts";
const require = createRequire(import.meta.url);
const { createChatGPT, SCOPES } = require("../electron/chatgpt.cjs");
const { attachChatGPTChild } = require("../electron/chatgpt-ipc.cjs");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-dev-ipc-"));
process.env.LH_DATA_DIR = scratch;
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}", { mode: 0o600 });
process.env.OPENAI_API_KEY = "sk-fixture-not-used-for-generation";
const { GET, POST } = await import("../app/api/models/route.ts");
const { chatGPTRequest, chatGPTConnected, chatGPTModels, chatGPTStatus } = await import("../src/agent/chatgpt-bridge.ts");
const { createPluginInference } = await import("../src/server/plugin-inference.ts");
const { refreshConnectionCatalog } = await import("../src/server/model-catalog.ts");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

test("Next-style IPC is not desktop transport; web ownership works without delaying keyed catalogs", async () => {
	const send = Object.getOwnPropertyDescriptor(process, "send");
	const connected = Object.getOwnPropertyDescriptor(process, "connected");
	const marker = process.env.LH_DESKTOP_SERVER, secret = process.env.LH_DESKTOP_API_SECRET;
	const originalFetch = globalThis.fetch;
	let sends = 0;
	try {
		globalThis.fetch = async () => { throw new Error("provider/network calls forbidden in catalog fixture"); };
		Object.defineProperty(process, "send", { configurable: true, value: (_message: unknown, callback?: (error: Error) => void) => { sends++; callback?.(new Error("not a desktop parent")); return false; } });
		Object.defineProperty(process, "connected", { configurable: true, value: true });
		for (const [mode, capability] of [[undefined, undefined], ["1", undefined], [undefined, "d".repeat(64)], ["1", "short"]]) {
			if (mode === undefined) delete process.env.LH_DESKTOP_SERVER; else process.env.LH_DESKTOP_SERVER = mode;
			if (capability === undefined) delete process.env.LH_DESKTOP_API_SECRET; else process.env.LH_DESKTOP_API_SECRET = capability;
			// A framework parent cannot establish ChatGPT state by sharing only IPC.
			(process.emit as (name: string, value: unknown) => boolean)("message", { channel: "lh:chatgpt", kind: "state", stamp: { epoch: 1, authorityRevision: 1, revision: 1 }, status: { available: true, activeId: "fixture", accounts: [{ id: "fixture", connected: true, planEnabled: true }] } });
			const response = await GET();
			assert.equal(response.status, 200);
			const catalog = await response.json();
			assert.ok(catalog.models.some((m: { provider: string }) => m.provider === "openai"));
			assert.equal(catalog.providers.find((p: { id: string }) => p.id === "openai").keyPresent, true);
			assert.equal(catalog.providers.find((p: { id: string }) => p.id === "chatgpt").keyPresent, false);
			assert.equal(chatGPTConnected(), false);
			assert.deepEqual(chatGPTModels(), []);
			if (!mode && !capability) {
				const value = await chatGPTRequest<{ status: { available: boolean; accounts: unknown[] } }>("status");
				assert.equal(value.status.available, true);
				assert.deepEqual(value.status.accounts, []);
			} else await assert.rejects(chatGPTRequest("status"), /available only in the desktop app/);
			assert.equal(sends, 0, "no desktop request/timer may be started over framework IPC");
		}
		process.env.LH_DESKTOP_SERVER = "1"; process.env.LH_DESKTOP_API_SECRET = "d".repeat(64);
		Object.defineProperty(process, "connected", { configurable: true, value: false });
		await GET();
		await assert.rejects(chatGPTRequest("status"), /available only in the desktop app/);
		assert.equal(sends, 0, "desktop markers without connected IPC do not suffice");
	} finally {
		globalThis.fetch = originalFetch;
		if (send) Object.defineProperty(process, "send", send); else delete process.send;
		if (connected) Object.defineProperty(process, "connected", connected); else delete (process as { connected?: boolean }).connected;
		if (marker === undefined) delete process.env.LH_DESKTOP_SERVER; else process.env.LH_DESKTOP_SERVER = marker;
		if (secret === undefined) delete process.env.LH_DESKTOP_API_SECRET; else process.env.LH_DESKTOP_API_SECRET = secret;
	}
});

test("desktop catalog GET settles repeated discovery failures, preserves status pushes, and can recover without changing the plugin catalog shape", async () => {
	const send = Object.getOwnPropertyDescriptor(process, "send");
	const connected = Object.getOwnPropertyDescriptor(process, "connected");
	const marker = process.env.LH_DESKTOP_SERVER, secret = process.env.LH_DESKTOP_API_SECRET;
	const key = process.env.OPENAI_API_KEY;
	const originalFetch = globalThis.fetch;
	const emit = (packet: unknown) => (process.emit as (name: string, value: unknown) => boolean)("message", packet);
	const reads: boolean[] = [], pushes: boolean[] = [];
	let discoveryFailed = false;
	const child = Object.assign(new EventEmitter(), { connected: true, send: (packet: unknown, callback?: () => void) => { emit(packet); callback?.(); } });
	const service = createChatGPT({
		store: {
			async read() { return { version: 1, hostId: "scratch-host", activeId: "scratch-account", registrations: [{ id: "scratch-account", clientId: "scratch-client", issuer: "https://auth.openai.com", subject: "scratch-user", tokens: { idToken: "scratch-id", accessToken: "scratch-access", scopes: SCOPES, expiresAt: Date.now() + 3600000 } }] }; },
			async write() { throw new Error("Catalog fixture must not write credentials"); },
		},
		openExternal: () => { throw new Error("Unexpected sign-in"); },
		fetch: async (url: string) => {
			assert.equal(url, "https://api.openai.com/v1/models");
			return discoveryFailed ? new Response(null, { status: 503 }) : Response.json({ models: [{ slug: "gpt-6.1-terra", display_name: "Fixture model", visibility: "list" }] });
		},
		onChange: (packet: { notifyCatalogReaders: boolean }) => { pushes.push(packet.notifyCatalogReaders); emit(packet); },
	});
	const link = attachChatGPTChild(child, service);
	try {
		globalThis.fetch = async () => { throw new Error("Unexpected external fetch"); };
		process.env.LH_DESKTOP_SERVER = "1"; process.env.LH_DESKTOP_API_SECRET = "d".repeat(64);
		Object.defineProperty(process, "connected", { configurable: true, value: true });
		Object.defineProperty(process, "send", { configurable: true, value: (message: { channel: string; op: string; id: string; notifyCatalogReaders: boolean }, callback?: () => void) => {
			if (message.channel === "lh:chatgpt") {
				assert.equal(message.op, "models"); reads.push(message.notifyCatalogReaders);
				child.emit("message", message);
			} else {
				assert.equal(message.channel, "lh:subscriptions"); assert.equal(message.op, "snapshot");
				emit({ ...message, ok: true, value: { statuses: [], models: {} } });
			}
			callback?.(); return true;
		} });
		const plugin = createPluginInference({ signal: new AbortController().signal, dataDirectory: scratch }).inference;
		const get = async () => {
			const response = await GET(); assert.equal(response.status, 200);
			return await response.json() as ModelCatalogHttpResponse;
		};
		const provider = (catalog: ModelCatalogHttpResponse) => catalog.providers.find((p) => p.id === "chatgpt")!;
		const healthy = await get();
		assert.ok(healthy.models.some((m) => m.provider === "chatgpt" && m.id === "gpt-6.1-terra"));
		assert.equal(provider(healthy).catalogError, undefined);
		discoveryFailed = true;
		for (let i = 0; i < 2; i++) {
			const failed = await get();
			assert.equal(provider(failed).keyPresent, true);
			assert.match(provider(failed).catalogError ?? "", /model catalog is unavailable/);
			assert.equal(provider(failed).catalogError, chatGPTStatus().catalogError);
			assert.ok(!failed.models.some((m) => m.provider === "chatgpt"));
			// Even with a discovery error, the public plugin catalog remains unchanged in shape.
			assert.deepEqual((await plugin.catalog()).providers.find((p) => p.id === "chatgpt"), { id: "chatgpt", envVar: "", keyPresent: true });
		}
		// The HTTP POST snapshot shares the UI projection; it must not run another account discovery.
		delete process.env.OPENAI_API_KEY;
		const post = await POST(); assert.equal(post.status, 200);
		assert.equal(provider((await post.json()).catalog).catalogError, chatGPTStatus().catalogError);
		discoveryFailed = false;
		const recovered = await get();
		assert.equal(provider(recovered).catalogError, undefined);
		assert.equal(chatGPTStatus().catalogError, null);
		assert.deepEqual(recovered.models.filter((m) => m.provider === "chatgpt"), healthy.models.filter((m) => m.provider === "chatgpt"));
		assert.deepEqual(reads, [false, false, false, false]);
		assert.deepEqual(pushes, reads, "status must still reach the server, but must not recursively invalidate the renderer's GET");
		discoveryFailed = true;
		await refreshConnectionCatalog("chatgpt");
		assert.equal(reads.at(-1), true, "refreshes outside HTTP GET retain their normal notifications");
		assert.equal(pushes.at(-1), true);
	} finally {
		link.dispose(); service.close(); globalThis.fetch = originalFetch;
		if (send) Object.defineProperty(process, "send", send); else delete process.send;
		if (connected) Object.defineProperty(process, "connected", connected); else delete (process as { connected?: boolean }).connected;
		if (marker === undefined) delete process.env.LH_DESKTOP_SERVER; else process.env.LH_DESKTOP_SERVER = marker;
		if (secret === undefined) delete process.env.LH_DESKTOP_API_SECRET; else process.env.LH_DESKTOP_API_SECRET = secret;
		if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key;
	}
});
