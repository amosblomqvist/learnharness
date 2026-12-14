/**
 * Browser-only mode (`npm run dev` / `npm start`) has no desktop secret, so
 * the API is guarded by where it listens, a Host check against DNS rebinding,
 * and a cross-site check on writes. None of this is user authentication.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { createApp } from "../src/http/app.ts";
import { browserAPIRefusal, browserHostAllowed, browserOnlyMode } from "../src/server/desktop-access.ts";

const secret = "a".repeat(64);

/** The Hono access gate in front of a stub /api route; resolves the status the client would see. */
async function gate(
	url: string,
	init: { method?: string; headers?: Record<string, string> } = {},
	env: Record<string, string | undefined> = {},
): Promise<number> {
	const route = { pattern: "/api/[...rest]", load: async () => ({ GET: () => new Response("ok"), POST: () => new Response("ok") }) };
	return (await createApp({ routes: [route], env: () => env }).request(url, init)).status;
}

function request(url: string, init: { method?: string; headers?: Record<string, string> } = {}) {
	return new Request(url, init);
}

describe("browser-only Host check", () => {
	it("accepts localhost names and IP literals on any port", () => {
		for (const host of [
			"localhost:3000",
			"LOCALHOST",
			"app.localhost:3000",
			"127.0.0.1:3000",
			"[::1]:3000",
			"192.168.1.20:3000",
			"10.0.0.5",
		]) {
			assert.equal(browserHostAllowed(host, {}), true, host);
		}
	});

	it("rejects other names, the shape a DNS-rebinding page arrives with", () => {
		for (const host of [
			"rebind.attacker.example:3000",
			"mymac.local:3000",
			"localhost.attacker.example",
			"127.0.0.1.nip.io:3000",
			"",
			null,
		]) {
			assert.equal(browserHostAllowed(host, {}), false, String(host));
		}
	});

	it("LH_ALLOWED_HOSTS adds exact names, case-insensitive, port ignored, no wildcards", () => {
		const env = { LH_ALLOWED_HOSTS: " mymac.local, Proxy.Example.com ," };
		assert.equal(browserHostAllowed("mymac.local:3000", env), true);
		assert.equal(browserHostAllowed("proxy.example.com", env), true);
		assert.equal(browserHostAllowed("sub.proxy.example.com", env), false);
		assert.equal(browserHostAllowed("other.example.com", env), false);
	});
});

describe("browser-only cross-site check", () => {
	const api = "http://localhost:3000/api/chats";

	it("refuses every request with a disallowed Host, reads included", () => {
		const refusal = browserAPIRefusal(request("http://rebind.attacker.example:3000/api/settings"), {});
		assert.match(refusal ?? "", /LH_ALLOWED_HOSTS/);
	});

	it("leaves reads alone, since a cross-site page cannot read the response", () => {
		for (const method of ["GET", "HEAD", "OPTIONS"]) {
			assert.equal(
				browserAPIRefusal(request(api, { method, headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" } }), {}),
				undefined,
				method,
			);
		}
	});

	it("refuses writes another site or an opaque origin sends", () => {
		for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
			for (const headers of [
				{ origin: "https://evil.example", "sec-fetch-site": "cross-site" },
				{ "sec-fetch-site": "cross-site" },
				{ "sec-fetch-site": "same-site" },
				{ origin: "https://evil.example" },
				{ origin: "null" },
				{ origin: "http://localhost:3001" },
			] as Record<string, string>[]) {
				assert.match(browserAPIRefusal(request(api, { method, headers }), {}) ?? "", /Cross-site/, `${method} ${JSON.stringify(headers)}`);
			}
		}
	});

	it("allows same-origin browser writes and header-less clients such as curl", () => {
		assert.equal(
			browserAPIRefusal(
				request(api, { method: "POST", headers: { origin: "http://localhost:3000", "sec-fetch-site": "same-origin" } }),
				{},
			),
			undefined,
		);
		assert.equal(browserAPIRefusal(request(api, { method: "POST", headers: { origin: "http://localhost:3000" } }), {}), undefined);
		assert.equal(browserAPIRefusal(request(api, { method: "POST" }), {}), undefined);
	});
});

describe("access gate", () => {
	it("applies the browser checks only when there is no desktop secret", () => {
		assert.equal(browserOnlyMode({}), true);
		assert.equal(browserOnlyMode({ LH_DESKTOP_SERVER: "1" }), false);
		assert.equal(browserOnlyMode({ LH_DESKTOP_API_SECRET: secret }), false);
	});

	it("blocks cross-site writes and rebinding hosts in browser-only mode", async () => {
		assert.equal(
			await gate("http://localhost:3000/api/chats", {
				method: "POST",
				headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site", "content-type": "text/plain" },
			}),
			403,
		);
		assert.equal(await gate("http://rebind.attacker.example:3000/api/settings"), 403);
		assert.equal(
			await gate("http://localhost:3000/api/chats", {
				method: "POST",
				headers: { origin: "http://localhost:3000", "sec-fetch-site": "same-origin" },
			}),
			200,
		);
	});

	it("keeps the desktop path unchanged: the secret decides, not Host or Origin", async () => {
		const desktop = { LH_DESKTOP_SERVER: "1", LH_DESKTOP_API_SECRET: secret };
		assert.equal(
			await gate("http://mymac.local:4747/api/chats", { method: "POST", headers: { "x-learnharness-desktop": secret } }, desktop),
			200,
		);
		assert.equal(await gate("http://127.0.0.1:3000/api/chats", { method: "POST" }, desktop), 403);
	});
});

describe("package scripts", () => {
	it("serve on loopback unless the developer passes a later -H (flags are read by src/http/args.ts)", () => {
		const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
			scripts: { dev: string; start: string; "desktop:dev": string };
		};
		assert.match(scripts.dev, /^npm run plugins:build-core && npm run plugins:build-authoring && tsx src\/http\/dev\.ts$/);
		assert.match(scripts.start, /^tsx src\/http\/server\.ts$/);
		assert.match(scripts["desktop:dev"], /"npm run dev"/);
	});
});
