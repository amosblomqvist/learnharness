import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { connect } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createMobileAccess, tailnetFrom, requestOrigin } from "../electron/mobile-access.cjs";

// The only phone link is the direct tailnet-IP forward. The PC is 100.64.1.1, the
// owner's phone is 100.64.1.2, and a Funnel or LAN address must never be used.
const directOrigin = "http://100.64.1.1:9081";
const directHost = "100.64.1.1:9081";
const self = { DNSName: "pc.tail123456.ts.net.", UserID: 1, TailscaleIPs: ["100.64.1.1", "fd7a::1"] };
const status = { BackendState: "Running", Self: self, Peer: {
	phone: { UserID: 1, TailscaleIPs: ["100.64.1.2"] },
	stranger: { UserID: 2, TailscaleIPs: ["100.64.1.3"] },
	expired: { UserID: 1, TailscaleIPs: ["100.64.1.4"], Expired: true },
	tagged: { UserID: 1, TailscaleIPs: ["100.64.1.5"], Tags: ["tag:ci"] },
} };
const serve = { TCP: { 9081: { TCPForward: "127.0.0.1:4398", ProxyProtocol: 1 } } };
/** The gateway's tailnet state, typed so assertions can read the optional direct route. */
type Tailnet = { direct?: { origin: string, address: string, owners: Set<string> } };
const tailnetOf = (state: unknown, config: unknown) => tailnetFrom(state, config) as Tailnet;

test("tailnetFrom exposes only the direct forward, from an untagged PC with no Funnel", () => {
	const route = tailnetOf(status, serve).direct!;
	assert.equal(route.origin, directOrigin); assert.equal(route.address, "100.64.1.1");
	assert.equal(tailnetOf({ ...status, BackendState: "Stopped" }, serve), null);
	assert.equal(tailnetOf({ ...status, Self: { ...self, Tags: ["tag:server"] } }, serve), null, "a tagged PC has no personal identity");
	assert.equal(tailnetOf(status, { ...serve, AllowFunnel: { "pc.tail123456.ts.net:9081": true } }).direct, undefined, "Funnel is refused");
	assert.equal(tailnetOf(status, { ...serve, Foreground: { abc: { TCP: { 9081: {} } } } }).direct, undefined, "a foreground forward on the port is refused");
	assert.equal(tailnetOf(status, { TCP: { 9081: { TCPForward: "127.0.0.1:4398" } } }).direct, undefined, "PROXY protocol is the identity source");
	assert.equal(tailnetOf(status, { TCP: { 9081: { TCPForward: "127.0.0.1:9999", ProxyProtocol: 1 } } }).direct, undefined);
	assert.equal(tailnetOf(status, {}).direct, undefined);
	assert.equal(tailnetOf({ ...status, Self: { ...self, TailscaleIPs: ["192.168.1.10", "10.0.0.2"] } }, serve).direct, undefined, "LAN addresses never become the phone link");
});

test("the old HTTPS ts.net link is never a route", () => {
	const result = tailnetOf(status, { TCP: { 9443: { HTTPS: true } }, Web: { "pc.tail123456.ts.net:9443": { Handlers: { "/": { Proxy: "http://127.0.0.1:4397" } } } } });
	assert.deepEqual(result, {});
	assert.equal("origin" in result, false); assert.equal("serving" in result, false); assert.equal("login" in result, false);
});

test("direct owners are same-account, untagged devices, including devices past Tailscale's expiry flag", () => {
	const owners = [...tailnetOf(status, serve).direct!.owners].sort();
	assert.deepEqual(owners, ["100.64.1.1", "100.64.1.2", "100.64.1.4"]);
});

test("requestOrigin accepts only a PROXY-verified owner socket with the direct host", () => {
	const tailnet = tailnetOf(status, serve);
	assert.equal(requestOrigin({ headers: { host: directHost } }, tailnet, undefined, undefined, "100.64.1.2"), directOrigin);
	assert.equal(requestOrigin({ headers: { host: directHost } }, tailnet, undefined, undefined, "100.64.1.3"), null, "another account's device is refused");
	assert.equal(requestOrigin({ headers: { host: directHost } }, tailnet, undefined, undefined, "100.64.1.5"), null, "a tagged device is refused");
	assert.equal(requestOrigin({ headers: { host: directHost } }, tailnet), null, "a socket without PROXY identity is refused");
	assert.equal(requestOrigin({ headers: { host: "pc.tail123456.ts.net:9443", "tailscale-user-login": "owner@example.com", "x-forwarded-proto": "https" } }, tailnet, undefined, undefined, "100.64.1.2"), null, "the HTTPS host is refused even from an owner");
	assert.equal(requestOrigin({ headers: { host: directHost, "tailscale-user-login": "owner@example.com", "x-forwarded-proto": "https" } }, tailnet), null, "identity headers alone never authorize");
});

