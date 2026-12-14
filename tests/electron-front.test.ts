/** The desktop front listener (electron/front.cjs) against a fake server child. */
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { after, describe, it } from "node:test";

const { startFront } = createRequire(import.meta.url)("../electron/front.cjs") as {
	startFront(options: {
		serveSpa: Promise<http.RequestListener>;
		serverPort: Promise<number>;
		log(line: string): void;
		port?: number;
		portTimeoutMs?: number;
		apiHeaders?(headers: http.OutgoingHttpHeaders, req: http.IncomingMessage): http.OutgoingHttpHeaders;
	}): Promise<http.Server>;
};

const servers: http.Server[] = [];
after(() => {
	for (const server of servers) server.close();
});

async function listen(server: http.Server, port = 0): Promise<number> {
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
	return (server.address() as AddressInfo).port;
}

const logged: string[] = [];
async function front(
	serverPort: Promise<number>,
	options: {
		port?: number;
		portTimeoutMs?: number;
		apiHeaders?(headers: http.OutgoingHttpHeaders, req: http.IncomingMessage): http.OutgoingHttpHeaders;
	} = {},
): Promise<number> {
	const server = await startFront({
		serveSpa: Promise.resolve((_req, res) => res.end("spa")),
		serverPort,
		log: (line) => logged.push(line),
		port: 0,
		...options,
	});
	servers.push(server);
	return (server.address() as AddressInfo).port;
}

/** One request; resolves the status, the body so far and how the body ended ("end" or "error"). */
function request(
	port: number,
	path: string,
	options: http.RequestOptions & { body?: string; onResponse?(res: http.IncomingMessage, req: http.ClientRequest): void } = {},
) {
	return new Promise<{ status: number; body: string; ended: "end" | "error" }>((resolve, reject) => {
		const req = http.request({ host: "127.0.0.1", port, path, ...options }, (res) => {
			let body = "";
			res.setEncoding("utf8");
			res.on("data", (chunk) => {
				body += chunk;
			});
			res.on("end", () => resolve({ status: res.statusCode!, body, ended: "end" }));
			res.on("error", () => resolve({ status: res.statusCode!, body, ended: "error" }));
			options.onResponse?.(res, req);
		});
		req.on("error", reject);
		req.end(options.body);
	});
}

