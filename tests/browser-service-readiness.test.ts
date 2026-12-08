/** Shipping helper readiness, with real loopback HTTP but no Electron/display. */
import assert from "node:assert/strict";
import * as http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { waitForBrowserService } from "../electron/browser-service-readiness.cjs";

const endpoint = (port: number) => `ws://127.0.0.1:${port}/devtools/browser/test-browser-id`;
const version = (port: number) => JSON.stringify({ webSocketDebuggerUrl: endpoint(port) });
const short = { timeoutMs: 250, requestTimeoutMs: 50, retryMs: 10 };

async function withEndpoint(
	reply: (request: http.IncomingMessage, response: http.ServerResponse, port: number) => void,
	test: (port: number, idle: () => Promise<void>) => Promise<void>,
) {
	let port = 0;
	const sockets = new Set<Socket>();
	const server = http.createServer((request, response) => reply(request, response, port));
	server.on("connection", (socket) => {
		sockets.add(socket);
		socket.once("close", () => sockets.delete(socket));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	port = (server.address() as AddressInfo).port;
	const idle = async () => {
		const deadline = Date.now() + 1000;
		while (sockets.size && Date.now() < deadline) await delay(10);
		assert.equal(sockets.size, 0, "readiness left an HTTP connection open");
	};
	try { await test(port, idle); }
	finally {
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
}

describe("browser-service shipping readiness", () => {
	it("retries malformed JSON and a missing browser WebSocket endpoint", async () => {
		let requests = 0;
		await withEndpoint((_req, res, port) => {
			requests++;
			res.end(requests === 1 ? "not json" : requests === 2 ? "{}" : version(port));
		}, async (port, idle) => {
			assert.equal(await waitForBrowserService(port, { ...short, timeoutMs: 2000 }), endpoint(port));
			assert.equal(requests, 3);
			await idle();
		});
	});

	it("rejects arbitrary, wrong-port, credentialed, and non-browser WebSocket URLs", async () => {
		const invalid = [
			"ws://example.com:1234/devtools/browser/id",
			"ws://127.0.0.1:1/devtools/browser/id",
			"wss://127.0.0.1:1234/devtools/browser/id",
			"ws://user:password@127.0.0.1:1234/devtools/browser/id",
			"ws://127.0.0.1:1234/devtools/page/id",
			"ws://127.0.0.1:1234/devtools/browser/id?query=1",
			"ws://127.0.0.1:1234/devtools/browser/id#fragment",
			"ws://127.0.0.1:1234/devtools/browser/",
		];
		let requests = 0;
		await withEndpoint((_req, res, port) => {
			const bad = invalid[requests++];
			res.end(bad ? JSON.stringify({ webSocketDebuggerUrl: bad.replaceAll(":1234", `:${port}`) }) : version(port));
		}, async (port, idle) => {
			assert.equal(await waitForBrowserService(port, { ...short, timeoutMs: 2000 }), endpoint(port));
			assert.equal(requests, invalid.length + 1);
			await idle();
		});
	});

	it("bounds response size and retries instead of accepting oversized data", async () => {
		let requests = 0;
		await withEndpoint((_req, res, port) => {
			res.end(++requests === 1 ? "x".repeat(16 * 1024 + 1) : version(port));
		}, async (port, idle) => {
			assert.equal(await waitForBrowserService(port, { ...short, timeoutMs: 2000 }), endpoint(port));
			assert.equal(requests, 2);
			await idle();
		});
	});

});
