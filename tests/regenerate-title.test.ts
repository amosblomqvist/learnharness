import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { regenerateTitle } from "../components/regenerate-title.ts";

const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe("regenerateTitle (the sidebar's Regenerate title)", () => {
	it("POSTs to the session's title route, dispatches lh:chat-renamed on success and returns the title", async () => {
		const calls: Array<{ url: string; method?: string }> = [];
		const fetch = (async (url: string, init?: RequestInit) => {
			calls.push({ url, method: init?.method });
			return new Response(JSON.stringify({ title: "Bayes basics" }), { status: 200 });
		}) as unknown as typeof globalThis.fetch;
		const dispatched: Array<{ type: string; detail: unknown }> = [];
		const out = await regenerateTitle("chat_1", { fetch, dispatch: (e) => dispatched.push({ type: e.type, detail: (e as CustomEvent).detail }) });
		assert.deepEqual(out, { ok: true, title: "Bayes basics" });
		assert.deepEqual(calls, [{ url: "/api/chats/chat_1/title", method: "POST" }]);
		assert.deepEqual(dispatched, [{ type: "lh:chat-renamed", detail: { id: "chat_1", title: "Bayes basics" } }]);
	});

	it("returns the server's error text and dispatches nothing on failure", async () => {
		const dispatched: Event[] = [];
		const out = await regenerateTitle("chat_1", { fetch: reply(503, { error: "No Anthropic API key", code: "provider_key_missing" }), dispatch: (e) => dispatched.push(e) });
		assert.deepEqual(out, { ok: false, error: "No Anthropic API key" });
		assert.equal(dispatched.length, 0);
	});

	it("falls back to a status message, and survives an unreachable server", async () => {
		const noBody = (async () => new Response("oops", { status: 500 })) as unknown as typeof fetch;
		assert.deepEqual(await regenerateTitle("c", { fetch: noBody, dispatch: () => {} }), { ok: false, error: "Could not regenerate the title (500)." });
		const down = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
		const out = await regenerateTitle("c", { fetch: down, dispatch: () => {} });
		assert.equal(out.ok, false);
	});
});

describe("isUntouchedRename", () => {
	it("discards empty commits and commits equal to a title already shown, keeps real edits", async () => {
		const { isUntouchedRename } = await import("../components/regenerate-title.ts");
		assert.equal(isUntouchedRename("", "Old"), true);
		assert.equal(isUntouchedRename("  Old ", "Old"), true);
		assert.equal(isUntouchedRename("Old", "Old", "Generated"), true, "the title the editor opened with");
		assert.equal(isUntouchedRename("Generated", "Old", "Generated"), true, "the title now shown");
		assert.equal(isUntouchedRename("Mine", "Old", "Generated"), false);
	});
});