describe("desktop front listener", { timeout: 5000 }, () => {
	let upstreamRequests: { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }[] = [];
	let sse: http.ServerResponse | undefined;
	let upstreamClosed = Promise.withResolvers<void>();
	const upstream = http.createServer((req, res) => {
		let body = "";
		req.on("data", (chunk) => {
			body += chunk;
		});
		req.on("end", () => {
			upstreamRequests.push({ method: req.method!, url: req.url!, headers: req.headers, body });
			if (req.url === "/api/refused")
				return void res
					.writeHead(403, { "content-type": "text/plain" })
					.end("Desktop API access requires the trusted LearnHarness window.");
			if (req.url === "/api/events") {
				sse = res;
				res.on("close", () => upstreamClosed.resolve());
				return void res.writeHead(200, { "content-type": "text/event-stream" }).write("data: one\n\n");
			}
			res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ echo: body }));
		});
	});
	const upstreamPort = listen(upstream);

	it("forwards a POST body and the desktop secret header, and passes a 403 through", async () => {
		const port = await front(upstreamPort);
		const posted = await request(port, "/api/chats?x=1", {
			method: "POST",
			headers: { "content-type": "application/json", "x-learnharness-desktop": "s3cret" },
			body: '{"a":1}',
		});
		assert.deepEqual([posted.status, JSON.parse(posted.body)], [200, { echo: '{"a":1}' }]);
		const seen = upstreamRequests.at(-1)!;
		assert.deepEqual(
			[seen.method, seen.url, seen.headers["x-learnharness-desktop"], seen.headers.host],
			["POST", "/api/chats?x=1", "s3cret", `127.0.0.1:${port}`],
		);
		const refused = await request(port, "/api/refused");
		assert.deepEqual([refused.status, refused.body], [403, "Desktop API access requires the trusted LearnHarness window."]);
		assert.equal((await request(port, "/chat/1")).body, "spa");
	});

	it("lets a shell rewrite the forwarded /api headers (the native macOS shell's cookie-to-secret swap)", async () => {
		const port = await front(upstreamPort, {
			apiHeaders: (headers) => {
				const { cookie, ...rest } = headers;
				return cookie === "lh_desktop=good" ? { ...rest, "x-learnharness-desktop": "s3cret" } : rest;
			},
		});
		await request(port, "/api/chats", { headers: { cookie: "lh_desktop=good" } });
		assert.deepEqual(
			[upstreamRequests.at(-1)!.headers["x-learnharness-desktop"], upstreamRequests.at(-1)!.headers.cookie],
			["s3cret", undefined],
		);
		await request(port, "/api/chats", { headers: { cookie: "lh_desktop=bad" } });
		assert.equal(upstreamRequests.at(-1)!.headers["x-learnharness-desktop"], undefined);
		assert.equal((await request(port, "/chat/1")).body, "spa");
	});

	it("keeps an event stream open, and errors the client when the upstream dies mid-stream", async () => {
		const port = await front(upstreamPort);
		const opened = Promise.withResolvers<void>();
		const result = request(port, "/api/events", { onResponse: (res) => res.once("data", () => opened.resolve()) });
		await opened.promise;
		await new Promise((resolve) => setTimeout(resolve, 100));
		sse!.socket!.destroy();
		const { status, body, ended } = await result;
		assert.deepEqual([status, body, ended], [200, "data: one\n\n", "error"]);
	});

	it("closes the upstream stream when the window goes away", async () => {
		upstreamClosed = Promise.withResolvers<void>();
		const port = await front(upstreamPort);
		void request(port, "/api/events", { onResponse: (res, req) => res.once("data", () => req.destroy()) }).catch(() => {});
		await upstreamClosed.promise;
	});

	it("never opens an upstream request for a window that left while the child booted", async () => {
		const booting = Promise.withResolvers<number>();
		const port = await front(booting.promise);
		upstreamRequests = [];
		const req = http.request({ host: "127.0.0.1", port, path: "/api/events" });
		req.on("error", () => {});
		req.end();
		await new Promise((resolve) => setTimeout(resolve, 50));
		req.destroy();
		await new Promise((resolve) => setTimeout(resolve, 50));
		booting.resolve(await upstreamPort);
		await new Promise((resolve) => setTimeout(resolve, 100));
		assert.deepEqual(upstreamRequests, []);
	});

	it("answers 502 when the child is gone, and 503 when it never reports a port", async () => {
		const dead = http.createServer();
		const deadPort = await listen(dead);
		dead.close();
		assert.equal((await request(await front(Promise.resolve(deadPort)), "/api/chats")).status, 502);
		const port = await front(new Promise<number>(() => {}), { portTimeoutMs: 50 });
		assert.equal((await request(port, "/api/chats")).status, 503);
		assert.ok(
			logged.some((line) => line.includes("no port reported")),
			logged.join("\n"),
		);
	});

	it("falls back to a free port when the preferred one is taken", async () => {
		const taken = await listen(http.createServer());
		const port = await front(upstreamPort, { port: taken });
		assert.notEqual(port, taken);
		assert.equal((await request(port, "/")).body, "spa");
		assert.ok(logged.some((line) => line.includes(`port ${taken} unavailable (EADDRINUSE)`)));
	});
});

it("the front's page handler (src/http/shell.ts) refuses a rebound Host name", async () => {
	const { serveSpa } = await import("../src/http/shell.ts");
	const port = await listen(http.createServer(serveSpa));
	assert.equal((await request(port, "/", { headers: { host: "attacker.example" } })).status, 403);
	assert.notEqual((await request(port, "/", { headers: { host: `localhost:${port}` } })).status, 403);
});
