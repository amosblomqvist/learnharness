/** client/boot.ts earlyFetch: index.html's early home reads, handed out once. */
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { earlyFetch } from "../client/boot.ts";

const fetched: string[] = [];
globalThis.fetch = (async (url: string) => {
	fetched.push(url);
	return new Response("fresh");
}) as typeof fetch;
const win = globalThis as unknown as { window: { __lhEarly?: Record<string, Promise<Response>> } };
win.window = globalThis as never;
afterEach(() => {
	fetched.length = 0;
	delete win.window.__lhEarly;
});

it("hands an early response to its first caller only", async () => {
	win.window.__lhEarly = { "/api/chats": Promise.resolve(new Response("early")) };
	assert.equal(await (await earlyFetch("/api/chats")).text(), "early");
	assert.equal(await (await earlyFetch("/api/chats")).text(), "fresh");
	assert.deepEqual(fetched, ["/api/chats"]);
});

it("fetches afresh when the early read failed or was refused", async () => {
	win.window.__lhEarly = {
		"/api/graph": Promise.resolve(new Response("booting", { status: 503 })),
		"/api/chats": Promise.reject(new TypeError("network")),
	};
	assert.equal(await (await earlyFetch("/api/graph")).text(), "fresh");
	assert.equal(await (await earlyFetch("/api/chats")).text(), "fresh");
	assert.deepEqual(fetched, ["/api/graph", "/api/chats"]);
});