test("localhost is only the desktop preview, with its per-run token", () => {
	assert.equal(requestOrigin({ headers: { host: "127.0.0.1:1234" } }, null, "http://127.0.0.1:1234", "private"), null);
	assert.equal(requestOrigin({ headers: { host: "127.0.0.1:1234", "x-learnharness-preview": "private" } }, null, "http://127.0.0.1:1234", "private"), "http://127.0.0.1:1234");
});

test("direct listener forwards only PROXY-verified same-account sockets", async () => {
	const directory = await mkdtemp(path.join(os.tmpdir(), "lh-mobile-direct-"));
	const upstream = createServer((request, response) => { response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify({ path: request.url, host: request.headers.host })); });
	await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
	let tailnet = tailnetOf(status, serve);
	const mobile = createMobileAccess({ app: new EventEmitter(), BrowserWindow: undefined, session: undefined, appearance: () => "#141414", nativeControl: undefined, updateControl: undefined, openWebBrowser: undefined,
		origin: `http://127.0.0.1:${(upstream.address() as { port: number }).port}`, directory, desktopSecret: undefined, readTailnet: async () => tailnet, directPort: 0 });
	const port = () => (mobile.directAddress() as { port: number }).port;
	const raw = (text: string) => new Promise<string>((resolve, reject) => {
		const socket = connect(port(), "127.0.0.1", () => socket.write(text));
		let reply = ""; socket.setEncoding("utf8"); socket.on("data", chunk => reply += chunk); socket.on("close", () => resolve(reply)); socket.on("error", reject);
	});
	const proxied = (source: string, destination = "100.64.1.1", host = directHost) =>
		raw(`PROXY TCP4 ${source} ${destination} 51000 ${port()}\r\nGET /api/settings HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
	try {
		await mobile.setEnabled(true);
		const ready = mobile.status();
		const bound = mobile.directAddress() as { address: string, port: number };
		assert.equal(ready.directUrl, directOrigin); assert.match(ready.message, /^Ready/);
		assert.equal("url" in ready, false, "no HTTPS URL is reported"); assert.equal("serving" in ready, false);
		assert.equal("setupCommand" in ready, false, "no HTTPS setup command is advertised");
		assert.equal(bound.address, "127.0.0.1", "the phone listener stays on loopback; Tailscale owns the tailnet side");
		assert.match(ready.directSetupCommand ?? "", /--tcp=9081.*proxy-protocol=1.*127\.0\.0\.1:4398/);
		assert.match(await proxied("100.64.1.2"), /^HTTP\/1\.1 200/, "owner phone is allowed");
		assert.match(await proxied("100.64.1.4"), /^HTTP\/1\.1 200/, "a device past Tailscale's expiry flag is still allowed");
		assert.match(await proxied("100.64.1.2"), /"path":"\/api\/settings"/);
		assert.equal(await proxied("100.64.1.3"), "", "another account's device is dropped before HTTP");
		assert.equal(await proxied("100.64.1.5"), "", "a tagged device is dropped before HTTP");
		assert.equal(await proxied("100.64.1.2", "100.64.9.9"), "", "the forwarded destination must be this PC");
		assert.equal(await raw("GET /api/settings HTTP/1.1\r\nHost: 100.64.1.1:9081\r\nConnection: close\r\n\r\n"), "", "no PROXY header, no access");
		assert.match(await proxied("100.64.1.2", "100.64.1.1", "pc.tail123456.ts.net:9443"), /^HTTP\/1\.1 403/, "the HTTPS host is refused on the direct socket");
		tailnet = { direct: { ...tailnet.direct!, owners: new Set<string>() } }; await mobile.refresh();
		assert.equal(await proxied("100.64.1.2"), "", "a device removed from the account loses access at the next check");
		await mobile.setEnabled(false); assert.equal(mobile.directAddress(), undefined); assert.equal(mobile.status().directUrl, null);
	} finally {
		mobile.close(); upstream.closeAllConnections(); await new Promise<void>(resolve => upstream.close(() => resolve()));
		await rm(directory, { recursive: true, force: true });
	}
});

test("gateway protects HTML, streams, writes and desktop capability; disabling closes access", async () => {
	const directory = await mkdtemp(path.join(os.tmpdir(), "lh-mobile-"));
	const upstream = createServer((request, response) => {
		if (request.url === "/api/events") {
			response.writeHead(200, { "Content-Type": "text/event-stream" });
			response.write("data: connected\n\n");
			setTimeout(() => response.end("data: done\n\n"), 15); return;
		}
		const chunks: Buffer[] = [];
		request.on("data", chunk => chunks.push(chunk));
		request.on("end", () => { response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify({ path: request.url, host: request.headers.host, origin: request.headers.origin, secret: request.headers["x-learnharness-desktop"], preview: request.headers["x-learnharness-preview"], body: Buffer.concat(chunks).toString() })); });
	});
	upstream.on("upgrade", (_request, socket) => {
		socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
		socket.on("data", bytes => socket.write(bytes));
		socket.on("error", () => {});
		socket.on("end", () => socket.destroy());
	});
	await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
	const address = upstream.address() as { port: number };
	const mobile = createMobileAccess({ app: new EventEmitter(), BrowserWindow: undefined, session: undefined, appearance: () => "#141414", nativeControl: undefined, updateControl: undefined, openWebBrowser: undefined,
		origin: `http://127.0.0.1:${address.port}`, directory, desktopSecret: "a".repeat(64), readTailnet: async () => tailnetOf(status, serve), directPort: 0 });
	const port = () => (mobile.directAddress() as { port: number }).port;
	// Opens a tailnet connection as `source`: the PROXY header comes first, then ordinary HTTP.
	const peer = (source: string, url: string, options: { method?: string, headers?: Record<string, string>, body?: string } = {}) => new Promise<{ status: number, body: string }>((resolve, reject) => {
		const socket = connect(port(), "127.0.0.1");
		socket.write(`PROXY TCP4 ${source} 100.64.1.1 51000 ${port()}\r\n`);
		const request = httpRequest({ createConnection: () => socket, path: url, method: options.method ?? "GET", headers: { host: directHost, ...options.headers } }, response => {
			let text = ""; response.setEncoding("utf8");
			response.on("data", chunk => text += chunk); response.on("end", () => resolve({ status: response.statusCode!, body: text }));
		});
		request.on("error", reject); request.end(options.body);
	});
	const owner = "100.64.1.2";
	try {
		await mobile.initialize(); assert.equal(mobile.status().enabled, false);
		await mobile.setEnabled(true);
		assert.equal((await peer(owner, "/", { headers: { host: "evil.example" } })).status, 403);
		await assert.rejects(peer("100.64.1.3", "/api/settings"), "a stranger's device never reaches the app");
		assert.equal((await peer(owner, "/api/settings", { method: "POST", headers: { origin: "https://evil.example", "Content-Type": "application/json" }, body: "{}" })).status, 403);
		assert.equal((await peer(owner, "/api/settings", { method: "POST", headers: { origin: directOrigin, "sec-fetch-site": "cross-site" } })).status, 403);
		assert.equal((await peer(owner, "/\\evil.example/api/keys")).status, 400);
		const write = await peer(owner, "/api/settings?q=1", { method: "POST", headers: { origin: directOrigin, "x-learnharness-desktop": "forged", "x-learnharness-preview": "forged", "Content-Type": "application/json" }, body: '{"saved":true}' });
		assert.equal(write.status, 200);
		const forwarded = JSON.parse(write.body);
		assert.equal(forwarded.secret, "a".repeat(64)); assert.equal(forwarded.preview, undefined);
		assert.equal(forwarded.origin, `http://127.0.0.1:${address.port}`); assert.equal(forwarded.path, "/api/settings?q=1"); assert.equal(forwarded.body, '{"saved":true}');
		const stream = await peer(owner, "/api/events"); assert.match(stream.body, /connected[\s\S]*done/);
		await new Promise<void>((resolve, reject) => {
			const socket = connect(port(), "127.0.0.1");
			socket.write(`PROXY TCP4 ${owner} 100.64.1.1 51000 ${port()}\r\n`);
			const upgrade = httpRequest({ createConnection: () => socket, path: "/_next/hmr", headers: { host: directHost, origin: directOrigin, connection: "Upgrade", upgrade: "websocket" } });
			upgrade.on("upgrade", (_response, upgraded) => {
				upgraded.on("data", bytes => { assert.equal(bytes.toString(), "round-trip"); upgraded.end(); resolve(); });
				upgraded.on("error", reject); upgraded.write("round-trip");
			});
			upgrade.on("error", reject); upgrade.end();
		});
		assert.equal(JSON.parse((await peer(owner, "/api/mobile-access")).body).remote, true);
		const disabled = await peer(owner, "/api/mobile-access", { method: "POST", headers: { origin: directOrigin, "Content-Type": "application/json" }, body: JSON.stringify({ op: "enable", enabled: false }) });
		assert.equal(disabled.status, 200); assert.equal(JSON.parse(disabled.body).enabled, false); assert.equal(mobile.directAddress(), undefined);
	} finally {
		mobile.close(); upstream.closeAllConnections(); await new Promise<void>(resolve => upstream.close(() => resolve()));
		await rm(directory, { recursive: true, force: true });
	}
});
