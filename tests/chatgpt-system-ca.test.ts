import assert from "node:assert/strict";
import { X509Certificate } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import tls from "node:tls";
import { Agent } from "undici";

const require = createRequire(import.meta.url);
const { createChatGPT, SCOPES } = require("../electron/chatgpt.cjs");
const { enableSystemCAs } = require("../electron/system-ca.cjs");

test("the ChatGPT catalog accepts a root from the system store and still checks the hostname", async (t) => {
	const cert = readFileSync(new URL("./fixtures/security-tls/cert.pem", import.meta.url), "utf8");
	const key = readFileSync(new URL("./fixtures/security-tls/key.pem", import.meta.url));
	const defaultRoots = tls.getCACertificates("default");
	const getRoots = tls.getCACertificates;
	t.mock.method(tls, "getCACertificates", (type?: Parameters<typeof getRoots>[0]) =>
		type === "system" ? [cert] : getRoots(type));
	let hits = 0;
	const server = createServer({ cert, key }, (_request, response) => {
		hits++;
		response.writeHead(200, { "Content-Type": "application/json" });
		response.end(JSON.stringify({ models: [{ slug: "fixture", display_name: "Fixture model", visibility: "list" }] }));
	});
	const agent = new Agent({
		connect: {
			lookup(_host, options, callback) {
				if (options.all) callback(null, [{ address: "127.0.0.1", family: 4 }]);
				else callback(null, "127.0.0.1", 4);
			},
		},
	});
	t.after(async () => {
		tls.setDefaultCACertificates(defaultRoots);
		await agent.destroy();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const port = (server.address() as AddressInfo).port;
	const fetchLocal = (hostname: string, init?: RequestInit) =>
		fetch(`https://${hostname}:${port}/v1/models`, { ...init, dispatcher: agent } as RequestInit);
	const service = createChatGPT({
		store: {
			async read() {
				return {
					version: 1, hostId: "fixture-host", activeId: "account",
					registrations: [{
						id: "account", clientId: "fixture-client", issuer: "https://auth.openai.com", subject: "fixture-user",
						tokens: { idToken: "fixture-id", accessToken: "fixture-access", scopes: SCOPES, expiresAt: Date.now() + 120000 },
					}],
				};
			},
		},
		fetch: (url: string, init: RequestInit) => {
			assert.equal(url, "https://api.openai.com/v1/models");
			return fetchLocal("research.invalid", init);
		},
	});

	const before = await service.models();
	assert.deepEqual(before.models, []);
	assert.ok(before.status.catalogError);
	assert.equal(hits, 0);

	enableSystemCAs();
	const fingerprint = (pem: string) => new X509Certificate(pem).fingerprint256;
	const enabledRoots = new Set(getRoots("default").map(fingerprint));
	assert.ok(defaultRoots.every((root) => enabledRoots.has(fingerprint(root))));
	const after = await service.models();
	assert.deepEqual(after.models, [{ id: "fixture", name: "Fixture model" }]);
	assert.equal(after.status.catalogError, null);

	await assert.rejects(fetchLocal("wrong.invalid"), (error: unknown) =>
		(error as { cause?: { code?: string } }).cause?.code === "ERR_TLS_CERT_ALTNAME_INVALID");
	assert.equal(hits, 1);
});
